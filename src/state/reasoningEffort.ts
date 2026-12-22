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
