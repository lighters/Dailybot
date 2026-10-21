# 多助手协作：Grok Bot、Cue、Muse 的做法与 Dailybot 的下一步（2026-10-21 夜）

背景：今晚 G10 B1 上线（一句话最多 3 个助手，依次执行，见[验收](../operations/multi-delegation-acceptance.md)）。本篇看同类产品怎么做“交给几个助手”，决定 B1 之后先做什么。

标注：**官方**＝厂商页面或文档；**观察**＝第三方报道或评测里的实际描述；**推断**＝我的判断；拿不准写“未确认”。

## 对方怎么做

### Grok Bot（x.ai/bot）

- **官方（已有调研）**：Bot 内部有 MessageSubagent / CheckSubagent / StopSubagent / WakeParent 一组工具：主 Agent 发出子任务后不等，子任务结束再唤醒主 Agent（见 [2026-10-16 调研](2026-10-16-grokbot-architecture-and-gap.md) 第 74 行）。今晚 x.ai/bot 两次抓取都失败（连接被关闭；之后返回 403，页面拒绝自动抓取），没有新增官方信息，以下关于 Grok Bot 的新内容均为“未确认”。
- **观察**：xAI 另有模型层面的“Grok 4.20 Multi-Agent”（4 或 16 个内部 Agent 并行、互相辩论），编排在 xAI 服务器内部完成，不向调用方暴露分工参数（[OpenRouter](https://openrouter.ai/x-ai/grok-4.20-multi-agent)、[apiyi 文档](https://docs.apiyi.com/en/api-capabilities/grok/multi-agent)）。这是模型推理方式，不是“用户交给几个助手”的产品体验。
- **推断**：Grok Bot 的用户侧体验是“交代给一个 Bot，它自己拆分”，用户不直接排兵布阵。

### Manus Cue

- **观察**：Cue 定位“你的私人 AI Agent 团队”，多个 Agent 可以拉进同一个群聊、像团队一样分工；每个 Agent 有自己的邮箱、电话、云电脑和钱包，可在预算内自己发消息、打电话、付款；可由新邮件、日程等事件触发（[人人都是产品经理](https://www.woshipm.com/ai/6472706.html)、[Siècle Digital](https://siecledigital.fr/2026/09/30/separee-de-meta-manus-revient-avec-des-agents-ia-capables-de-telephoner-et-de-payer/)）。
- **未确认**：Agent 之间是否直接交接、进度与结果怎么展示，公开报道都没写。有用户反馈 Cue 用自己的邮箱而不是用户的 Gmail 发信，引起困惑。

### Meta Muse / Muse Code

- **观察**：Muse Code 把大任务拆给多个同时运行的子 Agent，各自在独立 git worktree 里改，互不冲突；子 Agent 在整个会话里常驻，自己决定何时向主 Agent 汇报；所有模型调用、工具、审批和编辑写进本地事件日志，崩溃后从日志续跑（[Techplained](https://www.techplained.com/meta-muse-code)）。消费级 Muse 也被描述为有并行子 Agent，但只有单一来源（[Built In](https://builtin.com/articles/meta-muse)），**未确认**。
- **推断**：Muse 的重点是“并行 + 隔离 + 可恢复”，和 Dailybot 的 Pi Durable 恢复思路一致；常驻子 Agent 每轮都带上下文，成本随数量线性上升。

## Dailybot 现状（今晚之后）

- 用户在一句话里点名最多 3 个已有助手，按顺序执行；后一个拿到前面的结果作参考；每个一张卡；部分失败如实汇总；强杀后不重复。
- 主任务同步等待（工具内等子任务结束），父子共用请求上限，没有为汇总预留请求。
- 只能由用户点名；主助手不会自己决定“这件事该找谁”。

## 差距

| 方面 | 对方 | Dailybot | 差距 |
|---|---|---|---|
| 谁来分工 | Grok Bot / Muse：主 Agent 自己拆 | 只有用户点名才交办 | 中：用户要记得有哪些助手 |
| 等待方式 | Grok Bot WakeParent、Muse 常驻异步 | 同步等待 | 中：主任务占着并发，期间不能聊 |
| 并行 | Muse Code 并行 + 隔离 | 顺序 | 低：当前场景（先整理再核对）本来就是顺序依赖 |
| 外部身份 | Cue 每个 Agent 有邮箱/电话/钱包 | 无 | 不照搬（见下） |
| 预算 | Cue 按 Agent 设预算 | 父子共用请求上限 | 中：后面的助手可能把汇总的额度用完 |

## 建议（按顺序）

1. **为汇总预留一次请求**（小，P1）：准入下一个助手前检查共享预算，剩余不足 2 次（子任务至少 1 次 + 汇总 1 次）就不再交办，写明“预算不够，没有交给某某”。直接修掉今晚验收里写明的限制。
2. **主助手提议交办**（中，P1）：用户没点名但请求明显属于某个助手的职责时，主助手生成“交给某某？”的确认卡，而不是自己猜着执行。沿用现有确认卡，不新增自动授权。
3. **异步交办（R3-01，方案 C）**（大，P2）：子任务完成事件唤醒主任务，期间用户可继续聊天、单独停止某个助手。等 1、2 落地且有真实模型证据后再做。
4. **并行（B2）**暂缓：当前用户场景是顺序依赖，并行收益小、恢复复杂度高。

## 不照搬的部分

- **每个助手一套邮箱 / 电话 / 钱包（Cue）**：与 AGENTS.md 的边界冲突——Bot 创建不自动授予工具，外部写入要稳定幂等键和回执，付款属于不做的范围。Cue 用户“发件人不是我”的困惑也说明这会让人分不清谁在代表谁。
- **模型内部的多 Agent 辩论（Grok 4.20 Multi-Agent）**：费用是普通请求的数十倍，且不可控、不可审计，不适合按请求数记账的预算模型。
- **常驻子 Agent 自行决定何时汇报（Muse）**：会让子任务在用户不知情时持续消耗预算；Dailybot 先保持“每次交办有明确结束”，等异步交办有停止与预算控制再考虑。
