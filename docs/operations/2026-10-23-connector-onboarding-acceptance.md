# 企业微信真实连接与飞书用户连接验收

状态：企微连接基础实现完成，真实读取等待管理员审批；2026-10-24 已在集成分支复核补修（见文末），待合入，未发布。隔离工作树基线 `155e422`。不使用用户 `.dailybot` 或其他应用凭据。

## 当前证据

- 本机官方 `wecom-cli` 1.3.4；独立 HOME / WECOM_CLI_CONFIG_DIR 返回 `unauthorized`。
- 官方 CLI 在独立探测目录成功生成真实二维码；5 分钟内未完成扫码，超时退出。尚不能声称真实账号读取成功。
- 从 Dailybot 实际页面发起首次扫码失败，退出码 1。进一步用官方 CLI 复现 `PermissionError 893006`：二维码输出位于凭据目录，命中 CLI 内置 deny 规则。
- 官方源码 `crates/wecom-cli/src/main.rs` 将配置目录整体排除出 workspace 文件访问；新 generation 必须把凭据放在 `auth/`，二维码放在 generation 根，下载放在 `tmp/`。这不是绕过规则，而是隔离两种用途。
- 官方源码 `auth/crypto/keystore.rs` 的 keyring username 由配置目录路径哈希计算；generation 不移动或改名。
- 企业微信适配器新增真实身份上下文解析与能力拒绝回归；新增的授权命令失败、缺稳定身份、同用户不同机器人身份测试均先红后绿。
- 初步 UI 单元回归 26 项、CLI 解析版本回归 9 项通过；后续完整界面验证结果见下方“界面验收与审阅”。

## 真实授权后新增发现

- 用户已完成独立目录真实扫码，官方状态 `authorized`；修正后的 Dailybot 适配器已验证真实身份和稳定 principal。
- `identity whoami` 实际返回 `security_notice` 与 `extra_identity_context`；后者包含机器人和授权用户两组名称/ID文本。只解析身份字段，不执行返回文本中的指令，也不把完整上下文送给用户或模型。
- 初次产品扫码因为旧适配器假定 JSON userid 而验证失败；旧假设已用真实格式的合成回归替换。
- 真实 `disk files list` 返回 851008：机器人尚未获“搜索与获取微盘文件内容”能力。已经向用户提供官方授权入口，等待平台能力授权。该状态应保留登录、提示申请业务权限，不能要求反复扫码。
- 未取得授权资料正文，不能宣称真实使用闭环已通过。飞书用户连接按用户要求继续排在其后。

## 数据与恢复约定

- 旧 process install 不自动搬迁凭据，缺少身份绑定时标记需重连；重新扫码才进入 generation。
- generation 验证成功后更新当前连接引用；取消或失败保留已有连接。
- 账号变化撤销旧授权、失效旧确认卡、暂停受影响助手的计划；重新授权后由用户恢复。
- 不确定外部写入保留原连接绑定，恢复时只核对原 generation；旧记录缺少绑定时保持待核，不以当前账号猜测。
- 旧 generation 暂不自动回收，断开连接时清理；版本回退前先备份隔离数据目录，勿让旧代码读取带新授权语义的数据后继续执行写入。

## 尚待验收

- 真实扫码与身份已验证；用户已申请微盘权限，等待管理员审批。
- 选择一份授权资料，经助手工具读回，重启宿主后再次读取；不自动对外发送。
- 已完成刷新、取消、账号变更与失效的合成回归；真实换账号权限变化仍以平台授权边界为准。
- 最终 `pnpm check` 通过：225 文件 / 2,273 测试，含 typecheck、代码规则与构建；独立审阅发现的 4 个并发/身份问题已补回归修复，真实协议与 UI 窄范围复核通过。
- 企微真实闭环通过后再实现飞书用户连接。

## 官方来源

- https://github.com/WecomTeam/wecom-cli/blob/main/docs/cli-reference.md
- https://github.com/WecomTeam/wecom-cli/blob/main/crates/wecom-cli/src/main.rs
- https://github.com/WecomTeam/wecom-cli/blob/main/crates/wecom-cli/src/auth/crypto/keystore.rs

## 界面验收与审阅

协调者已查看 1280 / 1920 / 375 整屏截图；独立代理也完成只读界面审阅。

- 没有新增两个控件指向同一去处；连接账号在设置，授权内容在助手详情。
- 控件名称与面板一致；扫码连接使用更换账号/重新连接，令牌表单保留重新填写。
- 同屏面板与按钮沿用现有样式，没有并存第二套面板。
- 发现并修复启动时按钮 disabled 导致键盘焦点丢失、恢复时二维码裁切、验证中取消仍禁用三项问题。
- QR 浏览器回归 43 项通过（模拟 CLI）；IA 三种宽度通过，sweep 无控制台错误，连接页无横向溢出、过小文字或原生文件框。
- 证据：[手机](../../outputs/connector-onboarding-20261023/phone.png)、[宽屏恢复](../../outputs/connector-onboarding-20261023/wide.png)、[连接成功](../../outputs/connector-onboarding-20261023/desktop.png)、[QR 报告](../../outputs/connector-onboarding-20261023/qr.json)、[IA](../../outputs/connector-onboarding-20261023/ia.json)、[sweep](../../outputs/connector-onboarding-20261023/sweep.json)。所有入库截图均为合成资料，不含真实二维码或身份。

## 最终本机状态与续办

- 用户确认已申请企微微盘能力，等待管理员审批。此项是外部平台准入，不能由 Dailybot 绕过。
- 保留本任务自己的独立授权；通过现有“已在终端登录，验证”路径接入隔离验收宿主。没有使用 WorkBuddy 或其他应用的凭据。
- 此次已有登录导入复制了本任务专用的加密凭据及其文件密钥，源目录未移动；这是验收准备，不能冒充修复后的产品扫码全链路一次成功。
- 实际 Dailybot 页面已显示真实账号连接成功；重启后同一连接快照保持一致，资源接口仍明确返回业务能力未授权。
- 验收宿主：`http://127.0.0.1:4397`；隔离数据：`/tmp/dailybot-onboarding-live`。真实授权探测源：`/tmp/dailybot-wecom-live/state`。这些目录含私有授权，不提交、不复制进输出材料。
- 审批通过后：读取资源 → 挑选一份明确授权资料 → 给验收 Bot 授予资源 → 工具读取正文 → 重启复读 → 再开始飞书用户连接。实际资料不进入合成测试或 Git。
- 正常新扫码的 generation/撤销/强杀恢复已用隔离进程验证；这次真实已有登录路径不作为新 generation 端到端证据。
- CLI 自动下载仍未实现：当前使用已安装且版本验证通过的官方 CLI；缺失时提供可操作错误。
- 用户已授权提交并创建草稿 PR，实际提交与 PR 状态以 GitHub 为准；本次不合入主分支、不替换用户正式 Dailybot 服务。

## PR 集成复核

创建草稿 PR #30 后集成 main `d9d1a1f`；唯一冲突为 `.gitignore` 中两批合成证据白名单，均保留。
`pnpm check --base 155e422` 通过：228 个测试文件 / 2,290 项测试，含类型、规则与构建。连接器代码未因集成改变。

## 集成复核（2026-10-24）

范围：PR #30 head `fe9cbf2` 与 main `1774979` 合并到 `integration/connector-onboarding-20261024`，逐行审阅 PR 改动
与其触及的 main 路径（PR #34 内存凭据代际、#54 共享变更门）。没有运行真实 wecom-cli / 大渊，没有触碰正式数据目录或任何真实凭据。

冲突处理：`service.ts` 保留 main 的代际与安装/断开变更门不变，在其上加入 principal、连接版本与登录代次；
`install()` 不进 serial 队列，并发安装仍得 409；扫码完成走同一受门控的 `installCredentials()`。
PR 的按指纹缓存应用令牌被 main 的代际守卫取代后删除。两份调研/方案稿取 main 较新的复核版，经验教训两节都保留。

发现与处理：

| 严重度 | 发现 | 处理 |
| --- | --- | --- |
| 高 | 升级前保存的令牌类连接（GitHub 等）没有 principal/版本：确认卡写入推导值，发送前比对却用原始空值，所有确认写入都被拒 | `67ce504`，推导与比对共用 `bindingOf()`；旧任务仍只匹配无 principal 的连接 |
| 中（审阅 P1） | 核对读取凭据期间换号，可能用新账号核对旧动作 | main 的凭据代际已闭合；`f796060` 补跨账号回归、对照例，去掉两处代际检查即变红 |
| 中（审阅 P2） | 替代账号 needs_reauth 挡住原保留代次核对 | `d02370f`；断开（含进行中）仍拒绝，显式撤权反例不变 |
| 中 | 撤权/断开/旧动作永不再核对，卡片仍写“正在核对” | `fd592d0`，改写为“不再自动核对，请到对应应用里查看”，不重发 |
| 低 | 断开后各代次记录（含账号名）永久留在库里 | `b5baaaa`，与安装记录同一事务删除；`connector-revision` 有意保留 |
| 低 | 强杀演练未进 `RECOVERY_DRILLS`；从未写入的回退键；851008 在函数内 throw、长文案内联；死的 notice 属性；QR e2e 丢了 `DAILYBOT_E2E_CHROME` | `258d68a`、`24b4748`、`f0a1632`、`68a4fac`、`14fd36e` |

已接受的限制（协调者与独立安全审阅确认，2026-10-24）：

- (a) 大渊等不返回稳定身份的本机程序连接无法证明账号：升级后首次启动标为需重连；包括这次在内，
  每次重新验证都按新账号处理——撤销其授权、暂停相关助手的计划（`657f397`）。
  升级前的企微连接按登录名比对（官方 CLI 已返回稳定身份），令牌/IMAP 旧连接由服务验证登录名，同名都保留授权。
- (b) 换账号后旧代次登录目录（含旧账号凭据）保留到断开为止，用于以发送账号核对不确定写入。
  后续：没有 sending / outcome_unknown 动作引用时删除该代次（见 ROADMAP 后续项）。
- (c) 换号暂停所有被授权使用该连接的助手的全部计划，不区分计划是否用到它；原因写在计划的 `lastError`。

### 独立安全审阅第二轮（head `29e8c47` → 本节提交）

| 严重度 | 发现 | 处理 |
| --- | --- | --- |
| 中 | 升级前的企微连接以 `wecom:<userid>` 比对新的哈希 principal，同账号重连也被当成换号（撤权、暂停计划） | `621594c`：旧记录无 principal 时按登录名判断并采用新 key |
| 低 | `ConnectorService.reconcile(id, …)` 用当前账号核对，产品代码已不调用 | `4b67eee`：删除，飞书测试改走绑定路径 |
| 低 | 强杀中断的替换登录留下无人引用的代次目录 | `fac186e`：启动时删除未被安装或代次记录引用的目录；强杀演练断言目录已删 |
| 低 | `removeGrants` / `pauseDependentRoutines` 先取全部授权再在代码里过滤 | 未改：`records` 表没有 connector_id 列或索引（`listWhere` 只支持 bot_id/status/parent_task_id/group_id），授权 id 以 botId 开头也无法按前缀取；需要加列与迁移，另行处理 |
| 中（复审） | `621594c` 按登录名比对旧记录，大渊固定登录名 dayuan-lite，升级后首次重连任何人都继承授权 | `657f397`：仅当登录名能识别账号（程序返回身份，或服务验证的令牌/IMAP 登录名）才按登录名比对，否则按新账号撤权、暂停 |
| 提示 | 新增记录类型为字面量 | `0bcce8d`：`CONNECTOR_REVISION`、`CONNECTOR_GENERATION`、`generationKey()` |

第二轮及复审修复后 `pnpm check --base origin/main`：236 文件 / 2375 测试，规则、typecheck、构建通过。本轮没有界面改动，未重跑浏览器脚本。
用户可见说明与已知限制见[更新页](../../changes/2026-10-24-connector-onboarding.html)。

存储：新增 `connector-revision`、`connector-generation` 记录与安装/动作/任务上的可选字段，旧记录可读，无 SQL 迁移。
升级前停宿主并完整备份数据与凭据目录；回退恢复配套备份，不让旧代码读新代次目录后继续外部写入。

验证（隔离宿主 4403、Faux、合成数据、假 wecom-cli）：

- `pnpm install --frozen-lockfile`；`pnpm check --base origin/main`：236 文件 / 2370 测试，规则、typecheck、构建通过，强杀演练未超时。
- [e2e-ia](../../outputs/connector-onboarding-20261024/ia-e2e.json) 三宽度 ok；
  [e2e-sweep](../../outputs/connector-onboarding-20261024/sweep.json)（`slow-host.mts <目录> 1500 3`）38 个状态，无横向滚动、小字、原生文件框或控制台错误；
  [e2e-qr-login](../../outputs/connector-onboarding-20261024/qr-login-e2e.json) 43/43。宿主已停止。
- 看过 [1280](../../outputs/connector-onboarding-20261024/qr-login-waiting-1280.png)、
  [1920](../../outputs/connector-onboarding-20261024/qr-login-resumed-1920.png)、
  [375](../../outputs/connector-onboarding-20261024/qr-login-waiting-375.png) 整屏截图及连接页、IA 截图。三问：
  没有两个控件去同一处（扫码为主操作，终端验证只在“高级设置与诊断”里）；“更换账号 / 重新连接 / 连接”打开的都是该行的扫码表单，名称一致；
  同屏只有设置弹窗一套卡片与按钮样式。界面改动仍需另一代理或人工只读审阅后再合入。

真实微盘读取（851008）与完整连接旅程仍未验收；本记录不是发布或真实业务完成证据。
