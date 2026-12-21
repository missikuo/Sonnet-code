import type { ApprovalMode, Provider, ProviderProfile } from "../../ipc";
import type { SettingsTab } from "../context";

export type CanonicalSettingsTab =
  | "general"
  | "chat"
  | "accounts"
  | "workspace"
  | "keys"
  | "about";

export const SETTINGS_NAV: Array<{
  id: CanonicalSettingsTab;
  label: string;
  subtitle: string;
  icon: "gear" | "spark" | "gauge" | "folder" | "term" | "info";
}> = [
  { id: "general", label: "通用", subtitle: "外观偏好、通知与默认行为", icon: "gear" },
  { id: "chat", label: "对话与交互", subtitle: "控制发送策略、输入框折叠与动效", icon: "spark" },
  { id: "accounts", label: "模型与账号", subtitle: "管理模型提供方账号与额度", icon: "gauge" },
  { id: "workspace", label: "工作区", subtitle: "工作树隔离、编辑器、权限与 MCP 配置", icon: "folder" },
  { id: "keys", label: "快捷键", subtitle: "全局与会话内高频键盘操作", icon: "term" },
  { id: "about", label: "关于", subtitle: "Sonnet 工作台版本与界面说明", icon: "info" },
];

export function normalizeSettingsTab(tab: SettingsTab): CanonicalSettingsTab {
  switch (tab) {
    case "appearance":
      return "chat";
    case "notifications":
      return "general";
    case "mcp":
    case "permissions":
      return "workspace";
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
];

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
  claude_code: { models: ["Opus 4.6", "Sonnet 4.6"], plan: "Claude" },
  codex: { models: ["GPT-5.4", "GPT-5.3-Codex"], plan: "ChatGPT" },
  antigravity: {
    models: ["Gemini Helium High", "Gemini Hydrogen Medium"],
    plan: "Google AI",
  },
};

export interface LoginGuide {
  envVar: string;
  cliCmd: string;
  isolatedHome: string;
  command: string;
}

/**
 * Build PowerShell 5.1 isolated login command matching `crates/ade-ipc/src/service.rs`.
 */
export function buildLoginGuide(
  profile: Pick<ProviderProfile, "provider" | "isolated_home">,
): LoginGuide {
  const home = profile.isolated_home?.trim() || "<isolated_home>";
  const escaped = home.replace(/"/g, '`"');
  const meta =
    profile.provider === "claude_code"
      ? { envVar: "CLAUDE_CONFIG_DIR", cliCmd: "claude login" }
      : profile.provider === "codex"
        ? { envVar: "CODEX_HOME", cliCmd: "codex login" }
        : { envVar: "GEMINI_HOME", cliCmd: "agy login" };

  const command = [
    `$env:USERPROFILE = "${escaped}"`,
    `$env:HOME = "${escaped}"`,
    `$env:APPDATA = "${escaped}"`,
    `$env:LOCALAPPDATA = "${escaped}"`,
    `$env:${meta.envVar} = "${escaped}"`,
    meta.cliCmd,
  ].join("; ");

  return {
    envVar: meta.envVar,
    cliCmd: meta.cliCmd,
    isolatedHome: home,
    command,
  };
}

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

export type RuleAction = "allow" | "ask" | "deny";

export interface PermissionRule {
  id: string;
  operation: string;
  scope: string;
  action: RuleAction;
  custom?: boolean;
}

export const DEFAULT_PERMISSION_RULES: PermissionRule[] = [
  { id: "read-project", operation: "读取项目内文件", scope: "全部 Agent", action: "allow" },
  { id: "edit-src", operation: "修改项目源码与测试文件", scope: "全部 Agent", action: "allow" },
  { id: "run-tests", operation: "运行构建与测试命令", scope: "全部 Agent", action: "ask" },
  { id: "install-deps", operation: "安装或升级依赖", scope: "全部 Agent", action: "ask" },
  { id: "delete-files", operation: "删除文件", scope: "全部 Agent", action: "ask" },
  { id: "git-push", operation: "git push 与合并分支", scope: "全部 Agent", action: "ask" },
];
