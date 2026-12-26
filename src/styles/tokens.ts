/**
 * Sonnet 设计令牌 —— 唯一来源（single source of truth）
 *
 * 本文件是所有视觉数值的唯一出处：
 * - `pnpm tokens` 由本文件生成 `src/styles/tokens.css`（勿手改生成物）；
 * - `pnpm tokens:check` 校验生成物与本文件一致；
 * - 运行时 JS 计时（tooltip 延迟、toast 时长、拖拽动画……）也直接读这里，不再回读 CSS。
 *
 * 分三层：
 *   1. primitive  原始刻度：3px 网格、圆角刻度、字号、时长、缓动、层级、主题色表（Qoder 四列）。
 *                 CSS 里以 `--p-*` 输出，业务样式禁止直接引用。
 *   2. semantic   语义令牌：--space-*、--r-*、--inset-*、--dur-*、--ease-*、--z-*、--text / --surface …
 *                 业务样式只用这一层或组件层。
 *   3. component  组件令牌：--btn-h、--menu-inset、--r-dialog、--seg-*、--toast-* …，由语义层推导。
 *
 * 只允许可擦除的 TS 语法（Node 直接 strip types 运行生成脚本）。
 */

/* ───────────────────────── 1. primitive ───────────────────────── */

/** 3px 基础网格；主步长 6px。 */
export const UNIT = 3;
/** 允许的间距倍数（×3px）：3 · 6 · 9 · 12 · 18 · 24 · 30 · 36 · 48 · 60 · 72 · 90。
 *  除 1、3 两个细调档外，全部是 6px 的整数倍。 */
export const SPACE_STEPS = [1, 2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 30] as const;

/** 圆角刻度（px）。嵌套圆角一律由「外圆角 − 内边距」推导，见 component 层。 */
export const RADIUS = {
  none: 0,
  line: 1,
  track: 2,
  xs: 3,
  sm: 6,
  md: 9,
  lg: 12,
  xl: 18,
} as const;

export const FONT = {
  sans: "'Instrument Sans Variable', 'Instrument Sans', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif",
  mono: "'JetBrains Mono Variable', 'JetBrains Mono', 'Cascadia Mono', Consolas, 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans SC', monospace",
  serif: "'Crimson Pro Variable', 'Crimson Pro', 'Noto Serif SC', 'Source Han Serif SC', 'Source Han Serif', 'Songti SC', 'SimSun', serif",
  brand: "'Source Serif 4', 'Georgia', serif",
} as const;

export const FONT_SIZE = { "2xs": 11, xs: 12, sm: 13, md: 14, "row-title": 15, lg: 16, xl: 20, "2xl": 24 } as const;

/** 时长（ms）。JS 与 CSS 共用同一份数值。 */
export const DURATION = {
  instant: 0,
  fast: 120, // hover / press / 弹层入场
  base: 160, // 视图切换、主题切换、折叠箭头
  medium: 200, // 小块展开
  slow: 220,
  stream: 180, // 对话流新块淡入
  chev: 150,
  expand: 260,
  press: 320,
  nudge: 820,
  spin: 900,
  shine: 1000,
  answerDot: 1100,
  pulse: 1400,
  skeleton: 1500,
  dotStagger: 120,
  skelStagger: 50,
  settleBump: 500,
  settleNod: 700,
  settleTook: 600,
  glyphFrame: 180,
  glyphFrameSlow: 540,
  // vibedesign 027 入场：变换比透明度慢一倍，透明度先到位再落定
  enterMenu: 360, // 菜单 / 下拉：带轻微回弹的变换
  enterMenuFade: 170,
  enterTip: 140, // 提示：不回弹
  enterTipFade: 100,
  enterPanel: 180, // 居中面板（命令面板 / 对话框）：弹簧落位
  enterPanelFade: 80,
  // vibedesign 030 流式文字：Blur in，400ms 淡入，模糊在前 60% 内消失
  streamIn: 400,
  // vibedesign 017 / 030：首块在 300ms 内到达就跳过等待态，否则 280ms 淡入
  waitDelay: 300,
  waitIn: 280,
  // vibedesign 027 / 009：容器先到，内容晚一拍、逐项错开（列表最多错开 8 项）
  enterContent: 160,
  enterContentDelay: 40,
  enterStagger: 20,
  // vibedesign 015：模态框打开时背后内容后退（缩小 + 模糊）
  recede: 220,
  // 导入插画：背景在「空页面全强度 ↔ 会话里浅底」之间切换、图片解码后淡入
  illusFade: 600,
} as const;

/** 缓动：进入用 out，离开用 in，在屏幕上移动 / 改尺寸用 in-out；回弹只给小于 64px 的小确认。 */
export const EASING = {
  out: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  "out-strong": "cubic-bezier(0.16, 1, 0.3, 1)",
  in: "cubic-bezier(0.4, 0, 1, 1)",
  "in-out": "cubic-bezier(0.4, 0, 0.2, 1)",
  overshoot: "cubic-bezier(0.3, 1.4, 0.4, 1)",
  "settle-bump": "cubic-bezier(0.3, 1.6, 0.4, 1)",
  "settle-out": "cubic-bezier(0.3, 0.9, 0.3, 1)",
  "settle-fly": "cubic-bezier(0.5, 0, 0.25, 1)",
  /** 入场默认：先快后慢 */
  enter: "cubic-bezier(0.22, 1, 0.36, 1)",
  /** 小浮层入场回弹（约 6.6% 过冲），只给菜单这类小于 ~320px 的浮层 */
  "enter-bounce": "cubic-bezier(0.2, 1.45, 0.35, 1)",
  /** 居中面板：阻尼比 ≈ 0.68 的弹簧（约 5% 过冲）采样成 linear() */
  "enter-spring":
    "linear(0, 0.0617, 0.2047, 0.3798, 0.5541, 0.708, 0.8325, 0.9253, 0.9888, 1.0278, 1.0478, 1.0542, 1.0518, 1.0446, 1.0352, 1.0256, 1.0171, 1.01, 1.0047, 1.0011, 1)",
} as const;

/** 层级刻度：从下到上，所有 z-index 只能取这里的值。 */
export const Z = {
  below: -1,
  raised: 1,
  sticky: 2,
  float: 3,
  resizer: 6,
  terminal: 8,
  "drawer-scrim": 10,
  drawer: 11,
  modal: 18, // 设置对话框
  popover: 20, // 菜单 / 选择器
  scrim: 25,
  dialog: 26, // 确认框（可叠在设置对话框之上）
  palette: 30, // 命令面板 / 文件预览
  toast: 40,
  tooltip: 45, // 提示永远在最上层的浮层
  onboard: 50,
  chrome: 60, // 窗口拖拽条 / 最小化窗口提示
  drag: 100, // 拖拽中的幽灵行
} as const;

/** 品牌朱红（只用于 Volta 字标的转折笔）。 */
export const BRAND = { voltaDeep: "#b84635", voltaLight: "#d98268" } as const;

/** 主题色表：Qoder 主题表 forest-light / forest-dark / light-parchment / parchment-dark 四列。
 *  这是颜色的 primitive 层：语义色名（--text、--primary …）按主题直接取这里的值。 */
export const themeColors = {
  forest: {
    light: {
      "window": "#ffffff",
      "shell-solid": "#f2f3f2",
      "content": "#ffffff",
      "layout": "#ffffff",
      "elevated": "#f8f8f7",
      "spotlight": "#fafafa",
      "raised": "#ffffff",
      "fill-1": "#e8e9e7",
      "fill-2": "rgba(20, 22, 20, 0.055)",
      "fill-3": "#f4f5f4",
      "fill-4": "#fbfbfb",
      "fill-glass": "#7c7c7c14",
      "sidebar-active": "rgba(20, 22, 20, 0.08)",
      "sidebar-hover": "rgba(20, 22, 20, 0.04)",
      "switch-off": "rgba(20, 22, 20, 0.1)",
      "text": "#141514",
      "text-2": "#4f504e",
      "text-3": "#62625f",
      "text-4": "#716f6d",
      "border-1": "#c0c3bf",
      "border-2": "#d9dbd7",
      "border-3": "#e4e6e3",
      "border-4": "#edf0ec",
      "primary": "#295a46",
      "primary-hover": "#214b3a",
      "primary-active": "#1b3f30",
      "primary-bg": "#eef3f0",
      "primary-bg-hover": "#e2ebe6",
      "primary-border": "#c5d4cc",
      "on-primary": "#fdfdfd",
      "link": "#2e6f52",
      "success": "#2e7d4b",
      "success-bg": "#ebf7f0",
      "success-border": "#b3ddc2",
      "error": "#c43b37",
      "error-bg": "#fdf2f0",
      "error-border": "#f4cbc6",
      "warning": "#d99220",
      "warning-bg": "#fdf7e6",
      "warning-border": "#f3dfaf",
      "warning-text": "#7c5000",
      "info": "#2563c2",
      "info-bg": "#edf4fe",
      "info-border": "#c1d8f8",
      "run-fg": "#3da66b",
      "run-bg": "#eef8f2",
      "run-stop": "#6fc994",
      "shadow-border": "0 0 0 1px rgba(20, 22, 20, 0.08), 0 1px 2px rgba(20, 22, 20, 0.03), inset 0 1px 0 rgba(255, 255, 255, 0.78)",
      "shadow-raised": "0 1px 3px rgba(0, 0, 0, 0.05), inset 0 0 0 1px rgba(20, 22, 20, 0.08), inset 0 -1px 0 rgba(0, 0, 0, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.6)",
      "shadow-btn-sec": "0 1px 1px rgba(20, 22, 20, 0.045), inset 0 0 0 1px rgba(20, 22, 20, 0.11), inset 0 1px 0 rgba(255, 255, 255, 0.88)",
      "shadow-btn-pri": "0 1px 2px rgba(20, 22, 20, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.18)",
      "shadow-card": "0 1px 2px rgba(20, 22, 20, 0.04), 0 0 0 1px rgba(20, 22, 20, 0.075)",
      "shadow-card-hover": "0 2px 6px rgba(20, 22, 20, 0.065), 0 0 0 1px rgba(20, 22, 20, 0.12)",
      "shadow-card-drop": "0 1px 2px rgba(20, 22, 20, 0.045)",
      "shadow-card-hover-drop": "0 2px 6px rgba(20, 22, 20, 0.075)",
      "shadow-composer": "0 2px 10px rgba(20, 22, 20, 0.045), 0 1px 2px rgba(20, 22, 20, 0.035), 0 0 0 1px rgba(20, 22, 20, 0.095)",
      "shadow-float": "0 8px 24px rgba(0, 0, 0, 0.08), 0 2px 6px rgba(0, 0, 0, 0.04)",
      "dither": "rgba(20, 20, 20, 0.06)",
      "scrim": "rgba(12, 14, 13, 0.32)",
    },
    dark: {
      "window": "#242624",
      "shell-solid": "#242624",
      "content": "#191b1a",
      "layout": "#191b1a",
      "elevated": "#252825",
      "spotlight": "#292e2a",
      "raised": "#2d332e",
      "fill-1": "#363d37",
      "fill-2": "#2d332e",
      "fill-3": "#252b26",
      "fill-4": "#212622",
      "fill-glass": "#7c7c7c14",
      "sidebar-active": "rgba(255, 255, 255, 0.105)",
      "sidebar-hover": "rgba(255, 255, 255, 0.052)",
      "switch-off": "color-mix(in srgb, #363d37 72%, white)",
      "text": "#dfe2df",
      "text-2": "#bcc2bd",
      "text-3": "#9ea7a0",
      "text-4": "#949e96",
      "border-1": "#4c564e",
      "border-2": "#3f4741",
      "border-3": "#323833",
      "border-4": "#272c28",
      "primary": "#58b073",
      "primary-hover": "#6bc085",
      "primary-active": "#4a9c63",
      "primary-bg": "#16281e",
      "primary-bg-hover": "#1d3326",
      "primary-border": "#366146",
      "on-primary": "#0b140e",
      "link": "#85dfa0",
      "success": "#73cd94",
      "success-bg": "#14261c",
      "success-border": "#335942",
      "error": "#eb7a75",
      "error-bg": "#3c1c1c",
      "error-border": "#5e3335",
      "warning": "#e6b85c",
      "warning-bg": "#3a3118",
      "warning-border": "#5c4a20",
      "warning-text": "var(--warning)",
      "info": "#6eb0f5",
      "info-bg": "#192635",
      "info-border": "#2a4158",
      "run-fg": "#73cd94",
      "run-bg": "#14261c",
      "run-stop": "#62ad78",
      "shadow-border": "0 0 0 1px rgba(255, 255, 255, 0.095), inset 0 1px 0 rgba(255, 255, 255, 0.05)",
      "shadow-raised": "0 1px 1px color-mix(in srgb, #0000004d 80%, transparent), inset 0 0 0 1px color-mix(in srgb, #ffffff26 33%, transparent), inset 0 1px 0 color-mix(in srgb, #ffffff26 47%, transparent)",
      "shadow-btn-sec": "0 1px 1px rgba(0, 0, 0, 0.3), inset 0 0 0 1px rgba(255, 255, 255, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.06)",
      "shadow-btn-pri": "0 1px 2px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.22)",
      "shadow-card": "0 1px 2px rgba(0, 0, 0, 0.28), 0 0 0 1px rgba(255, 255, 255, 0.075)",
      "shadow-card-hover": "0 3px 10px rgba(0, 0, 0, 0.38), 0 0 0 1px rgba(255, 255, 255, 0.13)",
      "shadow-card-drop": "0 1px 2px rgba(0, 0, 0, 0.28)",
      "shadow-card-hover-drop": "0 3px 10px rgba(0, 0, 0, 0.38)",
      "shadow-composer": "0 4px 16px rgba(0, 0, 0, 0.32), 0 0 0 1px rgba(255, 255, 255, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.06)",
      "shadow-float": "0 12px 32px rgba(0, 0, 0, 0.45), 0 2px 6px rgba(0, 0, 0, 0.3)",
      "dither": "rgba(217, 220, 217, 0.045)",
      "scrim": "rgba(0, 0, 0, 0.55)",
    },
  },
  parchment: {
    // 羊皮纸只覆盖与森林不同的角色；未列出的（数据可视化色、阴影等）沿用森林同明暗的值
    light: {
      "window": "#fdfcfa",
      "shell-solid": "#f3f1ec",
      "content": "#ffffff",
      "layout": "#fbfbfa",
      "elevated": "#f6f5f3",
      "spotlight": "#ffffff",
      "raised": "#ffffff",
      "fill-1": "#f1f0ed",
      "fill-2": "#e9e8e5",
      "fill-3": "#f5f4f1",
      "fill-4": "#faf9f7",
      "sidebar-active": "rgba(32, 33, 22, 0.085)",
      "sidebar-hover": "rgba(32, 33, 22, 0.042)",
      "switch-off": "#e9e8e5",
      "text": "#202116",
      "text-2": "#454138",
      "text-3": "#5d584f",
      "text-4": "#6e685d",
      "border-1": "#cfc9be",
      "border-2": "#e2ddd4",
      "border-3": "#ece8e0",
      "border-4": "#f3efe8",
      "primary": "#964125",
      "primary-hover": "#82371e",
      "primary-active": "#6f2e18",
      "primary-bg": "#f5efe9",
      "primary-bg-hover": "#ece2d9",
      "primary-border": "#e8c4b5",
      "on-primary": "#fff9f4",
      "link": "#964125",
      "success": "#49664d",
      "success-bg": "#eef2ed",
      "success-border": "#c5d4c4",
      "error": "#c9363e",
      "error-bg": "#fff2f0",
      "error-border": "#ffccc7",
      "warning": "#8a5a00",
      "warning-bg": "#fffbe6",
      "warning-border": "#ffe5bf",
      "warning-text": "var(--warning)",
      "info": "#3b81e9",
      "info-bg": "#e9f6fe",
      "info-border": "#bae2fc",
    },
    dark: {
      "window": "#151310",
      "shell-solid": "#292017",
      "content": "#1b1815",
      "layout": "#151310",
      "elevated": "#26221d",
      "spotlight": "#2c251f",
      "raised": "#302b26",
      "fill-1": "#3b352f",
      "fill-2": "#302b26",
      "fill-3": "#26221d",
      "fill-4": "#201c18",
      "sidebar-active": "rgba(255, 248, 236, 0.115)",
      "sidebar-hover": "rgba(255, 248, 236, 0.055)",
      "switch-off": "color-mix(in srgb, #3b352f 72%, white)",
      "text": "#f1ece5",
      "text-2": "#d2c6ba",
      "text-3": "#c0b4a6",
      "text-4": "#a69a8c",
      "border-1": "#4f463d",
      "border-2": "#423b34",
      "border-3": "#352f29",
      "border-4": "#292520",
      "primary": "#e08a68",
      "primary-hover": "#eea184",
      "primary-active": "#e79576",
      "primary-bg": "#321f19",
      "primary-bg-hover": "#43271f",
      "primary-border": "#704233",
      "on-primary": "#1b0e09",
      "link": "#e79576",
      "success": "#73cd94",
      "success-bg": "#14261c",
      "success-border": "#335942",
      "error": "#eb7a75",
      "error-bg": "#3c1c1c",
      "error-border": "#5e3335",
      "warning": "#e6b85c",
      "warning-bg": "#3a3118",
      "warning-border": "#5c4a20",
      "warning-text": "var(--warning)",
      "info": "#6eb0f5",
      "info-bg": "#192635",
      "info-border": "#2a4158",
    },
  },
} as const;

/** 两套配色共用的数据可视化色（按明暗）。 */
export const dataColors = {
  light: { "u-pi": "#aa4520", "u-codex": "#3e53b5", "u-antigravity": "#10694f", ck: "#7a3fc4", cs: "#2f7a3e", ct: "#1f6aa3", cf: "#8a5d00" },
  dark: { "u-pi": "#f49a73", "u-codex": "#9daeff", "u-antigravity": "#73cd94", ck: "#c39bff", cs: "#9fd3a8", ct: "#7cc4f0", cf: "#f0d08a" },
} as const;

/* ───────────────────────── 2. semantic ───────────────────────── */

type Vars = Record<string, string>;
const px = (n: number) => `${n}px`;
const ms = (n: number) => `${n}ms`;

/** primitive → CSS（--p-*）。业务样式不直接引用。 */
export function primitiveVars(): Vars {
  const out: Vars = { "p-unit": px(UNIT) };
  for (const n of SPACE_STEPS) out[`p-space-${n * UNIT}`] = px(n * UNIT);
  for (const [k, v] of Object.entries(RADIUS)) out[`p-radius-${k}`] = px(v);
  for (const [k, v] of Object.entries(FONT_SIZE)) out[`p-fs-${k}`] = px(v);
  for (const [k, v] of Object.entries(DURATION)) out[`p-dur-${kebab(k)}`] = ms(v);
  for (const [k, v] of Object.entries(EASING)) out[`p-ease-${k}`] = v;
  for (const [k, v] of Object.entries(Z)) out[`p-z-${k}`] = String(v);
  return out;
}

function kebab(s: string) {
  return s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** 主题无关的语义令牌。 */
export function semanticVars(): Vars {
  const v: Vars = {
    font: FONT.sans,
    mono: FONT.mono,
    serif: FONT.serif,
    "brand-font": FONT.brand,
    "fw-regular": "400",
    "fw-medium": "500",
    "fw-semibold": "600",
    "lh-tight": "1.25",
    "lh-small": "1.45",
    "lh-ui": "1.5",
    "lh-chat": "1.65",
    "ls-display": "-0.01em",
    "ls-tight": "-0.02em",
    "chat-font": "var(--font)",
    "chat-fs": "var(--fs-md)",
    "chat-width": "768px",
    unit: "var(--p-unit)",
    hairline: "1px",
  };
  for (const k of Object.keys(FONT_SIZE)) v[`fs-${k}`] = `var(--p-fs-${k})`;
  // 间距：--space-N = N × 3px，只存在 SPACE_STEPS 里的档位
  for (const n of SPACE_STEPS) v[`space-${n}`] = `var(--p-space-${n * UNIT})`;
  // 嵌套等距：同一层的容器内边距（四边相等）= 子元素间距；越往里档位越小
  Object.assign(v, {
    "inset-surface": "var(--space-6)", // L1 面板 / 对话框 / 视图正文卡   18px
    "inset-card": "var(--space-4)", //    L2 卡片 / 输入框 / 分组           12px
    "inset-group": "var(--space-2)", //   L3 菜单 / 工具条 / 分段控件       6px
    "inset-tight": "var(--space-1)", //   L4 胶囊 / 分段按钮               3px
    "gap-surface": "var(--inset-surface)",
    "gap-card": "var(--inset-card)",
    "gap-group": "var(--inset-group)",
    "gap-tight": "var(--inset-tight)",
  });
  // 圆角
  for (const k of Object.keys(RADIUS)) v[`r-${k}`] = `var(--p-radius-${k})`;
  Object.assign(v, { "r-full": "999px", "r-circle": "50%", "r-floor": "0px" });
  // 动效
  Object.assign(v, {
    "dur-1": "var(--p-dur-fast)",
    "dur-2": "var(--p-dur-base)",
    "dur-3": "var(--p-dur-medium)",
    "dur-4": "var(--p-dur-slow)",
    "dur-theme": "var(--dur-2)",
    "dur-stream": "var(--p-dur-stream)",
    "dur-chev": "var(--p-dur-chev)",
    "dur-nudge": "var(--p-dur-nudge)",
    "dur-spin": "var(--p-dur-spin)",
    "dur-shine": "var(--p-dur-shine)",
    "dur-answer-dot": "var(--p-dur-answer-dot)",
    "dur-dot-stagger": "var(--p-dur-dot-stagger)",
    "dur-pulse": "var(--p-dur-pulse)",
    "dur-skeleton": "var(--p-dur-skeleton)",
    "dur-skel-stagger": "var(--p-dur-skel-stagger)",
    "ease-out": "var(--p-ease-out)",
    "ease-out-strong": "var(--p-ease-out-strong)",
    "ease-in": "var(--p-ease-in)",
    "ease-in-out": "var(--p-ease-in-out)",
    "ease-std": "var(--ease-in-out)",
    "ease-expo": "var(--ease-out-strong)",
    "ease-overshoot": "var(--p-ease-overshoot)",
    "enter-shift": "5px",
    "ease-enter": "var(--p-ease-enter)",
    "ease-enter-bounce": "var(--p-ease-enter-bounce)",
    "ease-enter-spring": "var(--p-ease-enter-spring)",
    "dur-enter-menu": "var(--p-dur-enter-menu)",
    "dur-enter-menu-fade": "var(--p-dur-enter-menu-fade)",
    "dur-enter-tip": "var(--p-dur-enter-tip)",
    "dur-enter-tip-fade": "var(--p-dur-enter-tip-fade)",
    "dur-enter-panel": "var(--p-dur-enter-panel)",
    "dur-enter-panel-fade": "var(--p-dur-enter-panel-fade)",
    "dur-stream-in": "var(--p-dur-stream-in)",
    "dur-wait-delay": "var(--p-dur-wait-delay)",
    "dur-wait-in": "var(--p-dur-wait-in)",
    "dur-enter-content": "var(--p-dur-enter-content)",
    "dur-enter-content-delay": "var(--p-dur-enter-content-delay)",
    "dur-enter-stagger": "var(--p-dur-enter-stagger)",
    "dur-recede": "var(--p-dur-recede)",
    "dur-illus-fade": "var(--p-dur-illus-fade)",
    /** 入场形变：沿展开方向压扁到 0.86、横向 0.96；越短的动画位移越小 */
    "enter-squash-main": "0.86",
    "enter-squash-cross": "0.96",
    "enter-offset-menu": "var(--space-2)",
    "enter-offset-tip": "4px",
    "enter-offset-panel": "8px",
    "enter-offset-content": "4px",
    /** 模态框背后内容后退：缩小到 0.985、模糊 2px、略降饱和 */
    "recede-scale": "0.985",
    "recede-blur": "2px",
    "recede-saturate": "0.9",
    "stream-blur": "1.5px",
    /** vibedesign 029：横向溢出行两端的渐隐宽度 */
    "edge-fade": "var(--space-8)",
  });
  for (const k of Object.keys(Z)) v[`z-${k}`] = `var(--p-z-${k})`;
  Object.assign(v, {
    clear: "transparent",
    "mask-ink": "#000",
    "volta-deep": BRAND.voltaDeep,
    "volta-light": BRAND.voltaLight,
    // 设置 › 外观里的配色色块：直接取主题色表，不另写色值
    "swatch-forest-shell": themeColors.forest.light["shell-solid"],
    "swatch-forest-content": themeColors.forest.light.content,
    "swatch-forest-accent": themeColors.forest.light.primary,
    "swatch-parchment-shell": themeColors.parchment.light["shell-solid"],
    "swatch-parchment-content": themeColors.parchment.light.content,
    "swatch-parchment-accent": themeColors.parchment.light.primary,
  });
  return v;
}

/* ───────────────────────── 3. component ───────────────────────── */

/** 内圆角 = max(下限, 外圆角 − 两者之间的内边距)；同心圆角公式。 */
export const inner = (outer: string, inset: string) =>
  `max(var(--r-floor), calc(${outer} - ${inset}))`;

export function componentVars(): Vars {
  return {
    // 尺寸
    "control-h": "28px", // 按钮 / 菜单行 / 输入框（SPEC §5.3）
    "control-h-sm": "24px",
    "control-h-xs": "20px",
    // 不可用态：所有按钮 / 行 / 胶囊 / 分段统一一档透明度（之前 0.4 / 0.45 / 0.5 / 0.55 / 0.6 各写各的）
    "opacity-disabled": "0.45",
    // 图标按钮命中区：标准 28（= --control-h），行内 / 卡片头部的紧凑款 24（= --control-h-sm）；不再有 20 / 22 / 26 / 32
    "ib-size": "var(--control-h)",
    "ib-size-sm": "var(--control-h-sm)",
    // 图标尺寸与 Volta / Poetic Glyphs 统一笔触粗细（24×24 画板；<=13px 做光学校正加粗）
    "icon-md": "16px",
    "icon-sm": "14px",
    "icon-xs": "12px",
    "icon-stroke": "2.25",
    "icon-stroke-sub": "2.0",
    "icon-stroke-sm": "2.7",
    "icon-stroke-sub-sm": "2.4",
    // 图标按钮贴着内容边时的光学对齐：把命中区多出来的一半推到内容边外，图标本身与文字边缘对齐
    "ib-optical": "calc((var(--icon-sm) - var(--ib-size)) / 2)",
    "ib-optical-sm": "calc((var(--icon-sm) - var(--ib-size-sm)) / 2)",
    // 卡片 / 检查器里一行的水平内边距：头部、普通行、进度条块、分节内容共用，保证左缘对齐、左右相等
    "row-inset-x": "var(--space-3)",
    // 焦点环（键盘 :focus-visible）：按钮 / 行 / 胶囊统一一种，跟随元素自身圆角（outline 不改 border-radius）。
    // 独立控件向外偏 2px；贴着容器边的行（菜单项、分段格、列表行）向内收 2px，免得被容器裁掉。
    // 文本输入框不用它，用 --shadow-focus（整框描边）。
    "focus-ring-w": "2px",
    "focus-ring-color": "var(--primary)",
    "focus-ring-offset": "2px",
    "focus-ring-inset": "calc(-1 * var(--focus-ring-w))",
    "titlebar-h": "40px",
    // Windows 自绘窗口按钮（WindowControls）：固定在整个窗口右上角，与标题行垂直居中。
    // 让位宽度 = 3 个按钮 + 距窗口右缘的内边距 + 与 app 自己的按钮之间的最小间距（≥ 一档 --space）
    //         = 3 × 39 + 12 + 9 = 138
    "caption-btn-w": "39px",
    "caption-inset": "calc(var(--shell-gap) + var(--space-2))",
    "caption-gap": "var(--space-3)",
    "caption-reserve":
      "calc(3 * var(--caption-btn-w) + var(--caption-inset) + var(--caption-gap))",
    // 会话详情浮卡（T3 thread details）：浮在主区右上角、标题行下方，不挤占布局
    "details-card-w": "264px",
    "side-w": "280px",
    // 右侧面板默认 300：标题「任务监控」+ 固定 / 收起 + 窗口按钮让位区放得下不截断
    "insp-w": "300px",
    // 右栏打开子会话对话（旁聊 / 子代理）时至少这么宽，输入框和消息才放得下
    "insp-thread-w": "400px",
    "shell-gap": "var(--space-2)",
    "terminal-height": "201px",
    // 浮层：视口留白、菜单
    "viewport-inset": "var(--space-4)",
    "overlay-width": "calc(100vw - 2 * var(--viewport-inset))",
    "overlay-height": "calc(100vh - 2 * var(--viewport-inset))",
    "menu-inset": "var(--inset-group)",
    "menu-offset": "var(--space-2)", // 菜单与触发器的距离
    // 外圆角由「内层圆角 + 内边距」推导：菜单 6 + 6 = 12
    "r-popover": "calc(var(--r-sm) + var(--menu-inset))",
    "r-menu-item": inner("var(--r-popover)", "var(--menu-inset)"),
    // 模型选择器（Codex 式紧凑浮层）：宽 320，限高 440，超出时只有列表区滚动
    "model-picker-w": "320px",
    "model-picker-h": "440px",
    // 模型列表左右各预留一条等宽滚动槽（scrollbar-gutter: stable both-edges），宽度 = 列表内边距，
    // 滚动条出现 / 消失都不改变行宽，左右仍对称
    "mp-scrollbar": "var(--menu-inset)",
    // 输入框权限开关（T3 式四档）：宽 300，四个图标档位平分
    "perm-picker-w": "300px",
    // 分组卡（会话详情卡等）：内边距 6，行圆角 6 → 外圆角 12
    "r-group": "calc(var(--r-sm) + var(--inset-group))",
    "r-group-inner": inner("var(--r-group)", "var(--inset-group)"),
    // 设置对话框：侧栏内边距 9 + 导航项圆角 9
    "r-settings": "calc(var(--r-md) + var(--space-3))",
    // 对话框：内边距 18，外圆角 = 子控件圆角(6) + 18
    "dialog-inset": "var(--inset-surface)",
    "r-dialog": "calc(var(--r-sm) + var(--dialog-inset))",
    "r-dialog-inner": inner("var(--r-dialog)", "var(--dialog-inset)"),
    // 输入框
    "composer-inset": "var(--inset-card)",
    "r-composer": "calc(var(--r-sm) + var(--composer-inset))",
    "r-composer-inner": inner("var(--r-composer)", "var(--composer-inset)"),
    // 卡片
    "card-inset": "var(--inset-card)",
    "r-card": "var(--r-lg)",
    "r-card-inner": inner("var(--r-card)", "var(--card-inset)"),
    "r-comp-mini": "var(--r-lg)",
    // 侧栏会话行与沉淀区：行圆角 9；沉淀区 / 进行中列表的拖放高亮框左右各留 3 → 外圆角 12（同心），两处同一形状
    "r-sess": "var(--r-md)",
    "settle-inset": "var(--inset-tight)",
    "r-settle": "calc(var(--r-sess) + var(--settle-inset))",
    // 分段控件：外圆角 9，内边距 3 → 按钮 6
    "seg-inset": "var(--inset-tight)",
    "r-seg": "var(--r-md)",
    "r-seg-item": inner("var(--r-seg)", "var(--seg-inset)"),
    // 分段控件的滑动选中块（vibedesign 015）：在屏幕上移动 + 改宽 → in-out
    "dur-seg-thumb": "var(--dur-3)",
    "ease-seg-thumb": "var(--ease-in-out)",
    // 工具条里的按钮
    "toolbar-inset": "var(--inset-tight)",
    "r-toolbar": "var(--r-md)",
    "r-toolbar-item": inner("var(--r-toolbar)", "var(--toolbar-inset)"),
    // 提示 / toast
    "tooltip-inset": "var(--space-1) var(--space-3)",
    "toast-inset": "var(--inset-group)",
    "r-toast": "calc(var(--r-sm) + var(--toast-inset))",
    // 连续曲率圆角（@supports 内生效）
    "corner-shape": "squircle",
    // shoelace 的提示延迟与自绘 tooltip 同源
    "delay-tooltip": ms(durationMs.tooltipHover),
    // 旧名（仅保留仍在使用的）
    r: "var(--r-sm)",
    rl: "var(--r-md)",
    "r-pill": "var(--r-full)",
    // 动效角色
    "duration-none": "0ms",
    "duration-pop": "var(--dur-1)",
    "duration-ui-fast": "var(--dur-1)",
    "duration-ui-chev": "var(--dur-2)",
    "duration-view": "var(--dur-2)",
    "duration-press": "var(--p-dur-press)",
    "duration-settle-transition": "var(--dur-3)",
    "duration-settle-expand": "var(--p-dur-expand)",
    "duration-settle-ghost": "var(--dur-4)",
    "duration-settle-bump": "var(--p-dur-settle-bump)",
    "duration-settle-nod": "var(--p-dur-settle-nod)",
    "duration-settle-took": "var(--p-dur-settle-took)",
    // 字形逐帧节拍与 assets/brand/components/frames.json 是同一份契约，loader 测试按字面值比对，
    // 因此这里直接输出毫秒字面量而不是 var() 引用。
    "duration-glyph-frame": `${DURATION.glyphFrame}ms`,
    "duration-glyph-frame-slow": `${DURATION.glyphFrameSlow}ms`,
    "duration-ms": "1ms",
    "ease-settle-spring": "var(--ease-overshoot)",
    "ease-settle-bump": "var(--p-ease-settle-bump)",
    "ease-settle-out": "var(--p-ease-settle-out)",
    "ease-settle-fly": "var(--p-ease-settle-fly)",
    "ease-settle-collapse": "var(--ease-in-out)",
    // 导入插画（state/illustrations.ts）。颜色 / 混合方式按主题放在 themedDerived 里。
    /** 侧栏插画占侧栏下部的高度 */
    "illus-side-h": "38%",
    /** 侧栏插画的底边停在「已沉淀」和底栏上方，避免画里的墨线压在这两行文字下面影响阅读 */
    "illus-side-bottom": "96px",
    /** 默认透明底竖幅水墨侧栏图：贴近底栏上方舒展铺开，占比明显大于旧版小品 */
    "illus-side-default-h": "min(62%, 520px)",
    "illus-side-default-bottom": "52px",
    "illus-side-default-mask":
      "linear-gradient(to top, var(--clear) 0%, var(--mask-ink) 10%, var(--mask-ink) 86%, var(--clear) 100%)",
    /** 侧栏插画：底边短暂淡入、主体实、向上渐隐到侧栏底色 */
    "illus-side-mask":
      "linear-gradient(to top, var(--clear) 0%, var(--mask-ink) 10%, var(--mask-ink) 58%, var(--clear) 100%)",
    /** 正文背景插画：按图片自身的边，左侧和上方渐隐（两层用 mask-composite: intersect 取交集） */
    "illus-bg-mask":
      "linear-gradient(to right, var(--clear) 0%, var(--mask-ink) 55%), linear-gradient(to bottom, var(--clear) 0%, var(--mask-ink) 22%)",
    /** 新任务页装裱画：宽度随正文卡宽度变化，有上下限；高度按图片原始比例 */
    "illus-print-w": "clamp(220px, 24cqw, 340px)",
    /** 卡纸（画与外框之间的一圈纸边） */
    "illus-mat": "var(--space-4)",
    /** 设置网格里的明暗小标签：两种主题下都用固定的「纸色 / 夜色」，一眼看出这张图是哪一组 */
    "illus-chip-light-bg": "#f6f1e8",
    "illus-chip-light-fg": "#3b3a36",
    "illus-chip-dark-bg": "#1c2a2c",
    "illus-chip-dark-fg": "#d9e2e0",
  };
}

/** 依赖主题色的派生令牌（所有主题共用的公式）。 */
export const themedDerived: Vars = {
  shell: "var(--shell-solid)",
  "shell-glass-alpha": "40%",
  "shell-glass-alpha-illus": "38%",
  "ascii-bg-opacity": "0.68",
  "ascii-bg-saturate": "1.14",
  "shadow-mainc": "0 0 0 1px rgba(20, 22, 20, 0.085), 0 2px 10px rgba(20, 22, 20, 0.035), inset 0 1px 0 rgba(255, 255, 255, 0.85)",
  "shadow-mainc-glass": "inset 0 1px 0 rgba(255, 255, 255, 0.60), 0 10px 30px rgba(20, 22, 20, 0.11), 0 2px 8px rgba(20, 22, 20, 0.05)",
  "shadow-pane": "0 0 0 1px rgba(20, 22, 20, 0.065), 0 1px 4px rgba(20, 22, 20, 0.025), inset 0 1px 0 rgba(255, 255, 255, 0.72)",
  "shadow-card-glass": "inset 0 1px 0 rgba(255, 255, 255, 0.48), 0 6px 20px rgba(20, 22, 20, 0.08), 0 1px 4px rgba(20, 22, 20, 0.04)",
  "shadow-overlay-glass": "inset 0 1px 0 rgba(255, 255, 255, 0.64), 0 14px 36px rgba(20, 22, 20, 0.14), 0 2px 8px rgba(20, 22, 20, 0.06)",
  "shadow-kbd": "inset 0 0 0 1px var(--border-2), inset 0 -1px 0 var(--border-1)",
  "on-primary-kbd-bg": "color-mix(in srgb, var(--on-primary) 12%, transparent)",
  "shadow-kbd-on-pri": "inset 0 0 0 1px color-mix(in srgb, var(--on-primary) 34%, transparent)",
  "main-glass-alpha": "42%",
  "main-glass-alpha-illus": "38%",
  "main-glass-alpha-reading": "76%",
  "main-glass-alpha-new-ascii": "30%",
  "main-glass-alpha-new-illus": "26%",
  "glass-panel-alpha": "28%",
  "glass-card-alpha": "38%",
  "glass-overlay-alpha": "74%",
  "hero-glass-alpha": "68%",
  "code-glass-alpha": "84%",
  "glass-edge": "inset 0 1px 0 rgba(255, 255, 255, 0.56)",
  "glass-side-edge": "inset 0 1px 0 rgba(255, 255, 255, 0.56), 0 10px 30px rgba(20, 22, 20, 0.10), 0 2px 8px rgba(20, 22, 20, 0.05)",
  "glass-ring": "rgba(20, 22, 20, 0.08)",
  "glass-ring-strong": "rgba(20, 22, 20, 0.14)",
  "glass-divider": "rgba(20, 22, 20, 0.08)",
  "glass-pill-bg": "rgba(20, 22, 20, 0.05)",
  "glass-pill-bg-hover": "rgba(20, 22, 20, 0.09)",
  "glass-pill-active-bg": "color-mix(in srgb, var(--primary) 13%, transparent)",
  "glass-pill-active-border": "color-mix(in srgb, var(--primary) 28%, transparent)",
  "glass-nav-active-bg": "rgba(255, 255, 255, 0.44)",
  "glass-nav-active-ring": "inset 0 1px 0 rgba(255, 255, 255, 0.65), inset 0 0 0 1px rgba(20, 22, 20, 0.06)",
  "glass-text-muted": "color-mix(in srgb, var(--text) 48%, var(--text-2))",
  "glass-nopts-fg": "color-mix(in srgb, var(--text) 52%, var(--text-2))",
  "glass-btn-bg": "color-mix(in srgb, var(--content) 42%, transparent)",
  "glass-btn-bg-hover": "color-mix(in srgb, var(--content) 68%, transparent)",
  "glass-btn-border": "rgba(20, 22, 20, 0.09)",
  "glass-btn-border-hover": "rgba(20, 22, 20, 0.16)",
  "glass-btn-note-bg": "color-mix(in srgb, var(--primary-bg) 64%, transparent)",
  "glass-btn-note-bg-hover": "color-mix(in srgb, var(--primary-bg-hover) 80%, transparent)",
  "glass-btn-note-border": "color-mix(in srgb, var(--primary) 26%, transparent)",
  "glass-noise-opacity": "0.014",
  "card-surface": "var(--content)",
  "shadow-focus": "0 0 0 1px var(--primary-border), 0 0 0 3px color-mix(in srgb, var(--primary) 13%, transparent)",
  "shadow-pop": "var(--shadow-border), var(--shadow-float)",
  "user-bg": "color-mix(in srgb, var(--primary-bg-hover) 55%, var(--primary-bg))",
  "act-card": "var(--content)",
  "composer-bg": "var(--content)",
  "run-ink": "color-mix(in srgb, var(--run-fg) 55%, var(--text))",
  "run-shine": "var(--run-fg)",
  "spin-track": "color-mix(in srgb, var(--text-3) 25%, transparent)",
  "stop-ink": "var(--content)",
  // 文本选区（行内重命名等输入框）：主色淡染，不用系统蓝
  selection: "color-mix(in srgb, var(--primary) 24%, transparent)",
  "scrollbar-thumb": "color-mix(in srgb, var(--text-3) 32%, transparent)",
  "scrollbar-thumb-hover": "color-mix(in srgb, var(--text-3) 50%, transparent)",
  // 组件阴影
  "shadow-control": "inset 0 0 0 1px var(--border-1)",
  "shadow-checkbox": "inset 0 0 0 1px var(--border-1)",
  "shadow-composer-focus": "var(--shadow-focus)",
  "shadow-ring-sb": "inset 0 0 0 1px var(--border-3)",
  "shadow-ring-tree": "inset 0 0 0 1px var(--border-2)",
  "shadow-row-active": "inset 2px 0 0 var(--primary)",
  "shadow-settle-ring": "inset 0 0 0 1.5px var(--clear)",
  "shadow-settle-over": "inset 0 0 0 1.5px var(--primary)",
  "shadow-thseg": "var(--shadow-raised)",
  "shadow-terminal": "0 -20px 40px var(--content)",
  "shadow-ghost": "var(--shadow-border)",
  "shadow-ghost-lift": "var(--shadow-border), var(--shadow-float)",
  "shadow-comp-mini": "var(--shadow-border), var(--shadow-float)",
  "shadow-ring-border-4": "inset 0 0 0 1px var(--border-4)",
  "shadow-ring-content": "0 0 0 2px var(--content)",
  "shadow-ring-outer-2": "0 0 0 1px var(--border-2)",
  "shadow-set-divider": "inset -1px 0 0 var(--border-4)",
  "shadow-set-search-focus": "inset 0 0 0 1px var(--border-2), var(--shadow-focus)",
  "shadow-todo-dot": "inset 0 0 0 1.25px var(--border-1)",
  "review-sticky": "color-mix(in srgb, var(--content) 84%, var(--clear))",
  "review-ln-add-bg": "color-mix(in srgb, var(--success-border) 55%, var(--success-bg))",
  "review-ln-del-bg": "color-mix(in srgb, var(--error-border) 55%, var(--error-bg))",
  "review-hatch-stripe": "var(--fill-3)",
  "ulim-fill-mid": "color-mix(in srgb, var(--warning-text) 84%, var(--text-3))",
  // 导入插画 · 浅色主题只用浅色图：正片叠底（multiply），画纸的米白和应用底色融在一起，只留下颜料和墨线
  "illus-blend": "multiply",
  "illus-filter": "none",
  "illus-side-opacity": "0.66",
  "illus-side-default-opacity": "0.8",
  "illus-bg-strength": "1",
  "illus-bg-wash": "0.1",
  "illus-print-filter": "none",
  // 借用浅色图的压暗处理只在深色主题出现；浅色主题下保持原样
  "illus-dim-blend": "var(--illus-blend)",
  "illus-dim-filter": "none",
  "illus-mat-bg": "color-mix(in srgb, var(--content) 40%, #f6f1e8)",
  "illus-bevel": "color-mix(in srgb, var(--text) 10%, transparent)",
  "shadow-print":
    "var(--shadow-border), 0 1px 2px color-mix(in srgb, var(--text) 8%, transparent), 0 24px 48px -24px color-mix(in srgb, var(--text) 38%, transparent)",
  "ascii-bg-mask":
    "linear-gradient(180deg, color-mix(in srgb, var(--shell) 10%, transparent) 0%, transparent 12%, transparent 88%, color-mix(in srgb, var(--shell) 12%, transparent) 100%)",
  "illus-bg-veil":
    "linear-gradient(180deg, color-mix(in srgb, var(--shell) 12%, transparent) 0%, transparent 14%, transparent 88%, color-mix(in srgb, var(--shell) 14%, transparent) 100%), radial-gradient(ellipse 84% 82% at 62% 52%, transparent 0%, color-mix(in srgb, var(--shell) 4%, transparent) 72%, color-mix(in srgb, var(--shell) 12%, transparent) 100%)",
};

export const themedDerivedDark: Vars = {
  "shell-glass-alpha": "42%",
  "shell-glass-alpha-illus": "40%",
  "ascii-bg-opacity": "0.68",
  "ascii-bg-saturate": "1.12",
  "shadow-mainc": "0 0 0 1px rgba(255, 255, 255, 0.09), 0 4px 18px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.05)",
  "shadow-mainc-glass": "inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 12px 36px rgba(0, 0, 0, 0.46), 0 2px 10px rgba(0, 0, 0, 0.28)",
  "shadow-pane": "0 0 0 1px rgba(255, 255, 255, 0.075), 0 2px 10px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.045)",
  "shadow-card-glass": "inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 8px 24px rgba(0, 0, 0, 0.32), 0 2px 6px rgba(0, 0, 0, 0.20)",
  "shadow-overlay-glass": "inset 0 1px 0 rgba(255, 255, 255, 0.11), 0 16px 40px rgba(0, 0, 0, 0.48), 0 4px 12px rgba(0, 0, 0, 0.28)",
  "shadow-kbd": "inset 0 0 0 1px var(--border-2), inset 0 -1px 0 rgba(0, 0, 0, 0.38)",
  "main-glass-alpha": "42%",
  "main-glass-alpha-illus": "40%",
  "main-glass-alpha-reading": "76%",
  "main-glass-alpha-new-ascii": "32%",
  "main-glass-alpha-new-illus": "28%",
  "glass-panel-alpha": "26%",
  "glass-card-alpha": "36%",
  "glass-overlay-alpha": "66%",
  "hero-glass-alpha": "66%",
  "code-glass-alpha": "82%",
  "glass-edge": "inset 0 1px 0 rgba(255, 255, 255, 0.09)",
  "glass-side-edge": "inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 12px 36px rgba(0, 0, 0, 0.42), 0 2px 10px rgba(0, 0, 0, 0.24)",
  "glass-ring": "rgba(255, 255, 255, 0.10)",
  "glass-ring-strong": "rgba(255, 255, 255, 0.16)",
  "glass-divider": "rgba(255, 255, 255, 0.09)",
  "glass-pill-bg": "rgba(255, 255, 255, 0.07)",
  "glass-pill-bg-hover": "rgba(255, 255, 255, 0.12)",
  "glass-pill-active-bg": "color-mix(in srgb, var(--primary) 18%, rgba(0, 0, 0, 0.16))",
  "glass-pill-active-border": "color-mix(in srgb, var(--primary) 34%, transparent)",
  "glass-nav-active-bg": "rgba(255, 255, 255, 0.11)",
  "glass-nav-active-ring": "inset 0 1px 0 rgba(255, 255, 255, 0.10), inset 0 0 0 1px rgba(255, 255, 255, 0.07)",
  "glass-text-muted": "var(--text-2)",
  "glass-nopts-fg": "var(--text-2)",
  "glass-btn-bg": "rgba(255, 255, 255, 0.06)",
  "glass-btn-bg-hover": "rgba(255, 255, 255, 0.12)",
  "glass-btn-border": "rgba(255, 255, 255, 0.10)",
  "glass-btn-border-hover": "rgba(255, 255, 255, 0.18)",
  "glass-btn-note-bg": "color-mix(in srgb, var(--primary-bg) 62%, transparent)",
  "glass-btn-note-bg-hover": "color-mix(in srgb, var(--primary-bg-hover) 78%, transparent)",
  "glass-btn-note-border": "color-mix(in srgb, var(--primary) 34%, transparent)",
  "glass-noise-opacity": "0.020",
  "review-hatch-stripe": "var(--border-3)",
  "card-surface": "var(--elevated)",
  "user-bg": "color-mix(in srgb, var(--primary-bg) 55%, var(--fill-3))",
  "act-card": "var(--elevated)",
  "composer-bg": "var(--spotlight)",
  "run-ink": "var(--run-fg)",
  "run-shine": "color-mix(in srgb, var(--run-fg) 35%, white)",
  // 导入插画 · 深色主题用标为「深色」的夜景图，不做任何反相：深青色画纸本来就接近应用底色，
  // 按原色正常混合，靠渐隐遮罩和透明度让纸边消失；
  // 某个用途还没有深色图时借用浅色图，整体压暗到约 55% 亮度、正常混合（data-dim）。卡纸用深色面。
  "illus-blend": "normal",
  "illus-filter": "none",
  "illus-side-opacity": "0.62",
  "illus-side-default-opacity": "0.72",
  "illus-side-default-mask":
    "linear-gradient(to top, var(--clear) 0%, var(--mask-ink) 14%, var(--mask-ink) 84%, var(--clear) 100%)",
  "illus-bg-strength": "0.9",
  "illus-bg-wash": "0.12",
  "illus-print-filter": "brightness(0.88) contrast(1.04)",
  "illus-dim-blend": "normal",
  "illus-dim-filter": "brightness(0.55) saturate(0.85)",
  "illus-mat-bg": "var(--elevated)",
  "illus-bevel": "color-mix(in srgb, white 8%, transparent)",
  "shadow-print":
    "var(--shadow-border), 0 1px 2px color-mix(in srgb, black 30%, transparent), 0 24px 48px -20px color-mix(in srgb, black 70%, transparent)",
  "illus-bg-veil":
    "linear-gradient(180deg, color-mix(in srgb, var(--shell) 14%, transparent) 0%, transparent 14%, transparent 88%, color-mix(in srgb, var(--shell) 18%, transparent) 100%), radial-gradient(ellipse 84% 82% at 62% 52%, transparent 0%, color-mix(in srgb, var(--shell) 6%, transparent) 74%, color-mix(in srgb, var(--shell) 16%, transparent) 100%)",
};

export const glassVars: Vars = {
  "shell-glass": "color-mix(in srgb, var(--content) var(--shell-glass-alpha), transparent)",
  "shell-glass-illus": "color-mix(in srgb, var(--content) var(--shell-glass-alpha-illus), transparent)",
  "main-glass": "color-mix(in srgb, var(--content) var(--main-glass-alpha), transparent)",
  "main-glass-illus": "color-mix(in srgb, var(--content) var(--main-glass-alpha-illus), transparent)",
  "main-glass-reading": "color-mix(in srgb, var(--content) var(--main-glass-alpha-reading), transparent)",
  "main-glass-narrow-illus": "color-mix(in srgb, var(--content) 70%, transparent)",
  "main-glass-narrow-ascii": "color-mix(in srgb, var(--content) 74%, transparent)",
  "main-glass-new-ascii": "color-mix(in srgb, var(--content) var(--main-glass-alpha-new-ascii), transparent)",
  "main-glass-new-illus": "color-mix(in srgb, var(--content) var(--main-glass-alpha-new-illus), transparent)",
  "panel-glass": "color-mix(in srgb, var(--content) var(--glass-panel-alpha), transparent)",
  "card-glass": "color-mix(in srgb, var(--content) var(--glass-card-alpha), transparent)",
  "overlay-glass": "color-mix(in srgb, var(--elevated) var(--glass-overlay-alpha), transparent)",
  "hero-glass": "color-mix(in srgb, var(--composer-bg) var(--hero-glass-alpha), transparent)",
  "code-glass": "color-mix(in srgb, var(--fill-3) var(--code-glass-alpha), transparent)",
  "shell-blur": "blur(10px) saturate(1.30) contrast(1.02) brightness(1.01)",
  "shell-blur-dark": "blur(10px) saturate(1.22) brightness(1.0)",
  "main-blur": "blur(10px) saturate(1.30) contrast(1.02) brightness(1.01)",
  "main-blur-dark": "blur(10px) saturate(1.22) brightness(1.0)",
  "main-blur-new": "blur(5px) saturate(1.20) brightness(1.0)",
  "hero-blur": "blur(14px) saturate(1.24)",
  "overlay-blur": "blur(18px) saturate(1.28)",
};

/* ───────────────────────── 运行时（JS 计时） ───────────────────────── */

/** JS 侧计时，全部来自上面的 DURATION 或这里的交互时长常量。 */
export const durationMs = {
  paletteSearch: DURATION.fast,
  /** 第一次悬停提示的等待（vibedesign 025：标签类 500ms）。 */
  tooltipHover: 500,
  /** 同组内已经出现过提示后，移到邻居时立刻显示的宽限期。 */
  tooltipGroupGrace: 400,
  tooltipFocus: 250,
  /** 大块悬停预览（如变更文件的 diff 预览）首次打开的等待，与离开后的暖启动宽限期 */
  previewHover: 900,
  previewGrace: 400,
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
  /** 启动后等这么久再静默检查应用更新，避开首屏加载 */
  updateCheckDelay: 8000,
  /** 应用长时间开着时，每隔这么久再静默检查一次更新（6 小时） */
  updateRecheck: 6 * 60 * 60 * 1000,
  glyphFrame: DURATION.glyphFrame,
  glyphFrameSlow: DURATION.glyphFrameSlow,
  dragFly: 360,
  dragCollapse: DURATION.expand,
  dragCollapseDelay: 80,
  dragSnapBack: 240,
  dragAnimFallback: DURATION.fast,
  settleTook: 900,
  dragClickSuppress: 400,
  themeSwitch: DURATION.base,
  /** 列表首屏错开入场（vibedesign 027）：最多 8 项，第 8 项之后与第 8 项同时出现；整段结束后撤掉标记 */
  listStaggerMax: 8,
  listStaggerTotal: DURATION.enterContentDelay + 7 * DURATION.enterStagger + DURATION.enterContent,
} as const;

/**
 * vibedesign 030 流式文字匀速输出（useSmoothStream）：
 * 平时按 baseCps 匀速放字；积压变多时提速，显示进度最多落后约 lagMs；单帧步长按 maxFrameMs 封顶（后台切回不一次跳完）。
 */
export const STREAM = {
  baseCps: 60,
  lagMs: 400,
  maxFrameMs: 50,
} as const;

/** 鼠标拖拽阈值：按下后移动超过这个距离才开始拖拽（桌面端不用长按）。 */
export const DRAG_THRESHOLD_PX = 4;

export function settleEasing(phase: "out" | "fly" | "collapse"): string {
  return phase === "collapse" ? EASING["in-out"] : EASING[`settle-${phase}`];
}
