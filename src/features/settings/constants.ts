import type { ApprovalMode, Provider } from "../../ipc";
import type { SettingsTab } from "../context";

export type CanonicalSettingsTab =
  | "appearance"
  | "notifications"
  | "permissions"
  | "mcp"
  | "import"
  | "maintenance"
  | "general"
  | "chat"
  | "accounts"
  | "workspace"
  | "keys"
  | "about";

export type SettingsNavIconName =
  | "gear"
  | "shield"
  | "layers"
  | "download"
  | "inbox"
  | "retry"
  | "sun"
  | "spark"
  | "gauge"
  | "folder"
  | "term"
  | "info";

export interface SettingsNavItem {
  id: CanonicalSettingsTab;
  label: string;
  subtitle: string;
  icon: SettingsNavIconName;
  /** 左栏搜索额外匹配的词（设置项标题等） */
  keywords: string[];
}

export const SETTINGS_GROUPS: Array<{ label: string; items: CanonicalSettingsTab[] }> = [
  { label: "偏好设置", items: ["general", "appearance", "chat", "notifications", "keys"] },
  { label: "智能体", items: ["accounts", "permissions", "mcp"] },
  { label: "项目与数据", items: ["workspace", "import", "maintenance", "about"] },
];

export const SETTINGS_NAV: SettingsNavItem[] = [
  {
    id: "appearance",
    label: "外观",
    subtitle: "主题、配色、玻璃外壳与对话排版",
    icon: "sun",
    keywords: ["主题", "亮色", "暗色", "深色", "浅色", "配色", "森林", "羊皮纸", "玻璃", "背景", "ASCII", "字体", "衬线", "字号", "宽度", "视觉效果", "动效"],
  },
  {
    id: "general",
    label: "通用",
    subtitle: "自定义会话详情中显示的信息",
    icon: "gear",
    keywords: ["界面", "详情", "卡片"],
  },
  {
    id: "chat",
    label: "对话与交互",
    subtitle: "发送策略、上下文压缩、输入框折叠与动效",
    icon: "spark",
    keywords: ["发送", "插话", "排队", "Enter", "审批模式", "压缩", "上下文", "折叠", "减少动效"],
  },
  {
    id: "accounts",
    label: "智能体提供方",
    subtitle: "管理账号、登录状态、可用模型与剩余额度",
    icon: "gauge",
    keywords: ["账号", "模型", "额度", "用量", "Codex", "Antigravity", "agy", "Pi", "登录"],
  },
  {
    id: "workspace",
    label: "工作区",
    subtitle: "工作树、编辑器与项目默认值",
    icon: "folder",
    keywords: ["工作树", "worktree", "编辑器", "分支", "环境变量", "项目配置", "初始化脚本"],
  },
  {
    id: "keys",
    label: "快捷键",
    subtitle: "全局与会话内高频键盘操作",
    icon: "term",
    keywords: ["键盘", "快捷键", "Ctrl"],
  },
  {
    id: "about",
    label: "关于",
    subtitle: "应用版本",
    icon: "info",
    keywords: ["版本"],
  },
  { id: "notifications", label: "通知", subtitle: "完成提醒、审批请求与勿扰时段", icon: "inbox", keywords: ["消息", "系统通知"] },
  { id: "permissions", label: "权限规则", subtitle: "管理已保存的项目和全局审批规则", icon: "shield", keywords: ["授权", "批准"] },
  { id: "mcp", label: "MCP 与技能", subtitle: "当前工作区可用的工具和技能", icon: "layers", keywords: ["Skills", "服务器", "扫描"] },
  { id: "import", label: "导入会话", subtitle: "从本地智能体导入历史对话", icon: "download", keywords: ["历史记录", "迁移"] },
  { id: "maintenance", label: "诊断与维护", subtitle: "存储、日志与恢复默认设置", icon: "retry", keywords: ["清理", "重置", "引导", "缓存"] },
];

export function normalizeSettingsTab(tab: SettingsTab): CanonicalSettingsTab {
  switch (tab) {
    case "notifications":
    case "mcp":
    case "permissions":
    case "maintenance":
    case "import":
    case "appearance":
    case "chat":
    case "accounts":
    case "workspace":
    case "keys":
    case "about":
    case "general":
      return tab;
  }
}

export const EDITOR_OPTIONS: string[] = [
  "VS Code",
  "Cursor",
  "Windsurf",
  "Zed",
  "Neovim",
];

export const APPROVAL_MODE_OPTIONS: Array<{ value: ApprovalMode; label: string }> = [
  { value: "Ask", label: "逐项审批" },
  { value: "Auto", label: "自动" },
  { value: "ReadOnly", label: "只读" },
  { value: "Plan", label: "计划" },
  { value: "FullAccess", label: "完全访问" },
];

/** 选中「完全访问」时在选项下方显示的告警。 */
export const FULL_ACCESS_WARNING = "完全访问不审批、不设沙箱、可联网，可改动工作区外的文件，仅在可信环境中使用。";

export const DETAIL_ITEMS: Array<{ key: string; label: string }> = [
  { key: "env", label: "环境" },
  { key: "dir", label: "本地检出或工作树" },
  { key: "editor", label: "在编辑器中打开" },
  { key: "scripts", label: "项目脚本" },
  { key: "branch", label: "分支与 PR" },
  { key: "git", label: "Git 操作" },
  { key: "repo", label: "仓库" },
  { key: "changes", label: "更改" },
  { key: "server", label: "服务器" },
  { key: "auto", label: "自动化" },
  { key: "rel", label: "会话关系" },
  { key: "side", label: "侧聊" },
  { key: "agent", label: "智能体任务" },
  { key: "limits", label: "用量限制" },
  { key: "ctx", label: "上下文窗口" },
  { key: "load", label: "机器负载" },
];

export const DEFAULT_HIDDEN_DETAILS: string[] = ["git", "load"];

/** Canonical default models matching `src/state/previewSeed.ts`. */
export const DEFAULT_PROVIDER_MODELS: Record<
  Provider,
  { models: string[]; plan: string }
> = {
  codex: { models: ["GPT-5.4", "GPT-5.3-Codex"], plan: "ChatGPT" },
  antigravity: {
    models: ["Gemini Helium High", "Gemini Hydrogen Medium"],
    plan: "Google AI",
  },
  pi: {
    models: ["deepseek/deepseek-flash", "openai-codex/gpt-6.2-sol"],
    plan: "Pi",
  },
};

export const KEYBINDINGS: Array<{ action: string; keys: string }> = [
  { action: "命令面板", keys: "Ctrl K" },
  { action: "新建会话", keys: "Ctrl N" },
  { action: "专注模式（隐藏侧栏）", keys: "Ctrl B" },
  { action: "变更栏", keys: "Ctrl Shift B" },
  { action: "终端", keys: "Ctrl `" },
  { action: "设置", keys: "Ctrl ," },
  { action: "切换到侧栏第 n 个会话", keys: "Ctrl 1–9" },
  { action: "后退 / 前进", keys: "Alt ← / →" },
  { action: "发送 / 换行", keys: "Enter / Shift Enter" },
  { action: "切换 Auto / Ask", keys: "Shift Tab" },
  { action: "编辑上一条", keys: "↑" },
  { action: "停止 / 关闭浮层 / 返回工作台", keys: "Esc" },
  { action: "审批：允许 / 总是允许 / 拒绝", keys: "Y / A / N" },
  { action: "审阅：审阅并继续 / 上一个 / 标记", keys: "J / K / Space" },
  { action: "提交", keys: "Ctrl Enter" },
  { action: "重命名会话", keys: "F2" },
  { action: "撤销上一步可撤销操作", keys: "Ctrl Z" },
  { action: "保存笔记", keys: "Ctrl S" },
];
