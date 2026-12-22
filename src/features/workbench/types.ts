import type { ApprovalDecision } from "../../ipc";
import type { ViewProps } from "../context";

export type RollbackMode = "conversation" | "files" | "fork";

export interface WorkbenchCallbacks {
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
