# Sonnet · Volta 光学校正资源包

本包是原品牌资源的补充，不替换 Poetic Glyphs 的路径和动画。主品牌的墨色与朱红转折不变。

## 1. Windows 应用图标

`app-icons/volta-optical.ico` 为九帧多尺寸图标（16 / 20 / 24 / 32 / 40 / 48 / 64 / 128 / 256 px）；16–128px 使用带 alpha 和 AND mask 的 32-bit DIB，256px 使用 PNG。每帧已解码并与独立 PNG 逐像素比对一致。

`app-icons/` 提供全部九个尺寸的 PNG 和 SVG。16–64px 为独立像素坐标绘制，不从 1024px 以下采样。16px 使用五笔、20px 使用六笔，24px 及以上恢复七笔。小图标放大标志的有效面积，半像素对齐细笔画，适度放宽字行间隙，并以极轻的中性边界避免底板在浅色任务栏上融入背景。128/256px 保留原标志构形和底板。

- Windows 主应用和任务栏图标优先引用新 ICO，而不是运行时从 1024px 缩小。
- 如果标题栏使用独立 PNG，按实际设备像素大小挑选最接近的尺寸；不要将 16px PNG 机械放大到 20/24px。
- 替换后重新构建安装包；如果系统仍显示旧图标，请留意 Windows 图标缓存或旧快捷方式。
- `previews/taskbar-proof.png` 为模拟浅色、深色任务栏的无缩放预览与最近邻像素放大对比，不是实际 Windows 外壳截图。
- 尚未在真实 Windows 多 DPI 外壳或标题栏中运行 Sonnet；需在目标平台复核 100%、125%、150%、200% 等缩放及系统图标缓存行为。

## 2. 应用内透明小标志

`in-app/volta-mark-{16,20,24}-theme.svg` 为透明底、经单独光学校正的 SVG，黑色笔触使用 currentColor，朱红始终为 #B84635。默认推荐 20px UI 尺寸。它与应用图标的区别是去除底板，并扩大有效笔触占比。

随主题变化时，请把 SVG **内联**进 DOM 或作为 SVG 组件导入，再设置父级 color：

```css
.sonnet-brand-mark {
  color: var(--text-primary);
  width: 20px;
  height: 20px;
  flex: 0 0 20px;
}
```

只需把 theme.svg 的原始 SVG 元素放入相应容器并设置 class。React 中 SVG strokeWidth 等属性按 JSX 语法转换（或使用项目既有 SVG 导入机制）。注意 CSS 全局规则不要覆盖朱红笔画。

如果通过 img src 使用外部 SVG，父级 currentColor 不会传进 SVG；请根据主题切换预着色资源：
- *-light-ui.svg / .png：浅色 UI 使用深墨色。
- *-dark-ui.svg / .png：深色 UI 使用浅墨色。
三个尺寸均提供固定配色 SVG 与 PNG，红色转折保持 #B84635。

## 3. NSIS 配图

- `nsis/header.bmp`：150 × 57，24 位 RGB、未压缩 BMP、白底。横排品牌字标与 Volta，适合常规白色安装器页首。
- `nsis/sidebar.bmp`：164 × 314，24 位 RGB、未压缩 BMP、炭墨黑底。独立的竖幅品牌构图，带 Sonnet 和十四行诗。
- 同目录 SVG 为可编辑的矢量源（字标与中文已经转为路径）；PNG 为预览用。
- `previews/mark-and-nsis-proof.png` 为原始像素大小预览。
- 需在项目 NSIS 配置中将原 header/sidebar 路径换为上述 BMP。NSIS 布局、安装包构建、实际安装器页首背景和 DPI 行为未在本环境运行验证。

## 4. Poetic Glyphs 状态色确认

赞同业务状态色与品牌色分离；原动效和状态帧序列不变。朱红仅作为 Volta 转折笔颜色，运行状态不再用朱红。

| 状态 | 颜色语义 | 示例浅色 UI | 示例深色 UI |
| --- | --- | --- | --- |
| thinking / searching / reading / planning / writing | 森林绿（运行） | #276749 | #75B995 |
| waiting | 琥珀黄（需确认） | #8B5800 | #E8B04B |
| complete | 绿（成功） | #276749 | #75B995 |
| error | 红（异常） | #B42318 | #F38B84 |

以上颜色是候选值，不覆盖 Sonnet 已有主题变量。优先沿用产品现有语义色；在真实背景上检查小图标及状态文字对比。运行与完成同色合理，但必须通过循环/静态差异、终态形状和状态文字区分，不只依赖颜色。待确认保持较慢节奏，完成、报错停止循环；系统减少动态效果时保留状态文字及静态帧。

原组件 `SonnetGlyph` 的 color 可以直接传入应用语义色变量。此包额外提供 `state-colors.css` 作为可选参考，并不要求替换主题系统。

## 5. 验证记录

- 所有 SVG XML 解析、视口与尺寸一致。
- 所有 PNG 解码成功；ICO 九帧精确像素等于对应 PNG。
- 两张 BMP 文件头、尺寸、24 位色深和 BI_RGB 压缩值（0）已检查。
- 已检查浅、深任务栏模拟合成图、侧栏标志，以及两张安装图的原生像素展示。
- 未执行真实 Windows/NSIS 构建验证。请接入后核对系统实际渲染。
