import type { ApprovalMode, Provider } from "../ipc";

/**
 * 审批模式的唯一中文名与说明。输入框权限开关、触发器、提示、设置页、自动化、引导都从这里取，
 * 不再各写一份（以前同一模式有「自动批准 · Auto / 自动 / 自动审批」三种叫法）。
 */
export const APPROVAL_MODE_LABEL: Record<ApprovalMode, string> = {
  ReadOnly: "只读",
  Ask: "逐项审批",
  Auto: "自动审批",
  Plan: "计划",
  FullAccess: "完全访问",
};

export const APPROVAL_MODE_DESC: Record<ApprovalMode, string> = {
  ReadOnly: "只允许读取和分析，禁止修改",
  Ask: "执行命令和修改文件前请求你的批准",
  Auto: "直接执行命令和文件修改",
  Plan: "先调查和拟定计划，确认后再实施",
  FullAccess: "不审批、不设沙箱、可联网，可改动工作区外的文件——仅在可信环境中使用",
};

/** 权限四档（由严到松），即输入框权限开关里的四个图标。计划是独立开关，不在这条刻度上。 */
export const PERMISSION_LEVELS: ApprovalMode[] = ["ReadOnly", "Ask", "Auto", "FullAccess"];

/** 设置页 / 引导 / 自动化里的选项顺序：四档 + 计划（自动化、引导不提供计划）。 */
export const approvalModeOptions = (modes: ApprovalMode[] = [...PERMISSION_LEVELS.slice(0, 3), "Plan", "FullAccess"]) =>
  modes.map((value) => ({ value, label: APPROVAL_MODE_LABEL[value] }));

export const approvalModeLabel = (mode: ApprovalMode): string => APPROVAL_MODE_LABEL[mode] ?? mode;

/** 该提供方是否支持这一模式（与 ade-core 的启动检查一致）。没有账号时不限制。 */
export const providerSupportsMode = (provider: Provider | null | undefined, mode: ApprovalMode): boolean => {
  if (!provider) return true;
  switch (mode) {
    case "ReadOnly":
      return provider === "codex";
    case "Plan":
      return provider !== "antigravity";
    default:
      return true;
  }
};

/**
 * 不支持某模式时给出的原因：按模式区分（以前计划也提示「不支持只读」）。
 * 传入提供方名时写明是谁不支持。
 */
export const unsupportedModeReason = (mode: ApprovalMode, providerName?: string): string => {
  const who = providerName ? `${providerName} ` : "当前账号";
  switch (mode) {
    case "ReadOnly":
      return `${who}没有只读沙箱，只读目前只有 Codex 支持`;
    case "Plan":
      return `${who}不支持计划模式`;
    default:
      return `${who}不支持${APPROVAL_MODE_LABEL[mode]}`;
  }
};
