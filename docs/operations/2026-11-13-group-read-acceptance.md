# 群聊读取可靠性验收

日期：2026-11-13。组合基线：main `5fd95617`。只改Web读取接受与访问隔离，不新增功能或模型策略。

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
