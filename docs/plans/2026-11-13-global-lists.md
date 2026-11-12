# 全局列表读取与新建助手回执

基线：仓库5fd95617加第五轮冻结App1f73，保存只读副本`/tmp/dailybot-global-list-App1f73-baseline.tsx`；
该文件SHA256为`1f73bae6301adc2c036234ef6e55f72eeb8fdef77563af91027a95dbdb56f902`。
最后只交相对该副本的App增量patch，不混入第五轮、不提交/推送；root负责组合、runner与文档索引。

- refresh与refreshActivity共用全局批次顺序及已确认写入失效界，完整批次才投影bots/activity/unseen/groups/pending/goals。
  旧成功不回退新列表、不触发fallback导航；旧错误不覆盖新状态。较新读取仍pending时，未失效的旧成功可以先显示。
- 创建助手可信回执补入该Bot并失效写前列表读取，保留同id已存在的新版本/状态；仍走现有新鲜GET，不因GET失败重发POST。
- global接受与当前chat/context的新鲜GET分开，旧global批次不阻止当前会话读取；第一轮及第五轮guard独立保留。
- status同批接受；现有连接成功回执只加读取失效界，不把已知live退回旧simulation，不改模型/预算/权限策略。
- 只修实证的新建助手链；未实证GoalAct/pending mutation不加屏障、不声称全局已全部修复。无API/DB/runtime改动。

原只读红灯：`/tmp/dailybot-global-list-probe.json`。真实UI创建201后，旧activity列表让新Bot侧栏/顶栏消失并禁发送；
旧refresh列表还切回Daily；后端Bot仍active。正式E2E先在App1f73构建跑红，再修代码、跑绿、三宽本人看图。
使用独立临时Faux宿主与managed Chromium，不使用用户数据/真实模型、不build root或soak树。

## 验收证据

- 主流程基线：`/tmp/dailybot-global-list-red.log`，`/tmp/dailybot-global-list-red-RwpdRt/out`记录12项中11红。
- 最终主流程：`/tmp/dailybot-global-list-final.log`，`/tmp/dailybot-global-list-final-O0wvXL/out`记录14项全绿；
  包含三宽两种刷新、写后新GET仍pending、旧错误、跨刷新合法旧成功/新pending、创建回执保留已知v2、过期/失败仍新读chat。
- 真正StrictMode：`/tmp/dailybot-global-list-strict-{red,green}.log`，旧初始化错误在新读取pending/shown时两红→两绿；
  绿目录`/tmp/dailybot-global-list-strict-green`。红脚本副本只指向第五轮1f73树，不改该树源码或构建。
- 已知连接状态：`/tmp/dailybot-global-status-{red,green}.log`；红目录`/tmp/dailybot-global-status-red-63Z5GV/out`，
  绿目录`/tmp/dailybot-global-status-green-V10HUV/out`。实际UI连接成功回调后新GET挂起，旧simulation释放；
  后端均live，旧版模拟条0→1，新版保持0。使用既有connect-model-host.mts的合成provider/key及1次合成答复；
  fixture liveCalls不是实际模型调用或真实交付，不涉及真实账号/付费网络。
- `pnpm typecheck`、`pnpm build`、`pnpm check --style-only --base HEAD`通过；
  navigation/context-events/bot-lifecycle/create-intent/chat-pending-send五文件38项通过。

已本人查看最终1280/1920/375整屏：无新增同去处的第二入口，名字与去处一致，无第二套面板/按钮样式。
本轮不改布局/IA、API、DB或runtime，不扩GoalAct/pending mutation。root负责完整组合检查、独审和发布状态。

交付App SHA256：`d69147a4ea2c36d9a5a6e5f62a44c7780016b2a060ba2f690748401226f78d2f`。
相对只读1f73副本的增量：`/tmp/dailybot-global-list-increment.patch`，SHA256
`fa6aff83f593d9b4bc16634bf2d0cd197e6d1b08cec028dddea264d3b258df83`，不含第五轮改动。
新脚本：e2e-global-lists.mjs正常宿主/noSeed/outOnly；e2e-global-lists-strict.mjs自建宿主/noSeed/outOnly；
e2e-global-status.mjs复用connect-model-host.mts/noSeed/outOnly。未提交、推送或部署，独审/组合由root收口。

root最终e088组合App9a1、297/3325与七专项已通过；见[组合验收](../operations/2026-11-13-global-lists-acceptance.md)。无客户端发布。
