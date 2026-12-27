import type { ReactNode } from "react";

/**
 * 模型选择器的数据（由 Composer 构造）。Tahoe UI 实验里呈现改由 tahoeui/sonnet/TahoePickers.tsx 的 Tahoe Dropdown 负责，原来的自绘选择器已删除。
 */
export interface ModelPickerEffort {
  value: string;
  /** 分段里的短标签（Low / Medium / High …） */
  label: string;
  /** 完整中文名，用作提示 */
  title: string;
}

export interface ModelPickerItem {
  /** 唯一键：`账号 id:基础模型` */
  key: string;
  label: string;
  logo: ReactNode;
  /** 一行灰色说明（只放真实数据，如上下文窗口） */
  description?: string;
  disabled?: boolean;
  /** 不可选的原因（提示里显示） */
  reason?: string;
  /** 当前选中的模型 */
  selected: boolean;
  /** 该模型支持的推理档位（为空则不显示推理强度行） */
  efforts: ModelPickerEffort[];
  /** 当前档位（仅 selected 有意义）；null = 使用模型默认 */
  effort: string | null;
  /** 档位可以回到「默认」（档位写在模型名里的提供方不行） */
  allowDefault: boolean;
  pick: () => void | Promise<unknown>;
  setEffort?: (effort: string | null) => void | Promise<unknown>;
}

export interface ModelPickerSection {
  id: string;
  label: string;
  /** 剩余额度百分比；null = 未知（不显示） */
  quota: number | null;
  /** 额度档位：low / mid / ""（决定颜色） */
  quotaLevel?: string;
  /** 整个账号不可用的原因（组标题提示） */
  reason?: string;
  items: ModelPickerItem[];
  /** 没有模型时显示的说明 */
  empty?: string;
}

export interface ModelPickerData {
  placeholder: string;
  sections: ModelPickerSection[];
  /** 最近使用（最多 3 个），搜索时不显示 */
  recent: ModelPickerItem[];
  manageLabel: string;
  manage: () => void | Promise<unknown>;
}
