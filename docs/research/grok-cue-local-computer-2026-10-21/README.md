# Grok Bot 与 Cue：macOS 本机连接技术分析

分析日期：2026-10-21（上海时间）。对象为本机 `/Applications/Grok Bot.app` 与 `/Applications/Cue.app`。

本文的“确认”指安装包静态证据支持；不代表已执行对应功能或验证云端服务。

## 核心结论

两者都采用 **Electron 桌面外壳 + 本机执行进程 + Swift 原生电脑操作辅助程序**。
连接 Mac 的关键不是让网页直接控制操作系统，而是把模型工具请求交给本地进程，由原生程序调用 macOS API。

- **Grok Bot**：Node 本地执行守护进程接收云端请求；当前用户电脑工具路径按会话启动 Swift helper，走 MCP/JSON-RPC 标准输入输出；应用目标、工具审批与执行结果在产品层约束。
- **Cue**：Electron 注册本机设备并取得设备令牌，启动 Go operator；operator 接入云端 WebSocket，电脑操作通过插件声明的 Unix socket MCP 服务执行；实时远控另外使用 Rust + LiveKit/WebRTC 管线。
- **共同底座**：Accessibility 的 `AXUIElement*` 读取/操作控件；CoreGraphics 的 `CGEvent*` 产生输入；ScreenCaptureKit 获取屏幕图像。两者均存在 Swift 运行时与这些实际导入符号。
- **最值得关注的区别**：Grok Bot 当前电脑工具是按应用目标和会话约束的执行通道；Cue 将本地设备、电脑操作插件、JavaScript 工具环境、技能录制、实时远程控制分别实现。

## 样本与证据边界

| 项目 | Grok Bot | Cue |
| --- | --- | --- |
| 本地应用版本 | 0.72.0 | 1.1.0 |
| Electron Framework 版本 | 42.1.0 | 43.6.0 |
| 主 Bundle ID | `com.anysphere.sand` | `ai.manus.agents` |
| 声明作者 | SpaceXAI | Manus |
| 主入口 | `dist/electron-main/main.cjs` | `dist/main.cjs` |
| 电脑辅助应用 | `Grok Bot Computer Use.app` | `Cue Computer Use.app` |
| 辅助程序可执行文件 | `CUGrokBotService` | `ManusComputerUseService` |
| 辅助程序最低系统声明 | macOS 14.0 | macOS 14.0 |

**样本完整性异常必须保留：**

1. REA 默认 ASAR 校验发现 Grok 的 `cursor_proclist.node`、Cue 的 `darwin-arm64.node` 与归档声明哈希不一致。
2. 对两个主应用执行 `codesign --verify --deep --strict`，均返回 `invalid signature (code or signature have been modified)`，架构为 arm64。
3. Cue 的 `build.json` 中 operator 的预期大小/摘要与当前磁盘文件不同；REA 直接读取的是实际文件。
4. 不能凭这些结果判断异常原因，更不能直接认定恶意篡改；也不能声称本报告已经验证官方发行包真实性。
5. 后续 REA JavaScript 分析使用 `record-and-continue` 记录实际字节，保持不可信/不匹配标记。没有修补、重签或运行目标程序。

没有读取用户令牌、Keychain、聊天、浏览器 profile、私人数据库或应用运行日志。未触发系统授权或真实电脑操作。
没有使用 Hopper/Ghidra 进行原生函数反编译，因此 Swift 内部完整控制流、服务端行为与运行时效果仍有边界。

## 一、Grok Bot 技术栈与模块

| 层 | 本地证据 | 职责与可确认范围 |
| --- | --- | --- |
| 桌面壳 | Electron 42.1.0；main/main-core/main-app；preload | 窗口、生命周期、IPC、账户切换、系统集成 |
| UI | React、StyleX、TanStack Query、Tiptap、Motion 的 package 声明 | React 界面、状态请求、富文本编辑与动画；未还原完整 UI 源码 |
| Agent/执行 | `@anysphere/agent`、agent-core、agent-exec、local-exec、shell-exec；node-agent-coordinator | 存在完整 agent 与执行相关模块；依赖存在不等于每个功能都启用 |
| 云端协议 | Connect RPC、Protobuf；watch/poll/submit 用户电脑请求的方法调用 | 设备身份、接收任务、确认与回传；不是仅靠一个网页 HTTP 接口直连本机 |
| 本地宿主 | `dist/local-exec-daemon/main.cjs` | 文件/终端/本地工具分发、账户范围、审批、取消、监督心跳 |
| 电脑操作 | Swift `CUGrokBotService` | 原生 UI 树、截图、输入、目标应用操作 |
| 专用集成 | messages-worker、设备检查、窗口捕获、通知设置、卡片文字识别、WebAuthn/1Password 相关组件 | 说明采用专门连接器和原生模块；不能把这些都等同于屏幕点击 |
| 本地存储/保护 | `node:sqlite` 调用、Electron safeStorage、文件密钥交接代码 | 不同子系统有各自用途；未证明所有聊天或所有凭据统一存于某个数据库 |

`@anysphere/*`、Cursor 名称与域名是包内直接证据，说明明显存在共享代码/命名来源。
这不单独证明公司关系、源代码仓库归属或两个品牌在运行时完全同构。[G01]

## 二、Grok Bot 怎样连接这台 Mac

```mermaid
flowchart TD
  Cloud[云端用户电脑服务] -->|Connect RPC watch 通知 + poll 拉取| Daemon[Node local-exec-daemon]
  Daemon -->|submit 回传与确认| Cloud
  Daemon --> Gate[账户范围 / 工具权限 / 应用授权 / 本地能力开关]
  Gate --> Shell[独立 shell / file / messages 执行分支]
  Gate --> Queue[按 conversation 排队和辅助会话]
  Queue -->|spawn --mcp-stdio --conversation-id| Helper[Swift CUGrokBotService]
  Helper -->|JSON-RPC 2.0 stdio| Queue
  Helper --> AX[Accessibility 控件树和动作]
  Helper --> CG[CoreGraphics 输入]
  Helper --> SC[ScreenCaptureKit 截图]
```

### 2.1 云端与本地执行守护进程

`Gst` 启动函数组装两类连接：用户电脑后端桥与兼容 box/gateway 连接。
用户电脑分支调用 `watchGrokBotUserComputerRequests` 监听通知、`pollGrokBotUserComputerRequests` 拉取任务，
再用 `submitGrokBotUserComputerResponses` 提交结果。存在 machineId、credential、accountScope、ackIds、心跳和重连状态。[G02]

这里不能简单概括成“Grok 用 WebSocket”：主分支的可见协议证据是 Connect RPC + Protobuf 方法及 watch/poll/submit。
它是本地主动接入后端的设备桥设计；没有证据要求用户开放路由器入站端口。
包内另一 gateway provider 还有 SSE request stream 与 POST response 实现；不能据某一个分支概括所有远端通道。
最终服务器部署、TLS 终止点与实际网络拓扑未抓包验证。

### 2.2 当前电脑工具主路径：MCP stdio，而非 socket

`JL` 负责工具公布、会话排队、权限等待与应用目标校验；`sessionFor(conversationId)` 缓存 `m3e` 会话。
辅助程序从包内定位，并可复制到产品自己的 computer-use 安装目录，再执行：

```text
CUGrokBotService --mcp-stdio --conversation-id <conversationId>
```

父进程配置 `stdio: [pipe, pipe, inherit]`，向 stdin 写入逐行 JSON-RPC 2.0，从 stdout 逐行读取响应。
初始化包含 MCP 协议版本 `2025-06-18`、`clientInfo.name = sand-local-exec-daemon`，之后使用 `tools/call`。
取消走 `notifications/cancelled`。[G03]

**容易误判之处：** 同一 bundle 还包含 `Cursor Computer Use`、`service.json`、`rpcSocketPath`、
`control/start` 等通用 Unix socket RPC 代码。它确实存在，但当前 `Gst → JL → m3e` 的 Grok 电脑工具主链是 stdio。
不能把“搜索到 socket 字符串”写成当前 Grok 路径。[G06]

### 2.3 操作目标与权限约束

公布工具包括截图、点击、移动、拖动、键盘、滚动、应用列表、应用解析、应用状态、设值与应用动作。
目标包含 `{scope: "app", pid, target_id}`；目标来自 `computer_apps` / `computer_resolve_app`，不是任意 PID。

产品层检查应用身份，并对目标应用做 allow / ask / refused 决策。
当前分支明确禁止通过 computer-use 操作终端、脚本执行器、密码管理器、System Settings、Cursor 与自身辅助应用。
“终端不能被电脑工具操作”不等于“没有 shell 能力”：shell 是另一条执行与授权路径。[G04]

辅助程序导入 `AXUIElementCopyAttributeValue`、`AXUIElementPerformAction`、`AXUIElementSetAttributeValue`，
以及 `CGEventPostToPid`、`SCScreenshotManager` 等符号。
这支持按应用寻址与语义操作的技术判断，但不能保证所有第三方应用都支持后台操作或完全不改变焦点。

存在本地工具 standing grants、审批撤回、账户范围和本地能力 gate；系统层另外检查 Accessibility/Screen Recording。
辅助二进制有父进程拒绝信息以及 Security 代码签名检查导入，说明存在宿主身份校验机制；其完整放行规则未反编译。[G05]

### 2.4 生命周期与失败语义

- 按会话排队；MCP 请求有 ID、超时与取消；空闲辅助会话有回收机制。
- 电脑工具在 macOS 权限未满足时等待授权并向上报告状态。
- 文案明确区分“尚未执行前取消”和“请求已到本机，动作可能已经发生”。
- daemon 有监督心跳、所有权丢失与账户切换处理；这不等于电脑休眠后仍能执行任务。

这是可借鉴的执行状态设计，不只是 IPC 选型。[G03、G05]

## 三、Cue 技术栈与模块

| 层 | 本地证据 | 职责与范围 |
| --- | --- | --- |
| 桌面/UI | Electron 43.6.0；Next 静态产物 `out/_next`；React 包代码 | 桌面界面与静态 Web 应用；不是现场运行 Next 服务端的证据 |
| Electron 后端 | BrowserLogin、AuthSession、ComputerWindows、LocalDevice、ipc | 登录、设备连接、窗口、IPC、更新 |
| 本地数据 | dbManager、better-sqlite3 13.0.3 | 本地数据库支持；未读取用户数据库 |
| 执行节点 | `manus-computer-operator`、`sidecar` | 两个 Go 1.26.4 二进制；operator 源模块为 manus-cli，带 mcphost/executor-protocol 依赖 |
| 电脑操作插件 | `manus-computer-use/1.0.20/addon.json` 与 Swift helper | 插件发现、签名身份检查、MCP 服务与 UI 操作 |
| JavaScript 工具环境 | `runtime/computer-use-js.mjs` | QuickJS/WASM 上下文，宿主调用桥与执行限制 |
| 技能录制 | `skill-recorder/1.0.2`、skillRecordingClient | 与电脑辅助服务连接，存在录制与语音权限声明 |
| 实时远控 | ScreenLive、Rust publisher、remote-input | LiveKit/WebRTC 音视频与数据通道、远程输入、剪贴板等模块 |

REA 的 Go 元数据直接确认 operator 使用 `go1.26.4`，包含 `gorilla/websocket`、`connectrpc.com/connect`、
`creack/pty`、Manus MCP host 与 executor protocol；依赖存在本身不证明每条功能路径都在当前会话被使用。

## 四、Cue 怎样连接这台 Mac

```mermaid
flowchart TD
  UI[Electron LocalDevice] -->|登录态换设备令牌| Register[云端 /api/desktop/device-token]
  UI -->|spawn start + env| Operator[Go manus-computer-operator]
  UI <-->|继承 fd 3 本地 API| Operator
  Operator <-->|设备令牌 + WebSocket| Cloud[云端设备节点服务]
  UI --> Manifest[mcp_servers.json / 插件定位]
  Manifest --> Operator
  Operator -->|MCP Unix socket| Swift[Swift Cue Computer Use]
  Operator --> Sidecar[Go sidecar 执行组件]
  Operator --> JS[QuickJS 工具环境 / cu 方法桥]
  Swift --> Mac[AXUIElement / CGEvent / ScreenCaptureKit]
  Operator -->|带 token 的本机 socket| Bridge[Electron ScreenLiveBridgeServer]
  Bridge --> Rust[Rust screen-live-publisher]
  Rust <-->|LiveKit / WebRTC| Remote[远端查看与控制端]
```

图中 operator 到 sidecar/JS 的边代表宿主配置和组件关系；Go 内部每次调用的完整控制流没有反编译。

### 4.1 设备身份与云端连接

`LocalDevice.start()` 顺序明确：定位 operator/sidecar → 按用户构造目录 → 确保设备身份 → 兑换 deviceToken →
准备 Computer Use → 启动 ScreenLive bridge → spawn operator。[C01]

兑换接口为 `${serviceOrigins.node}/api/desktop/device-token`，提交 deviceId、restoreRemoved；
登录令牌放在 Authorization，响应取 deviceToken。410 表示设备已移除，特定 409 表示产品不匹配。

operator 的环境配置包括：

```text
MANUS_OPERATOR_SOCKET_URL        = serviceOrigins.node 的 ws/wss 形式
MANUS_OPERATOR_DEVICE_TOKEN      = 刚兑换的设备令牌
MANUS_OPERATOR_DEVICE_ID         = 本机设备标识
MANUS_OPERATOR_SIDECAR_BINARY    = 包内 sidecar
MANUS_OPERATOR_LOCAL_API_FD      = 3（macOS）
PARENT_PID                       = Electron 父进程
```

代码启动 `operator start`，macOS 多开一条继承 pipe，Electron 与 operator 的本地 API 使用 fd 3。
设备令牌与登录令牌用途不同；这里展示的是变量名，没有提取实际凭据。

### 4.2 原生电脑操作：版本化插件 + MCP Unix socket

`prepareComputerUse()` 解析当前插件，确保宿主 helper 已启动，写入私有 `mcp_servers.json`。
macOS 条目指定 `transport.type = socket` 与 socket path。[C02]
helper 不可用时会告警并写空列表，operator 仍可能运行；设备在线与 GUI 控制可用是两种状态。

socket 名为 `/tmp/manus-cu.<uid>.<hash>[.<server>].sock`，hash 取 Bundle ID 与真实 userData 路径。
这将应用产品/安装 profile 的 socket 命名空间分开；不应夸大为已证明每个账号都具有独立 helper 进程。
配置和数据目录则按 profile 与账号分别散列到 `~/.cue/profiles/...` 下。

helper 同样通过 AX 语义动作、CoreGraphics 与 ScreenCaptureKit 接入本机。
原生字符串显示后台语义操作、`activate`、`force_physical_mouse`、遮挡窗口处理等不同路径。
这说明它考虑后台/前台操作切换，不代表任何应用都能完全后台自动化。

插件定位层有签名 Team ID 与 Bundle ID allowlist 检查。当前样本整体签名验证失败，
所以本次不能把“包内有验证逻辑”当作“本机运行时已经通过了这些验证”。[C04]

### 4.3 JavaScript 不是任意 Node 全权限执行

`computer-use-js.mjs` 创建 QuickJS context，设置 64 MiB 内存、512 KiB 栈、超时中断，
通过 `__call` 将宿主方法调用序列化传出；代码限制每个 cell 的宿主调用次数为 64。

这是电脑工具 JavaScript 层的可见限制，不是对整个 operator 的完整 OS 沙箱证明；
也不能推断终端工具受同样限制。Go sidecar 内部职责仍需函数级分析才能完整还原。

### 4.4 实时远控是另一条管线

`ScreenLiveBridgeServer` 创建本地 socket 和随机 token，Unix socket 权限设为 0600；
operator 通过 `MANUS_SCREENLIVE_BRIDGE_SOCKET/TOKEN` 获得受控入口。[C03]

`ScreenLiveRustProcess` 管理独立原生 publisher；包内 `manus-screen-live-publisher` 存在 Rust、LiveKit、
libwebrtc、ScreenCaptureKit 标记，并有相应 Electron 启动和协议代码交叉支持。
可见协议包括 sources、connect、capture、suspend、publishData 等，以及远程输入/剪贴板/录制模块。

因此，“AI 点某个应用”与“手机/另一台电脑查看和控制屏幕”不必使用同一条通道。
当前证据没有证明实际会话连到了哪个区域、端到端加密是否启用、延迟或远控成功率。

## 五、两者差异汇总

| 维度 | Grok Bot 当前样本 | Cue 当前样本 | 技术含义 |
| --- | --- | --- | --- |
| 本地执行主进程 | Node local-exec-daemon | Go operator + Go sidecar | JS 生态整合与独立执行二进制的取舍 |
| 云端设备协议 | Connect RPC watch/poll/submit | deviceToken + WebSocket 配置，另有 RPC 依赖 | 都有持久设备身份，不能只实现一个本地 HTTP 路由 |
| 电脑辅助通信 | 当前主链 MCP/JSON-RPC stdio | MCP Unix socket | 前者按会话子进程；后者按 profile 定位共享服务 |
| 电脑工具接口 | 一组明确的 `computer_*` 工具 | `computer-use/js` 与 cu 方法桥 | 工具调用与受限脚本编排两种接口形态 |
| 应用目标 | 强制 pid + target_id，产品层应用审批和禁止列表 | app/window/AX 目标，后台与前台操作路径 | 不应简单归类为“二者都是全屏鼠标机器人” |
| 原生 OS 能力 | Swift + AX + CGEvent + ScreenCaptureKit | Swift + AX + CGEvent + ScreenCaptureKit | 底层技术接近，差异集中在治理和产品组织 |
| 实时远控 | 有 VNC preload 和远端 box 字段；本次未证明本机等价管线 | 已定位独立 Rust + LiveKit/WebRTC 管线 | 不能用 Grok 包内 VNC 字符串证明它与 Cue 同构 |
| 录制能力 | 本次未做同等录制路径验证 | 有独立 skill-recorder 模块与语音权限 | “未验证”不等于 Grok 没有 |
| 环境隔离 | accountScope、conversation 会话、审批记录 | profile/account 目录、profile socket、插件身份检查 | 两者隔离单位不同，均不自动等于 VM 隔离 |
| 对本机的依赖 | 需要宿主和系统权限 | 需要宿主和系统权限 | 都不能据静态结构声称合盖后仍能控制电脑 |

## 六、对 Dailybot 的可迁移设计判断

以下是基于上述证据提出的设计建议，不是 Dailybot 已实现状态，也不是复制专有实现的计划。

1. 保留现有 TypeScript/Node 与 RuntimePort。增加本机能力适配层即可，不必为了“接 Mac”把执行系统改成 Go。
2. 单独做有明确 Bundle ID 的 Swift helper，封装应用枚举、AX 树、截图、语义动作与受限输入；系统权限归属应稳定。
3. 第一阶段可以采用会话级 stdio JSON-RPC：容易由现有 Node 宿主管理生命周期，避免先维护常驻 socket 服务。
4. 产品层冻结 task/conversation、目标应用身份、批准范围、deadline 和取消语义。模型给出的 PID/路径/参数不能代替授权。
5. Shell、文件、浏览器、桌面操作是不同能力；即使 UI 都显示“这台电脑”，也应有各自的权限与回执。
6. 不要把 Electron renderer sandbox 或 QuickJS 沙箱当作整个本机执行环境的 OS 隔离。
7. 手机查看任务状态与手机实时控制电脑分开建设。后者才需要类似 Cue 的音视频/数据传输层，第一阶段可以仅回传截图和结果。
8. 动作发出后断连/取消要保留“结果未知”；不能因回复缺失重放点击、发送或付款等动作。

## 七、证据与复查

- [样本路径、大小与 SHA-256](artifact-identity.json)
- [G01–G06 / C01–C05 的归档成员、搜索词、行号与 UTF-8 字节位置](evidence-index.json)
- [Grok 原生导入符号](grok-native-imports.txt) / [动态链接库](grok-native-libs.txt)
- [Cue 原生导入符号](cue-native-imports.txt) / [动态链接库](cue-native-libs.txt)
- REA 输出、覆盖范围与运行记录见 [REA 运行说明](rea-results.md)。

归档成员定位以 ASAR 中的原始成员名为准；`/tmp/rea-app-comparison` 中的提取副本是临时辅助材料，可能被系统清理。
压缩 bundle 的一行可能很长，因此证据索引同时保留文件 SHA-256 与 UTF-8 字节偏移。
原生导入说明相关 API 可被调用，不等于某个具体场景已经执行该 API。

本次没有安装或启动 Hopper/Ghidra，没有进行运行时注入、网络中间人抓包、授权弹窗或账号操作。
完整原生函数控制流、真实云端调度、实际 TCC 授权与后台操作成功率仍未验证。

主调用链已由另一代理完成[独立只读核对](independent-review.md)。
