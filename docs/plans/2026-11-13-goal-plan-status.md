# 目标计划时间与阻塞摘要

基线：main `d40806f3`加只读App `e0886c52`。只改GoalsPanel、语义测试与专用E2E；
App交`/tmp/dailybot-goal-plan-status-adapter.patch`两处极小adapter，由root集成，不包含第五/六轮完整App变更。
无新入口/按钮/面板/样式/API/runtime/DB/模型；不新增调度或计划运行操作。

## 字段与语义

GoalPlan保留id/name/paused，增optional nextRunAt/lastError/pausedByGoal/trigger/until/
mailStatus.checkedAt/lastPollError/resetAt，直接来自现有details.routines；不引schedule/lastTask。

- 有效未来nextRunAt显示下次计划时间，过去只显示原定时间；无/非法日期显示尚无下一次计划时间。
  不前端重算next，不用until/过去时间判过期、完成或失败；截止日期只展示事实。
- paused才显示暂停原因。未暂停的lastError统一冠计划上次记录，含旧预算/失败/仍运行文案，不当当前阻塞。
- 随目标暂停须当前关联、当前goal已暂停且pausedByGoal匹配。没能随目标恢复也须当前marker+held id；失效marker不猜。
  目标paused而关联计划未暂停只说“此计划未暂停”；不从状态推断用户做过恢复动作，不承诺新归属或取消已准入任务。
- 邮件只显示触发与已有检查/文件夹重建记录，不算固定下一次检查；缺记录不说连接正常。
- 保留他目标owner、未关联提示、开关、确认和焦点行为。失败时撤执行摘要，保留已知行/owner及开关DOM，原位置显示读取错误。
  恢复只清planError，不清关联操作错误。正在运行继续看既有最近运行，不凭lastTaskId推断。

读取按goal访问生命周期+序号接受，routine.updated/reset、连接30s/断线1s沿现有模式刷新；
有效刷新不先撤行，旧成功/错误不覆盖新访问或新快照。没有HTTP写请求因读取重发。
计划快照和读取错误同时绑定goalId/botId/revision。目标revision改变的首个render即撤旧执行摘要，
保留同目标行/开关/独立owner；对应快照未接受时复用caption“正在更新计划状态…”，不能拿旧plans配新goal推因果。
同时按goal.updated携带的真实goalId/revision记录水位；新details先回、goal列表仍旧时也撤摘要。
本页act/link在途撤摘要，已知成功按现行API合同至少等原revision+1；失败不猜版本、不回滚已知事实，原错误可见。
事件缺失时只陈述已读状态，不能编造恢复意图；未暂停lastError仍只标历史。
目标操作的本地反馈另按逻辑访问代次隔离：打开/返回/切换同步推进，ABA也为新访问。
旧act/link的成功/错误不再清新访问确认态、抢焦点或串告警；已提交API与对应Goal成功版本水位仍保留。
Goal revision变化不视为离开，当前访问正常200/409仍按原合同反馈。

## 证据

- 实际GoalsPanel组件UI先红：`/tmp/dailybot-goal-plan-status-red.log`，收到nextRunAt但无时间摘要。
- owner保留边界另红：`/tmp/dailybot-goal-plan-status-owner-red.log`，读失败不得隐藏独立已知owner。
- 组件最终：`/tmp/dailybot-goal-plan-status-ui-final.log`和同名目录，7项行为检查全绿；
  真实React/样式与合成read DTO/events，覆盖焦点、读失败/恢复、ABA、同visit旧成功/错误及独立操作错误。
- 真实产品HTTP：`/tmp/dailybot-goal-plan-status-http.log`，`/tmp/dailybot-goal-plan-status-http-WDRVPs/out`；
  details.routines持久nextRunAt、routine事件更新、焦点、真实目标暂停与marker一致，Tasks=0，无模型/邮箱调用。
- 真实revision pending独审红灯已固化：`/tmp/dailybot-goal-plan-status-revision-red.log`、
  `/tmp/dailybot-goal-plan-status-revision-red-TVv8QV/out`；暂停已持久但details未回时误拼旧计划为单独恢复。
  修复绿灯`/tmp/dailybot-goal-plan-status-revision-green.log`、`/tmp/dailybot-goal-plan-status-revision-green-KAc2Od/out`，
  pending只保留行/开关，读回后才显示随目标暂停。最终组件`/tmp/dailybot-goal-plan-status-ui-revision-all`共11项绿，
  追加pause/resume/link/unlink新revision pending时撤摘要并保留DOM/关联焦点；原ABA与同访问次序同时通过。
- 反向跨资源排序自有真实HTTP红灯：`/tmp/dailybot-goal-plan-status-reverse-red.log`，
  `T/dailybot-goal-plan-producer-7uHcuY/out`；同页/第二独立客户端继续目标时，新details误配旧goal。
  最终绿灯`/tmp/dailybot-goal-plan-status-watermark-http-all.log`，`T/dailybot-goal-plan-producer-oRpEHh/out`：
  正向暂停、同页/外部继续两顺序及POST已持久但回执丢失全部通过，后者只发一次POST，Tasks=0。
  最终组件`/tmp/dailybot-goal-plan-status-ui-watermark-all`共13项绿，补真实事件版本水位和无事件已知ACK屏障。
- 业务回执跨访问独审红灯固化：`/tmp/dailybot-goal-action-feedback-red/report.json`，9case里6个实证红、3个当前访问对照绿。
  访问反馈守卫后`/tmp/dailybot-goal-action-feedback-green/report.json`九项全绿；真实200/409来自UI和第二context的真实版本冲突，
  每次原POST仍1、Tasks=0；含ABA、旧错误、焦点、新结束确认态与当前访问正常成功/失败。
  原13组件与真实HTTP复验：`/tmp/dailybot-goal-plan-status-ui-feedback`、`/tmp/dailybot-goal-plan-status-feedback-http.log`。
- `pnpm typecheck`、`pnpm build`、代码规则通过；语义8项+navigation/goal-refresh/task-outcome共51项通过。
  源码最终hash与最终HTTP复验目录见handoff；root负责完整check、IA/sweep、独审与组合发布。

E2E recipe：e2e-goal-plan-status.mjs用goal-plan-status-host.mts、noSeed/outOnly；
e2e-goal-plan-status-ui.mjs selfHosted/noSeed/outOnly；
e2e-goal-action-feedback.mjs同为selfHosted/noSeed/outOnly，自建goal-action-feedback-host.mts。
只使用隔离临时数据与managed Chromium。
未提交、推送或部署；未改root/soak树。新增计划索引/排期验收说明由root组合补齐。

已本人查看最终真实HTTP时间态1280/1920/375及暂停态375整屏：没有两个控件去同一个地方，名字与去处一致，
没有新增一套面板/按钮样式。手机计划行实际已滚入视口，时间/暂停原因与既有开关均可读。
