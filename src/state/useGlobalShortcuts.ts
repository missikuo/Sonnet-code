import {
  useEffect,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { DialogRequest, MenuState } from "../components/ui";
import {
  live,
  type InspectorTab,
  type View,
  type ViewProps,
} from "../features/context";
import {
  desktop,
  type DesktopSnapshot,
  type Task,
  type Workspace,
} from "../ipc";
import { hasOpenOverlay } from "./appDefaults";

/** 前进 / 后退（Alt+←/→）用的导航历史条目。 */
export interface HistoryEntry {
  view: View;
  workspaceId: string | null;
  taskId: string | null;
}

export interface GlobalShortcutDeps extends Pick<
  ViewProps,
  "navigate" | "openTask" | "newTask" | "editTask" | "prompt" | "reportError"
> {
  view: View;
  setView: Dispatch<SetStateAction<View>>;
  task: Task | null;
  workspace: Workspace | null;
  menuState: MenuState | null;
  setMenuState: Dispatch<SetStateAction<MenuState | null>>;
  dialog: DialogRequest | null;
  paletteOpen: boolean;
  setPaletteOpen: Dispatch<SetStateAction<boolean>>;
  setFocusMode: Dispatch<SetStateAction<boolean>>;
  inspector: InspectorTab | null;
  showInspector: ViewProps["showInspector"];
  toggleRightPanel: () => void;
  dismissPane: () => boolean;
  setTerminalOpen: Dispatch<SetStateAction<boolean>>;
  setSnapshot: Dispatch<SetStateAction<DesktopSnapshot>>;
  undoRef: MutableRefObject<(() => Promise<unknown> | void) | null>;
  triggerUndo: () => void;
  sidebarOrderRef: MutableRefObject<Task[]>;
  historyRef: MutableRefObject<HistoryEntry[]>;
  historyIdxRef: MutableRefObject<number>;
  handleStop: (taskId: string, turnId: string, waiting?: boolean) => Promise<unknown>;
  /** 沉淀 / 移回进行中（Ctrl Shift S） */
  toggleSettle: (task: Task) => Promise<unknown>;
  /** 重命名：侧栏可见时原地编辑（F2） */
  startRename: (task: Task) => Promise<unknown>;
}

/**
 * 全局快捷键（SPEC §7）：Ctrl K 命令面板、Ctrl N 新会话、Ctrl B 专注模式、
 * Ctrl Alt B 右侧面板（Ctrl Shift B 直接打开「变更」标签）、Ctrl ` 终端、Ctrl , 设置、Ctrl Z 撤销、Ctrl 1-9 切换会话、
 * Ctrl Shift S 沉淀 / 移回当前会话、Alt ←/→ 前进后退、F2 重命名、Esc 停止当前轮次或返回工作区。
 */
export function useGlobalShortcuts({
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
  dismissPane,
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
}: GlobalShortcutDeps) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        view === "onboarding" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229
      )
        return;
      if (event.repeat && (event.key === "Escape" || event.ctrlKey)) return;
      if (
        dialog ||
        document.querySelector(".set-modal:not([data-state='closing']), .scrim.show:not(.clear)")
      )
        return;

      const target = event.target as HTMLElement | null;
      const inEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable;

      if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (menuState) setMenuState(null);
        setPaletteOpen((v) => !v);
        return;
      }
      if (menuState || paletteOpen) return;
      if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === "n") {
        event.preventDefault();
        void newTask().catch(reportError);
        return;
      }
      // Ctrl Alt B：右侧面板开关（T3 Code）。必须排在 Ctrl B（专注模式）之前。
      if (
        event.ctrlKey &&
        event.altKey &&
        !event.shiftKey &&
        event.code === "KeyB"
      ) {
        if (view === "work" || view === "review") {
          event.preventDefault();
          toggleRightPanel();
        }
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
          showInspector(inspector ? null : "changes");
        }
        return;
      }
      if (
        event.ctrlKey &&
        event.shiftKey &&
        !event.altKey &&
        event.code === "KeyS"
      ) {
        if (task && !task.parent_id && task.turns.length > 0 && !inEditable) {
          event.preventDefault();
          void Promise.resolve(toggleSettle(task)).catch(reportError);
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
            showInspector(null);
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
        void Promise.resolve(startRename(task)).catch(reportError);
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
        if (target instanceof Element && target.closest(".term")) return;
        if (dismissPane()) {
          event.preventDefault();
          return;
        }
        if (view === "work" && task && live(task)) {
          const lastTurn = task.turns[task.turns.length - 1];
          if (lastTurn) {
            event.preventDefault();
            void handleStop(task.id, lastTurn.id, task.state === "wait");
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
    dismissPane,
    inspector,
    showInspector,
    toggleRightPanel,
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
    toggleSettle,
    startRename,
    view,
    workspace,
  ]);
}
