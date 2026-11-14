# E2E第二批：单聊与群聊丢回执

基线1cf5f80a，2026-11-14。只改两个隔离浏览器脚本；旧脚本都能退出0，本轮是证据与时序加固，不声称修复生产缺陷。

- 单聊：真实POST返回202后断开回包；刷新保留冻结requestId，lookup200返回原taskId，重试不再POST；
  恰好一条Task/用户消息，纪要.txt及LOST-1原文快照保留。未到达的消息改写后lookup404，仅新requestId准入新消息。
- 群聊：未到达改写仅新消息；已准入丢回执刷新后重放相同requestId，202返回原taskId，只新增该Task和用户消息。
- 两脚本移除8处固定等待，总等待字面值14.1秒（单聊5.3秒/群聊8.8秒），
  改为requestfailed、实际HTTP、界面状态及有界任务完成轮询。没有测量/宣称整套wall-clock稳定提速。
- 不再在reload后主动填回文字伪装原请求；草稿/原requestId丢失则失败，不能凭文字相同算幂等。

独审发现群runs是倒序，slice按长度会切到旧记录仍误绿；主控改为taskId集合差，明确新增id/正文等于原lost任务。
单聊Task/消息也使用id集合差。finally分别回收context/browser，清理失败也记录失败，不丢JSON证据。
负例临时还原旧slice，实际因新增taskId不等退出1；注入恢复后两场景复跑通过。

完整check304文件/3383测试、类型及全部构建退出0；4个新登记场景组合通过；独立只读复审最终Approve。
真实落库发生在独立临时Faux宿主；仅网络故障被模拟，不伪造业务成功，不访问真实模型/用户数据库。
本机证据：`Dailybot-e2e-debt-20261114-0935/evidence/delivery-e2e.log`、`four-final.log`、
`negative-group-old-slice.log`、`negative-results.json`、`review-final.log`。生产行为无改动，revert测试提交即可回滚。
