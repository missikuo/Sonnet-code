export const durationMs = {
  paletteSearch: 120,
  tooltipHover: 450,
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
  loaderLoop: 3400,
  loaderOnce: 700,
  loaderStepMax: 220,
  loaderStepSpan: 1100,
  inkStepMax: 70,
  inkSpan: 1300,
  inkStepOnceMax: 34,
  inkSpanOnce: 520,
  longPress: 320,
  dragFly: 360,
  dragCollapse: 260,
  dragCollapseDelay: 80,
  dragSnapBack: 240,
  dragAnimFallback: 120,
  settleTook: 900,
  dragClickSuppress: 400,
  /** 与 tokens.css 的 --dur-* 一致 */
  motion1: 120,
  motion2: 160,
  motion3: 200,
  motion4: 220,
  themeSwitch: 160,
} as const;

/** 与 tokens.css 的 --ease-* 一致 */
export const easing = {
  out: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  std: "cubic-bezier(0.4, 0, 0.2, 1)",
  expo: "cubic-bezier(0.16, 1, 0.3, 1)",
} as const;

/** 与 tokens.css 的 --fs-* 一致（整像素） */
export const fontSize = {
  "2xs": 11,
  xs: 12,
  sm: 13,
  md: 14,
  lg: 16,
  xl: 20,
  "2xl": 24,
  "3xl": 32,
} as const;
