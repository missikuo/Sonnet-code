import { AsciiBackground } from "./components/background/AsciiBackground";
import { useAsciiBackground, useBackgroundKind } from "./state/asciiBackground";
import {
  IllustrationBackground,
  SidebarArt,
  useIllustrationBackground,
} from "./components/illustrations/Illustrations";
import { applyAppearance, useAppearance } from "./state/appearance";
import {
  accountStateLabel,
  useProfileStatuses,
} from "./ipc/accounts";
import { isTauri } from "@tauri-apps/api/core";
import { WindowControls } from "./components/ui/WindowControls";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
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
  useSidebar,
  useFirstMountStagger,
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
  carriesContext,
  hasTaskDraft,
  live,
  operationAccountMismatch,
  providerNames,
  taskStateLabel,
  type InspectorTab,
  type MenuEntry,
  type NavTarget,
  type ProjectScript,
  type SettingsTab,
  type View,
  type ViewProps,
} from "./features/context";
import { useDraftOriginTaskId } from "./state/draftMemory";
import { Inspector, WorkView } from "./features/workbench";
import { UpdateNotice } from "./features/updater/UpdateNotice";
import {
  checkForUpdate,
  installUpdate,
  updaterSupported,
  useUpdater,
} from "./state/updater";
import { BranchPicker } from "./features/workbench/BranchPicker";
import { PaneResizer } from "./components/PaneResizer";
import {
  forgetTurnFeedback,
  pruneTurnFeedback,
} from "./features/workbench/feedback";
import {
  accountModelTarget,
  estimateContextPct,
  fmtMmss,
  getElapsedSeconds,
  isNewTask,
  limitExpiresAt,
  limitSummary,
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
  type Workspace,
  type WorkspaceEdit,
} from "./ipc";
import { mergeUsageSamples } from "./ipc/usage";
import { stageExcerpt } from "./ipc/excerpts";
import { RANGE_MS } from "./features/usage/format";
import {
  diffTotals,
  isPinnedTask,
  partitionSidebarTasks,
  relativeTime,
  resolveTheme,
  stripDiffHeaders,
  type SideFilter,
} from "./state/helpers";
import { createBrowserPreviewSnapshot } from "./state/previewSeed";
import { useSettleDrag } from "./state/useSettleDrag";
import {
  createDraftTask,
  emptySnapshot,
  subscribeToSystemTheme,
  subscribeToWideViewport,
  WIDE_DETAILS_QUERY,
} from "./state/appDefaults";
import { useToast } from "./state/useToast";
import {
  closePanelTab,
  isThreadTab,
  openPanel,
  threadIdOf,
  threadTab,
  readRightPanel,
  writeRightPanel,
  type RightPanelState,
} from "./state/rightPanel";
import {
  useGlobalShortcuts,
  type HistoryEntry,
} from "./state/useGlobalShortcuts";
import { usePaletteItems } from "./state/usePaletteItems";
import { useUsageData } from "./state/useUsageData";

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
// 设置以弹出式对话框呈现，叠在当前视图之上；首次打开时才加载
const SettingsDialog = lazy(() =>
  import("./features/settings").then((m) => ({ default: m.SettingsDialog })),
);
const TerminalPane = lazy(() =>
  import("./features/terminal").then((m) => ({ default: m.TerminalPane })),
);
const UsageView = lazy(() =>
  import("./features/usage").then((m) => ({ default: m.UsageView })),
);

const MAX_TERMINAL_BUFFER = 65_536;
const VIEW_LABELS: Record<View, string> = {
  work: "工作台",
  review: "代码审阅",
  board: "并行看板",
  inbox: "收件箱",
  notes: "笔记",
  auto: "自动化",
  usage: "用量",
  onboarding: "开始",
};

const sidebarClockListeners = new Set<() => void>();
let sidebarClockNow = Date.now();
let sidebarClockTimer: number | null = null;

function subscribeSidebarClock(listener: () => void): () => void {
  sidebarClockListeners.add(listener);
  if (sidebarClockTimer === null) {
    sidebarClockNow = Date.now();
    sidebarClockTimer = window.setInterval(() => {
      sidebarClockNow = Date.now();
      for (const cb of sidebarClockListeners) cb();
    }, durationMs.elapsedRefresh);
  }
  return () => {
    sidebarClockListeners.delete(listener);
    if (sidebarClockListeners.size === 0 && sidebarClockTimer !== null) {
      window.clearInterval(sidebarClockTimer);
      sidebarClockTimer = null;
    }
  };
}

const noopSubscribe = () => () => {};
const getSidebarClockNow = () => sidebarClockNow;

/** 仅刷新运行中会话的计时节点，避免每秒重渲染整棵 App 树。 */
const SidebarElapsed = memo(function SidebarElapsed({
  item,
  active,
}: {
  item: Task;
  active: boolean;
}) {
  const now = useSyncExternalStore(
    active ? subscribeSidebarClock : noopSubscribe,
    getSidebarClockNow,
    getSidebarClockNow,
  );
  return <span className="mt rt">{fmtMmss(getElapsedSeconds(item, now))}</span>;
});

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

export default function App() {
  const [snapshot, setSnapshot] = useState<DesktopSnapshot>(() => {
    const initial = isTauri()
      ? emptySnapshot()
      : createBrowserPreviewSnapshot();
    const mode = document.documentElement.dataset.themeMode;
    if (mode === "light" || mode === "dark") initial.preferences.theme = mode;
    return initial;
  });
  const [ready, setReady] = useState(!isTauri());
  const [view, setView] = useState<View>("work");
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 首次打开后保持挂载（关闭时由对话框自己播完退场动画再卸载内容）
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  // 右侧面板：打开 / 关闭与已开标签存本机，启动时恢复
  const [panel, setPanel] = useState<RightPanelState>(readRightPanel);
  useEffect(() => writeRightPanel(panel), [panel]);
  const inspector = panel.open ? (panel.active ?? "launcher") : null;
  const setInspector = useCallback(
    (tab: InspectorTab | null) => setPanel((p) => openPanel(p, tab)),
    [],
  );
  // 任务监控「固定」：只存本机，固定后切换会话 / 回到工作台时保持打开。
  const [inspectorPinned, setInspectorPinned] = useState<boolean>(() => {
    try {
      return localStorage.getItem("sonnet:inspector-pinned") === "1";
    } catch {
      return false;
    }
  });
  const [codePath, setCodePath] = useState<string | null>(null);
  const [codeLine, setCodeLine] = useState<number | null>(null);
  const [detailsMode, setDetailsMode] = useState<"auto" | "on" | "off">("auto");
  const [sideFilter, setSideFilter] = useState<SideFilter>("all");
  const [settledOpen, setSettledOpen] = useState(false);
  /** 正在侧栏里原地重命名的会话 */
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const renamingIdRef = useRef(renamingId);
  renamingIdRef.current = renamingId;
  const [collapsedParents, setCollapsedParents] = useState<Set<string>>(
    () => new Set(),
  );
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
  const showInspectorHere = Boolean(
    inspector && (view === "work" || view === "review"),
  );
  const sidebar = useSidebar(
    Boolean(menuState || dialog || paletteOpen || settingsOpen),
    showInspectorHere || (view === "work" && codePath !== null),
  );
  const { focusMode, setFocusMode, setClosed: closeDrawer } = sidebar;

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const viewRef = useRef(view);
  viewRef.current = view;
  const prefsSeqRef = useRef(0);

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

  const { theme, reduce_motion: prefersReducedMotion } = snapshot.preferences;
  const [asciiBackground] = useAsciiBackground();
  const [backgroundKind] = useBackgroundKind();
  const illustrationBackground = useIllustrationBackground();
  const [appearance] = useAppearance();
  const activeBgKind: "ascii" | "illustration" | "none" =
    !asciiBackground || !appearance.glass
      ? "none"
      : backgroundKind === "illustration"
        ? illustrationBackground
          ? "illustration"
          : "none"
        : "ascii";
  // 「视觉效果」关闭时与「减少动效」合并：都落到 .nomotion。
  const reduceMotion = prefersReducedMotion || !appearance.visualEffects;
  const resolvedTheme = useSyncExternalStore(subscribeToSystemTheme, () =>
    resolveTheme(theme),
  );
  const isWideViewport = useSyncExternalStore(
    subscribeToWideViewport,
    () => window.matchMedia(WIDE_DETAILS_QUERY).matches,
    () => true,
  );
  const pageVisible = useDocumentVisible();
  const profileStatuses = useProfileStatuses(snapshot.profiles);
  const profileKeys = snapshot.profiles.map((profile) => profile.id).join(",");
  const {
    usageSamples,
    setUsageSamples,
    usageStatus,
    usageRefreshing,
    refreshUsage,
  } = useUsageData({ ready, view, pageVisible, profileKeys, setSnapshot });
  useEffect(() => {
    if (!pageVisible) return;
    let timer: number;
    const scheduleExpiry = () => {
      const now = Date.now();
      const next = Math.min(...snapshot.limits.map(limitExpiresAt).filter((time) => time > now));
      if (!Number.isFinite(next)) return;
      timer = window.setTimeout(() => {
        setSnapshot((current) => ({ ...current }));
        scheduleExpiry();
      }, Math.max(1000, next - now));
    };
    scheduleExpiry();
    return () => window.clearTimeout(timer);
  }, [pageVisible, snapshot.limits]);
  // 所有项目里正在运行 / 待审批 / 排队的会话数：大于 0 时更新不自动重启
  const busyTaskCount = useMemo(
    () =>
      snapshot.workspaces.reduce(
        (n, ws) => n + ws.tasks.filter((t) => live(t)).length,
        0,
      ),
    [snapshot.workspaces],
  );
  // 应用更新：启动后静默检查一次，之后每隔几小时再查（只在打包后的桌面端）
  useEffect(() => {
    if (!ready || !updaterSupported()) return;
    const first = window.setTimeout(
      () => void checkForUpdate({ silent: true }),
      durationMs.updateCheckDelay,
    );
    const again = window.setInterval(
      () => void checkForUpdate({ silent: true }),
      durationMs.updateRecheck,
    );
    return () => {
      window.clearTimeout(first);
      window.clearInterval(again);
    };
  }, [ready]);
  // 用户选了「任务结束后重启」：等所有会话都空闲再安装
  const updatePhase = useUpdater((s) => s.phase);
  const installWhenIdle = useUpdater((s) => s.installWhenIdle);
  useEffect(() => {
    if (installWhenIdle && updatePhase === "ready" && busyTaskCount === 0) {
      void installUpdate();
    }
  }, [installWhenIdle, updatePhase, busyTaskCount]);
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
  // 侧栏会话列表首屏错开入场（只在第一次出现会话时播一次）
  useFirstMountStagger(slistRef, ".sess", sidebarPartition.active.length > 0);
  const sidebarOrderRef = useRef<Task[]>([]);
  sidebarOrderRef.current = sidebarPartition.visibleOrder;
  const sidebarPartitionRef = useRef(sidebarPartition);
  sidebarPartitionRef.current = sidebarPartition;
  const lastLookRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const look = `${resolvedTheme}/${appearance.palette}/${appearance.glass}`;
    const prev = lastLookRef.current;
    lastLookRef.current = look;
    root.dataset.theme = resolvedTheme;
    root.dataset.themeMode = theme;
    applyAppearance(root, appearance);
    root.classList.toggle("nomotion", reduceMotion);
    // 主题 / 配色切换时做 160ms 颜色过渡；首帧和减少动效时跳过。
    if (prev === null || prev === look || reduceMotion) return;
    root.classList.add("theming");
    const id = window.setTimeout(
      () => root.classList.remove("theming"),
      durationMs.themeSwitch + 40,
    );
    return () => {
      window.clearTimeout(id);
      root.classList.remove("theming");
    };
  }, [theme, resolvedTheme, reduceMotion, appearance]);

  // 窗口级玻璃：只有系统材质确实生效时才把页面背景改透明（data-window-glass="on"），
  // 否则保持不透明窗口 + 应用内 backdrop-filter 模糊。
  useEffect(() => {
    const root = document.documentElement;
    let cancelled = false;
    if (!appearance.glass) root.dataset.windowGlass = "off";
    desktop
      .setWindowGlass(appearance.glass, resolvedTheme === "dark")
      .then((applied) => {
        if (!cancelled) root.dataset.windowGlass = applied ? "on" : "off";
      })
      .catch((error: unknown) => {
        if (!cancelled) root.dataset.windowGlass = "off";
        console.error("切换窗口玻璃失败", error);
      });
    return () => {
      cancelled = true;
    };
  }, [appearance.glass, resolvedTheme]);

  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem("sonnet-theme", theme);
    } catch {
      // Desktop preferences remain authoritative without a first-paint cache.
    }
  }, [ready, theme]);

  const { toast, notify, dismissToast, setToastPaused, triggerUndo, undoRef } =
    useToast();

  const reportError = useCallback(
    (error: unknown) => {
      const msg = error instanceof Error ? error.message : String(error);
      notify(msg, undefined, { force: true, tone: "error" });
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
          forgetTurnFeedback(event.task_id);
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
        case "reasoning_delta":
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
                        const current = turn.reasoning ?? "";
                        return current.length === event.offset
                          ? {
                              ...turn,
                              reasoning: current + event.text,
                              reasoning_ms: event.reasoning_ms,
                            }
                          : turn;
                      }),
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
    (next: NavTarget, tab?: SettingsTab) => {
      closeDrawer(true);
      if (tab) setSettingsTab(tab);
      if (next === "settings") {
        // 设置以弹出对话框打开，底下的视图保持不动
        setSettingsLoaded(true);
        setSettingsOpen(true);
        return;
      }
      setSettingsOpen(false);
      setView(next);
      if (next !== "work" && next !== "review") setInspector(null);
      pushHistory(
        next,
        workspaceRef.current?.id ?? null,
        snapshotRef.current.active_task,
      );
    },
    [pushHistory, closeDrawer],
  );

  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  const openTask = useCallback(
    (id: string, targetView: View = "work") => {
      closeDrawer(true);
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
      setSettingsOpen(false);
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
    [pushHistory, closeDrawer],
  );

  const newTask = useCallback(
    async (worktreeBase?: string) => {
      closeDrawer(true);
      const ws = workspaceRef.current;
      if (!ws) {
        notify("请先选择一个项目文件夹");
        return;
      }
      let created: Task;
      if (isTauri()) {
        created = await desktop.createTask(ws.id);
        if (worktreeBase) {
          await desktop.gitWorktreeBase(created.id, worktreeBase);
          await desktop.editTask(created.id, {
            kind: "options",
            profile_id: created.profile_id,
            model: created.model,
            effort: created.effort,
            mode: created.mode,
            dir: "tree",
          });
          created = { ...created, dir: "tree" };
        }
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
      setSettingsOpen(false);
      setView("work");
      pushHistory("work", ws.id, created.id);
    },
    [notify, pushHistory, closeDrawer],
  );

  const createChildTask = useCallback(
    async (
      parentId: string,
      kind: Exclude<TaskKind, "root">,
      title?: string,
      anchor?: string,
      opts?: { reply?: { name: string; text: string } },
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
          if (opts?.reply) {
            // 「就这条回复旁聊」：把这条回复作为引用放进旁聊输入框
            const attachment = await stageExcerpt(
              parentId,
              opts.reply.name,
              opts.reply.text,
            );
            await desktop.editTask(created.id, {
              kind: "draft",
              text: "",
              refs: [attachment],
            });
            created = { ...created, refs: [attachment] };
          }
        } catch (err) {
          reportError(err);
          return;
        }
      } else {
        created = createDraftTask(snapshotRef.current, {
          parent_id: parent.id,
          parent_turn_id: anchor,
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
      // 主区保持（或切到）父会话，子会话在右侧面板以标签打开
      const place = (prev: DesktopSnapshot): DesktopSnapshot => ({
        ...prev,
        active_workspace: ownerWs.id,
        active_task: parentId,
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
      });
      snapshotRef.current = place(snapshotRef.current);
      setSnapshot(place);
      if (snapshotRef.current.active_task !== parentId || viewRef.current !== "work") {
        setCodePath(null);
        setReviewPath(null);
        setView("work");
        pushHistory("work", ownerWs.id, parentId);
      }
      setCodePath(null);
      setPanel((p) => openPanel(p, threadTab(created.id)));
      setPanelFocusToken((n) => n + 1);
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

  /** 移除项目：只取消登记（后端保留文件与会话记录）；移除的是当前项目时切到剩下的第一个 */
  const removeWorkspace = useCallback(
    async (id: string) => {
      if (isTauri()) await desktop.removeWorkspace(id);
      const prev = snapshotRef.current;
      const rest = prev.workspaces.filter((w) => w.id !== id);
      const wasActive = prev.active_workspace === id;
      const fallback = wasActive ? (rest[0] ?? null) : null;
      setSnapshot((current) => ({
        ...current,
        workspaces: current.workspaces.filter((w) => w.id !== id),
        ...(wasActive
          ? {
              active_workspace: fallback?.id ?? null,
              active_task: fallback?.tasks[0]?.id ?? null,
            }
          : {}),
      }));
      if (wasActive) {
        setCodePath(null);
        setReviewPath(null);
        if (fallback)
          pushHistory(viewRef.current, fallback.id, fallback.tasks[0]?.id ?? null);
      }
    },
    [pushHistory],
  );

  /** 从后端重新读取项目列表（导入会话、按路径添加项目后），保留内存里正在流式更新的会话 */
  const syncWorkspaces = useCallback(async () => {
    if (!isTauri()) return;
    const fresh = await desktop.load();
    setSnapshot((prev) => ({
      ...prev,
      workspaces: fresh.workspaces.map((loaded) => {
        const existing = prev.workspaces.find((w) => w.id === loaded.id);
        if (!existing) return loaded;
        return {
          ...loaded,
          tasks: loaded.tasks.map(
            (t) => existing.tasks.find((e) => e.id === t.id && live(e)) ?? t,
          ),
        };
      }),
    }));
  }, []);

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
              case "unread":
                return { ...t, unread: true };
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
              name: loadedWs.name,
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
            case "rename":
              return {
                ...ws,
                name:
                  edit.name.trim() ||
                  ws.path.split(/[\\/]/).filter(Boolean).pop() ||
                  ws.name,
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
      const snap = snapshotRef.current;
      const ownerWs = snap.workspaces.find((ws) =>
        ws.tasks.some((t) => t.id === input.task_id),
      );
      const existing = ownerWs?.tasks.find((t) => t.id === input.task_id);
      if (existing && carriesContext(existing) && existing.profile_id !== input.profile_id) {
        reportError(operationAccountMismatch);
        return false;
      }
      if (!isTauri()) {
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
            isSteer ? "预览模式：已按引导加入队首" : "预览模式：已加入排队",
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
        else if (result.kind === "steered") notify("已引导");
        return true;
      } catch (err) {
        reportError(err);
        return false;
      }
    },
    [notify, openTask, pushHistory, refreshTask, reportError],
  );

  const unpinInspector = useCallback(() => {
    setInspectorPinned(false);
    try {
      localStorage.setItem("sonnet:inspector-pinned", "0");
    } catch {
      // Ignore storage errors.
    }
  }, []);

  const showInspector = useCallback(
    (tab: InspectorTab | null) => {
      setInspector(tab);
      if (tab) setCodePath(null);
      // 用户主动收起右侧面板时同时取消固定，否则固定逻辑会立刻再打开它。
      else unpinInspector();
    },
    [setInspector, unpinInspector],
  );
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const [panelFocusToken, setPanelFocusToken] = useState(0);
  /** 右侧面板开关（Ctrl Alt B）：打开时恢复上次的标签，没有标签则显示启动器 */
  const toggleRightPanel = useCallback(() => {
    if (panelRef.current.open) {
      showInspector(null);
      return;
    }
    setCodePath(null);
    setPanel((p) => ({ ...p, open: true }));
    setPanelFocusToken((n) => n + 1);
  }, [showInspector]);
  /** 主区打开（或保持）父会话，子会话在右侧面板以标签打开 */
  const openChildInPanel = useCallback(
    (child: Task) => {
      if (!child.parent_id) return;
      if (snapshotRef.current.active_task !== child.parent_id || viewRef.current !== "work")
        openTask(child.parent_id, "work");
      setCodePath(null);
      setPanel((p) => openPanel(p, threadTab(child.id)));
      setPanelFocusToken((n) => n + 1);
      if (isTauri()) void desktop.editTask(child.id, { kind: "read" }).catch(() => {});
      setSnapshot((prev) => ({
        ...prev,
        workspaces: prev.workspaces.map((ws) => ({
          ...ws,
          tasks: ws.tasks.map((t) => (t.id === child.id ? { ...t, unread: false } : t)),
        })),
      }));
    },
    [openTask],
  );
  // 已删除的子会话不留空标签
  const allTaskIds = snapshot.workspaces
    .flatMap((ws) => ws.tasks.map((t) => t.id))
    .join(",");
  useEffect(() => {
    if (!ready) return;
    const ids = new Set(allTaskIds.split(","));
    setPanel((p) => {
      const stale = p.tabs.filter((tab) => {
        const id = threadIdOf(tab);
        return isThreadTab(tab) && id !== null && !ids.has(id);
      });
      return stale.reduce((next, tab) => closePanelTab(next, tab), p);
    });
  }, [allTaskIds, ready]);
  const closeTab = useCallback(
    (surface: Parameters<typeof closePanelTab>[1]) =>
      setPanel((p) => closePanelTab(p, surface)),
    [],
  );

  const showReview = useCallback((path?: string, turnId?: string) => {
    setReviewPath(path ?? null);
    setReviewTurnId(turnId ?? null);
    setView("review");
  }, []);

  const showCode = useCallback(
    (path: string | null, line?: number | null) => {
      setCodePath(path);
      setCodeLine(path !== null ? (line ?? null) : null);
      if (path !== null) setInspector(null);
    },
    [setInspector],
  );

  // 会话详情与右侧面板不再互斥：「自动」只在宽屏且右侧面板关着时默认展开，
  // 手动打开后两者可以同时显示（详情卡浮在主区右上角，不挤占布局）。
  const detailsOpen =
    codePath === null &&
    (detailsMode === "on" ||
      (detailsMode === "auto" && isWideViewport && !showInspectorHere));
  const toggleDetails = useCallback(() => {
    if (!detailsOpen) showCode(null);
    setDetailsMode(detailsOpen ? "off" : "on");
  }, [detailsOpen, showCode]);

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

  const menu = useCallback<ViewProps["menu"]>((anchor, entries, at) => {
    setMenuState((prev) =>
      prev?.anchorEl === anchor && !at
        ? null
        : {
            anchor: anchor.getBoundingClientRect(),
            anchorEl: anchor,
            point: at,
            entries,
          },
    );
  }, []);

  // —— 会话行动作：右键菜单、行内按钮、快捷键、命令面板共用 ——

  /** 改一条会话的沉淀 / 未读标记（只动本地快照） */
  const patchTaskLocal = useCallback(
    (targetId: string, patch: Partial<Pick<Task, "settled" | "unread">>) => {
      setSnapshot((snap) => ({
        ...snap,
        workspaces: snap.workspaces.map((ws) => ({
          ...ws,
          tasks: ws.tasks.map((t) =>
            t.id === targetId ? { ...t, ...patch } : t,
          ),
        })),
      }));
    },
    [],
  );

  const writeSettle = useCallback(
    async (targetId: string, settled: boolean, unread: boolean | null) => {
      if (!isTauri()) return;
      await desktop.editTask(targetId, { kind: "settle", settled, unread });
      await refreshTask(targetId);
    },
    [refreshTask],
  );

  /** 沉淀只由用户手动触发（拖入沉淀区 / 行内按钮 / 右键菜单 / Ctrl Shift S）。 */
  const settleTask = useCallback(
    async (targetId: string): Promise<boolean> => {
      const ownerWs = snapshotRef.current.workspaces.find((ws) =>
        ws.tasks.some((t) => t.id === targetId),
      );
      const prev = ownerWs?.tasks.find((t) => t.id === targetId);
      if (!prev || prev.settled || prev.parent_id) return false;
      const prevUnread = prev.unread;
      const prevTitle = prev.title || "新会话";

      // 沉淀的是当前打开的会话：选中跳到列表里的下一条（没有下一条就上一条）
      const wasOpen = snapshotRef.current.active_task === targetId;
      const roots = sidebarPartitionRef.current.active;
      const idx = roots.findIndex((t) => t.id === targetId);
      const advanceTo = wasOpen
        ? (roots[idx + 1] ?? roots[idx - 1] ?? null)
        : null;

      patchTaskLocal(targetId, { settled: true, unread: false });
      try {
        await writeSettle(targetId, true, false);
      } catch (err) {
        patchTaskLocal(targetId, { settled: false, unread: prevUnread });
        reportError(err);
        return false;
      }
      if (advanceTo) openTask(advanceTo.id, "work");

      notify(`已沉淀「${prevTitle}」`, async () => {
        patchTaskLocal(targetId, { settled: false, unread: prevUnread });
        try {
          await writeSettle(targetId, false, prevUnread);
        } catch (err) {
          patchTaskLocal(targetId, { settled: true, unread: false });
          throw err;
        }
        if (advanceTo && snapshotRef.current.active_task === advanceTo.id) {
          openTask(targetId, "work");
        }
      });
      return true;
    },
    [notify, openTask, patchTaskLocal, reportError, writeSettle],
  );

  /** 移回进行中：只清沉淀标记，未读状态保持原样。 */
  const restoreTask = useCallback(
    async (targetId: string): Promise<boolean> => {
      const ownerWs = snapshotRef.current.workspaces.find((ws) =>
        ws.tasks.some((t) => t.id === targetId),
      );
      const prev = ownerWs?.tasks.find((t) => t.id === targetId);
      if (!prev || !prev.settled || prev.state === "closed") return false;
      const prevTitle = prev.title || "新会话";

      patchTaskLocal(targetId, { settled: false });
      try {
        await writeSettle(targetId, false, null);
      } catch (err) {
        patchTaskLocal(targetId, { settled: true });
        reportError(err);
        return false;
      }

      notify(`已移回进行中「${prevTitle}」`, async () => {
        patchTaskLocal(targetId, { settled: true });
        try {
          await writeSettle(targetId, true, null);
        } catch (err) {
          patchTaskLocal(targetId, { settled: false });
          throw err;
        }
      });
      return true;
    },
    [notify, patchTaskLocal, reportError, writeSettle],
  );

  const toggleSettle = useCallback(
    (target: Task) =>
      target.settled ? restoreTask(target.id) : settleTask(target.id),
    [restoreTask, settleTask],
  );

  const togglePin = useCallback(
    (target: Task) =>
      editTask(target.id, {
        kind: "pin",
        pinned: target.group !== "已置顶",
      }),
    [editTask],
  );

  const toggleUnread = useCallback(
    (target: Task) =>
      editTask(target.id, { kind: target.unread ? "read" : "unread" }),
    [editTask],
  );

  const copyTaskId = useCallback(
    async (target: Task) => {
      await navigator.clipboard.writeText(target.id);
      notify("已复制会话 ID");
    },
    [notify],
  );

  /** 重命名：侧栏里看得见这一行就原地改，否则退回对话框。 */
  const startRename = useCallback(
    async (target: Task) => {
      const visibleRow = () =>
        Array.from(
          document.querySelectorAll<HTMLElement>(
            `.side .sess[data-task-id="${target.id}"]`,
          ),
        ).some((row) => row.getClientRects().length > 0);
      if (
        !visibleRow() &&
        sidebarPartitionRef.current.settled.some((t) => t.id === target.id)
      ) {
        setSettledOpen(true);
        setRenamingId(target.id);
        return;
      }
      if (visibleRow()) {
        setRenamingId(target.id);
        return;
      }
      const next = await prompt("重命名会话", target.title, "保存");
      if (next) await editTask(target.id, { kind: "rename", title: next });
    },
    [editTask, prompt],
  );

  const commitRename = useCallback(
    (target: Task, value: string) => {
      setRenamingId(null);
      const title = value.trim();
      if (!title || title === target.title) return;
      void editTask(target.id, { kind: "rename", title }).catch(reportError);
    },
    [editTask, reportError],
  );

  /** 删除：先确认（默认焦点在「取消」），删除后仍可在提示条里撤销。 */
  const deleteTaskFlow = useCallback(
    async (target: Task) => {
      if (live(target)) return;
      const ok = await confirm(
        `删除会话「${target.title || "新会话"}」？`,
        "对话记录会从列表移除，这个会话的赞踩评价会立即清除。删除后可在提示条里撤销恢复会话。",
        "删除",
        true,
      );
      if (!ok) return;
      const ownerWsId =
        snapshotRef.current.workspaces.find((ws) =>
          ws.tasks.some((t) => t.id === target.id),
        )?.id ?? workspaceRef.current?.id;
      if (!ownerWsId) return;
      const wasActive = snapshotRef.current.active_task === target.id;
      deletedTaskMetaRef.current.set(target.id, {
        workspaceId: ownerWsId,
        wasActive,
      });
      killTerminal(target.id);
      if (isTauri()) {
        await desktop.deleteTask(target.id);
        forgetTurnFeedback(target.id);
        setSnapshot((prev) => ({
          ...prev,
          workspaces: prev.workspaces.map((ws) => ({
            ...ws,
            tasks: ws.tasks.filter((t) => t.id !== target.id),
          })),
          active_task: prev.active_task === target.id ? null : prev.active_task,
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
              (prev.active_task === null && prev.active_workspace === destWsId)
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
          active_task: prev.active_task === target.id ? null : prev.active_task,
        }));
        notify(`已删除「${target.title}」`, () => {
          const meta = deletedTaskMetaRef.current.get(saved.id);
          deletedTaskMetaRef.current.delete(saved.id);
          const destWsId = meta?.workspaceId ?? ownerWsId;
          setSnapshot((prev) => ({
            ...prev,
            workspaces: prev.workspaces.map((ws) =>
              ws.id === destWsId ? { ...ws, tasks: [saved, ...ws.tasks] } : ws,
            ),
            active_task:
              meta?.wasActive ||
              (prev.active_task === null && prev.active_workspace === destWsId)
                ? saved.id
                : prev.active_task,
          }));
        });
      }
    },
    [confirm, killTerminal, notify],
  );

  const taskMenu = useCallback(
    (anchor: HTMLElement, target: Task, at?: { x: number; y: number }) => {
      const isRoot = !target.parent_id;
      const canSettle =
        isRoot && !isNewTask(target) && target.state !== "closed";
      const entries: MenuEntry[] = [
        {
          label: target.group === "已置顶" ? "取消置顶" : "置顶",
          icon: <Icon name="pin" size={14} />,
          run: () => togglePin(target),
        },
        ...(canSettle
          ? [
              target.settled
                ? {
                    label: "移回进行中",
                    hint: "Ctrl Shift S",
                    icon: <Icon name="undo" size={14} />,
                    run: () => void restoreTask(target.id),
                  }
                : {
                    label: "沉淀",
                    hint: "Ctrl Shift S",
                    icon: <Icon name="check" size={14} />,
                    run: () => void settleTask(target.id),
                  },
            ]
          : []),
        {
          label: target.unread ? "标为已读" : "标为未读",
          icon: <Icon name="inbox" size={14} />,
          run: () => toggleUnread(target),
        },
        { label: "", separator: true },
        {
          label: "重命名…",
          hint: "F2",
          icon: <Icon name="edit" size={14} />,
          run: () => startRename(target),
        },
        {
          label: "复制会话 ID",
          icon: <Icon name="copy" size={14} />,
          run: () => copyTaskId(target),
        },
        ...(isRoot
          ? [
              { label: "", separator: true },
              {
                label: "新建旁聊",
                icon: <Icon name="comment" size={14} />,
                run: () => void createChildTask(target.id, "side"),
              },
            ]
          : []),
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
        { label: "", separator: true },
        {
          label: "删除…",
          icon: <Icon name="trash" size={14} />,
          danger: true,
          disabled: live(target),
          run: () => deleteTaskFlow(target),
        },
      ];
      menu(anchor, entries, at);
    },
    [
      copyTaskId,
      createChildTask,
      deleteTaskFlow,
      menu,
      navigate,
      openTask,
      restoreTask,
      settleTask,
      showInspector,
      startRename,
      togglePin,
      toggleUnread,
    ],
  );

  const stoppingTurns = useRef(new Set<string>());
  const handleStop = useCallback(
    async (
      taskId: string,
      turnId: string,
      waiting = false,
    ): Promise<boolean> => {
      if (stoppingTurns.current.has(turnId)) return false;
      stoppingTurns.current.add(turnId);
      try {
        if (isTauri()) {
          if (waiting) await desktop.cancelWaitingTurn(taskId, turnId);
          else await desktop.stop(taskId, turnId);
        } else {
          const current = snapshotRef.current.workspaces
            .flatMap((ws) => ws.tasks)
            .find((task) => task.id === taskId);
          if (
            !current ||
            current.turns.at(-1)?.id !== turnId ||
            (waiting
              ? current.state !== "wait"
              : !["run", "ask"].includes(current.state))
          ) {
            throw new Error(
              waiting && current?.state === "run"
                ? "该轮次已开始执行。如需中断，请使用停止按钮"
                : "该轮次已不在可取消或停止的状态",
            );
          }
          setSnapshot((prev) => ({
            ...prev,
            workspaces: prev.workspaces.map((ws) => ({
              ...ws,
              tasks: ws.tasks.map((t) =>
                t.id !== taskId ||
                t.turns.at(-1)?.id !== turnId ||
                t.state !== current.state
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
        }
        if (waiting) notify("已取消目录等待");
        return true;
      } catch (err) {
        reportError(err);
        return false;
      } finally {
        try {
          await refreshTask(taskId);
        } catch (err) {
          reportError(err);
        } finally {
          stoppingTurns.current.delete(turnId);
        }
      }
    },
    [notify, refreshTask, reportError],
  );

  useGlobalShortcuts({
    view,
    setView,
    task,
    workspace,
    menuState,
    setMenuState,
    dialog,
    paletteOpen,
    setPaletteOpen,
    setFocusMode,
    inspector,
    showInspector,
    toggleRightPanel,
    dismissPane: () => {
      if (showInspectorHere) showInspector(null);
      else if (view === "work" && codePath !== null) showCode(null);
      else if (view === "work" && detailsOpen) setDetailsMode("off");
      else return false;
      return true;
    },
    setTerminalOpen,
    setSnapshot,
    undoRef,
    triggerUndo,
    sidebarOrderRef,
    historyRef,
    historyIdxRef,
    navigate,
    openTask,
    newTask,
    editTask,
    prompt,
    reportError,
    handleStop,
    toggleSettle,
    startRename,
  });
  const selectingTaskModel = useRef(false);
  const selectTaskModel = useCallback<ViewProps["selectTaskModel"]>(
    async (taskId, profileId, model, effort = null) => {
      if (selectingTaskModel.current) return false;
      const readTask = () =>
        snapshotRef.current.workspaces
          .flatMap((ws) => ws.tasks)
          .find((task) => task.id === taskId);
      const selection = (current: Task, requestedModel?: string) => {
        if (live(current)) throw new Error("运行或排队期间无法切换账号或模型");
        if (current.state === "closed") throw new Error("会话已关闭，无法切换账号或模型");
        const snapshot = snapshotRef.current;
        const profile = snapshot.profiles.find((p) => p.id === profileId);
        if (!profile) throw new Error("目标账号已移除");
        const target = accountModelTarget(snapshot, profile, current, requestedModel);
        if (target.model === undefined) throw new Error(target.reason);
        return { ...target, account: `${providerNames[profile.provider]} · ${profile.label}` };
      };
      selectingTaskModel.current = true;
      try {
        const current = readTask();
        if (!current) throw new Error("请先选择一个会话");
        const target = selection(current, model);
        const switchingAccount = current.profile_id !== profileId;
        if (switchingAccount && carriesContext(current)) {
          const history = current.turns.length > 0
            ? "会话的工作目录和分支、任务目标、相关历史消息、工具输入或结果、变更路径及历史引用的文本摘要。历史图片仅提供名称。"
            : "";
          const parentContext = current.parent_id
            ? "下次发送时，目标账号会收到父会话标题、分支，以及相关消息、轮次状态、工具输入或结果和变更路径的摘要。"
            : "";
          const followups = current.queue.length
            ? `本次切换会保留 ${current.queue.length} 条追问。通过目标账号继续会话后，队列可按原顺序执行。`
            : "";
          const allowed = await confirm(
            "切换账号并交接上下文？",
            `目标账号为 ${target.account}，模型为 ${target.label}。${history ? `下次发送时，Sonnet 将向目标账号提供${history}` : ""}${parentContext}${followups}`,
            "确认切换",
          );
          if (!allowed) return false;
          const latest = isTauri() ? await desktop.getTask(current.id, 1) : readTask();
          if (
            !latest ||
            latest.turns.at(-1)?.id !== current.turns.at(-1)?.id ||
            latest.state !== current.state ||
            latest.profile_id !== current.profile_id ||
            latest.model !== current.model ||
            latest.mode !== current.mode ||
            latest.dir !== current.dir ||
            latest.parent_id !== current.parent_id ||
            latest.parent_turn_id !== current.parent_turn_id ||
            latest.queue.length !== current.queue.length ||
            latest.queue.some((entry, index) => entry.id !== current.queue[index].id) ||
            selection(latest, target.model).account !== target.account
          ) {
            throw new Error("会话或目标账号已变化，请重新选择");
          }
        }
        await editTask(current.id, {
          kind: "options",
          profile_id: profileId,
          model: target.model,
          effort,
          mode: target.mode,
          dir: current.dir,
        });
        if (switchingAccount) notify(`已切换至 ${target.account} · ${target.label}`);
        return true;
      } catch (err) {
        reportError(err);
        return false;
      } finally {
        selectingTaskModel.current = false;
      }
    },
    [confirm, editTask, notify, reportError],
  );
  const viewProps: ViewProps = {
    snapshot,
    workspace,
    task,
    view,
    inspector,
    panelTabs: panel.tabs,
    closePanelTab: closeTab,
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
    removeWorkspace,
    syncWorkspaces,
    editTask,
    selectTaskModel,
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

  const paletteTaskActions = useMemo(
    () => ({
      toggleSettle,
      togglePin,
      toggleUnread,
      startRename,
      copyTaskId,
      deleteTask: deleteTaskFlow,
    }),
    [
      copyTaskId,
      deleteTaskFlow,
      startRename,
      toggleSettle,
      togglePin,
      toggleUnread,
    ],
  );
  const paletteItems = usePaletteItems({
    workspace,
    themePreference: snapshot.preferences.theme,
    sidebarActive: sidebarPartition.active,
    sidebarSettled: sidebarPartition.settled,
    navigate,
    newTask,
    openTask,
    pickWorkspace,
    updatePreferences,
    task: task && !isNewTask(task) ? task : null,
    taskActions: paletteTaskActions,
  });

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
  const isOnboarding = view === "onboarding";
  const toggleInspectorPin = useCallback(() => {
    setInspectorPinned((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("sonnet:inspector-pinned", next ? "1" : "0");
      } catch {
        // Ignore storage errors; the pin then only lasts for this session.
      }
      return next;
    });
  }, []);
  const pinnedTaskId = task && !isNewTask(task) ? task.id : null;
  useEffect(() => {
    if (!inspectorPinned || inspector !== null || codePath !== null) return;
    if ((view !== "work" && view !== "review") || !pinnedTaskId) return;
    // 固定时恢复到上次的标签（没有则显示启动器）
    setPanel((p) => ({ ...p, open: true }));
  }, [inspectorPinned, inspector, codePath, view, pinnedTaskId]);
  const isExistingConversation =
    view === "work" && Boolean(task) && !isNewTask(task);
  const contextUsage = task ? estimateContextPct(task) : null;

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
        label: "管理项目…",
        icon: <Icon name="gear" size={14} />,
        run: () => navigate("settings", "workspace"),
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
    const isRenaming = renamingId === item.id;
    const quickAct =
      isChild || isNewTask(item)
        ? null
        : dragMode === "settle"
          ? "settle"
          : dragMode === "restore"
            ? "restore"
            : null;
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
        <span className="st-wait-ic" data-tip="等待目录" />
      ) : item.state === "draft" ? (
        <span className="st-draft-ic" data-tip="草稿" />
      ) : prof ? (
        <ProviderLogo provider={prof.provider} size={isChild ? 13 : 15} />
      ) : (
        <span className="st-done" data-tip="已完成">
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M2 5.2l2.1 2.1L8 3.2" />
          </svg>
        </span>
      );
    const statusLabel = taskStateLabel(item);
    const showDraftChip =
      hasTaskDraft(item) &&
      !["run", "ask", "wait", "paused", "failed", "stop"].includes(item.state);
    const meta =
      item.state === "run" ? (
        <SidebarElapsed item={item} active={pageVisible} />
      ) : item.state === "ask" ? (
        <span className="mt wa">{statusLabel}</span>
      ) : item.state === "wait" ? (
        <span className="mt">等待目录</span>
      ) : item.state === "paused" ? (
        <span className="mt wa">已暂停</span>
      ) : item.state === "failed" ? (
        <span className="mt bad">失败</span>
      ) : item.state === "stop" ? (
        <span className="mt">已停止</span>
      ) : showDraftChip ? (
        <span className="draft-chip">草稿</span>
      ) : (
        <span className="mt">{relativeTime(item.updated_at)}</span>
      );
    const row = (
      <div
        key={item.id}
        role="button"
        tabIndex={0}
        draggable={false}
        aria-current={isActive ? "page" : undefined}
        data-task-id={item.id}
        data-settle-drag={
          !isChild && dragMode === "settle" ? "true" : undefined
        }
        data-settle-drag-back={
          !isChild && dragMode === "restore" ? "true" : undefined
        }
        className={`sess${isChild ? " child" : ""}${isActive ? " act" : ""}${item.unread ? " unread" : ""}${isRenaming ? " renaming" : ""}`}
        data-tip={`${item.title || "新会话"} · ${item.branch || taskStateLabel(item)}`}
        onClick={(event) => {
          if (isRenaming) return;
          // 子会话：主区留在父会话，子会话在右侧面板打开；Ctrl 点击在主区打开
          if (isChild && item.parent_id && !(event.ctrlKey || event.metaKey)) {
            openChildInPanel(item);
            return;
          }
          openTask(item.id, "work");
        }}
        onKeyDown={(event) => {
          if (
            event.target !== event.currentTarget ||
            event.nativeEvent.isComposing
          )
            return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const rows = Array.from(
              sidebar.panel.current?.querySelectorAll<HTMLElement>(
                ".sess[data-task-id]",
              ) ?? [],
            ).filter((row) => row.getClientRects().length);
            const next =
              rows.indexOf(event.currentTarget) +
              (event.key === "ArrowDown" ? 1 : -1);
            rows[next]?.focus();
          } else if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openTask(item.id, "work");
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          taskMenu(event.currentTarget, item, {
            x: event.clientX,
            y: event.clientY,
          });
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
        {isRenaming ? (
          <input
            className="tt-edit"
            aria-label="会话名称"
            defaultValue={item.title || "新会话"}
            autoFocus
            spellCheck={false}
            onFocus={(event) => event.currentTarget.select()}
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.nativeEvent.isComposing) return;
              if (event.key !== "Enter" && event.key !== "Escape") return;
              event.preventDefault();
              // 结束编辑后把焦点还给这一行，键盘可以继续 ↑/↓
              const row = event.currentTarget.closest<HTMLElement>(".sess");
              if (event.key === "Enter")
                commitRename(item, event.currentTarget.value);
              else setRenamingId(null);
              requestAnimationFrame(() => {
                const active = document.activeElement;
                if (!active || active === document.body) row?.focus();
              });
            }}
            onBlur={(event) => {
              if (renamingIdRef.current === item.id)
                commitRename(item, event.currentTarget.value);
            }}
          />
        ) : (
          <span className="tt">{item.title || "新会话"}</span>
        )}
        {isPinnedTask(item) && <Icon name="pin" className="pin-ic" />}
        {item.unread && item.state !== "ask" && <span className="udot" />}
        {quickAct && !isRenaming && (
          <button
            type="button"
            className="s-act"
            aria-label={quickAct === "settle" ? "沉淀" : "移回进行中"}
            data-tip={
              quickAct === "settle"
                ? "沉淀 · Ctrl Shift S"
                : "移回进行中 · Ctrl Shift S"
            }
            onClick={(event) => {
              event.stopPropagation();
              void (quickAct === "settle"
                ? settleTask(item.id)
                : restoreTask(item.id));
            }}
          >
            <Icon name={quickAct === "settle" ? "check" : "undo"} size={12} />
            <span>{quickAct === "settle" ? "沉淀" : "移回"}</span>
          </button>
        )}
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
      if (!isTauri() && mode === "conversation") {
        const current = taskRef.current;
        if (
          !current ||
          current.id !== taskId ||
          live(current) ||
          current.state === "closed" ||
          (revision && revision !== current.turns.at(-1)?.id)
        )
          return false;
        const index = current.turns.findIndex((turn) => turn.id === turnId);
        if (index < 0) return false;
        const removed = current.turns[index];
        const turns = current.turns.slice(0, index);
        setSnapshot((prev) => ({
          ...prev,
          workspaces: prev.workspaces.map((ws) => ({
            ...ws,
            tasks: ws.tasks.map((item) =>
              item.id !== taskId
                ? item
                : {
                    ...item,
                    turns,
                    state: turns.at(-1)?.state ?? "draft",
                    draft: removed.prompt,
                    refs: removed.refs,
                    queue: [],
                  },
            ),
          })),
        }));
        return true;
      }
      if (!isTauri()) {
        notify("浏览器预览未连接真实 Git 转折点");
        return false;
      }
      try {
        const updated = await desktop.rollback(taskId, turnId, mode, revision);
        if (updated.id === taskId) {
          pruneTurnFeedback(
            taskId,
            updated.turns.map((turn) => turn.id),
          );
        }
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

  const draftOriginId = useDraftOriginTaskId();
  const returnDraftTask = useMemo(() => {
    if (!draftOriginId || !workspace) return null;
    if (view === "work" && task?.id === draftOriginId) return null;
    const found = workspace.tasks.find((item) => item.id === draftOriginId);
    return found && hasTaskDraft(found) ? found : null;
  }, [draftOriginId, task?.id, view, workspace]);

  const windowControls = <WindowControls onError={reportError} />;
  // 终端：右侧面板的「终端」标签显示时，终端挂在面板里，底部抽屉不再重复挂载同一个终端。
  const terminalInPanel = showInspectorHere && inspector === "terminal";
  const terminalDrawerOpen = terminalOpen && !terminalInPanel;

  // 输入框下方的一行 meta（审阅页则贴在正文卡底部）：
  // 工作区 · 本地/工作树 · 分支 · 上下文占用%。
  const statusMeta =
    (view === "work" || view === "review") && task ? (
      <div className="cmeta">
        {workspace && (
          <>
            <button
              type="button"
              className="cmeta-ws"
              data-tip="切换项目"
              onClick={(event) => openWorkspaceMenu(event.currentTarget)}
            >
              <Icon name="folder" size={13} />
              <span>{workspace.name}</span>
            </button>
            <i aria-hidden="true">·</i>
          </>
        )}
        <button
          type="button"
          data-tip="查看工作区变更"
          onClick={() => showInspector(showInspectorHere ? null : "changes")}
        >
          <Icon name="layers" size={13} />
          <span>{task.dir === "tree" ? "独立工作树" : "本地"}</span>
        </button>
        <i aria-hidden="true">·</i>
        <BranchPicker key={task.id} wb={viewProps} task={task} />
        {!isNewTask(task) && (
          <>
            <i aria-hidden="true">·</i>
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
                  background: `conic-gradient(var(--text-3) 0 ${contextUsage?.percent ?? 0}%, var(--fill-1) 0)`,
                }}
              />
              <span>
                上下文{" "}
                {contextUsage?.percent == null
                  ? "未知"
                  : `${contextUsage.estimated ? "约 " : ""}${contextUsage.percent}%`}
              </span>
            </button>
          </>
        )}
      </div>
    ) : null;

  if (!ready) return null;

  return (
    <div className={isOnboarding ? "onboarding" : ""}>
      {isOnboarding ? (
        <>
          {isTauri() && (
            <div data-tauri-drag-region className="window-dragbar">
              {windowControls}
            </div>
          )}
          <Suspense fallback={null}>
            <OnboardingView {...viewProps} />
          </Suspense>
        </>
      ) : (
        <div
          className={`app ${showInspectorHere ? "withinsp" : ""} ${focusMode ? "focus" : ""} ${terminalDrawerOpen ? "tm" : ""}`.trim()}
          data-sidebar={sidebar.compact ? "overlay" : "docked"}
          data-bg={activeBgKind}
        >
          {activeBgKind === "ascii" && (
            <AsciiBackground reduceMotion={reduceMotion} />
          )}
          {activeBgKind === "illustration" && illustrationBackground && (
            <IllustrationBackground art={illustrationBackground} />
          )}
          {sidebar.drawer && (
            <div
              className="drawer-shade"
              aria-hidden="true"
              onClick={() => closeDrawer(true)}
            />
          )}
          <aside
            className="side"
            id="side"
            ref={sidebar.panel}
            role={sidebar.drawer ? "dialog" : undefined}
            aria-modal={sidebar.drawer || undefined}
            aria-label="项目与会话"
          >
            {/* 侧栏底部的导入插画：在所有内容下面、不接收点击 */}
            <SidebarArt />
            <div className="sbh" data-tauri-drag-region>
              <button
                type="button"
                className="n"
                onClick={(event) => openWorkspaceMenu(event.currentTarget)}
              >
                <span className="ws-mark">
                  <BrandMark size={20} />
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
                data-tip="搜索与快速操作 · Ctrl K"
                aria-label="搜索与快速操作"
                onClick={() => setPaletteOpen(true)}
              >
                <Icon name="search" />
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
              <nav className="nav" aria-label="主导航">
                <button
                  type="button"
                  className="nav-new"
                  aria-label="新任务"
                  data-tip="新任务 · Ctrl N"
                  onClick={() => void newTask().catch(reportError)}
                >
                  <span className="nic">
                    <Icon name="plus" />
                  </span>
                  <span className="nl">新任务</span>
                </button>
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
                      把进行中的会话拖到这里，或悬停点「沉淀」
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
              <UpdateNotice busyCount={busyTaskCount} confirm={confirm} />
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
                  aria-label="切换账号与查看额度"
                  data-tip={
                    activeProfile
                      ? `${providerNames[activeProfile.provider]} · ${activeProfile.label}`
                      : "选择账号"
                  }
                  onClick={(event) => {
                    // 切换的是当前会话的账号：没有会话 / 运行中 / 已关闭时整组不可选，顶部一行写明原因
                    const lockReason = !task
                      ? "先打开一个会话，再为它切换账号"
                      : live(task)
                        ? "会话运行或排队中，结束后才能切换账号"
                        : task.state === "closed"
                          ? "会话已关闭，不能切换账号"
                          : null;
                    const entries: MenuEntry[] = lockReason
                      ? [{ heading: true, label: lockReason }]
                      : [];
                    for (const profile of snapshot.profiles) {
                      const status = profileStatuses[profile.id];
                      const quota = limitSummary(
                        snapshot.limits.filter(
                          (limit) => limit.profile_id === profile.id,
                        ),
                      );
                      const target = task && profile.id !== activeProfile?.id
                        ? accountModelTarget(snapshot, profile, task)
                        : null;
                      const reason = target?.reason;
                      entries.push({
                        label: `${providerNames[profile.provider]} · ${profile.label}`,
                        account: true,
                        icon: (
                          <span className="account-option">
                            <ProviderLogo provider={profile.provider} size={15} />
                          </span>
                        ),
                        hint:
                          [quota || accountStateLabel(status), reason]
                            .filter(Boolean)
                            .join(" · "),
                        checked: profile.id === activeProfile?.id,
                        disabled: Boolean(lockReason || reason),
                        run: () => {
                          if (profile.id === activeProfile?.id || !target?.model) return;
                          return selectTaskModel(task?.id, profile.id, target.model);
                        },
                      });
                    }
                    entries.push(
                      {
                        label: "用量与限制",
                        icon: <Icon name="gauge" />,
                        run: () => navigate("usage"),
                      },
                      {
                        label: "管理智能体提供方…",
                        icon: <Icon name="gear" />,
                        run: () => navigate("settings", "accounts"),
                      },
                    );
                    menu(event.currentTarget, entries);
                  }}
                >
                  <span className="av">
                    {activeProfile ? (
                      <ProviderLogo
                        provider={activeProfile.provider}
                        size={14}
                      />
                    ) : (
                      <Icon name="plus" size={12} />
                    )}
                  </span>
                  <span>
                    {activeProfile
                      ? activeProfile.label
                      : snapshot.profiles.length
                        ? "选择账号"
                        : "添加账号"}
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
          {!focusMode && !sidebar.compact && (
            <PaneResizer
              pane="side"
              edge="right"
              label="调整侧边栏宽度"
              controls="side"
            />
          )}
          {showInspectorHere && !sidebar.drawer && (
            <PaneResizer
              pane="insp"
              edge="left"
              label="调整任务监控宽度"
              controls="insp"
            />
          )}

          <div className="mainc" inert={sidebar.drawer}>
            <header data-tauri-drag-region>
              <button
                type="button"
                className="ib sbopen"
                ref={sidebar.trigger}
                aria-expanded={!focusMode}
                aria-controls="side"
                data-tip="展开侧边栏 · Ctrl B"
                aria-label="展开侧边栏"
                onClick={() => setFocusMode(false)}
              >
                <Icon name="side" />
              </button>
              <div className="crumb" data-tauri-drag-region>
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
                {view === "work" ? (
                  <b>
                    {task?.parent_id
                      ? task.title ||
                        (task.kind === "side" ? "新旁聊" : "新子代理任务")
                      : isNewTask(task)
                        ? "新会话"
                        : (task?.title ?? "新会话")}
                  </b>
                ) : (
                  <>
                    {workspace && (
                      <>
                        <span className="crumb-ctx">{workspace.name}</span>
                        <i>/</i>
                      </>
                    )}
                    <span className="crumb-ctx">{VIEW_LABELS[view]}</span>
                  </>
                )}
              </div>
              <div className="tools">
                {returnDraftTask && (
                  <button
                    type="button"
                    className="btn ghost return-draft-btn"
                    data-tip={`返回「${returnDraftTask.title || "新会话"}」原草稿`}
                    onClick={() => openTask(returnDraftTask.id, "work")}
                  >
                    返回原草稿
                  </button>
                )}
                {isExistingConversation && task && (
                  <span className="hacts">
                    <button
                      type="button"
                      className={`ib ${detailsOpen ? "on" : ""}`.trim()}
                      aria-label="会话详情"
                      aria-pressed={detailsOpen}
                      aria-controls={detailsOpen ? "dcard" : undefined}
                      data-tip="会话详情"
                      onClick={toggleDetails}
                    >
                      <Icon name="details" />
                    </button>
                    <button
                      type="button"
                      className={`ib ${codePath !== null ? "on" : ""}`.trim()}
                      aria-label="代码分栏"
                      aria-pressed={codePath !== null}
                      data-tip="代码分栏"
                      onClick={handleToggleCode}
                    >
                      <Icon name="code" />
                    </button>
                    <button
                      type="button"
                      className="ib task-options"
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
                  className="ib hsearch"
                  data-tip="全局搜索 · Ctrl K"
                  aria-label="全局搜索"
                  onClick={() => setPaletteOpen(true)}
                >
                  <Icon name="search" />
                </button>
                {totals.count > 0 && (view === "work" || view === "review") && (
                  <button
                    type="button"
                    className={`chg ${showInspectorHere ? "on" : ""}`.trim()}
                    data-tip="变更栏 · Ctrl Shift B"
                    aria-expanded={showInspectorHere}
                    aria-controls={showInspectorHere ? "insp" : undefined}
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
                  className={`ib focus-toggle ${focusMode ? "on" : ""}`.trim()}
                  data-tip="专注模式 · Ctrl B"
                  aria-label="切换专注模式"
                  onClick={() => setFocusMode((v) => !v)}
                >
                  <Icon name="focus" />
                </button>
                <button
                  type="button"
                  className={`ib terminal-toggle ${terminalOpen ? "on" : ""}`.trim()}
                  data-tip="终端 · Ctrl `"
                  aria-label="切换终端"
                  aria-pressed={terminalOpen}
                  onClick={() => setTerminalOpen((v) => !v)}
                >
                  <Icon name="term" />
                </button>
                {(view === "work" || view === "review") &&
                  !showInspectorHere && (
                    <button
                      type="button"
                      className="ib rp-toggle"
                      data-tip="右侧面板 · Ctrl Alt B"
                      aria-label="打开右侧面板"
                      aria-expanded={false}
                      onClick={toggleRightPanel}
                    >
                      <Icon name="insp" />
                    </button>
                  )}
              </div>
            </header>

            <main className="views">
              {view === "work" && (
                <WorkView
                  {...viewProps}
                  composerMeta={statusMeta}
                  detailsMode={detailsOpen ? "on" : "off"}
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
                    onStop={handleStop}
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
                  />
                )}
              </Suspense>
              {terminalDrawerOpen && (
                <Suspense fallback={null}>
                  <TerminalPane {...viewProps} {...terminalCallbacks} />
                </Suspense>
              )}
            </main>
            {view === "review" && statusMeta && (
              <div className="cmeta-bar">{statusMeta}</div>
            )}
          </div>

          {showInspectorHere && (
            <Inspector
              {...viewProps}
              inspectorPinned={inspectorPinned}
              onToggleInspectorPin={toggleInspectorPin}
              panelFocusToken={panelFocusToken}
              terminalSlot={
                <Suspense fallback={null}>
                  <TerminalPane
                    {...viewProps}
                    {...terminalCallbacks}
                    terminalOpen
                    placement="panel"
                  />
                </Suspense>
              }
              onApprove={handleApprove}
              onStop={handleStop}
              onRollback={handleRollback}
              onCommit={handleCommit}
              onMerge={handleMerge}
              onDiscard={handleDiscard}
              onUndoDiscard={handleUndoDiscard}
              onRefreshGit={handleRefreshGit}
              onDiff={handleDiffLines}
            />
          )}
        </div>
      )}
      {/* 窗口按钮固定在整个窗口右上角，放在 .app 之外：模态框打开时 .app 会缩放 / 模糊，按钮不跟着动 */}
      {!isOnboarding && (
        <WindowControls onError={reportError} className="caption" />
      )}

      <Menu
        snapshot={snapshot}
        state={menuState}
        onClose={() => setMenuState(null)}
        onError={reportError}
      />
      {settingsLoaded && (
        <Suspense fallback={null}>
          <SettingsDialog
            {...viewProps}
            open={settingsOpen}
            onClose={closeSettings}
            onRefreshLimits={refreshUsage}
            refreshingLimits={usageRefreshing}
            onUpdateProfile={updateProfile}
            onDeleteProfile={deleteProfile}
          />
        </Suspense>
      )}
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
