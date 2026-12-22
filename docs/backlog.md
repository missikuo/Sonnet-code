# 界面后续排期

原定后续项已全部完成或按最新决策替代：

- **从摘要新建**：已取消，改为在同一个对话内切换模型/提供方时自动交接上下文（`feat/context-effort-tree`）。
- **父子会话**：已实现真实 `parent_id` / `kind`（`side` / `subagent`）持久化、侧栏树、面包屑与关联会话条（`feat/context-effort-tree`）。
- **推理力度**：已按各提供方/模型实际支持范围接入选择器和协议参数（Claude `--effort`、Codex `turn/start.effort`、Antigravity ACP 不伪造参数）（`feat/context-effort-tree`）。
- **立即插话**：已在「设置 → 对话与交互」增加 `执行中发送消息` 开关，默认 `立即插话`（Codex 原生 `turn/steer`，其他通道中断后优先启动新指令）（`feat/context-effort-tree`）。
- **输入框折叠、设置分组、首次启动双列、看板与收件箱外观、反向拖回**：已在 `ui/followup` 完成。
