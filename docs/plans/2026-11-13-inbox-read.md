# 计划结果读取事实

main106 `4d425c84`加冻结R13 `2d4ef2a4`作为只读语义基线；App为fc8f，ResultsPanel为cbf8。
本轮仅InboxPanel与App的loadInbox/读态/原刷新接线，交相对该基线的独立增量，不覆盖整份App。

真实红灯：首次GET挂起或503时，持久已有结果但界面写0/未运行；旧真实200晚回将2条退为1条，
连“接下来”也退回；旧503在新200之后污染全局提示。原“刷新成果”没有重读Inbox，关/开才恢复。
原只读报告`/tmp/dailybot-inbox-read-red.json`，永久三宽脚本红灯21检查、15失败、无脚本错误；
5项界面状态测试先4红1绿。临时历史用真实TaskService.finish及通知服务准备，非真实模型交付。

合同：items和upcoming是一份完整快照；loading/ready/unavailable局部状态，未知计数—，
只有真实成功空快照可写“还没有计划运行过”。旧快照可保留，但标明上次结果/可能未更新。
只接受最新已发请求的成功或失败；较新pending时旧成功也无效，卸载/Strict清理失效旧读取。
读取失败不进入App.error，恢复不清其他域；复用唯一“刷新成果”并发重读两个独立读域。

不改API、调度、模型、预算、权限、数据结构、原记录导航或notifications/seen协议。
returnSummary自己的/api/inbox目标捕获与请求序号保持，markBotSeen仍是原fire-and-forget协议；
本轮不宣称已读ACK即时投影或所有写回执屏障都已修复，正常导航和持久已读另做回归。

验证：状态测试；真实产品HTTP延迟四红、较新pending、真空、局部恢复/其他错误保留、
三宽和原任务导航；fullcheck、IA/sweep及独审。只用新临时数据与受管Chromium，模型0，
浏览器只有原导航的notifications/seen可POST，不发新工作。未提交、推送或发布。

最终独审21+10单测/R13与R9各24通过；root main108组合302文件/3364项及八E2E全部通过。无发布或客户端安装。
