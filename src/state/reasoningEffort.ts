import type { Provider } from "../ipc";

export type ReasoningEffort =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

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
};

const toOptions = (levels: readonly ReasoningEffort[]): EffortOption[] =>
  levels.map((value) => ({ value, label: LABELS[value] }));

/**
 * Returns the reasoning effort levels supported by the given provider & model.
 * - Claude Code (`claude --effort`): low, medium, high, xhigh, max (model-scoped).
 * - Codex (`turn/start` `effort`): minimal/none, low, medium, high, xhigh (model-scoped).
 * - Antigravity (`agy acp`): ACP server does not expose a separate effort flag;
 *   effort is encoded in the selected model variant, so returns `[]`.
 */
export function supportedEfforts(
  provider: Provider | null | undefined,
  model: string | null | undefined,
): EffortOption[] {
  if (!provider || !model) return [];
  const lower = model.trim().toLowerCase();
  if (!lower) return [];

  if (provider === "antigravity") {
    return [];
  }

  if (provider === "claude_code") {
    if (lower.includes("haiku")) {
      return toOptions(["low", "medium", "high"]);
    }
    if (lower.includes("opus") && (lower.includes("4.7") || lower.includes("4-7"))) {
      return toOptions(["low", "medium", "high", "xhigh", "max"]);
    }
    if (lower.includes("opus") || lower.includes("sonnet")) {
      return toOptions(["low", "medium", "high", "max"]);
    }
    return toOptions(["low", "medium", "high"]);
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
): ReasoningEffort | null {
  const options = supportedEfforts(provider, model);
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
