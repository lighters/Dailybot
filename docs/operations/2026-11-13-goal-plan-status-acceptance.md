# 目标计划时间与阻塞摘要验收

日期：2026-11-13。隔离实现、最终独立复验与协调者主干组合验收均已完成；本轮只交付源代码，不安装或发布客户端。
实现验证基线为main `d40806f3`加第五轮App `e0886c52`；拟组合基线为PR #101后的main
`bafdde8c06b865642d23d7bc6a0792b4bcd90375`。只叠本轮Panel与两hunk adapter，不覆盖前六轮App或文档。
GoalsPanel冻结源码SHA256为`02f761dfb63308682bf8121b914206bedfb45d8827b471a06b9c95d30f16c80e`。
这是R7-01原目标子页的一个显示切片，不表示完整目标进展或持续工作闭环通过。

## 用户可见行为

目标详情原有计划行增加一行可核对摘要，沿用原small与warning样式，没有新入口、按钮、页签或面板。
时间来自现有`GET /api/bots/:id/details`的`routines`：

- 有效未来`nextRunAt`写“下次计划时间”，过去写“原定时间”；缺失或非法值写“尚无下一次计划时间”。
  不在客户端计算下一次运行，不因`until`或过去时间宣称结束、失败或完成；截止日期仅陈述记录。
- 暂停计划显示暂停原因；未暂停的`lastError`统一标“计划上次记录”，不能把旧预算、失败或等待记录当作当前仍阻塞。
- “随目标暂停”要求当前关联、暂停目标和匹配的`pausedByGoal`；恢复未成还要求当前marker与held记录。
  目标暂停而计划未暂停仅写“此计划未暂停”，不从两个状态推断用户做过恢复操作。
- 邮件仅显示触发方式和已有检查/文件夹重建/上次错误记录；没有固定下次检查时间，缺记录不等于邮箱正常。
- 他目标owner、未关联提示、原关联开关与目标操作保持。任务是否运行仍看“最近运行”，不凭`lastTaskId`推断。

## 读取一致性

同一访问的读取按接受序号排序；切换目标、A→B→A与StrictMode旧访问不接受迟到成功或错误。
计划快照和错误按目标id、助手id与目标revision归属；新目标版本尚未有对应计划读取时，
仅撤执行摘要并显示“正在更新计划状态…”，保留原行、开关DOM和键盘焦点。

跨资源相反返回顺序也要隔离：`goal.updated`携带的真实goalId/revision成为已知水位，
目标props尚未追上时不能用新计划拼旧目标。原有act/link成功均提交原revision+1，
本页动作在途撤摘要，已知成功至少等对应版本；未知或失败回执不猜版本、不回滚已知事实。
事件缺失时也不编造“已单独恢复”等意图。

补充实证发现旧目标act/link回执会在离开或ABA后串入错误、抢焦点或清除新确认态。
本地反馈现在按打开/返回/切换同步推进的逻辑访问代次接受；同目标revision变化不算离开，
当前访问200/409仍正常反馈。已提交API继续，已知成功版本水位仍记在原Goal，finally只收自己的pending对象。

routine.updated与reset刷新当前计划；连接时30秒、断线时1秒轮询，隐藏页面不主动轮询。
有效读取失败撤下旧时间/原因，原位置显示错误；恢复只清读取域错误，保留目标操作错误。
无读取失败导致HTTP写请求重发，没有修改API、调度、请求身份、模型、预算、权限或数据结构。

## 红绿与隔离验证

| 证据 | 已观察结果 |
|---|---|
| 初始真实组件UI | 收到持久nextRunAt却没有时间摘要，先红后绿 |
| owner读取失败边界 | 错误时撤执行摘要，独立已知owner仍可见，先红后绿 |
| 暂停已持久、details仍pending | 旧active计划不能误配新paused目标；先红后绿 |
| 本页/第二客户端继续，goals仍pending | 新active计划不能误配旧paused目标；两种真实HTTP红灯均转绿 |
| 已持久POST丢回执 | 目标与计划按读回事实恢复，无第二POST，Tasks=0 |
| 旧动作回执反馈 | 六项实证先红；补修后连同三个当前访问200/409对照共9项绿，Tasks=0、每个原POST=1 |
| React.StrictMode组件 | 13项通过，含焦点、ABA、旧成功/错误、独立错误、revision与事件水位、无事件已知ACK |
| 相关逻辑/入口测试 | goal-plan-status、goal-refresh、task-outcome、navigation共51项通过 |
| 生产源码检查 | typecheck、build、规则、diff检查通过，只构建隔离实现树 |

生产HTTP脚本使用真实应用、临时合成数据与受管Chromium，读取用真实响应延迟，不伪造持久成功。
组件脚本是实际GoalsPanel加合成API/events，明确标记mockApi，不代替生产HTTP证据。
没有真实模型、邮箱网络、用户数据或客户宿主访问；没有运行时/存储改动，不将本轮浏览器测试称为SIGKILL恢复证明。

源证据：`/tmp/dailybot-goal-plan-status-reverse-red.log`、
`/tmp/dailybot-goal-plan-status-watermark-http-all.log`、`/tmp/dailybot-goal-plan-status-ui-final-frozen.log`、
`/tmp/dailybot-goal-plan-status-feedback-tests.log`、`/tmp/dailybot-goal-plan-status-feedback-build.log`。
旧反馈红/绿报告为`/tmp/dailybot-goal-action-feedback-red/report.json`与`/tmp/dailybot-goal-action-feedback-final/report.json`。
完整文件/hash/临时输出目录见`/tmp/dailybot-goal-plan-status-handoff.json`；以上是本机临时证据，尚未收录持久outputs。

## 独立审阅与视觉

计划读取独审精确核对当时bd37源码及App两hunk adapter；反向移除adapter后逐字节等于原e088，未混入完整App改动。
未参与实现的代理独立复跑6组真实HTTP：正向暂停、本页继续、外部继续、外部goal事件缺失/迟到及完整产品脚本；
13组件行为与51相关测试也独立通过。独审没有重建dist，复用对应冻结源码的producer构建。
报告`/tmp/dailybot-goal-plan-status-independent-review.json`记录上述bd37范围通过。
随后追加的跨访问动作反馈02f补修已完成producer真HTTP红绿；最终独审重新通过9项回执、6组HTTP、13组件和51项相关测试。
最终报告为`/tmp/dailybot-goal-plan-status-independent-review-02f.json`。
协调者组合树的只读审阅也通过：逆adapter后App逐字节等于main101的9a1，保留global/send/context守卫。

实现者与独审分别逐张查看1280/1920/375的实际未来时间、暂停状态及组件截图：
没有两个控件去同一去处；名称与打开内容一致；同屏沿用一套既有面板/按钮样式。
手机计划行已实际滚入视口，时间、原因与关联开关可读。手机尺寸不代表实体手机或跨网络验收。

## 最终组合与兼容

组合基线main101 `bafdde8c06b865642d23d7bc6a0792b4bcd90375`，App为`935fff7a`，Panel为上文02f。
`pnpm check --base bafdde8c06b865642d23d7bc6a0792b4bcd90375`通过：298文件、3333测试、规则、类型和构建。
首轮受沙箱loopback限制的检查已终止；以上是允许临时HTTP监听后的完整重跑，不把环境失败隐去或当作产品失败。
日志为`/tmp/dailybot-goal-plan-integrated-check-network.log`。

协调者受管Chromium与生产dist的八项recipe全部退出0：goal-plan-status、goal-plan-status-ui、goal-action-feedback、
goals、goal-progress、goal-hold、ia、sweep。前三项分别记录6组HTTP、13组件、9项真实回执边界；组件证据没有冒充生产HTTP。
完整日志`/tmp/dailybot-goal-plan-integrated-e2e.log`，精简凭证与三宽同内容截图在
[outputs/goal-plan-status-20261113](../../outputs/goal-plan-status-20261113/integrated-summary.json)。
协调者已查看时间与暂停状态共六张整屏：新增行没有重复入口，名字与去处一致，沿用既有面板/按钮。
另发现原有负责人长名称被重复命名的跳转按钮挤成孤字换行，已列为单独布局核查，不把它写成全界面无缺陷。
不修改已知安装版本，不宣称完整R7-01、实体手机或真实模型验收通过。

旧的id/name/paused最小DTO仍可关联，缺可选时间时诚实显示暂无时间。没有新API、依赖、表、迁移或服务端状态。
升级备份与回滚沿用runbook：停止唯一宿主后复制完整数据目录。回滚Web代码恢复旧显示，不修改已有目标、计划或任务。
