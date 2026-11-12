# E2E宿主隔离与有界收尾

日期：2026-11-13。集成基线：main `5fd95617`。范围仅测试 runner、合成 fixture 测试与说明；
未新增产品功能、修改 recipe、接入真实模型或发布客户端；补修 presence 脚本同步与漏测断言。

## 修复合同

需要runner宿主的recipe若专用loopback端口被占用，seed、IA和主场景不开始；不按端口或进程名终止已有服务。
`selfHosted` 场景自行创建独立服务，不借用这个runner宿主端口。
新宿主仍须是本 runner 创建的存活 child，且 `/api/health.instance` 精确等于临时数据目录的 `instanceId`；
`status.environment` 额外核对目录名，enterprise fixture 使用实际的临时 `product` 子目录。

- IA前置非零阻止主场景，逐场结果保留实际退出码；wrapper有失败则退出1，中断退出130/143。
- 每个 seed、IA和主场景默认最多300秒，可用 `DAILYBOT_E2E_TIMEOUT_MS` 缩短至1000–300000毫秒；
  宿主就绪最多10秒，单次HTTP读取1秒。超时逐场报124；并非整批共用一个300秒期限。
- 收尾先TERM等待5秒，再KILL等待1秒。POSIX仅清理 `start()` 自己新建并记录的PGID，
  同/混合的重复SIGINT/SIGTERM不能提前结束收尾；清理失败保留目录并使wrapper失败。
- stdout/stderr直接落盘，不在runner中累计整场输出。seed两流分开，JSON仅取stdout末尾64KiB的最后一行。
- 固定loopback bind、搜索Faux，剔除继承的free/enterprise网关地址及相关fixture开关；使用新临时数据目录。
  自建组件宿主仍是组件证据，不能代替产品dist验收；已有ego/CDP/native专项边界不变。

## 红灯、独审与集成

原fixture证明占用端口、错误目录、IA失败等缺陷；独审另实证第二次同种信号会让 `process.once` 恢复默认退出，
忽略TERM的自有host/scene遗留。改为持续、幂等信号处理后，原probe和额外重复/混合/第三信号矩阵均通过。

独审runner SHA256：`235b7e685a6030543c5a21d73277e5c5ede4bbf593ecc826964491b9a7195e79`；
集成runner：`d01e10ee16ff48fb2b209d499c13298101c65d96075bb565ac6e7396fd61eef2`。
两者仅Usage注释改用pw-local，执行代码相同。测试文件SHA256：
`309efccd4ac305e29191e1f284cbcd199666cd0458a70356e5e458dd9f84a318`。

- 独立复跑17/17合成fixture通过，含占用端口、身份、IA、超时、落盘日志、环境隔离及自有子孙清理。
- 原双SIGINT probe退出130，自有host/scene均退出；四种信号矩阵约5秒后退出130/143，
  三层自有进程均消失，foreign仍能响应、未收到信号，证据目录保留。
- root集成 `pnpm check --base 5fd95617` 通过：297文件、3325测试，规则、typecheck、Web/服务端/桌面构建通过。

root使用受管Chromium扩跑，产品宿主和网关均为独立临时合成环境；组件自宿主单列，当前证据如下：

| 场景 | 当前结果 | 临时证据目录后缀 |
|---|---|---|
| goals | 退出0，三宽断言通过 | `ZAtGQp` |
| group-results及IA前置 | 退出0，三宽真实UI/持久状态通过 | `bj3hJO` |
| enterprise合成宿主 | 退出0，真实产品HTTP/Pi对接合成网关 | `iLISAA` |
| goal-progress-ui自建组件宿主 | 退出0，7组组件检查 | `Ilq2Iq` |
| presence慢宿主 | 初跑退出1；修测试同步后退出0，三宽各两项准入/取消、reducedMotion通过 | `NAFNRn` |

presence 初跑 `wSd8VA` 的取消在 SQLite 已 settled；固定300ms脚本会再次点击尚未退场的禁用行，
固定400ms发送还可能漏掉第一项准入。独立代理仅延迟真实 chat GET800ms，稳定复现原脚本失败，
修后相同延迟与普通三宽均绿；没有修改产品取消实现或伪造成功回执。
新脚本逐项等待真实202并记录taskId，点击一次后核cancel200、Task.cancelled/pendingfalse与行退场，
明确断言只停第二项、第一项仍活跃和running环保留；手机各两项、reducedMotion均有实际断言。
root使用最终runner复跑presence退出0。此处五项选定recipe通过，**不是完整 --all 通过**。

[精简验收凭证](../../outputs/e2e-host-20261113/verification-summary.json) ·
[独立信号矩阵](../../outputs/e2e-host-20261113/signal-cleanup.json)。凭证仅保留已读回的合成结果、退出码、
源文件哈希和有限断言，没有数据库、完整聊天、凭据、模型授权或整份运行导出。
原始日志在协调者临时目录：`dailybot-e2e-host-final-check.log`、`dailybot-e2e-host-integrated-e2e.log`、
`dailybot-e2e-host-independent-repeat-tests.log`；后续复验由root更新本记录和凭证。

## 限制

验证平台为本机macOS/POSIX；Windows实现只对自身直接child做有界fallback，未证明Windows子孙清理。
本轮没有真实模型、真实企业网关、实体手机、系统Chrome登录态、正式宿主或客户端安装证据。
不改变模型/权限/预算，不构成长稳测试或24×7运行验收；未发布。

[presence实际准入与取消回执](../../outputs/e2e-host-20261113/presence-e2e.json)。最终补脚本后完整check仍为297文件/3325测试通过。

## 与最终群聊修复组合

已集成 main `d40806f3`（PR98），保留其三项群聊recipe，runner生命周期实现与已独审版本相同。
`pnpm check --base d40806f3`再次通过297文件/3325测试及构建，日志`dailybot-e2e-host-main98-check.log`。
最终runner/生产dist组合再跑附件回执16场景`MNwK1V`、presence`pkN2Jn`、IA`aKJEYv`，全部退出0；
对应目录均在系统临时根下，日志`dailybot-e2e-host-main98-e2e.log`。没有用旧runner结果冒充这次组合结果。
