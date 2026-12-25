import type { ReactNode } from "react";
import type { ApprovalDecision } from "../../ipc";
import type { ViewProps } from "../context";

export type RollbackMode = "conversation" | "files" | "fork";

export interface WorkbenchCallbacks {
  /** 输入框下方的一行 meta（工作区 · 本地/工作树 · 分支 · 上下文占用），由 App 提供 */
  composerMeta?: ReactNode;
  /** 任务监控（Inspector）是否固定：固定后切换会话保持打开 */
  inspectorPinned?: boolean;
  onToggleInspectorPin?: () => void;
  /** 右侧面板「终端」标签的内容（App 传入现有终端；没有终端时不提供，标签置灰） */
  terminalSlot?: ReactNode;
  /** 用户主动打开右侧面板时递增：面板据此把焦点移进来（单键快捷键立即可用）；启动时恢复不抢焦点 */
  panelFocusToken?: number;
  detailsMode?: "auto" | "on" | "off";
  onCloseDetails?: () => void;
  onApprove?: (
    taskId: string,
    turnId: string,
    requestId: string,
    decision: ApprovalDecision,
  ) => Promise<boolean | void> | boolean | void;
  onStop?: (
    taskId: string,
    turnId: string,
    waiting?: boolean,
  ) => Promise<boolean | void> | boolean | void;
  onRollback?: (
    taskId: string,
    turnId: string,
    mode: RollbackMode,
    revision?: string,
  ) => Promise<boolean | void> | boolean | void;
  onCommit?: (
    taskId: string,
    message: string,
    paths: string[],
  ) => Promise<boolean | void> | boolean | void;
  onMerge?: (taskId: string) => Promise<boolean | void> | boolean | void;
  onDiscard?: (taskId: string) => Promise<boolean | void> | boolean | void;
  onUndoDiscard?: (taskId: string) => Promise<boolean | void> | boolean | void;
  onRefreshGit?: (taskId: string) => Promise<void> | void;
  onListFiles?: (taskId: string, query: string) => Promise<string[]>;
  onReadFile?: (taskId: string, path: string) => Promise<string>;
  onDiff?: (taskId: string, path: string) => Promise<string[]>;
  onOpenExternal?: (
    taskId: string,
    target: "editor" | "folder",
    path?: string,
    line?: number,
  ) => Promise<void> | void;
}

export type WorkbenchProps = ViewProps & WorkbenchCallbacks;

export interface DetailItemDef {
  key: string;
  label: string;
  defaultOn: boolean;
}

export interface ParsedDiffLine {
  kind: "+" | "-" | " " | "@";
  oldLine: string;
  newLine: string;
  text: string;
}
