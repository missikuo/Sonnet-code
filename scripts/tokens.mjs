// 由 src/styles/tokens.ts（唯一来源）生成 src/styles/tokens.css。
// 用法：node scripts/tokens.mjs          写入
//       node scripts/tokens.mjs --check  只校验生成物是否最新（CI / 提交前）
// 需要 Node ≥ 22.18（内置 TypeScript 类型擦除）。
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const T = await import("../src/styles/tokens.ts");
const out = fileURLToPath(new URL("../src/styles/tokens.css", import.meta.url));

const block = (selector, vars, extra = []) =>
  `${selector} {\n${[...extra, ...Object.entries(vars).map(([k, v]) => `--${k}: ${v};`)]
    .map((l) => `  ${l}`)
    .join("\n")}\n}\n`;

const parts = [];
parts.push(`/*
 * ⚠️ 自动生成，请勿手改。来源：src/styles/tokens.ts（pnpm tokens 重新生成）。
 * 三层：primitive（--p-*，业务样式禁止直接引用）→ semantic → component。
 * 主题：data-theme="light|dark"；配色：data-palette="forest|parchment"；
 * 外壳玻璃：data-glass="on|off"；对话：data-chat-font / data-chat-size / data-chat-width。
 */
@property --viewport-inset {
  syntax: '<length>';
  inherits: true;
  initial-value: 0px;
}
@property --menu-inset {
  syntax: '<length>';
  inherits: true;
  initial-value: 0px;
}
`);
parts.push("/* 1. primitive */\n" + block(":root", T.primitiveVars()));
parts.push("/* 2. semantic */\n" + block(":root", T.semanticVars()));
parts.push("/* 3. component */\n" + block(":root", T.componentVars()));
parts.push(
  block(":root[data-chat-font='serif']", { "chat-font": "var(--serif)" }) +
    block(":root[data-chat-size='sm']", { "chat-fs": "var(--fs-sm)" }) +
    block(":root[data-chat-size='lg']", { "chat-fs": "var(--fs-lg)" }) +
    block(":root[data-chat-width='wide']", { "chat-width": "968px" }),
);
const { forest, parchment } = T.themeColors;
parts.push("/* 主题色：森林 Forest（默认） */\n" +
  block("[data-theme='light']", { "brand-turn": "var(--volta-deep)", ...forest.light, ...T.dataColors.light }, ["color-scheme: light;"]) +
  block("[data-theme='dark']", { "brand-turn": "var(--volta-light)", ...forest.dark, ...T.dataColors.dark }, ["color-scheme: dark;"]));
parts.push("/* 主题色：羊皮纸 Parchment */\n" +
  block("[data-theme='light'][data-palette='parchment']", parchment.light) +
  block("[data-theme='dark'][data-palette='parchment']", parchment.dark));
parts.push("/* 依赖主题色的派生令牌 */\n" +
  block("[data-theme]", T.themedDerived) +
  block("[data-theme='dark']", T.themedDerivedDark) +
  block("[data-theme][data-glass='on']", T.glassVars));
parts.push(`/* 连续曲率圆角：支持 corner-shape 的 WebView2 / Chromium 上把所有圆角换成 squircle；
   胶囊与圆形（--r-full / --r-circle）在组件层用 corner-shape: round 还原。 */
@supports (corner-shape: squircle) {
  :where(*, *::before, *::after) {
    corner-shape: var(--corner-shape);
  }
}
`);
parts.push(`/* 首帧底色（index.html 同步加载本文件，避免启动闪白） */
html {
  background: var(--shell-solid);
}

/* 主题 / 配色切换：颜色过渡（由 App 在切换瞬间加上 .theming） */
html.theming,
html.theming *,
html.theming *::before,
html.theming *::after {
  transition:
    background-color var(--dur-theme) var(--ease-in-out),
    border-color var(--dur-theme) var(--ease-in-out),
    color var(--dur-theme) var(--ease-in-out),
    fill var(--dur-theme) var(--ease-in-out),
    box-shadow var(--dur-theme) var(--ease-in-out) !important;
}
`);
const css = parts.join("\n");

if (process.argv.includes("--check")) {
  const current = readFileSync(out, "utf8");
  if (current !== css) {
    console.error("tokens.css 不是由 tokens.ts 生成的最新版本，请运行 pnpm tokens");
    process.exit(1);
  }
  console.log("tokens.css 与 tokens.ts 一致");
} else {
  writeFileSync(out, css);
  console.log("已生成 src/styles/tokens.css");
}
