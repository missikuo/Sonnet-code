import { invoke } from "@tauri-apps/api/core";
import type {
  ApprovalDecision,
  DesktopSnapshot,
  Preferences,
  Provider,
  ProviderProfile,
  SendInput,
  SendResult,
  Task,
  TaskEdit,
  Workspace,
  WorkspaceEdit,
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
};
