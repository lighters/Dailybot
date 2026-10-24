# Pi Durable 集成取舍与待验证限制

建立：2026-10-23；复核：2026-10-24。保留原文件名以兼容引用。
核对 Dailybot main 07c028f 与锁定的 Pi Durable / Pi AI / Chord 1.1.0；没有升级框架或运行第三方应用。

本表区分“当前产品实现”“框架已提供的机制”和“尚待验证的适配”。
原稿称框架没有压缩钩子、持久等待或后台子任务，证据不足：锁定包 README 已说明 beforeCompact、
Child Tasks 的 waiting 状态和后台子代理示例。不能将 Dailybot 尚未采用这些机制写成 Pi 不具备能力。

## 已核对的集成取舍

| 项 | 当前 Dailybot 做法与依据 | 框架能力与真实取舍 | 后续验证 |
| --- | --- | --- | --- |
| P1 上下文与压缩 | pi-adapter.ts 显式关闭自动 compaction，每任务创建 ownerless Conversation；TaskService 装配历史与冻结资料；SummaryService 默认关闭、按设置生成滚动摘要。 | 产品选择保留自己拥有的快照/预算语义。Pi 1.1.0 已有可配置压缩、beforeCompact 与原始历史保留，不能说没有关闭选项或扩展点。 | 如有真实长任务问题，验证压缩请求如何进入产品预算和冻结边界，再决定是否适配；不预设新摘要循环。 |
| P2 候选与恢复 | 适配器在流开始前最多尝试 3 个冻结候选，每次计入 RequestBudget；流中断与保存结果有独立路径。 | 产品账本和自动选型策略属于 Dailybot。Pi 有执行恢复，不代表已经符合这份产品预算合同，也不能笼统断言它必然重放所有中断。 | 用故障和重启实验确认具体执行边界，保留原请求身份、次数与成功结果投影。 |
| P3 工具授权 | tools/registry.ts 按副作用、来源和能力筛选工具，再由适配器注册。 | 这是产品信任边界；框架接纳工具 schema 不自动授予某个 Bot 的资源或写权限。 | 继续复用注册表和 ConnectorService；新增框架元数据也只能映射，不能取代产品授权。 |
| P4 交办等待 | delegate_to_bot 工具内 waitForSettled 等子任务，现有顺序、共享预算与取消保持。 | 当前适配器仍占用父任务执行上下文；Pi 1.1.0 有持久 child-task waiting、所有权与后台报告示例。未接入不等于框架不能挂起。 | R3-01 先评估这些原语能否直接适配预算、结果和取消，不再造第二套调度器。 |
| P5 提问续作 | ask_user 生成卡并结束该轮，回答按产品重做输入合同继续。 | 这是当前产品流程，不是已证实的框架硬限制。Pi 的任务等待不自动等于用户卡、撤回、输入冻结都已实现。 | 如需原轮暂停，先验证授权、取消、附件快照和强杀恢复；没有实验前不宣称做不到或已支持。 |

## 证据入口

- [适配器](../../src/runtime/pi-adapter.ts)、[任务准入与历史](../../src/tasks/service.ts)、
  [滚动摘要](../../src/bots/summary.ts)、[工具注册](../../src/tools/registry.ts)。
- 本机锁定包 @earendil-works/pi-durable@1.1.0 的 README：
  Compaction、Child Tasks、Subagents、Settings；并核对其 dist/index.d.ts 导出 CompactionTask。
  [Pi 上游仓库](https://github.com/earendil-works/pi/tree/main/packages/durable)为项目入口，
  其移动 main 不作为本次锁定版本的替代证据。
- [DeepSeek Bot 分析](../research/2026-10-23-deepseek-bot.md)提供比较思路，不证明 Pi 的能力边界。

## 维护方式

新增条目写明固定版本、产品代码位置、已观察现象及可复现限制。
只有已验证的框架缺陷才能标“框架限制”；适配尚未完成标“待验证”，实现更新保留历史。
RuntimePort、Faux、独占宿主锁、模型路由和免费网关都是产品设计，不列为框架缺陷。
