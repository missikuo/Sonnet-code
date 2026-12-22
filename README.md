<p align="center">
  <img src="docs/images/hero.webp" alt="Sonnet：Windows 原生的多 Agent 工作台" width="100%" />
</p>

# Sonnet

**Windows 原生的多 Agent 工作台。** 同时开多个编码 Agent 会话，一眼看清谁在跑、谁在等你批准、改了哪些文件；每一轮都能审阅、评论、回滚。

- **并行**：多个会话同时运行，每个会话可以有自己的 Git 工作树，互不干扰。并行看板和收件箱集中显示需要你处理的事。
- **多账号**：Codex、Antigravity、Pi 多个账号互相隔离，在输入框里一次选定「账号 + 模型」，5 小时和本周额度随时可见。
- **审阅与回滚**：独立的代码审阅视图（统一 / 并排 diff、行内评论、发回 Agent）。每一轮都是一个「转折点」，可以回到那一轮之前。

<table>
  <tr>
    <td><img src="docs/images/work.webp" alt="工作区（深色，ASCII 草地背景）" /></td>
    <td><img src="docs/images/inbox.webp" alt="收件箱（浅色）" /></td>
  </tr>
  <tr>
    <td><img src="docs/images/board.webp" alt="并行看板" /></td>
    <td><img src="docs/images/review.webp" alt="代码审阅" /></td>
  </tr>
</table>

## 功能一览

| 视图 | 用途 |
| --- | --- |
| 工作区 | 对话、工具步骤、审批卡片、右上角会话详情（工作树、分支、上下文、额度） |
| 收件箱 | 完成、失败、待审批的会话集中在这里，处理完就移出 |
| 并行看板 | 运行与排队 / 需要处理 / 已完成三列，跨会话一眼看全 |
| 代码审阅 | 按轮次看改动，逐行评论后发回 Agent，按块暂存或恢复 |
| 笔记 | 团队约定、检查清单，任何会话里都能 `@` 引用 |
| 自动化 | 定时跑一个会话，结果发到收件箱 |
| 用量 | 各账号、各模型的 token 与额度趋势 |

还有：命令面板（`Ctrl K`）、内置终端（`` Ctrl ` ``）、专注模式、深浅两套「青瓷」主题、可选的 ASCII 草地动态背景。

## 支持的 Agent

| Agent | 说明 |
| --- | --- |
| Codex | 原生插话（运行中发消息）、上下文压缩、推理力度 |
| Antigravity（`agy`） | 默认排队；选择「中断并发送」时停止当前轮次 |
| Pi | 原生插话 |

需要先在本机安装并登录对应的 CLI。Sonnet 会自动检测，也可以在「设置 → 模型与账号」里添加多个隔离账号。

## 系统要求

- Windows 11（WebView2 已内置）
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

## 项目结构

```
crates/ade-core   Agent 调度、工作树与转折点、账号与额度、SQLite 存储（纯 Rust）
crates/ade-ipc    前后端通信的类型与事件，生成 src/ipc/generated.ts
src-tauri         Tauri 2 桌面壳、命令与事件转发
src               React 19 + TypeScript 界面
design            交互原型（设计准绳）
docs              验收清单与设计文档
```

设计与行为以 [`SPEC.md`](SPEC.md) 和 `design/prototype.html` 为准；真机验收步骤见 [`docs/dogfood.md`](docs/dogfood.md)。

## 致谢

ASCII 草地背景素材来自 [living-ascii](https://github.com/yusen-dev/living-ascii)（yusen-dev，MIT 许可）。
