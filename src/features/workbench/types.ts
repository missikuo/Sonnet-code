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
  /** 自绘窗口按钮（无系统标题栏时），在 Inspector 打开时放到它的标题行右侧 */
  windowControls?: ReactNode;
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
