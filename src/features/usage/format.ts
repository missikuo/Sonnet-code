import type { Provider } from "../../ipc";

export type UsageRange = "24h" | "7d" | "30d" | "90d";

export const RANGE_LABELS: Record<UsageRange, string> = {
  "24h": "24h",
  "7d": "7d",
  "30d": "30d",
  "90d": "90d",
};

export const RANGE_MS: Record<UsageRange, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
  "90d": 90 * 24 * 60 * 60 * 1000,
};

export const PROVIDER_COLOR: Record<Provider, string> = {
  codex: "var(--u-codex)",
  antigravity: "var(--u-antigravity)",
  pi: "var(--u-pi)",
};

export const safeNonNegative = (v: number): number =>
  Number.isFinite(v) && v > 0 ? v : 0;

export const formatTokens = (n: number): string => {
  const safe = safeNonNegative(n);
  if (safe >= 1_000_000_000) return `${(safe / 1_000_000_000).toFixed(2)}B`;
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(2)}M`;
  if (safe >= 1_000) return `${(safe / 1_000).toFixed(1)}k`;
  return String(Math.round(safe));
};

export const formatPct = (ratio: number): string => {
  if (!Number.isFinite(ratio) || ratio <= 0) return "0%";
  const pct = Math.min(100, ratio * 100);
  if (pct < 1) return "<1%";
  return `${pct.toFixed(pct >= 10 ? 0 : 1)}%`;
};

/** 重置倒计时：数字与单位之间不加空格（「1小时29分后重置」），按正文字体显示。 */
export const formatResetCountdown = (
  resetsAt: string | null,
  nowMs = Date.now(),
): string => {
  if (!resetsAt) return "未提供重置时间";
  const target = Date.parse(resetsAt);
  if (Number.isNaN(target)) return resetsAt;
  const diffMs = target - nowMs;
  if (diffMs <= 0) return "已过重置时间";
  const totalMin = Math.floor(diffMs / 60_000);
  if (totalMin < 60) return `${Math.max(1, totalMin)}分钟后重置`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours < 24) {
    return mins > 0 ? `${hours}小时${mins}分后重置` : `${hours}小时后重置`;
  }
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH > 0 ? `${days}天${remH}小时后重置` : `${days}天后重置`;
};

export const clampPct = (v: number): number => {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
};

export const quotaLevelClass = (
  remaining: number | null,
): "" | "mid" | "low" => {
  if (remaining === null || !Number.isFinite(remaining)) return "";
  if (remaining < 10) return "low";
  if (remaining < 35) return "mid";
  return "";
};
