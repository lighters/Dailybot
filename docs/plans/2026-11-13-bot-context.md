# 单聊资料快照与写入回执

基线：`5fd95617`。只修loadBotContext及其访问/读取/写后刷新边界，不改chat守卫、API、模型、预算、权限或入口。

- details、capabilities、attachments同批读取，只有当前访问且未落后于已处理读取的完整结果才能投影
  library、attachments、候选成果、webEnabled、contextLoading；旧回包与错误不得污染A→B→A的新访问。
- 访问代次与读取序号分开；StrictMode清理/重建能隔离首次读取。有效失败结束loading，显示明确的资料刷新错误；
  后续新鲜成功只清这一错误，不清其它业务失败。旧成功不能覆盖较新失败后的已确认写回执。
- POST成功与GET刷新分开。当前访问内的可信写回执可立即增删对应资料/附件，并失效写入前的GET；
  旧visit的局部回执不覆盖新事实，不失效其它Bot读取；同Bot新访问可另发新鲜GET。
- 上传busy只覆盖解析/POST，GET失败不重发或回滚POST；keep/discard/from-result也保留其持久成功。
  新读取不控制业务写的结束态，旧读取不能解锁后来的上传。
- 正常发送与丢回执核对确认已准入时，当前原访问先失效写前context读取，再只移除Task冻结的本次附件id；
  发送期间新添的文件保留，A→B→A迟到的发送回执不清新访问的文件。不改变chat守卫或发送重放身份。
- 持久草稿只在原访问且仍等于本次原始提交文本时删除；同访问/ABA另一标签页新写草稿在刷新后保留。
  pending清理核对当前requestId，normal、已发核对成功/404均不能删掉另一请求的新回执记录；不改发送协议或schema。
- 真实HTTP三宽复现资料回退/附件复活/后续400，补写成功但刷新pending/失败、访问切换、旧错误与StrictMode。
  只使用独立临时Faux宿主与受管Chromium，不碰客户或soak端口；root负责独审、runner及组合验证。

原只读probe：/tmp/dailybot-bot-context-probe.log，资料2→1、已消费附件0→1、下一发送400且未新增Task；
旧助手资料错误也进入Daily。只存合成数据与证据，不读取用户资料，不提交/推送。

## 本地证据

- 基线真实HTTP红灯：`/tmp/dailybot-bot-context-red.log`，8场景按预期失败；
  `/tmp/dailybot-bot-context-red-bdHel0/out/bot-context-e2e.json`记录三宽下一发送400、持久文件0而可见文件1。
- 真正StrictMode基线红灯：`/tmp/dailybot-bot-context-strict-red.log`，初始化首GET失败在新读取pending/shown时均污染。
- 独审补出的同visit消费红灯已固化：`/tmp/dailybot-bot-context-consume-red.log`，
  `/tmp/dailybot-bot-context-consume-red-8LS9oh/out`中POST/已发核对均复活旧文件→下一400，same/ABA迟到回执清新文件。
- 双tab真实输入草稿红灯：`/tmp/dailybot-context-draft-probe.json`与`/tmp/dailybot-context-draft-same-probe.json`，
  ABA/原tab未切换时旧回执均把新草稿存储删成null，重载为空；`/tmp/dailybot-bot-context-draft-red.log`固化断言。
- App双tab pending独立红灯：`/tmp/dailybot-context-pending-probe.json`证明W2已准入丢回执，W1晚回删W2 id，重载重试Task2→3；
  `/tmp/dailybot-bot-context-pending-red.log`将normal/lookup两路均固化为红。
- 当前真实HTTP：`/tmp/dailybot-bot-context-pending-green.log`，20场景绿；
  `/tmp/dailybot-bot-context-pending-green-J5eIgz/out`含三宽与持久事实，正常/核对旧回执保留新id，reload同UUID/同Task，2→2。
- 当前StrictMode/读取边界：`/tmp/dailybot-bot-context-strict-pending-green.log`，3场景绿；
  `/tmp/dailybot-bot-context-strict-pending-green`证明有效失败结束loading、SSE新鲜成功只清资料错误、候选投影异常不部分应用。
  该专项使用真实App源码/Vite与临时产品HTTP，仅延迟、503及畸形候选响应由浏览器注入。
- `pnpm typecheck`、`pnpm build`、`pnpm check --style-only --base HEAD`通过；
  navigation/attachments/context-events/library-context/chat-pending-send五文件46项通过。

已本人查看1280/1920/375整屏：没有新增同去处的第二入口；控件名称与去处一致；没有第二套面板/按钮样式。
本轮没有改布局、IA、API、DB或运行时；Faux只证明持久/前端行为，不代表真实模型交付。独立审阅及组合验收由root完成。
404补修前冻结App源码SHA256：`1f73bae6301adc2c036234ef6e55f72eeb8fdef77563af91027a95dbdb56f902`。
最终typecheck/构建/规则日志在`/tmp/dailybot-bot-context-pending-{typecheck,build,rules}.log`。
原相关五文件46项通过；最终pending/attachments/navigation三文件39项复跑绿，日志`/tmp/dailybot-bot-context-pending-tests.log`。
尚待root独审与组合验收，不宣称已提交、发布或生产验证。

独立补修真实404：未准入W1的核对晚回，原实现继续准入旧草稿并覆盖W2 pending，重载重试会多Task。
只有当前原访问且仍拥有原requestId才可由404继续准入，否则结束本次busy并保留新记录。
新增lookup-404生产HTTP专项3场景，基线均红、最终均绿；原20场景/Strict3/48项相关单测复跑绿。
增量修后App SHA256 `e0886c521782193e4839db2c6005fcf5dcf3b34a5a0b5dc1db590337575494c2`。
root组合验收与新的GitHub提交仍待完成；上述producer证据不冒充主干组合结果。

root最终状态与当前源码见[主干组合验收](../operations/2026-11-13-bot-context-acceptance.md)，已完成独审、297/3325检查与最终浏览器回归；未发布客户端。
