# 顶栏与右栏怎么做：Grok Bot、Cue、Muse 的做法（2026-10-21）

起因：用户审阅后认为顶栏四个文字入口“不简洁、不优雅”，要求参考 Grok Bot、Cue（Manus）、Muse（Meta）重新设计。本文只记录与“入口 / 右栏 / 结果在哪里看”相关的做法；区分官方说明、实际观察与推断。

## Grok Bot（x.ai）

官方设计文章 [Designing Grok Bot for a world of persistent agents](https://x.ai/news/designing-grok-bot)（2026-09-03）：

- **主对象是 Bot，不是会话**。左栏是 Bot 名单（头像 + 名字 + 最近一条消息预览 + 时间），像 iMessage；中间是和这个 Bot 的聊天。（官方，文中截图可见）
- **进度用“在场感”表达**：头像在工作时有动态，悬停显示当前动作；他们试过三个点、一句当前动作、完整日志，最后只保留头像动态 + 悬停。（官方）
- **Bot 的电脑分三级**：Status——标题栏图标在电脑活动时变紫；Preview——点开是一块钉在侧边的面板，不离开对话；Takeover——需要人帮忙时全屏接管再交回。原话：“The more prominent we made the computer, the more the product encouraged users to supervise it.”（官方）
- **例行任务放进 Bot 的主界面**：“we moved them into the Bot's main interface. The transcript shows what ran and gives the user a place to review the result or handle an exception.” 截图里右栏上方是 Bot 的屏幕缩略图，下面是 Routines 列表（名称 + 时间）。（官方 + 截图观察）
- **结构化回答用内嵌卡片**（邮件草稿卡带“Ready to send”）。（官方）
- **消失的界面**：“We removed window and panel controls, computer-view options, and agent metadata… Did this help someone delegate, or did it give them one more thing to manage?… As agents take on more responsibility, the interface should ask less of the person.”（官方）

官方文档（[docs.x.ai/grok-bot](https://docs.x.ai/grok-bot/overview)）：

- 例行任务：“Open the Bot, choose **View conversation details**, then open **Routines**”；列表含最近运行、成功 / 失败历史，可暂停、测试、编辑、删除。手机上在 **Bot profile** 里看。（官方）
- 文件在手机上只是搜索类别之一（Messages / Bots / Group Chats / Files / Routines）；changelog 提到 Bot 的 info pane 有 Library 页签（搜索摘要，未直接读到原文，**未确认**）。
- 没有独立的“任务列表”视图；结果在对话里审阅。（官方）
- 设置在侧栏底部（Connect apps、Marketplace、Hidden Bots）。（官方）

## Cue（Manus）

[Introducing Manus 2.0](https://manus.im/blog/introducing-manus-2-0)（2026-09-28）与 [cue.im](https://cue.im)：

- 每个 agent 有自己的身份：电话、邮箱、钱包、电脑；官网把这四样作为 agent 的“资料页”式说明（Phone / Wallet / Computer / Mail 四张卡）。（官方）
- 以聊天为主；多个 agent 可进群聊，用户“set the direction and make the final call”；agent 接电话后“leave you a summary in Cue”。（官方）
- 自然语言创建定时自动化。（官方）
- 官网没有应用截图；第三方提到 agent 页有 Mail / Computer / Phone 页签与自动化条目（**未确认**）。

## Muse（Meta）

[Introducing Muse](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/)（2026-09-08）与第三方指南（[almcorp](https://almcorp.com/meta-muse-complete-guide-personal-ai-agent/)、[uxdesignerpro](https://uxdesignerpro.com/ai-product-design-meta-muse/)）：

- 一条持久的主线程，“像和一个人发消息”；聚焦项目可开分支聊天。（官方 + 第三方）
- 审批用聊天之外的“approval cards”（接受 / 拒绝）。（第三方）
- 活动日志：“a complete audit trail of everything it has done and plans to do”；第三方称点头像进入（**推断**）。
- 目标（Goals）与想法（Ideas）是聊天之外的页签，评论者认为“和对话有些脱节”。（第三方）
- 成果以 Artifacts（文档、仪表盘、追踪表）出现。（第三方）

## 对 Dailybot 的结论

1. 顶栏不放工具栏。三家都没有在聊天顶栏放一组文字入口；Grok Bot 明确删掉了“窗口与面板控件”。
2. 右栏是“这个助手的资料页”，不是页签集合：Grok Bot 右栏自上而下是屏幕缩略图、例行任务……；入口是 Bot 名字 /“View conversation details”。
3. 结果在对话里看；跨助手的集合（我们的成果工作区、计划结果）属于全局导航（左栏底部，与 Connect apps / Marketplace 同级），不属于某个助手的面板。
4. 进度靠头像在场感与悬停，不靠常驻状态带；这是后续一步，本次不动。
5. 不照搬的：Cue 的电话 / 钱包身份（无对应能力，也超出授权边界）；Muse 的 Goals / Ideas 页签（评论已指出脱节）；Grok Bot 的云电脑取舍（Dailybot 的电脑就是本机，Status / Preview / Takeover 只借“次要、可预览”的层级思想）。
