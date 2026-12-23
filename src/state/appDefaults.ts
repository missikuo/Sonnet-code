// App 级别的纯函数：空快照、草稿会话、系统主题/窗口宽度订阅等。
import type { DesktopSnapshot, Task } from "../ipc";
import { defaultPreferences } from "./helpers";

export function emptySnapshot(): DesktopSnapshot {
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

export function subscribeToSystemTheme(onChange: () => void) {
  const query = window.matchMedia("(prefers-color-scheme: light)");
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * 会话详情「自动」展开的视口宽度：浮卡不挤占布局，所以只在居中的对话列右侧放得下整张卡时才默认展开
 * （侧栏 280 + 对话列 732 + 两侧各一张卡 ≈ 1640）；更窄时由用户手动打开、浮在对话上方。
 */
export const WIDE_DETAILS_QUERY = "(min-width: 1640px)";

export function subscribeToWideViewport(onChange: () => void) {
  const query = window.matchMedia(WIDE_DETAILS_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

export function hasOpenOverlay(): boolean {
  return Boolean(document.querySelector(".dlg.show, .pop.show, .pal.show, .set-modal"));
}

export function createDraftTask(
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
