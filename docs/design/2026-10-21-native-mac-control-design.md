# Mac 本机操作：现状与原生 GUI 第一阶段方案

日期：2026-10-21。状态：设计草案，未实施。现状核对基线：`1daa927`。
本次只检查仓库并编写方案，没有启动目标应用、申请系统权限或修改运行设置。

> 后续范围已扩展：用户要求整合 Grok Bot 与 Cue 的完整电脑能力。请以
> [完整电脑能力方案](2026-10-21-computer-platform-design.md)为当前设计入口。
> 本文保留早期方案背景；TextEdit 限定、首期排除脚本/远控/录制等取舍不再代表最终目标。

## 1. 仓库已有内容

| 层次 | 当前事实 | 入口 |
| --- | --- | --- |
| 本机连接设计 | 2026-10-19 已设计并实现本机 shell；原生 GUI 明确排除在外 | [原设计](2026-10-19-local-computer-design.md) |
| 正式执行链 | bootstrap 创建 ComputerCapability、恢复状态并注入 PiAdapter，工具名 run_command | `src/app/bootstrap.ts`、`src/runtime/pi-adapter.ts`、`src/tools/computer-tool.ts` |
| 执行与审批 | LocalExecutor 启动登录 shell；支持逐条确认、取消、超时、输出限制、审计、重启后结果未知 | `src/computer/{capability,commands,executor,risk,settings}.ts` |
| 设备权限 | 设置、批准、停止仅本机回环请求允许；配对手机可读状态 | `src/devices/access.ts`、`src/api/routes.ts` |
| 桌面端 | Tauri 2 薄客户端，Node launchd 宿主独立运行 | `desktop/src-tauri/` |
| GUI 规划 | R6-04 已要求独立签名原生 helper、应用名单、租约、可见指示与停止 | [路线图](../../ROADMAP.md) |
| 验收 | 已有 Faux + 真实子进程、HTTP、恢复及浏览器验收记录；真实模型和安装后的桌面命令闭环仍待验收 | [验收记录](../operations/local-computer-acceptance.md) |

现有设置为 `always / ask / off`，默认 ask，作用于所有 Bot 的 shell。没有 GUI 独立授权、原生 helper、截图或 Accessibility 执行实现。
当前宿主已经在这台 Mac 上，“连接本机”无需先建云端设备注册、WebSocket 或远程桌面。

需保留的边界：命令 cwd 在 home 下不代表文件访问被限制在 home；关键词风险匹配也不是沙箱。localhost 检查限制的是其他设备，不能阻挡同用户本机进程。
历史验收记录列过 capability_calls 对账不精确等问题；2026-10-21 复核 `530e32a` 时，源码已按命令 id 精确结算，仅旧随机 id 有兼容兜底。其他历史问题应逐项查源码，不能直接当作当前缺陷；新增 GUI 仍按精确 actionId 结算。

## 2. 从 Grok Bot / Cue 取舍

依据：[本地安装包研究与证据边界](../research/grok-cue-local-computer-2026-10-21/README.md)。
两份本地样本完整性校验异常，因此这些发现用于架构参考，不作为官方发行包或运行效果证明。

- 采用 Grok 的“宿主 → stdio 原生 helper”、按任务与目标应用约束的思路，保留 Dailybot 的 Node/Pi/Tauri。
- 参考 Cue 将设备连接、电脑操作与实时远控分开的设计；本期仅增加电脑操作。
- 不增加 Go operator、QuickJS 脚本环境、WebRTC 视频流、第二套 agent loop 或第二个数据库宿主。
- 不把 `src/capabilities/gateway.ts` 直接当现成主链：它依赖独立 WorkContext。新能力接正式 PiAdapter 和任务记录，复用 ProductStore 与预算。
- 已接入的 `src/connectors/framework/actions.ts` 可借鉴“先记录、确认、撤权复核、结果未知”；其远端 marker 对账依赖服务 API，不能直接用于 GUI 点击。

## 3. 推荐架构

```mermaid
flowchart TD
  UI[Tauri / 本机 Web] --> Host[现有 Fastify / 单 Node 宿主]
  Phone[配对手机：状态] --> Host
  Host --> Pi[现有 RuntimePort / PiAdapter]
  Pi --> Shell[现有 run_command / ComputerCapability]
  Pi --> GUI[新增 NativeComputerCapability]
  GUI --> Policy[任务授权 / 应用与文档范围 / 桌面独占租约]
  Policy --> Ledger[ProductStore：会话、授权、动作、证据元数据]
  Policy --> Bridge[NativeComputerPort / 受控 stdio]
  Bridge --> Helper[独立签名 Swift helper.app]
  Helper --> AX[Accessibility：控件读取与有限动作]
  Helper --> Capture[ScreenCaptureKit：目标窗口图像]
```

宿主管业务身份、预算、审批和持久状态；helper 管系统权限、真实目标复核和原生动作。模型不能提供可信 taskId、botId、授权票据或自行选择任意 PID。
helper 无模型凭据、不联网、不开 TCP 端口、不访问 Dailybot 数据库、不提供 shell/脚本执行。

建议采用版本化 JSON-RPC stdio，小型固定方法集；第一阶段不要求实现通用 MCP server。以后需要 MCP 时适配传输，不改变授权语义。
启动时使用继承管道交接一次性随机握手值，不通过命令行暴露；校验 helper 安装路径、签名与协议版本。该措施防误接和串线，不宣称防御同用户恶意程序。
只允许一条活动桌面操作会话；即使每个任务分配独立 helper，也必须共享一个桌面输入租约。第一阶段建议按活动会话启动一个 helper，任务结束退出。
helper 自带可见运行/停止界面，不能把停止能力只放在可能已关闭的 Tauri 窗口里。关闭或丢失指示界面时停止接受新动作。

## 4. 第一阶段范围：一个受限应用闭环

第一阶段是“原生 GUI 第一阶段”，已有 shell 不重复建设。
建议以 TextEdit 的单个新建临时文档验证闭环：用户选定目标 → 读取文档 → 生成修改提议 → 本机确认 → 写入 → 重新读取核对 → 用户接管。
只操作该会话创建的文档；保存、覆盖、打开其他文件、联网发送暂交给用户。是否打开了正确目标必须在 helper 内确定，不能只依赖模型描述。

| 能力 | 本期范围 |
| --- | --- |
| 环境状态 | helper 版本、系统授权状态、会话是否可用；未授权时不给绿色可操作状态 |
| 目标选择 | 用户本机选择允许的应用；初始执行白名单只开放 TextEdit 的受控文档流程 |
| 观察 | 目标文档可访问控件与文本；按需目标窗口截图，不连续录屏、不采集音频 |
| 修改 | 有语义的固定动作：创建临时文档、替换明确范围的文本、读取修改结果；每个修改提议确认后执行 |
| 接管 | 可见指示、一键停止、撤销本次授权；前台目标变化或用户介入时暂停 |
| 结果 | 修改前后摘要、核对结果、失败/未知状态；API 返回成功不等于业务核对成功 |

不开放任意坐标点击、全局快捷键、任意控件 AXPress、通用 AppleScript。这些动作可能触发发送、支付或打开终端，不能仅凭应用白名单判断安全。
第一阶段用应用适配器明确可执行动作。若 TextEdit 的文档身份与 AX 语义在目标系统不能可靠验证，应先完成只读阶段并记录缺口，不降级成盲点坐标点击。
截图先用于用户预览与证据；模型主链使用结构化 AX 文本。若要让模型看图，必须另验当前 provider、Pi 工具图片传输和持久化兼容，不能把当前文本工具返回当成视觉链已接通。
暂不包括 Routine 无人值守 GUI、子 Bot 自动继承、浏览器账号操作、跨公网连接、远程桌面、流程录制、自动安装与文件沙箱。

## 5. 权限控制

### 三层权限取交集

1. **系统权限**：只有 helper 请求 Accessibility；截图需要按 macOS 实际流程授予采集权限。Node/Tauri 不申请这些权限；本期不申请 Apple Events、完全磁盘访问、麦克风、摄像头。
2. **产品授权**：GUI 默认关闭，独立于 shell always/ask/off。仅本机用户可开启、选择目标与确认修改。授权绑定 botId、taskId、应用标识及当前进程实例、窗口/文档、允许动作、有效期和版本；不继承给新 Bot、子任务或 Routine。
3. **每次执行复核**：宿主查可信任务状态与授权版本；helper 查目标仍存在、身份未变、元素/文档仍属于目标、授权未过期、租约仍有效。失配即暂停，不能自动换窗口。

建议初始上限：每次会话 10 分钟、最多 20 次改变界面的动作、每个动作超时 10 秒；观察结果超过 5 秒或目标状态变化必须重新观察。作为可测试的命名配置，不是已实现参数。
一个修改确认绑定完整参数摘要和目标状态指纹；模型随后换文本、窗口、范围或操作类型必须重新确认。第一阶段没有“GUI 始终允许”。
密码管理器、终端/IDE、系统设置、Dailybot 自身与银行类应用不开放；仅靠黑名单不能覆盖所有高风险程序，所以默认拒绝白名单外所有应用。
观察权限也意味着读取内容；用户确认时说明选定窗口的文本可能发给当前模型服务。安全输入字段不读；截图不得声称能自动识别所有敏感内容，用户应选择无敏感内容的目标文档。

### Shell 与 GUI 的共同边界

保留用户既有 shell 设置，但进入 GUI 会话前必须先等待已有 shell 命令结束，并在本机执行协调层暂停新 shell 准入，不能只对当前 Bot 隐藏工具。
GUI 任务结束后再释放该互斥限制；其他 Bot/Routine 的命令应显示等待原因。
这仍不能撤销既有命令创建的脱离进程组后台程序，也不隔离用户自己启动的程序。产品不能因此宣称 macOS 级应用隔离；强隔离需要独立账号/沙箱/虚拟化方案，另行设计。
手机本期只能查看脱敏状态；不下发截图、AX 全文或输入内容，不批准 GUI 操作。是否允许手机紧急停止后续单独设计，保持当前本机批准规则。

## 6. 状态、恢复与证据

- 沿用 ProductStore 和现有 Task/Run/预算，不增加调度器。新增 GUI 会话/授权/动作记录，避免把 JSON 动作塞进 shell command 字段。
- 动作 ID 从 runId + toolCallId + 动作序号派生。先原子写 pending_approval，再确认与准入；dispatch 前持久化 dispatching。
- 状态：pending_approval → approved → dispatching → succeeded / failed / outcome_unknown；另有 denied / expired / cancelled。保存精确调用关联、冻结参数、授权版本、前后证据引用和时间。
- helper 回执与业务核对分开。中断、失联、超时不代表操作没发生；无法确认的动作保留 outcome_unknown，绝不自动重新输入。
- 恢复时所有旧 GUI 授权和租约失效；新进程不能沿用旧 PID/窗口/元素编号。用户重新选目标并决定是否核对或继续。
- 取消阻止后续动作；已经完成的修改不能虚报撤销。第一阶段不承诺自动回滚。
- 截图按需生成，默认不持久保存原始图像；审计保存最小元数据和核对摘要。显式保留证据时才写私有数据目录，设置清理期限，不进入仓库或普通日志。

## 7. 模块改动清单

下列新增路径是提案，不表示仓库已有这些文件。

| 模块 | 建议改动 |
| --- | --- |
| `src/computer/` | 保留现有 shell ExecutorPort；新增 `native-capability.ts`、`native-port.ts`、`native-policy.ts` 和 GUI 会话/动作存储；增加 shell/GUI 准入互斥 |
| `src/tools/` | 新增 `computer-observe`、`computer-act` 工具适配；registry 增加 GUI effect，首期仅用户聊天来源；写动作 replay unsafe |
| `src/app/bootstrap.ts` | 构造 helper bridge、GUI capability、共享协调器和恢复逻辑，关闭宿主时撤销会话 |
| `src/runtime/pi-adapter.ts`、`instructions.ts` | 注入真实工具与能力状态；模型参数不承载授权；保持 Pi 为唯一执行循环 |
| `src/storage/migrations.ts` | 新增 GUI 表/索引与精确调用关联；旧 shell 行及设置保持原义，缺失 GUI 设置按关闭处理 |
| `src/api/routes.ts`、`src/devices/access.ts` | 新增授权/观察/动作审批/停止接口；本机校验与来源校验；配对手机返回脱敏投影 |
| `desktop/native-helper/`（新增） | Swift app：权限引导、AX、窗口截图、TextEdit 适配、目标验证、运行指示/停止、stdio 协议 |
| `desktop/src-tauri/`、`scripts/package-payload.ts`、`scripts/release.ts` | 打包独立 helper、稳定签名身份、版本兼容与升级回退；Tauri 仅引导打开权限界面 |
| `web/src/ComputerSettings.tsx`、`ComputerStatus.tsx`、聊天卡片 | 显示 GUI 独立状态、目标授权、动作确认及停止；沿用已有入口，更新 Design/panel 合同，不增加重复入口 |
| `tests/` 与操作验收文档 | 权限负例、竞争、参数替换、撤权、helper 崩溃、真实 macOS 闭环；不把 mock 当系统权限验收 |

数据库采用加法迁移，升级前备份；旧版本回退仅在 GUI 停止且数据库兼容验证通过时进行，不能重放待执行动作。helper 协议不兼容时明确不可用。

## 8. 实施顺序与通过标准

1. **只读原型**：隔离数据目录和独立签名 helper，验证实际 TCC 权限归属、目标窗口捕获、AX 文档身份、退出/更新后权限行为。Node/Tauri 权限列表不应被误授；不符合时先调整进程启动/安装方案。
2. **受限写入**：接通授权、精确动作账本、桌面租约、shell 互斥及 TextEdit 固定动作；保留观察→提议→批准→执行→核对闭环。
3. **验收再开放**：真实模型、安装后的 Dailybot、真实 TextEdit 和临时文档；核对成功内容，并覆盖拒绝、超时、权限撤回、切换窗口、双 Bot 竞争、重复确认、helper/宿主强杀、休眠与恢复。

必须验证动作前后强杀不会重复输入，失去授权/指示界面不会继续操作，配对手机不能读敏感观察或批准，旧 shell 流程不回归。
安装包签名与权限在升级后是否保留必须实机测试；现有自签发布不能据此宣称 Developer ID 公证完成。
交付结论分别记录静态检查、自动化检查、真实系统权限、真实模型与已安装客户端验证。本次仅完成现状检查和设计草案。

## 参考

- [Apple ScreenCaptureKit 示例](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-in-macos)：系统捕获与授权的实现参考。
- [Apple AXIsProcessTrustedWithOptions](https://developer.apple.com/documentation/applicationservices/1459186-axisprocesstrustedwithoptions)：检查当前进程的辅助功能信任状态。
- [已有 shell 设计](2026-10-19-local-computer-design.md)、[shell 验收](../operations/local-computer-acceptance.md)、[Grok/Cue 静态研究](../research/grok-cue-local-computer-2026-10-21/README.md)。
