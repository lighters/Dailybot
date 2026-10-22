# 助手群聊：Grok Bot、Cue、Muse 的做法与 Dailybot 的差距（2026-10-22）

背景：夜间计划 D（[night-iteration](../plans/2026-10-22-night-iteration.md)）。用户选定今晚做“助手群聊”，D1 先调研与设计，D2 按推荐方向在 `feat/group-chat` 分支实现。方案见 [群聊设计](../design/2026-10-22-group-chat-design.md)，静态方向稿见 [directions](../design/directions/index.html)。

标注：**官方说明**＝厂商文档或帮助页；**实际观察**＝本机安装包的静态证据（字符串、协议定义、调用代码）；**推断**＝据证据做的判断；**未确认**＝没有证据。

## 方法与证据边界

- 对象：本机 `/Applications/Grok Bot.app` 0.75.0（`app.asar` SHA-256 `1035db7b…971a5e`）、`/Applications/Cue.app` 1.1.1（`app.asar` SHA-256 `fdde9412…a8d3d1`）。
- 方法沿用 [本机连接分析](grok-cue-local-computer-2026-10-21/README.md)：只读解析 ASAR 头，把 `dist/`（Cue 为 `out/`、`dist/`）成员复制到临时目录，再按字符串、Protobuf 描述（`"Message|字段号 字段名 类型"` 形式）与调用代码检索。没有修补、重签或运行目标程序，没有登录、抓包，没有读取任何用户数据、令牌、Cookie 或聊天记录。
- Grok Bot 的群聊调度在服务端（见下文），客户端包里只有协议、界面和本地协调器代码；**服务端怎样决定轮次、提示词怎么写，安装包里看不到**。
- 官方页面：`x.ai/bot` 自动抓取返回 403；`docs.x.ai/grok-bot/chat-and-collaboration` 与 `cursor.com/help/grok-bot/group-chats` 可读。
- 证据位置写成“文件 · 检索词”；压缩 bundle 一行很长，按检索词可复查。

## 一、Grok Bot

### 1.1 数据模型

| 发现 | 标注 | 证据 |
| --- | --- | --- |
| 群聊在数据上是一种 Bot：`GrokBotAgentKind` 只有 `AGENT` 与 `ROOM` 两种；`GrokBotAgent` 有 `kind`、`member_agent_ids`、`people`（真人成员） | 实际观察 | `electron-main/proto.cjs` · `GrokBotAgentKind`、`GrokBotAgent\|` |
| 创建：`CreateGrokBotRoomRequest{agent_id, name, description, member_agent_ids[], human_member_user_ids[]}`；成员改动 `SetGrokBotRoomMembers`（整组替换 Bot 成员）、`Add/RemoveGrokBotRoomPeople`（真人） | 实际观察 | 同上 · `CreateGrokBotRoomRequest` |
| 创建带客户端生成的 `clientNonce`，失败文案区分“没有创建”“无法确认是否已创建，草稿已保存、没有发送任何消息” | 实际观察 | `node-agent-coordinator/main.cjs` · `method:"createGroup"`；zh-CN 文案 `orCYvu`、`lTdUnW` |
| 每个成员 Bot 在每个群里有独立会话：会话 id 前缀 `group:` 后接群 id，与该 Bot 自己的单聊会话分开 | 实际观察 | `node-agent-coordinator/main.cjs` · `Ew="group:"`、`function us(` |
| 删除群：“删除群组和聊天记录，里面的 Bot 不会被删除，仍可单独使用” | 实际观察 | 英文文案 `SH6elt` |
| 官方：建群时选 2–6 个 Bot，之后可改成员 | 官方说明 | docs.x.ai chat-and-collaboration |
| 有两代实现：旧的群在用户的云电脑 Box 里，新的是服务端托管（`server_rooms_enabled`、`room_promotion_enabled`、迁移结果 `GrokBotHarnessMigrationPassRoomResult`）；新建群需要能创建服务端 Bot 的账号，否则报“Group chats need a team account…” | 实际观察 | proto · `GrokBotRuntimeCapabilities`；coordinator · `Group chats need a team account` |
| 功能开关 `grok_bot_group_chats` 客户端回退值为关 | 实际观察 | `electron-main/main-app.cjs` · `grok_bot_group_chats:{client:!0,default:!1}` |

### 1.2 谁在什么时候说话

| 发现 | 标注 | 证据 |
| --- | --- | --- |
| 不 @：参与的 Bot 自己决定谁回答；@ 一个 Bot：只给它；对某条 Bot 消息点“回复”：回答只给那个 Bot；`@everyone` 慎用 | 官方说明 | docs.x.ai chat-and-collaboration |
| 服务端按成员发起“成员轮次”：`RequestGrokBotRoomMemberTurnRequest{nonce, room, member_agent_id, peers[], new_messages[], is_winding_down, deadline_ms, parent_request_id, root_parent_request_id}` | 实际观察 | proto · `RequestGrokBotRoomMemberTurnRequest` |
| 轮次结果 `DeliverGrokBotRoomMemberTurnResult{outcome, messages[], posts[]}`，outcome 为 `SENT / PASS / SKIPPED / TIMEOUT / CANCELLED / ERROR`：成员可以选择不说话（PASS） | 实际观察 | proto · `GrokBotRoomMemberTurnOutcome` |
| 派发结果 `ACCEPTED / DUPLICATE / NOT_TEMPORAL / TARGET_NOT_FOUND / TEMPORAL_UNAVAILABLE`：同一 nonce 重复派发被识别为 DUPLICATE；只有新运行时（temporal）的 Bot 能入座 | 实际观察 | proto · `GrokBotRoomMemberTurnDispatch`；renderer · `isUnseatable` |
| 每个轮次有截止时间，且有“收尾”标志 `is_winding_down`；`parent_request_id` / `root_parent_request_id` 把 Bot 引发的连锁轮次串到最初那条消息上 | 实际观察（字段）/ 推断（用途：限制连锁轮数） | proto 同上 |
| 成员看到的输入：群名与说明、其他成员（peers：名字、说明）、自它上次发言以来的新消息（每条带说话人类型 HUMAN/AGENT、名字、是否自己、可选的被回复原文） | 实际观察 | proto · `GrokBotRoomMemberTurnMessage`、`ReplyTarget` |
| Bot 之间可在群里转交工作，转交是异步的：接收方被唤醒、稍后回复；官方建议每个阶段只有一个负责人，并行转交会重复和刷屏；Bot 发到群里的转交只能是文字 | 官方说明 | docs.x.ai chat-and-collaboration |
| Bot 私下发给你或发给另一个 Bot 的消息出现在 Bot 各自的单聊里，不在群里；Bot 互发消息没有开关，只能用指令约束 | 官方说明 | cursor.com/help/grok-bot/group-chats |
| 用户的直接消息优先于后台工作，可以改变当前轮次 | 官方说明 | docs.x.ai chat-and-collaboration |

### 1.3 上下文隔离与共享

- 每个成员在群里有自己的会话（`group:<群 id>`），和它的单聊分开；轮次只把群里的新消息交给它（实际观察，见 1.1、1.2）。
- 群里的提问卡只有提问的 Bot 能收到回答：“Only {waitingOn} can answer this”（实际观察，英文文案 `wiJDLs`）；官方说明“你的回答回到提问的 Bot”。
- 审批、密钥与登录请求、邮件或 Slack 草稿**不出现在群里**（官方说明）。客户端对 `group:` 会话的审批走服务端（实际观察，coordinator · `us(X.args.sessionId`）。
- 群里的附件经服务端读取（`inRoom && grok_bot_group_chats`，实际观察 · main-app `kYe`）。
- 本机运行的 Bot 不能和队友的 Bot 同在一个群；只有已共享的 Bot 能加入群（实际观察，zh-CN 文案 `kiANar`、`oekzJB`；官方帮助页同义）。
- 同一账号的所有 Bot 共用一台云电脑、文件、浏览器登录态（第三方指南，未确认）。

### 1.4 预算与取消

- “每条 Bot 回复都计入用量，包括群里的回复和 Bot 之间的消息；群里 Bot 越少，回复越少”（官方说明）。
- 客户端在群里显示一条可关闭的提示：“群聊会消耗你更多的附带用量，因为每条消息都会由多个 Bot 分别处理”“For most work, chat with a single Bot instead”（实际观察，`+Fl1hq`、`f9covu`）。
- A/B 实验 `sand_group_chat_discouragement_2026_09`：`control / notice / notice_and_hide_create`，第三组直接从新建菜单和命令面板**隐藏“创建群聊”**（实际观察，main-app 与 renderer · `BFt`、`notice_and_hide_create`）。**推断**：群聊的成本或效果让厂商在主动劝用户少用。
- 取消：`CancelGrokBotRoomMemberTurn{nonce, member_agent_id, reason}`，按成员轮次取消（实际观察）。整群停止的入口、取消后已发出的消息如何处理：未确认。

### 1.5 界面

- 新建：侧栏“New”→ 在 New chat 里选 2–6 个 Bot，名字自动生成可改；手机“+ → New Group Chat”（官方说明）。成员选择器第一项就是“新建 Bot”“创建群聊”（实际观察，renderer · `kind:\`create-group\``）。
- 群在侧栏与 Bot 并列；头像可编辑（`Edit group avatar`），名字在详情里改（官方说明 + 实际观察）。
- 输入框占位“给群组发消息”；@ 选择器只列群里的成员，`everyone/all` 识别为全员（实际观察，`pxk5Ic`、`FwXPck`、renderer · `new Set([\`everyone\`,\`all\`])`）。
- 状态：“A、B 正在阅读 / 正在处理 / 正在输入”，三人以上写“A、B 和另外 N 位”；头像动态只给当前在说话的成员（实际观察，`yMaAMm`、`Q5ywLe`、`OmANKk`、`activeGroupMemberId`、`groupTurns[{roomId, isComposingMessage…}]`）。
- 失败：系统消息“群聊失败”“来自其他 Bot 的消息失败”（实际观察，`fR3eH2`、`L6syyS`）。
- 群里没有单独的通知开关，不能语音（官方说明）。

## 二、Manus Cue（1.1.1）

- 官方/媒体：多个 Agent 可进同一个群、朝一个共同目标分工，用户定方向、拍板（[Computerworld](https://www.computerworld.com/article/4228305/metas-ex-launches-agent-rival-to-metas-muse-2.html)、[TNW](https://thenextweb.com/news/manus-2-0-cue-ai-agents-email-phone-wallet)）。每个 Agent 有自己的邮箱、电话、钱包和电脑。
- 实际观察（`out/_next/static/chunks/*` 英文与多语言文案）：“Create group chat”“Group chat members”“A group chat can include up to {count} agents.”“{inviterName} invited {inviteeName} to this group chat”“{name1} and {name2} have joined the group chat”“No files in this group chat yet”。即：群有成员上限、邀请与加入的系统消息、群文件区。上限数值没能从压缩代码中可靠解出（未确认）。
- 谁先说、@ 规则、预算：包里没有找到对应文案或协议（未确认）。

## 三、Meta Muse

- 媒体描述 Muse 是单个个人 Agent，可以内部启动多个子 Agent（[iphonesoft](https://iphonesoft.fr/2026/09/18/meta-app-muse-agent-ia-personnel)、[Axios](https://axios.com/2026/09/08/meta-debuts-muse-personal-ai-agent)）。没有找到用户可见的多 Agent 群聊（未确认）。本机没有 Muse 安装包，未做静态分析。

## 四、Dailybot 现状（main f90f028）

- **交办**（`src/tasks/handoff.ts`，G10 B1）：只有主助手在用户当前聊天任务里、且用户在这条消息里点名时才能交办；一句话最多 3 位（`MAX_DELEGATIONS`），按点名顺序**依次**执行，后一位拿到前面的结果（`priorDelegations`，每份最多 6,000 字，只作参考）。
- **冻结与隔离**：子任务冻结目标 Bot 的资料版本（`profileVersion` 不符即拒绝）、主任务的资料快照、目标自己的记忆和“交办时也可用”的技能、读网页能力、模型路由；`history: []`，不继承主助手旧聊天，不能递归交办或建计划。
- **幂等与恢复**：`store.once('handoff:<父>:<Bot>')` 一位一次；准入、子任务、用户消息与 Outbox 同一事务；`scripts/multi-handoff-worker.ts` 演练了第二位准入后 SIGKILL 不重复第一位。
- **预算**：父子共用父任务的 `maxRequests`（`familyCalls`），准入下一位前要求至少剩 1 + `SUMMARY_RESERVED_REQUESTS`（1）次，主助手一定还能回复；`RequestBudget.reserve` 在每次请求前持久预留，失败也计入。
- **取消**：停止主任务时 `markCancelling` 在同一事务里把排队/进行中的子任务一起标记取消；单独停止某个子任务时，后面的仍会继续（工具循环按顺序等待）。
- **界面**：主助手聊天里每位一张交办卡（等待开始 / 正在处理 / 已完成 / 没有完成 / 已取消），“接下来：… · 等前面的助手完成”；专业助手的回复在卡里展开，交办消息同时写进专业助手自己的聊天（`store.message(botId, 'user', objective, taskId)`）。
- **没有的**：群对象、成员关系、一个对话里多位助手各自发言、@ 选择器、群级历史。`docs/design/dailybot-design.md` 2.2 节把“自由组建 Bot 群聊、Bot 自主互相发消息、递归委派”列为首版不做，这次由用户选定要做，需要同步改写那一节。

## 五、差距

| 方面 | Grok Bot | Dailybot | 差距 |
| --- | --- | --- | --- |
| 对象 | 群是一种 Bot（ROOM），2–6 个成员，可加真人 | 没有群；交办挂在主助手的单聊里 | 大：需要群对象与群对话 |
| 发言 | 不 @ 时成员自己决定（可 PASS）；@ 定向；Bot 之间异步转交、连锁轮次 | 只有用户点名才交办，依次执行，没有连锁 | 中：@ 与依次执行已具备，缺“在群里各自发言” |
| 上下文 | 每个成员一个群会话，只收新消息 | 子任务 history 为空，只拿目标、资料快照与前面的结果 | 中：缺“群里最近的对话”作为共享输入 |
| 预算 | 每条回复计用量，提示并试验隐藏建群 | 父子共用请求上限，为主助手留 1 次 | 小：模型已有，群里每条消息照此记账即可 |
| 取消 | 按成员轮次取消 | 停主任务带停全部；可停单个子任务 | 小 |
| 界面 | 侧栏并列、@ 选择器、正在阅读/输入、群详情 | 交办卡、在场感头像环、助手详情 | 中：缺群入口、群详情、@ 选择器 |

## 六、建议

1. **做“主助手主持”的群聊**（设计方向 A）：群里固定有主助手，被 @ 的成员按顺序各自发言，后面的看得到前面的；没有 @ 时只有主助手回答，它可以提议交给某位成员，由用户确认。全部复用现在的交办准入、冻结、预算与取消，不另起调度器或 agent loop。
2. **成员共享的只是“这个群最近的对话”**：每条群消息提交时冻结最近 20 条群消息（有字数上限）给所有被点名的成员；成员看不到彼此或用户的单聊，也看不到别人的记忆。
3. **每条群消息有明确的结束**：一条用户消息最多 3 位成员各说一次，加主助手最多一次汇总；没有 Bot 自己发起的连锁轮次。
4. **把成本写在界面上**：输入框下一行写明“被 @ 的每位助手各用至少 1 次模型请求，共用这条消息的请求上限”。

## 七、不照搬的部分与原因

- **不 @ 时“成员自己决定谁回答”（PASS 机制）**：每条消息要让每位成员各跑一次模型才能决定说不说，请求数随成员数线性增长；Grok Bot 自己在提示用户并试验隐藏建群入口。AGENTS.md 规定交办必须由用户明确指令触发（“仅讨论、引用或否定操作不构成执行指令”），成员自行接活也绕过了这条授权边界。
- **Bot 之间自主互发消息、连锁轮次**：等于递归委派。AGENTS.md 要求子任务“禁止递归工具”、父子共享预算、提交时冻结输入；连锁轮次会让工作在用户不知情时继续消耗预算，且恢复语义复杂。
- **Bot 私下发到各自单聊的消息**：同一件事散在几处，违背“聊天、Details、Library、Computer 与工作记录显示同一后端事实”。群里发生的事只出现在群里。
- **真人成员、队友的 Team Bot**：Dailybot 单用户单宿主，没有多租户与共享账号（`dailybot-design.md` 2.2 节不做）。
- **每个 Agent 一套邮箱、电话、钱包（Cue）**：Bot 创建不自动授予工具，外部写入需另行设计幂等与回执，付款不做；Cue 的用户也因“发件人不是我”困惑（见 [多助手协作调研](2026-10-21-multi-agent-collaboration.md)）。
- **群里出现审批、密钥、外部草稿**：Grok Bot 也不在群里放这些；Dailybot 的提议卡与资料草稿只属于发起它的那位助手的任务，群里只显示由主助手发出的提议卡（交给某位成员），其余确认仍回到各自的单聊，沿用现有权限路径。

## 八、复查

- 本机临时提取目录在会话 scratchpad，可能被清理；按“方法”一节与上表的文件 · 检索词可重新得到。
- 群聊相关 RPC：`aiserver.v1.GrokBotService` 的 `CreateGrokBotRoom`、`SetGrokBotRoomMembers`、`AddGrokBotRoomPeople`、`RemoveGrokBotRoomPeople`、`RequestGrokBotRoomMemberTurn`、`CancelGrokBotRoomMemberTurn`、`DeliverGrokBotRoomMemberTurnResult`（客户端只有定义，调用方在服务端，推断）。
- 来源：[docs.x.ai · Work with Grok Bot](https://docs.x.ai/grok-bot/chat-and-collaboration)、[Cursor Help · Group chats and Bot-to-Bot messages](https://cursor.com/help/grok-bot/group-chats)、[Computerworld](https://www.computerworld.com/article/4228305/metas-ex-launches-agent-rival-to-metas-muse-2.html)、[TNW](https://thenextweb.com/news/manus-2-0-cue-ai-agents-email-phone-wallet)、[Axios](https://axios.com/2026/09/08/meta-debuts-muse-personal-ai-agent)、[iphonesoft](https://iphonesoft.fr/2026/09/18/meta-app-muse-agent-ia-personnel)。
