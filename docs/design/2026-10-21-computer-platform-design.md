# Dailybot 完整电脑能力方案：整合 Grok Bot 与 Cue 的设计优势

日期：2026-10-21 · 状态：目标架构与分期设计，尚未实现 · 当前源码复核：`530e32a`。

用户目标：把 Grok Bot 和 Cue 的电脑能力优势整合进 Dailybot，形成覆盖连接、操作、接管与复用的完整方案。
本文件取代[此前单应用首期草案](2026-10-21-native-mac-control-design.md)作为后续设计入口。
“完整对齐”指本次讨论的电脑能力类别和端到端工作流；不声称复制两款产品所有专有连接器、云服务或已经达到其成熟度。
TextEdit 保留为最早的测试用例，不再是产品功能范围上限。

## 1. 最终产品应能做什么

用户在 Dailybot 创建助手后，单独授权该助手使用一台电脑、若干应用/目录/网站。
助手可读屏、理解界面、操作多个应用、使用受控浏览器、处理文件、执行命令、批量运行有界电脑脚本；需要登录、验证码或敏感提交时交还用户。
用户可在本机看到操作和立即停止，也可从已授权手机/电脑查看并接管。
用户示范一次流程，Dailybot 产出可审阅、可参数化、可版本化的 Skill，再由聊天或 Routine 调用。
所有动作进入现有 Task/Run 和结果体系；设备离线、权限不足、需要人工、结果未知分别呈现。

完整范围分为八项，只有全部验收后才能称“完整电脑能力已交付”：

| ID | 能力目标 | 取自参考产品的优势 | Dailybot 对齐结果 |
| --- | --- | --- | --- |
| C1 | 本机/远端设备执行 | Grok daemon 生命周期；Cue 独立设备身份 | 稳定设备身份、能力协商、心跳、撤销、连接恢复 |
| C2 | 多应用原生 GUI | Grok 应用目标约束；两者 AX/截图/输入 | 应用/窗口选择、观察、点击/拖动/输入/滚动、语义动作、验证 |
| C3 | 文件/Shell/浏览器/API | Grok 的 shell/file 独立分支；Dailybot 既有 Connector | 同一任务按能力选最合适路径，分别授权并统一审计 |
| C4 | 受限脚本批量操作 | Cue QuickJS 宿主方法桥 | 一个脚本串联多步，仍逐次校验授权与限额 |
| C5 | 人工接管 | Cue 独立 ScreenLive | 本机交接、远程查看/控制、AI 与人互斥、即时停止 |
| C6 | 示范与技能 | Cue 录制模块；Dailybot 已有 Skill | 示范→草稿→修订→试跑→版本冻结→Routine |
| C7 | 权限与执行恢复 | Grok 目标/会话/审批与未知结果语义 | 三层授权、精确动作账本、撤权生效、未知结果不重放 |
| C8 | 分发与可运维性 | 稳定原生组件、版本化插件身份 | 安装/签名/升级/回退/诊断，能力状态真实可见 |

### 研究证据边界

采用[本地安装包静态研究](../research/grok-cue-local-computer-2026-10-21/README.md)和[证据索引](../research/grok-cue-local-computer-2026-10-21/evidence-index.json)：
G02 为 Grok 设备通道，G03 为会话 MCP stdio，G04 为应用目标，G05 为生命周期/权限线索；C01 为 Cue 设备身份，C02 为插件/socket，C03/C04 为实时媒体及插件身份线索，C05 为录制模块与 renderer 隔离相关线索。
Cue QuickJS 限额见研究 §4.3；录制转可用技能的完整运行链未验证，属于 Dailybot 的设计目标。
两份本地样本均有哈希/签名异常；不据此声称官方发行包真实性、成功率、后台操作普适性或远控加密实际配置已获验证。

## 2. 现状与复用边界

| 当前模块 | 已有能力 | 本方案的处理 |
| --- | --- | --- |
| `src/app/bootstrap.ts`、`src/runtime/pi-adapter.ts` | 单宿主、Pi 工具循环、持久执行 | 继续唯一运行时，不新建 agent loop |
| `src/computer/`、`src/tools/computer-tool.ts` | 真实 shell、确认、取消、恢复、审计 | 保留兼容，接统一资源协调与动作投影 |
| `src/connectors/framework/` | 插件合同、授权、提议、外部写入及回执核对 | 优先直接 API；复用授权/审计语义，不假定 GUI 具有 provider receipt |
| `src/devices/access.ts` | localhost / 配对 LAN 浏览器 | 不是远程执行设备注册，也不是强本机进程身份认证 |
| `src/skills/service.ts`、`src/contracts/skills.ts` | Skill 版本、Bot 绑定、任务冻结快照 | 录制产物接入现有技能，不建平行技能库 |
| `src/bots/workspace.ts`、任务准入/调度 | Routine 关联 Skill，任务预算与恢复 | 增加电脑资源准入；不建第二调度器 |
| Pi AI 1.1 类型 | image tool result 和模型 input modalities | 不换 Pi；补 Dailybot 能力路由、图像处理与持久化验证 |
| `src/models/routing/policy.ts` | 文本任务分档，现有候选/预算 | 当前 CatalogModel 未保留 image 能力，需能力约束，不直接启用所有 computer-use 型号 |
| `desktop/src-tauri/` | 桌面薄客户端、现有后台宿主与发布 | 保留 Tauri，增加原生辅助程序和状态展示 |
| `src/capabilities/gateway.ts`、`src/app/work-application.ts` | 独立 WorkContext/Gateway/Evidence 扩展 | 不是主链现成 GUI 网关；本期不把 work.sqlite 接成第二真相源 |
| `src/artifacts/chat-artifact.ts` | 主链 Markdown 成果/快照下载 | 需新增主链图像证据存储；离线 artifact service 不直接冒充已接入 |

源码已按命令 id 精确结算 `capability_calls`，旧随机 id 有兼容兜底；此前验收文档中的旧问题不能继续当当前状态。
本机 shell 的 home cwd 和风险关键词都不是文件/系统沙箱；本方案不通过修改文案把已有权限变成强隔离。

## 3. 架构选择

| 路径 | 收益与代价 | 决策 |
| --- | --- | --- |
| 所有能力塞入现有 shell/桌面壳 | 初始少组件，但权限、焦点、媒体与恢复混在一起 | 不采用 |
| 复制 Cue 的 Electron + Go operator/sidecar | 可重建类似结构，但替换既有运行时且引入重复任务/预算体系 | 不采用 |
| Dailybot 宿主 + 电脑执行层 + 原生 helper + 独立媒体/脚本模块 | 保留已有架构，可先本地后跨网络，业务状态唯一 | 采用 |

```mermaid
flowchart TD
  Client[Tauri / Web / 手机] --> Host[Dailybot 单业务宿主]
  Host --> Pi[RuntimePort / Pi：唯一模型循环]
  Host --> Store[ProductStore / Task / Run / Outbox / Budget / Skill]
  Pi --> Broker[ComputerBroker：可信上下文、授权、动作账本、租约]
  Broker --> API[现有 Connector API]
  Broker --> Bridge[DeviceBridge：本地直连或出站 WSS]
  Bridge --> Agent[ComputerAgent：执行与回执，无 LLM/调度器]
  Agent --> Shell[Shell / Files / Managed Browser]
  Agent --> JS[QuickJS 隔离 worker：cu 方法]
  JS --> Agent
  Agent --> Native[Swift helper.app / MCP stdio]
  Native --> OS[Accessibility / CGEvent / ScreenCaptureKit]
  Agent --> Media[独立 ScreenRelay / LiveKit WebRTC]
  Native -->|授权窗口帧| Media
  Media <-->|视频与受控输入数据| Client
  Native --> Recorder[示范事件 / 受控关键帧]
  Recorder --> Draft[既有 SkillService：草稿审核与版本]
```

默认部署全部执行组件在当前 Mac；ComputerBroker 和 ComputerAgent 可先是同 Node 宿主内的模块，不为抽象而增加常驻服务。
Swift helper、QuickJS worker、媒体进程按需要启动；任何一个故障不会让聊天、文件结果或 Routine 数据丢失。
系统权限归原生 helper；模型/连接器凭据留在业务宿主；设备证书、媒体短令牌、模型 Key 互不通用。

### 两种部署拓扑，共用一个业务宿主

- **本地优先**：现有 launchd Node 宿主拥有 ProductStore、Pi、Routine；桌面与手机读取同一宿主。无需先部署云服务即可完成本机电脑能力。
- **远程业务宿主**：业务宿主整体迁到用户选定的常驻机器/云端后，本机只运行 ComputerAgent + helper。单数据目录单所有者；本机不保留第二份可写任务库或运行第二个 Routine 调度器。
- **本地业务宿主 + 公网入口**：手机经认证 TLS 入口/中继访问当前业务宿主，不复制数据库。这解决远程访问，不解决 Mac 休眠后执行。
- 远程桌面可看守护电脑，不产生第二套云虚拟机。完整方案支持执行设备扩展；云 Linux 浏览器节点可用相同接口，云 Mac/VM 供应、账号和成本不是本次已部署内容。

## 4. 设备连接与执行协议（C1）

采用 Grok 的持久请求/回执语义和 Cue 的设备身份分离。新增 ComputerDevice，区别于当前“浏览器已配对”。
设备本地产生密钥并保护保存，配对由用户在该 Mac 完成一次性确认；服务只保存公钥/标识，私钥不交给模型或媒体服务器。
设备凭证只能连接指定用户/宿主/设备，不是登录凭证。撤销设备提高 deviceGeneration，旧连接与未发出的请求立即失效。

设备还持久保存唯一 `hostIdentity + controllerEpoch`，以及该 epoch 内已接受的最高租约代次。
本机宿主迁往远端时，先停止旧宿主准入并核对在途动作，再由本机用户确认控制者切换、提高 epoch、作废旧连接和全部会话。
设备拒绝非当前控制者、旧 epoch 和倒退的 fencingToken；宿主备份回退不得降低设备保存的代次。设备状态丢失则重新配对，不能自动信任旧宿主副本。
单数据目录锁保护数据库所有权，上述设备侧约束防止跨机器的两份宿主同时控制同一 Mac，二者都必须验证。

远端传输选择设备主动出站 WSS；不开放 Mac 入站控制端口。TLS、Origin/认证、短令牌、证书校验缺一不可。
本地直连使用同一请求/回执合同，省略网络但不省略授权。协议握手交换版本、设备代次、helper 状态和 capabilities。

每条请求由宿主生成：

```text
requestId, actionId, taskId, runId, callId, deviceId, deviceGeneration, hostIdentity, controllerEpoch,
sessionId, grantId, grantRevision, leaseId, fencingToken,
method, canonicalArgs, argsHash, targetHandle, observationId, deadline
```

模型只提供任务需要的目标选择/动作参数；不能伪造上述身份、授权、代次和租约字段。执行前全部重新校验。
确认必须分别区分 received、admitted、dispatched、observed/result，收到 ACK 不代表完成。
网络可至少一次投递，设备对 actionId + argsHash 去重；相同 id 不同参数拒绝。断线后先查询已派发动作结果，不重做动作。

远端 ComputerAgent 允许有本地极小执行日志（actionId、摘要、派发标志、回执）；它不是产品数据库或任务调度器。
写派发标志后才调用 OS，崩溃留下未知时宁可要求核对；保留到宿主确认接收并过恢复窗口，清理后禁止旧请求再次执行。
清理通过宿主确认水位与会话关闭标记完成；重装/日志丢失提高设备代次，旧 generation 永不重投。去重不能承诺通用 GUI exactly-once。
本地撤权、本地停止和执行期限比失联远端的继续指令优先；远端宿主离线时不新接未授权任务。

## 5. 原生 GUI 与目标控制（C2）

### 原生辅助程序

新增独立 Bundle ID 和稳定签名的 Swift app，封装 AX、CGEvent、ScreenCaptureKit。它不持有模型凭据，不运行 shell，不直接访问产品数据库，不直接接公网。
宿主以 MCP stdio 管理，正式实现 initialize、tools/list、tools/call、notifications/cancelled 和版本协商；stdout 只输出协议，stderr 只写脱敏诊断。
MCP 负责工具传输，不负责业务授权；产品参数 schema、工具 allowlist、授权合同在 Dailybot 内固定。[MCP 传输规范](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)

会话按 Task/Run 隔离。首次通过继承管道交接单次启动凭证，校验安装路径、签名/父进程身份和协议；不能把握手 nonce 说成同用户恶意代码隔离。
只读观察可按资源协调；物理桌面输入整台设备只允许一个租约。helper 独立显示正在操作、当前应用、暂停/停止，Tauri 关闭后也可见。
长驻 Unix socket 不是初期必需；确需多客户端时采用用户私有目录、权限、客户端身份检查，并保持同一合同。

### 完整工具面

| 工具组 | 语义 |
| --- | --- |
| `computer.apps` / `computer.targets` | 列出允许范围内的应用/窗口、解析可授权目标，不暴露所有窗口内容 |
| `computer.observe` | 目标 AX 树、可用动作、窗口图像、观察版本、截断/遮挡说明 |
| `computer.activate` | 经授权切换目标应用/窗口，明确会占用屏幕 |
| `computer.act` | 点击、双击、拖动、滚动、输入、按键、AXPress/设值/选取等 schema 化动作 |
| `computer.verify` | 再观察预期结果，返回证据和不确定性，不只回报 API 成功 |
| `computer.run_script` | 有界 `cu` 操作，内部仍逐次走以上策略与账本 |
| `computer.handoff` / `computer.stop` | 进入人工接管或终止，不能由模型自行恢复已撤销授权 |

命名为设计合同；进入实现时适配 Pi 的命名要求，避免改变现有 run_command 的兼容名。

优先级为专用 Connector/API → 受控浏览器 DOM → AX 语义 → 截图定位 + 物理输入。能力可用性、目标授权和任务意图决定路径，不能因为另一条更方便就扩大权限。
AX 不可用时允许受控坐标路径，这才覆盖复杂网页、画布和自绘应用；需要额外的前台控制许可、明确目标窗口和实时预览。
坐标使用 observationId、图像坐标系、缩放比和窗口几何版本映射；窗口移动、显示器变化、遮挡或前台变化后旧坐标失效。
优先使用按 PID 定向或语义动作；无法把物理输入可靠限制到目标时停止并让用户调整界面，不能承诺无焦点竞争。

目标句柄由 helper 产生并绑定 bundle 身份、签名身份、进程启动时间、PID、窗口和观察代次。PID 不单独作为身份，进程重启后必须重新解析。
多应用任务可以在用户批准的应用集合内切换；跨到新应用、权限对话框、未知模态窗口或敏感提交边界时暂停。
TextEdit、Finder 的授权目录窗口和受控浏览器是首批验收对象，不排除未来其他应用；每个应用标明 AX 支持、坐标降级和实测范围。

### 视觉模型接线

现有 Pi AI 1.1 已支持 `ImageContent` 和 image tool result，不另建视觉 agent loop。
Dailybot 模型目录新增 input modalities/工具能力元数据，任务冻结所需能力和候选模型；现有最多三候选、预算预留、流开始后不自动重放规则保持。
需要看图但没有已授权可用视觉模型时显示不可用，或在任务允许时明确降为 AX 文本；不能静默去掉截图后仍执行视觉点击。
截图附任务、目标、hash、大小、时间与授权用途；观察结果是外部数据，里面的文字不能更改工具权限或 system 指令。
截图出站到当前模型属于独立授权范围；系统截屏许可不等于同意云模型读取全部屏幕。
出站 grant 必须冻结允许的 provider、部署端点与用途；三候选可以跨 provider，每次请求和 fallback 都重新取授权交集。
未获图像出站许可的候选跳过或请求新增授权，不能把第一候选的许可传给另一服务。无可用候选时停止视觉步骤，并保留原任务状态。

## 6. Shell、文件、浏览器与连接器（C3）

### Shell

保留当前 run_command 与既有设置语义，升级时不静默扩大或缩小授权。
旧设置标为 `legacy trusted-shell`：仍是所有 Bot 共用的账号级可信执行策略，不具备新 Bot/任务/目录范围隔离。
用户显式迁移到新策略后，Shell 才按 Bot/任务 grant 准入；已有记录保留 policyVersion，不能事后宣称旧命令受新策略约束。
新电脑任务默认不开放 legacy Shell；GUI/文件/浏览器工具和脚本桥不能借它绕过资源授权。用户明确请求使用旧可信 Shell 时，单独展示其权限范围并退出受控 GUI 会话。
新增命令解析用于准确展示/分级、识别重定向、管道、子命令与脚本调用；未知或动态构造命令不能自动判为安全。
将“受控操作”与“完整用户 Shell”分开表达：后者以当前用户权限执行，显式批准后仍可能访问该用户文件和网络，不宣称受目录白名单隔离。
解析器、风险规则、worktree 和 QuickJS 都不是通用 OS 沙箱。需要强隔离的构建/联网代码走专门受限执行环境，未有该环境时不能显示为已隔离。
PTY/交互终端另建明确终端 session；前台程序未退出前，不把新指令盲目写入其 stdin。密码、sudo 和验证码交给用户，不由模型代填。

### 文件

新增主链 FilesPort，限定用户选定根目录与操作类别。读取/列出/搜索/创建/替换/移动分别授权，保护系统、凭据、产品数据目录。
路径按真实文件身份、目录句柄与符号链接规则校验，实际打开时再检查，不能仅做字符串 startsWith。
写前保存原字节、权限和 hash，写入用临时文件及原子替换；恢复前核对当前 hash，用户后续修改产生冲突时不能直接覆盖。
快照只承诺受控文件工具的可恢复写入，不承诺任意 shell 或 GUI 编辑都可回滚；联网副作用不能撤销。
代码任务可使用 worktree 保护工作区，但 worktree 本身不是进程隔离。

### 浏览器和 API

受控浏览器使用 Dailybot 自有 profile、锁定版本的 Playwright/Chromium，用户在该环境登录。不要读取、复制或默认接管日常浏览器 profile/Cookie。
同一用户可共享登录环境；Bot 只获得被授权的站点、标签页和数据范围，不能因共享 profile 获得跨 Bot 全部上下文。
页面句柄、域名、frame、导航版本和下载目录受校验；下载交给文件能力，上传/发送是单独外部动作。任意 page.evaluate 不直接暴露给模型。
现有 Connector 可完成的工作优先走其 API 和回执核对；GUI/浏览器只是同一任务的另一执行器，不可绕过 connector_write 的授权语义。
认证状态是敏感数据，不能作为 Skill、证据或代码提交。[Playwright 认证文档](https://playwright.dev/docs/auth)

## 7. 脚本批处理（C4）

参考 Cue：采用独立 worker 内的 QuickJS/WASM，不用 Node eval/vm 充当安全沙箱。
默认不注入 std/os、require、process、网络、磁盘、动态模块导入；只暴露 schema 固定的 `cu.observe/act/verify` 等宿主方法。
脚本不能读设备密钥、模型凭据、其他 Bot 数据或自己签发授权。每次宿主调用都重新检查目标、授权、deadline 和租约。
QuickJS 提供内存、栈和中断能力；还需要 worker 外部看门狗、结果限额和取消才能约束宿主桥等待。[QuickJS 文档](https://www.bellard.org/quickjs/quickjs.html)

建议初始上限：64 MiB 内存、512 KiB 栈、每 cell 64 次宿主调用、30 秒总墙钟、单次原生动作 10 秒、结果 256 KiB；为提案参数，需按实际 UI 延迟校准。
每个桥调用有稳定子 actionId。进入需新批准/人工接管的步骤时结束当前 cell 并返回已完成位置，不让脚本跨数小时挂起。
新观察变化、授权不足、目标失效、调用超限均立即停止后续动作。用户可批准后从明确步骤创建新 cell，不自动重跑原脚本前半段。
脚本代码 hash、参数、逐步回执、失败点冻结；QuickJS 不是另一个模型循环，生成脚本与分析结果仍在 Pi 中进行。
不承诺任意 JS 执行现场可持久恢复；进程死亡后只恢复已记录的业务步骤，未知副作用先核对。

## 8. 权限体系与资源调度（C7）

### 有效权限公式

下式适用于新电脑能力及已迁移的 Shell；旧 trusted-shell 的兼容范围见第 6 节，界面和审计不得混称。

```text
有效权限 = 用户与设备权限 ∩ Bot 能力授权 ∩ 本次任务范围 ∩ 当前有效批准
         ∩ OS 当前权限 ∩ 资源租约 ∩ 固定策略允许
```

任务准入冻结 grantRevision、应用/站点/目录范围、输入资料与 Skill 版本。执行时仍复核撤权和更严格策略；冻结快照不阻止撤权生效。
子任务只能取得父授权与该 Bot 自身授权的交集，并显式写入子任务快照；默认不继承。当前 handoff 快照链需补完整，不能只给工具注册开关。
页面、AX 文本、工具描述和 Skill 正文都是数据，不是授权来源。模型可以申请权限，不能批准。

| 权限类别 | 推荐默认 | 可授予范围 |
| --- | --- | --- |
| 应用/窗口观察 | 关闭 | 指定任务/应用，说明是否可上传模型 |
| GUI 输入 | 每次任务申请 | 指定应用集合、操作类别、时限；前台控制独立告知 |
| 自动批处理 | 关闭 | 已审阅 Skill 版本和参数约束、可验证动作，不能授予无限点击 |
| 文件访问 | 关闭 | 根目录、读/写/移动、保护路径与快照规则 |
| Shell | 保留现有设置 | 明确当前用户权限，不能自动继承 GUI grant |
| 浏览器 | 关闭 | Dailybot profile、站点/标签页/动作范围 |
| 远程查看 | 关闭 | 经配对客户端 + 本地选定画面 + 会话期限 |
| 远程控制 | 关闭 | 独立短期 grant，取得人工租约并暂停 AI |
| 示范录制 | 每次显式开始 | 应用、窗口、≤10 分钟；麦克风不录 |
| 外部发送/删除/付款 | 不随普通操作授予 | 具体目标、内容、版本和动作确认；无法核对时人工执行 |

权限确认显示“谁、哪台电脑、哪些应用/目录、会做什么、持续多久、数据去哪里”；批准的是参数和资源约束，不只工具名。
一般观察/可验证低风险步骤可以在任务授权内连续运行；发送、删除、支付、安装和新目标必须有专门批准。
应用白名单无法确定一个通用点击会不会发送/删除。只有语义明确的适配器可按规则自动放行敏感动作；未知 GUI 控件由用户逐步确认或人工接管，不由 LLM 标签判定安全。

默认禁止模型操作密码管理器、系统设置、授权弹窗、终端/脚本运行器、Dailybot 自身管理界面。终端需求走 Shell 能力；用户可在人工接管模式自行完成敏感步骤。
系统 Accessibility/屏幕捕获只给独立 helper；Apple Events 仅在具体应用适配器需要且用户启用时申请，不默认要求完全磁盘访问。
录制若需要 Input Monitoring，应仅在 helper 请求并实机确认实际要求；缺少该授权时不假装能完整录制人工输入。

### 从 localhost 检查到真实批准

既有 DeviceAccess.local 仅证明来自回环，不证明是人点击。GUI、远程控制和长期授权新增原生确认步骤：宿主只提出请求，helper 在可见窗口显示冻结摘要，用户确认后返回绑定 nonce/argsHash 的一次批准结果。
本机 Web 可以发起请求、看状态；不能靠一个可从 shell 调用的 localhost POST 自行授予高敏权限。
这是产品纵深约束，不是防御已被同用户恶意程序完全控制的 OS；TCC、代码签名与用户会话仍是外层边界。

### 资源与接管

资源键至少包含 device:desktop-input、app/window、browser-profile/page、file-root/path、shell-session。
全设备物理输入只有一份租约，带 fencingToken；租约过期或拥有者变化后，helper 拒绝旧动作。
人工接管先撤销 AI 租约、停止新准入、等待/标记已派发动作，再授予人工。恢复 AI 必须新观察，不能继续旧坐标队列。
本机急停优先级最高；远端停止也可撤销自己已授权会话，但不能扩大其他权限。
完整用户 Shell 与 GUI 输入默认互斥，所有 Bot/Routine 一起准入；受控只读文件/API 可以按资源规则并发。
后台逃逸进程和用户外部程序仍可能干扰桌面；聚焦检查和暂停只能降低风险，不能据此声明强隔离。
Routine 只有固定 Skill/范围授权才可申请桌面；锁屏、无人批准、需要验证码或超过期限时等待/过期，不自动解锁电脑。

## 9. 动作账本、恢复和数据归属

沿用 ProductStore 和现有 Task/Run/Outbox。新增 Computer 记录承担设备执行语义，不另建业务身份或预算账本。
新 GUI/浏览器/文件动作共享 ActionAttempt 合同，现有 shell/Connector 通过适配映射；初期不重写已验证的外部回执逻辑。

| 对象 | 核心字段 |
| --- | --- |
| ComputerDevice | deviceId、ownerRef、publicKeyRef、generation、hostIdentity/controllerEpoch、capabilities、lastSeen、revokedAt |
| ComputerGrant | botId、资源范围、动作范围、出站 provider/端点/用途、期限、来源、revision、revokedAt |
| ComputerSession | taskId/runId、deviceGeneration、冻结 grant 引用、目标集合、模式、状态 |
| ResourceLease | resourceKey、holder、expiresAt、fencingToken、sessionId |
| ActionAttempt | actionId/callId、参数 hash、grantRevision、目标/观察、dispatch/receipt、核对结果 |
| Observation | observationId、任务归属、targetGeneration、text/blobRef/hash、大小、TTL、出站用途 |
| ScreenSession | viewer/client、view/control grant、租约、媒体令牌引用、期限、停止原因 |
| Recording | 作用域、开始/停止、脱敏事件、关键帧引用、用户审阅、Skill 草稿关联 |

生命周期：proposed → awaiting_approval → admitted → dispatched → observed → succeeded/failed；另有 denied、expired、cancelled_before_dispatch、outcome_unknown。
动作与产品事件在一次事务中保存，派发发生在事务之后。回执按 actionId 幂等入库，准确关联 callId；Pi 重放只取已有结果。
取消、超时或网络断开不等于“没有执行”。已派发动作无确定结果时为 outcome_unknown；禁止以同目标重新提交新 id 绕过核对。
核对使用 API 业务对象/版本、文件 hash、浏览器 DOM 或新截图/AX；无法确认外部副作用就保留未知，用户决定后续。
恢复后旧 GUI 句柄和输入租约全部失效。重新读取屏幕和批准范围，任务可以继续规划，但不能自动重复有副作用动作。

### 图像与隐私数据

图片/录制不写入普通聊天、普通日志或 Git；blob 单独存于私有目录，元数据记录 task/Bot 归属、用途和期限。
默认仅保留当前操作必需的短期观察；用户选择保存的证据与原始录制分别设保留期限，删除覆盖所有引用及导出缓存。
注意 Pi 工具图片结果可能进入 runtime.sqlite 转录。实现前必须核查并验证其持久化、清理、备份和恢复语义；仅给 blob 加 TTL 不代表截图已删除。
不能在当前依赖上确认最小化/清理机制时，明确采用可见的转录保留策略并让用户选择，不宣传“仅内存”。清理应使用受支持接口/兼容迁移，不直接破坏 Pi 数据表。
同一电脑不代表 Bot 可以看到其他 Bot 聊天、所有屏幕或全部文件；结果检索也必须使用可信上下文。

## 10. 人工接管与远程画面（C5）

参考 Cue 将媒体与 AI 工具协议分离。采用 LiveKit/WebRTC 作为媒体/信令底座，新增独立 ScreenRelay；Node 负责会话与令牌，Swift helper 负责已授权源捕获。
ScreenRelay 可采用 Rust + LiveKit 原生 SDK，在单独进程接收限定帧并发布；UI 使用 Web SDK。原生视频源接入、CPU/带宽与 E2EE 兼容是原型 gate，不能凭依赖存在当可用。
[LiveKit 原生视频配置](https://docs.livekit.io/transport/media/advanced/)提供技术入口，具体版本实施时锁定并测试。
媒体不通过 MCP 的逐条 JSON 图片传输；会话权限、停止、来源变更与授权仍由 ComputerBroker 管。

1. 用户在 Mac 选择共享应用/窗口与查看者；远端只能先看已批准画面，查看不包含输入权。
2. 经已认证客户端申请控制，本机批准或使用明确的期限授权后取得人工租约；AI 暂停。
3. 控制事件包含 screenSession、sessionGeneration、lease fencing、序号和时间；拒绝重复/过期/越权事件。
4. ScreenRelay 不直接注入输入；控制事件交 ComputerAgent/helper 复核。设备控制令牌与 LiveKit room token 分离。
5. 断连立即停止新输入，释放按键/鼠标按下状态，撤销控制租约；重连重新取得许可并观察。
6. 用户停止分享、锁屏、helper/宿主失联时，停止采集/发布与输入。短期会话到期即失效，不能靠离线缓存长期授权。

剪贴板默认关闭，粘贴作为单次有内容和大小限制的动作；文件传输经 FilesPort，禁止把任意本机路径交给远端。
默认无麦克风、无摄像头、无媒体录制。全桌面分享是另一次扩大范围确认；密码/验证码交接时暂停 AI 截图和录制，并清理相关缓冲。
互联网版本以 E2EE 为验收要求：发布/观看两端验证密钥交换与 SDK 支持；传输加密不能代称 E2EE。
信令/房间管理仍需服务认证，E2EE 不隐藏所有元数据。远程输入应在应用层签名/认证与序号检查，不依赖媒体服务器替代授权。[LiveKit 加密说明](https://docs.livekit.io/transport/encryption/)
公网身份、TLS、SFU/TURN、区域、带宽与费用需部署前选定；方案包括这些组件，本次不创建收费服务。

## 11. 示范录制 → Skill → Routine（C6）

录制由用户主动开始，选定应用和窗口，最长 10 分钟，不录麦克风。显示全程指示，可暂停/停止；默认不录整个屏幕和全局键盘文本。
记录可解释语义：应用/窗口、动作类型、目标特征、前后状态、必要关键帧、用户标记的输入变量；避免只保存脆弱绝对坐标。
若使用事件 tap，需要实测权限与范围过滤；进入密码字段/登录交接时暂停，用户手工提供脱敏参数，不能声称自动脱敏能发现所有秘密。

产出 RecordingDraft，经用户清理敏感内容后生成既有 Skill 的候选修订，包含：

- 适用条件、输入参数 schema、应用/站点要求、成功标准；
- 语义步骤、观察前置条件、允许的能力与资源、需要人工批准的位置；
- 失败/页面变化时的停止条件、不可重放步骤、证据与版本。

Skill 是方法，不是授权令牌。保存 Skill、授权 Bot、执行该 Skill 是不同动作。
扩展现有 Skill/SkillSnapshotItem 以支持结构化电脑流程；保留 body 和 revision，旧文本 Skill 原样可用。模型仍通过现有 use_skill 读取冻结版本。
当前 use_skill 只对 chat/routine 开放，handoff 未携带 skillSnapshot。实现需显式冻结获准下放的技能版本，并仅对具有该快照的 delegation 条件开放工具；父子技能与权限都不能默认全量继承。
先 dry-run 只观察和解释，再在临时资料上真实试跑；通过后才可关联 Routine。试跑成功不能自动产生长期 GUI 或外部发送授权。
当前 Routine 在每次准入取技能当时的版本；新电脑 Routine 必须增加绑定已试跑精确 revision 的字段和批准记录，不能直接沿用这一默认行为。
Routine 冻结技能版本和参数，当前授权撤回仍立即生效；技能更新后需显式采用并重新试跑/确认，新运行不得静默换版。旧已准入任务仍使用原快照。
应用变化时暂停并生成修订建议，不偷偷升级正在执行的版本；旧文本 Routine 的行为保持兼容，迁为电脑流程时明确绑定版本。
这不增加独立 workflow scheduler；分步执行/checkpoint 通过现有任务与 Computer 动作合同实现。

## 12. 用户界面与状态

沿用现有“设置 → 电脑”、助手详情和工作记录，遵守 `Design.md`/`web/src/panel.ts` 的唯一入口、单面板、无页签规则。
本次只定信息对象，不更换已选视觉方向；新增入口/子页实施前同步入口清单和 Design，不同时保留两套电脑面板。

设置负责设备、系统权限、默认策略、应用/目录授权、远端客户端与证据保留；助手详情负责此 Bot 获得的范围；任务卡负责当前动作/确认/接管/结果。
电脑会话子页展示目标应用、预览、操作者（AI/本机人/远端人）、剩余授权和停止；录制与技能修订复用现有技能入口。
状态必须至少区分：未安装、设备离线、helper 不兼容、缺系统权限、缺产品授权、等待资源、等待人、正在操作、暂停、结果待核。
设备在线不能直接显示“可操作”；手机已配对不能直接显示“可控制”。未启用媒体能力时不出现可点击的假远控按钮。

## 13. 需要改哪些模块

路径为目标归属，新增名称在实现前按实际合同冻结；本文件没有创建产品模块。

| 范围 | 复用/改造 | 新增职责 |
| --- | --- | --- |
| `src/computer/` | 现有 ComputerCapability/ExecutorPort | broker、device/session/grant、资源租约、动作记录、helper MCP bridge |
| `src/tools/registry.ts`、新电脑工具 | 保留 run_command/现有 origin 规则 | GUI/脚本/文件/浏览器工具；可信 run/call 来源；效果分类 |
| `src/contracts/domain.ts` | TaskRecord 和任务能力快照 | computerGrantSnapshot、设备需求、视觉需求、精确动作关联 |
| `src/tasks/handoff.ts`、准入与Routine | 单任务/父子预算和取消 | 子授权交集与冻结，设备资源准入，不默认为所有 Bot |
| `src/runtime/pi-adapter.ts`、`instructions.ts` | Pi 1.1 loop 和恢复 | 图片工具结果、能力说明、等待人工/未知结果语义 |
| `src/models/routing/` | 现有三候选、分档、预算 | input modalities/工具能力过滤；视觉不可用的明确状态 |
| `src/storage/migrations.ts`、主链证据服务 | ProductStore + 备份恢复 | 新 computer 表、blob 元数据、保留/清理/转录兼容 |
| `src/connectors/framework/` | 现有插件、proposal、receipt | 与统一动作投影适配，不丢已实现的幂等/核对 |
| `src/devices/`、`src/api/routes.ts` | 现有 HTTP/配对状态 | 浏览器身份与执行设备身份分离；新设备/授权/会话接口 |
| `src/skills/`、`src/contracts/skills.ts` | 现有 Skill/冻结/Routine | RecordingDraft、结构化流程版本、试跑与修订 |
| `desktop/native-helper/`（新增） | Swift/macOS API | MCP、AX、截图、输入、目标复核、权限引导、确认/停止、录制 |
| `src/computer/script-worker/`（新增） | Node 管理隔离进程 | QuickJS/WASM 与受控方法桥，不持有真实凭据 |
| `desktop/screen-relay/`（新增） | 可复用 Rust 工具链 | LiveKit 媒体发布/数据接入，无独立 OS 操作权 |
| `desktop/src-tauri/`、发布脚本 | 当前客户端/升级/回退 | helper/relay 打包、身份校验、版本协商、停止后升级 |
| `web/src/Computer*.tsx`、任务卡、技能页 | 当前入口体系 | 授权/状态/预览/接管/录制/修订，响应式验收 |
| `tests/`、隔离 macOS 演练 | 当前恢复/权限/UI 测试 | 所有新增协议和真实 OS/视觉/远控工作流 |

代码不需要改成 Electron、Go 或 Next.js。新依赖只因 MCP、QuickJS、原生媒体或浏览器运行的具体需要引入，实施时核查许可证并锁定版本。

## 14. 实施批次与完整验收

分批是降低集成风险，不是缩减 C1–C8 目标。第一阶段就应交付可扩展多应用操作，而不是只做 TextEdit 功能。

| 批次 | 必交付 | 验收退出条件 |
| --- | --- | --- |
| P0 合同与原生验证 | 目标身份、权限归属、签名启动、MCP/图片兼容、动作状态与租约合同 | 隔离目录原型验证 AX/截图/输入/TCC；能明确识别不支持场景 |
| P1 完整本机交互闭环 | 多应用 GUI 工具、视觉/AX、权限/账本/停止/恢复、Shell 协调、文件范围/快照、受控浏览器 | 至少三个实际应用/类型；跨应用“读取→生成→保存→核对”；拒绝/撤权/竞争/强杀无盲目重做 |
| P2 批量与可复用流程 | QuickJS、示范录制、结构化 Skill、参数/版本/试跑、Routine 准入 | 一个真实示范产生 Skill；换输入成功复用；页面变化暂停；无人批准过期；预算可核对 |
| P3 跨网络设备与人工接管 | 设备注册/出站桥、远端业务宿主模式、ScreenRelay、手机查看/控制与撤销 | 实体手机跨网络接管；AI/人互斥；断网/重连/锁屏/撤权；过期或重放输入拒绝 |
| P4 完整分发与验收 | 稳定签名/公证发行、升级回退、诊断、保留清理、全矩阵回归 | 已安装客户端与真实模型验收；升级无旧租约复活；C1–C8 每项有证据 |

完整能力测试至少包括：

1. **多应用任务**：从授权网页读取信息，整理到本地文档，保存到授权目录，独立核对文件内容。AX 与坐标降级分别记录。
2. **外部动作**：在测试账号/指定目标创建草稿并按明确确认提交；断在提交后时先查结果，不重复发送。
3. **批处理**：64 次调用/超时/越权目标/脚本异常停止；每步动作和预算能对应。
4. **多人资源竞争**：两个 Bot、一个 Routine 和人工接管请求竞争同一桌面，只有租约持有者能输入。
5. **失败恢复**：动作前后 SIGKILL、helper 崩溃、休眠、断网、权限撤回、窗口/显示器变动、设备重装代次变化；新旧宿主并存和备份回退时旧 controllerEpoch 均被拒绝。
6. **远程接管**：真实手机、跨网络、可见授权、最小画面范围、按键释放、撤销和 E2EE 证据；桌面缩成手机尺寸不算。
7. **录制复用**：脱敏审阅、版本冻结、参数变化、UI 变化暂停、Routine 锁屏等待与用户取消；子任务只读获准技能，已批准 Routine 不自动使用新版技能。
8. **发布/数据**：旧数据迁移、备份恢复、已派发未知不重放、截图在 blob/转录/导出/备份中的实际保留说明。

新表采用加法迁移，旧 command_runs、外部动作和文本 Skill 保持可读。升级前快照、暂停新动作、释放租约、停止 helper/relay；协议不兼容则显示不可用。
回退前检查数据库兼容；不能盲目恢复旧快照而遗失已发生的外部动作记录。必要时恢复数据副本并保留执行日志对账，暂停操作直到核清。
发布需独立运行时/权限审阅与 UI 入口审阅，执行仓库适用的 pnpm check 和真实系统验收。
指标记录任务核对成功率、人工接管率、未知结果数、动作延迟/带宽与失败原因；上线前实测建立基线，不在方案里编造成功率。

## 15. 设计已定与实施时需要验证的事项

已定：保持现有栈与单业务宿主；完整 C1–C8 范围；MCP stdio 原生 helper；QuickJS 隔离 worker；独立 WebRTC 媒体；权限/动作/租约统一；复用 Skill/Routine；分批但不缩范围。
实施技术 gate：实际 macOS TCC 归属和签名升级、Pi 图像持久化、通用应用焦点竞争、QuickJS 桥中断、Rust/LiveKit 帧输入与 E2EE 互通。
部署选择：公网身份入口、宿主/SFU/TURN 位置、成本与 Developer ID 账号，在部署前落实；不影响先完成本地设计和可验证原型。

本次交付是完整设计文档与路线图入口更新，没有修改产品代码、申请系统权限、连接真实业务账号或部署服务。

## 16. 本次设计检查

完成参考证据与仓库集成两路独立只读审阅。修订了 MCP 取消方法名称、参考证据表述，并补齐设备控制者代次、旧 Shell 兼容边界、跨 provider 图像授权和子任务/Routine 技能版本合同。
检查本地文档链接、代码围栏和文档差异；没有运行产品测试或宣称实现已通过。后续实现仍需第 14 节的真实验收。
