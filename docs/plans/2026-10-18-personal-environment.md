# 首位用户的干净个人环境（issue #2 · A 阶段）方案

日期：2026-10-18 · 基线：`aa7c3e9` · 状态：待用户确认两项决定后实施。2026-10-19 已先做好 `pnpm service install --data-dir`、环境名显示与 `pnpm migrate:bots`（只在临时目录验证），见 [准备验收](../operations/issue2-environment-prep-acceptance.md)。来源：[issue #2](https://github.com/lighters/Dailybot/issues/2)。

## 目标

Miracle 打开默认入口 `http://127.0.0.1:4317` 只看到自己的主助手和亲自创建/明确迁入的助手；开发与合成验收不再写入正式环境；旧环境原样保留，可随时回看和回滚。本阶段不做多用户身份与访问控制（B 阶段）。

## 现状（只读查询，2026-10-18）

- 后台服务（launchd）使用 `~/Library/Application Support/Dailybot`，其中混有 12 个 Bot（8 个 active）、34 个任务、9 个计划、3 篇资料，以及多轮验收留下的对话。
- 服务配置（plist）已经记录 `dataDir`；`DAILYBOT_DATA_DIR` 可让任何一次启动使用别的目录。每个目录由一个宿主独占锁。
- 凭据在 `<dataDir>/credentials.json`（0600），预算设置与路由健康记录在 `product.sqlite`。

## 设计

### 1. 目录与入口

| 环境 | 目录 | 入口 | 用途 |
|---|---|---|---|
| 正式（个人） | `~/Library/Application Support/Dailybot/personal`（新建，干净初始化） | `127.0.0.1:4317`，launchd 服务 | Miracle 日常使用 |
| 历史 | `~/Library/Application Support/Dailybot`（现有，不改动） | `DAILYBOT_DATA_DIR=… DAILYBOT_PORT=4393 pnpm start` 按需打开 | 回看旧对话、迁移来源、回滚 |
| 开发/验收 | 临时目录（`mkdtemp` 或 `scratchpad`），端口 4391 | 脚本启动，结束即停 | 自动化与端到端 |

- `pnpm service install/restart` 新增 `--data-dir`，写入 plist；`pnpm service status` 显示当前目录与“正式/历史”标签。不自动迁移：首次切换时正式目录只有 Daily 主助手。
- 产品内：侧栏底部或详情“运行设备”显示当前环境名（目录名），避免不知道自己在哪个环境。
- 验收脚本和测试的数据目录检查：若目标目录等于 plist 中的正式目录，脚本直接拒绝（`scripts/` 与 `tests/` 共用一个判断）。

### 2. 干净初始化

- 新目录首次启动只创建 Daily 主助手与默认预算设置（100 / 12），不预置模板 Bot、资料、计划、消息。
- 新目录没有 `credentials.json`：模型面板按真实状态显示“未连接”，用户在产品内重新授权；不读历史目录的凭据。

### 3. 受控迁入（可选，用户逐项确认）

命令：`pnpm migrate:bots --from <历史目录> --to <正式目录> [--list] [--bot <id>…] [--with-budget] [--with-credentials] [--dry-run]`

- `--list` 只读列出历史目录中的 Bot（名称、创建时间、消息数、计划数、资料数、是否有未完成任务），供用户挑选；默认什么都不迁。
- 迁入一个 Bot 时复制：Bot 定义（新 `botId`，记录 `migratedFrom`）、该 Bot 的消息、已完成任务（含成果、资料快照、`sourceContext`）、资料及版本、计划（一律以**暂停**状态写入，并保留 `source` 绑定映射到新任务 id）。不复制：queued/running 任务、取消意图、Outbox、调用账本、健康记录、设备配对。
- 主助手不迁移身份：历史 Daily 的对话可作为“历史对话”迁入到正式 Daily 名下（可选项 `--main-history`）。
- `--with-budget` 复制每日/每任务预算设置；`--with-credentials` 复制 `credentials.json`（同一用户本人，仍需显式指定）。两者默认不复制。
- 来源只读打开、不写；执行前在**目标**目录 `backups/` 生成 `pre-migration-*` 备份（目标已有数据时），并把迁移清单写到目标目录 `migrations/<时间戳>.json`（来源目录、选中的 Bot、id 映射、跳过项、失败原因）。`--dry-run` 只输出清单。目标已有同样 id 的记录时拒绝，不合并；对话摘要不迁。
- 幂等：同一来源 Bot 再次迁入直接跳过（按 `migratedFrom`）。
- 回滚：停止服务，`pnpm service restart --data-dir <历史目录>`；正式目录保留不删。

### 4. 不做的事

- 不删除、重命名或按名字猜测任何旧数据；不清空现有目录。
- 不把 Codex/Grok Bot 等其他应用的凭据接入。
- 不开放公网；不改模型策略与预算默认值。

## 验收

- [ ] 新目录启动后 `GET /api/bots` 只有 Daily；浏览器首屏无测试 Bot、资料、计划、消息；`/api/status` 为模拟模式直到用户重新授权。
- [ ] `pnpm service status` 与产品内显示正式目录；历史目录用 4393 端口打开，内容完整。
- [ ] 在 4391 临时目录创建同名助手、资料、计划，正式环境列表/聊天/调度不受影响；对正式目录运行测试脚本被拒绝。
- [ ] 迁入 1 个 Bot：对话、已完成任务与成果、资料版本、计划（暂停）逐项可核对；未完成任务与账本未复制；清单与备份存在；再次执行跳过；回滚演练成功。
- [ ] 在正式环境完成“创建助手 → 提供材料 → 首次成果 → 刷新/重启后仍在”（真实模型小规模，先读当日预算）。
- [ ] 独立只读审阅存储/服务/CLI 改动；更新 runbook、ROADMAP、设计文档的范围声明（去掉“单用户”假设中与 B 阶段冲突的部分）。

## 需要用户确认

1. 正式目录名 `personal`（在现有 `Dailybot` 目录下新建子目录）是否可以；或指定别的位置。
2. 是否要迁入既有助手；若要，先运行 `--list` 看清单再选。凭据和预算设置是否随迁（默认不随迁，需要在产品内重新连接）。
