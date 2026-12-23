import type { Provider } from "../ipc";

export type ReasoningEffort =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "ultra"
  | "persistent";

export interface EffortOption {
  value: ReasoningEffort;
  label: string;
}

const LABELS: Record<ReasoningEffort, string> = {
  none: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "最大",
  ultra: "极高",
  persistent: "持续",
};

const isEffort = (value: string): value is ReasoningEffort =>
  Object.hasOwn(LABELS, value);

const toOptions = (levels: readonly string[]): EffortOption[] =>
  levels.filter(isEffort).map((value) => ({ value, label: LABELS[value] }));

export function supportedEfforts(
  provider: Provider | null | undefined,
  model: string | null | undefined,
  discovered?: readonly string[],
): EffortOption[] {
  if (discovered) return toOptions(discovered);
  if (!provider || !model) return [];
  const lower = model.trim().toLowerCase();
  if (!lower) return [];

  if (provider === "antigravity") {
    return [];
  }

  if (provider === "pi") {
    return toOptions(["minimal", "low", "medium", "high", "xhigh", "max"]);
  }

  if (provider === "codex") {
    if (lower.includes("gpt-5.4") || lower.includes("gpt-5-4")) {
      return toOptions(["none", "low", "medium", "high", "xhigh"]);
    }
    if (lower.includes("mini")) {
      return toOptions(["minimal", "low", "medium", "high"]);
    }
    return toOptions(["low", "medium", "high", "xhigh"]);
  }

  return [];
}

export function normalizeEffortForModel(
  provider: Provider | null | undefined,
  model: string | null | undefined,
  effort: string | null | undefined,
  discovered?: readonly string[],
): ReasoningEffort | null {
  const options = supportedEfforts(provider, model, discovered);
  if (options.length === 0) return null;
  if (effort && options.some((o) => o.value === effort)) {
    return effort as ReasoningEffort;
  }
  return null;
}

export function effortLabel(effort: string | null | undefined): string {
  if (!effort) return "默认";
  return LABELS[effort as ReasoningEffort] ?? effort;
}

/** 模型选择器 / 输入框触发器里用的短标签（与 Codex 一致的英文档位名；完整中文名放在提示里） */
const SHORT_LABELS: Record<ReasoningEffort, string> = {
  none: "None",
  minimal: "Min",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
  ultra: "Ultra",
  persistent: "Persist",
};

export function effortShortLabel(effort: string | null | undefined): string {
  if (!effort) return "";
  return SHORT_LABELS[effort as ReasoningEffort] ?? effort;
}

/**
 * 有些提供方（Antigravity）把推理强度写进模型名：「Gemini Helium (High)」「Gemini Helium High」。
 * 拆成基础模型名 + 档位，选择器里每个基础模型只占一行，档位交给「推理强度」分段控件。
 * 认不出档位时返回 null（模型名原样显示）。
 */
const VARIANT_RE = /^(.*\S)\s*(?:\(\s*(minimal|low|medium|high|xhigh|max)\s*\)|\s(minimal|low|medium|high|xhigh|max))$/i;

export function splitEffortVariant(label: string): { base: string; effort: ReasoningEffort } | null {
  const match = VARIANT_RE.exec(label.trim());
  if (!match) return null;
  const effort = (match[2] ?? match[3]).toLowerCase() as ReasoningEffort;
  return { base: match[1].trim(), effort };
}

/** 档位从低到高的顺序，用于把模型名里拆出的档位排好 */
export const EFFORT_ORDER: readonly ReasoningEffort[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
];
