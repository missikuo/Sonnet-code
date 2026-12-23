// 右侧面板（原「任务监控」）：T3 式「打开一个面板」启动器 + 标签页。
// 打开 / 关闭与已开标签只存本机 localStorage（与面板宽度、固定状态同一处）。
import type { IconName } from "../components/visual";

/** 右侧面板里可打开的内容（每个一个标签页） */
export type PanelSurface =
  | "changes"
  | "plan"
  | "activity"
  | "terminal"
  | "subagents"
  | "side";

export interface PanelSurfaceMeta {
  id: PanelSurface;
  label: string;
  /** 启动器里的单键快捷键（面板获得焦点时生效） */
  key: string;
  icon: IconName;
}

/** 启动器顺序即标签默认顺序。单键互不冲突：D P A T S C。 */
export const PANEL_SURFACES: readonly PanelSurfaceMeta[] = [
  { id: "changes", label: "变更", key: "D", icon: "file" },
  { id: "plan", label: "计划", key: "P", icon: "note" },
  { id: "activity", label: "活动", key: "A", icon: "clock" },
  { id: "terminal", label: "终端", key: "T", icon: "term" },
  { id: "subagents", label: "子代理", key: "S", icon: "rel" },
  { id: "side", label: "旁聊", key: "C", icon: "comment" },
];

export const surfaceMeta = (id: PanelSurface): PanelSurfaceMeta =>
  PANEL_SURFACES.find((s) => s.id === id) ?? PANEL_SURFACES[0];

/** 子会话标签（旁聊 / 子代理的完整对话）：`thread:<会话 id>`，可同时开多个。 */
export type ThreadTab = `thread:${string}`;
/** 右侧面板里的一个标签：固定面板，或某个子会话 */
export type PanelTab = PanelSurface | ThreadTab;

export const threadTab = (taskId: string): ThreadTab => `thread:${taskId}`;
export const isThreadTab = (tab: unknown): tab is ThreadTab =>
  typeof tab === "string" && tab.startsWith("thread:") && tab.length > 7;
export const threadIdOf = (tab: PanelTab): string | null =>
  isThreadTab(tab) ? tab.slice(7) : null;

/** 旧入口（转折点 / 提交历史 / PR）落到哪个标签；"launcher" = 打开面板但不选标签。 */
export type PanelTarget =
  | PanelTab
  | "launcher"
  | "checkpoints"
  | "history"
  | "prs";

export function surfaceOf(target: PanelTarget): PanelTab | null {
  switch (target) {
    case "launcher":
      return null;
    case "checkpoints":
    case "history":
      return "activity";
    case "prs":
      return "changes";
    default:
      return target;
  }
}

export interface RightPanelState {
  open: boolean;
  tabs: PanelTab[];
  /** 当前标签；null = 显示启动器 */
  active: PanelTab | null;
}

export const RIGHT_PANEL_STORAGE_KEY = "sonnet:right-panel";
const CLOSED: RightPanelState = { open: false, tabs: [], active: null };
const isSurface = (v: unknown): v is PanelTab =>
  PANEL_SURFACES.some((s) => s.id === v) || isThreadTab(v);

export function readRightPanel(): RightPanelState {
  try {
    const raw = localStorage.getItem(RIGHT_PANEL_STORAGE_KEY);
    if (!raw) return CLOSED;
    const data = JSON.parse(raw) as Partial<RightPanelState> | null;
    const tabs = Array.isArray(data?.tabs)
      ? Array.from(new Set(data.tabs.filter(isSurface)))
      : [];
    const active =
      isSurface(data?.active) && tabs.includes(data.active) ? data.active : null;
    return { open: data?.open === true, tabs, active };
  } catch {
    return CLOSED;
  }
}

export function writeRightPanel(state: RightPanelState): void {
  try {
    localStorage.setItem(RIGHT_PANEL_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 存储不可用：只在本次运行内保持。
  }
}

/** 打开面板并切到目标标签（没有则追加）；target 为 null 时关闭面板（保留标签）。 */
export function openPanel(
  state: RightPanelState,
  target: PanelTarget | null,
): RightPanelState {
  if (target === null) return { ...state, open: false };
  const surface = surfaceOf(target);
  if (!surface) return { ...state, open: true, active: null };
  const tabs = state.tabs.includes(surface) ? state.tabs : [...state.tabs, surface];
  return { open: true, tabs, active: surface };
}

/** 关闭一个标签：当前标签被关时切到相邻标签，最后一个关掉后回到启动器。 */
export function closePanelTab(
  state: RightPanelState,
  surface: PanelTab,
): RightPanelState {
  const index = state.tabs.indexOf(surface);
  if (index < 0) return state;
  const tabs = state.tabs.filter((t) => t !== surface);
  const active =
    state.active === surface
      ? (tabs[Math.min(index, tabs.length - 1)] ?? null)
      : state.active;
  return { ...state, tabs, active };
}
