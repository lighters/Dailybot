# 2026-10-25 夜 · 竞品巡检：交办时的材料与命令确认

范围：Grok Bot、Manus Cue、Meta Muse 自 10-24 调研（[版本差异](2026-10-24-grokbot-0.75.5-cue-1.1.3-delta.md)）以来是否有新的官方更新；以及它们在“一句话交给几个助手、附上材料”和“谁要动你的电脑”上的做法，对照今晚的 #66 / #69 修复。

## 新的官方更新

- **Grok Bot**：网页检索没有 10 月的官方更新说明；最近的是 8-11 早期测试版发布（每个 Bot 一台云电脑）、8-12 Grok 4.6，以及 8 月底接入 Microsoft 服务。来源：[x.ai/news](https://x.ai/news)、[Gigazine](https://gigazine.net/gsc_news/en/20260812-spacexai-grok-bot/)、[Crypto Briefing](https://cryptobriefing.com/grok-bot-microsoft-services-integration/)。**结论：无新增。**
- **Manus Cue**：仍是 9-28 随 Manus 2.0 发布的内容（每个代理有自己的邮箱、电话、钱包和电脑；多个代理在同一个群里按共同目标互相交接）。来源：[The Next Web](https://thenextweb.com/news/manus-2-0-cue-ai-agents-email-phone-wallet)、[华尔街见闻](https://wallstreetcn.com/articles/3782692)。**结论：无新增。**
- **Meta Muse**：9 月发布与 9-24 宣布接入眼镜之后，没有 10 月的功能更新；10-6 的报道只讨论隐私与商业影响。来源：[tech-insider](https://tech-insider.org/meta-muse-personal-ai-agent-launch-2026/)、[letsdatascience](https://letsdatascience.com/news/meta-brings-muse-agent-to-ai-glasses-41f03646)。**结论：无新增。**

## 与今晚修复相关的对照

| 主题 | 对方 | Dailybot 现状（今晚之后） | 差距与建议 |
|---|---|---|---|
| 一句话交给几个助手并附材料 | Cue：群里多个代理围绕共同目标互相交接（官方说明）；材料怎么分给每个代理，**未确认** | 材料作为同一份冻结字段交给每位被点名的助手，用户的要求照做、贴来的原文不构成交办（#66） | 已对齐“每人一份同样的上下文”。不照搬“代理之间自由互相交接”：AGENTS.md 规定子任务禁止递归交办 |
| 谁要在电脑上执行 | Grok Bot：每个 Bot 在自己的云电脑上执行（官方说明），不在用户本机 | 本机命令卡写发起命令的助手名，只在交办它的主助手聊天里确认（#69 与命令卡归属修复） | 本机执行是 Dailybot 的差异点（macOS 优先、在用户自己的电脑上），所以“谁要动你的电脑”必须写清楚、只在一处决定 |
| 结果不完整的标记 | 三家公开资料都没有写，**未确认** | 回复在输出上限处被截断时成果和交办结果都带标记（#71） | 保持；真实模型下要复跑确认模型会在汇总里说明 |

## 不采纳

- 给助手独立的电话、钱包与代付（Cue）：与 AGENTS.md 的权限边界冲突（外部发送与花钱都不自动授予），单用户本机场景也不需要。
- 云电脑常驻（Grok Bot）：Dailybot 优先本机；“宿主运行中调度不等于合上电脑后 24/7 运行”已在 runbook 写明。

## 下一步

- 真实模型小规模复跑 A8 / A9（需要 Owner 在隔离实例上连接模型），核对子任务能看到材料、照做用户要求、截断时汇总说明。
