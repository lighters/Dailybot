# 2025–2026 个人/工作 Agent 产品与相关技术框架调研

日期：2026-10-20 · 基线：`209c950` · 范围：Grok Bot、Manus Cue 之外的同类产品，以及与 Dailybot 锁定栈（TypeScript / Node 24 / Fastify / React / Vite、Pi Durable 1.1.0、`node:sqlite`、Tauri 2）相关的协议和框架。Grok Bot 与 Cue 的拆解见同目录已有报告，本文不重复。

## 方法与证据标记

- 只做网页检索（2026-10-20），没有安装或试用任何产品，没有登录账号，所以本文**没有“实际观察”级别的证据**。
- 标记：**官方说明** = 厂商官网、帮助中心或协议官方博客；**媒体报道** = 新闻或第三方评测（可信度低于官方）；**推断** = 本文根据前两类做出的判断；**未确认** = 来源互相矛盾或找不到。
- 部分官方页面因抓取受限，只经搜索摘要转述，已在条目中注明“（摘要）”。依据这些信息实现前，需要再读一次原文。
- 版本号、价格、开放范围变化很快，均以文中日期为准。

## 一、同类产品

### 1.1 总览

| 产品 | 按需创建助手 | 交办与回传 | 记忆 | 定时 / 触发 | 成果与文件 | 多端 |
|---|---|---|---|---|---|---|
| ChatGPT Work / Scheduled | 单一 agent，无独立 Bot | 云端长任务，可连续跑数小时 | 新版记忆摘要页 | 定时页 + 监控任务 + Webhook 触发 | 文档、表格、演示、网页（Sites） | Web / 桌面 / 手机 |
| Claude Cowork | Project 分隔上下文 | Dispatch：手机派单、电脑执行 | 项目记忆，账号记忆需手动开启 | `/schedule`，云端运行（来源矛盾） | 本机文件夹、Skills、插件 | 桌面 + Web + 手机 |
| Gemini（Scheduled Actions / Gemini agent） | 单一 agent | 企业版后台任务（早期访问） | 多类记忆（媒体） | 最多 10 个定时动作 | Workspace 文档 | 手机 / Web |
| Microsoft Copilot | 6 个专业 agent（企业），Copilot Tasks（个人） | 云电脑 + 浏览器执行，完成后发报告 | 未确认 | 一次 / 定时 / 持续 | 报告 | Web / Windows |
| Perplexity Comet | Background Assistants | 统一“任务控制台” | 未确认 | 可周期运行（媒体） | 邮件 / 日历操作 | 浏览器 / 手机 |
| Lindy | 预设执行助理 + 底层 agent 构建器 | 主要经 iMessage / 短信对话 | 未确认 | 有 | 邮件、会议 | 短信为主 |
| Genspark | Super Agent / Claw（一用户一台云电脑） | 消息应用派单，“直接拿结果” | 未确认 | 未确认 | PPT、网页、文档 | Web + 桌面客户端 |
| Notion Custom Agents | 用户自建、团队共享 | 后台运行，离线也跑 | 依附于工作区 | 定时 + Notion / Slack / 邮件 / 日历事件 | Notion 页面与数据库 | 全端 |
| Raycast AI 2.x | Projects | 遇到需要决定的事暂停并提问 | 项目记忆 + 跨会话事实，设置里可管理 | Automations 定时 | 结果进入聊天 | Mac / Windows |
| 豆包（任务模式 / 豆包工作） | 单一 agent | 任务拆解 → 交付成品 | 未确认 | 后台定时 | 报告、数据、图片 | 全端 |
| Kimi（Agent / OK Computer / Kimi Work） | 单一 agent + Agent Swarm | 云端执行 | 未确认 | 日 / 周 / 月 / 一次，有有效期和活动数上限 | 结果对话 + 插件 / Skills | Web / 手机 / 桌面 |
| 千问（任务助理） | 单一 agent + 智能体广场 | 代办生活事务、代打电话 | 未确认 | 2026-08 新增定时任务 | 办公文档 | 手机为主 |
| 飞书 aily | 常驻联系人列表的“智能伙伴” | 任务模式：云端电脑，可跑数小时，结果经消息 / 邮件 / 待办推送 | 执行经验沉淀为 Agents.md 库 | 定时；事件触发“即将推出” | 云文档、多维表格、网页、播客 | 飞书全端 |
| 扣子 Coze 2.0 | Agent Skills 商店 + 自建 | Agent Plan：设定目标后持续执行并主动汇报 | 未确认 | 长期计划（数日到数月，媒体） | Agent Office（Word / PPT / Excel） | Web / 手机 |
| MiniMax Agent 桌面版 | 预置 Experts + 自建 | 本机执行，手机可连到桌面 agent | 未确认 | 未确认 | 本机文件、网站 | 桌面 + 手机 |

### 1.2 分项说明

**OpenAI：ChatGPT Work 与 Scheduled tasks**
- Tasks 2025-01 以 beta 上线；2026-06 推出独立的定时页，Web 和手机端可查看、编辑、暂停、删除（媒体：[Engadget](https://www.engadget.com/2196844/chatgpt-now-has-a-hub-for-scheduled-tasks/)、[Gigazine](https://gigazine.net/gsc_news/en/20260619-chatgpt-scheduled-tasks/)）。
- **监控任务**：定期搜索网页或已连接应用，有变化再报告（媒体：Engadget）。
- 2026-07-09 发布 ChatGPT Work：跨应用和文件运行的长任务 agent，内置 Codex，产出文档、表格、演示与网页（Sites 公测）（媒体：[TNW](https://thenextweb.com/news/openai-chatgpt-work-agent-launch)、[Android Authority](https://www.androidauthority.com/chatgpt-work-launch-3685935/)）。完成率与错误处理没有公开数据（媒体：[Modelwire](https://themodelwire.com/article/openai-launches-chatgpt-work-as-multi-app-autonomous-agent-01KX3XCW576VBEXC8HH79FA3W2)）。
- 2026-08 起，定时任务可由 Webhook 触发（新 Gmail、Slack 频道消息、GitHub PR 变化），任务还能分享，让别人复制后按自己的需要调度（媒体转述官方 release notes，未读原文）。
- 记忆：2026-06 改版，增加可读的“记忆摘要”页，可增改、删除，并设置哪些话题、何时主动提起；记忆随时间自动更新，仍可退回旧的 Saved memories（媒体：[Thurrott](https://www.thurrott.com/a-i/337052/openai-is-improving-how-chatgpts-memory-works)、[IT Brief](https://itbrief.news/story/openai-rolls-out-chatgpt-memory-system-to-us-users)）。
- 推断：OpenAI 正在把“定时提示词”扩展成“定时 + 事件 + 监控”的统一触发模型，与 Cue 的触发器（R2-06）方向一致。

**Anthropic：Claude Cowork**
- Dispatch：在手机上给 Claude 发消息，由电脑上的 Desktop 用本机文件、连接器、插件执行；执行期间电脑须保持唤醒、Desktop 须打开；它与在 Anthropic 服务器上运行的云会话是两回事（官方说明（摘要）：[support 13947068](https://support.claude.com/en/articles/13947068-assign-tasks-from-anywhere-in-claude-cowork)）。
- 定时任务：在会话里用 `/schedule` 建立。帮助中心有两种互相矛盾的表述：新版写“远程运行，电脑睡眠或应用关闭也照常运行”，旧版写“只在电脑唤醒且应用打开时运行，错过的在唤醒后补跑”（官方说明（摘要）：[support 13854387](https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-cowork)）。**未确认**当前行为；第三方称需要本机文件夹的任务会退回本机执行（媒体：[Substack](https://aiblewmymind.substack.com/p/claude-cowork-cloud-scheduled-tasks)）。
- Projects 带独立指令、专属文件夹、项目内定时任务和跨会话记忆；账号级记忆默认关闭，需要用户开启（媒体：[claudeforoperators](https://claudeforoperators.com/workflows/workplace-memory/)）。Skill 是一个带 `SKILL.md` 的文件夹，按描述触发后才加载正文（媒体）。
- 推断：“本机执行”与“云端定时”分成两种模式，并对用户说明执行位置。这正是 Dailybot“笔记本 → 云服务器”迁移期间需要的诚实提示。

**Google：Gemini**
- Scheduled Actions（2025-06）：一次性或周期动作，最多 10 个，可在设置里编辑、暂停、取消；限付费档（媒体：[TechRadar](https://www.techradar.com/computing/artificial-intelligence/geminis-new-scheduled-actions-feature-puts-catching-up-with-chatgpt-on-its-dayplanner)）。
- 2026-10-08 发布企业版 Gemini agent：在 Gmail / Docs / Sheets / Chat 中以 `@Gemini` 调用，后台任务与手机 / 桌面应用处于早期访问，目前仅限私测（媒体：[letsdatascience](https://letsdatascience.com/news/google-launches-unified-gemini-enterprise-agent-3927f884)、[layer3labs](https://www.layer3labs.io/guides/gemini-agent-explained)）。记忆分会话记忆与“已完成任务”的情景记忆（媒体，未确认）。

**Microsoft：Copilot**
- 企业版 Copilot Chat 内有 Researcher、Analyst、Facilitator、Interpreter、Project Manager、Learning Agent 共 6 个专业 agent，其中 5 个在 2026-06-26 GA（媒体，单一来源：[collab365](https://spaces.collab365.com/posts/microsoft-adds-six-specialized-agents-to-copilot-c-Zrx6Ep)）。Researcher 输出带引用的报告（媒体：[Petri](https://petri.com/microsoft-365-copilot-ai-agents-research-data-analysis/)）。
- 个人版 Copilot Tasks（2026-02 研究预览）：被描述为“自己会完成的待办清单”，在微软云电脑和浏览器里运行，可一次、定时或持续执行，完成后发报告；动用钱或发送消息之前要用户同意（媒体：[Thurrott](https://www.thurrott.com/a-i/333118/microsoft-brings-agentic-ai-to-its-consumer-chatbot-with-new-copilot-tasks)、[Neowin](https://www.neowin.net/news/microsoft-introduces-copilot-tasks-a-new-way-to-get-things-done-using-ai)）。

**Perplexity Comet**
- 2025-10 推出 Background Assistants，以“任务控制台”集中查看多个后台助手；邮件助手可起草、排序、约会议，但需要邮件、日历、屏幕等敏感授权（媒体：[TechCrunch](https://techcrunch.com/2025/10/02/perplexitys-comet-ai-browser-now-free-max-users-get-new-background-assistant/)）。2026 年的开放档位**未确认**（来源矛盾）。

**Lindy**
- 2026-02 重新定位为个人执行助理，主要通过 iMessage / 短信使用；iMessage 接入最终交给第三方服务 Linq（官方工程博客：[Linq](https://skywalker-next.linqapp.com/blog/how-lindy-shipped-an-ai-assistant-into-imessage)；其余为媒体：[dupple](https://dupple.com/reviews/lindy)）。
- 推断：把私人消息交给中继服务商，与 Dailybot 的隐私边界冲突（见 2.3）。

**Genspark**
- 2026-03 推出 Claw（每个用户一台专属云电脑），2026-04 推出 Workspace 4.0 桌面客户端（可读本机文件），并与 Microsoft 合作嵌入 Office（媒体：[pasqualepillitteri](https://pasqualepillitteri.it/en/news/2183/genspark-ai-what-is-how-to-use-worldwide-2026)）。Super Agent 由 Claude 编排 150 多个工具（Anthropic 客户案例：[claude.com](https://claude.com/customers/genspark)）。

**Notion Custom Agents**
- 3.3（2026-02）公测：后台运行，用户离线也执行；触发器包括定时（日 / 周 / 月 / 年，带时区）和事件（页面评论、数据库变化、AI 会议纪要完成、Slack 消息 / 表情 / @、邮件、日历）；按每次运行的工作量扣 credits，额度不足时暂停（媒体：[alternativeto](https://alternativeto.net/news/2026/2/notion-3-3-launches-custom-agents-for-autonomous-team-automation)、[matthiasfrank](https://matthiasfrank.de/en/notion-custom-agents/)；计价见官方说明 [Custom Agent pricing](https://www.notion.com/en-gb/help/custom-agent-pricing)）。
- 推断：“AI 会议纪要完成”作为触发事件，正好对应 Dailybot M2 的会议闭环。

**Raycast AI 2.x**
- 2.3（2026-09）重写 AI 内核：多步计划、调用扩展、执行代码、失败重试，需要用户决定时暂停并提问；Automations 按计划运行提示词，结果落到聊天；Projects 有自己的记忆，跨会话记忆可在设置中查看和管理；支持本机已安装的 Skills（官方说明：[changelog 2.3](https://raycast.com//changelog/macos/2-3)）。2.6（2026-10-02）给 Auto 模型提供 Lightweight / Balanced / Flagship 三档（官方说明：[changelog 2.6](https://www.raycast.com/changelog/windows/2-6)）。

**豆包**
- 2026-06 推出任务模式，专业版“办公任务模式”支持后台定时执行；2026-08 以“豆包工作”独立品牌推出（媒体：[IT之家](https://www.ithome.com/0/963/725.htm)；独立品牌只有单一来源，**未确认**）。

**Kimi**
- OK Computer（2025-09）给 agent 一台虚拟电脑；K3（2026-07-16）驱动聊天、Agent 与 Agent Swarm（官方说明（摘要）：[Kimi Agent overview](https://www.kimi.com/en/help/agent/agent-overview)）。
- 定时任务（官方说明，已读原文：[Scheduled Tasks](https://www.kimi.com/en/help/features/scheduled-tasks)）：
  - 可以从侧栏创建，也可以在对话里描述，由 Kimi 起草标题、时间和内容。
  - 每次运行生成一条未读通知，打开后进入结果对话，可以继续追问；已读状态在 Web 和手机同步。
  - 不限总数，但限制同时启用的数量（Free 2 … Ultra 25），超出的保存为未启用；套餐降级时自动暂停多出的任务。
  - 默认有效期：每日任务 7 天、每周 1 个月、每月 3 个月。
  - 云端任务不需要客户端在线；Kimi Work 桌面端的本机任务只在应用打开时运行，“关闭期间错过的不补跑”。
- 推断：“有效期 + 活动上限 + 错过不补跑的明确说明”是成本可控的定时设计，Dailybot 目前没有。

**千问**
- 2026-01-15 任务助理 1.0：接入淘宝、飞猪、高德、支付宝，可代打电话订餐厅（通话留存文字和录音）；2026-08 新增办公助理、定时任务、智能体广场（媒体：[爱范儿](https://www.ifanr.com/1674265)、[同花顺](https://stock.10jqka.com.cn/20260807/c678753581.shtml)）。“千问 Go!” 个人智能体**未确认**。

**飞书 aily**
- 任务模式（2025-12）（官方说明，已读原文：[飞书官网](https://www.feishu.cn/content/article/7585126677299137754)）：
  - 理解超长指令并拆成子任务，单次可运行数小时；每个任务配有带浏览器、终端、文件系统的虚拟环境。
  - 支持定时触发和批量执行；事件触发（工单状态、邮件）为“即将推出”。
  - 结果通过消息流、邮件或待办推送；产物包括云文档、多维表格、网页等，过程文件可单独下载。
  - 运行日志和经验沉淀为 Agents.md 库。
- 2026-03 起，个人“智能伙伴”常驻联系人列表，会主动跟进；权限与用户本人一致（媒体：[量子位](https://www.qbitai.com/2026/03/389311.html)）。

**扣子 Coze 2.0（2026-01-19）**
- Agent Skills：技能商店一键安装，也可自建私有技能。
- Agent Plan：设定目标后持续执行并主动汇报，直到交付。
- Agent Office：Word / PPT / Excel 办公场景。
- 来源均为媒体：[IT之家](https://www.ithome.com/0/914/507.htm)、[科技日报](https://www.stdaily.com/web/gdxw/2026-01/19/content_463739.html)；“持续数月”的说法**未确认**。

**MiniMax Agent 桌面版**
- 预置和自建 Experts，可连接邮件、日历、GitLab 与监控系统；App 更新后手机可直连桌面 agent，项目文件、终端和运行环境留在电脑上（媒体：[dailydoseofds](https://blog.dailydoseofds.com/p/new-generative-ui-for-agents)、[apkmirror 4.15](https://www.apkmirror.com/apk/minimax-ai/minimax/minimax-your-ai-agent-4-15-0-release/)；官方指南 [user guide](https://agent.minimax.io/docs/user-guide) 未读原文）。

### 1.3 共同趋势（推断）

1. **定时 → 统一触发**：OpenAI、Notion、飞书都把定时、事件、监控合成一个“触发器”概念。
2. **执行位置成为卖点**：Cowork、Kimi、MiniMax 都分本机模式和云端模式，并写明本机模式关机不执行或不补跑。
3. **结果要回到用户常驻的地方**：未读通知（Kimi）、消息流（飞书）、报告（Copilot Tasks）、控制台（Comet）。
4. **记忆走向可读、可编辑的摘要页**（ChatGPT、Raycast），但多数仍由系统自动写入。
5. **“一用户一台云电脑”在 2026 年普及**（Genspark Claw、Copilot Tasks、aily、Kimi），并伴随按量计费和额度暂停。
6. **个人助理普遍放弃“多 Bot”**，改为单一 agent + 项目 / Skill；“按需创建多个 Bot”只在 Notion、Coze、MiniMax Experts 等构建器形态中保留。Dailybot 的多 Bot 加协调，是相对少见的组合。

## 二、Dailybot 可采用的产品想法

### 2.1 排序（用户价值 / 工作量）

| # | 想法 | 来源 | 价值 | 工作量 | 映射 |
|---|---|---|---|---|---|
| 1 | **Routine 运行收件箱**：每次运行一条未读结果卡，打开即进入结果对话可追问，已读状态跨端同步；运行记录显示“匹配 / 跳过 / 失败阶段” | Kimi、飞书、Copilot Tasks | 高 | 低 | R2-06 执行记录 + R5-04；复用 R1-02 事件游标 |
| 2 | **Routine 有效期与启用上限**：创建时给默认有效期（可改），限制同时启用的数量，超出的保存为暂停；到期前提醒 | Kimi | 高（控制请求预算） | 低 | 新增，并入 R2-06；上限进入持久设置 |
| 3 | **说明执行位置与错过行为**：每个 Routine 显示“在本机宿主运行，关机或休眠期间不执行，唤醒后合并补跑”；迁到云端后再改文案 | Cowork、Kimi | 高（诚实） | 低 | R5-01 / R5-00；现有“错过周期合并补跑”已实现，只需展示 |
| 4 | **“有变化才通知”的监控型 Routine**：每次运行保存上一份结论的摘要，与新结果比较，无实质变化时只记录、不通知 | ChatGPT 监控任务 | 高 | 中 | R2-06 + R5-04（“安静计划无变化时不反复通知”） |
| 5 | **GitHub 事件触发**：基于已有 GitHub 连接器的轮询游标，支持“PR 状态变化 / 新 issue 评论”触发 Routine，事件内容只作为资料快照 | ChatGPT Work、Notion | 中高 | 中 | R2-06（首个事件）；不需要公网 Webhook |
| 6 | **记忆摘要页**：每个 Bot 的记忆按“总是使用 / 条件使用”分组，显示来源对话与最近使用时间，可批量停用 | ChatGPT、Raycast | 中高 | 中 | R4-01（已有提议 → 确认，补可视化） |
| 7 | **手机派单、电脑执行的明确模式**：手机端输入框标明“将在你的 Mac 上执行”，宿主离线时排队并说明，不假装已开始 | Claude Dispatch、MiniMax | 中高 | 中 | R5-05 / R5-02；已有局域网配对 |
| 8 | **Routine / Skill 模板分享**：导出不含资料、记忆、凭据的模板（职责 + 时间表 + Skill 引用），对方导入后需重新授权 | ChatGPT 任务分享、Coze 技能商店 | 中 | 中 | R2-05；导入不授予任何能力 |
| 9 | **目标型长期计划**：用户给一个目标和截止日期，主助手拆成有界的里程碑，每个里程碑用 Routine 跟进并汇报；目标、预算和截止日冻结 | Coze Agent Plan、aily | 中（差异化） | 高 | 新增，依赖 R3-01 / R3-02 与 R2-06 |
| 10 | **执行经验 → Skill 提议**：任务结束后，Bot 可把这次成功的做法提议为 Skill 草稿，用户确认后才保存为新版本 | 飞书 Agents.md | 中 | 中 | R2-05 `propose_skill`、R6-03 |
| 11 | **会议纪要完成作为触发事件**：导入或同步到一份会议纪要后，自动排队“整理待办 / 待核项”，并提示需要用户确认 | Notion | 中 | 中（依赖 M2 来源） | R2-06 + R2-03 |
| 12 | **成果格式升级**：Library 草稿支持表格（CSV / Markdown 表）与单页 HTML 报告预览和下载，附来源列 | ChatGPT Work、aily | 中 | 中 | R2-09 / R3-03 |
| 13 | **执行中暂停提问**：长任务遇到需要用户决定的分支时，发结构化提问卡并挂起，回答后继续，不重放已完成的步骤 | Raycast | 中 | 中 | R2-08（与 Pi 持久结果配合） |

### 2.2 建议的落地顺序（推断）

- **先做**：#1、#2、#3。它们不需要外部平台，主要是在现有 Routine 与事件流上补产品层，和“诚实状态”的约束一致。
- **随 M2 一起做**：#5、#11。用已有 GitHub 连接器先验证触发器模型，选定会议资料平台后再加纪要事件。
- **M3 / M4 期间做**：#4、#6、#8、#12、#13。
- **设计先行，暂不开工**：#7、#9、#10。

### 2.3 不应照搬的做法

| 做法 | 来自 | 冲突点（AGENTS.md） |
|---|---|---|
| 助手权限“与用户本人一致”，可读写用户的全部数据 | 飞书智能伙伴 | Bot 创建不自动授予工具，按角色隔离、资料有明确范围 |
| 技能商店一键安装后即带工具和外部访问 | Coze | 引用 Skill 不授予能力；外部工具列表和资料文字不能提供授权 |
| 系统在后台自动合成并更新用户记忆（如 “dreaming”） | ChatGPT | R4-01：模型只能提议，用户确认后生效；推断保留待核 |
| 私人消息经第三方中继接入（iMessage via Linq） | Lindy | 不外传完整私有聊天；通知渠道需单独选定和授权 |
| 授权浏览器读取邮件、日历和屏幕，由助手直接回复或预订 | Comet、千问 | 外部写入或发送需要动作协议、回执与 `OUTCOME_UNKNOWN`；支付和代打电话属于高风险外部动作，不在路线图内 |
| “无需用户参与即交付”的自动外发 | Genspark Claw | 发送与发布是单独能力，需要明确授权和可读回的回执 |
| 复用其他应用（ChatGPT、Claude、Grok）的连接或登录状态 | 多个桌面 agent | 模型与应用凭据由 Dailybot 自己授权，不读取其他应用的令牌 |
| 按“积分”显示每次运行的精确费用 | Notion、Genspark | 没有依据不能显示精确费用；请求数预算不等于费用 |
| 一用户一台共享云电脑，各 Bot 共享会话和凭据 | Genspark、aily | 共享电脑不能扩大权限（同 Grok Bot 的结论，R6-01 用资源租约） |

## 三、技术框架与协议

| 项目 | 2025–2026 变化（证据） | 对 Dailybot | 结论 |
|---|---|---|---|
| **MCP 2026-07-28** | 去掉 `initialize` 握手与 `Mcp-Session-Id`，元数据放入每个请求的 `_meta`；用 MRTR（`input_required` + `inputResponses`）取代服务器主动发起的 elicitation / sampling / roots；新增 `Mcp-Method` / `Mcp-Name` 头；列表结果带 `ttlMs` 并有确定顺序；扩展框架正式化，Tasks（`io.modelcontextprotocol/tasks`，`tasks/get`、`tasks/update`）、MCP Apps 和 EMA 均为扩展；OAuth 要求 RFC 9207 `iss` 校验，用 CIMD 取代 DCR，桌面应用可用 localhost 回调；Roots / Sampling / Logging 与旧 HTTP+SSE 传输弃用，过渡期 12 个月；TS SDK 为 Tier 1（官方说明，已读：[MCP 博客](https://blog.modelcontextprotocol.io/posts/2026-07-28/)） | 当前没有使用 MCP。无状态和 MRTR 降低了作为**客户端**接入的难度，MRTR 可映射到确认卡或 `ask_user`（R2-08）。风险：MCP 工具的 annotations 只是提示，不能作为副作用分类；工具列表不能授予权限；新增 `@modelcontextprotocol/sdk` 依赖需说明必要性 | **值得试点（P1，R2-02 之后）**：在连接器插件框架内实现一个 MCP 客户端适配器，只接一个用户选定的只读 MCP 服务器；每个 MCP 工具必须在 R1-07 注册表中由产品侧登记类别，经 Capability Gateway 校验。不使用 Sampling（已弃用，也会绕过预算） |
| **MCP elicitation URL 模式** | 2025-11-25 规范要求：密码、API Key、令牌、支付信息不得用表单模式索取，必须用 URL 模式，且客户端要显示目标域名并取得同意（官方说明（摘要）：[elicitation](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)）。2026-07-28 是否改动**未确认** | 与 R2-07“密钥在聊天之外的遮蔽表单填写”一致 | 作为 R2-07 和未来 MCP 接入的设计依据；不需要新增依赖 |
| **MCP Apps（SEP-1865）/ OpenAI Apps SDK** | `ui://` 资源在沙箱 iframe 中渲染，通过 `ui/*` JSON-RPC over `postMessage` 与宿主通信，状态 Final；ChatGPT 已支持，OpenAI 建议新应用用标准键，`window.openai` 只用于 ChatGPT 专有能力（官方说明（摘要）：[SEP-1865](https://modelcontextprotocol.io/seps/1865-mcp-apps-interactive-user-interfaces-for-mcp)、[OpenAI 文档](https://developers.openai.com/apps-sdk/mcp-apps-in-chatgpt)） | 渲染第三方 HTML 会扩大 Web 端攻击面，也与 Design.md 的统一卡片冲突 | **暂不采用**。Dailybot 自有的确认卡、提问卡继续用 React 组件。只有在接入的 MCP 服务器依赖 UI 时再评估 |
| **A2A**（Linux Foundation） | 2026-04 满一年，150 多家组织支持，已集成进主要云平台；IBM ACP 于 2025-08 并入（官方说明（摘要）：[LF 新闻稿](https://linuxfoundation.org/press/a2a-protocol-surpasses-150-organizations-lands-in-major-cloud-platforms-and-sees-enterprise-production-use-in-first-year)） | Dailybot 的 Bot 都在单宿主内，交办走 Pi 父子任务与 `handoff.ts`；引入 A2A 会形成第二套身份和预算账本 | **不采用**。只有将来需要与外部 agent 互通时，再在 Gateway 外层做适配 |
| **AG-UI**（CopilotKit） | 事件化的 agent ↔ 前端协议（消息、工具调用、状态补丁、生命周期），通过 HTTP / SSE 传输（媒体：[CopilotKit 博客](https://www.copilotkit.ai/blog/introducing-ag-ui-the-protocol-where-agents-meet-users)） | R1-02 已有单调 SSE、`delta` 与步骤时间线，功能重叠 | **不采用**。可参考其事件分类，检查 R3 多 Bot 进度事件是否有遗漏 |
| **持久执行框架**（Temporal、DBOS Transact v2、Restate、Inngest、Vercel Workflow SDK） | DBOS 依赖 Postgres，2026-07 加入 AI SDK 集成；Vercel Workflow SDK 2026 发布，后端可插拔（Postgres / Turso），用单一 hook 原语取代 signal / query / update（媒体：[dbos.dev](https://dbos.dev/blog/dbos-transact-v2-typescript)、[vercel.com](https://vercel.com/blog/the-best-workflow-engine-is-a-programming-language)） | Pi Durable 1.1.0 已锁定，产品层不能再引入第二套执行或恢复引擎 | **不采用**。可借鉴概念：“hook = 等待外部事件的持久挂起点”可用于 #13 暂停提问和 R3-01 子任务唤醒，但要在 Pi 内实现 |
| **`node:sqlite`** | Node 26 文档标为 Stability 1.2（候选发布），提供 `loadExtension`（官方说明（摘要）：[Node 文档](https://r2.nodejs.org/docs/latest/api/sqlite.html)）。Node 24 上的稳定性级别**未确认** | 仓库已在 5 处使用。风险：API 仍可能变化，升级 Node 主版本时需要回归 | 保持现状；升级 Node 前复跑 `pnpm check` 与恢复演练 |
| **SQLite FTS5 / sqlite-vec** | sqlite-vec 2026 版本**未确认**；Node 内置 SQLite 是否默认带 FTS5 也**未确认**（推断：多数构建都带） | R4-01 `search_conversations` 与 Library 检索需要全文检索 | **先用 FTS5**（无新依赖，先验证是否可用）。向量检索等出现召回问题再评估，加载扩展要考虑签名与 Tauri 打包 |
| **Litestream 0.5 / VFS** | 持续把 SQLite 复制到对象存储；VFS 可直接只读访问副本（官方说明（摘要）：[litestream.io VFS](https://litestream.io/reference/vfs/)） | 对“迁到云服务器”（R5-00、R5-03）有用：持续备份和异地恢复。风险：不能同时有两个写入方，必须与宿主独占锁协调；它是外部进程，不是 npm 依赖 | **在 R5-00 原型中评估**，作为云宿主的备份方案；本机阶段继续用现有启动前备份 |
| **本地优先同步引擎**（Zero 1.0、Electric、PowerSync、LiveStore） | Zero 2026-06 发布 1.0；这几家多以 Postgres 为中心（媒体：[InfoQ](https://infoq.com/news/2026/06/zero-version-1)） | 与“一个数据目录、一个宿主、客户端只读同一宿主”的约束冲突；R1-02 的游标补齐已能满足跨端一致 | **不采用**。手机离线只读缓存将来如有需要，用 SSE 游标加浏览器缓存即可 |
| **Tauri 2 插件** | updater 2.10.0（2026-02）支持 `no_proxy` 和自签名证书的内网更新服务器，2.10.1（2026-04）修复安装包扩展名；notification 插件只有本地通知，没有推送（官方说明（摘要）：[updater 发布页](https://v2.tauri.app/release/updater/v2.9.0/)、[notification 变更](https://v2.tauri.app/release/notification/all-versions/)） | 国内网络或代理环境下自动更新可能受益于 `no_proxy`；手机推送仍需另选渠道（R5-04） | **按需升级 updater 插件**（单独提交、回归更新与回退）。手机端先走 PWA 或网页，Tauri 移动端暂不考虑 |

## 四、Dailybot 现状与差距

| 能力 | 同类产品常见做法 | Dailybot 现状 | 差距 |
|---|---|---|---|
| 按需创建助手 | 多数是单一 agent + 项目；构建器支持多 agent | 自然语言创建多个 Bot + 主助手协调（已验证） | 领先于个人助理类产品；缺模板分享（#8） |
| 交办与回传 | 云端长任务、完成后推送报告 | 单 Bot 同步交办，结果汇总（已验证） | 缺异步交办和多目标（R3-01 / R3-02）、执行中暂停提问（#13） |
| 定时 | 定时页、有效期、活动上限、监控 | 中文自然语言 Routine、错过合并补跑（已验证） | 缺运行收件箱（#1）、有效期与上限（#2）、变化检测（#4） |
| 事件触发 | Gmail / Slack / GitHub / 会议纪要 | 无 | R2-06：先做 GitHub 轮询触发（#5） |
| 执行位置 | 本机 / 云端二选一并说明 | 只在笔记本宿主上运行 | 需要在界面上说明（#3）；云宿主看 R5-00 |
| 记忆 | 可读摘要页，多数自动写入 | 提议 → 确认，可看、改、删（Faux） | 缺摘要视图与条件使用（#6）、真实模型验收 |
| 成果 | 文档、表格、网页、PPT | Markdown 回复、PDF / DOCX 导入、成果版本链 | 缺表格和 HTML 报告（#12）与草稿写入（R2-09） |
| 应用连接 | MCP / 连接器商店 | GitHub（真实）/ Gitee（离线）插件 | MCP 客户端试点（技术 #1）；飞书 / Notion 待选 |
| 多端 | Web + 桌面 + 手机原生，云端同步 | 局域网配对、手机尺寸布局、Tauri Mac 客户端 | 缺跨网络访问、推送、实体手机验收（R5-02 / 04 / 05） |
| 成本控制 | 按积分计费，额度不足时暂停 | 持久请求预算（日 / 任务 / 父子） | 已较严谨；可补工具调用计量（R1-10）与 Routine 上限（#2） |

## 五、Top 10 建议

1. **Routine 运行收件箱**（#1，R2-06 / R5-04）：每次运行一条未读结果卡，跨端同步已读，并显示运行记录。
2. **Routine 有效期与启用上限**（#2，新增 → R2-06）：上限进入持久设置；超出时保存为暂停，不静默失败。
3. **执行位置与错过行为说明**（#3，R5-01）：在 Routine 和 Computer 中写明“本机宿主运行、休眠不执行、唤醒合并补跑”。
4. **GitHub 事件触发**（#5，R2-06）：复用连接器的轮询游标，作为统一触发器模型的首个事件来源。
5. **变化才通知的监控 Routine**（#4，R2-06 / R5-04）：保存上一份结论摘要，没有实质变化时只记录。
6. **MCP 客户端试点**（技术，R2-02 之后，P1）：按 2026-07-28 无状态规范，只接一个只读服务器，工具由产品注册表登记并经 Gateway 校验，不使用 Sampling。
7. **记忆摘要页**（#6，R4-01）：按“总是 / 条件”分组，显示来源与最近使用时间，与真实模型验收一起做。
8. **执行中暂停提问**（#13，R2-08）：在 Pi 内用持久挂起点实现，回答后继续，不重放已完成的步骤。
9. **云宿主备份评估 Litestream**（技术，R5-00 / R5-03）：在原型里验证与独占锁、恢复演练的配合。
10. **模板分享（无数据、无授权）**（#8，R2-05）：导入后必须重新授权；同时把“不应照搬”清单写进 R2-05 / R4-01 的设计约束。

明确不做：A2A、AG-UI、同步引擎、第二套持久执行框架、MCP Apps 渲染、自动写入的记忆、复用其他应用的凭据、无回执的自动外发。

## 限制

- 没有试用任何产品，没有“实际观察”证据；多数条目来自媒体或搜索摘要，接入前需要再读原文核实。
- ChatGPT 的 release notes、Claude 帮助中心、TNW 等页面抓取失败，相关条目只依据摘要；Cowork 定时任务的执行位置，官方页面前后矛盾。
- 没有调研 Meta Muse（与 Cue 一起不在本次范围内）、Dia / Arc 的 2026 新功能（检索没有找到可靠来源）以及企业微信智能体。
- 技术建议都受 AGENTS.md 锁定栈约束；新增依赖时，提交正文必须写明必要性、替代方案和影响。
