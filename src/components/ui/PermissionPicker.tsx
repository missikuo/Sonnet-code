import type { ApprovalMode } from "../../ipc";
import type { IconName } from "../visual";

/**
 * 输入框权限选择的数据（由 Composer 构造）。Tahoe UI 实验里呈现改由 tahoeui/sonnet/TahoePickers.tsx 的 Tahoe Dropdown 负责。
 */
export interface PermissionLevelOption {
  value: ApprovalMode;
  label: string;
  desc: string;
  icon: IconName;
  /** 不支持时的原因；有值即不可选 */
  reason?: string;
  /** 高风险档位（完全访问）：选中时说明行用告警色 */
  warning?: boolean;
}

export interface PermissionPickerData {
  levels: PermissionLevelOption[];
  mode: ApprovalMode;
  /** 计划开关；null = 不显示 */
  plan: { label: string; desc: string; reason?: string } | null;
  /** 底部一行快捷键提示 */
  hint: string;
  set: (mode: ApprovalMode) => void | Promise<unknown>;
}
