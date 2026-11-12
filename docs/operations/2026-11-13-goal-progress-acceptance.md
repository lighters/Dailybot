# 目标归属与最近运行验收

日期：2026-11-13。基线：第一、二轮已合入的main `a5dfc40c`。本轮是R7-01的一个可验收切片，不是完整持续工作闭环。

## 用户行为与合同

- Task准入在原`store.once`事务、guard后冻结`goalAssignment={goalId,revision}`。
  新定时、手动、邮件运行只使用当前同助手active目标关联；`goalContext`提示材料不等于工作归属。
- 重放与恢复留在原任务；明确改稿、重发、回答和补回复保留原归属；材料/只读引用/新计划不能继承旧目标。
  暂停目标下显式接管计划的新运行没有归属；旧记录无字段不回填。修改计划关联不改历史。
- 只读progress接口返回最近10次精确归属及明确保存/发布成果的最小投影，排除撤回、补回复和模拟重答。
  不返回任务正文、邮件、原始错误、路径或凭据。归档助手返回409。
- 原目标子页显示状态、时间、冻结目标版本、模拟标记和唯一“查看记录”；复用原聊天定位。
  任务完成不自动完成目标，不显示百分比。读取恢复不残留旧告警；操作错误不被其他读取清空。

## 实现与红绿证据

核心先红灯：`/tmp/dailybot-goal-assignment-red.log`，归属缺失/API404等4处失败。
源码专项最终8文件119项通过（`/tmp/dailybot-goal-assignment-core-final.log`）。
SIGKILL在定时准入、手动提交、投影前、邮件读取后与邮件准入后覆盖恢复；重启后换关联仍保留原任务归属，
新任务归新目标，用户消息/Outbox/游标不重复。

UI真实组件先复现缺少最近运行；独审再次发现同目标revision刷新成功后旧计划读取错误残留。
后者先红后绿：`/tmp/dailybot-goal-progress-plan-error-red`与`/tmp/dailybot-goal-progress-plan-error-green`。
最终组件7场景通过，包含事件、reset、断线、迟到成功/失败、同目标计划读取恢复及操作错误保留。
生产dist首次组合还抓到一次焦点回归：关联计划后，revision重读先清空列表，卸载了仍在操作的开关。
原`e2e-goals`保持不变，明确报告`focusAfterLink=''`而非`switch`。随后只在切换目标时清空计划，
同目标成功刷新保留DOM；读失败撤下旧事实。独立probe确认同一元素仍connected且active role=switch，
原计划错误恢复probe与全部组件场景再次通过。未放宽原焦点断言。
组件夹具与源码宿主证据不代替下面的最终生产dist验收。

## 最终组合验收

最终集成树在`a5dfc40c`应用全部核心/UI改动，只手工合并runner的双方recipe，未丢第二轮暂停守卫。
`pnpm check --base a5dfc40c`最终通过：296文件、3308测试；代码规则、typecheck、服务端/Web与Electron构建通过。
日志`/tmp/dailybot-goal-progress-integrated-check2.log`。无新生产改动后不重复完整测试。

受管Chromium、独立临时数据目录、生产`dist/server`与`dist/web`，最终各专项全部退出0：

| 脚本 | 证据目录（系统临时根下） |
|---|---|
| goal-progress | `dailybot-e2e-UEfqJW/out`，9检查无错误，成功/失败准确焦点与可见位置 |
| goal-progress-ui | `dailybot-e2e-iXvjbx/out`，7组真实组件竞态/错误恢复 |
| goals | `dailybot-e2e-dgZ4nT/out`，原焦点断言保持，`focusAfterLink=switch` |
| goal-hold | `dailybot-e2e-fyssLR/out`，暂停/继续与原任务唯一性 |
| pages | `dailybot-e2e-oxleCG/out`，Page发布、修订与只读边界 |
| IA | `dailybot-e2e-Ua9DW0/out`，三宽入口清单 |
| sweep | `dailybot-e2e-stEH4F/out`，78记录，无横滚、过小文字、可见文件框或控制台错误 |

最终命令：通过`pw-local --project /tmp/dailybot-goal-progress-integrated-20261112 node --import tsx scripts/e2e/run.mts`
依次运行上述七脚本并`--keep`，端口4531；不设系统Chrome或访问日常浏览器配置。
完整最终日志`/tmp/dailybot-goal-progress-integrated-final-e2e.log`。

[专项JSON](../../outputs/goal-progress-20261113/goal-progress-e2e.json) ·
[组件JSON](../../outputs/goal-progress-20261113/goal-progress-ui.json) ·
[既有目标回归](../../outputs/goal-progress-20261113/goals-e2e.json) ·
[1280整屏](../../outputs/goal-progress-20261113/goal-progress-1280.png) ·
[1920整屏](../../outputs/goal-progress-20261113/goal-progress-1920.png) ·
[375整屏](../../outputs/goal-progress-20261113/goal-progress-375.png) ·
[375未知历史](../../outputs/goal-progress-20261113/goal-progress-empty-375.png)。均为审查过的合成材料。

协调者亲看同四条记录、三宽最终整屏：没有两个控件通往同一去处；“查看记录”确实定位原聊天；
原目标面板与按钮语言一致，没有新面板/页签或第二套样式。手机正常换行且按钮未断字。
核心与UI各由未参与该部分实现的代理独立只读审阅；核心另用10组合探针及SIGKILL复核，
UI独立复现并关闭计划旧错误及焦点缺陷。最终焦点probe保留同一DOM、仍connected、active role=switch。
审阅没有用组件夹具冒充生产宿主或真实模型验收。

## 兼容、备份与回滚

只新增可选Task JSON字段与只读端点，没有新表、依赖或数据库迁移，旧记录不重写。
按runbook停宿主后复制完整数据目录再升级。回滚代码不删除字段或历史；旧宿主忽略字段，计划保持已有状态。
新客户端连旧宿主会显示读取错误，不用关联猜历史。没有修改模型、请求预算、连接器权限或用户数据。
原工作区的41个未提交文件保持原样；没有借用其他应用凭据、启动付费模型、发布或安装客户端。
