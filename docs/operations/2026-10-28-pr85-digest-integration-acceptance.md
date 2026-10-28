# PR85 动态四项 P2 · 独立修复验收（2026-10-28）

工作树 `/Users/example/Dev/Dailybot-pr85-fixes`，分支 `fix/pr85-digest-integration`，起点 `f8f5f5aa`。只处理动态的四项 P2；不改目标、跨期去重、普通计划 previousRun 或通用按钮尺寸。未推送、合并或发布；最终 latest main 集成、独立只读复审与整套 UI E2E 由协调者收尾。

## 行为与边界

1. 发布请求先规范化，再对完整模型输入（包括模型给出的 `source.verified`）计算 SHA-256，写入 `TaskRecord.digestRequestFingerprint`。首次结果的 `verified` 仍须这一轮确实读到最终来源地址；请求指纹与 evidence 派生结果在同一事务保存。相同输入直接返回首次条目，不随以后新增的读取证据改变；不同输入报“本轮已经发布过动态”。空白规范化后的相同请求可以重放。
2. 单聊 HTTP、SendOptions、MessageQuote、前端 quote draft 和 pending-send 增加可选 `digestItemIndex`。仅在有 `quoteMessageId` 时使用，整数、0-based、范围 0–7，并检查条目真实存在。准入事务内核对源消息当前助手归属、assistant 角色、所属任务和撤回状态，再从可信存储组装该条目的标题、正文、相关性和来源为 quote。前端仅传索引与消息 ID，不能提供引用原文。普通引用保留旧语义，全部历史动态仍不进入 history。索引进入发送幂等签名和本机待发送核对；换同一消息的另一条目不能误判已发送，刷新丢失整个引用时仍能核对旧请求。
3. 复用 `withDigest` 统一成果详情、Markdown、工作记录、HTML、复制（成果操作和聊天/工作记录复制）、存入资料，以及继续修改/绑定成果计划的 `sourceContext.response`。入资料对组装后实际正文检查 12,000 字和 64 KiB 上限；已有资料版本不被自动重写。
4. 任务已保存动态而最终回复失败/停止，即使没有 assistant 消息，聊天独立显示保存的条目，并标“动态已保存 · 回复失败 / 已停止”。已有回复消息时走原卡且不再出 fallback；撤回的请求不出卡。没有完整成功结果时不生成成功下载，不伪造 assistant 消息，也不显示成功成果操作。fallback 只有来源链接，没有依赖源回复的讨论按钮。

## 测试与恢复证据

- 先加失败测试：`pnpm exec vitest run tests/digest.test.ts tests/chat-pending-send.test.ts` 在修改实现前为 **8 失败 / 20 通过**；覆盖 evidence 改变后的发布重放、旧数据、条目引用与 HTTP、成果正文、失败/停止无回复卡及 pending-send 索引核对。
- 修复后通过动态、引用、成果、入资料、待发送核对的针对性回归；新增 Faux provider 测试检查模型实际收到的 quote 完整等于选中条目 Markdown，并且没有另一条正文。额外覆盖没有 evidence 时只改模型 verified 也冲突、规范化重放、HTTP 越界/小数/无消息、跨助手/用户消息/撤回拒绝、同消息换索引幂等冲突、撤回后的旧请求重放不恢复引用、正常卡不重复 fallback。
- `tests/digest-recovery.test.ts` 已登记 `vitest.config.ts` 的 `RECOVERY_DRILLS`。真实 worker 打开隔离 Application，发布未读来源条目后添加该轮读取证据，IPC 边界后 SIGSTOP，由父进程 SIGKILL；另一个 worker 重新打开同一数据目录，显式重放相同发布与原发送请求，核对原任务 ID、首次 `verified=false`、指纹、异参拒绝、一个 task、一条 digest、一个 user/assistant 消息对、一个 settled Outbox。该演练验证产品发布事务后的服务重放，不声称覆盖 Pi 内部每个工具日志写入断点。
- `pnpm exec vitest run tests/digest.test.ts tests/chat-pending-send.test.ts tests/digest-recovery.test.ts`：31 项通过；`pnpm typecheck`、构建与 `pnpm check --base origin/feat/feed-r7-02-c --style-only` 通过。
- 最终 `pnpm check --base origin/feat/feed-r7-02-c` **退出码 0**：代码规则、typecheck、255 个测试文件 / 2,715 项测试、服务端与 Web 构建、desktop:build 全部通过。检查日志 `/tmp/pr85-check.log`。
- `e2e-digest.mjs` 扩展并通过：1280 / 1920 / 375 原卡、草稿保留、来源、偏好、无溢出；缺失回复的失败/停止各一张卡、各自状态且无下载；实际点击复制所得纯文本与成果详情逐字一致，实际入资料正文也一致，实际 HTML 下载含全部正文/相关性/来源；实际提交讨论后 HTTP 请求带 index=1，后端 quote 只有第二条正文和来源。
- 本机命令：`DAILYBOT_E2E_PLAYWRIGHT="$(pw-local --project "$PWD" module-path)" DAILYBOT_E2E_PORT=4485 pnpm e2e --keep e2e-digest.mjs`。最终证据临时目录 `/var/folders/2m/jj1m_pw93g56yqgx0xj6yvzm0000gn/T/dailybot-e2e-TXXUtp`，包含 `out/digest-e2e.json`、成功卡与 fallback 三宽截图、实际 HTML 下载。截图使用减少动态效果，避免拍到淡入中间态；临时证据未提交，协调者最终 E2E 可重新生成。

## 界面自查与交付限制

本人查看隔离宿主的 1280 / 1920 / 375 整屏截图（成功卡和 fallback）。入口清单无变化。三个问题：

- 重复去处：没有新增入口；普通“回复”引用整条消息，“讨论这一条”冻结当前选中条目。fallback 不提供失去源回复的讨论或成功成果操作。
- 名称对应：失败/停止直接标在已保存动态上；“复制”、HTML 下载和“存入资料”确实包含卡中正文；“少一点这类”仍只填草稿，未直接修改计划。
- 样式：复用 DigestCard、现有消息标签和状态文字；同屏卡片与按钮保持现有样式。手机列表可滚动，原有小按钮尺寸后续单独处理。

全部使用独立临时目录、合成数据和 Faux；无真实凭据、模型、网页请求或费用。`e2e-ia`、`e2e-sweep`、最终 UI 独立审阅与 latest main 的 simulationRetryOf 只读过滤、PR84 goal 冲突集成由协调者执行，本分支没有复制最新 main。

## 数据兼容、备份与回退

- 新增 `TaskRecord.digestRequestFingerprint?: string` 与 `MessageQuote.digestItemIndex?: number`，发送参数也为可选；均为现有 JSON 内的可选字段，无新表、SQL schema 版本或批量迁移。旧任务、普通 quote 和旧 pending-send 继续可读。
- 历史 digest 没有保存模型原始 verified 值，无法反推。首次重放仅忽略这一不可恢复字段，比较其余规范化字段；匹配后补指纹，保留原存储结果，其后严格按完整请求比较。不同标题/正文/来源等仍拒绝。不会因后来读到来源而将历史条目升级为“本次读过原文”。
- 已存入资料的旧条目不自动改写，避免覆盖用户编辑和旧任务的版本快照；新保存内容带完整条目。旧 sourceContext 不追溯填充；后续准入会冻结完整内容。
- 升级前先停止宿主并完整备份数据目录（含 product.sqlite、WAL/SHM 及已有资料原件），按 runbook 的单宿主锁与备份规程执行。失败时保留现场，恢复到独立目录检查后换回；本次不修改实际用户数据。
- 旧代码能忽略两个可选字段并读取 JSON，但不具备新指纹和选中条目的执行语义。回退前应先让活动任务结束/停止，避免旧版恢复时再次执行发布；若必须回到升级前语义，恢复停机备份。回退会重新暴露本文四项缺陷；不能把能读库当作行为等价。
