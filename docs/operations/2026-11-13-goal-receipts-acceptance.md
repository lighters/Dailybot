# 目标操作可信回执验收

日期：2026-11-13。此稿只记录第八轮目标pause/resume/link/unlink的回执状态切片。
隔离实现、33项真实UI/HTTP业务状态、独立审阅和root组合验收已完成；本轮只交源代码，不安装或发布客户端。
四项375宽读取错误可见性仍未通过，单独列为第九轮待修，不从33项业务状态绿灯中抹去。

最终组合基线为main102 `3a1429c9d52f89d127531aa06aa51fe85af15df4`，保留第七轮02f Panel/861 adapter。
App增量基线SHA256为`9a1be3cb9b5cfb8c0d05ed1a85abc8c9a5bfcc21c1c0a21814df024692e093b7`，
隔离实现App为`5ff252c8b30df58de571b1d31db9f9a70ed1f4e08ff25b76481b1c4b93623d01`；
增量patch SHA256为`3520e9b9d4a35300a9488eeb96d7d2e994c529e758d8f99defab9e0c83a2f20b`。
只集成该增量，不能用producer完整App覆盖新主干或第七轮adapter。

## 用户问题与结果

用户在目标页点击暂停、继续或关联开关，POST200已保存新目标版本，随后列表GET慢或失败，界面却仍显示旧状态。
原24个场景都核到持久Goal已更新；问题是App丢弃可信POST回执，只等待列表读取来显示结果。

现在收到可信Goal成功回执后立即更新对应目标，写入前已发出的旧全局读取不能撤销该事实。
同目标已知更高revision优先，迟到的旧ACK不回退新状态；其他目标保留。
新鲜GET继续读取，慢或失败不把已保存状态说成保存失败，也不因读取重发POST。

目标动作的业务Promise在ACK后结束，后续global GET独立刷新，不再等待旧GET完成才清本地确认态或移动焦点。
保留原有POST结束时的busy释放；旧GET结束不能解除随后新POST的busy。
本轮未更改第七轮跨访问反馈守卫；两轮已在新主干组合验收。

真实409或没有可信回执时不调用成功投影，不凭“请求已发出”编造成功。
POST已保存但回执丢失仍可能由现有新鲜读取核对；没有自动重发，reload也不因此新开第二个写请求。
本轮不改变GoalCreate、其他mutation、API、调度、存储、请求身份、模型、预算或权限。

## 红绿与producer证据

| 范围 | 观察结果 |
|---|---|
| 24项正常ACK状态 | pause/resume/link/unlink ×1280/1920/375 ×GET pending/503，旧构建24红，修复后状态与持久Goal一致 |
| 六项反例 | 两类动作分别验证真实409、已存200丢回执、旧ACK遇更高已显示revision；不伪造成功/重复POST/回退新版本 |
| 三项后续操作 | 新结束确认态与焦点保留；后续pause/link POST已开始时，旧GET完成不释放其busy |
| 最终33项业务状态 | failures=[]、pageErrors=[]；没有模型请求或真实模型调用 |
| 工程检查 | producer typecheck/build/规则/diff检查通过；五文件68项相关测试通过，未将其称为独立复跑 |

初始红灯：`/tmp/dailybot-goal-receipt-red2.json`，对应`dailybot-goal-receipt-red2-Ap0APD/out`，30项中24项失败。
追加旧GET拖延业务Promise的红灯为`/tmp/dailybot-goal-receipt-promise-red.json`，33项中该边界仍红。
最终结果`/tmp/dailybot-goal-receipt-final33.json`，输出为`dailybot-goal-receipt-final33-hqkNWx/out`。
完整字段/hash/路径与兼容限制见`/tmp/dailybot-goal-receipt-handoff.json`；这些producer完整输出仍是本机临时证据，root的持久精简凭证见末节。

## 独立审阅

未参与实现的代理只读核对5ff源码和3520增量，逆向三hunk精确等于9a1基线。
静态审阅确认只涉及可信Goal helper与两处act/link handler，context/send/global读取实现字节保持。
复用producer冻结构建、独立临时HTTP宿主和受管Chromium，完整33项真实UI/HTTP独立复跑通过。
独审没有另建dist，也未独立重跑producer的68项单元测试，不以此扩大验证结论。

报告`/tmp/dailybot-goal-receipts-independent-review.json`；输出目录
`/var/folders/2m/jj1m_pw93g56yqgx0xj6yvzm0000gn/T/dailybot-goal-receipts-independent-qgBpac/out`。
停止自己宿主后只读SQLite核对Tasks、messages、calls、outbox均0；无用户数据、真实邮箱或付费模型请求。

## 手机读取错误可见性：第八轮捕获、后续第九轮已修复

以下四项业务状态已按成功ACK更新，但global读取503错误在375×812目标全屏面板下不可见：

- 375-pause-503
- 375-resume-503
- 375-link-503
- 375-unlink-503

独审检查error-banner及composer/conversation祖先均为visibility:hidden，目标面板占满视口。
错误DOM存在、矩形有尺寸不等于用户可见；旧9a1构建也已独立复现，非本轮新增CSS回归。
第八轮未修改CSS或错误入口，四项当时明确未通过。后续[第九轮](2026-11-13-error-host-acceptance.md)
以24项独审、八专项组合及原33回执重测确认四项现在均可见；保留上述历史反例，不改写当时结果。
因此不能写“手机读取失败提示已验证”或把33项业务状态绿灯当完整移动体验通过。

实现者与独审已分别查看三宽现有目标界面：没有新增入口、按钮或第二套面板样式，名称与去处保持一致；
上述手机错误截图另作不通过证据。三宽渲染不代表实体手机、跨网络或真实业务验收。

## 最终组合、兼容与回滚

root组合App为`0ea6a5a4`，逆3520增量后精确等于main102的935fff，Panel02f和7 adapter完整保持。
独立组合审阅`/tmp/dailybot-goal-receipts-integrated-independent-review.json`通过，无源代码阻塞。
最终`pnpm check --base 3a1429c9d52f89d127531aa06aa51fe85af15df4`通过：298文件、3333测试、规则/类型/构建。
日志`/tmp/dailybot-goal-receipts-integrated-final-check.log`。

九项recipe最终均通过：33回执、计划HTTP、13组件、9访问反馈、goals/progress/hold/IA/sweep。
首批唯一红灯是旧metadata脚本假定GET pending就代表Goal仍旧；本页已由可信ACK拿到新版本，未来时间正确显示。
未改产品代码来迎合该假设，改为增强双阶段：先扣真实200ACK及列表GET验证旧Goal不拼新计划，
再只放ACK、继续扣GET，必须显示新状态和持久时间、原POST仍1；外部与丢回执的负例保持。
该增强经独立逐行审阅并在真实HTTP复验通过；原红灯报告保留，没有把初批写成全绿。
首次组合E2E后产品源码未再改变，已通过八项不因脚本断言变化重复，完整check因提交门槛重新运行。

日志`/tmp/dailybot-goal-receipts-integrated-e2e.log`和`/tmp/dailybot-goal-plan-ack-aware-e2e.log`；
[精简凭证与三宽截图](../../outputs/goal-receipts-20261113/integrated-summary.json)包含每次实际结果与已知不通过项。
协调者已逐张看三宽及手机读取错误反例：无新增入口/样式，名称与去处保持；原长负责人挤压与四项隐藏读取错误明确留存。
没有数据库、API或JSON结构变更；旧数据不迁移，回滚Web代码恢复旧投影，保留已保存的目标与计划。
备份沿用runbook：先停唯一宿主再复制完整数据目录。未知结果仍先读回，不以回滚代码为由重做业务POST。
不安装或发布客户端，不宣称完整R7-01、真实模型或会议持续工作闭环通过。
