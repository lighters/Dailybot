# 群聊里的资料、成果与提问：Grok Bot、Cue、Muse 怎么做（2026-10-23 夜）

目的：为 issue #28 的四个决定（资料范围、群回复存为成果、群里提问、点名回显）找参照。方法：网页搜索与官方文档；docs.x.ai 的群聊页本晚抓取失败（拒绝或 404），以搜索摘要为准。标注：**官方** = 官方文档或发布；**报道** = 第三方报道；**未确认** = 没找到依据。

## Grok Bot

- **群聊**（官方，docs.x.ai「Work with Grok Bot」搜索摘要）：新建对话时选 2–6 个 Bot；正常发言由 Bot 自己决定谁回答，输入 @ 选一个 Bot 就是把请求交给它；成员以后可以改。Dailybot 方向 A 的差异：没有 @ 时只由主持回答，每条最多 @ 3 位、按顺序；这是为预算可控与可解释做的取舍，不照搬“Bot 自己决定谁回答”。
- **文件**（官方，files-and-results 页）：附件控件或拖入，一次最多 6 个；文档、图片、音频每个 25 MB 以内。建议告诉 Bot 每个附件是什么、怎么用。页面没有区分单聊与群聊。Dailybot 的群附件（#33）同样一次最多 6 个（`LIBRARY_CONTEXT_NOTES`）、8 MiB 文档上限。
- **成果**（官方）：文件、图片、工具结果在对话里以卡片出现，打开可预览、保存、看来源、反馈；建议“让 Bot 修改已有的成果”，不要另起不相连的副本；对话里应当有最终结果或清楚的链接。多个 Bot 共用 `/workspace`，可以读彼此保存的文件。页面没有讲成果的集中查找或群聊里成果存在哪里（未确认）。
- **提问**：文档页没有提到提问卡或 Bot 向用户提问的界面（未确认）。

## Manus Cue

- 2026-09-28 随 Manus 2.0 发布的独立应用（报道）。每个 agent 有自己的邮箱、电话、钱包和电脑；可以在共享的群聊里分工协作，例如一个查场地、一个筛选、一个做演示稿，由用户定方向、做最终决定（报道）。
- 群里的文件、成果保存与提问方式：未确认。

## Meta Muse

- 2026-09-08 发布的个人 agent，聊天界面、云端虚拟机与可见的浏览器（报道）。拆包发现未发布的“Shared Agents”（报道，未确认）。
- 群聊与共享文件：未找到依据（未确认）。

## 对 #28 四个决定的含义

| 决定 | 参照 | 建议 |
|---|---|---|
| 1 资料范围 | Grok Bot 的 Bot 共用一台电脑和 `/workspace`，等于默认共享；但它的权限模型是“所有 Bot 在同一用户环境”，与 AGENTS.md“资料共享有明确范围、Bot 上下文按角色隔离”不同 | 仍推荐选项 A（只带本次附件，#36）；需要共享时用“群资料”明确放进去，而不是默认把主持的资料给成员 |
| 2 存为成果 | Grok Bot 的结果就是对话里的卡片，提倡在原成果上修改 | #38 让群回复可以存入成果、带群来源；它暂不支持“继续修改”，与 Grok Bot“改已有成果”的建议有差距。若你要这项，下一步是“在群里继续修改”：@ 原作者、`revisionOf` 指向群成果 |
| 3 群里提问 | 没有找到参照 | #40 只让主持提问，是保守做法；没有反例 |
| 4 点名回显 | Grok Bot @ 一个 Bot 即交给它，没有找到“顺序”概念（Dailybot 的顺序执行是自己的设计） | #39 只在点两位以上时出现，与顺序执行配套；不需要可以不合 |

## 来源

- [Work with Grok Bot · files and results](https://docs.x.ai/grok-bot/files-and-results)、[chat and collaboration](https://docs.x.ai/grok-bot/chat-and-collaboration)（后者本晚无法直接抓取，内容来自搜索摘要）
- [Manus gives Cue agents phone numbers, wallets and computers](https://runtimewire.com/article/manus-cue-personal-agents-launch)、[InfoWorld](https://www.infoworld.com/article/4228301/metas-ex-launches-agent-rival-to-metas-muse.html)
- [Axios: Meta debuts Muse](https://axios.com/2026/09/08/meta-debuts-muse-personal-ai-agent)、[TestingCatalog: shared agents](https://testingcatalog.com/meta-to-announce-shared-agents-for-muse-at-meta-connect)
