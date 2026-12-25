import type { ReactNode } from "react";
import type { ModelPickerData } from "../components/ui/ModelPicker";
import type { PermissionPickerData } from "../components/ui/PermissionPicker";
import type { PanelTab, PanelTarget } from "../state/rightPanel";
import type {
  DesktopSnapshot,
  Preferences,
  SendInput,
  Task,
  TaskEdit,
  TaskKind,
  Workspace,
  WorkspaceEdit,
} from "../ipc";

export type View =
  | "work"
  | "review"
  | "board"
  | "inbox"
  | "notes"
  | "auto"
  | "usage"
  | "onboarding";
/** 导航目标：普通视图，或以弹出式对话框打开的「设置」（不替换当前视图） */
export type NavTarget = View | "settings";
/** 右侧面板的打开目标：某个标签、启动器，或旧入口别名（见 state/rightPanel.ts） */
export type InspectorTab = PanelTarget;
export type SettingsTab =
  | "general"
  | "chat"
  | "accounts"
  | "workspace"
  | "keys"
  | "about"
  | "appearance"
  | "mcp"
  | "permissions"
  | "notifications"
  | "import"
  | "maintenance";
export type ProjectScript = "dev" | "test" | "build";

export interface MenuEntry {
  label: string;
  icon?: ReactNode;
  hint?: string;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  heading?: boolean;
  /** 分隔线（label 留空） */
  separator?: boolean;
  searchPlaceholder?: string;
  /** 首项带上它时，Menu 渲染 Codex 式模型选择器（components/ui/ModelPicker） */
  modelPicker?: ModelPickerData;
  /** 首项带上它时，Menu 渲染输入框权限开关（components/ui/PermissionPicker） */
  permissionPicker?: PermissionPickerData;
  account?: boolean;
  run?: () => void | Promise<unknown>;
}

export interface ViewProps {
  snapshot: DesktopSnapshot;
  workspace: Workspace | null;
  task: Task | null;
  view: View;
  /** 右侧面板：null = 关闭；"launcher" = 打开但未选标签；否则为当前标签 */
  inspector: PanelTab | "launcher" | null;
  /** 右侧面板已打开的标签（按打开顺序） */
  panelTabs: PanelTab[];
  closePanelTab: (surface: PanelTab) => void;
  settingsTab: SettingsTab;
  codePath: string | null;
  codeLine?: number | null;
  reviewPath: string | null;
  reviewTurnId?: string | null;
  terminalOpen: boolean;
  script: {
    name: ProjectScript;
    id: string;
    taskId: string;
    command?: string;
  } | null;
  navigate: (target: NavTarget, tab?: SettingsTab) => void;
  openTask: (id: string, view?: View) => void;
  newTask: (worktreeBase?: string) => Promise<void>;
  /**
   * 新建旁聊并在右侧面板以标签打开（主区不切走）。子代理由 Agent 在回合里自行分派，界面不提供手动入口。
   * reply：把这条回复作为引用放进子会话输入框。
   */
  createChildTask?: (
    parentId: string,
    kind: Exclude<TaskKind, "root">,
    title?: string,
    anchor?: string,
    opts?: { reply?: { name: string; text: string } },
  ) => Promise<void>;
  pickWorkspace: () => Promise<Workspace | null>;
  switchWorkspace: (id: string) => void;
  /** 移除项目（只取消登记，不删文件和会话记录） */
  removeWorkspace?: (id: string) => Promise<void>;
  /** 重新读取项目列表（导入会话或按路径添加项目之后） */
  syncWorkspaces?: () => Promise<void>;
  editTask: (id: string, edit: TaskEdit) => Promise<void>;
  selectTaskModel: (
    taskId: string | undefined,
    profileId: string,
    model?: string,
    effort?: string | null,
  ) => Promise<boolean>;
  refreshTask: (id: string) => Promise<void>;
  /** targetWorkspaceId 省略时作用于当前项目 */
  editWorkspace: (edit: WorkspaceEdit, targetWorkspaceId?: string) => Promise<void>;
  updatePreferences: (patch: Partial<Preferences>) => Promise<void>;
  addProfile: (profile: DesktopSnapshot["profiles"][number]) => void;
  send: (input: SendInput,delivery?:"queue"|"steer"|"interrupt") => Promise<boolean>;
  loadEarlier?: (id:string)=>Promise<void>;
  showInspector: (tab: InspectorTab | null) => void;
  showReview: (path?: string, turnId?: string) => void;
  showCode: (path: string | null, line?: number | null) => void;
  showTerminal: (
    open: boolean,
    script?: ProjectScript,
    command?: string,
  ) => void;
  scriptConsumed: (id: string) => void;
  /** at：右键时的光标位置，菜单在光标处弹出 */
  taskMenu: (anchor: HTMLElement, task: Task, at?: { x: number; y: number }) => void;
  menu: (
    anchor: HTMLElement,
    entries: MenuEntry[] | ((snapshot: DesktopSnapshot) => MenuEntry[]),
    at?: { x: number; y: number },
  ) => void;
  confirm: (
    title: string,
    body: string,
    action: string,
    danger?: boolean,
  ) => Promise<boolean>;
  prompt: (
    title: string,
    initial: string,
    action: string,
  ) => Promise<string | null>;
  notify: (message: string, undo?: () => Promise<unknown> | void) => void;
  reportError: (error: unknown) => void;
}

export interface TaskProps extends ViewProps {
  task: Task;
  workspace: Workspace;
}

export const live = (task: Task) => ["run", "ask", "wait"].includes(task.state);

export const operationAccountMismatch =
  "本次操作的账号与会话当前选择不一致。请先在模型选择器确认目标账号。";

export const carriesContext = (task: Task) =>
  task.turns.length > 0 || task.parent_id !== null;

export type RequestKind = "question" | "permit";

export const hasTaskDraft = (task: Task) =>
  task.draft.trim().length > 0 || task.refs.length > 0;

export const taskRequestKind = (task: Task): RequestKind | null => {
  if (task.state !== "ask") return null;
  const approval = task.turns[task.turns.length - 1]?.approval;
  if (!approval) return null;
  return approval.questions ? "question" : "permit";
};

export const taskStateLabel = (task: Task): string => {
  const kind = taskRequestKind(task);
  if (kind === "question") return "待回答";
  if (kind === "permit") return "待授权";
  if (task.state === "wait") return "等待目录";
  return stateNames[task.state];
};

export const taskRequestPreview = (task: Task): string => {
  const turn = task.turns[task.turns.length - 1];
  const approval = turn?.approval;
  const kind = taskRequestKind(task);
  if (kind === "question") {
    return (
      approval?.questions?.[0]?.question ||
      approval?.title ||
      "查看详情"
    );
  }
  if (kind === "permit") {
    return approval?.title || turn?.command || "查看详情";
  }
  if (task.state === "wait") {
    return "等待目录释放";
  }
  if (task.state === "failed" && turn?.error) {
    return turn.error;
  }
  return turn?.prompt || task.draft || "暂无指令内容";
};

export const providerNames = {
  codex: "Codex",
  antigravity: "Antigravity",
  pi: "Pi",
};

export const stateNames = {
  draft: "草稿",
  run: "运行中",
  ask: "待审批",
  wait: "排队中",
  done: "已完成",
  stop: "已停止",
  failed: "失败",
  paused: "已暂停",
  closed: "已归档",
};
