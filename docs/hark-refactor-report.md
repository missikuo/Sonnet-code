# 前端设计系统改造报告（hark/ui-design-system-refactor）

基线：`d5a0812`。范围：Tauri 2 + React 19 + Vite 的 Windows 桌面前端（无移动端）。
参考规范：[vibedesign.tips](https://vibedesign.tips/zh/) 004 / 009 / 015 / 017 / 025 / 026 / 027 / 028 / 029 / 030 / 031、README 的 Poetic Glyphs 规则。

## 1. 审计清单（问题 → 修复 → 文件）

| # | 问题 | 修复 | 主要文件 |
|---|---|---|---|
| 1 | tokens.css 手写，CSS 与 JS 计时各存一份数值，容易漂移 | `tokens.ts` 作为唯一来源，`pnpm tokens` 生成 tokens.css，`pnpm tokens:check` 校验；运行时计时直接读 `durationMs` | `src/styles/tokens.ts`、`scripts/tokens.mjs`、`src/styles/tokens.css` |
| 2 | 变量没有分层，业务样式直接引用原始值 | primitive（`--p-*`）→ semantic → component 三层；业务样式禁止直接用 `--p-*` | 同上 |
| 3 | 间距档位过多（5/7/9/11/13…），像素字面量散落 | 收敛为 3px 基准的 12 档刻度；新增 `--inset-*` 嵌套等距令牌；各视图容器改为四边相等 | `tokens.ts`、`src/features/*/*.css`、`prototype.css` |
| 4 | 嵌套圆角凭感觉，内外不同心 | 所有嵌套圆角由公式推导：外 = 内 + 内边距，内 = max(0, 外 − 内边距)；`@supports (corner-shape: squircle)` 统一连续曲率 | `tokens.ts`（component 层）、`controls.css` |
| 5 | z-index 字面量互相覆盖，tooltip 被 toast 盖住 | `--z-*` 层级刻度，tooltip 提到 toast 之上 | `tokens.ts` 及全部样式 |
| 6 | 移动端 / 触屏代码在桌面 WebView2 里只是负担 | 删除，见第 5 节 | 18 个文件 |
| 7 | 三套分段控件、手写 tablist、浮层状态判断复制 8 份 | 收口到 `Segmented` / `TabList` / `hasOpenOverlay()`；修正收件箱 / 审阅漏判 `.pop.show` | `src/components/ui/*`、各视图 |
| 8 | 原生 `title` 与自绘提示并存、延迟不一；点击后提示一直挂着 | 42 处 `title` 改为 `data-tip`；首次 500ms、同组 400ms 暖启动；按下后指针离开前不再弹 | `Tooltip.tsx`、各视图 |
| 9 | diff 悬停预览一碰就开，划过列表闪烁 | 首次 900ms，已开 / 刚关 400ms 内原地切换 | `ReviewView.tsx`、`tokens.ts` |
| 10 | 危险确认默认聚焦执行按钮；改过内容点遮罩丢失输入 | 危险确认默认聚焦「取消」、Enter 不直接执行；脏输入点遮罩不关闭 | `Dialog.tsx` |
| 11 | 失败 toast 自动消失、读屏不播报 | `role=alert`、不自动消失、左侧错误色标识 | `Toast.tsx`、`useToast.ts` |
| 12 | 各视图各写滚动条样式；内容超一屏时横向跳动 | 全局统一细滚动条；主列表 `scrollbar-gutter: stable` | `index.css`、各视图 |
| 13 | 「草稿」用立即生效的 Switch 表达随提交生效的选项 | 改为 `Checkbox` | `PrPanel.tsx`、`ui/Checkbox.tsx` |
| 14 | 设置对话框退出比进入还慢 | 退出 ease-in 120ms（离开比进入短） | `settings.css` |
| 15 | loader 测试按字面值找 `--duration-glyph-frame: 180ms`，生成物是 `var()` 引用 | 生成器对字形帧时长直接输出毫秒字面量（与 `frames.json` 同一契约） | `tokens.ts` |
| 16 | 删除旧别名（`--bg/--fg/--ok/--warn…`）后，终端配色仍在读旧名 → 终端颜色为空 | 改读语义层令牌，用探针元素把 `var()` / `color-mix()` 解析成 rgb 再交给 xterm | `TerminalPane.tsx`、`tests/visual/loader.cjs` |
| 17 | 菜单 / 面板入场只是 3px 淡入；命令面板入场关键帧丢掉 `translateX(-50%)`，动画期间横向跳动 | 027 入场：菜单从触发器一侧展开并随上下翻转；居中面板弹簧落位；提示 4px 无回弹 | `controls.css`、`overlayPosition.ts`、`Menu.tsx`、`Tooltip.tsx` |
| 18 | 流式回答新块只做 5px 上移淡入 | 030 Blur in：400ms，模糊在前 60% 清掉；只动 opacity / filter，不改折行；`aria-busy` | `workbench.css`、`TurnItem.tsx` |
| 19 | 回答前同时出现旋转 spinner + 跳动三点，与轮次头部字形重复；运行中步骤用旋转 spinner（违反 Poetic Glyphs 不旋转规则） | 等待态只留一行文字占位（300ms 内首块到达则不出现，同位同高）；运行中步骤改用逐帧字形 | `TurnItem.tsx`、`workbench.css` |
| 20 | 67 处省略号截断没有任何查看全文的方式 | TooltipHost 自动识别「真正被截断」的文字（省略号 / line-clamp），仅截断时显示全文，贴在文字上方、与起点对齐；放得下的文字不弹 | `Tooltip.tsx`、`controls.css` |
| 21 | 文件路径末尾省略，真正有区分度的文件名、扩展名反而被切掉（029） | 新增 `MiddleEllipsis`：省略号落在中间，尾部始终可见；纯 CSS（只有头部收缩，尾部最多占「整宽 − 1em」），DOM 里仍是全文；TooltipHost 识别 `.mid-trunc`，只有真被截断才弹全文。**只用于文件路径**（审阅标题 / 文件目录、文件抽屉）。第三轮按产品意见回退：详情卡「分支与 PR」、收件箱、终端、自动化里的**分支名恢复末尾省略**（如 `sonnet/sideb…`），截断时由 TooltipHost 弹全文（自动化运行行去掉常驻 `data-tip`，改为只在截断时提示） | `ui/MiddleEllipsis.tsx`、`Tooltip.tsx`、审阅 / 文件抽屉 |
| 22 | 标签栏 / 胶囊行在窄窗口下换行挤乱或被裁掉，看不出还能滚（029） | `.edge-fade`：横向滚动、隐藏滚动条、两端按滚动位置渐隐（滚动驱动动画，放得下时无遮罩；它不随时间播放，减少动效时保留）。用于 `.ptabs` / `.pchips` / 问题卡 Q1·Q2 标签；`.pchips` 改为不换行 | `controls.css`、`pages.css`、6 个视图 |
| 23 | 流式回答一阵一阵到：卡一下、跳一大段（030） | `useSmoothStream`：缓冲后匀速放字（60 字/秒），积压多时提速、最多落后约 400ms；完成 / 停止立即放完；减少动效不缓冲；挂载时已有文字直接显示 | `ui/useSmoothStream.ts`、`TurnItem.tsx`、`tokens.ts`（`STREAM`） |
| 24 | 流式 Markdown 末尾的半截 `**`、`[链接](`、``` 先按普通文字画出、闭合时整段跳变（030） | `prepareStreamingMarkdown` 只处理最后一行：补齐未闭合的 `**` / `~~` / 行内代码，半截链接只显示文字，半截围栏 / 只有 `#` 的行先不画，代码块里半截闭合围栏先藏 | `workbench/streamMarkdown.ts`、`TurnItem.tsx` |
| 25 | 浮层容器和内容同时出现，没有层次（027 / 009） | 确认框 / 命令面板 / 菜单 / 设置：容器先到，内容晚 40ms、逐项错开 20ms（菜单最多 8 项；命令面板只错开输入框与结果区） | `controls.css`、`tokens.ts` |
| 26 | 模态框打开时背后界面原样清晰，注意力不集中（015） | 确认框 / 设置打开时 `.app` 缩到 0.985、模糊 2px、降饱和，关闭同一过渡回位；命令面板不后退；减少动效时不缩放只模糊 | `controls.css`、`tokens.ts` |
| 27 | Esc 关闭设置后立即按 Ctrl+N 没反应（loader 测试超时的真正原因） | 全局快捷键把**正在退场**的 `.set-modal[data-state=closing]` 也当成打开的模态框；改为只拦截未退场的。Ctrl+N 新建会话在 SPEC §7 有列出、本来已实现，测试无需改动 | `useGlobalShortcuts.ts` |
| 28 | prototype.css 里块级容器仍是「上下 9 / 左右 12」 | 空状态、关联条、错误块、评论、用量提示改为四边 `--inset-card`；横幅内边距与 gap 统一；`.quota` 修正 `calc(100% + 16px)` 与 2×9px 外扩不一致 | `prototype.css` |
| 29 | 模型选择器笨重：左侧图标筛选栏、搜索框套在另一个框里且下划线错位、每个推理档位各占一行（Gemini Helium (High)/(Low)…）、每行都有星标、组标题吵、滚动条被圆角裁掉；推理力度另开一个按钮 | 新增 Codex 式 `ModelPicker`：约 320px 紧凑浮层，放不下时向上展开；无边框搜索贴着浮层内边距、下方一条细分隔线，↑/↓/Enter/Esc 且焦点始终在搜索框（`aria-activedescendant`）；每个基础模型一行（档位变体合并，`splitEffortVariant`），提供方图标 + 名称 + 可选一行说明 + 选中打勾；按账号分组，组标题右侧只显示一次剩余额度（低额度停顿色 / 0% 错误色），0%、未登录、不支持当前审批模式的账号置灰并提示原因；底部「推理强度」Segmented 只列模型支持的档位，切档不关浮层、选模型关浮层；「最近使用」最多 3 个；底栏「管理提供方…」。触发器显示「模型 · 档位」（如 `GPT-5.4 · High`，模型名末尾省略）。圆角同心：浮层 `--r-popover` = 行 `--r-menu-item` + `--menu-inset`；列表左右内边距对称，滚动条只在列表区。删除旧选择器的图标栏、星标收藏（`sonnet.favoriteModels`）、`providerGroup` / `modelKey` 与对应 CSS，以及单独的推理力度按钮 | `ui/ModelPicker.tsx`、`Menu.tsx`、`Picker.tsx`、`picker.css`、`Composer.tsx`、`state/reasoningEffort.ts`、`tokens.ts`（`--model-picker-w/h`）、`SPEC.md` §3.4 |
| 30 | 权限菜单是 5 项文字列表，菜单名「自动批准 · Auto」和胶囊「自动审批」、设置「自动」对不上；计划不支持时也提示「不支持只读」；无任务时 toast 显示原始枚举「默认审批模式：Auto」；侧栏账号菜单额度写成 `session 72% · weekly 58%`、名称顺序是「工作号 · Pi」、整组置灰不说明原因 | T3 式 `PermissionPicker`：四档图标分段（只读 / 逐项审批 / 自动审批 / 完全访问）+ 一行说明 + 独立「计划」开关，切档不关浮层，不支持的档位悬停显示该档专属原因；`state/approvalModes.ts` 作为唯一中文名来源，输入框、toast、设置、自动化、引导统一；Shift Tab 顺序改为 只读 → 逐项审批 → 自动审批 → 计划（仍跳过完全访问）；侧栏账号菜单改为「提供方 · 账号名」「5 小时 72% · 本周 58%」，不可切换时顶部一行写原因、单个账号写不支持的模式或登录状态 | `ui/PermissionPicker.tsx`、`permission.css`、`Menu.tsx`、`Composer.tsx`、`workbench/utils.ts`、`state/approvalModes.ts`、`glyphs.tsx`（lock / shieldok / unlock）、`App.tsx`（账号菜单文案）、`tokens.ts`（`--perm-picker-w`）、`SPEC.md` §4.4 |

## 2. 令牌架构

```
src/styles/tokens.ts   ← 唯一来源（数值 + 公式）
        │  pnpm tokens（scripts/tokens.mjs）
        ▼
src/styles/tokens.css  ← 生成物，禁止手改；pnpm tokens:check 校验一致
```

三层：

1. **primitive `--p-*`**：纯数值，由常量表循环生成 —— `--p-space-{3…90}`、`--p-radius-*`、`--p-fs-*`、`--p-dur-*`、`--p-ease-*`、`--p-z-*`。业务样式不得直接引用。
2. **semantic**：有含义的名字 —— `--space-1…30`、`--inset-*`、`--r-*`、`--dur-*`、`--ease-*`、`--z-*`、主题色（`--text`、`--content`、`--primary`、`--success`、`--warning-text` …，按 `data-theme` / `data-palette` 切换）。
3. **component**：组件尺寸与公式 —— `--menu-inset`、`--r-popover`、`--r-menu-item`、`--composer-inset`、`--r-seg-item`、`--duration-glyph-frame` 等。

例外：`--duration-glyph-frame` / `-slow` 直接输出 `180ms` / `540ms` 字面量，因为它和 `assets/brand/components/frames.json` 是同一份品牌契约，测试按字面值比对。

JS 侧通过 `import { durationMs, DURATION } from 'src/styles/tokens'` 取同一份数值（tooltip / toast / 拖拽 / 字形时钟），不再 `getComputedStyle` 回读。

第一轮新增动效令牌：`--ease-enter`、`--ease-enter-bounce`（约 6.6% 过冲）、`--ease-enter-spring`（阻尼比 0.68 弹簧采样为 `linear()`）、`--dur-enter-menu/-fade`（360/170）、`--dur-enter-tip/-fade`（140/100）、`--dur-enter-panel/-fade`（180/80）、`--dur-stream-in`（400）、`--dur-wait-delay`（300）、`--dur-wait-in`（280）、`--enter-squash-main/-cross`（0.86/0.96）、`--enter-offset-*`、`--stream-blur`（1.5px）。

第二轮新增：`--dur-enter-content`（160）、`--dur-enter-content-delay`（40）、`--dur-enter-stagger`（20）、`--dur-recede`（220）、`--enter-offset-content`（4px）、`--recede-scale`（0.985）、`--recede-blur`（2px）、`--recede-saturate`（0.9）、`--edge-fade`（= `--space-8`）；运行时常量 `STREAM = { baseCps: 60, lagMs: 400, maxFrameMs: 50 }`（JS 专用，不进 CSS）。

## 3. 间距与圆角规则

### 间距刻度

基准 `UNIT = 3px`，档位 `SPACE_STEPS = [1,2,3,4,6,8,10,12,16,20,24,30] × 3` →
**3 · 6 · 9 · 12 · 18 · 24 · 30 · 36 · 48 · 60 · 72 · 90**（`--space-1` … `--space-30`，后缀 = 倍数）。

### 嵌套等距（inset）

| 令牌 | 值 | 用在哪一层 |
|---|---|---|
| `--inset-surface` | 18 | 页面里的大面板、详情面板、对话框 |
| `--inset-card` | 12 | 卡片、提示块、输入框（composer）、代码块 |
| `--inset-group` | 6 | 菜单、toast、按钮组 |
| `--inset-tight` | 3 | 分段控件、工具条 |

规则：**同一层级，容器内边距四边相等，且等于该层子元素之间的 gap**：

```
padding(container) = gap(children) = --inset-<level>
```

例外（刻意保留不等距）：页面级外边距（引导页、设置主区）、聊天气泡（文字光学对齐）、行内药丸 / 芯片 / 表格单元格（垂直方向由行高决定）、固定高度的行（`padding: 0 x`，垂直由 `height` 决定）、需要与同级行左对齐的详情卡头部（`.t3h` / `.t3bars` / `.isec-b`）、图标与文字之间的原子间距（固定 `--space-2`）。

### 同心圆角

```
外圆角 R_outer = R_inner + padding
内圆角 R_inner = max(0, R_outer − padding)     // tokens.ts 的 inner() 助手，地板 --r-floor = 0
```

实例：`--r-popover = --r-sm(6) + --menu-inset(6) = 12`，菜单项 `--r-menu-item = 12 − 6 = 6`；
`--r-composer = --r-md(9) + --composer-inset(12) = 21`；分段控件 `--r-seg-item = --r-seg(9) − --seg-inset(3) = 6`；
设置对话框 `--r-settings = 9 + 9 = 18`。

圆角刻度对齐 3px 网格：`xs 3 · sm 6 · md 9 · lg 12 · xl 18`，另有 `--r-full`（胶囊）与 `--r-circle`。
支持 `corner-shape` 的 WebView2 上统一 `squircle`（连续曲率），胶囊与圆形在组件层改回 `round`。

## 4. 组件清单（`src/components/ui` + `src/components/visual`）

| 组件 | 职责 / 本次变化 |
|---|---|
| `Segmented` | 新增。radiogroup 单选分段控件，漫游 tabindex + 方向键；替换 seg2 / sseg / rv-source 共 14 处 |
| `TabList` | 手写 tablist 统一使用；新增 `className`，←/→/Home/End |
| `Checkbox` | 新增。随提交生效的选项 |
| `Switch` | 仅用于立即生效的开关 |
| `Menu` / `Picker` | 浮层定位不再处理 visualViewport；放不下时限高内部滚动；新增 `data-placement` 驱动入场方向。第三轮：`Picker` 只剩通用搜索选择（分支选择），模型相关逻辑全部移出；`Menu` 首项带 `modelPicker` 时渲染 `ModelPicker`（role=dialog，↑/↓/Enter 交给选择器） |
| `ModelPicker` | 新增（第三轮）。Codex 式模型选择器，数据由 Composer 构造，自身只负责呈现与键盘交互 |
| `overlayPosition` | 菜单 / 选择器 / tooltip 共用定位；新增返回 `placement`（below / above） |
| `overlayState.hasOpenOverlay()` | 合并 8 份「是否有浮层打开」判断 |
| `Tooltip`（TooltipHost） | 首次 500ms / 同组暖启动 / 按下抑制；截断全文提示；识别中间省略 `.mid-trunc` |
| `MiddleEllipsis` | 新增。文件路径中间省略；`splitMiddle()` 可单独用。第三轮去掉 `kind="branch"` 与 `mid-trunc-block`（分支名改回末尾省略） |
| `useSmoothStream` | 新增。流式文字缓冲匀速输出 hook |
| `.edge-fade`（CSS 工具类） | 新增。横向溢出行的滚动 + 两端渐隐 |
| `Dialog` | 危险确认默认聚焦取消；脏输入保护；弹簧入场 |
| `Palette` | 命令面板；弹簧入场并修复横向跳动 |
| `Toast` | 错误态 `role=alert` 常驻；同心圆角 |
| `WindowControls` / `useSidebar` | 桌面窗口控制与侧栏收起 |
| `visual/Loader` | Poetic Glyphs 逐帧字形（共享时钟、后台暂停、减少动效只显示代表帧）；本次替换掉最后两处旋转 spinner |

## 5. 已删除的移动端代码

- 展开全部 88 处 `@media (hover: hover)` 包裹（WebView2 桌面端始终可悬停）。
- 删除手机断点：`prototype.css` 的 `max-width: 599px`、`onboarding.css` 的 `max-width: 720px`（窗口最小宽 800，永远命不中）。
- 会话沉淀拖拽：「长按 320ms 拿起」→「按下后移动超过 4px 拿起」（`DRAG_THRESHOLD_PX`）；删除 `navigator.vibrate`、`touch-action` 切换与按下缩放反馈。
- `overlayPosition` / `Menu` 删除 visualViewport（双指缩放）分支。
- 保留：窗口缩窄时的侧栏收起 / 抽屉、`@container` 面板自适应、`max-height: 650px` 矮窗口适配。

## 6. 测试状态

环境：Linux 沙箱、Playwright 自带 Chromium。所有可视化测试现在读 `PW_CHANNEL`（默认仍是 `msedge`，给 Windows 本机用；沙箱 / CI 用 `PW_CHANNEL=chromium`）。

| 检查 | 结果 |
|---|---|
| `pnpm typecheck` | ✅ 通过 |
| `vite build` | ✅ 通过 |
| `pnpm tokens:check` | ✅ 生成物与 tokens.ts 一致 |
| `tokens.cjs` 源码规则（不许颜色 / 时长 / 间距字面量） | ✅ 通过 |
| `responsive`（PW_CHANNEL=chromium） | ✅ 800 / 960 / 1100 / 1280 / 1440 全部通过 |
| `conversation`（PW_CHANNEL=chromium） | ✅ 通过 |
| `settle`（PW_CHANNEL=chromium） | ✅ 通过（选中态背景改为探针解析 `--raised` / `--clear` 后比对，不再写死 rgb） |
| `loader`（PW_CHANNEL=chromium） | ✅ 通过（Ctrl+N 一步已修复；第三轮首跑一次计时断言失败，重跑通过）。偶发一次「后台恢复后晚挂载字形同步」计时断言超差（66ms，阈值更小），连续重跑 2 次均通过，属沙箱负载下的计时抖动，与本轮改动无关 |

## 7. 未完成 / 后续

- 已完成（第三轮）：分支名恢复末尾省略；Codex 式模型选择器（第 29 项）。
- 模型选择器：列表需要滚动时滚动条占用内边距外侧的宽度，搜索过滤导致「出现 / 消失滚动条」时行宽会变化几像素（换来不滚动时左右对称、额度与推理强度右缘对齐）。模型一行说明目前只有上下文窗口（提供方报告时才有），没有编造描述。
- 已完成（第二轮）：loader 的 Ctrl+N、settle 配色断言、测试浏览器通道、029 中间省略与边缘渐隐、030 匀速输出与 Markdown 预处理、027 内容错开、015 背后后退、prototype.css 块级内边距。
- **029 数字紧凑简写**（1.2k / 3.4M）未做：用量页数字目前是完整千分位，需要先确认产品上是否要简写。
- **027 列表前 8 项错开入场**只做在菜单里；侧栏会话列表 / 收件箱列表首屏错开未做（列表会频繁重渲染，需要只在首次挂载时触发）。
- **030**：流式中途出现的表格（表头行到了、分隔行还没到）仍会先按段落画、再变成表格；可以在预处理里暂缓「含 `|` 的最后一行」。
- 中间省略目前用固定尾长（路径 28 字符，超长时保留最后 14 个字符），没有按实际宽度测量；极窄空间下尾部本身也会被末尾省略。
- 详情卡头部（`.t3h` / `.t3bars`）与检查器分节（`.isec-b`）的不等距内边距刻意保留（与同级行左对齐），如需改要连同行一起调整。
- 未使用的旧动效令牌（`--dur-spin`、`--dur-answer-dot`、`--dur-dot-stagger`、`--spin-track`）暂留，因为主题对照测试会比对原型里的变量集合。

## 8. 第四轮打磨

| 项 | 改动 | 提交 |
| --- | --- | --- |
| 模型选择器 · 推理强度 | 分段按内容定宽，多余空间平分（6 档时每格左右留白 7.9px，原「Medium」为 −0.6px）；`Segmented` 新增 `slide`，选中块滑动（`--dur-seg-thumb` / `--ease-seg-thumb`，减少动效时不滑） | 8d0410f |
| 模型选择器 · 滚动槽 | `scrollbar-gutter: stable both-edges` + `--mp-scrollbar`（= 列表内边距），行宽恒为 308，滚动条出现不再跳动 | 8d0410f |
| 模型选择器 · 高亮 | 单一高亮来源；坐标不变的指针事件不抢键盘高亮；键盘 / 打开 / 过滤时滚入可视区（nearest） | 8d0410f |
| 模型选择器 · 其他 | 无结果提示、命中加粗；触发器借 `aria-expanded` 显示打开态，再点收起；「模型 · 档位」间距 `--space-2`；删除 `onOpenModelMenu` | 8d0410f |
| 焦点环 | `--focus-ring-*` 令牌，outline 跟随圆角，不再改 border-radius | 08e47d2 |
| 图标按钮 | 命中区收敛为 `--ib-size` 28 / `--ib-size-sm` 24，`--ib-optical` 光学对齐 | 08e47d2 |
| 详情卡 / 检查器 | `.t3h` `.t3r` `.t3bars` `.isec-b` `.isec-h` 共用 `--row-inset-x`，四边等距且左缘对齐 | 08e47d2 |
| 不可用态 | 统一 `--opacity-disabled` 0.45 | 08e47d2 |
| 状态栏 | 分隔点两侧等距，补齐缺失分隔点 | 08e47d2 |
| 列表首屏入场 | `useFirstMountStagger`：侧栏会话、收件箱，仅首次挂载、最多 8 项、减少动效不播 | 7ead7a0 |
| 流式表格 | `|` 开头表头先扣住，分隔行成形后整表出现；渲染与预处理共用 `isTableSeparator` | 64ff259 |

已解决：§7 中 027 列表错开、030 流式表格、模型选择器滚动条行宽跳动、推理强度 6 档拥挤。

仍未做：部分布局写死的 px 高度（30 / 34 / 36）未全部令牌化；命令面板输入框外框样式；搜索图标视觉偏大（图标库本身）。

测试（PW_CHANNEL=chromium）：typecheck、vite build、tokens:check、responsive、conversation、settle、loader 全部通过。
