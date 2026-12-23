const durations = new Map<string, number>();

function milliseconds(name: string): number {
  const cached = durations.get(name);
  if (cached !== undefined) return cached;
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  const value = Number.parseFloat(raw) * (raw.endsWith("ms") ? 1 : 1000);
  if (!/^\d*\.?\d+m?s$/.test(raw) || !Number.isFinite(value)) {
    throw new Error(`无效的动效时长 ${name}: ${raw}`);
  }
  durations.set(name, value);
  return value;
}

export const durationMs = {
  paletteSearch: 120,
  get tooltipHover() {
    return milliseconds("--delay-tooltip");
  },
  tooltipFocus: 250,
  draftSave: 300,
  copied: 1600,
  toast: 3200,
  toastResumeMin: 400,
  undo: 6000,
  elapsedRefresh: 1000,
  runTimerTick: 100,
  accountRefresh: 120_000,
  reviewRefresh: 5000,
  loginPoll: 300,
  hostLoadRefresh: 10_000,
  relativeTimeRefresh: 30_000,
  get glyphFrame() {
    return milliseconds("--duration-glyph-frame");
  },
  get glyphFrameSlow() {
    return milliseconds("--duration-glyph-frame-slow");
  },
  get longPress() {
    return milliseconds("--duration-press");
  },
  dragFly: 360,
  dragCollapse: 260,
  dragCollapseDelay: 80,
  dragSnapBack: 240,
  dragAnimFallback: 120,
  settleTook: 900,
  dragClickSuppress: 400,
  get themeSwitch() {
    return milliseconds("--dur-theme");
  },
} as const;

export function settleEasing(phase: "out" | "fly" | "collapse") {
  return getComputedStyle(document.documentElement)
    .getPropertyValue(`--ease-settle-${phase}`)
    .trim();
}
