# Sonnet 品牌资源（Volta 图标 · Poetic Glyphs）

来源：Sonnet Brand Kit（「Sonnet / 十四行诗 · Volta 品牌图标与 Poetic Glyphs 原创动态字形资源包」）。这里只收应用里用到或作为源文件保留的部分，资源包的 `preview.html` 不入库。

## 目录

| 路径 | 内容 | 仓库里的用处 |
| --- | --- | --- |
| `icon/volta-app.svg`、`volta-app-dark.svg` | 主图标（浅 / 深），#EDEAE3 底、#282724 墨、#B84635 朱红转折 | 源文件 |
| `icon/volta-app-*.png` | 16–1024px PNG（资源包原图） | `src-tauri/icons/icon.png` = 512px（光学包最大 256px、构形与原图相同，保留 512）；README 顶部用 256px |
| `icon/volta-app.ico` | 资源包原版 ico（从 1024px 缩小，小尺寸发糊） | 仅作源文件，已由光学校正版取代 |
| `icon/volta-mark.svg`、`volta-mark-mono.svg`、`volta-mark-1024.png` | 透明底标志（彩色 / 单色） | `BrandMark` 28px 及以上（关于页 32px、引导页 34px）按 mono 版内联绘制 |
| `optical/app-icons/` | **设计方光学校正应用图标**：16 / 20 / 24 / 32 / 40 / 48 / 64 / 128 / 256 px 的 PNG 与 SVG，`volta-optical.ico` 九帧 | `src-tauri/icons/icon.ico` = `volta-optical.ico`（exe、任务栏、NSIS 安装包图标）；`public/favicon-32.png` = `volta-32.png`；`public/favicon.svg` = `volta-32.svg`（标签页 16px 下比原 240 视口版清楚） |
| `optical/in-app/` | **设计方光学校正应用内标志** 16 / 20 / 24px：`*-theme.svg`（currentColor 墨 + #B84635 朱红）与浅 / 深预着色 SVG、PNG | `src/components/visual/Marks.tsx` 的 `BrandMark` 内联 `*-theme.svg` 路径：≤17px 用 16、≤22px 用 20、其余到 27px 用 24 |
| `optical/nsis/` | 安装包页首 / 侧栏的矢量源（SVG）与预览 PNG | `src-tauri/installer/header.bmp`（150×57）、`sidebar.bmp`（164×314）直接取自资源包的 BMP |
| `optical/optical-paths.json`、`state-colors.css` | 各尺寸路径数据；状态色候选值 | 仅作参考（状态色沿用应用语义色，见下） |
| `optical/README.md` | 资源包原说明 | — |
| `glyphs/*.svg` | 8 种状态字形的独立 SVG（深朱红 / `-light` 浅朱红） | 仅作源文件；应用内不直接引用 |
| `components/frames.json` | 全部帧路径、帧间隔、减少动效代表帧 | `src/components/visual/glyphFrames.ts` 逐帧转写；`tests/visual/loader.cjs` 校验两者一致 |
| `components/SonnetGlyph.tsx`、`sonnet-glyph.mjs` | 资源包自带的 React / Web Component 实现 | 仅作参考；应用内由 `src/components/visual/Loader.tsx` 改写接入 |

## 应用内的约定

- 状态字形在应用里**不用朱红**，按状态取主题色：运行中 `--accent`，待确认 `--warn`，完成 `--ok`，报错 `--bad`；`<Loader color>` 可覆盖。朱红只留给应用图标与品牌标志的转折笔，避免「思考中」和红色报错叉混淆。
- 帧间隔取自 `src/styles/tokens.css` 的 `--duration-glyph-frame`（180ms）与 `--duration-glyph-frame-slow`（540ms）。
- 12–14px 时线宽从 2.8 加到 3.2，圆点外加 1.4 单位描边，使单点帧在 12px 下仍约 2px。
- 状态色与品牌色分离已获设计方确认；`optical/state-colors.css` 的候选值不替换主题变量。我们的 `--accent / --warn / --ok / --bad` 在森林、羊皮纸两套配色的浅 / 深背景上对比度均 ≥3:1（最低：森林浅色侧栏 #f6f6f6 上 `--ok` 3.08、`--warn` 3.10），满足 14–16px 图形的要求。
- 应用内标志的朱红转折笔按资源包要求在深浅主题下都用 #B84635（`--volta-deep`），以行内 style 写死，不跟 `--brand-turn`（深色为浅朱红 #D98268，仍用于其他品牌场景）。
- 安装包的 `src-tauri/installer/header.bmp`、`sidebar.bmp` 取自光学资源包（白底横排字标 / 炭墨竖幅）。

## 光学校正资源包

`optical/` 来自设计方的「Sonnet · Volta 光学校正资源包」（Sonnet-Brand-Kit-Optical），取代此前本仓库自行派生的小尺寸图标（`volta-app-small*`，已删除）。16–64px 应用图标与 16 / 20 / 24px 应用内标志均为设计方逐尺寸独立绘制，不从大图缩小。资源包的 `previews/` 与 BMP 副本不入库。资源包注明尚未在真实 Windows 多 DPI 外壳、NSIS 安装器中验证，需在目标平台复核 100% / 125% / 150% / 200% 缩放与图标缓存。

修改字形时先改 `components/frames.json`，再同步 `glyphFrames.ts`。
