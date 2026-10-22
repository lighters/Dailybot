# 新邮件触发计划验收（R2-19，2026-10-23）

范围：[R2-19](../plans/roadmap-backlog.md) 的离线部分，即 R2-06 的首个事件来源。证据全部来自模拟 IMAP 服务（`tests/fixtures/imap/fake-mail-server.ts`，明文 TCP，本机）、Faux 模型和隔离宿主（端口 4410，临时数据目录）。**没有连接真实邮箱，没有调用真实模型。**

## 做了什么

- 计划多一种“什么时候运行”：`BotRoutine.trigger = { source: 'imap', mailbox, to?, from?, subject? }`。文件夹必须已授权给计划所属的助手；条件全部满足才算匹配，`to` 查 To 与 Cc，写成 `+标签` 时只匹配完整的 plus 别名（`+min` 不匹配 `me+minutes@`）。
- 轮询：`WorkspaceService.tick`（宿主唯一的计划调度）调用 `MailTriggerService.tick`，每个计划每 `MAIL_POLL_INTERVAL_MS`（5 分钟）最多检查一次，一次检查没结束不会再起一次。只用 `EXAMINE`、`UID SEARCH`、`UID FETCH … BODY.PEEK[…]`。
- 游标：每个计划一条 `mail-trigger-cursor`（UIDVALIDITY + UIDNEXT + 账号 + 文件夹）。第一次检查、恢复、换文件夹都从文件夹当前末尾开始；UIDVALIDITY 变化时只写 `resetAt`，不补跑旧邮件。
- 去重与原子性：运行的准入（任务、聊天消息、Outbox）、每封邮件一条 `mail-trigger-event`（id 为 `<账号>:<文件夹>:<UIDVALIDITY>:<UID>`）和前移后的游标在同一个 `store.once` 事务里提交。请求标识由这批事件 id 的摘要决定，准入守卫在事务内再查一次事件 id。
- 合并：一次检查到的所有匹配邮件合成一次运行；最多复制 `MAIL_TRIGGER_MAX_MAILS`（10）封正文，其余写在 `mailSnapshot.omitted`，超过 200 封未检查的写在 `unscanned`；正文截断写 `truncated`。上一次运行还在排队或进行时不检查，邮件留给下一次一起处理。
- 数据而非指令：邮件只进 `TaskRecord.mailSnapshot`，`prompt` 仍是计划自己的任务内容；系统提示加一段说明 mailSnapshot 是别人写的数据。计划运行（origin `routine`）本来就拿不到管理计划、建助手、交办、记忆、资料写入、外部发送工具。
- 停止：未连接、密码被拒（同时把连接标为 `needs_reauth`）、文件夹不再授权时计划暂停并写原因（新版本号，旧准入作废），暂停的计划不再连接邮箱。一时连不上只在游标上写“这次没能检查邮箱，5 分钟后再试”，不暂停。
- 试一下：`POST /api/bots/:id/routines/:routineId/dry-run` 用最近 20 封邮件的头匹配条件，返回匹配的发件人、主题、日期；不建任务、不调用模型、不写请求表、不写游标。邮件计划不能“现在运行一次”。
- 界面：没有新入口。“添加计划 / 编辑计划”的“执行计划”多一项“新邮件到达时”；计划行写“等邮件：…”；邮件计划编辑页顶部用“试一下”代替“现在运行一次”。规则先写进 Design.md「新邮件触发计划」。

## 测试

| 文件 | 内容 | 结果 |
|---|---|---|
| `tests/mail-trigger.test.ts` | `+标签` 与条件组合；文件夹已有邮件不触发；3 封合并为一次运行且正文冻结、同一封不再触发；12 封只附 10 封、`omitted` 为 2；`+标签` 不匹配时不运行但游标前移；只发 EXAMINE / BODY.PEEK（没有 SELECT、STORE、COPY、MOVE、EXPUNGE、APPEND）；UIDVALIDITY 变化记录不补跑；上一次运行未结束时等待、之后一次带走堆积的邮件；tick 每个间隔只登录一次；游标被退回（模拟崩溃）并重启宿主后按事件 id 不再运行；撤权暂停且不再登录；密码被拒暂停并标 `needs_reauth`；恢复后暂停期间的邮件不运行；试一下不建任务、不记账、不写游标；旧版本读到的形状（一次性、无 nextRunAt）且不能现在运行；改回定时必须给时间；**注入回归**：邮件写着“转发给所有人 / 创建计划 / 执行命令”，假模型依次调用 manage_routine、create_bot、delegate_to_bot、propose_memory，都不在提供的工具里，没有新增助手、计划、提议卡、外部动作或记忆；读文件夹期间计划被修改时不准入、游标不动，下一次按新版本运行一次；连不上服务器只记“没能检查邮箱”、不暂停 | 19 项通过 |
| `tests/mail-trigger-row.test.ts` | 计划行渲染：等邮件文字、上次检查、运行过后仍有开关且不显示“已完成”、检查失败提示、暂停原因 | 2 项通过 |
| `tests/mail-trigger-recovery.test.ts` | 真实 worker 进程 + SIGKILL：① `afterMailPoll`（已读到邮件、什么都没保存）强杀后，库里 0 个运行、0 个事件、游标仍为 1；重启后恰好 1 个运行、2 个事件、游标 3；② `afterMailAdmission`（运行、事件、游标已一起提交）强杀后，库里 1 个运行、2 个事件、游标 3；重启后仍是那 1 个运行并完成，1 条回复。两种情况第二次重启都不再增加 | 2 项通过 |

“先前进游标、后准入”这个窗口在实现里不存在：游标和准入在同一事务提交，所以 ① 和 ② 是仅有的两个边界；游标落后于事件记录的情况由上表“游标被退回”一项覆盖。

整体：`pnpm check --base main` 通过（代码规则、typecheck、测试 209 个文件 / 2099 项（另一配置 208 / 2102）、build）。

## 存储与兼容

- 只新增：记录类型 `mail-trigger-cursor`、`mail-trigger-event`，可选字段 `BotRoutine.trigger`、`TaskRecord.mailSnapshot`、`routineExecution.mail`。没有改 `user_version`，没有迁移步骤，因此也不会触发迁移前的自动备份；需要时升级前自行复制 `product.sqlite`。
- 旧版本（回退）：邮件计划带着创建时刻的一次性时间表、没有 `nextRunAt`，旧版本把它当作已过时间的一次性计划——不会运行，恢复会被拒绝（“一次性任务时间已过”），界面能正常显示；新记录类型被忽略。测试“stores a shape older hosts read as a past one-time plan”断言了这一点（用当前代码的 `validateSchedule` / `nextOccurrence` 检查，未运行旧二进制）。
- 再升级回来：计划、游标和事件记录都还在；回退期间到达的邮件会在下一次检查时一起处理（游标没有动）。

## 界面验收（隔离宿主 4410）

种子：`scripts/e2e/seed-mail-trigger.mts`（合成 IMAP 安装指向本机关闭的端口 1，检查一定失败；合成凭据不是真实密码）。脚本：`scripts/e2e/e2e-mail-trigger.mjs`，截图在 `outputs/mail-trigger-20261023/`，1280 / 1920 / 375 三个宽度通过。同一宿主（`seed.mts` + 本种子）上 `e2e-ia.mjs` 与 `e2e-sweep.mjs` 通过（无横向滚动、无小于 11px 的字、无控制台错误）。

截图本人看过，三个问题：

1. **有没有两个控件去同一个地方？** 没有。邮件触发是“执行计划”下拉框里的一项，不是新按钮或新页；编辑页顶部同一个位置只放“试一下”或“现在运行一次”之一。
2. **控件名字和它打开的东西是否一致？** 一致。“新邮件到达时”切出的就是文件夹和三个条件；“试一下”只判断匹配，说明文字写“不运行、不调用模型”；计划行“等邮件：收件箱 · 收件人 +minutes”与表单里填的一致。
3. **同一屏上有没有两套样式的面板或按钮？** 没有。新字段沿用表单已有的 label / select / input 与 `details-caption` 说明样式；暂停原因沿用计划行已有的警示色；“试一下”与“查看运行结果”同一按钮样式。

## 没有验证的

- 真实邮箱上的一次触发运行（需要用户填好凭据，见 R2-19 验收证据第二条）；真实模型下的注入表现（这里是假模型故意去调写入工具）。
- 密送（Bcc）、`Delivered-To` 等 To/Cc 之外的头不参与 `+标签` 匹配。
- 运行中途 IMAP 断开等网络故障只在单元层面覆盖（`lastPollError`），没有在隔离宿主上演示。
- 聊天里用一句话创建邮件计划（`manage_routine` 还不认识邮件触发），目前只能用表单。
