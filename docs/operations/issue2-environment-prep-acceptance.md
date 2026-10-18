# Issue #2 · A 阶段准备：切换数据目录与环境名（2026-10-19）

来源：[issue #2](https://github.com/lighters/Dailybot/issues/2) 与 [A 阶段方案](../plans/2026-10-18-personal-environment.md)。本步只做不依赖用户确认的基础设施，**没有**切换用户的正式环境，也没有迁移或改动任何现有数据。

## 改动

| 部分 | 内容 |
|---|---|
| 服务（`src/service/cli.ts`、`manager.ts`） | `pnpm service install --data-dir <绝对路径> [--no-import]` 把目录写进 launchd plist 的 `DAILYBOT_DATA_DIR`；锁探测与可选的开发数据导入都指向该目录；相对路径按用法错误拒绝；不带该选项时仍是默认共享目录；配置相同则不改动。 |
| 产品（`src/api/routes.ts`、`web/src/BotDetails.tsx`） | `/api/status` 与详情 `computer` 新增 `environment`（数据目录名）；“运行设备”页显示“环境：<目录名>”。 |
| 取证脚本 | `scripts/e2e/seed.mts` 拒绝向 `~/Library/Application Support/Dailybot` 下任何目录写合成数据。 |
| 文档 | runbook 记录该选项与环境显示。 |

## 验证

| 检查 | 结果 |
|---|---|
| 单元（先写失败测试） | CLI：`install --no-import --data-dir <绝对路径>` 后 plist 含该目录、目录已创建、`status.dataDir` 正确；相对路径退出码 2。环境：临时目录启动后 `/api/status.environment` 与详情 `computer.environment` 等于目录名。 |
| 全量 | `pnpm check --base 8d64ce4` 通过（728 项测试） |
| 独立审阅 | 另一个代理只读审阅：通过，附一条要修的意见——旧服务运行中改用另一个目录时，原代码跳过了新目录的锁探测，会在 launchd 下反复崩溃；已改为只有目标目录等于当前服务目录时才跳过锁探测，并补测试。采纳：runbook 说明不带选项再次 install 会切回默认目录；测试一行一语句。接受：seed 守卫按前缀判断、符号链接可绕过（只是防手误）。 |
| 真实渲染 | 以 `personal-demo` 为目录名启动隔离宿主，详情“运行设备”显示“环境 personal-demo”：[截图](../../outputs/environment-device-tab-20261019.png)。seed 脚本对 `~/Library/Application Support/Dailybot/should-not-exist` 拒绝并未创建目录。 |

## 未做（等用户确认后）

- 实际创建正式目录并切换服务；迁入既有助手的 `pnpm migrate:bots`；凭据/预算的受控迁移；B 阶段的身份与跨用户隔离。

## 补充：受控迁入工具（2026-10-19）

`pnpm migrate:bots`（`src/app/migrate.ts`、`scripts/migrate-bots.ts`）按方案第 3 节实现，**只在临时目录上验证，没有碰真实环境**。

| 检查 | 结果 |
|---|---|
| 单元（先写失败测试，`tests/migrate-bots.test.ts`） | 只读列出（数据库字节不变）；迁入一个助手：新 id + `migratedFrom`、只带已完成任务且 `botSnapshot` 改写、全部消息（未完成任务的请求保留为普通历史）、资料与版本记录与原文件、计划暂停且清掉下次时间、记忆、成果、不复制预算与凭据、outbox 为空；清单内容；再次执行跳过；`--dry-run` 不写；`--with-budget` / `--with-credentials` 复制；目标被锁拒绝；目标已有数据库时生成 `pre-migration-*` 备份。 |
| CLI 演练（临时目录） | [migrate-bots-cli-20261019.txt](../../outputs/migrate-bots-cli-20261019.txt)：列出 → 试算 → 迁入 → 再次执行被跳过。 |
| 独立审阅 | 另一个代理只读审阅：“尚不能提交”，三条已全部处理——对话摘要的消息游标在目标里失效（改为不迁摘要，目标重新生成）；原文件复制改到事务之前且清单在失败时也写出（含错误）；目标已有同 id 记录时拒绝而不是静默合并，消息计数改为实际写入数。另采纳：列表与试算只统计会迁入的成果、试算也识别已迁入的助手；runbook 写明悬空引用与“备份的是目标”。 |

未做：对真实环境执行；主助手历史迁入（`--main-history`）；旧版本摘要记录只迁最新一条。

