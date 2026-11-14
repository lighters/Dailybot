# E2E技术债第三批：状态投影与未合入缺陷

日期2026-11-14，基线 `45d3a38b3fe3ed5a8df600878015e3213953395a`。Rex派两路agy，主控集成/验证。
交付仅测试脚本、种子、runner与文档；生产src/web/desktop无改动，没有发布、安装、模型账号或预算修改。

## 已完成

- [连续失败暂停/预算等待显示](2026-11-14-e2e-routine-failure-state.md)：旧脚本实际strict locator失败；
  唯一计划行、三Task归属、paused/revision/lastTaskId、页面开关/原因及浏览无副作用均核对。
- [交办未开始队列](2026-11-14-e2e-delegation-queue-state.md)：旧脚本原本通过；
  新增精确父子Task与三人顺序、后两人零任务/消息、唯一卡片与真实成果文本、浏览后身份集合不变断言。
- 两项通过各自`noSeed + 专用seed`接入runner，登记从85/118到87/118，剩余31项含下方阻断的计划历史。
- 两种子realpath限制OS临时目录，失败也finally关闭。六个越界/根目录/软链负例退出2且写入前拒绝。

合成边界：失败任务经真实准入后手工finish，真实tick触发暂停；预算等待lastError是手工夹具；
交办是admit第一子任务再手工finish父/子。它们验证状态投影与归属，不冒称真实模型失败、预算耗尽或模型总结成功。

## 实测与审阅

| 项目 | 结果 |
| --- | --- |
| 旧三脚本加临时recipe | 历史=1、失败计划=1、交办队列=0 |
| 更新状态两专项 | 三宽1280/1920/375，均退出0 |
| UI负例 | waiting页面状态改paused；子任务成果改错误文本：均退出1，注入已恢复 |
| 种子安全负例 | 两seed × 目录外/软链逃逸/tmp根共6项exit2，无数据库写入 |
| `TMPDIR=/tmp pnpm check --base 45d3a38b` | 304文件/3383测试、类型及server/Web/desktop构建通过 |
| 组合回归 | failures、queue、run-now、routine-delete、multi-delegation、IA共6项退出0 |
| 独立只读复审 | 最终Approve状态两项，确认生产无改、history未削弱断言；审阅者未自行重跑 |

本人已查看两场景六张三宽截图，真实产品显示与API状态相同；本轮没有视觉方向改动。
本机证据 `Dailybot-e2e-debt-20261114-1445/evidence/`：baseline-results.json、states-final.log、check.log、
combined-regression.log、negative-results.json、seed-guard-results.json、review.log、review-final.log。
没有运行全部87项E2E，不能称全套通过；完整运行数据不提交。

## 计划历史明确未通过：Issue #130

旧脚本点计划名后未打开历史；改为精确计划按钮后，1280/1920可验证3次实际手动Task、排序、无重复及其他计划隔离。
375px查看历史时面板关闭，但focus留在无id的BUTTON而非目标消息，重复两次复现。
主控与独审定位到 `App.openTask` 同步关闭面板/聚焦时，手机conversation仍visibility:hidden；
随后SidePanel清理把焦点还给顶栏。`openGroupTask`同模式也需评估，不能通过移除焦点断言规避。

已建[#130](https://github.com/lighters/Dailybot/issues/130)；失败脚本和诊断完整保留在
`/Users/example/Projects/Dailybot-e2e-debt-20261114-1445/history/`，分支 `test/e2e-routine-history-20261114`，
另有 `evidence/history-failing.patch`。本次integration恢复原history脚本且不登记它，生产缺陷未冒称修复。
下一步先单独修复当前访问绑定的关闭后消息聚焦，需失败用例回归、三宽/IA/sweep与独审；不得顺便改导航。

不触碰此前隔离的onboarding和导航改版；无需schema迁移，revert各测试提交即可回滚。
