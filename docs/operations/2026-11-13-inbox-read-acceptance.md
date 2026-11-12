# 计划结果读取事实与请求顺序

日期：2026-11-13，第十五轮。producer为独立main106 `4d425c84`加冻结R13语义底座 `2d4ef2a4`。
只交相对R13 App `fc8f1e4d`和旧InboxPanel的局部增量，不覆盖整份App或ResultsPanel。
**producer21项、完整检查与IA/sweep通过；独立审阅及root main108组合完整检查与八专项通过。未发布。**

## 用户效果与范围

首次计划结果GET等待或失败时，计数为“—”，不再把未知说成“0条、还没有计划运行过”。
只有成功接受的空快照才显示真实空态。新读取开始可以保留上次已接受的计划结果和“接下来”，
但标明正在读取、可能未更新；items和upcoming始终作为同一份快照接受。

仅最新已发请求可成功或失败；较新仍pending时，旧成功也不能结束加载或补入快照。
较新200已接受后，迟到旧200不回退条目或安排，旧503不污染当前读态或全局错误。
读取错误留在计划结果区，恢复只清本域；其他App错误与R13成果错误保持自己的状态。
唯一原“刷新成果”并发重读计划结果与saved/candidate，两域独立完成，不增加入口、按钮或错误队列。

本轮不改API、调度、模型、预算、权限、Task状态、存储或全局CSS，无迁移。
原记录打开路径、returnSummary自己的/api/inbox目标捕获与请求序号、markBotSeen协议按字节保留。
markBotSeen仍是原fire-and-forget已读POST；本轮不宣称新增ACK即时投影、写回执屏障或覆盖所有通知时序。

## 真实红灯与验证

原只读探针先准备真实服务持久历史，浏览器只读：已有1条结果时扣住GET，UI仍写0/未运行；
503后保持假空；新200显示2条和第2版安排后，旧真实200晚回退成1条及第1版；
新200显示3条后，旧503仍升全局错误。原刷新按钮没有重读/api/inbox，关/开面板才能恢复，旧提示还未清。
原报告`/tmp/dailybot-inbox-read-red.json`；四项实际红灯及完整来源见`/tmp/dailybot-inbox-read-red-review.json`。

| 检查 | producer事实 | 限制 |
|---|---|---|
| 永久真实UI/HTTP | 21检查先红15项、errors空；最小修复后21全绿 | 故障显式延迟真实GET或注入503，不伪造成功回执 |
| 界面状态 | 新5项先4红1绿，修复后5绿；R13原5项也绿 | 单元检查不替代真实UI与布局 |
| 完整工程 | `pnpm check --base 4d425c84`通过，301文件/3360测试、规则/类型/构建通过 | main106加R13语义底座，不是含R14的最终root组合 |
| 入口回归 | IA `PpE0jw`与sweep `cuaRkj`通过 | 原入口清单不变；不用实体手机或真实模型 |
| 模型与导航 | 模型/live请求0；五条fixture Task由真实服务finish准备；原记录导航和持久已读通过 | 不是五次模型交付；浏览器只允许原notifications/seen POST |
| 独立审阅 | 21+10单测及R13/R9各24通过 | root main108完整检查与八专项通过；见后节范围 |

真实专项同时覆盖真空、旧快照、当前失败后恢复、最新pending时旧成功、保留其他错误、三宽及原Task定位。
本人已看三宽同内容unavailable、1280/375 loading及1280旧快照整屏：没有重复去处，
控件与去处一致，沿用既有面板/按钮和caption/error样式；没有新增CSS。Impeccable布局检测为空发现，
机械检查不替代看图。375px只是浏览器尺寸，不是实体手机或读屏器验收。

[精简凭证](../../outputs/inbox-read-20261113/verification.json)记录源SHA、红绿目录、完整检查和限制。
[实施计划](../plans/2026-11-13-inbox-read.md)由冻结support单独提供，本docs包不重复复制。
源码增量SHA256：`7d41b7003303f970cf737126d583a7962fc9c79116c71afcd20ddfd4d9ebbf8b`；
正反回读证明见`/tmp/dailybot-inbox-read-source-proof.json`，逆App精确回R13 fc8f、ResultsPanel保持cbf8。
无额外SIGKILL场景：本轮仅Web读态和呈现；完整检查包含既有恢复回归，不替代新的业务恢复证明。
本地保存，未提交、推送、合并、安装或发布；后续R14及最新main组合由协调者核对。

## main108最终组合

基线 c9adf5f02d05140552dc89510786ee3a4846b2bd。pnpm check --base c9adf5f0 通过302文件/3364项、规则/类型/构建。
八项E2E全部退出0：inbox-read21、results-read24、error-host24、return-inbox、workspace-return、botdetails-read19、IA与sweep。
独审报告 /tmp/dailybot-inbox-read-independent-review.json 另有21、10单测、R13/R9各24、双读域独立完成、
手机真实seen200后的精确Task焦点/助手/视口，以及同5条结果与upcoming v5的三宽9项检查。均为临时合成、模型0。

root只叠7d41增量，App1dec/Inbox3cf与独审冻结源一致；逆回逐字main108 App fc8f及原Inbox。
第14轮BotDetails30a、Library efc8和Memory测试b9c保留，没有复制整份旧App。
协调者亲看本次1280/1920/375同内容unavailable图：无重复入口，唯一刷新成果，样式与名称一致。

[凭证及三宽图](../../outputs/inbox-read-20261113/verification.json)保留脚本清单与准确源码哈希。
日志 /tmp/dailybot-inbox-integrated-check.log、/tmp/dailybot-inbox-integrated-e2e.log。
markSeen即时投影/returnSummary协议没有扩修，不等于全部写回执或完整R7完成。未安装或发布客户端。
