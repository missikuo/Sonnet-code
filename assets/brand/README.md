# Sonnet 品牌资源（Volta 图标 · Poetic Glyphs）

来源：Sonnet Brand Kit（「Sonnet / 十四行诗 · Volta 品牌图标与 Poetic Glyphs 原创动态字形资源包」）。这里只收应用里用到或作为源文件保留的部分，资源包的 `preview.html` 不入库。

## 目录

| 路径 | 内容 | 仓库里的用处 |
| --- | --- | --- |
| `icon/volta-app.svg`、`volta-app-dark.svg` | 主图标（浅 / 深），#EDEAE3 底、#282724 墨、#B84635 朱红转折 | `public/favicon.svg` 复制自浅色版 |
| `icon/volta-app-*.png` | 16–1024px PNG | `src-tauri/icons/icon.png` = 512px；`public/favicon-32.png` = 32px；README 顶部用 256px |
| `icon/volta-app.ico` | Windows 多尺寸图标（16–256） | `src-tauri/icons/icon.ico`（exe 与 NSIS 安装包图标） |
| `icon/volta-mark.svg`、`volta-mark-mono.svg`、`volta-mark-1024.png` | 透明底标志（彩色 / 单色） | `src/components/visual/Marks.tsx` 的 `BrandMark` 按 mono 版内联绘制，墨色继承 `currentColor`，转折笔用 `--brand-turn` |
| `glyphs/*.svg` | 8 种状态字形的独立 SVG（深朱红 / `-light` 浅朱红） | 仅作源文件；应用内不直接引用 |
| `components/frames.json` | 全部帧路径、帧间隔、减少动效代表帧 | `src/components/visual/glyphFrames.ts` 逐帧转写；`tests/visual/loader.cjs` 校验两者一致 |
| `components/SonnetGlyph.tsx`、`sonnet-glyph.mjs` | 资源包自带的 React / Web Component 实现 | 仅作参考；应用内由 `src/components/visual/Loader.tsx` 改写接入 |

## 应用内的约定

- 状态字形在应用里**不用朱红**，按状态取主题色：运行中 `--accent`，待确认 `--warn`，完成 `--ok`，报错 `--bad`；`<Loader color>` 可覆盖。朱红只留给应用图标与品牌标志的转折笔，避免「思考中」和红色报错叉混淆。
- 帧间隔取自 `src/styles/tokens.css` 的 `--duration-glyph-frame`（180ms）与 `--duration-glyph-frame-slow`（540ms）。
- 12–14px 时线宽从 2.8 加到 3.2，圆点外加 1.4 单位描边，使单点帧在 12px 下仍约 2px。
- 安装包的 `src-tauri/installer/header.bmp`、`sidebar.bmp` 已把旧标志换成 Volta 标志（浅墨 + 浅朱红）。

修改字形时先改 `components/frames.json`，再同步 `glyphFrames.ts`。
