# 群里成员的本机命令确认卡验收（2026-10-24）

分支 `fix/group-command-cards`（叠在 #33 上）。模拟模型、隔离数据目录，未发布。

**问题（main 上就有）**：群里被 @ 的成员调用 `run_command`、执行设置为“每次询问”时，确认卡哪里都不显示：成员的单聊不显示带 `groupId` 的任务，主持的单聊也不显示，群对话的接口里没有命令。成员只能等确认过期。由 R4-07（#49）的独立审阅发现。

**修复**：`GET /api/groups/:id/chat` 带上这一页消息与成员任务的命令；群对话在那条消息下方显示与单聊相同的确认卡（`CommandCard`），处理后重读群对话。只能在这台 Mac 上确认，与单聊相同。

**验证**：`tests/group-chat-http.test.ts` 新增一项（先失败）；`scripts/e2e/e2e-group-command.mjs`（往隔离宿主的 `command_runs` 写一行等确认的成员命令）在 1280 / 375 下看到“会议助手 想在你的电脑上运行命令 … 允许一次 / 始终允许 / 拒绝”；`e2e-ia` 通过；`pnpm check` 通过。截图：[1280](../../outputs/group-command-20261024/group-command-1280.png)、[375](../../outputs/group-command-20261024/group-command-375.png)。

**看图三问**：没有第二个处理入口（卡片只在群里出现一次）；按钮名与动作一致（同单聊）；同一个卡片组件，没有第二种样式。

**限制**：命令卡由脚本直接写入（Faux 不会调用 `run_command`），没有真的执行命令。
