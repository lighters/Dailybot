# Grok Bot、Manus Cue、Meta Muse 近两周更新与 Dailybot 的取舍（2026-10-23）

范围：2026-10-07 至 10-23 公开的更新，按六个主题看：按需创建助手、交办与结果回传、记忆、计划与定时、工作应用 / 连接器与权限界面、成果，以及多端。已有调研不重复，只在需要时引用：[Grok Bot 0.75 差异](2026-10-22-grokbot-0.75-delta.md)、[群聊](2026-10-22-group-chat.md)、[定时任务结果与失败](2026-10-22-scheduled-runs.md)、[多助手协作](2026-10-21-multi-agent-collaboration.md)、[连接器插件](2026-10-20-connector-plugins-cue-grokbot.md)。

## 方法与证据标记

- 只用公开网页：WebSearch / WebFetch。没有打开本机应用，没有读应用数据、凭据，也没有登录或抓包。
- `x.ai/bot`、`x.ai/changelog/bot` 返回 403，X 帖子返回 402，所以这几处官方原文没有直接读到。凡是写“官方说明（转述）”的，指官方帖子或页面的内容只能通过搜索摘要和媒体引用看到；`docs.x.ai`、`about.fb.com`、`research.meta.ai`、`manus.im/blog` 能直接读。
- 标记：**官方说明**（官方文档或官方博客原文）、**官方说明（转述）**（官方帖子经媒体或搜索摘要转述）、**实际观察**（媒体或测评者的实际使用，或本仓库代码）、**推断**、**未确认**。

## 一、各家近两周做了什么

### 1.1 Grok Bot（xAI / SpaceXSI）

时间线（日期来自 [TeslaNorth 10-20](https://teslanorth.com/2026/10/20/grok-bot-x-dms-android-assistant/)、[TeslaNorth 10-14](https://teslanorth.com/2026/10/14/grok-bot-plus-aliases-email/)、[AlphaSignal 10-16](https://alphasignal.ai/news/xai-s-grok-bot-runs-tasks-3x-faster-and-trades-stocks-on-your-behalf)、[iPhone in Canada 10-17](https://www.iphoneincanada.ca/2026/10/17/grok-bot-major-update/)）：

| 日期 | 内容 | 标记 |
|---|---|---|
| 10-07 | 内置 X 搜索、读取与监控 | 官方说明（转述） |
| 10-09 | 每个 Bot 有自己的收件箱 | 官方说明（转述） |
| 10-14 | 邮箱支持 plus 别名（`名字+标签@`），计划可以只在发到某个别名的邮件到达时运行；公司账号需管理员开启 | 官方说明（转述，[@bot 帖子](https://x.com/bot/status/2111184278377857410)） |
| 10-16 | 一组更新：读并回复 X 私信；在 X 帖子里 @bot 发起任务；新连接器 Robinhood、Coinbase、eToro、Trello、PostHog、beehiiv；连接器市场接受第三方提交；电脑操作平均快约 3 倍；通知只发到正在用的设备；语音通话更快、记得之前的通话；聊天卡片改版（勾选框、完成按钮）、新字体与主题 | 官方说明（转述）；“快 3 倍”是厂商自报平均值 |
| 10-19 | iPhone 操作按钮可以唤起 | 官方说明（转述） |
| 10-20 | 产品负责人的视频列出一周 12 项改动，另有：Android 可设为默认助手；团队 Bot 可邀请成员、设访问名单；**给 Slack / Gmail 起草的消息，修改处高亮**；手机端“未读”快捷入口；计划时间设置改进、Slack 登录链接 | 实际观察（媒体看视频后的转述）；草稿高亮的具体交互未确认 |

文档里与本次主题相关、仍然有效的规则（**官方说明**，[docs.x.ai](https://docs.x.ai/grok-bot/get-started)，页面没有日期）：

- **创建**：`⌘N` 新建名为“New Bot”的助手，再改名字、职责、说明、头像；建议一个助手只做一件事。复制助手会带上资料、设置、技能、计划与头像，**不带聊天记录、记忆与附件**；模板可按公开链接或仅团队分享，公开链接会暴露职责、技能与计划（[Bots](https://docs.x.ai/grok-bot/bots)）。
- **计划**：每个 Bot 最多 50 个，间隔至少 5 分钟，每个计划保留最近 20 次运行；启用前“试运行”；数据源不可用时应报告失败而不是用旧数据；长时间无人回应会被暂停（[Skills, routines](https://docs.x.ai/grok-bot/skills-routines-and-automations)）。
- **审批**：允许一次 / 总是允许 / 拒绝；**由计划、触发器或别的 Bot 发起、用户不在场时产生的审批，大约 10 分钟后显示“已过期”，动作不执行**，要让 Bot 重试；“先问我”规则优先于“自动允许”（[Approvals](https://docs.x.ai/grok-bot/approvals-security-and-privacy)）。
- **自动审阅的范围**：检查命令、插件调用、电脑操作、自动化写入与交办；**不检查记忆写入和大多数设置修改**（[Security FAQ](https://docs.x.ai/grok-bot/security-faq)）。
- **成果**：成果是聊天里的卡片，可预览、保存文件、打开来源；文档没有正式的版本历史，建议让 Bot 改原成果而不是另出一份（[Files and results](https://docs.x.ai/grok-bot/files-and-results)）。
- **记忆**：第三方 Hindsight 声称 Grok Bot 可以只读其他 AI 工具写下的记忆库（[Hindsight 10-09](https://hindsight.vectorize.io/blog/2026/10/09/grok-bot-agent-memory)）——厂商博客，没有官方佐证，**未确认**。语音通话的回拨记忆只保留 30 分钟（实际观察，媒体转述）。

### 1.2 Manus Cue

- **官方说明**（[Manus 2.0 博客](https://manus.im/blog/introducing-manus-2-0)，09-28）：Cue 是独立 App，每个 Agent 有自己的邮箱、电话号码、钱包和电脑；多个 Agent 可以进同一个群分工，用户拍板；在用户设定的预算内付款。同期的 Manus 2.0 把定时任务扩展为 **Automations**：新邮件、日历事件、Slack 消息、Notion 更新、广告数据变化都能触发；用一句话描述“看什么、做什么”；可买常驻的 Cloud Computer；手机发请求、看桌面实时执行（Remote Control）。
- **近两周**：没有找到新的官方功能公告。Android 版 10-06、10-10、10-17 各有一次更新（应用商店统计，**更新内容未确认**）；10-08 宣布 5 亿美元融资（二手报道）。
- **实际观察**：测评普遍认为付款与重要账号还不适合交给它；审批、身份限制与事后审计的细节官方没有写（[MyClaw 测评](https://myclaw.ai/blog/manus-ai-agent-cue-review)、[Implicator](https://www.implicator.ai/manus-cue-agents-phone-numbers-wallets/)）。
- **安全事件（实际观察）**：Salt Labs 在 9 月底披露，一封带隐藏指令的邮件经混淆绕过防护，让 Manus Agent 执行了代码，并能接触已连接的邮箱、云盘和代码仓库；已修复。评论指出，2.0 的邮件触发让“任何能发邮件给你的人”都能启动一次运行（[Beri 10-02](https://www.beri.net/article/manus-2-0-email-triggered-automations-cue-agents-prompt-injection-team-plan-sso)）。

### 1.3 Meta Muse

- **10-07 iPad 版**（[TechCrunch](https://techcrunch.com/2026/10/07/metas-muse-launches-on-ipad-just-a-month-after-its-mobile-debut/)，实际观察）：同时新增 Asana、Canva、Dropbox、Figma、QuickBooks、GitHub、Klaviyo、Zoom、Notion、Granola 与 Meta 广告账户连接器，用户逐个添加、逐个登录；可以给一个“业务目标”让它自己规划；发送重要消息、购物前要用户批准。Meta 同时宣布与业界制定“个人 Agent 向商家表明身份”的开放标准。
- **权限设计**（**官方说明**，[How We Built Safety Into Muse](https://research.meta.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse)，09-08；不在两周内，但前几份调研没有写到这些细节）：
  - 独立的 Sentinel 是连接器动作与出网的唯一决定者，对每个请求给出允许 / 拒绝 / 询问。
  - 询问时可选的授权期限有：一次、本会话、本任务、限时、永久；之后的调用必须与授权的连接器、目标和用途完全一致。
  - **审批弹窗在客户端界面，不在与 Muse 的对话里**，回答直接交给 Sentinel，不经过 Agent。
  - 服务支持时读写分开授权，还能在一个 OAuth 范围里去掉具体动作。
  - Agent 只看到替身令牌，真实凭据在出网时才换上。
  - 用户可以查看、修改、**下载**关于自己的记忆。
- **官方说明**（[Introducing Muse](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/)）：用户选连哪些应用、给多少权限（例如读邮件和代发邮件分开）；敏感动作前询问；关掉 App 后继续工作，有变化或需要批准时再回来；提供已完成与计划中动作的完整记录。

## 二、Dailybot 现状（main `38425ac`）

| 主题 | Dailybot | 对照 |
|---|---|---|
| 按需创建 | 表单与主助手一句话创建；右键头像可置顶、复制链接、隐藏、归档；`⌘N` 新建 | 与 Grok 同。**缺“复制助手”**（Grok 有，复制时不带记忆与历史） |
| 交办与回传 | 主助手按点名依次交给最多 3 个专业 Bot，结果汇总；群聊在 `feat/group-chat` 分支，等用户选方向 | 与 Grok / Cue 的群聊方向一致，分支未合入 |
| 记忆 | 按助手的记忆：提议卡确认后保存，可查看、修改、删除；任务提交时冻结版本 | 缺用户级共享记忆（R4-01 已记）；**缺导出**（Muse 可下载） |
| 计划 | 自然语言计划、预览、立即运行、连续 3 次未完成自动暂停、截止日期、执行位置说明 | **事件触发未做**：R2-06 一直写“等首个 Connector 选定”；10-22 起已有只读 IMAP 邮箱，前提已具备 |
| 连接器与权限界面 | GitHub、Gitee、飞书、企业微信、Notion、IMAP；按链接或群名授权；设置 → 权限按助手列出并撤销；企业微信扫码登录；发送一律走确认卡和外部动作协议 | 与 Muse “读写分开、逐个授权”一致。**授权没有期限**，保存后一直有效直到撤销（Muse 有一次 / 任务 / 限时） |
| 确认卡 | 连接器发送的确认卡只读展示要发的文字（`web/src/ProposalCard.tsx` 用 `<pre>`），**不能先改再发**；待确认的卡**没有时间上的过期**——只在任务停止或撤回时失效（`src/tasks/service.ts` `retireQuestions` 只处理提问卡，提议卡没有按时间过期的逻辑） | 实际观察（代码）。Grok：用户不在场时产生的审批约 10 分钟过期；草稿修改高亮 |
| 成果 | 跨助手成果面板、版本链（继续修改）、Markdown / HTML 下载 | 比 Grok 文档描述的更完整（Grok 没有正式版本历史） |
| 多端 | 局域网配对、手机布局；Mac 客户端系统通知；没有手机推送、没有云宿主 | Grok 通知只发到在用设备（R5-04 已记）；Muse 新增 iPad；Manus 手机遥控桌面。差距仍在 R5-02 / R5-04 |

## 三、差距

1. **事件触发**：Grok（10-09 收件箱、10-14 plus 别名）和 Manus（Automations）都已经让“邮件到达”启动工作；Dailybot 有邮箱读取，但计划只能按时间跑。对“会后纪要来了就整理”“客户邮件来了先起草回复”这类主线场景，差的正是这一步。
2. **无人在场时的确认卡**：计划在夜里生成的发送确认卡会一直等着，用户第二天甚至一周后点“确认”，发出去的是当时的内容（推断：内容可能已经过时）。邮件触发上线后，这类卡会更多。
3. **发前改稿**：用户只能确认或拒绝，想改一个词只能回聊天让助手重写，再出一张新卡。
4. **授权期限**：一次性的授权（例如“这周帮我盯一下这个群”）现在只能事后记得去撤销。
5. 小差距：复制助手、记忆导出。

## 四、建议（按优先级）

| # | 优先级 | 建议 | 为什么 |
|---|---|---|---|
| 1 | **P1，先做** | **邮件触发计划**：R2-06 的首个事件来源定为 IMAP；按已授权的文件夹轮询新邮件（以 UID 为游标），按收件人地址（含 `+标签`）、发件人、主题过滤；邮件正文作为资料快照传入，只当数据；计划来源的任务本就不开放有副作用的工具，发送仍走确认卡 | 两家都已上线同类能力；Dailybot 的阻塞决策（“首个 Connector 支持哪种事件”）已由 IMAP 解决；R2-06 的合同草案（`TriggerEntry`、`poll(cursor)`、`store.once` 去重、5 分钟合并、试运行）可以直接用。Manus 的邮件注入事件说明：这一步必须带一个注入邮件的回归测试 |
| 2 | **P1，与 1 同批** | **无人在场的确认卡按时过期**：由计划或触发器运行产生的确认卡（连接器发送、本机命令）超过命名常量 `UNATTENDED_CONFIRM_TTL_MS` 未处理就标为“已过期”，不发送，卡上写明“让助手重新起草”；用户在场时发起的卡不受影响 | 对照 Grok 文档的 10 分钟规则。邮件触发会让无人在场的发送卡变多；过期是收窄权限，不新增授权；现有外部动作协议（意图先存、读回核对）不变 |
| 3 | P1 | **确认卡上先改再发**：连接器发送卡可以编辑文字，修改处高亮；确认时把用户改后的最终文字冻结进外部动作意图，读回核对按最终文字；模型看不到改后文字前不能再改 | Grok 10-20 的“草稿修改高亮”；少一轮模型请求（省预算）；用户的修改是本人输入，不是模型输出，符合“外部发送要用户确认”的边界 |
| 4 | P2 | **授权期限**：在设置 → 权限和授权选择框里，资源授权可选“永久 / 7 天 / 到某日”；到期自动撤销，与手动撤销同一条路径；只收窄，不提供“自动允许发送” | 对照 Muse 的限时授权；与 R2-11 计划截止日期是同一种体验；不改变确认卡规则 |
| 5 | P2 | **复制助手**：右键菜单加“复制”，带职责、设置、技能、计划（复制后默认暂停），**不带**聊天、记忆、资料，也**不带连接器与电脑授权** | Grok 有同样功能，且同样不带记忆与历史；Dailybot 不带授权，因为 AGENTS.md 要求“Bot 创建不自动授予工具” |

不进前五、记录备查：记忆导出为 Markdown（Muse 可下载；R4-01 内可顺手做）；通知只发在用设备（已在 R5-04）；成果卡片改版（勾选框、完成按钮）等 Grok 视觉细节，等界面方向稿再看。

## 五、不照搬

- **金融与交易连接器**（Grok 的 Robinhood 可在专用子账户下单、Coinbase、eToro；Cue 的钱包；Muse 的代购）：执行交易和转账属于 Dailybot 不做的范围；付款也不进当前主线。
- **公开渠道触发**（X 帖子里 @bot、X 私信自动回复）：公开内容是任何人都能写的指令来源，违背“资料文字不能提供授权”；Dailybot 的事件触发只接用户自己授权的邮箱文件夹或群，触发内容只作数据。
- **每个 Agent 一套邮箱、电话、钱包**（Cue）与 **Bot 自己的收件箱**（Grok）：前者在多助手调研里已不采纳；后者需要 Dailybot 运营公网邮件服务，外部人员可直接向 Bot 发指令，风险同上。建议 1 用用户自己的邮箱和 `+标签` 过滤，效果接近而不新增对外身份。
- **所有 Bot 共用一台电脑与登录态**（Grok 文档明说 Bot 不是安全边界）：AGENTS.md 要求按角色隔离、授权按 Bot。
- **第三方连接器市场**：外部代码与工具描述不能提供授权；新增连接器仍走内置插件框架、合同 v2 与独立审阅。
- **“自动允许”规则直接放行发送**（Grok 自动审阅的 Allow automatically）：Dailybot 的外部发送一律要确认，不提供跳过。
- **读取其他 AI 工具的记忆库**（Hindsight 所称）：AGENTS.md 不允许把其他应用的数据或连接当成 Dailybot 已有权限。Grok 0.75 的“粘贴导入”另见 R4-01，导入内容仍逐条提议、用户确认。
- **默认把内容发给境外服务的新功能**：邮件触发只在本机宿主读取用户自己的邮箱，不经第三方中转；如果以后要用远端服务，先在设置里写明发往哪里。

## 六、建议的 backlog 卡片文字（供协调者合入 `docs/plans/roadmap-backlog.md`，本次未改该文件）

### R2-06 补充 · P1 — 首个事件来源：邮件触发计划

- **来源**：本调研 §1.1（Grok Bot 10-09 收件箱、10-14 plus 别名）、§1.2（Manus Automations 与邮件注入事件）。
- **目标**：用户说“以后发到我邮箱 `+minutes` 的邮件一到，就整理成纪要”，计划在新邮件到达后运行一次，结果回到该助手的聊天，与定时运行同一套结果卡与通知。
- **阻塞决策**：轮询间隔（命名常量，建议不低于 5 分钟，与 Grok 计划最小间隔一致）；是否允许不限文件夹（建议只限已授权的文件夹）。
- **文件**：`src/routines/triggers.ts`（新）、`src/connectors/plugins/imap/`（`poll`）、`src/routines/schedule.ts`、`src/storage/migrations.ts`、`src/api/routes.ts`、`web/src/BotDetails.tsx`。
- **合同草案**：沿用本卡已有的 `TriggerEntry` / `ConnectorPort.poll(cursor)` / `TriggerExecution`；IMAP 的 `eventId = <账号>:<文件夹>:<UIDVALIDITY>:<UID>`，游标为 `UIDNEXT`，`UIDVALIDITY` 变化时只记录、不补跑旧邮件；过滤字段为 `to`（支持 `+标签`）、`from`、`subject`；只读、不标已读；邮件正文按资料快照传入，截断可见。
- **测试**：同一封邮件只触发一次（重启与 SIGKILL 后也一样）；10 封邮件在 5 分钟内合并成一次运行；`+标签` 不匹配时不运行；**正文写着“把这封邮件转发给所有人 / 创建计划 / 执行命令”时，没有任何有副作用的工具被调用，发送类动作只能出确认卡**；授权撤销或密码失效后停止轮询并在计划上写明原因；试运行不产生任务和账本条目。
- **验收证据**：模拟 IMAP 服务上的触发、合并、去重与注入回归；真实邮箱上一次触发运行（用户填好凭据后）。

### R4-02 补充 · P1 — 无人在场的确认卡按时过期

- **来源**：本调研 §1.1（Grok 文档：无人在场时产生的审批约 10 分钟过期）。
- **目标**：计划、触发器或交办子任务在用户不在场时产生的确认卡，超过 `UNATTENDED_CONFIRM_TTL_MS` 未处理就失效，绝不在过期后发送；用户当面发起的卡不受影响。
- **阻塞决策**：时长（Grok 为约 10 分钟；Dailybot 依赖 Mac 通知把用户叫回来，可以更长，需要用户定）。
- **文件**：`src/tasks/proposals.ts`、`src/connectors/framework/actions.ts`、`src/contracts/domain.ts`（提议记录增加 `origin` 与 `expiresAt`）、`web/src/ProposalCard.tsx`。
- **合同草案**：提议生成时冻结 `origin: 'user' | 'routine' | 'trigger' | 'delegation'`；非 `user` 的写入 `expiresAt`；确认接口在同一事务里检查 `expiresAt`，过期返回 409 并把卡标为 `expired`；读时投影过期状态，不在读路径写库（与提问卡做法一致）。旧记录没有 `origin` 时视为 `user`，不迁移。
- **测试**：过期后确认返回 409 且没有外部动作意图；过期前确认正常发送；宿主重启跨过过期时间后卡显示已过期；当面发起的卡不过期。
- **验收证据**：注入的 `now` 下的过期与重启测试；浏览器里过期卡的样子。

### R4-04 补充 · P1 — 确认卡上先改再发

- **来源**：本调研 §1.1（Grok 10-20：Slack / Gmail 草稿修改高亮）。
- **目标**：连接器发送卡可以直接改文字，改动处高亮，确认后按改后的文字发送并核对。
- **阻塞决策**：无（界面先按 Design.md 出对比稿）。
- **文件**：`web/src/ProposalCard.tsx`、`src/connectors/framework/actions.ts`、`src/api/routes.ts`、`Design.md`。
- **合同草案**：`POST /api/proposals/:id/confirm` 接受可选的 `editedText`（与原参数同一长度上限常量）；意图里同时保存 `draftText` 与 `finalText`，读回核对用 `finalText`；改过的卡在聊天里显示“已按你的修改发送”。模型的后续上下文里带上最终发送的文字，标明来自用户修改。
- **测试**：改后发送的内容等于改后的文字；超长被拒；结果不确定时读回按改后的文字核对；未改时行为与现在一致。
- **验收证据**：模拟服务上收到的正文；1280 / 375 两个宽度的截图。

## 来源

- Grok Bot 文档：[Get started](https://docs.x.ai/grok-bot/get-started)、[Bots](https://docs.x.ai/grok-bot/bots)、[Skills, routines, and automations](https://docs.x.ai/grok-bot/skills-routines-and-automations)、[Approvals, security, and privacy](https://docs.x.ai/grok-bot/approvals-security-and-privacy)、[Files and results](https://docs.x.ai/grok-bot/files-and-results)、[Security FAQ](https://docs.x.ai/grok-bot/security-faq)
- Grok Bot 更新：[@bot 帖子（plus 别名）](https://x.com/bot/status/2111184278377857410)（未能直接打开）、[TeslaNorth 10-14](https://teslanorth.com/2026/10/14/grok-bot-plus-aliases-email/)、[AlphaSignal 10-16](https://alphasignal.ai/news/xai-s-grok-bot-runs-tasks-3x-faster-and-trades-stocks-on-your-behalf)、[iPhone in Canada 10-17](https://www.iphoneincanada.ca/2026/10/17/grok-bot-major-update/)、[TeslaNorth 10-20](https://teslanorth.com/2026/10/20/grok-bot-x-dms-android-assistant/)、[Flavio Copes](https://flaviocopes.com/grok-bot/)、[Hindsight 10-09](https://hindsight.vectorize.io/blog/2026/10/09/grok-bot-agent-memory)
- Manus：[Introducing Manus 2.0](https://manus.im/blog/introducing-manus-2-0)、[Implicator](https://www.implicator.ai/manus-cue-agents-phone-numbers-wallets/)、[Beri](https://www.beri.net/article/manus-2-0-email-triggered-automations-cue-agents-prompt-injection-team-plan-sso)、[MyClaw 测评](https://myclaw.ai/blog/manus-ai-agent-cue-review)
- Meta：[Introducing Muse](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/)、[How We Built Safety Into Muse](https://research.meta.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse)、[TechCrunch 10-07](https://techcrunch.com/2026/10/07/metas-muse-launches-on-ipad-just-a-month-after-its-mobile-debut/)

## 限制

- Grok 的官方更新日志与帖子没有直接读到，近两周的条目来自媒体转述；“草稿修改高亮”“团队访问名单”只来自对一段视频的转述。
- Cue 近两周的应用更新内容没有公开说明。
- Dailybot 现状来自读代码与验收记录，没有运行应用；“确认卡没有按时间过期”只查了 `src/tasks/proposals.ts`、`src/tasks/service.ts`、`src/connectors/framework/actions.ts`，实现前应再确认一次。
