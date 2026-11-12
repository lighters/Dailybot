# 群聊准入回执与下一条消息

基线：`1368a9b2889877dd49f10b136a00f1b212a0033d`（PR98）。本次仅补群聊已准入回执的本地投影与存储归属，
不改 App、runner、HTTP、模型、预算、权限、入口或发送调度；不取消已发 POST，也不新增自动重发。

## 合同

- POST202 或只读请求核对确认准入后，以 Task 冻结的 `libraryContext` 中附件 id 为准，立即移除实际消费文件，
  同时失效此前的 chat/attachments 读取；后续 GET pending/503 不撤销准入事实。新添未消费文件保留。
- 局部回执只投影到原访问。访问离开/StrictMode 清理会推进代次，旧访问回执不移除新访问附件或草稿。
- 草稿只有原访问且持久内容仍等于提交时快照才可清理；第二标签页或 A→B→A 写下的新草稿刷新后保留。
- pending 只有仍等于本次读取/提交的冻结记录才可清理。旧成功、已知拒绝或只读核对不能删掉 W2 的未知回执。
  只读404若已离开原访问或记录已换主，不再继续准入旧访问的草稿。请求/草稿格式保持不变。
- Page 回调和错误沿既有路径传播。附件回执屏障在回调之前应用，已确认消费不依赖回调或 GET 成功。

## 真实 HTTP 回归

`scripts/e2e/e2e-group-attachment-ack.mjs <输出目录>` 连接 `DAILYBOT_E2E_BASE` 指定的独立 loopback Faux 宿主。
先构建当前源码，再按项目 Local Playwright 约定设置 `DAILYBOT_E2E_PLAYWRIGHT`，使用受管 Chromium；
脚本不选择系统 Chrome，不读日常浏览器资料。临时宿主由调用方持有和收尾；已注册 outOnly/noSeed recipe，由 runner 独立创建、关闭宿主。

16 个合成场景均由真实 UI 发起发送/核对/重试，新文件保留场景由第二个真实浏览器客户端上传。
HTTP 仅用于合成准备与持久事实读回；路由闸门只延迟真实回包、让写后 GET503，或在真实202之后丢回执。
另有未准入场景在 POST 到达宿主前断开，随后核对的404来自真实 API。没有伪造保存成功。

- 1280×800、1920×1080、375×812：POST/只读确认两路径，旧快照晚回、新 GET pending/503，下一条消息202且不带消费 id。
- 同访问第二客户端新添文件不被原回执清除；下一次任务冻结该新文件，原任务冻结原文件。
- POST/只读两路径的 AB/ABA 旧回执不污染新附件、错误或草稿，刷新后新草稿仍在。
- W2 已准入但回执未知时，W1 旧回执不删 W2 pending；真实 UI 重试复用 W2 requestId/Task，不新增第三个 Task。
- 同访问第二标签页的新草稿刷新保留；旧404不能准入旧访问草稿或替换 W2 pending。

## 证据与验收责任

已先观察三宽六场景附件红灯：`dailybot-group-ack-red-c0Bp9Y/out/group-attachment-ack-e2e.json`。
消费修复后六场景绿，扩展至十二场景也绿。随后新增草稿/请求拥有权真红：
`dailybot-group-ack-intent-red-confirmed-gX0gCc/out/group-attachment-ack-e2e.json`，以及
`dailybot-group-ack-intent-extra-red-MMNn2q/out/group-attachment-ack-e2e.json`。
最终16场景生产构建绿灯：`dailybot-group-ack-final16-green-zD87fZ/out/group-attachment-ack-e2e.json`，
退出0，`failures=[]`、`errors=[]`。这些目录位于本轮系统临时目录，只含合成数据。
本副本 `pnpm build`、`pnpm typecheck`、相对基线的 `pnpm check --style-only`、`git diff --check` 通过。
47项相关群聊/附件/Page/草稿测试与1项双宿主隔离测试通过；后者先在沙箱因监听 EPERM 失败，允许本地监听后单独复跑绿。
本轮自有4546宿主已停止，端口读回 ECONNREFUSED。

三宽附件绿灯截图已本人查看：没有新增去处或重复入口，控件名称和原去处一致，聊天保持原有一套样式。
这是离线 Faux/受管浏览器证据，不代表真实模型、业务数据、实体手机、生产部署或长稳验收。
独立只读审阅和最终组合 check/build/E2E 由 root 负责；本副本不提交、推送或改动长稳 payload。
