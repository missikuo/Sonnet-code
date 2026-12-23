<p align="center">
  <img src="assets/brand/icon/volta-app-256.png" alt="Sonnet 应用图标 Volta" width="128" height="128" />
</p>

<h1 align="center">Sonnet</h1>

<p align="center"><b>Windows 原生的多 Agent 工作台（ADE）。</b></p>

同时开多个编码 Agent 会话，一眼看清谁在跑、谁在等你批准、改了哪些文件；每一轮都能审阅、评论、回滚。基于 Tauri 2，目前只面向 Windows。

- **并行**：多个会话同时运行，每个会话可以有自己的 Git 工作树，互不干扰。并行看板和收件箱集中显示需要你处理的事。
- **多账号**：Codex、Antigravity、Pi 多个账号互相隔离，在输入框里一次选定「账号 + 模型」，5 小时和本周额度随时可见。
- **审阅与回滚**：独立的代码审阅视图（统一 / 并排 diff、行内评论、发回 Agent）。每一轮都是一个「转折点」，可以回到那一轮之前。

## 界面与设计

界面按 Qoder 的设计语言重做，实机验收步骤见 [`docs/qoder-verify.md`](docs/qoder-verify.md)。

- **两套配色**：Forest（森林）与 Parchment（羊皮纸），各有浅色 / 深色版本，在「设置 → 外观」切换。
- **字体**：界面用 Instrument Sans；对话正文可选衬线字体（Crimson Pro），字号与阅读宽度可调。
- **浮动内容卡**：侧栏之外的主区是一张浮在窗口底色上的内容卡。
- **Windows 窗口玻璃**：Windows 11 用 Mica，Windows 10 回退到 Acrylic；可在外观里关闭，关闭后为不透明底色。
- **任务监控**：右侧面板集中显示会话详情（工作树、分支与 PR、上下文、额度），可固定常开。
- **运行状态条**：输入框上方一条状态条，显示当前步骤与已用时间。
- **设置对话框**：设置以弹出式对话框打开（`Ctrl ,`），支持搜索。
- **收件箱就地处理**：审批直接在收件箱里允许 / 本会话允许 / 拒绝，提问直接答题。
- **审阅「最后一轮」**：一键只看最近一个有文件改动的轮次。
- **深度思考**：模型的推理内容收进可折叠的思考卡片。
- **赞 / 踩**：对每轮回复评价；回滚或删除会话时评价随之清理。
- **完全访问**：在「逐项审批 / 自动 / 只读」之外的最高权限档位（Codex 关闭沙箱、ACP 自动、Pi 自动放行），界面上用告警色胶囊标出。

### Poetic Glyphs 状态字形

会话、步骤和按钮上的状态都用 Poetic Glyphs 逐帧字形表示：每帧直接切换，不做形变、旋转、缩放或光效；完成与报错是静帧，待确认节奏放慢。同一状态的字形共用一个时钟、同帧切换，窗口在后台时暂停；开启「减少动效」或系统减少动态效果时只显示一张代表帧。

| 字形 | 含义 | 帧间隔 | 界面里对应的状态 |
| --- | --- | --- | --- |
| thinking | 思考中 | 180ms | 思考 |
| searching | 检索中 | 180ms | 检索、扫描、查找 |
| reading | 阅读中 | 180ms | 读取、检查、分析 |
| planning | 规划中 | 180ms | 规划；分派子代理 |
| writing | 编写中 | 180ms | 编写、修改；落笔（提交中） |
| waiting | 待确认 | 540ms | 待审批、排队、暂停 |
| complete | 已完成 | 静态 | 完成；沉淀 |
| error | 已报错 | 静态 | 失败、已停止 |

字形颜色跟随主题：运行中用主题强调色，待确认用警示色，完成用成功色，报错用错误色。品牌朱红只留给应用图标。

## 功能一览

| 视图 | 用途 |
| --- | --- |
| 工作区 | 对话、工具步骤、审批卡片、任务监控（工作树、分支、上下文、额度） |
| 收件箱 | 完成、失败、待审批的会话集中在这里，审批和提问就地处理，处理完就移出 |
| 并行看板 | 运行与排队 / 需要处理 / 已完成三列，跨会话一眼看全 |
| 代码审阅 | 按轮次看改动（含「最后一轮」），逐行评论后发回 Agent，按块暂存或恢复 |
| 笔记 | 团队约定、检查清单，任何会话里都能 `@` 引用 |
| 自动化 | 定时跑一个会话，结果发到收件箱 |
| 用量 | 各账号、各模型的 token 与额度趋势 |

还有：命令面板（`Ctrl K`）、内置终端（`` Ctrl ` ``）、专注模式（`Ctrl B`）、可选的 ASCII 草地动态背景。完整快捷键见「设置 → 快捷键」。

<table>
  <tr>
    <td><img src="docs/images/work.webp" alt="工作区" /></td>
    <td><img src="docs/images/inbox.webp" alt="收件箱" /></td>
  </tr>
  <tr>
    <td><img src="docs/images/board.webp" alt="并行看板" /></td>
    <td><img src="docs/images/review.webp" alt="代码审阅" /></td>
  </tr>
</table>

<sub>以上为改版前的截图，Qoder 风格的新截图待补。</sub>

## 支持的 Agent

| Agent | 说明 |
| --- | --- |
| Codex | 原生插话（运行中发消息）、上下文压缩、推理力度 |
| Antigravity（`agy`） | 默认排队；选择「中断并发送」时停止当前轮次 |
| Pi | 原生插话 |

需要先在本机安装并登录对应的 CLI。Sonnet 会自动检测，也可以在「设置 → 模型与账号」里添加多个隔离账号。

## 系统要求

- Windows 11（WebView2 已内置）；Windows 10 可用，窗口玻璃回退为 Acrylic
- Git
- 至少一个上面的 Agent CLI

## 从源码运行

```powershell
pnpm install
pnpm tauri dev      # 开发模式
pnpm tauri build    # 生成 NSIS 安装包
```

仅调前端界面（浏览器预览，使用示例数据）：

```powershell
pnpm dev
```

检查：

```powershell
pnpm typecheck        # TypeScript 类型检查
pnpm build            # 类型检查 + vite 构建
pnpm format:check     # prettier + cargo fmt
pnpm bindings:check   # src/ipc/generated.ts 与 Rust 类型一致
pnpm test:prototype   # 与 design/prototype.html 的视觉比对
pnpm test:desktop     # 桌面端测试脚本
```

`tests/visual/` 下的其余脚本（如 `loader.cjs` 校验状态字形与资源包一致）用 `node tests/visual/<name>.cjs` 直接运行，需要先 `pnpm build`，默认使用本机 Edge。

## 项目结构

```
crates/ade-core   Agent 调度、工作树与转折点、账号与额度、SQLite 存储（纯 Rust）
crates/ade-ipc    前后端通信的类型与事件，生成 src/ipc/generated.ts
src-tauri         Tauri 2 桌面壳、命令与事件转发
src               React 19 + TypeScript 界面
assets/brand      Volta 应用图标与 Poetic Glyphs 字形源文件
design            交互原型（设计准绳）
docs              验收清单与设计文档
```

设计与行为以 [`SPEC.md`](SPEC.md) 和 `design/prototype.html` 为准；通用真机验收见 [`docs/dogfood.md`](docs/dogfood.md)，Qoder 风格改版的验收见 [`docs/qoder-verify.md`](docs/qoder-verify.md)。

## 致谢

- 应用图标 Volta 与 Poetic Glyphs 状态字形来自 Sonnet Brand Kit，源文件见 [`assets/brand`](assets/brand/README.md)。
- ASCII 草地背景素材来自 [living-ascii](https://github.com/yusen-dev/living-ascii)（yusen-dev，MIT 许可）。
