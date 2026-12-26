import type { UsageRange } from "../features/usage/format";

export type UsageTab = "tokens" | "limits";

const STORAGE_KEY = "sonnet.usageView";
const VALID_TABS: readonly UsageTab[] = ["tokens", "limits"];
const VALID_RANGES: readonly UsageRange[] = ["24h", "7d", "30d", "90d"];

interface SavedUsageView {
  tab?: UsageTab;
  range?: UsageRange;
}

let pendingTab: UsageTab | null = null;

function readSaved(): SavedUsageView {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as SavedUsageView | null;
    if (!parsed || typeof parsed !== "object") return {};
    return {
      tab: VALID_TABS.includes(parsed.tab as UsageTab) ? parsed.tab : undefined,
      range: VALID_RANGES.includes(parsed.range as UsageRange) ? parsed.range : undefined,
    };
  } catch {
    return {};
  }
}

function writeSaved(patch: SavedUsageView): void {
  try {
    const next = { ...readSaved(), ...patch };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* 存储不可用时仅跳过记忆 */
  }
}

export function getInitialUsageTab(): UsageTab {
  if (pendingTab) {
    const tab = pendingTab;
    pendingTab = null;
    writeSaved({ tab });
    return tab;
  }
  return readSaved().tab ?? "tokens";
}

export function saveUsageTab(tab: UsageTab): void {
  writeSaved({ tab });
}

export function requestUsageTabOnce(tab: UsageTab): void {
  pendingTab = tab;
}

export function getInitialUsageRange(): UsageRange {
  return readSaved().range ?? "7d";
}

export function saveUsageRange(range: UsageRange): void {
  writeSaved({ range });
}
