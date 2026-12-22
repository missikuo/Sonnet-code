import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  TERMINAL_EVENT_NAME,
  type ApprovalDecision,
  type DesktopSnapshot,
  type DiscardStatus,
  type GitChange,
  type GitCommit,
  type MergePreview,
  type Preferences,
  type Provider,
  type ProviderProfile,
  type SendInput,
  type SendResult,
  type Task,
  type TaskEdit,
  type TaskKind,
  type TerminalOutputEvent,
  type Workspace,
  type WorkspaceEdit,
} from "./generated";

export const desktop = {
  load: () => invoke<DesktopSnapshot>("desktop_snapshot"),
  setActive: (workspaceId: string, taskId: string | null, visible: boolean) =>
    invoke<void>("set_active", { workspaceId, taskId, visible }),
  savePreferences: (preferences: Preferences) =>
    invoke<void>("save_preferences", { preferences }),
  openWorkspace: (path: string) =>
    invoke<Workspace>("open_workspace", { path }),
  editWorkspace: (workspaceId: string, edit: WorkspaceEdit) =>
    invoke<void>("edit_workspace", { workspaceId, edit }),
  addProfile: (provider: Provider, label: string, models: string[]) =>
    invoke<ProviderProfile>("add_profile", { provider, label, models }),
  login: (profileId: string) => invoke<void>("login_profile", { profileId }),
  createTask: (workspaceId: string) =>
    invoke<Task>("create_task", { workspaceId }),
  createChildTask: (parentId: string, kind: TaskKind, title?: string | null) =>
    invoke<Task>("create_child_task", {
      parentId,
      kind,
      title: title ?? null,
    }),
  getTask: (taskId: string) => invoke<Task>("get_task", { taskId }),
  editTask: (taskId: string, edit: TaskEdit) =>
    invoke<void>("edit_task", { taskId, edit }),
  deleteTask: (taskId: string) => invoke<void>("delete_task", { taskId }),
  undoDelete: (taskId: string) => invoke<Task>("undo_delete", { taskId }),
  send: (input: SendInput) => invoke<SendResult>("send_prompt", { input }),
  stop: (taskId: string, turnId: string) =>
    invoke<void>("stop_turn", { taskId, turnId }),
  approve: (
    taskId: string,
    turnId: string,
    requestId: string,
    decision: ApprovalDecision,
  ) => invoke<void>("decide_approval", { taskId, turnId, requestId, decision }),
  rollback: (taskId: string, turnId: string) =>
    invoke<void>("rollback_turn", { taskId, turnId }),
  files: (taskId: string, query: string) =>
    invoke<string[]>("list_files", { taskId, query }),
  readFile: (taskId: string, path: string) =>
    invoke<string>("read_file", { taskId, path }),
  openExternal: (taskId: string, target: "editor" | "folder") =>
    invoke<void>("open_external", { taskId, target }),
  gitChanges: (taskId: string) =>
    invoke<GitChange[]>("git_changes", { taskId }),
  gitDiff: (taskId: string, path: string) =>
    invoke<string>("git_diff", { taskId, path }),
  gitCommit: (taskId: string, paths: string[], message: string) =>
    invoke<string>("git_commit", { taskId, paths, message }),
  gitMergePrepare: (taskId: string) =>
    invoke<MergePreview>("git_merge_prepare", { taskId }),
  gitMerge: (planId: string) => invoke<string>("git_merge", { planId }),
  gitDiscard: (taskId: string) =>
    invoke<DiscardStatus>("git_discard", { taskId }),
  gitUndoDiscard: (taskId: string) =>
    invoke<void>("git_undo_discard", { taskId }),
  gitHistory: (taskId: string, limit?: number) =>
    invoke<GitCommit[]>("git_history", { taskId, limit: limit ?? null }),
  terminalOpen: (taskId: string, cols: number, rows: number) =>
    invoke<string>("terminal_open", { taskId, cols, rows }),
  terminalWrite: (terminalId: string, data: string) =>
    invoke<void>("terminal_write", { terminalId, data }),
  terminalResize: (terminalId: string, cols: number, rows: number) =>
    invoke<void>("terminal_resize", { terminalId, cols, rows }),
  terminalClose: (terminalId: string) =>
    invoke<void>("terminal_close", { terminalId }),
};

export const onTerminalOutput = (
  receive: (event: TerminalOutputEvent) => void,
) =>
  listen<TerminalOutputEvent>(TERMINAL_EVENT_NAME, ({ payload }) =>
    receive(payload),
  { target: "main" },
  );
