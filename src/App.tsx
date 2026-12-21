import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import {
  Dialog,
  Menu,
  Palette,
  Toast,
  TooltipHost,
  type DialogRequest,
  type MenuState,
  type PaletteItem,
  type ToastState,
} from "./components/ui";
import {
  BrandMark,
  Icon,
  Loader,
  ProviderLogo,
  stepAnimKind,
} from "./components/visual";
import { durationMs } from "./styles/tokens";
import { AutomationsView } from "./features/automations";
import { BoardView } from "./features/board";
import {
  live,
  stateNames,
  type InspectorTab,
  type MenuEntry,
  type ProjectScript,
  type SettingsTab,
  type View,
  type ViewProps,
} from "./features/context";
import { InboxView } from "./features/inbox";
import { NotesView } from "./features/notes";
import { OnboardingView } from "./features/onboarding";
import { ReviewView } from "./features/review";
import { SettingsView } from "./features/settings";
import { TerminalPane } from "./features/terminal";
import { UsageView } from "./features/usage";
import { Inspector, WorkView } from "./features/workbench";
import {
  desktop,
  onDelta,
  onTerminalOutput,
  type ApprovalDecision,
  type DesktopSnapshot,
  type Preferences,
  type SendInput,
  type Task,
  type TaskEdit,
  type TaskGroup,
  type UsageSample,
  type Workspace,
  type WorkspaceEdit,
} from "./ipc";
import {
  defaultPreferences,
  diffTotals,
  formatElapsed,
  formatQuotaPct,
  profileLimits,
  quotaClass,
  relativeTime,
  resolveTheme,
  stripDiffHeaders,
} from "./state/helpers";
import {
  createBrowserPreviewSnapshot,
  createBrowserPreviewUsage,
} from "./state/previewSeed";

const tauriWindow = isTauri() ? getCurrentWindow() : null;
const GROUP_ORDER: TaskGroup[] = ["已置顶", "今天", "昨天", "更早"];
const MAX_TERMINAL_BUFFER = 65_536;
const VIEW_LABELS: Record<View, string> = {
  work: "工作台",
  review: "代码审阅",
  board: "并行看板",
  inbox: "收件箱",
  notes: "笔记",
  auto: "自动化",
  usage: "用量",
  settings: "设置",
  onboarding: "开始",
};

interface HistoryEntry {
  view: View;
  workspaceId: string | null;
  taskId: string | null;
}

interface TerminalPoolEntry {
  id: string | null;
  gen: number;
  closed: boolean;
  buffer: string;
  pendingWrites: string[];
  listeners: Set<(chunk: string) => void>;
  unlisten: (() => void) | null;
  ready: Promise<void>;
}

function emptySnapshot(): DesktopSnapshot {
  return {
    workspaces: [],
    profiles: [],
    detected: [],
    limits: [],
    preferences: defaultPreferences(),
    active_workspace: null,
    active_task: null,
  };
}

function subscribeToSystemTheme(onChange: () => void) {
  const query = window.matchMedia("(prefers-color-scheme: light)");
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function orderedTasks(tasks: Task[]): Task[] {
  return GROUP_ORDER.flatMap((group) => tasks.filter((t) => t.group === group));
}

function hasOpenOverlay(): boolean {
  return Boolean(document.querySelector(".dlg.show, .pop.show, .pal.show"));
}

function createDraftTask(
  snapshot: DesktopSnapshot,
  overrides?: Partial<Task>,
): Task {
  return {
    id: crypto.randomUUID(),
    updated_at: new Date().toISOString(),
    title: "新会话",
    branch: "",
    dir: snapshot.preferences.worktree ? "tree" : "current",
    state: "draft",
    profile_id: snapshot.profiles[0]?.id ?? null,
    model: snapshot.profiles[0]?.models[0] ?? null,
    mode: snapshot.preferences.default_mode,
    group: "今天",
    unread: false,
    elapsed: 0,
    started_at: null,
    turns: [],
    files: [],
    log: [],
    draft: "",
    refs: [],
    queue: [],
    commit_draft: "",
    terminal: [],
    ...overrides,
  };
}

export default function App() {
  const [snapshot, setSnapshot] = useState<DesktopSnapshot>(() => {
    const initial = isTauri()
      ? emptySnapshot()
      : createBrowserPreviewSnapshot();
    const mode = document.documentElement.dataset.themeMode;
    if (mode === "light" || mode === "dark") initial.preferences.theme = mode;
    return initial;
  });
  const [usageSamples, setUsageSamples] = useState<UsageSample[]>(() =>
    isTauri() ? [] : createBrowserPreviewUsage(),
  );
  const [ready, setReady] = useState(!isTauri());
  const [view, setView] = useState<View>("work");
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [inspector, setInspector] = useState<InspectorTab | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [codePath, setCodePath] = useState<string | null>(null);
  const [reviewPath, setReviewPath] = useState<string | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [script, setScript] = useState<{
    name: ProjectScript;
    id: string;
    taskId: string;
  } | null>(null);
  const [menuState, setMenuState] = useState<MenuState | null>(null);
  const [dialog, setDialog] = useState<DialogRequest | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const viewRef = useRef(view);
  viewRef.current = view;
  const prefsSeqRef = useRef(0);

  const undoRef = useRef<(() => Promise<unknown> | void) | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const toastMetaRef = useRef<{
    startedAt: number;
    remaining: number;
    paused: boolean;
    queued: { message: string; undo?: () => Promise<unknown> | void } | null;
  }>({ startedAt: 0, remaining: 0, paused: false, queued: null });
  const deletedTaskMetaRef = useRef<
    Map<string, { workspaceId: string; wasActive: boolean }>
  >(new Map());

  const terminalPoolRef = useRef<Map<string, TerminalPoolEntry>>(new Map());
  const terminalGenRef = useRef(0);

  const historyRef = useRef<HistoryEntry[]>([]);
  const historyIdxRef = useRef(-1);
  const historySeededRef = useRef(false);

  const workspace = useMemo(
    () =>
      snapshot.workspaces.find((w) => w.id === snapshot.active_workspace) ??
      snapshot.workspaces[0] ??
      null,
    [snapshot.workspaces, snapshot.active_workspace],
  );

  const task = useMemo(
    () =>
      workspace?.tasks.find((t) => t.id === snapshot.active_task) ??
      workspace?.tasks[0] ??
      null,
    [workspace, snapshot.active_task],
  );

  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const taskRef = useRef(task);
  taskRef.current = task;

  const pushHistory = useCallback(
    (
      nextView: View,
      nextWorkspaceId: string | null,
      nextTaskId: string | null,
    ) => {
      const cur = historyRef.current[historyIdxRef.current];
      if (
        cur &&
        cur.view === nextView &&
        cur.workspaceId === nextWorkspaceId &&
        cur.taskId === nextTaskId
      ) {
        return;
      }
      historyRef.current = historyRef.current.slice(
        0,
        historyIdxRef.current + 1,
      );
      historyRef.current.push({
        view: nextView,
        workspaceId: nextWorkspaceId,
        taskId: nextTaskId,
      });
      historyIdxRef.current = historyRef.current.length - 1;
    },
    [],
  );

  // Seed initial navigation history once snapshot is ready
  useEffect(() => {
    if (!ready || historySeededRef.current) return;
    historySeededRef.current = true;
    pushHistory(view, workspace?.id ?? null, task?.id ?? null);
  }, [ready, view, workspace?.id, task?.id, pushHistory]);

  const { theme, reduce_motion: reduceMotion } = snapshot.preferences;
  const resolvedTheme = useSyncExternalStore(subscribeToSystemTheme, () =>
    resolveTheme(theme),
  );
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = resolvedTheme;
    root.dataset.themeMode = theme;
    root.classList.toggle("nomotion", reduceMotion);
  }, [theme, resolvedTheme, reduceMotion]);

  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem("sonnet-theme", theme);
    } catch {
      // Desktop preferences remain authoritative without a first-paint cache.
    }
  }, [ready, theme]);

  const clearToastTimer = useCallback(() => {
    if (toastTimerRef.current !== undefined) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = undefined;
    }
  }, []);

  const showToastInternal = useCallback(
    (message: string, undo?: () => Promise<unknown> | void) => {
      clearToastTimer();
      const duration = undo ? durationMs.undo : durationMs.toast;
      undoRef.current = undo ?? null;
      toastMetaRef.current.startedAt = Date.now();
      toastMetaRef.current.remaining = duration;
      toastMetaRef.current.paused = false;
      setToast({ message, hasUndo: Boolean(undo) });
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = undefined;
        undoRef.current = null;
        const next = toastMetaRef.current.queued;
        toastMetaRef.current.queued = null;
        if (next) {
          showToastInternal(next.message, next.undo);
        } else {
          setToast(null);
        }
      }, duration);
    },
    [clearToastTimer],
  );

  const notify = useCallback(
    (
      message: string,
      undo?: () => Promise<unknown> | void,
      options?: { force?: boolean },
    ) => {
      // Protect an active Undo toast from being overwritten by routine status messages
      if (!undo && !options?.force && undoRef.current) {
        toastMetaRef.current.queued = { message, undo };
        return;
      }
      toastMetaRef.current.queued = null;
      showToastInternal(message, undo);
    },
    [showToastInternal],
  );

  const dismissToast = useCallback(() => {
    clearToastTimer();
    undoRef.current = null;
    const next = toastMetaRef.current.queued;
    toastMetaRef.current.queued = null;
    if (next) {
      showToastInternal(next.message, next.undo);
    } else {
      setToast(null);
    }
  }, [clearToastTimer, showToastInternal]);

  const setToastPaused = useCallback(
    (paused: boolean) => {
      const meta = toastMetaRef.current;
      if (!toast || meta.paused === paused) return;
      meta.paused = paused;
      if (paused) {
        const elapsed = Date.now() - meta.startedAt;
        meta.remaining = Math.max(
          durationMs.toastResumeMin,
          meta.remaining - elapsed,
        );
        clearToastTimer();
      } else {
        meta.startedAt = Date.now();
        toastTimerRef.current = window.setTimeout(() => {
          toastTimerRef.current = undefined;
          undoRef.current = null;
          const next = toastMetaRef.current.queued;
          toastMetaRef.current.queued = null;
          if (next) {
            showToastInternal(next.message, next.undo);
          } else {
            setToast(null);
          }
        }, meta.remaining);
      }
    },
    [clearToastTimer, showToastInternal, toast],
  );

  useEffect(() => {
    return () => {
      clearToastTimer();
    };
  }, [clearToastTimer]);

  const triggerUndo = useCallback(() => {
    const fn = undoRef.current;
    if (!fn) return;
    undoRef.current = null;
    toastMetaRef.current.queued = null;
    clearToastTimer();
    setToast(null);
    void Promise.resolve(fn()).catch((err: unknown) =>
      notify(`撤销失败：${String(err)}`, undefined, { force: true }),
    );
  }, [clearToastTimer, notify]);

  const reportError = useCallback(
    (error: unknown) => {
      const msg = error instanceof Error ? error.message : String(error);
      notify(msg, undefined, { force: true });
    },
    [notify],
  );

  const killTerminal = useCallback((taskId: string) => {
    const entry = terminalPoolRef.current.get(taskId);
    if (!entry) return;
    entry.closed = true;
    entry.listeners.clear();
    entry.unlisten?.();
    entry.unlisten = null;
    terminalPoolRef.current.delete(taskId);
    if (entry.id && isTauri()) {
      void desktop.terminalClose(entry.id).catch(() => {});
    }
  }, []);

  const refreshTask = useCallback(
    async (id: string, targetWorkspaceId?: string) => {
      if (!isTauri()) return;
      const updated = await desktop.getTask(id);
      setSnapshot((prev) => {
        const ownsTask = prev.workspaces.some((ws) =>
          ws.tasks.some((t) => t.id === updated.id),
        );
        if (!ownsTask && !targetWorkspaceId) {
          return prev;
        }
        return {
          ...prev,
          workspaces: prev.workspaces.map((ws) => {
            const exists = ws.tasks.some((t) => t.id === updated.id);
            if (exists) {
              return {
                ...ws,
                tasks: ws.tasks.map((t) => (t.id === updated.id ? updated : t)),
              };
            }
            if (!ownsTask && ws.id === targetWorkspaceId) {
              return { ...ws, tasks: [updated, ...ws.tasks] };
            }
            return ws;
          }),
        };
      });
    },
    [],
  );

  // Initial load + live event stream in Tauri
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let unlisten: (() => void) | undefined;

    void desktop
      .load()
      .then((snap) => {
        if (!active) return;
        setSnapshot(snap);
        if (!snap.preferences.onboarded) setView("onboarding");
        setReady(true);
      })
      .catch((error: unknown) => {
        if (!active) return;
        reportError(error);
        setReady(true);
      });

    void onDelta((event) => {
      if (!active) return;
      switch (event.kind) {
        case "task_changed":
          void refreshTask(event.task_id, event.workspace_id);
          break;
        case "task_removed":
          killTerminal(event.task_id);
          setSnapshot((prev) => ({
            ...prev,
            workspaces: prev.workspaces.map((ws) =>
              ws.id === event.workspace_id
                ? {
                    ...ws,
                    tasks: ws.tasks.filter((t) => t.id !== event.task_id),
                  }
                : ws,
            ),
            active_task:
              prev.active_task === event.task_id ? null : prev.active_task,
          }));
          break;
        case "text_delta":
          setSnapshot((prev) => ({
            ...prev,
            workspaces: prev.workspaces.map((ws) => ({
              ...ws,
              tasks: ws.tasks.map((t) =>
                t.id !== event.task_id
                  ? t
                  : {
                      ...t,
                      turns: t.turns.map((turn) =>
                        turn.id === event.turn_id
                          ? { ...turn, reply: turn.reply + event.text }
                          : turn,
                      ),
                    },
              ),
            })),
          }));
          break;
        case "tool_call":
          setSnapshot((prev) => ({
            ...prev,
            workspaces: prev.workspaces.map((ws) => ({
              ...ws,
              tasks: ws.tasks.map((t) =>
                t.id !== event.task_id
                  ? t
                  : {
                      ...t,
                      turns: t.turns.map((turn) => {
                        if (turn.id !== event.turn_id) return turn;
                        const has = turn.steps.some(
                          (s) => s.id === event.call.id,
                        );
                        return {
                          ...turn,
                          steps: has
                            ? turn.steps.map((s) =>
                                s.id === event.call.id ? event.call : s,
                              )
                            : [...turn.steps, event.call],
                        };
                      }),
                    },
              ),
            })),
          }));
          break;
        case "approval_requested":
          setSnapshot((prev) => ({
            ...prev,
            workspaces: prev.workspaces.map((ws) => ({
              ...ws,
              tasks: ws.tasks.map((t) =>
                t.id !== event.task_id
                  ? t
                  : {
                      ...t,
                      state: "ask",
                      turns: t.turns.map((turn) =>
                        turn.id === event.turn_id
                          ? { ...turn, state: "ask", approval: event.request }
                          : turn,
                      ),
                    },
              ),
            })),
          }));
          break;
        case "state_changed":
          setSnapshot((prev) => ({
            ...prev,
            workspaces: prev.workspaces.map((ws) => ({
              ...ws,
              tasks: ws.tasks.map((t) =>
                t.id === event.task_id ? { ...t, state: event.state } : t,
              ),
            })),
          }));
          break;
        case "quota_snapshot":
          setSnapshot((prev) => {
            const exists = prev.limits.some(
              (l) =>
                l.profile_id === event.window.profile_id &&
                l.kind === event.window.kind,
            );
            return {
              ...prev,
              limits: exists
                ? prev.limits.map((l) =>
                    l.profile_id === event.window.profile_id &&
                    l.kind === event.window.kind
                      ? event.window
                      : l,
                  )
                : [...prev.limits, event.window],
            };
          });
          break;
        case "usage":
          setUsageSamples((prev) => [...prev, event.sample]);
          break;
        case "diff_summary":
          void refreshTask(event.task_id);
          break;
      }
    }).then((fn) => {
      if (!active) {
        fn();
        return;
      }
      unlisten = fn;
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, [killTerminal, refreshTask, reportError]);

  // Notify backend of active workspace/task & visibility
  useEffect(() => {
    if (!isTauri() || !ready || !workspace) return;
    const sync = () => {
      void desktop
        .setActive(workspace.id, task?.id ?? null, !document.hidden)
        .catch(() => {});
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [ready, workspace?.id, task?.id]);

  const navigate = useCallback(
    (next: View, tab?: SettingsTab) => {
      if (tab) setSettingsTab(tab);
      setView(next);
      if (next !== "work" && next !== "review") setInspector(null);
      pushHistory(
        next,
        workspaceRef.current?.id ?? null,
        snapshotRef.current.active_task,
      );
    },
    [pushHistory],
  );

  const openTask = useCallback(
    (id: string, targetView: View = "work") => {
      const ownerWs = snapshotRef.current.workspaces.find((ws) =>
        ws.tasks.some((t) => t.id === id),
      );
      setSnapshot((prev) => ({
        ...prev,
        active_workspace: ownerWs?.id ?? prev.active_workspace,
        active_task: id,
        workspaces: prev.workspaces.map((ws) => ({
          ...ws,
          tasks: ws.tasks.map((t) =>
            t.id === id ? { ...t, unread: false } : t,
          ),
        })),
      }));
      setView(targetView);
      if (targetView !== "work" && targetView !== "review") setInspector(null);
      pushHistory(
        targetView,
        ownerWs?.id ?? workspaceRef.current?.id ?? null,
        id,
      );
      if (isTauri()) {
        void desktop.editTask(id, { kind: "read" }).catch(() => {});
      }
    },
    [pushHistory],
  );

  const newTask = useCallback(async () => {
    const ws = workspaceRef.current;
    if (!ws) {
      notify("请先选择一个项目文件夹");
      return;
    }
    let created: Task;
    if (isTauri()) {
      created = await desktop.createTask(ws.id);
    } else {
      created = createDraftTask(snapshotRef.current);
    }
    setSnapshot((prev) => ({
      ...prev,
      active_task: created.id,
      workspaces: prev.workspaces.map((item) =>
        item.id === ws.id ? { ...item, tasks: [created, ...item.tasks] } : item,
      ),
    }));
    setCodePath(null);
    setReviewPath(null);
    setView("work");
    pushHistory("work", ws.id, created.id);
  }, [notify, pushHistory]);

  const pickWorkspace = useCallback(async (): Promise<Workspace | null> => {
    if (!isTauri()) {
      notify("浏览器预览不支持选择本地文件夹");
      return null;
    }
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: "选择项目文件夹",
    });
    if (typeof selected !== "string") return null;
    const opened = await desktop.openWorkspace(selected);
    const nextTaskId = opened.tasks[0]?.id ?? null;
    setSnapshot((prev) => {
      const exists = prev.workspaces.some((w) => w.id === opened.id);
      return {
        ...prev,
        workspaces: exists
          ? prev.workspaces.map((w) => (w.id === opened.id ? opened : w))
          : [...prev.workspaces, opened],
        active_workspace: opened.id,
        active_task: nextTaskId,
      };
    });
    setCodePath(null);
    setReviewPath(null);
    pushHistory(viewRef.current, opened.id, nextTaskId);
    return opened;
  }, [notify, pushHistory]);

  const switchWorkspace = useCallback(
    (id: string) => {
      const ws = snapshotRef.current.workspaces.find((w) => w.id === id);
      const nextTaskId = ws?.tasks[0]?.id ?? null;
      setSnapshot((prev) => ({
        ...prev,
        active_workspace: id,
        active_task: nextTaskId,
      }));
      setCodePath(null);
      setReviewPath(null);
      pushHistory(viewRef.current, id, nextTaskId);
    },
    [pushHistory],
  );

  const editTask = useCallback(
    async (id: string, edit: TaskEdit) => {
      if (isTauri()) {
        await desktop.editTask(id, edit);
        await refreshTask(id);
        return;
      }
      setSnapshot((prev) => ({
        ...prev,
        workspaces: prev.workspaces.map((ws) => ({
          ...ws,
          tasks: ws.tasks.map((t) => {
            if (t.id !== id) return t;
            switch (edit.kind) {
              case "draft":
                return { ...t, draft: edit.text, refs: edit.refs };
              case "options":
                return {
                  ...t,
                  profile_id: edit.profile_id,
                  model: edit.model,
                  mode: edit.mode,
                  dir: edit.dir,
                };
              case "rename":
                return { ...t, title: edit.title };
              case "pin":
                return { ...t, group: edit.pinned ? "已置顶" : "今天" };
              case "read":
                return { ...t, unread: false };
              case "update_queued":
                return {
                  ...t,
                  queue: t.queue.map((q) =>
                    q.id === edit.entry.id ? edit.entry : q,
                  ),
                };
              case "remove_queued":
                return {
                  ...t,
                  queue: t.queue.filter((q) => q.id !== edit.id),
                };
              case "commit_draft":
                return { ...t, commit_draft: edit.message };
              case "review":
                return {
                  ...t,
                  files: t.files.map((f) =>
                    f.path === edit.path
                      ? {
                          ...f,
                          reviewed: edit.reviewed,
                          comments: edit.comments,
                        }
                      : f,
                  ),
                };
            }
          }),
        })),
      }));
    },
    [refreshTask],
  );

  const editWorkspace = useCallback(
    async (edit: WorkspaceEdit, targetWorkspaceId?: string) => {
      const wsId = targetWorkspaceId ?? workspaceRef.current?.id;
      if (!wsId) return;
      if (isTauri()) {
        await desktop.editWorkspace(wsId, edit);
        const fresh = await desktop.load();
        setSnapshot((prev) => ({
          ...prev,
          workspaces: prev.workspaces.map((ws) => {
            const loadedWs = fresh.workspaces.find((w) => w.id === ws.id);
            if (!loadedWs || ws.id !== wsId) return ws;
            return {
              ...ws,
              notes: loadedWs.notes,
              automations: loadedWs.automations,
              history: loadedWs.history,
              // Preserve live streaming task states in memory while adding any new tasks
              tasks: ws.tasks.map((existing) => {
                if (live(existing)) return existing;
                return (
                  loadedWs.tasks.find((t) => t.id === existing.id) ?? existing
                );
              }),
            };
          }),
        }));
        return;
      }
      setSnapshot((prev) => ({
        ...prev,
        workspaces: prev.workspaces.map((ws) => {
          if (ws.id !== wsId) return ws;
          switch (edit.kind) {
            case "save_note":
              return {
                ...ws,
                notes: [
                  edit.note,
                  ...ws.notes.filter((n) => n.id !== edit.note.id),
                ],
              };
            case "delete_note":
              return { ...ws, notes: ws.notes.filter((n) => n.id !== edit.id) };
            case "save_automation": {
              const has = ws.automations.some(
                (a) => a.id === edit.automation.id,
              );
              return {
                ...ws,
                automations: has
                  ? ws.automations.map((a) =>
                      a.id === edit.automation.id ? edit.automation : a,
                    )
                  : [...ws.automations, edit.automation],
              };
            }
            case "delete_automation":
              return {
                ...ws,
                automations: ws.automations.filter((a) => a.id !== edit.id),
              };
          }
        }),
      }));
    },
    [],
  );

  const updatePreferences = useCallback(
    async (patch: Partial<Preferences>): Promise<boolean> => {
      const seq = ++prefsSeqRef.current;
      const previous = snapshotRef.current.preferences;
      const next = { ...previous, ...patch };
      snapshotRef.current = { ...snapshotRef.current, preferences: next };
      setSnapshot((prev) => ({ ...prev, preferences: next }));
      if (!isTauri()) return true;
      try {
        await desktop.savePreferences(next);
        return true;
      } catch (err) {
        if (prefsSeqRef.current === seq) {
          snapshotRef.current = {
            ...snapshotRef.current,
            preferences: previous,
          };
          setSnapshot((prev) => ({ ...prev, preferences: previous }));
        }
        reportError(err);
        return false;
      }
    },
    [reportError],
  );

  const addProfile = useCallback(
    (profile: DesktopSnapshot["profiles"][number]) => {
      setSnapshot((prev) => ({
        ...prev,
        profiles: [
          ...prev.profiles.filter((p) => p.id !== profile.id),
          profile,
        ],
      }));
    },
    [],
  );

  const confirm = useCallback(
    (title: string, body: string, action: string, danger = false) =>
      new Promise<boolean>((resolve) => {
        setDialog({ kind: "confirm", title, body, action, danger, resolve });
      }),
    [],
  );

  const prompt = useCallback(
    (title: string, initial: string, action: string) =>
      new Promise<string | null>((resolve) => {
        setDialog({ kind: "prompt", title, initial, action, resolve });
      }),
    [],
  );

  const send = useCallback(
    async (input: SendInput): Promise<boolean> => {
      const trimmed = input.prompt.trim();
      if (!trimmed && input.refs.length === 0) {
        notify("请先输入任务或添加引用");
        return false;
      }
      if (!isTauri()) {
        const snap = snapshotRef.current;
        const ownerWs = snap.workspaces.find((ws) =>
          ws.tasks.some((t) => t.id === input.task_id),
        );
        const existing = ownerWs?.tasks.find((t) => t.id === input.task_id);
        if (!ownerWs || !existing) {
          notify("未找到目标会话");
          return false;
        }
        if (live(existing)) {
          const entry = {
            id: crypto.randomUUID(),
            prompt: trimmed || "分析引用的内容",
            refs: input.refs,
          };
          setSnapshot((prev) => ({
            ...prev,
            workspaces: prev.workspaces.map((ws) =>
              ws.id !== ownerWs.id
                ? ws
                : {
                    ...ws,
                    tasks: ws.tasks.map((t) =>
                      t.id !== existing.id
                        ? t
                        : {
                            ...t,
                            draft: "",
                            refs: [],
                            queue: [...t.queue, entry],
                          },
                    ),
                  },
            ),
          }));
          notify("预览模式：已加入排队");
          return true;
        }
        const newTurn = {
          id: crypto.randomUUID(),
          prompt: trimmed || "分析引用的内容",
          refs: input.refs,
          profile_id: input.profile_id,
          model: input.model,
          time: new Date().toISOString(),
          state: "done" as const,
          steps: [],
          reply: "预览模式未连接 Rust Agent 运行时，无法执行真实命令。",
          command: null,
          planned_file: null,
          changed_files: [],
          elapsed: 0,
          denied: false,
          error: null,
          approval: null,
          native_session_id: null,
          snapshot_ref: null,
        };
        if (existing.state === "closed") {
          const created = createDraftTask(snap, {
            title: (trimmed || "新会话").slice(0, 24),
            profile_id: input.profile_id,
            model: input.model,
            mode: input.mode,
            dir: input.dir,
            state: "done",
            turns: [newTurn],
          });
          setSnapshot((prev) => ({
            ...prev,
            active_workspace: ownerWs.id,
            active_task: created.id,
            workspaces: prev.workspaces.map((ws) =>
              ws.id === ownerWs.id
                ? { ...ws, tasks: [created, ...ws.tasks] }
                : ws,
            ),
          }));
          setView("work");
          pushHistory("work", ownerWs.id, created.id);
          notify("已新建会话（预览模式）");
          return true;
        }
        setSnapshot((prev) => ({
          ...prev,
          workspaces: prev.workspaces.map((ws) =>
            ws.id !== ownerWs.id
              ? ws
              : {
                  ...ws,
                  tasks: ws.tasks.map((t) =>
                    t.id !== existing.id
                      ? t
                      : {
                          ...t,
                          title:
                            t.turns.length === 0
                              ? (trimmed || "新会话").slice(0, 24)
                              : t.title,
                          state: "done",
                          draft: "",
                          refs: [],
                          updated_at: newTurn.time,
                          turns: [...t.turns, newTurn],
                        },
                  ),
                },
          ),
        }));
        openTask(existing.id, "work");
        notify("浏览器预览未连接 Rust Agent 运行时");
        return true;
      }

      try {
        const result = await desktop.send(input);
        if (result.kind === "conflict") {
          const choice = await new Promise<"tree" | "wait" | "current" | null>(
            (resolve) => {
              setDialog({
                kind: "conflict",
                conflictTitle: result.title,
                resolve,
              });
            },
          );
          if (!choice) return false;
          const retried = await desktop.send({ ...input, conflict: choice });
          if (retried.kind === "started" || retried.kind === "queued") {
            await refreshTask(retried.task_id, workspaceRef.current?.id);
            openTask(retried.task_id, "work");
            if (retried.kind === "queued") notify("已加入排队");
            return true;
          }
          return false;
        }
        await refreshTask(result.task_id, workspaceRef.current?.id);
        openTask(result.task_id, "work");
        if (result.kind === "queued") notify("已加入排队");
        return true;
      } catch (err) {
        reportError(err);
        return false;
      }
    },
    [notify, openTask, pushHistory, refreshTask, reportError],
  );

  const showInspector = useCallback((tab: InspectorTab | null) => {
    setInspector(tab);
    if (tab) setCodePath(null);
  }, []);

  const showReview = useCallback((path?: string) => {
    setReviewPath(path ?? null);
    setView("review");
  }, []);

  const showCode = useCallback((path: string | null) => {
    setCodePath(path);
    if (path) setInspector(null);
  }, []);

  const showTerminal = useCallback(
    (open: boolean, nextScript?: ProjectScript) => {
      setTerminalOpen(open);
      const currentTask = taskRef.current;
      if (open && nextScript && currentTask) {
        setScript({
          name: nextScript,
          id: crypto.randomUUID(),
          taskId: currentTask.id,
        });
      }
    },
    [],
  );

  const scriptConsumed = useCallback((id: string) => {
    setScript((prev) => (prev?.id === id ? null : prev));
  }, []);

  const menu = useCallback((anchor: HTMLElement, entries: MenuEntry[]) => {
    setMenuState((prev) =>
      prev?.anchorEl === anchor
        ? null
        : { anchor: anchor.getBoundingClientRect(), anchorEl: anchor, entries },
    );
  }, []);

  const taskMenu = useCallback(
    (anchor: HTMLElement, target: Task) => {
      const ownerWsId =
        snapshotRef.current.workspaces.find((ws) =>
          ws.tasks.some((t) => t.id === target.id),
        )?.id ?? workspaceRef.current?.id;
      const entries: MenuEntry[] = [
        {
          label: target.group === "已置顶" ? "取消置顶" : "置顶",
          icon: <Icon name="pin" size={14} />,
          run: () =>
            editTask(target.id, {
              kind: "pin",
              pinned: target.group !== "已置顶",
            }),
        },
        {
          label: "重命名",
          hint: "F2",
          icon: <Icon name="edit" size={14} />,
          run: async () => {
            const next = await prompt("重命名会话", target.title, "保存");
            if (next)
              await editTask(target.id, { kind: "rename", title: next });
          },
        },
        { label: "查看", heading: true },
        {
          label: "转折点记录",
          icon: <Icon name="volta" size={14} />,
          run: () => {
            openTask(target.id, "work");
            showInspector("checkpoints");
          },
        },
        {
          label: "提交历史",
          icon: <Icon name="commit" size={14} />,
          run: () => {
            openTask(target.id, "work");
            showInspector("history");
          },
        },
        {
          label: "在看板中查看",
          icon: <Icon name="board" size={14} />,
          run: () => navigate("board"),
        },
        {
          label: "进入代码审阅",
          icon: <Icon name="review" size={14} />,
          disabled: target.files.length === 0,
          run: () => {
            openTask(target.id, "review");
          },
        },
        { label: "管理", heading: true },
        {
          label: "删除会话",
          icon: <Icon name="trash" size={14} />,
          danger: true,
          disabled: live(target),
          run: async () => {
            if (!ownerWsId) return;
            const wasActive = snapshotRef.current.active_task === target.id;
            deletedTaskMetaRef.current.set(target.id, {
              workspaceId: ownerWsId,
              wasActive,
            });
            killTerminal(target.id);
            if (isTauri()) {
              await desktop.deleteTask(target.id);
              setSnapshot((prev) => ({
                ...prev,
                workspaces: prev.workspaces.map((ws) => ({
                  ...ws,
                  tasks: ws.tasks.filter((t) => t.id !== target.id),
                })),
                active_task:
                  prev.active_task === target.id ? null : prev.active_task,
              }));
              notify(`已删除「${target.title}」`, async () => {
                const meta = deletedTaskMetaRef.current.get(target.id);
                deletedTaskMetaRef.current.delete(target.id);
                const restored = await desktop.undoDelete(target.id);
                const destWsId = meta?.workspaceId ?? ownerWsId;
                setSnapshot((prev) => ({
                  ...prev,
                  workspaces: prev.workspaces.map((ws) =>
                    ws.id === destWsId
                      ? { ...ws, tasks: [restored, ...ws.tasks] }
                      : ws,
                  ),
                  active_task:
                    meta?.wasActive ||
                    (prev.active_task === null &&
                      prev.active_workspace === destWsId)
                      ? restored.id
                      : prev.active_task,
                }));
              });
            } else {
              const saved = target;
              setSnapshot((prev) => ({
                ...prev,
                workspaces: prev.workspaces.map((ws) => ({
                  ...ws,
                  tasks: ws.tasks.filter((t) => t.id !== target.id),
                })),
                active_task:
                  prev.active_task === target.id ? null : prev.active_task,
              }));
              notify(`已删除「${target.title}」`, () => {
                const meta = deletedTaskMetaRef.current.get(saved.id);
                deletedTaskMetaRef.current.delete(saved.id);
                const destWsId = meta?.workspaceId ?? ownerWsId;
                setSnapshot((prev) => ({
                  ...prev,
                  workspaces: prev.workspaces.map((ws) =>
                    ws.id === destWsId
                      ? { ...ws, tasks: [saved, ...ws.tasks] }
                      : ws,
                  ),
                  active_task:
                    meta?.wasActive ||
                    (prev.active_task === null &&
                      prev.active_workspace === destWsId)
                      ? saved.id
                      : prev.active_task,
                }));
              });
            }
          },
        },
      ];
      menu(anchor, entries);
    },
    [
      editTask,
      killTerminal,
      menu,
      navigate,
      notify,
      openTask,
      prompt,
      showInspector,
    ],
  );

  const handleStop = useCallback(
    async (taskId: string, turnId: string): Promise<boolean> => {
      if (!isTauri()) {
        setSnapshot((prev) => ({
          ...prev,
          workspaces: prev.workspaces.map((ws) => ({
            ...ws,
            tasks: ws.tasks.map((t) =>
              t.id !== taskId
                ? t
                : {
                    ...t,
                    state: "stop",
                    turns: t.turns.map((turn) =>
                      turn.id !== turnId ? turn : { ...turn, state: "stop" },
                    ),
                  },
            ),
          })),
        }));
        return true;
      }
      try {
        await desktop.stop(taskId, turnId);
        await refreshTask(taskId);
        return true;
      } catch (err) {
        reportError(err);
        return false;
      }
    },
    [refreshTask, reportError],
  );

  // Global keyboard shortcuts (SPEC §7)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (view === "onboarding") return;

      const target = event.target as HTMLElement | null;
      const inEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable;

      if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (menuState) setMenuState(null);
        if (dialog) {
          if (dialog.kind === "confirm") dialog.resolve(false);
          else dialog.resolve(null);
          setDialog(null);
        }
        setPaletteOpen((v) => !v);
        return;
      }
      if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === "n") {
        event.preventDefault();
        void newTask().catch(reportError);
        return;
      }
      if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setFocusMode((v) => !v);
        return;
      }
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "b") {
        if (view === "work" || view === "review") {
          event.preventDefault();
          setInspector((v) => (v ? null : "changes"));
        }
        return;
      }
      if (event.ctrlKey && event.key === "`") {
        event.preventDefault();
        setTerminalOpen((v) => !v);
        return;
      }
      if (event.ctrlKey && event.key === ",") {
        event.preventDefault();
        navigate("settings");
        return;
      }
      if (
        event.ctrlKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "z" &&
        !inEditable
      ) {
        if (undoRef.current) {
          event.preventDefault();
          triggerUndo();
        }
        return;
      }
      if (event.ctrlKey && /^[1-9]$/.test(event.key) && workspace) {
        const idx = Number(event.key) - 1;
        const pick = orderedTasks(workspace.tasks)[idx];
        if (pick) {
          event.preventDefault();
          openTask(pick.id, "work");
        }
        return;
      }
      if (
        event.altKey &&
        (event.key === "ArrowLeft" || event.key === "ArrowRight")
      ) {
        event.preventDefault();
        const delta = event.key === "ArrowLeft" ? -1 : 1;
        const nextIdx = historyIdxRef.current + delta;
        const entry = historyRef.current[nextIdx];
        if (entry) {
          historyIdxRef.current = nextIdx;
          setView(entry.view);
          if (entry.view !== "work" && entry.view !== "review") {
            setInspector(null);
          }
          setSnapshot((prev) => ({
            ...prev,
            active_workspace: entry.workspaceId ?? prev.active_workspace,
            active_task: entry.taskId ?? prev.active_task,
            workspaces: entry.taskId
              ? prev.workspaces.map((ws) => ({
                  ...ws,
                  tasks: ws.tasks.map((t) =>
                    t.id === entry.taskId ? { ...t, unread: false } : t,
                  ),
                }))
              : prev.workspaces,
          }));
          if (entry.taskId && isTauri()) {
            void desktop
              .editTask(entry.taskId, { kind: "read" })
              .catch(() => {});
          }
        }
        return;
      }
      if (event.key === "F2" && task && !inEditable && !hasOpenOverlay()) {
        event.preventDefault();
        void prompt("重命名会话", task.title, "保存").then((next) => {
          if (next) return editTask(task.id, { kind: "rename", title: next });
        });
        return;
      }
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !menuState &&
        !dialog &&
        !paletteOpen &&
        !hasOpenOverlay()
      ) {
        if (view === "work" && task && live(task)) {
          const lastTurn = task.turns[task.turns.length - 1];
          if (lastTurn) {
            event.preventDefault();
            void handleStop(task.id, lastTurn.id);
          }
          return;
        }
        if (view !== "work") {
          navigate("work");
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    dialog,
    editTask,
    handleStop,
    menuState,
    navigate,
    newTask,
    openTask,
    paletteOpen,
    prompt,
    reportError,
    task,
    triggerUndo,
    view,
    workspace,
  ]);

  const viewProps: ViewProps = {
    snapshot,
    workspace,
    task,
    view,
    inspector,
    settingsTab,
    codePath,
    reviewPath,
    terminalOpen,
    script,
    navigate,
    openTask,
    newTask,
    pickWorkspace,
    switchWorkspace,
    editTask,
    refreshTask,
    editWorkspace,
    updatePreferences:
      updatePreferences as unknown as ViewProps["updatePreferences"],
    addProfile,
    send: send as unknown as ViewProps["send"],
    showInspector,
    showReview,
    showCode,
    showTerminal,
    scriptConsumed,
    taskMenu,
    menu,
    confirm,
    prompt,
    notify,
    reportError,
  };

  const paletteItems: PaletteItem[] = useMemo(() => {
    const items: PaletteItem[] = [
      {
        id: "cmd-new",
        group: "命令",
        label: "新建会话",
        hint: "Ctrl N",
        run: () => newTask(),
      },
      {
        id: "cmd-board",
        group: "命令",
        label: "打开并行看板",
        run: () => navigate("board"),
      },
      {
        id: "cmd-inbox",
        group: "命令",
        label: "打开收件箱",
        run: () => navigate("inbox"),
      },
      {
        id: "cmd-usage",
        group: "命令",
        label: "查看用量与额度",
        run: () => navigate("usage"),
      },
      {
        id: "cmd-notes",
        group: "命令",
        label: "打开笔记",
        run: () => navigate("notes"),
      },
      {
        id: "cmd-auto",
        group: "命令",
        label: "打开自动化",
        run: () => navigate("auto"),
      },
      {
        id: "cmd-settings",
        group: "命令",
        label: "打开设置",
        hint: "Ctrl ,",
        run: () => navigate("settings"),
      },
      {
        id: "cmd-theme",
        group: "命令",
        label: "切换深浅主题",
        run: () =>
          updatePreferences({
            theme:
              resolveTheme(snapshot.preferences.theme) === "dark"
                ? "light"
                : "dark",
          }),
      },
      {
        id: "cmd-open-ws",
        group: "命令",
        label: "打开项目文件夹…",
        run: () => pickWorkspace(),
      },
    ];
    if (workspace) {
      for (const t of orderedTasks(workspace.tasks)) {
        const lastTurn = t.turns[t.turns.length - 1];
        const leading =
          t.state === "run" ||
          t.state === "ask" ||
          t.state === "failed" ||
          t.state === "stop" ? (
            <Loader kind={stepAnimKind(t.state, t.title, lastTurn)} size={13} />
          ) : undefined;
        items.push({
          id: `task-${t.id}`,
          group: "会话",
          label: t.title,
          detail: t.branch || stateNames[t.state],
          leading,
          run: () => openTask(t.id, "work"),
        });
      }
      for (const n of workspace.notes) {
        items.push({
          id: `note-${n.id}`,
          group: "笔记",
          label: n.title,
          run: () => navigate("notes"),
        });
      }
    }
    return items;
  }, [
    navigate,
    newTask,
    openTask,
    pickWorkspace,
    snapshot.preferences.theme,
    updatePreferences,
    workspace,
  ]);

  const paletteSearch = useCallback(
    async (query: string): Promise<PaletteItem[]> => {
      const currentTask = taskRef.current;
      const currentWs = workspaceRef.current;
      if (!currentTask) return [];
      const q = query.trim().toLowerCase();
      let paths: string[] = [];
      if (isTauri()) {
        try {
          paths = await desktop.files(currentTask.id, query);
        } catch {
          paths = [];
        }
      } else {
        const set = new Set<string>();
        for (const f of currentTask.files) set.add(f.path);
        for (const t of currentWs?.tasks ?? []) {
          for (const f of t.files) set.add(f.path);
        }
        paths = Array.from(set).filter((p) => p.toLowerCase().includes(q));
      }
      return paths.slice(0, 12).map((path) => ({
        id: `file-${path}`,
        group: "文件",
        label: path.split(/[\\/]/).pop() ?? path,
        detail: path,
        run: () => {
          openTask(currentTask.id, "work");
          showCode(path);
        },
      }));
    },
    [openTask, showCode],
  );

  const unreadCount = workspace
    ? workspace.tasks.filter((t) => t.unread || t.state === "ask").length
    : 0;
  const runningCount = workspace
    ? workspace.tasks.filter((t) => t.state === "run" || t.state === "ask")
        .length
    : 0;
  const totals = diffTotals(task);
  const activeProfile =
    snapshot.profiles.find((p) => p.id === task?.profile_id) ??
    snapshot.profiles[0] ??
    null;
  const activeLimits = profileLimits(snapshot.limits, activeProfile?.id);
  const showInspectorHere = Boolean(
    inspector && (view === "work" || view === "review"),
  );
  const isOnboarding = view === "onboarding";

  const usageRingPct = useMemo(() => {
    const rem =
      activeLimits.session?.remaining_pct ?? activeLimits.weekly?.remaining_pct;
    if (typeof rem === "number" && Number.isFinite(rem)) {
      return Math.max(0, Math.min(100, Math.round(100 - rem)));
    }
    if (task) return Math.min(92, 8 + task.turns.length * 10);
    return 0;
  }, [
    activeLimits.session?.remaining_pct,
    activeLimits.weekly?.remaining_pct,
    task,
  ]);

  const openWorkspaceMenu = (anchor: HTMLElement) => {
    const entries: MenuEntry[] = snapshot.workspaces.map((ws) => ({
      label: ws.name,
      hint: ws.path.split(/[\\/]/).pop(),
      checked: ws.id === workspace?.id,
      run: () => switchWorkspace(ws.id),
    }));
    entries.push({ label: "工作区", heading: true });
    entries.push({
      label: "打开项目文件夹…",
      icon: <Icon name="folder" size={14} />,
      run: () => pickWorkspace(),
    });
    menu(anchor, entries);
  };

  const handleApprove = useCallback(
    async (
      taskId: string,
      turnId: string,
      requestId: string,
      decision: ApprovalDecision,
    ): Promise<boolean> => {
      if (!isTauri()) {
        setSnapshot((prev) => ({
          ...prev,
          workspaces: prev.workspaces.map((ws) => ({
            ...ws,
            tasks: ws.tasks.map((t) =>
              t.id !== taskId
                ? t
                : {
                    ...t,
                    state: decision === "deny" ? "stop" : "run",
                    mode: decision === "allow_session" ? "Auto" : t.mode,
                    turns: t.turns.map((turn) =>
                      turn.id !== turnId
                        ? turn
                        : {
                            ...turn,
                            state: decision === "deny" ? "stop" : "run",
                            denied: decision === "deny",
                            approval: null,
                          },
                    ),
                  },
            ),
          })),
        }));
        return true;
      }
      try {
        await desktop.approve(taskId, turnId, requestId, decision);
        await refreshTask(taskId);
        return true;
      } catch (err) {
        reportError(err);
        return false;
      }
    },
    [refreshTask, reportError],
  );

  const handleRollback = useCallback(
    async (taskId: string, turnId: string): Promise<boolean> => {
      if (!isTauri()) {
        notify("浏览器预览未连接真实 Git 转折点");
        return false;
      }
      try {
        await desktop.rollback(taskId, turnId);
        await refreshTask(taskId);
        return true;
      } catch (err) {
        reportError(err);
        return false;
      }
    },
    [notify, refreshTask, reportError],
  );

  const handleCommit = useCallback(
    async (
      taskId: string,
      message: string,
      paths: string[],
    ): Promise<boolean> => {
      if (!isTauri()) {
        notify("浏览器预览未连接 Git 提交");
        return false;
      }
      try {
        const sha = await desktop.gitCommit(taskId, paths, message);
        await refreshTask(taskId);
        notify(`已提交 ${sha.slice(0, 7)}`);
        return true;
      } catch (err) {
        reportError(err);
        return false;
      }
    },
    [notify, refreshTask, reportError],
  );

  const handleMerge = useCallback(
    async (taskId: string): Promise<boolean> => {
      if (!isTauri()) {
        notify("浏览器预览未连接 Git 合并");
        return false;
      }
      try {
        const preview = await desktop.gitMergePrepare(taskId);
        const ok = await confirm(
          `合并 ${preview.branch} 到 main`,
          `确认将 ${preview.branch} (${preview.source.slice(0, 7)}) 合并到 main (${preview.main.slice(0, 7)})？合并后会话将归档。`,
          "确认合并",
        );
        if (!ok) return false;
        const sha = await desktop.gitMerge(preview.plan_id);
        await refreshTask(taskId);
        notify(`已合并到 main (${sha.slice(0, 7)})`);
        return true;
      } catch (err) {
        reportError(err);
        return false;
      }
    },
    [confirm, notify, refreshTask, reportError],
  );

  const handleDiscard = useCallback(
    async (taskId: string): Promise<boolean> => {
      if (!isTauri()) {
        notify("浏览器预览未连接工作树管理");
        return false;
      }
      try {
        await desktop.gitDiscard(taskId);
        await refreshTask(taskId);
        return true;
      } catch (err) {
        reportError(err);
        return false;
      }
    },
    [notify, refreshTask, reportError],
  );

  const handleUndoDiscard = useCallback(
    async (taskId: string): Promise<boolean> => {
      if (!isTauri()) return false;
      try {
        await desktop.gitUndoDiscard(taskId);
        await refreshTask(taskId);
        return true;
      } catch (err) {
        reportError(err);
        return false;
      }
    },
    [refreshTask, reportError],
  );

  const handleDiff = useCallback(
    async (taskId: string, path: string): Promise<string> => {
      if (!isTauri()) {
        const target = workspaceRef.current?.tasks.find((t) => t.id === taskId);
        return (
          target?.files.find((f) => f.path === path)?.hunks.join("\n") ?? ""
        );
      }
      return desktop.gitDiff(taskId, path);
    },
    [],
  );

  const handleDiffLines = useCallback(
    async (taskId: string, path: string): Promise<string[]> => {
      const raw = await handleDiff(taskId, path);
      return stripDiffHeaders(raw);
    },
    [handleDiff],
  );

  const handleListFiles = useCallback(
    async (taskId: string, query: string): Promise<string[]> => {
      if (!isTauri()) return [];
      return desktop.files(taskId, query);
    },
    [],
  );

  const handleReadFile = useCallback(
    async (taskId: string, path: string): Promise<string> => {
      if (!isTauri()) return "";
      return desktop.readFile(taskId, path);
    },
    [],
  );

  const handleOpenExternal = useCallback(
    async (taskId: string, target: "editor" | "folder") => {
      if (!isTauri()) {
        notify("浏览器预览不支持打开外部程序");
        return;
      }
      await desktop.openExternal(taskId, target);
    },
    [notify],
  );

  const handleSwitchProfile = useCallback(
    async (
      profileId: string,
      options?: { navigate?: boolean },
    ): Promise<boolean> => {
      const currentTask = taskRef.current;
      if (!currentTask) {
        notify("请先选择一个会话");
        return false;
      }
      if (live(currentTask)) {
        notify("运行或排队期间无法切换账号");
        return false;
      }
      const nextProf = snapshotRef.current.profiles.find(
        (p) => p.id === profileId,
      );
      if (!nextProf) return false;
      try {
        await editTask(currentTask.id, {
          kind: "options",
          profile_id: nextProf.id,
          model: nextProf.models[0] ?? null,
          mode: currentTask.mode,
          dir: currentTask.dir,
        });
        if (options?.navigate === true) navigate("work");
        return true;
      } catch (err) {
        reportError(err);
        return false;
      }
    },
    [editTask, navigate, notify, reportError],
  );

  const terminalCallbacks = useMemo(
    () =>
      isTauri()
        ? {
            onOpen: async (
              taskId: string,
              _cwd: string,
              size: { cols: number; rows: number },
              onData: (chunk: string) => void,
            ) => {
              let entry = terminalPoolRef.current.get(taskId);
              if (entry && !entry.closed) {
                entry.listeners.add(onData);
                if (entry.buffer) onData(entry.buffer);
                if (entry.id) {
                  void desktop
                    .terminalResize(entry.id, size.cols, size.rows)
                    .catch(() => {});
                }
                const currentEntry = entry;
                return () => {
                  currentEntry.listeners.delete(onData);
                };
              }

              const gen = ++terminalGenRef.current;
              const newEntry: TerminalPoolEntry = {
                id: null,
                gen,
                closed: false,
                buffer: "",
                pendingWrites: [],
                listeners: new Set([onData]),
                unlisten: null,
                ready: Promise.resolve(),
              };
              terminalPoolRef.current.set(taskId, newEntry);

              newEntry.ready = (async () => {
                try {
                  const id = await desktop.terminalOpen(
                    taskId,
                    size.cols,
                    size.rows,
                  );
                  if (
                    newEntry.closed ||
                    terminalPoolRef.current.get(taskId)?.gen !== gen
                  ) {
                    void desktop.terminalClose(id).catch(() => {});
                    return;
                  }
                  newEntry.id = id;
                  const unlisten = await onTerminalOutput((evt) => {
                    if (evt.terminal_id !== id) return;
                    if (evt.data) {
                      newEntry.buffer = (newEntry.buffer + evt.data).slice(
                        -MAX_TERMINAL_BUFFER,
                      );
                      for (const cb of newEntry.listeners) cb(evt.data);
                    }
                    if (evt.closed) {
                      newEntry.closed = true;
                      newEntry.unlisten?.();
                      newEntry.unlisten = null;
                      if (terminalPoolRef.current.get(taskId)?.gen === gen) {
                        terminalPoolRef.current.delete(taskId);
                      }
                    }
                  });
                  if (newEntry.closed) {
                    unlisten();
                    return;
                  }
                  newEntry.unlisten = unlisten;
                  const queued = newEntry.pendingWrites.splice(0);
                  for (const chunk of queued) {
                    await desktop.terminalWrite(id, chunk);
                  }
                } catch (err) {
                  newEntry.closed = true;
                  if (terminalPoolRef.current.get(taskId)?.gen === gen) {
                    terminalPoolRef.current.delete(taskId);
                  }
                  throw err;
                }
              })();

              await newEntry.ready;
              return () => {
                // Keep backend PTY alive across collapse and task switch (SPEC §2.1)
                newEntry.listeners.delete(onData);
              };
            },
            onWrite: async (taskId: string, data: string) => {
              const entry = terminalPoolRef.current.get(taskId);
              if (!entry || entry.closed) return;
              if (!entry.id) {
                entry.pendingWrites.push(data);
                return;
              }
              await desktop.terminalWrite(entry.id, data);
            },
            onResize: async (taskId: string, cols: number, rows: number) => {
              const entry = terminalPoolRef.current.get(taskId);
              if (!entry || entry.closed || !entry.id) return;
              await desktop.terminalResize(entry.id, cols, rows);
            },
            // Explicit close is reserved for task deletion / backend exit (SPEC §2.1)
            onClose: async () => {},
          }
        : {},
    [],
  );

  const dragBarStyle: CSSProperties = {
    position: "fixed",
    top: 0,
    left: 0,
    right: 0,
    height: 40,
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    zIndex: 60,
    WebkitAppRegion: "drag",
  } as CSSProperties;

  const noDragStyle: CSSProperties = {
    WebkitAppRegion: "no-drag",
  } as CSSProperties;

  const windowControls = tauriWindow ? (
    <div className="win" style={noDragStyle}>
      <button
        type="button"
        aria-label="最小化"
        onClick={() => void tauriWindow.minimize()}
      >
        ─
      </button>
      <button
        type="button"
        aria-label="最大化或还原"
        onClick={() => void tauriWindow.toggleMaximize()}
      >
        □
      </button>
      <button
        type="button"
        className="close"
        aria-label="关闭"
        onClick={() => void tauriWindow.close()}
      >
        ✕
      </button>
    </div>
  ) : null;

  if (!ready) return null;

  return (
    <div className={isOnboarding ? "onboarding" : ""}>
      {isOnboarding ? (
        <>
          {tauriWindow && (
            <div data-tauri-drag-region style={dragBarStyle}>
              {windowControls}
            </div>
          )}
          <OnboardingView {...viewProps} />
        </>
      ) : (
        <div
          className={`app ${showInspectorHere ? "withinsp" : ""} ${focusMode ? "focus" : ""} ${terminalOpen ? "tm" : ""}`.trim()}
        >
          <header data-tauri-drag-region>
            <div className="brand" data-tauri-drag-region>
              <BrandMark size={16} />
              <span>Sonnet</span>
            </div>
            <div className="crumb" data-tauri-drag-region>
              <span>{workspace?.name ?? "未打开项目"}</span>
              <i>/</i>
              <b>
                {view === "work"
                  ? (task?.title ?? "新会话")
                  : VIEW_LABELS[view]}
              </b>
            </div>
            <div className="tools">
              <button
                type="button"
                className="ib"
                data-tip="全局搜索 · Ctrl K"
                aria-label="全局搜索"
                onClick={() => setPaletteOpen(true)}
              >
                <Icon name="search" />
              </button>
              {totals.count > 0 && (
                <button
                  type="button"
                  className={`chg ${showInspectorHere ? "on" : ""}`.trim()}
                  data-tip="变更栏 · Ctrl Shift B"
                  onClick={() =>
                    showInspector(showInspectorHere ? null : "changes")
                  }
                >
                  <span>变更 {totals.count}</span>
                  <span className="add">+{totals.plus}</span>
                  <span className="del">−{totals.minus}</span>
                </button>
              )}
              <button
                type="button"
                className={`ib ${focusMode ? "on" : ""}`.trim()}
                data-tip="专注模式 · Ctrl B"
                aria-label="切换专注模式"
                onClick={() => setFocusMode((v) => !v)}
              >
                <Icon name="focus" />
              </button>
              <button
                type="button"
                className="ib"
                data-tip={
                  resolvedTheme === "dark" ? "切换到浅色" : "切换到深色"
                }
                aria-label="切换主题"
                onClick={() =>
                  void updatePreferences({
                    theme: resolvedTheme === "dark" ? "light" : "dark",
                  })
                }
              >
                <Icon name={resolvedTheme === "dark" ? "sun" : "moon"} />
              </button>
              {windowControls}
            </div>
          </header>

          <aside className="side">
            <div className="proj">
              <button
                type="button"
                className="n"
                onClick={(event) => openWorkspaceMenu(event.currentTarget)}
              >
                <span>{workspace?.name ?? "选择项目"}</span>
                <Icon name="down" size={13} />
              </button>
              <button
                type="button"
                className="ib"
                data-tip="新建会话 · Ctrl N"
                aria-label="新建会话"
                onClick={() => void newTask().catch(reportError)}
              >
                <Icon name="plus" />
              </button>
            </div>

            <button
              type="button"
              className="field"
              onClick={() => setPaletteOpen(true)}
            >
              <Icon name="search" size={14} />
              <span style={{ flex: 1, textAlign: "left" }}>搜索</span>
              <kbd>Ctrl K</kbd>
            </button>

            <nav className="nav" aria-label="主导航">
              <button
                type="button"
                className={view === "inbox" ? "act" : ""}
                aria-label="收件箱"
                onClick={() => navigate("inbox")}
              >
                <Icon name="inbox" />
                <span className="nl">收件箱</span>
                {unreadCount > 0 && <span className="cnt">{unreadCount}</span>}
              </button>
              <button
                type="button"
                className={view === "notes" ? "act" : ""}
                aria-label="笔记"
                onClick={() => navigate("notes")}
              >
                <Icon name="note" />
                <span className="nl">笔记</span>
              </button>
              <button
                type="button"
                className={view === "auto" ? "act" : ""}
                aria-label="自动化"
                onClick={() => navigate("auto")}
              >
                <Icon name="clock" />
                <span className="nl">自动化</span>
              </button>
              <button
                type="button"
                className={view === "board" ? "act" : ""}
                aria-label="并行看板"
                onClick={() => navigate("board")}
              >
                <Icon name="board" />
                <span className="nl">并行看板</span>
                {runningCount > 0 && <em>{runningCount}</em>}
              </button>
            </nav>

            <div className="sl">
              {!workspace || workspace.tasks.length === 0 ? (
                <div className="blank">暂无会话</div>
              ) : (
                GROUP_ORDER.map((group) => {
                  const items = workspace.tasks.filter(
                    (t) => t.group === group,
                  );
                  if (items.length === 0) return null;
                  return (
                    <div key={group}>
                      <div className="grp">
                        <span>{group}</span>
                        {group === "今天" && (
                          <button
                            type="button"
                            className="ib"
                            aria-label="新建会话"
                            onClick={() => void newTask().catch(reportError)}
                          >
                            <Icon name="plus" size={13} />
                          </button>
                        )}
                      </div>
                      {items.map((item) => {
                        const isActive =
                          view === "work" && task?.id === item.id;
                        const prof = snapshot.profiles.find(
                          (p) => p.id === item.profile_id,
                        );
                        return (
                          <div
                            key={item.id}
                            role="button"
                            tabIndex={0}
                            className={`sess ${isActive ? "act" : ""} ${item.unread ? "unread" : ""}`.trim()}
                            onClick={() => openTask(item.id, "work")}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                openTask(item.id, "work");
                              }
                            }}
                            onContextMenu={(event) => {
                              event.preventDefault();
                              taskMenu(event.currentTarget, item);
                            }}
                          >
                            <div className="r1">
                              <span className="sti">
                                {item.state === "run" ||
                                item.state === "ask" ||
                                item.state === "failed" ||
                                item.state === "stop" ? (
                                  <Loader
                                    kind={stepAnimKind(
                                      item.state,
                                      item.title,
                                      item.turns[item.turns.length - 1],
                                    )}
                                    size={14}
                                  />
                                ) : (
                                  <span
                                    className={`st ${item.state === "done" ? "done" : ""}`.trim()}
                                  />
                                )}
                              </span>
                              <b>{item.title}</b>
                              {item.state === "run" ? (
                                <span className="tag t-run">
                                  {formatElapsed(item.elapsed)}
                                </span>
                              ) : item.state === "ask" ? (
                                <span className="tag t-wait">待审批</span>
                              ) : item.state === "wait" ? (
                                <span className="tag t-queue">排队</span>
                              ) : (
                                <em>{relativeTime(item.updated_at)}</em>
                              )}
                            </div>
                            <div className="r2">
                              <span>
                                {item.branch || stateNames[item.state]}
                              </span>
                              <span className="sp" />
                              {item.unread && <span className="udot" />}
                              {prof && (
                                <ProviderLogo
                                  provider={prof.provider}
                                  size={12}
                                />
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })
              )}
            </div>

            <div className="sfoot">
              <button
                type="button"
                className="quota"
                data-tip="用量与限制"
                onClick={() => navigate("usage")}
              >
                <div className="sqh">
                  {activeProfile && (
                    <ProviderLogo provider={activeProfile.provider} size={13} />
                  )}
                  <span>{activeProfile?.label ?? "未添加账号"}</span>
                  <span className="sp" />
                  <Icon name="chev" size={12} />
                </div>
                <div className="sq">
                  <span>5 小时</span>
                  <span
                    className={`sqb ${quotaClass(activeLimits.session?.remaining_pct)}`}
                  >
                    <i
                      style={{
                        width: `${activeLimits.session?.remaining_pct ?? 0}%`,
                      }}
                    />
                    {activeLimits.session?.pace_pct != null && (
                      <em
                        style={{ left: `${activeLimits.session.pace_pct}%` }}
                      />
                    )}
                  </span>
                  <b
                    className={quotaClass(activeLimits.session?.remaining_pct)}
                  >
                    {formatQuotaPct(activeLimits.session?.remaining_pct)}
                  </b>
                </div>
                <div className="sq">
                  <span>本周</span>
                  <span
                    className={`sqb ${quotaClass(activeLimits.weekly?.remaining_pct)}`}
                  >
                    <i
                      style={{
                        width: `${activeLimits.weekly?.remaining_pct ?? 0}%`,
                      }}
                    />
                    {activeLimits.weekly?.pace_pct != null && (
                      <em
                        style={{ left: `${activeLimits.weekly.pace_pct}%` }}
                      />
                    )}
                  </span>
                  <b className={quotaClass(activeLimits.weekly?.remaining_pct)}>
                    {formatQuotaPct(activeLimits.weekly?.remaining_pct)}
                  </b>
                </div>
              </button>
            </div>

            <div className="sfoot">
              <div className="wsdots">
                {snapshot.workspaces.map((ws) => (
                  <button
                    key={ws.id}
                    type="button"
                    className={ws.id === workspace?.id ? "act" : ""}
                    data-tip={ws.name}
                    onClick={() => switchWorkspace(ws.id)}
                  >
                    {ws.name.slice(0, 1).toUpperCase()}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="ib"
                data-tip="设置 · Ctrl ,"
                aria-label="设置"
                onClick={() => navigate("settings")}
              >
                <Icon name="gear" />
              </button>
            </div>
          </aside>

          <main className="views">
            {view === "work" && (
              <WorkView
                {...viewProps}
                onApprove={handleApprove}
                onStop={handleStop}
                onRollback={handleRollback}
                onListFiles={handleListFiles}
                onReadFile={handleReadFile}
                onOpenExternal={handleOpenExternal}
              />
            )}
            {view === "review" && (
              <ReviewView {...viewProps} onLoadDiff={handleDiff} />
            )}
            {view === "board" && (
              <BoardView
                {...viewProps}
                onStop={
                  handleStop as unknown as (
                    taskId: string,
                    turnId: string,
                  ) => Promise<void>
                }
                onApprove={
                  handleApprove as unknown as (
                    taskId: string,
                    turnId: string,
                    requestId: string,
                    decision: ApprovalDecision,
                  ) => Promise<void>
                }
              />
            )}
            {view === "inbox" && (
              <InboxView
                {...viewProps}
                onApprove={
                  handleApprove as unknown as (
                    taskId: string,
                    turnId: string,
                    requestId: string,
                    decision: ApprovalDecision,
                  ) => Promise<void>
                }
              />
            )}
            {view === "notes" && <NotesView {...viewProps} />}
            {view === "auto" && <AutomationsView {...viewProps} />}
            {view === "usage" && (
              <UsageView
                {...viewProps}
                usageSamples={usageSamples}
                onSwitchProfile={handleSwitchProfile}
              />
            )}
            {view === "settings" && <SettingsView {...viewProps} />}
            {terminalOpen && (
              <TerminalPane {...viewProps} {...terminalCallbacks} />
            )}
          </main>

          {showInspectorHere && (
            <Inspector
              {...viewProps}
              onRollback={handleRollback}
              onCommit={handleCommit}
              onMerge={handleMerge}
              onDiscard={handleDiscard}
              onUndoDiscard={handleUndoDiscard}
              onDiff={handleDiffLines}
            />
          )}

          <footer className="status">
            {(view === "work" || view === "review") && task && (
              <button
                type="button"
                onClick={() =>
                  showInspector(showInspectorHere ? null : "changes")
                }
              >
                <Icon
                  name={task.dir === "tree" ? "tree" : "folder"}
                  size={13}
                />
                <span>
                  {task.branch ||
                    (task.dir === "tree" ? "发送后创建工作树" : "当前目录")}
                </span>
              </button>
            )}
            <span className="sp" />
            <button
              type="button"
              onClick={() => navigate("usage")}
              data-tip="查看上下文与用量"
            >
              <span
                className="ring"
                aria-hidden="true"
                style={{
                  background: `conic-gradient(var(--accent) 0 ${usageRingPct}%, var(--fill2) 0)`,
                }}
              />
              <span>用量 {usageRingPct}%</span>
            </button>
            <button
              type="button"
              className={terminalOpen ? "on" : ""}
              data-tip="终端 · Ctrl `"
              onClick={() => setTerminalOpen((v) => !v)}
            >
              <Icon name="term" size={13} />
              <span>终端</span>
            </button>
            <span>UTF-8</span>
          </footer>
        </div>
      )}

      <Menu
        state={menuState}
        onClose={() => setMenuState(null)}
        onError={reportError}
      />
      <Dialog request={dialog} onClose={() => setDialog(null)} />
      <Palette
        open={paletteOpen}
        items={paletteItems}
        onClose={() => setPaletteOpen(false)}
        onError={reportError}
        search={paletteSearch}
      />
      <Toast
        state={toast}
        onUndo={triggerUndo}
        onDismiss={dismissToast}
        onPauseChange={setToastPaused}
      />
      <TooltipHost />
    </div>
  );
}
