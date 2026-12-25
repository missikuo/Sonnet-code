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

界面按 Qoder 的设计语言重做。

- **两套配色**：Forest（森林）与 Parchment（羊皮纸），各有浅色 / 深色版本，在「设置 → 外观」切换；四套主题正文与弱文字对比度均校准至 WCAG AA ≥ 4.5:1。
- **字体**：界面用 Instrument Sans；对话正文可选衬线字体（Crimson Pro），字号与阅读宽度可调。
- **浮动内容卡**：侧栏之外的主区是一张浮在窗口底色上的内容卡。
- **Windows 窗口玻璃**：Windows 11 用 Mica，Windows 10 回退到 Acrylic；可在外观里关闭，关闭后为不透明底色。
- **任务监控**：右侧面板集中显示会话详情（工作树、分支与 PR、上下文、额度），可固定常开。
- **运行状态条**：输入框上方一条状态条，显示当前步骤与已用时间。
- **设置对话框**：设置以弹出式对话框打开（`Ctrl ,`），支持搜索。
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
| 工作区 | 对话、工具步骤、审批卡片、任务监控（工作树、分支、上下文、额度）；打开有草稿（文本或引用）的会话自动恢复输入框焦点与光标/选区，顶栏支持「返回原草稿」 |
| 收件箱 | 集中处理「待回答」「待授权」、失败与未读通知，扁平细线列表与左侧 2px 选中指示条，就地答题/授权 |
| 并行看板 | 运行与排队 / 需要处理 / 已结束三列；紧凑三层卡片区分「待回答」「待授权」「等待目录」，有变更卡片常显「审阅 N 个文件」 |
| 代码审阅 | 按轮次或未提交查看改动，逐行评论发回 Agent，按块暂存或恢复；历史差异保持只读并支持「引用到草稿」 |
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

<sub>截图基于当前浏览器预览（Forest 浅色主题，1440×900）。侧栏会话行仅显示状态与简洁「草稿」标签，区分选中背景、待处理状态色与 2px 键盘焦点轮廓线。</sub>

## 支持的 Agent

| Agent | 说明 |
| --- | --- |
| Codex | 原生插话（运行中发消息）、上下文压缩、推理力度 |
| Antigravity（`agy`） | 默认排队；选择「中断并发送」时停止当前轮次 |
| Pi | 原生插话 |

需要先在本机安装并登录对应的 CLI。Sonnet 会自动检测，也可以在「设置 → 智能体提供方」里添加多个隔离账号。跨账号切换有历史或父会话上下文时，会明确告知交接范围并二次确认。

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

`tests/visual/` 下的其余脚本（如 `conversation.cjs`、`workflow-v3.cjs`、`four-themes.cjs`、`loader.cjs`）用 `node tests/visual/<name>.cjs` 直接运行，需要先 `pnpm build`，默认使用本机 Edge；仅安装 Chrome 时设置 `$env:PW_CHANNEL = "chrome"`。

## 发布

推送一个 `vX.Y.Z` 标签就会发布新版本（`.github/workflows/release.yml`）：

```powershell
git tag v0.2.0
git push origin v0.2.0
```

工作流在 Windows 上用标签里的版本号构建 NSIS 安装包（构建时写入 `tauri.conf.json`、`Cargo.toml`、`package.json`，不回写仓库），用仓库 Secrets 里的 `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 签名，然后在 GitHub Release 上传安装包、`.sig` 和 `latest.json`，全部上传完才把 Release 从草稿转为正式。带 `-beta.1` 这类后缀的标签发为预发布，不会推送给自动更新。也可以在 Actions 里手动运行「Release」并填入标签。

应用启动后会静默检查 `releases/latest/download/latest.json`，有新版本时在侧栏底部提示「更新并重启」；「设置 → 关于」可以手动检查。有会话在运行时不会自动重启，可以选「任务结束后重启」。

- **第一次需要手动安装**：只有已经包含自动更新功能的版本才能自动升级。第一个带更新器的版本发布后，从 Release 页面下载安装包手动装一次，之后的版本就能在应用里更新。
- **签名私钥**：公钥写在 `tauri.conf.json` 的 `plugins.updater.pubkey`。私钥丢失后已安装的版本将无法再验证新版本，需要换钥并重新手动安装一次。
- **本地打包**：`createUpdaterArtifacts` 已开启，本机 `pnpm tauri build` 需要先设置上面两个环境变量，否则会在签名这一步报错；只调试界面用 `pnpm tauri dev` 即可。

## 项目结构

```
crates/ade-core   Agent 调度、工作树与转折点、账号与额度、SQLite 存储（纯 Rust）
crates/ade-ipc    前后端通信的类型与事件，生成 src/ipc/generated.ts
src-tauri         Tauri 2 桌面壳、命令与事件转发
src               React 19 + TypeScript 界面
assets/brand      Volta 应用图标与 Poetic Glyphs 字形源文件
design            交互原型（设计准绳）
docs              真机验收清单
```

业务规则见 [`SPEC.md`](SPEC.md)，视觉以 `src/styles/tokens.css` 为准。真机验收：通用回归 [`docs/dogfood.md`](docs/dogfood.md)，Qoder 风格改版 [`docs/qoder-verify.md`](docs/qoder-verify.md)。

## 致谢

- 应用图标 Volta 与 Poetic Glyphs 状态字形来自 Sonnet Brand Kit，源文件见 [`assets/brand`](assets/brand/README.md)。
- ASCII 草地背景素材来自 [living-ascii](https://github.com/yusen-dev/living-ascii)（yusen-dev，MIT 许可）。
