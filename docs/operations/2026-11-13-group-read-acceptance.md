# 群聊读取可靠性验收

日期：2026-11-13。组合基线：main `5fd95617`。只改Web读取接受、访问隔离与已确认准入的本地状态，不新增功能或模型策略。

## 实际缺陷与修复

真实Faux/HTTP先复现：较早群快照晚返回，三宽均抹掉已完成新消息；后端已消费附件为0，界面却恢复1件。
离开群聊与A→B→A后，旧503还污染当前访问。原红灯在`/tmp/dailybot-group-read-red.log`，独立初始探针同样复现。

chat、附件和父Page更新现在接受同一有效读取。已显示新快照后旧读取无效，卸载失效所有旧访问。
实际写请求、请求ID和持久任务保持；当前发送、上传、保存、停止、撤回的结束态不受读取序号干扰。
没有增加入口、面板、分页或样式，没有改变模型、预算、权限、API或数据结构。

根代理另发现StrictMode旧effect的相等请求序号错误仍可能进入新setup：先以真实StrictMode复现，再在cleanup推进失效界。
保留已接受Page回调抛错的正常提示，不用静默吞错换通过。红绿日志为`/tmp/dailybot-group-read-strict-{red,green}.log`。

## 独立审阅

未参与实现的代理核对冻结源码SHA256：`1b964c85698a1ec3d16a40a6fdc2a745a1826f9910a94c8b7cabe2bf1790faef`。
独立复跑六组件场景，并另写五边界探针：新请求pending时仍可接受有效旧成功、已显示更高序号后拒旧投影、
附件半边失败不部分替换chat、ABA隔离、StrictMode旧错隔离，均通过。此处明确是组件/合成API证据。

## 主干组合与E2E

`pnpm check --base 5fd95617`通过：296文件、3308测试；代码规则、typecheck、服务端/Web/Electron构建通过。
日志`/tmp/dailybot-group-read-integrated-check.log`。

pw-local受管Chromium、4538独立临时宿主、生产dist，最终八专项全部退出0：

| 脚本 | 系统临时根下最终目录 |
|---|---|
| group-read，六个真实HTTP场景 | `dailybot-e2e-45YZOe/out` |
| group-read-ui，六个明确标记mockApi的组件场景 | `dailybot-e2e-zQ0Lae/out` |
| group-results | `dailybot-e2e-JQ5E5g/out` |
| group-rework | `dailybot-e2e-inn3Ha/out` |
| persistent-chain | `dailybot-e2e-aqgZ26/out` |
| pages | `dailybot-e2e-TXHx9C/out` |
| IA | `dailybot-e2e-Y8if0u/out` |
| sweep，78项无布局或控制台问题 | `dailybot-e2e-zjc45Q/out` |

完整日志`/tmp/dailybot-group-read-integrated-final-e2e.log`。真实HTTP脚本使用route.fetch取得实际持久响应后延迟返回，
不伪造成功写入；组件夹具独立验证父Page回调与StrictMode，不替代生产宿主证据。

[HTTP结果](../../outputs/group-read-20261113/group-read-e2e.json) ·
[组件结果](../../outputs/group-read-20261113/group-read-ui.json) ·
[同内容取证](../../outputs/group-read-20261113/same-content.json)。

根代理还对同一个群、同两条实际消息和相同已消费附件状态，拍摄并亲看1280/1920/375×900整屏：
[1280](../../outputs/group-read-20261113/group-read-1280.png)、
[1920](../../outputs/group-read-20261113/group-read-1920.png)、
[375](../../outputs/group-read-20261113/group-read-375.png)。
没有新增两个控件去同一去处；名称与去处一致；同屏仍是一套面板、按钮和字号，没有新样式覆盖。
补充截图宿主4539使用同一已停测试数据，健康实例匹配后才打开浏览器，完成后已关闭。

## 边界与回滚

全部为隔离Faux、合成资料和受管Chromium；不证明真实模型、实体手机或客户端已安装。
无数据迁移，回滚Web代码即可；不重写Task或用户资料。原工作区41个未提交文件保持不动。
本轮没有发布或更新客户端。

## 最终补修：准入回执与新消息归属

初版读取绿灯后，额外真实HTTP复现：POST/只读核对已确认准入，新GET pending/503时旧快照仍能恢复已用附件；
下一条带上消费id被400拒绝。另一组实测中旧回执删除新访问/另一标签页草稿，或删除W2未知回执，重试会多一个Task。
未准入W1的真实404晚回，还可能继续提交旧访问草稿。PR98保持Draft，补完这些边界才恢复验收。

已确认接收时，在Page回调和GET之前按Task冻结的附件id投影消费，并阻断写前读取；后来新增文件保留。
草稿删除需原访问及原持久快照；pending删除需仍拥有本次冻结记录。旧404离开原访问或记录已换主就停止，
不新增自动重发，不取消已发送POST，不改变Task、模型、预算、权限、API或存储格式。

最终冻结源码SHA256：`1b643af1e7d42a81ee15739701fc5bedd482bd14d41f6b0f5262fe35ae3671b7`。
独审独立重跑生产dist16场景、原消费probe和6组件场景均通过；持久数据26个已准入Task全部成功且无取消。
独审没有改源码；完整报告保留在协调者临时目录`dailybot-group-ack-independent-review.json`。

root最终组合 `pnpm check --base 5fd95617` 通过：296文件/3308测试及构建，日志`dailybot-group-ack-root-check.log`。
受管Chromium、4538独立临时宿主最终八专项全部退出0：

| 专项 | 系统临时目录后缀 |
|---|---|
| group-attachment-ack，16个真实UI/HTTP场景 | `uUZlrQ` |
| group-read，6个真实HTTP场景 | `eZJNPd` |
| group-read-ui，6个明确标记mockApi组件场景 | `1gfado` |
| group-results | `2nLqaO` |
| group-rework | `5lohuG` |
| pages | `rGgeW6` |
| IA | `cAVqIJ` |
| sweep | `3xc7d1` |

日志`dailybot-group-ack-root-e2e.log`；原返回值、任务数、请求身份和刷新后的草稿均实际断言。
[16场景凭证](../../outputs/group-read-20261113/group-attachment-ack-e2e.json)。
root亲看当前读取失败故障态整屏：[1280](../../outputs/group-read-20261113/group-attachment-ack-1280.png)、
[1920](../../outputs/group-read-20261113/group-attachment-ack-1920.png)、
[375](../../outputs/group-read-20261113/group-attachment-ack-375.png)。
消费附件为0且下一条可发，错误与已接收事实分开；没有新增重复去处、名称错位或第二套控件样式。
此前同内容群消息三宽参考仍保留，两组截图分开，故障态截图不冒充已刷新后的成功聊天。
无数据迁移；回滚Web即可。全部Faux/合成资料，不证明真实模型、实体手机、客户端安装、生产或长稳。
