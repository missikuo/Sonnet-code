import {
  accountStateLabel,
  accountStatus,
  profileModels,
} from "./ipc/accounts";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  Suspense,
  lazy,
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
  useDocumentVisible,
} from "./components/visual";
import { durationMs } from "./styles/tokens";
import {
  live,
  providerNames,
  stateNames,
  type InspectorTab,
  type MenuEntry,
  type ProjectScript,
  type SettingsTab,
  type View,
  type ViewProps,
} from "./features/context";
import { Inspector, WorkView } from "./features/workbench";
import {
  estimateContextPct,
  fmtMmss,
  getElapsedSeconds,
  isNewTask,
} from "./features/workbench/utils";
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
  type TaskKind,
  type UsageSample,
  type Workspace,
  type WorkspaceEdit,
} from "./ipc";
import { mergeUsageSamples, usage } from "./ipc/usage";
import { RANGE_MS } from "./features/usage/format";
import {
  defaultPreferences,
  diffTotals,
  isPinnedTask,
  partitionSidebarTasks,
  relativeTime,
  resolveTheme,
  stripDiffHeaders,
  type SideFilter,
} from "./state/helpers";
import {
  createBrowserPreviewSnapshot,
  createBrowserPreviewUsage,
} from "./state/previewSeed";
import { useSettleDrag } from "./state/useSettleDrag";

// 非首屏视图按需加载：首次打开该视图时才下载对应代码。
const AutomationsView = lazy(() =>
  import("./features/automations").then((m) => ({
    default: m.AutomationsView,
  })),
);
const BoardView = lazy(() =>
  import("./features/board").then((m) => ({ default: m.BoardView })),
);
const InboxView = lazy(() =>
  import("./features/inbox").then((m) => ({ default: m.InboxView })),
);
const NotesView = lazy(() =>
  import("./features/notes").then((m) => ({ default: m.NotesView })),
);
const OnboardingView = lazy(() =>
  import("./features/onboarding").then((m) => ({ default: m.OnboardingView })),
);
const ReviewView = lazy(() =>
  import("./features/review").then((m) => ({ default: m.ReviewView })),
);
const SettingsView = lazy(() =>
  import("./features/settings").then((m) => ({ default: m.SettingsView })),
);
const TerminalPane = lazy(() =>
  import("./features/terminal").then((m) => ({ default: m.TerminalPane })),
);
const UsageView = lazy(() =>
  import("./features/usage").then((m) => ({ default: m.UsageView })),
);

const tauriWindow = isTauri() ? getCurrentWindow() : null;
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

function subscribeToWideViewport(onChange: () => void) {
  const query = window.matchMedia("(min-width: 1280px)");
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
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
    profile_id: null,
    model: null,
    effort: null,
    mode: snapshot.preferences.default_mode,
    group: "今天",
    unread: false,
    settled: false,
    parent_id: null,
    kind: "root",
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
  const [usageStatus, setUsageStatus] = useState<
    "loading" | "ready" | "failed"
  >(isTauri() ? "loading" : "ready");
  const [usageRefreshing, setUsageRefreshing] = useState(false);
  const usageHistoryRequest = useRef<Promise<void> | null>(null);
  const usageQuotaRequest = useRef<Promise<void> | null>(null);
  const [ready, setReady] = useState(!isTauri());
  const [view, setView] = useState<View>("work");
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [inspector, setInspector] = useState<InspectorTab | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [codePath, setCodePath] = useState<string | null>(null);
  const [codeLine, setCodeLine] = useState<number | null>(null);
  const [detailsMode, setDetailsMode] = useState<"auto" | "on" | "off">("auto");
  const [sideFilter, setSideFilter] = useState<SideFilter>("all");
  const [settledOpen, setSettledOpen] = useState(false);
  const [collapsedParents, setCollapsedParents] = useState<Set<string>>(
    () => new Set(),
  );
  const [sidebarNowMs, setSidebarNowMs] = useState(() => Date.now());
  const szoneRef = useRef<HTMLDivElement | null>(null);
  const slistRef = useRef<HTMLDivElement | null>(null);
  const [reviewPath, setReviewPath] = useState<string | null>(null);
  const [reviewTurnId, setReviewTurnId] = useState<string | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [script, setScript] = useState<{
    name: ProjectScript;
    id: string;
    taskId: string;
    command?: string;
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
  const isWideViewport = useSyncExternalStore(
    subscribeToWideViewport,
    () => window.matchMedia("(min-width: 1280px)").matches,
    () => true,
  );
  const pageVisible = useDocumentVisible();
  const profileKeys = snapshot.profiles.map((profile) => profile.id).join(",");
  const readUsageHistory = useCallback(() => {
    if (!isTauri()) return Promise.resolve();
    if (usageHistoryRequest.current) return usageHistoryRequest.current;
    const cutoff = Date.now() - RANGE_MS["90d"];
    const request = usage
      .list(new Date(cutoff).toISOString())
      .then(
        (samples) => {
          setUsageSamples((previous) =>
            mergeUsageSamples(previous, samples, cutoff),
          );
          setUsageStatus("ready");
        },
        () => setUsageStatus("failed"),
      )
      .finally(() => {
        usageHistoryRequest.current = null;
      });
    usageHistoryRequest.current = request;
    return request;
  }, []);
  const readUsageLimits = useCallback(() => {
    if (!isTauri()) return Promise.resolve();
    if (usageQuotaRequest.current) return usageQuotaRequest.current;
    const request = usage
      .refreshLimits()
      .then((limits) => {
        setSnapshot((previous) => ({ ...previous, limits }));
      })
      .finally(() => {
        usageQuotaRequest.current = null;
      });
    usageQuotaRequest.current = request;
    return request;
  }, []);
  const refreshUsage = useCallback(async () => {
    setUsageRefreshing(true);
    try {
      await Promise.all([readUsageHistory(), readUsageLimits()]);
    } catch {
      setSnapshot((previous) => ({ ...previous, limits: [] }));
    } finally {
      setUsageRefreshing(false);
    }
  }, [readUsageHistory, readUsageLimits]);
  useEffect(() => {
    if (ready && view === "usage") void readUsageHistory();
  }, [ready, view, readUsageHistory]);
  useEffect(() => {
    if (!ready || !pageVisible || !profileKeys || !isTauri()) return;
    const refresh = () =>
      void readUsageLimits().catch(() => {
        setSnapshot((previous) => ({ ...previous, limits: [] }));
      });
    refresh();
    const timer = window.setInterval(refresh, 5 * 60_000);
    return () => window.clearInterval(timer);
  }, [ready, pageVisible, profileKeys, readUsageLimits]);
  const hasRunningTask = Boolean(
    workspace?.tasks.some((t) => t.state === "run"),
  );
  useEffect(() => {
    if (!hasRunningTask || !pageVisible) return;
    setSidebarNowMs(Date.now());
    const id = window.setInterval(
      () => setSidebarNowMs(Date.now()),
      durationMs.elapsedRefresh,
    );
    return () => window.clearInterval(id);
  }, [hasRunningTask, pageVisible]);
  const sidebarPartition = useMemo(
    () =>
      partitionSidebarTasks(
        workspace?.tasks ?? [],
        sideFilter,
        settledOpen,
        collapsedParents,
      ),
    [workspace?.tasks, sideFilter, settledOpen, collapsedParents],
  );
  const sidebarOrderRef = useRef<Task[]>([]);
  sidebarOrderRef.current = sidebarPartition.visibleOrder;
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

  const windowSizes = useRef(new Map<string, number>());
  const requests = useRef(new Map<string, number>());
  const refreshTask = useCallback(
    async (id: string, targetWorkspaceId?: string) => {
      if (!isTauri()) return;
      const request = (requests.current.get(id) ?? 0) + 1;
      requests.current.set(id, request);
      const updated = await desktop.getTask(
        id,
        windowSizes.current.get(id) ?? 40,
      );
      if (requests.current.get(id) !== request) return;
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
                tasks: ws.tasks.map((t) => {
                  if (t.id !== updated.id) return t;
                  const current = t.turns.at(-1);
                  const newest = updated.turns.at(-1);
                  if (
                    current &&
                    newest &&
                    current.id === newest.id &&
                    live(updated) &&
                    current.reply.startsWith(newest.reply) &&
                    current.reply.length > newest.reply.length
                  ) {
                    return {
                      ...updated,
                      turns: [
                        ...updated.turns.slice(0, -1),
                        { ...newest, reply: current.reply },
                      ],
                    };
                  }
                  return updated;
                }),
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

  const selectedId = task?.id;
  useEffect(() => {
    if (selectedId) void refreshTask(selectedId).catch(reportError);
  }, [selectedId, refreshTask, reportError]);
  const loadEarlier = useCallback(
    async (id: string) => {
      windowSizes.current.set(id, (windowSizes.current.get(id) ?? 40) + 40);
      await refreshTask(id);
    },
    [refreshTask],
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
                          ? {
                              ...turn,
                              reply:
                                turn.reply.length === event.offset
                                  ? turn.reply + event.text
                                  : turn.reply,
                            }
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
                          ? {
                              ...turn,
                              state: "ask",
                              approval: turn.approval ?? event.request,
                              pending_approvals:
                                turn.approval &&
                                turn.approval.id !== event.request.id &&
                                !turn.pending_approvals.some(
                                  (request) => request.id === event.request.id,
                                )
                                  ? [...turn.pending_approvals, event.request]
                                  : turn.pending_approvals,
                            }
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
          setSnapshot((prev) => ({
            ...prev,
            limits: [
              ...prev.limits.filter(
                (limit) =>
                  limit.profile_id !== event.window.profile_id ||
                  (!limit.error &&
                    (limit.kind !== event.window.kind ||
                      limit.pool_id !== event.window.pool_id)),
              ),
              event.window,
            ],
          }));
          break;
        case "usage":
          setUsageSamples((prev) =>
            mergeUsageSamples(
              prev,
              [event.sample],
              Date.now() - RANGE_MS["90d"],
            ),
          );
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
      setReviewTurnId(null);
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
        item.id === ws.id
          ? {
              ...item,
              tasks: [
                created,
                ...item.tasks.filter((t) => t.id !== created.id),
              ],
            }
          : item,
      ),
    }));
    setCodePath(null);
    setReviewPath(null);
    setView("work");
    pushHistory("work", ws.id, created.id);
  }, [notify, pushHistory]);

  const createChildTask = useCallback(
    async (
      parentId: string,
      kind: Exclude<TaskKind, "root">,
      title?: string,
      anchor?: string,
    ) => {
      const ownerWs = snapshotRef.current.workspaces.find((ws) =>
        ws.tasks.some((t) => t.id === parentId),
      );
      const parent = ownerWs?.tasks.find((t) => t.id === parentId);
      if (!ownerWs || !parent) return;
      if (parent.parent_id) {
        notify("暂不支持嵌套创建子会话");
        return;
      }
      let created: Task;
      if (isTauri()) {
        try {
          created = await desktop.createChildTask(
            parentId,
            kind,
            title,
            anchor,
          );
        } catch (err) {
          reportError(err);
          return;
        }
      } else {
        created = createDraftTask(snapshotRef.current, {
          parent_id: parent.id,
          kind,
          title: title?.trim() || (kind === "side" ? "新旁聊" : "新子代理任务"),
          profile_id: parent.profile_id,
          model: parent.model,
          effort: parent.effort,
          mode: parent.mode,
          dir: kind === "subagent" ? "tree" : "current",
        });
      }
      setCollapsedParents((prev) => {
        if (!prev.has(parentId)) return prev;
        const next = new Set(prev);
        next.delete(parentId);
        return next;
      });
      setSnapshot((prev) => ({
        ...prev,
        active_workspace: ownerWs.id,
        active_task: created.id,
        workspaces: prev.workspaces.map((item) =>
          item.id === ownerWs.id
            ? {
                ...item,
                tasks: [
                  created,
                  ...item.tasks.filter((t) => t.id !== created.id),
                ],
              }
            : item,
        ),
      }));
      setCodePath(null);
      setReviewPath(null);
      setView("work");
      pushHistory("work", ownerWs.id, created.id);
      notify(kind === "side" ? "已新建旁聊" : "已新建子代理会话");
    },
    [notify, pushHistory, reportError],
  );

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
                  effort: edit.effort,
                  mode: edit.mode,
                  dir: t.turns.length === 0 ? edit.dir : t.dir,
                };
              case "rename":
                return { ...t, title: edit.title };
              case "pin":
                return { ...t, group: edit.pinned ? "已置顶" : "今天" };
              case "read":
                return { ...t, unread: false };
              case "settle":
                return {
                  ...t,
                  settled: edit.settled,
                  unread: edit.unread ?? t.unread,
                };
              case "update_queued":
                return {
                  ...t,
                  queue: t.queue.map((q) =>
                    q.id === edit.entry.id ? edit.entry : q,
                  ),
                };
              case "move_queued": {
                const queue = t.queue.slice();
                const index = queue.findIndex((q) => q.id === edit.id);
                if (index >= 0)
                  queue.splice(edit.position, 0, ...queue.splice(index, 1));
                return { ...t, queue };
              }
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
              case "review_sent": {
                const sentAt = new Date().toISOString();
                return {
                  ...t,
                  files: t.files.map((file) => ({
                    ...file,
                    comments: file.comments.map((comment) =>
                      edit.comments.some(
                        (receipt) =>
                          receipt.path === file.path &&
                          receipt.time === comment.time &&
                          receipt.revision === comment.revision &&
                          receipt.text === comment.text,
                      )
                        ? { ...comment, sent_at: sentAt }
                        : comment,
                    ),
                  })),
                };
              }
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
        profiles: prev.profiles.some((p) => p.id === profile.id)
          ? prev.profiles.map((p) => (p.id === profile.id ? profile : p))
          : [...prev.profiles, profile],
      }));
    },
    [],
  );

  const updateProfile = useCallback(
    async (profile: DesktopSnapshot["profiles"][number]) => {
      addProfile(isTauri() ? await desktop.updateProfile(profile) : profile);
      return true;
    },
    [addProfile],
  );

  const deleteProfile = useCallback(async (profileId: string) => {
    if (isTauri()) await desktop.deleteProfile(profileId);
    setSnapshot((previous) => ({
      ...previous,
      profiles: previous.profiles.filter((profile) => profile.id !== profileId),
    }));
    return true;
  }, []);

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
    async (
      input: SendInput,
      delivery?: "queue" | "steer" | "interrupt",
    ): Promise<boolean> => {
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
          const isSteer =
            snap.preferences.send_mode === "steer" && existing.state === "run";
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
                            queue: isSteer
                              ? [entry, ...t.queue]
                              : [...t.queue, entry],
                          },
                    ),
                  },
            ),
          }));
          notify(
            isSteer ? "预览模式：已按立即插话加入队首" : "预览模式：已加入排队",
          );
          return true;
        }
        const newTurn = {
          id: crypto.randomUUID(),
          prompt: trimmed || "分析引用的内容",
          refs: input.refs,
          profile_id: input.profile_id,
          model: input.model,
          effort: input.effort,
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
          pending_approvals: [],
          native_session_id: null,
          snapshot_ref: null,
        };
        if (existing.state === "closed") {
          const created = createDraftTask(snap, {
            title: (trimmed || "新会话").slice(0, 24),
            profile_id: input.profile_id,
            model: input.model,
            effort: input.effort,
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
        const messageId = crypto.randomUUID();
        const result = await desktop.send(input, delivery, messageId);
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
          const retried = await desktop.send(
            { ...input, conflict: choice },
            delivery,
            messageId,
          );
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
        else if (result.kind === "steered") notify("已立即插话");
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

  const showReview = useCallback((path?: string, turnId?: string) => {
    setReviewPath(path ?? null);
    setReviewTurnId(turnId ?? null);
    setView("review");
  }, []);

  const showCode = useCallback((path: string | null, line?: number | null) => {
    setCodePath(path);
    setCodeLine(path !== null ? (line ?? null) : null);
    if (path !== null) setInspector(null);
  }, []);

  const toggleDetails = useCallback(() => {
    setDetailsMode((prev) => {
      if (prev === "auto") {
        return typeof window !== "undefined" && window.innerWidth < 1280
          ? "on"
          : "off";
      }
      return prev === "on" ? "off" : "on";
    });
  }, []);

  const handleToggleCode = useCallback(() => {
    if (codePath !== null) {
      showCode(null);
      return;
    }
    const current = taskRef.current;
    const lastTurn = current?.turns[current.turns.length - 1];
    const candidate =
      current?.files[0]?.path ??
      lastTurn?.changed_files[0]?.path ??
      lastTurn?.planned_file ??
      "";
    showCode(candidate);
  }, [codePath, showCode]);

  const showTerminal = useCallback(
    (open: boolean, nextScript?: ProjectScript, command?: string) => {
      setTerminalOpen(open);
      const currentTask = taskRef.current;
      if (open && (nextScript || command) && currentTask) {
        setScript({
          name: nextScript ?? "dev",
          id: crypto.randomUUID(),
          taskId: currentTask.id,
          command,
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
        ...(!target.parent_id
          ? [
              {
                label: "新建旁聊",
                icon: <Icon name="comment" size={14} />,
                run: () => void createChildTask(target.id, "side"),
              },
              {
                label: "分派子代理",
                icon: <Icon name="rel" size={14} />,
                run: () => void createChildTask(target.id, "subagent"),
              },
            ]
          : []),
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
        const pick = sidebarOrderRef.current[idx];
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
    codeLine,
    reviewPath,
    reviewTurnId,
    terminalOpen,
    script,
    navigate,
    openTask,
    newTask,
    createChildTask,
    pickWorkspace,
    switchWorkspace,
    editTask,
    refreshTask,
    editWorkspace,
    updatePreferences:
      updatePreferences as unknown as ViewProps["updatePreferences"],
    addProfile,
    send,
    loadEarlier,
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
      for (const t of [
        ...sidebarPartition.active,
        ...sidebarPartition.settled,
      ]) {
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
    sidebarPartition.active,
    sidebarPartition.settled,
    snapshot.preferences.theme,
    updatePreferences,
    workspace,
  ]);

  const paletteSearch = useCallback(
    async (query: string): Promise<PaletteItem[]> => {
      const currentTask = taskRef.current;
      const currentWs = workspaceRef.current;
      const trimmed = query.trim();
      if (!trimmed) return [];
      const q = trimmed.toLowerCase();
      const results: PaletteItem[] = [];

      if (isTauri()) {
        const [hits, paths, contents] = await Promise.all([
          desktop
            .globalSearch(trimmed, currentWs?.id, true, 20)
            .catch(() => []),
          currentTask
            ? desktop.files(currentTask.id, trimmed).catch(() => [])
            : Promise.resolve([]),
          currentTask && trimmed.length >= 2
            ? desktop
                .searchFileContents(currentTask.id, trimmed, 12)
                .catch(() => [])
            : Promise.resolve([]),
        ]);

        for (const hit of hits) {
          if (hit.kind === "note") {
            results.push({
              id: `fts-note-${hit.note_id ?? hit.title}`,
              group: "笔记正文",
              label: hit.title,
              detail: hit.snippet || undefined,
              run: () => navigate("notes"),
            });
          } else if (hit.task_id) {
            const taskId = hit.task_id;
            results.push({
              id: `fts-task-${taskId}-${hit.turn_id ?? "root"}`,
              group: "会话记录",
              label: hit.title || "会话",
              detail: hit.snippet || undefined,
              run: () => openTask(taskId, "work"),
            });
          }
        }

        if (currentTask) {
          for (const path of paths.slice(0, 10)) {
            results.push({
              id: `file-${path}`,
              group: "文件",
              label: path.split(/[\\/]/).pop() ?? path,
              detail: path,
              run: () => {
                openTask(currentTask.id, "work");
                showCode(path);
              },
            });
          }
          for (const m of contents.slice(0, 10)) {
            results.push({
              id: `grep-${m.path}-${m.line}`,
              group: "代码内容",
              label: `${m.path.split(/[\\/]/).pop() ?? m.path}:${m.line}`,
              detail: `${m.path} · ${m.text}`,
              run: () => {
                openTask(currentTask.id, "work");
                showCode(m.path, m.line);
              },
            });
          }
        }
        return results;
      }

      if (currentWs) {
        for (const t of currentWs.tasks) {
          const hitTurn = t.turns.find(
            (tn) =>
              tn.prompt.toLowerCase().includes(q) ||
              tn.reply.toLowerCase().includes(q),
          );
          if (hitTurn) {
            const snippet = (
              hitTurn.prompt.toLowerCase().includes(q)
                ? hitTurn.prompt
                : hitTurn.reply
            ).slice(0, 80);
            results.push({
              id: `fts-task-${t.id}-${hitTurn.id}`,
              group: "会话记录",
              label: t.title || "会话",
              detail: snippet,
              run: () => openTask(t.id, "work"),
            });
          }
        }
        for (const n of currentWs.notes) {
          if (
            n.title.toLowerCase().includes(q) ||
            n.body_md.toLowerCase().includes(q)
          ) {
            results.push({
              id: `fts-note-${n.id}`,
              group: "笔记正文",
              label: n.title,
              detail: n.body_md.slice(0, 80),
              run: () => navigate("notes"),
            });
          }
        }
      }

      if (currentTask) {
        const set = new Set<string>();
        for (const f of currentTask.files) set.add(f.path);
        for (const t of currentWs?.tasks ?? []) {
          for (const f of t.files) set.add(f.path);
        }
        for (const path of Array.from(set)
          .filter((p) => p.toLowerCase().includes(q))
          .slice(0, 12)) {
          results.push({
            id: `file-${path}`,
            group: "文件",
            label: path.split(/[\\/]/).pop() ?? path,
            detail: path,
            run: () => {
              openTask(currentTask.id, "work");
              showCode(path);
            },
          });
        }
      }
      return results;
    },
    [navigate, openTask, showCode],
  );

  const unreadCount = workspace
    ? workspace.tasks.filter((t) => t.unread || t.state === "ask").length
    : 0;
  const notesCount = workspace ? workspace.notes.length : 0;
  const autosCount = workspace ? workspace.automations.length : 0;
  const runningCount = workspace
    ? workspace.tasks.filter((t) => t.state === "run").length
    : 0;
  const totals = diffTotals(task);
  const activeProfile =
    snapshot.profiles.find((p) => p.id === task?.profile_id) ?? null;
  const showInspectorHere = Boolean(
    inspector && (view === "work" || view === "review"),
  );
  const isOnboarding = view === "onboarding";
  const isExistingConversation =
    view === "work" && Boolean(task) && !isNewTask(task);
  const detailsOpen =
    detailsMode === "on" || (detailsMode === "auto" && isWideViewport);
  const contextUsage = task ? estimateContextPct(task) : null;

  const settleTask = useCallback(
    async (targetId: string): Promise<boolean> => {
      const ownerWs = snapshotRef.current.workspaces.find((ws) =>
        ws.tasks.some((t) => t.id === targetId),
      );
      const prev = ownerWs?.tasks.find((t) => t.id === targetId);
      if (!prev || prev.settled) return false;
      const prevSettled = prev.settled;
      const prevUnread = prev.unread;
      const prevTitle = prev.title || "新会话";

      const applyLocal = (settled: boolean, unread: boolean) => {
        setSnapshot((snap) => ({
          ...snap,
          workspaces: snap.workspaces.map((ws) => ({
            ...ws,
            tasks: ws.tasks.map((t) =>
              t.id === targetId ? { ...t, settled, unread } : t,
            ),
          })),
        }));
      };

      applyLocal(true, false);
      try {
        if (isTauri()) {
          await desktop.editTask(targetId, {
            kind: "settle",
            settled: true,
            unread: false,
          });
          await refreshTask(targetId);
        }
      } catch (err) {
        applyLocal(prevSettled, prevUnread);
        reportError(err);
        return false;
      }

      notify(`已沉淀「${prevTitle}」`, async () => {
        applyLocal(prevSettled, prevUnread);
        try {
          if (isTauri()) {
            await desktop.editTask(targetId, {
              kind: "settle",
              settled: prevSettled,
              unread: prevUnread,
            });
            await refreshTask(targetId);
          }
        } catch (err) {
          applyLocal(true, false);
          throw err;
        }
      });
      return true;
    },
    [notify, refreshTask, reportError],
  );

  const restoreTask = useCallback(
    async (targetId: string): Promise<boolean> => {
      const ownerWs = snapshotRef.current.workspaces.find((ws) =>
        ws.tasks.some((t) => t.id === targetId),
      );
      const prev = ownerWs?.tasks.find((t) => t.id === targetId);
      if (!prev || prev.state === "closed") return false;
      const prevSettled = prev.settled;
      const prevUnread = prev.unread;
      const nextUnread = prev.state === "done" ? true : prev.unread;
      if (!prevSettled && nextUnread === prevUnread) return false;
      const prevTitle = prev.title || "新会话";

      const applyLocal = (settled: boolean, unread: boolean) => {
        setSnapshot((snap) => ({
          ...snap,
          workspaces: snap.workspaces.map((ws) => ({
            ...ws,
            tasks: ws.tasks.map((t) =>
              t.id === targetId ? { ...t, settled, unread } : t,
            ),
          })),
        }));
      };

      applyLocal(false, nextUnread);
      try {
        if (isTauri()) {
          await desktop.editTask(targetId, {
            kind: "settle",
            settled: false,
            unread: nextUnread,
          });
          await refreshTask(targetId);
        }
      } catch (err) {
        applyLocal(prevSettled, prevUnread);
        reportError(err);
        return false;
      }

      notify(`已移回进行中「${prevTitle}」`, async () => {
        applyLocal(prevSettled, prevUnread);
        try {
          if (isTauri()) {
            await desktop.editTask(targetId, {
              kind: "settle",
              settled: prevSettled,
              unread: prevUnread,
            });
            await refreshTask(targetId);
          }
        } catch (err) {
          applyLocal(false, nextUnread);
          throw err;
        }
      });
      return true;
    },
    [notify, refreshTask, reportError],
  );

  const settleDrag = useSettleDrag({
    zoneRef: szoneRef,
    listRef: slistRef,
    onSettle: settleTask,
    onRestore: restoreTask,
  });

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

  const openWorkspaceOptionsMenu = (anchor: HTMLElement) => {
    const entries: MenuEntry[] = [
      {
        label: "新建会话",
        hint: "Ctrl N",
        icon: <Icon name="plus" size={14} />,
        run: () => newTask(),
      },
      {
        label: "打开项目文件夹…",
        icon: <Icon name="folder" size={14} />,
        run: () => pickWorkspace(),
      },
      {
        label: "工作区设置",
        icon: <Icon name="gear" size={14} />,
        run: () => navigate("settings"),
      },
    ];
    menu(anchor, entries);
  };

  const openSideFilterMenu = (anchor: HTMLElement) => {
    menu(anchor, [
      {
        label: "显示全部会话",
        checked: sideFilter === "all",
        run: () => setSideFilter("all"),
      },
      {
        label: "仅显示运行中和未读",
        checked: sideFilter === "live",
        run: () => setSideFilter("live"),
      },
    ]);
  };

  const renderSidebarRow = (
    item: Task,
    dragMode?: "settle" | "restore",
    isChild = false,
  ) => {
    const isActive = view === "work" && task?.id === item.id;
    const prof = snapshot.profiles.find((p) => p.id === item.profile_id);
    const lastTurn = item.turns[item.turns.length - 1];
    const children = isChild
      ? []
      : (sidebarPartition.childrenByParent.get(item.id) ?? []);
    const hasChildren = children.length > 0;
    const isCollapsed = collapsedParents.has(item.id);
    const lead =
      item.state === "run" ||
      item.state === "ask" ||
      item.state === "failed" ||
      item.state === "stop" ||
      item.state === "paused" ? (
        <Loader
          kind={stepAnimKind(item.state, item.title, lastTurn)}
          size={isChild ? 13 : 14}
        />
      ) : item.state === "wait" ? (
        <span className="st-wait-ic" title="排队中" />
      ) : item.state === "draft" ? (
        <span className="st-draft-ic" title="草稿" />
      ) : prof ? (
        <ProviderLogo provider={prof.provider} size={isChild ? 13 : 15} />
      ) : (
        <span className="st-done" title="已完成">
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M2 5.2l2.1 2.1L8 3.2" />
          </svg>
        </span>
      );
    const meta =
      item.state === "run" ? (
        <span className="mt rt">
          {fmtMmss(getElapsedSeconds(item, sidebarNowMs))}
        </span>
      ) : item.state === "ask" ? (
        <span className="mt wa">待审批</span>
      ) : item.state === "wait" ? (
        <span className="mt">排队</span>
      ) : item.state === "paused" ? (
        <span className="mt wa">已暂停</span>
      ) : item.state === "failed" ? (
        <span className="mt bad">失败</span>
      ) : item.state === "stop" ? (
        <span className="mt">已停止</span>
      ) : (
        <span className="mt">{relativeTime(item.updated_at)}</span>
      );
    const row = (
      <div
        key={item.id}
        role="button"
        tabIndex={0}
        draggable={false}
        data-task-id={item.id}
        data-settle-drag={
          !isChild && dragMode === "settle" ? "true" : undefined
        }
        data-settle-drag-back={
          !isChild && dragMode === "restore" ? "true" : undefined
        }
        className={`sess${isChild ? " child" : ""}${isActive ? " act" : ""}${item.unread ? " unread" : ""}`}
        data-tip={item.branch || stateNames[item.state]}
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
        {hasChildren && (
          <button
            type="button"
            className={`s-chev${isCollapsed ? " collapsed" : ""}`}
            aria-label={isCollapsed ? "展开子会话" : "收起子会话"}
            aria-expanded={!isCollapsed}
            onClick={(event) => {
              event.stopPropagation();
              setCollapsedParents((prev) => {
                const next = new Set(prev);
                if (next.has(item.id)) next.delete(item.id);
                else next.add(item.id);
                return next;
              });
            }}
          >
            <Icon name="chev" />
          </button>
        )}
        <span className="lead">{lead}</span>
        {isChild && (
          <span
            className={`ckind ${item.kind === "side" ? "sidetag" : "subagent"}`}
          >
            {item.kind === "side" ? "旁聊" : "子代理"}
          </span>
        )}
        <span className="tt">{item.title || "新会话"}</span>
        {isPinnedTask(item) && <Icon name="pin" className="pin-ic" />}
        {item.unread && <span className="udot" />}
        {meta}
      </div>
    );
    if (!hasChildren || isCollapsed) return row;
    return (
      <div key={`tree-${item.id}`} className="tree-group">
        {row}
        <div className="tree-children">
          {children.map((child) => renderSidebarRow(child, undefined, true))}
        </div>
      </div>
    );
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
                    turns: t.turns.map((turn) =>
                      turn.id !== turnId
                        ? turn
                        : {
                            ...turn,
                            state: decision === "deny" ? "stop" : "run",
                            denied: decision === "deny",
                            approval: null,
                            pending_approvals: [],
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
    async (
      taskId: string,
      turnId: string,
      mode: "conversation" | "files" | "fork",
      revision?: string,
    ): Promise<boolean> => {
      if (!isTauri()) {
        notify("浏览器预览未连接真实 Git 转折点");
        return false;
      }
      try {
        const updated = await desktop.rollback(taskId, turnId, mode, revision);
        const owner = snapshotRef.current.workspaces.find((workspace) =>
          workspace.tasks.some((task) => task.id === taskId),
        );
        await refreshTask(updated.id, owner?.id);
        if (mode === "fork") openTask(updated.id);
        return true;
      } catch (err) {
        reportError(err);
        return false;
      }
    },
    [notify, openTask, refreshTask, reportError],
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
    async (taskId: string, path: string, turnId?: string): Promise<string> => {
      if (!isTauri()) {
        const target = workspaceRef.current?.tasks.find((t) => t.id === taskId);
        const files = turnId
          ? target?.turns.find((turn) => turn.id === turnId)?.changed_files
          : target?.files;
        return (
          files?.find((file) => file.path === path)?.hunks.join("\n") ?? ""
        );
      }
      return desktop.gitDiff(taskId, path, turnId);
    },
    [],
  );

  const handleRefreshGit = useCallback(
    async (taskId: string) => {
      if (!isTauri()) return;
      await desktop.gitRefresh(taskId);
      await refreshTask(taskId);
    },
    [refreshTask],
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
    async (
      taskId: string,
      target: "editor" | "folder",
      path?: string,
      line?: number,
    ) => {
      if (!isTauri()) {
        notify("浏览器预览不支持打开外部程序");
        return;
      }
      await desktop.openExternal(taskId, target, path, line);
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
      if (currentTask.mode === "ReadOnly" && nextProf.provider !== "codex") {
        notify("目标账号不支持只读模式");
        return false;
      }
      const status = accountStatus(nextProf.id);
      if (isTauri() && status?.state !== "connected") {
        notify(`目标账号${accountStateLabel(status)}`);
        return false;
      }
      const model = profileModels(nextProf)[0]?.id;
      if (!model) {
        notify("目标账号没有可用模型");
        return false;
      }
      try {
        await editTask(currentTask.id, {
          kind: "options",
          profile_id: nextProf.id,
          model,
          effort: null,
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
              shell?: string,
            ) => {
              let entry = terminalPoolRef.current.get(taskId);
              if (entry && !entry.closed && !shell) {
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
              if (entry && shell) {
                killTerminal(taskId);
                entry = undefined;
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
                    shell,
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
    height: 48,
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
          <Suspense fallback={null}>
            <OnboardingView {...viewProps} />
          </Suspense>
        </>
      ) : (
        <div
          className={`app ${showInspectorHere ? "withinsp" : ""} ${focusMode ? "focus" : ""} ${terminalOpen ? "tm" : ""}`.trim()}
        >
          <header data-tauri-drag-region>
            <button
              type="button"
              className="ib sbopen"
              data-tip="展开侧边栏 · Ctrl B"
              aria-label="展开侧边栏"
              onClick={() => setFocusMode(false)}
            >
              <Icon name="side" />
            </button>
            <div className="crumb" data-tauri-drag-region>
              <span>{workspace?.name ?? "未打开项目"}</span>
              <i>/</i>
              {view === "work" &&
                task?.parent_id &&
                (() => {
                  const parent = workspace?.tasks.find(
                    (item) => item.id === task.parent_id,
                  );
                  if (!parent) return null;
                  return (
                    <>
                      <button
                        type="button"
                        className="crumb-link"
                        onClick={() => openTask(parent.id, "work")}
                      >
                        {parent.title || "新会话"}
                      </button>
                      <i>/</i>
                    </>
                  );
                })()}
              <b>
                {view === "work"
                  ? task?.parent_id
                    ? task.title ||
                      (task.kind === "side" ? "新旁聊" : "新子代理任务")
                    : isNewTask(task)
                      ? "新会话"
                      : (task?.title ?? "新会话")
                  : VIEW_LABELS[view]}
              </b>
            </div>
            <div className="tools">
              {isExistingConversation && task && (
                <span className="hacts">
                  <button
                    type="button"
                    className={`ib ${detailsOpen && codePath === null && !showInspectorHere ? "on" : ""}`.trim()}
                    aria-label="会话详情"
                    aria-pressed={
                      detailsOpen && codePath === null && !showInspectorHere
                    }
                    data-tip="会话详情"
                    onClick={toggleDetails}
                  >
                    <Icon name="info" />
                  </button>
                  <button
                    type="button"
                    className={`ib ${codePath !== null ? "on" : ""}`.trim()}
                    aria-label="代码分栏"
                    aria-pressed={codePath !== null}
                    data-tip="代码分栏"
                    onClick={handleToggleCode}
                  >
                    <Icon name="insp" />
                  </button>
                  <button
                    type="button"
                    className="ib"
                    aria-label="会话选项"
                    data-tip="会话选项"
                    onClick={(event) => taskMenu(event.currentTarget, task)}
                  >
                    <Icon name="more" />
                  </button>
                  <span className="hsep" aria-hidden="true" />
                </span>
              )}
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
              {windowControls}
            </div>
          </header>

          <aside className="side" id="side">
            <div className="sbh">
              <button
                type="button"
                className="n"
                onClick={(event) => openWorkspaceMenu(event.currentTarget)}
              >
                <span className="ws-mark">
                  <BrandMark tile size={15} />
                </span>
                <span>{workspace?.name ?? "选择项目"}</span>
                <Icon name="down" className="down" />
              </button>
              <span className="sp" />
              <button
                type="button"
                className="ib wsmore"
                data-tip="工作区选项"
                aria-label="工作区选项"
                onClick={(event) =>
                  openWorkspaceOptionsMenu(event.currentTarget)
                }
              >
                <Icon name="more" />
              </button>
              <button
                type="button"
                className="ib"
                data-tip="收起侧边栏 · Ctrl B"
                aria-label="收起侧边栏"
                onClick={() => setFocusMode(true)}
              >
                <Icon name="side" />
              </button>
            </div>

            <div className="sbbody">
              <button
                type="button"
                className="field qa"
                onClick={() => setPaletteOpen(true)}
              >
                <Icon name="search" />
                <span>快速操作</span>
                <kbd>Ctrl K</kbd>
              </button>

              <nav className="nav" aria-label="主导航">
                <button
                  type="button"
                  className={view === "inbox" ? "act" : ""}
                  aria-label="收件箱"
                  onClick={() => navigate("inbox")}
                >
                  <span className="nic">
                    <Icon name="inbox" />
                  </span>
                  <span className="nl">收件箱</span>
                  {unreadCount > 0 && (
                    <span className="cnt">{unreadCount}</span>
                  )}
                </button>
                <button
                  type="button"
                  className={view === "notes" ? "act" : ""}
                  aria-label="笔记"
                  onClick={() => navigate("notes")}
                >
                  <span className="nic">
                    <Icon name="note" />
                  </span>
                  <span className="nl">笔记</span>
                  {notesCount > 0 && <span className="cnt">{notesCount}</span>}
                </button>
                <button
                  type="button"
                  className={view === "auto" ? "act" : ""}
                  aria-label="自动化"
                  onClick={() => navigate("auto")}
                >
                  <span className="nic">
                    <Icon name="clock" />
                  </span>
                  <span className="nl">自动化</span>
                  {autosCount > 0 && <span className="cnt">{autosCount}</span>}
                </button>
                <button
                  type="button"
                  className={view === "board" ? "act" : ""}
                  aria-label="并行看板"
                  onClick={() => navigate("board")}
                >
                  <span className="nic">
                    <Icon name="board" />
                  </span>
                  <span className="nl">并行看板</span>
                  {runningCount > 0 && (
                    <span className="cnt">{runningCount}</span>
                  )}
                </button>
              </nav>

              <div
                ref={slistRef}
                className={`sl${settleDrag.restorePhase === "armed" ? " restore-armed" : ""}${settleDrag.restorePhase === "over" ? " restore-over" : ""}`}
                id="slist"
              >
                <div className="sgrp-head">
                  <span>
                    进行中
                    {sidebarPartition.active.length > 0 && (
                      <span className="n">
                        {sidebarPartition.active.length}
                      </span>
                    )}
                  </span>
                  <span className="sgrp-acts">
                    <button
                      type="button"
                      className="ib"
                      aria-label="筛选会话"
                      data-tip="筛选"
                      onClick={(event) =>
                        openSideFilterMenu(event.currentTarget)
                      }
                    >
                      <Icon name="filter" size={13} />
                    </button>
                    <button
                      type="button"
                      className="ib"
                      aria-label="新建会话"
                      data-tip="新建会话 · Ctrl N"
                      onClick={() => void newTask().catch(reportError)}
                    >
                      <Icon name="plus" size={13} />
                    </button>
                  </span>
                </div>
                {sidebarPartition.active.length > 0 ? (
                  sidebarPartition.active.map((item) =>
                    renderSidebarRow(item, "settle"),
                  )
                ) : (
                  <div className="sgrp-empty">
                    {sideFilter === "live"
                      ? "暂无运行中或未读会话"
                      : "暂无进行中的会话"}
                  </div>
                )}
              </div>
            </div>

            <div
              ref={szoneRef}
              id="szone"
              className={`szone${settledOpen ? " open" : ""}${settleDrag.phase === "armed" ? " armed" : ""}${settleDrag.phase === "over" ? " over" : ""}${settleDrag.took ? " took" : ""}`}
            >
              <div className="sz-list">
                <div>
                  {sidebarPartition.settled.length > 0 ? (
                    sidebarPartition.settled.map((item) =>
                      renderSidebarRow(
                        item,
                        item.state !== "closed" ? "restore" : undefined,
                      ),
                    )
                  ) : (
                    <div className="sz-empty">
                      长按进行中的会话，拖到这里沉淀
                    </div>
                  )}
                </div>
              </div>
              <button
                type="button"
                className="sz-head"
                aria-expanded={settledOpen}
                onClick={() => setSettledOpen((v) => !v)}
              >
                <span className="sz-ic">
                  <Loader kind="settle" size={16} />
                </span>
                <span className="sz-t">已沉淀</span>
                <span
                  key={settleDrag.bumpSeq}
                  className={`s-cnt${settleDrag.bumpSeq > 0 ? " bump" : ""}`}
                >
                  {sidebarPartition.settled.length}
                </span>
                <span className="sp" />
                <Icon name="chev" />
              </button>
            </div>

            <div className="sfoot-wrap">
              <div className="sfoot-bar">
                <div className="thseg" role="group" aria-label="明暗">
                  <button
                    type="button"
                    className="tl"
                    aria-label="浅色"
                    aria-pressed={resolvedTheme === "light"}
                    data-tip="浅色"
                    onClick={() => void updatePreferences({ theme: "light" })}
                  >
                    <Icon name="sun" />
                  </button>
                  <button
                    type="button"
                    className="td"
                    aria-label="深色"
                    aria-pressed={resolvedTheme === "dark"}
                    data-tip="深色"
                    onClick={() => void updatePreferences({ theme: "dark" })}
                  >
                    <Icon name="moon" />
                  </button>
                </div>
                <button
                  type="button"
                  className="acct-me"
                  data-tip="用量与限制"
                  onClick={() => navigate("usage")}
                >
                  <span className="av">
                    {activeProfile && (
                      <ProviderLogo
                        provider={activeProfile.provider}
                        size={14}
                      />
                    )}
                  </span>
                  <span>
                    {activeProfile
                      ? providerNames[activeProfile.provider]
                      : "未添加账号"}
                  </span>
                </button>
                <button
                  type="button"
                  className="ib gearb"
                  data-tip="设置 · Ctrl ,"
                  aria-label="设置"
                  onClick={() => navigate("settings")}
                >
                  <svg
                    className="i"
                    viewBox="0 0 24 24"
                    style={{ strokeWidth: 1.7 }}
                    aria-hidden="true"
                  >
                    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                </button>
              </div>
            </div>
          </aside>

          <main className="views">
            {view === "work" && (
              <WorkView
                {...viewProps}
                detailsMode={detailsMode}
                onCloseDetails={() => setDetailsMode("off")}
                onApprove={handleApprove}
                onStop={handleStop}
                onRollback={handleRollback}
                onListFiles={handleListFiles}
                onReadFile={handleReadFile}
                onOpenExternal={handleOpenExternal}
              />
            )}
            {/* 本地加载很快，不显示占位 */}
            <Suspense fallback={null}>
              {view === "review" && (
                <ReviewView
                  {...viewProps}
                  onLoadDiff={handleDiff}
                  onRefreshGit={handleRefreshGit}
                />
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
                  usageStatus={usageStatus}
                  refreshing={usageRefreshing}
                  onRefresh={refreshUsage}
                  onSwitchProfile={handleSwitchProfile}
                />
              )}
              {view === "settings" && (
                <SettingsView
                  {...viewProps}
                  onUpdateProfile={updateProfile}
                  onDeleteProfile={deleteProfile}
                />
              )}
            </Suspense>
            {terminalOpen && (
              <Suspense fallback={null}>
                <TerminalPane {...viewProps} {...terminalCallbacks} />
              </Suspense>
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
              onRefreshGit={handleRefreshGit}
              onDiff={handleDiffLines}
            />
          )}

          <footer className="status" id="status">
            {(view === "work" || view === "review") && task && (
              <button
                type="button"
                onClick={() =>
                  showInspector(showInspectorHere ? null : "changes")
                }
              >
                <Icon name="branch" size={13} />
                <span>
                  {isNewTask(task)
                    ? "新会话 · 发送后创建工作树"
                    : `${task.branch || "未创建分支"} · ${task.dir === "tree" ? "工作树" : "主目录"}`}
                </span>
              </button>
            )}
            <span className="sp" />
            {(view === "work" || view === "review") &&
              task &&
              !isNewTask(task) && (
                <button
                  type="button"
                  onClick={() => navigate("usage")}
                  data-tip={
                    contextUsage?.used != null && contextUsage.window != null
                      ? `${contextUsage.estimated ? "估算 " : ""}${contextUsage.used.toLocaleString()} / ${contextUsage.window.toLocaleString()} Token`
                      : "提供方尚未报告当前模型的上下文用量"
                  }
                >
                  <span
                    className="ring"
                    aria-hidden="true"
                    style={{
                      background: `conic-gradient(var(--accent) 0 ${contextUsage?.percent ?? 0}%, var(--fill2) 0)`,
                    }}
                  />
                  <span>
                    上下文{" "}
                    {contextUsage?.percent == null
                      ? "未知"
                      : `${contextUsage.estimated ? "约 " : ""}${contextUsage.percent}%`}
                  </span>
                </button>
              )}
            <button
              type="button"
              className={terminalOpen ? "on" : ""}
              data-tip="终端 · Ctrl `"
              onClick={() => setTerminalOpen((v) => !v)}
            >
              <Icon name="term" size={13} />
              <span>终端</span>
            </button>
            <span style={{ padding: "0 8px" }}>UTF-8 · LF</span>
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
