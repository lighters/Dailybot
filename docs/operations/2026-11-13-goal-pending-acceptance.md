# 目标中的待回答事实与三期交付链

日期：2026-11-13，第十二轮。文档基线为 main104 `92b3ace101080c4bbfb10a2dbd4f74b601beb6e1`。
生产者独立分支基线是 main102 `3a1429c9`；只合四源局部增量，不能复制整份 GoalsPanel 或覆盖前轮内容。
**main104 组合通过完整检查（299 文件、3350 项）与八项真实浏览器专项；源码与补充状态反例均经独立审阅。**
只提交和合入源码；未安装、未发布客户端。

## 用户可观察的修复

原目标最近运行可能只写“文档修订 · 已完成”，而该轮真实提问卡仍在等用户决定。
现在只在确切归属的原 Task 确实持有有效 pending 卡时展示原卡标题与问题：执行已完成时写“等你回答”；失败或仍在运行时保留真实执行状态，并追加“等你回答”。
“查看记录”仍回到该 Task 的原消息和原卡，回答或暂不回答在原聊天完成；没有第二入口或面板内新操作。

Task 的 succeeded 仍是实际执行结果，不被改写成失败或等待；提问轮不冒充新的成果交付，目标也不会自动完成。
目标、计划时间与暂停屏障、任务冻结归属、saved/published 成果条件及原版本链沿用前轮合同。

## 响应与可信边界

`GoalProgressRun.pendingQuestion?` 是只读、可选 DTO：仅含 `questionId`、`title`、`prompts`。
原 Task 的 questionId 与卡的 id/taskId/botId/groupId 必须全部一致，并复用 QuestionService 原有效性判断；
已回答、暂不回答、过期、取消或撤回的卡不显示，缺失旧卡不猜测。同助手无关问题、计划改归属后的历史问题不能串入新目标。
没有返回答案、选择项、原始回复或其他私有字段；归档助手仍受原 HTTP 访问检查保护。

QuestionService 只提取等价纯 helper，不改原提问/回答/失效语义。`question.updated` 加入原有读取订阅，
原轮询、重置、读取顺序、失败撤下旧数据和查看记录按钮 DOM/焦点合同不变。
没有 API 写协议、存储、调度、模型、预算、权限或第二套 agent loop 变更；其他待处理卡型不在本轮范围。

## 先红后绿及独立证据

| 层次 | 已验证事实 | 边界 |
|---|---|---|
| 原始生产红灯 | 六段纵向协议已成立，三个宽度的目标行却只说“已完成”，原卡实际 pending | `dailybot-goal-journey-actual3-ugbChG`；三个显示缺口保留 |
| API 与回归 | 15 个新增 HTTP 边界、13 个冻结归属及 23 个原 user/group questions，共 51 项独立通过 | 隔离目录；含不匹配指针、撤回/取消/旧卡、重归属及归档访问 |
| StrictMode | 长标题/URL 三宽、原 taskId 回记录、读取失败恢复和同一焦点按钮均通过 | 合成 DTO/事件夹具，仅作组件证据 |
| SSE 专项 | 先进入 connected 的 30 秒轮询，再要求 question.updated 在 5 秒内更新 | 不靠 1 秒断线轮询掩盖缺失订阅 |
| 真实产品纵向链 | 三期独立成果 root、第 2 期 v1→v2、503→原卡→回答继续、结束后不再准入与同请求重放，全 6 段通过 | 真应用/HTTP/工具/预算/持久成果；不是 Vite 业务替代物 |
| 工程与主干 | producer 自有完整 check 299 文件/3348 测试、类型与构建通过 | 历史 producer 结果；root 最终 299/3350 见下文 |

独立纵向流程从真实服务只准备 Bot、资料 v1、Goal 和一个未来计划，**不种 Task、成功结果或提问卡**。
从原计划 UI 实际准入三期；用户显式保存第 1、2、3 期。更新 Library 和固定合成来源后检查新旧正文、资料快照不混用。
第 2 期明确改稿遇到来源 HTTP503，由实际 web_fetch 记录失败，再由实际 ask_user 产生原卡。
在原卡回答后形成第 2 期 v2；它是一份修订，不冒充第 4 期。五个 Task 均冻结在原目标，最终由用户确认结束。

调用记录为 16 次本地 `faux-goal-journey` provider 调用，产品账本 `modelRequests=16/liveRequests=16`。
**live16 是本地 Faux 走实际工具路径的账本口径，真实模型、付费模型和真实第三方调用均为 0。**
固定 `.invalid` 来源仅向该隔离宿主 loopback 请求，无真实账号、业务资料或公网来源验收。

独立证据：

- `/tmp/dailybot-goal-pending-independent-review.json`：四源哈希、代码边界、51 项、三宽与实际纵向审阅结论。
- `/tmp/dailybot-goal-pending-independent-unit.log` 与 `/tmp/dailybot-goal-pending-independent-questions.log`：28+23 项。
- `/tmp/dailybot-goal-pending-ui-independent/goal-pending-ui.json`：4 项 StrictMode 组件检查。
- 系统临时目录 `dailybot-goal-journey-independent.wA1rTK/goal-journey-e2e.json`：独立 6 段、5 Task、16 次本地 Faux 调用；
  `gaps=[]/errors=[]`，自有 4569 端口已关闭。
- producer `/tmp/dailybot-goal-pending-handoff.json`：四源冻结哈希、完整命令、红绿与只读收尾数据库核对。
  原始数据保留五个 Task 的 user/assistant 消息、settled Outbox、answered 卡、三份 v1 与一份 v2；不写库伪造。

本人已看独立同内容 1280/1920/375 的待回答目标行和手机长 URL：没有两个控件去同一处，
“查看记录”名称与原消息去处一致，沿用原小字、面板和按钮样式。375 是浏览器视口，不是实体手机或读屏验收。

## 兼容、备份与回滚

新增字段按读取实时计算，不写 Task、Question 或 Goal，不新增表、迁移、回填或迁移失败路径。
旧客户端忽略可选字段；新客户端读取没有该字段的旧响应时仍显示实际 Task 状态，不猜测待回答事实。
原卡、回答、消息、冻结归属和成果版本链格式不变。

本轮无需转换数据。若按正常运维流程切换构建，沿用 runbook 的停宿主与完整数据目录备份流程，
不在线复制单个 SQLite/WAL 文件、不绕过独占锁，也不为展示状态手工改数据库。
回退到前一构建即可撤回本轮 DTO/显示；已存在的原卡、回答、成果和版本链保留，不需要还原或重放已保存操作。

没有新增运行时/持久写边界，因此本轮不新增 SIGKILL 演练；纵向链证明结束与幂等重放，
不能替代既有恢复演练，也不能证明合盖运行、云端 24/7 或完整 R7-01 已完成。

## main104 最终组合与证据

- `pnpm check --base 92b3ace101080c4bbfb10a2dbd4f74b601beb6e1`：299 文件、3350 项、规则/类型/构建全部通过。
- 最终八专项：goal-journey、goal-pending-ui、goal-progress、goal-hold、goal-plan-status、error-host、IA、sweep 全通过。
- 主流程六段、5 Task、16 次本地 Faux 调用；只读数据库核对为 5 succeeded Task、5 settled Outbox、1 answered 卡、3 资料版本与 4 成果。
- 补充发现 pending 标签曾遮住 failed/running，先留下真 HTTP/组件红灯，再增加 2 API 测试与 2 StrictMode 案例。
  最终 API17、Strict6 独立复验通过；原有 15 API/4 Strict 场景保留。
- 最终 GoalsPanel SHA256 `7a8075adb4e96896fa31e1764a8e34d87400a46eb9a229c437894f6e7d1007b4`。
  其他三源与生产者冻结包一致；App/CSS/权限和任务准入实现均未改变。
- 协调者亲自查看真实宿主 1280/1920/375 待回答图，以及 failed/running 两张 375 图。
  无重复入口，“查看记录”回原消息，沿用同一面板、文字、图标和按钮样式。

[可访问证据](../../outputs/goal-pending-20261113/verification.json)汇总八专项、独立审阅和只读核对；
该目录包含三宽真实宿主与两张明确标为组件夹具的状态图。日志位于 `/tmp/dailybot-goal-pending-integrated-status-check.log`
及 `/tmp/dailybot-goal-pending-integrated-e2e.log`。不提交数据库、完整聊天导出或真实资料。

[实施计划](../plans/2026-11-13-goal-journey-acceptance.md)。本轮模拟提供产品实现证据，仍不等于真实账号、真实业务晨报或完整 R7-01 验收。
