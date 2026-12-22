import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  TERMINAL_EVENT_NAME,
  type ApprovalDecision,
  type ApprovalRule,
  type DesktopSnapshot,
  type DiscardStatus,
  type GitChange,
  type GitCommit,
  type GitReviewScope,
  type GitFileAction,
  type FileChange,
  type MergePreview,
  type Preferences,
  type Provider,
  type ProviderProfile,
  type Reference,
  type RollbackPreview,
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
  updateProfile: (profile: ProviderProfile) => invoke<ProviderProfile>("update_profile", { profile }),
  deleteProfile: (profileId: string) => invoke<void>("delete_profile", { profileId }),
  createTask: (workspaceId: string) =>
    invoke<Task>("create_task", { workspaceId }),
  createChildTask: (parentId: string, kind: TaskKind, title?: string | null,anchor?:string) =>
    invoke<Task>("create_child_task", {
      parentId,anchor,
      kind,
      title: title ?? null,
    }),
  getTask: (taskId: string,count=40) => invoke<Task>("task_window", { taskId,count }),
  stageAttachment:(name:string,content:string)=>invoke<Reference>("stage_attachment",{name,content}),
  editTask: (taskId: string, edit: TaskEdit) =>
    invoke<void>("edit_task", { taskId, edit }),
  deleteTask: (taskId: string) => invoke<void>("delete_task", { taskId }),
  undoDelete: (taskId: string) => invoke<Task>("undo_delete", { taskId }),
  send: (input: SendInput, delivery?: "queue"|"interrupt"|"steer"|"promote", messageId:string=crypto.randomUUID()) => invoke<SendResult>("send_prompt", { input,delivery,messageId }),
  stop: (taskId: string, turnId: string) =>
    invoke<void>("stop_turn", { taskId, turnId }),
  approve: (
    taskId: string,
    turnId: string,
    requestId: string,
    decision: ApprovalDecision,
  ) => invoke<void>("decide_approval", { taskId, turnId, requestId, decision }),
  answerInput: (taskId: string, turnId: string, requestId: string, answers: Record<string, string[]> | null) =>
    invoke<void>("answer_user_input", { taskId, turnId, requestId, answers }),
  approvalRules: () => invoke<ApprovalRule[]>("approval_rules"),
  removeApprovalRule: (id: string) => invoke<void>("remove_approval_rule", { id }),
  executePlan: (taskId: string, turnId: string) => invoke<SendResult>("execute_plan", { taskId, turnId }),
  rollback: (taskId: string, turnId: string, mode: "conversation" | "files" | "fork" = "files", revision?: string) =>
    invoke<Task>("rollback_turn", { taskId, turnId, mode, revision }),
  rollbackPreview: (taskId: string, turnId: string, mode: "conversation" | "files" | "fork") =>
    invoke<RollbackPreview>("rollback_preview", { taskId, turnId, mode }),
  files: (taskId: string, query: string) =>
    invoke<string[]>("list_files", { taskId, query }),
  readFile: (taskId: string, path: string) =>
    invoke<string>("read_file", { taskId, path }),
  openExternal: (taskId: string, target: "editor" | "folder") =>
    invoke<void>("open_external", { taskId, target }),
  gitChanges: (taskId: string) =>
    invoke<GitChange[]>("git_changes", { taskId }),
  gitDiff: (taskId: string, path: string, turnId?: string) =>
    invoke<string>("git_diff", { taskId, path, turnId }),
  gitReviewFiles: (taskId: string, scope: GitReviewScope) =>
    invoke<FileChange[]>("git_review_files", { taskId, scope }),
  gitReviewDiff: (taskId: string, path: string, scope: GitReviewScope, ignoreWhitespace: boolean) =>
    invoke<string>("git_review_diff", { taskId, path, scope, ignoreWhitespace }),
  gitFileAction: (taskId: string, path: string, expectedPreview: string, action: GitFileAction) =>
    invoke<Task>("git_file_action", { taskId, path, expectedPreview, action }),
  gitRefresh: (taskId: string) => invoke<Task>("git_refresh", { taskId }),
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
