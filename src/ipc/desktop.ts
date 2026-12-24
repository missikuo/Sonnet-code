import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  TERMINAL_EVENT_NAME,
  type ApprovalDecision,
  type ApprovalRule,
  type CleanupOptions,
  type CleanupResult,
  type ContentMatch,
  type DatabaseMaintenanceResult,
  type DesktopSnapshot,
  type DevServerInfo,
  type DiagnosticsExport,
  type DiscardStatus,
  type ExternalSessionDetail,
  type ExternalSessionSummary,
  type FileEntry,
  type FileRange,
  type GitBranchRef,
  type GitChange,
  type GitCommit,
  type GitReviewScope,
  type GitFileAction,
  type FileChange,
  type HostDiagnostics,
  type McpServerInfo,
  type MergePreview,
  type Preferences,
  type ProjectScriptInfo,
  type Provider,
  type ProviderDiagnostic,
  type ProviderProfile,
  type PullRequestDetail,
  type PullRequestSummary,
  type Reference,
  type ResolvedWorkspaceDefaults,
  type RollbackPreview,
  type SearchHit,
  type SendInput,
  type SendResult,
  type SkillInfo,
  type SlashCommandInfo,
  type StorageReport,
  type Task,
  type TaskEdit,
  type TaskKind,
  type TerminalOutputEvent,
  type TurnFeedback,
  type UpdateCheckReport,
  type Workspace,
  type WorkspaceConfig,
  type WorkspaceConfigInput,
  type WorkspaceEdit,
} from "./generated";

export const desktop = {
  load: () => invoke<DesktopSnapshot>("desktop_snapshot"),
  /** 窗口级玻璃（Windows 11 Mica / Windows 10 Acrylic）；返回系统材质是否真的生效。浏览器预览里恒为 false。 */
  setWindowGlass: (enabled: boolean, dark?: boolean): Promise<boolean> =>
    isTauri() ? invoke<boolean>("set_window_glass", { enabled, dark: dark ?? null }) : Promise.resolve(false),
  setActive: (workspaceId: string, taskId: string | null, visible: boolean) =>
    invoke<void>("set_active", { workspaceId, taskId, visible }),
  savePreferences: (preferences: Preferences) =>
    invoke<void>("save_preferences", { preferences }),
  openWorkspace: (path: string) =>
    invoke<Workspace>("open_workspace", { path }),
  editWorkspace: (workspaceId: string, edit: WorkspaceEdit) =>
    invoke<void>("edit_workspace", { workspaceId, edit }),
  /** 只取消登记：不删除文件、工作树或会话记录；再次打开同一文件夹即恢复 */
  removeWorkspace: (workspaceId: string) =>
    invoke<void>("remove_workspace", { workspaceId }),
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
  cancelWaitingTurn: (taskId: string, turnId: string) =>
    invoke<void>("cancel_waiting_turn", { taskId, turnId }),
  approve: (
    taskId: string,
    turnId: string,
    requestId: string,
    decision: ApprovalDecision,
  ) => invoke<void>("decide_approval", { taskId, turnId, requestId, decision }),
  answerInput: (taskId: string, turnId: string, requestId: string, answers: Record<string, string[]> | null) =>
    invoke<void>("answer_user_input", { taskId, turnId, requestId, answers }),
  turnFeedback: (taskId: string) =>
    invoke<Partial<Record<string, TurnFeedback>>>("turn_feedback", { taskId }),
  setTurnFeedback: (taskId: string, turnId: string, value: TurnFeedback | null) =>
    invoke<void>("set_turn_feedback", { taskId, turnId, value }),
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
  openExternal: (taskId: string, target: "editor" | "folder", path?: string, line?: number) =>
    invoke<void>("open_external", { taskId, target, path: path ?? null, line: line ?? null }),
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
  gitRefs: (taskId: string) => invoke<GitBranchRef[]>("git_refs", { taskId }),
  gitWorktreeBase: (taskId: string, base: string | null = null) =>
    invoke<string | null>("git_worktree_base", { taskId, base }),
  gitSwitchBranch: (taskId: string, name: string, create: boolean, base?: string) =>
    invoke<string>("git_switch_branch", { taskId, name, create, base: base ?? null }),
  gitFetch: (taskId: string, remote?: string) =>
    invoke<string>("git_fetch", { taskId, remote: remote ?? null }),
  gitPull: (taskId: string) => invoke<string>("git_pull", { taskId }),
  gitPush: (taskId: string, setUpstream: boolean) =>
    invoke<string>("git_push", { taskId, setUpstream }),
  gitRestoreWorktree: (taskId: string) =>
    invoke<string>("git_restore_worktree", { taskId }),
  projectScripts: (taskId: string) =>
    invoke<ProjectScriptInfo[]>("project_scripts", { taskId }),
  globalSearch: (query: string, workspaceId?: string, includeSettled?: boolean, limit?: number) =>
    invoke<SearchHit[]>("global_search", {
      query,
      workspaceId: workspaceId ?? null,
      includeSettled: includeSettled ?? false,
      limit: limit ?? 40,
    }),
  terminalOpen: (taskId: string, cols: number, rows: number, shell?: string) =>
    invoke<string>("terminal_open", { taskId, cols, rows, shell: shell ?? null }),
  terminalShells: () => invoke<string[]>("terminal_shells"),
  terminalHistory: (taskId: string) =>
    invoke<string>("terminal_history", { taskId }),
  ghListPrs: (taskId: string, state?: string, limit?: number) =>
    invoke<PullRequestSummary[]>("gh_list_prs", {
      taskId,
      state: state ?? "open",
      limit: limit ?? 30,
    }),
  ghPrDetail: (taskId: string, number: number) =>
    invoke<PullRequestDetail>("gh_pr_detail", { taskId, number }),
  ghPrDiff: (taskId: string, number: number) =>
    invoke<string>("gh_pr_diff", { taskId, number }),
  ghCreatePr: (taskId: string, title: string, body: string, base?: string, draft?: boolean) =>
    invoke<string>("gh_create_pr", {
      taskId,
      title,
      body,
      base: base ?? null,
      draft: draft ?? false,
    }),
  ghPrComment: (taskId: string, number: number, body: string) =>
    invoke<void>("gh_pr_comment", { taskId, number, body }),
  listDirEntries: (taskId: string, relDir: string) =>
    invoke<FileEntry[]>("list_dir_entries", { taskId, relDir }),
  searchFileContents: (taskId: string, query: string, limit?: number) =>
    invoke<ContentMatch[]>("search_file_contents", { taskId, query, limit: limit ?? 80 }),
  readFileRange: (taskId: string, path: string, startLine: number, lineCount: number) =>
    invoke<FileRange>("read_file_range", { taskId, path, startLine, lineCount }),
  mcpServers: (taskId: string) =>
    invoke<McpServerInfo[]>("mcp_servers", { taskId }),
  listSkills: (taskId: string) => invoke<SkillInfo[]>("list_skills", { taskId }),
  slashCommands: (taskId: string) =>
    invoke<SlashCommandInfo[]>("slash_commands", { taskId }),
  workspaceConfig: (workspaceId: string) =>
    invoke<WorkspaceConfig>("workspace_config", { workspaceId }),
  saveWorkspaceConfig: (workspaceId: string, input: WorkspaceConfigInput) =>
    invoke<WorkspaceConfig>("save_workspace_config", { workspaceId, input }),
  resolvedWorkspaceDefaults: (workspaceId: string, taskId?: string) =>
    invoke<ResolvedWorkspaceDefaults>("resolved_workspace_defaults", {
      workspaceId,
      taskId: taskId ?? null,
    }),
  detectDevServers: (taskId: string) =>
    invoke<DevServerInfo[]>("detect_dev_servers", { taskId }),
  scanExternalSessions: (workspaceId?: string, limit?: number) =>
    invoke<ExternalSessionSummary[]>("scan_external_sessions", {
      workspaceId: workspaceId ?? null,
      limit: limit ?? 60,
    }),
  previewExternalSession: (path: string) =>
    invoke<ExternalSessionDetail>("preview_external_session", { path }),
  importExternalSession: (
    workspaceId: string,
    path: string,
    profileId: string,
    model: string,
  ) =>
    invoke<Task>("import_external_session", {
      workspaceId,
      path,
      profileId,
      model,
    }),
  providerDiagnostics: () =>
    invoke<ProviderDiagnostic[]>("provider_diagnostics"),
  hostDiagnostics: () => invoke<HostDiagnostics>("host_diagnostics"),
  storageReport: () => invoke<StorageReport>("storage_report"),
  cleanupStorage: (options: CleanupOptions) =>
    invoke<CleanupResult>("cleanup_storage", { options }),
  vacuumDatabase: () =>
    invoke<DatabaseMaintenanceResult>("vacuum_database"),
  checkUpdates: () => invoke<UpdateCheckReport>("check_updates"),
  exportDiagnosticsReport: () =>
    invoke<DiagnosticsExport>("export_diagnostics_report"),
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
