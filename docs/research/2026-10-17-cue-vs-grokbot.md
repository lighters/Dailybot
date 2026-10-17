# Cue 与 Grok Bot 设计对比，及对 Dailybot 的借鉴

日期：2026-10-17 · 对象：本机 `/Applications/Cue.app` 1.0.12（`ai.manus.agents`，Manus 出品）与 Grok Bot 0.71.2 · 前置材料：[Grok Bot Skill/Tools/Prompt](2026-10-16-grokbot-skills-tools-prompts.md)、[Grok Bot 架构与差距](2026-10-16-grokbot-architecture-and-gap.md)

## 方法与证据

- REA `analyze-javascript-application`（完整性策略 `record-and-continue`）：解析 687 个 JS 文件、5445 个模块，0 失败；76 个固定 IPC 通道、55 个主进程 handler，有 23 处校验 IPC 发送方。
- REA `inspect-go-binary`：`bin/sidecar` 和 `bin/manus-computer-operator` 都由 `github.com/monica/manus-cli` 构建（Go 1.26.4）；operator 依赖 40 个模块，其中包括 `manus-sandbox/.../executor-protocol`、`mcphost`、`sdk-mcp-go`、`connectrpc`、`mvdan.cc/sh`（shell 语法解析）、`jsonschema`。
- Cue 的 `main.cjs` 没有压缩，保留了 `packages/rpc/src/browser/...` 源码路径，内嵌了 166 个 protobuf 文件描述。我写了解码脚本，还原出 **136 个服务、1289 个方法**以及消息字段。
- 另外读取了 `addons/*/addon.json`、computer-use 运行时，以及 Go 二进制里的符号名和字符串。
- 没有抓包，也没有登录或读取 Cue 的用户数据目录。以下结论凡是基于服务和方法名、而非实现的，都标为“推断”。

## 一、整体技术架构

### 1.1 Cue

```mermaid
flowchart TB
  subgraph Desktop[Cue.app（Electron）]
    UI[Next.js 静态导出界面<br/>login/app/cloud-computer/screen-live-viewer…]
    MAIN[main.cjs<br/>Connect-RPC 客户端 + better-sqlite3 本地缓存]
    OP[manus-computer-operator（Go）<br/>executor：terminal/file/git/mcp/browser/screen/skill]
    SC[sidecar（Go）<br/>PTY 终端 + websocket]
    ADD[Addons（版本化 manifest）<br/>computer-use（socket MCP，QuickJS 代码模式）<br/>skill-recorder（stdio MCP）]
    NAT[native：screen-live-publisher / remote-input]
  end
  subgraph Platform[Manus 平台 api.manus.im · 136 个领域服务]
    SESS[session / project / canvas]
    AG[agents / agent-groups / agent-channels / agent-computer]
    SK[skill / team-skill / project-skill / hub]
    TR[triggers / schedule]
    KN[knowledge（记忆）]
    CN[connectors / apiproxy / addon-gateway]
    TEL[telecom 邮件/短信/电话]
    GOV[risk-engine / team 策略 / compliance / enterprise]
    SBXAPI[*SandboxService：沙箱内代码调用的平台 API]
  end
  subgraph Compute[执行环境]
    SBX[云沙箱（E2B / durable sandbox 配置）]
    CPC[CloudPC / Cloud Mac]
    LOCAL[用户自己的 Mac（LOCAL）]
  end
  UI <--> MAIN <--> Platform
  SBX -- 作为工具调用 --> SBXAPI
  OP -- executor-protocol --> Platform
  LOCAL --- OP
  NAT -. 手机/网页远程查看与控制 .- Platform
```

要点：

1. **平台是按领域拆开的大量服务，执行环境是沙箱。** 业务分布在 session、agents、skill、triggers、knowledge、connectors、telecom、webdev、team、enterprise 等独立服务里。凡是沙箱里的代码需要调用的平台能力，都有一个单独的 `*SandboxService`：`ScheduleSandboxService`、`TriggersSandboxService`（入参名就叫 `ToolCreateTriggerRequest`）、`AgentChannelsSandboxService`、`ConnectorsSandboxService`、`TelecomSandboxService`、`ProjectSandboxService`。**可以推断，模型的“工具”大多是沙箱内代码对这些接口的调用**，平台对外和对沙箱是两套接口，权限分开。
2. **Agent 明确区分三种电脑**：`AgentComputerType = SANDBOX | LOCAL | CLOUD`。沙箱有完整的状态机（创建、运行、暂停、恢复、迁移、重置…），云电脑另有 `CloudPCService`、`CloudMacComputerService`（创建、启动、恢复出厂、分配给团队）。用户自己的 Mac 通过 `AgentComputerService.AuthorizeComputer/RevokeComputer` 授权给 Agent。
3. **本机执行端是一个 Go 单体程序**，不是 Node：`manus-cli` 编译出 operator 和 sidecar 两个程序。operator 的 executor 按动作分类处理：terminal、file*、git、mcp、device JS、截屏、屏幕直播、skill catalog、workspace、browser。安全控制有：
   - 文件只能在授权根目录内访问，另有受保护路径和可写规则（`fileProtectedPaths`、`fileWritableRulePaths`）。
   - 写文件前先做恢复快照（`captureRecoveryActionLocked`）。
   - 需要隔离的任务在独立的 git worktree 里执行（`requiresIsolatedExecution`）。
   - 内置危险命令拦截清单（`rm -rf /*`、`/dev/disk` 等）。
   - 终端忙时，新命令只作为交互输入送入，不会当作新命令执行。
4. **能力以“插件”交付**：`addons/<id>/<version>/addon.json` 声明各平台的 helper 和 MCP 入口。computer-use 通过 socket MCP 暴露一个 `computer-use/js` 工具；skill-recorder 通过 stdio MCP 把演示录屏附到当前任务。插件按版本放目录，可以单独升级。
5. **跨端**：本机有屏幕直播推流（`manus-screen-live-publisher`）和远程输入（`manus-remote-input`）两个原生程序，界面有 `screen-live-viewer` 页面，说明手机或网页可以实时查看甚至操控用户的 Mac（推断）。
6. **客户端**：Next.js 静态导出加 Electron，本地用 better-sqlite3 缓存会话列表、事件和资源 URL，用 electron-updater 从 `download.cue.im` 更新。

### 1.2 两者架构对比

| 维度 | Grok Bot | Cue | 观察 |
| --- | --- | --- | --- |
| 底座来源 | Cursor 的 agent monorepo（`@anysphere/*`），产品层叠在编码 agent 上 | Manus 通用 agent 平台，Cue 是它的“个人 agents”客户端 | 两家都复用了已有的 agent 平台，没有为个人助手单写一个 |
| 后端形态 | 少数几个大服务（`GrokBotService` 约 300 个方法，另有 AgentStore、SandBox 等） | 136 个领域服务；对外和对沙箱的接口分开 | Cue 的边界更细，沙箱权限面更清楚 |
| 执行环境 | 每用户一个 Box（k8s pod），Box 里运行同一份应用包；另有 temporal agent | 沙箱（E2B / durable 配置）+ CloudPC/Cloud Mac + 本机，三种类型并列 | Grok 是“一人一台常驻机器”；Cue 是“按任务分配沙箱，另可绑定电脑” |
| 本机执行端 | Node 守护进程（local-exec-daemon），工具名枚举 | Go 单体（manus-cli），按动作分类，带文件和命令安全层 | Cue 的本机安全工程更完整 |
| 电脑操作 | 本机 `Computer` / `Screenshot` 工具；VNC 查看 Box | 版本化 addon，用 QuickJS 跑 JS 脚本批量操作，有调用预算；独立的 “Cue Computer Use.app” helper | Cue 采用“代码模式”，一次脚本完成多步操作 |
| 远程查看 | 查看云电脑 Box 的屏幕 | 用户本机屏幕直播加远程输入 | Cue 把手机看/控本机作为能力 |
| 配置与灰度 | 200 多个 Statsig 开关，prompt 可远程覆盖 | 版本化 sandbox runtime（`SandboxRuntimeService`）和 addon 版本 | Grok 用开关灰度；Cue 用版本灰度 |
| 客户端 UI | React + Vite（renderer），共享 UI 包 | Next.js 静态导出 | 都是 Web 界面套壳 |
| 本地数据 | agent-store 同步器（S3 预签名、文件锁） | better-sqlite3 只做缓存 | 两者都以服务端为准 |

## 二、选型差异

| 选型点 | Grok Bot | Cue | 背后取舍 |
| --- | --- | --- | --- |
| 桌面外壳 | Electron 42 + Squirrel | Electron + electron-updater（generic provider） | 两家都没选 Tauri，换取 Node 生态与成熟的更新方案 |
| 本机执行语言 | TypeScript / Node | Go（单二进制、`creack/pty`、`mvdan.cc/sh`） | Go 便于分发、内存小、做系统级安全控制方便 |
| RPC | Connect-RPC + protobuf-es | Connect-RPC + protobuf-es（Go 端 connectrpc） | 一致 |
| 工具协议 | 内部 agent 协议 + MCP | 内部 executor-protocol + MCP（mcphost、sdk-mcp-go） | 两家都把 MCP 当作扩展层，核心工具走自有协议 |
| 电脑操作模型 | 每步一次工具调用 | 代码模式：模型写 JS，在 QuickJS 沙箱中执行，`__budget` 限制调用次数 | 代码模式减少往返，适合多步 UI 操作 |
| 沙箱 | 自建 pod（Box） | E2B 等托管沙箱 + 自有 durable 配置 | Cue 把沙箱当作可以替换的资源 |
| 可观测性 | OTel + Sentry | OTel（Go 端）+ Sentry + Prometheus 指标 | 一致 |

## 三、Tools 内置

### 3.1 Cue 的工具面（推断：由沙箱 API 和本机 executor 组成）

| 类别 | 能力 | 证据 |
| --- | --- | --- |
| 定时 / 触发 | 定时任务 CRUD；触发器 CRUD、试运行、立即运行一次、预览时间表、数据 API 列表 | `ScheduleSandboxService`、`TriggersSandboxService` |
| 多 Agent | 列出和读取频道、发送频道消息、标记已读；创建和关闭群组 | `AgentChannelsSandboxService`、`AgentGroupsSandboxService` |
| 连接器 | 列出连接器、获取运行时配置、推送 OAuth 链接、写入/清理令牌、上传 MCP manifest、**按工具扣点前预检和扣点** | `ConnectorsSandboxService` |
| 通信 | 发邮件、读邮件；短信；通话记录与录音 | `TelecomSandboxService`、`OrchestratorSandboxService` |
| 项目资料 | 读取项目、文件和权限 | `ProjectSandboxService` |
| 生成类 | 图片生成、幻灯片模板、截图与格式转换、网站开发与托管、视频编辑 | `AddonGatewayService`、`WebDevService`、`VideoEditingService` |
| 本机 / 电脑 | terminal、file（list/read/write/search/rename/remove…）、git、MCP、浏览器（受限域名、临时输入）、截屏、屏幕直播、computer-use JS（`get_app_state`、`find_elements`、`click`、`type_text`、`press_key`、`scroll`、`drag`、`set_value`…） | operator 符号名、computer-use 运行时 |
| 演示录制 | `skill-recorder`：把桌面操作演示录下来，附到当前任务 | addon manifest |

### 3.2 对比

| 方面 | Grok Bot | Cue |
| --- | --- | --- |
| 工具定义方式 | 121 个产品工具名加服务端下发的描述 | 平台沙箱 API + executor 动作 + MCP；工具描述主要在服务端（推断） |
| 外部动作治理 | 对外发送工具清单、发送前自动审阅、循环检测、出网策略 | 风控引擎（`RiskEngineService`）、团队连接器策略、沙箱策略、团队域名过滤和黑名单、**按工具扣点** |
| 电脑操作提示 | 不在客户端 | addon manifest 和指南写明：操作前要宣告会接管整个屏幕，请用户暂停操作并同意；先查状态，不主动申请权限；用户取消或撤销就立即停止，不重试 |
| 本机文件安全 | 按机器授权（Never/Ask/Always） | 授权根目录、受保护路径、写前快照、worktree 隔离、危险命令拦截 |

## 四、Skill 内置

| 方面 | Grok Bot | Cue |
| --- | --- | --- |
| 归属 | 按 Bot 绑定，来源 AGENT/PLUGIN/REPO/MANAGED | `SkillOwnerType`：USER、OFFICIAL、TEAM、PROJECT、APP_OAUTH、DEVICE、HUB |
| 分级 | 无 | `SkillType`：DEFAULT、ESSENTIAL、PRO |
| 作用范围 | 无显式字段 | `SkillSessionScope`：全部 / 主会话 / 协调者主任务 / 协调者子任务 / 普通会话等组合 |
| 版本 | 快照发布 | `ListSkillVersions`、`RestoreSkillVersion`、`UpdateHubSkillToLatest`；有最低和最高架构版本限制 |
| 市场 / Hub | 插件市场 | Skill Hub：从 GitHub 导入，许可证识别（MIT/Apache/BSD/CC…），审核结论 APPROVE/REVIEW/BLOCK，发布状态，被拦截原因（缺标签、缺描述、许可证被拒…） |
| 本机 Skill | 本机扫描 `SKILL.md` | 设备上报 Skill（`ReportDeviceSkills`），官方 Skill 同步到本机，按 checksum 校验并支持按版本覆盖；`device_capable` 标记只能在本机运行的 Skill |
| 开关 | 按 Bot 启用 | 全局 `ToggleSkill`，项目级开关，项目成员偏好，团队可以强制添加（`team_skill_force_add`）或隐藏 |
| 演示生成 | 文档描述了录制生成 Skill 草稿 | `skill-recorder` addon 实际交付 |
| 官方内置 | 客户端只有 3 个 Cursor 共享 Skill | `GetBuiltinKnowledge`、官方 Skill 同步列表；具体内容由服务端下发，客户端看不到 |

## 五、基础能力设计

| 能力 | Grok Bot | Cue | Dailybot 现状 |
| --- | --- | --- | --- |
| Agent 模型 | Bot：名称、描述、Skill、插件、MCP 权限、声音、头像 | `Agent { instruction, skill_uids, connector_uids, pc_id, email, phone_number, enable_payment, addon_selection }`；`is_manus` 标记主助手 | Bot：名称、职责、`web` 开关 |
| 记忆 | RecallMemory、UpdateMemory、推广到团队 | `Knowledge { content, trigger, usage_type: USE_WHEN / ALWAYS_USE, enabled }`；**模型产生的是 `KnowledgeEvent`（待定 / 接受 / 拒绝），由用户确认后才成为记忆** | 滚动摘要；R4-01 计划 |
| 定时与触发 | Routine，加 Slack/GitHub 等事件 | `Trigger`：`configuration.instruction`；`target` 指定投递到已有会话或新建会话；`fixed.entries[]` 包含来源、事件类型、过滤组和条件、时间表（interval/cron/once）、绑定（邮箱、Slack 频道、连接器资源、桌面文件夹）；`script` 可以写代码触发；带执行记录（材料、匹配数、失败阶段、未读）、试运行、webhook 凭据轮换、`auto_confirm` | Routine（定时）；R2-06 计划事件触发 |
| 多 Agent | Room 由服务端调度成员轮次；子 agent | 频道（多个 Agent 在一个会话）、群组；会话类型分为协调者主任务和子任务 | 单个 Bot 交办；R3 计划 |
| 项目 | 无显式项目 | `ProjectService`：项目文件、成员、项目指令可以回滚版本、项目 Skill | 无 |
| 计量 | 订阅加按量计费 | 积分；**工具调用扣点前先预检** | 只按模型请求计预算 |
| 企业 | 团队管理员策略 | 连接器策略、风控、合规导出、SSO、域名过滤、企业密钥 | 单用户 |

## 六、对 Dailybot 的借鉴

ROADMAP 已有的条目（R1-07 工具注册表、R2-05 Skill、R2-06 事件触发、R4-01 记忆、R6-03/R6-04 电脑操作）不重复列出；以下只列 Cue 带来的**新增或修正**。编号是建议，写入 ROADMAP 前需要确认。

### 可以直接列入

| 建议 | 内容 | 来自 Cue 的依据 | 关联 |
| --- | --- | --- | --- |
| **R4-01 修正：记忆采用“提议 → 用户确认”** | 模型只能产生 `MemoryProposal`（待定 / 接受 / 拒绝），用户接受后才写入 `MemoryItem`；记忆增加 `usage: always / when(条件)` 字段，“when” 类只在条件匹配时注入。 | `KnowledgeEvent`、`KnowledgeUsageType` | 与 AGENTS.md“推断保留待核”一致，比原计划的“明确陈述直接生效”更保守 |
| **R2-06 修正：统一的触发器模型** | 把 Routine 的时间表和事件统一为 `TriggerEntry { source, eventType, filter: 条件组, schedule: interval/cron/once, binding }`。投递目标可以是已有会话或新建会话；提供试运行（不调用模型）、时间表预览、执行记录（材料、匹配数、失败阶段、未读）。脚本触发暂不做。 | `TriggerConfiguration`、`TriggerExecution`、`DryRunEntry`、`PreviewSchedule` | 依赖 R2-02 首个 Connector |
| **R2-05 补充：Skill 作用范围和版本恢复** | Skill 增加 `scope: chat / delegation / routine`，交办出去的子任务只能看到允许子任务使用的 Skill；保留历史版本并可以恢复。 | `SkillSessionScope`、`RestoreSkillVersion` | 与 R2-05 已规划的冻结版本一致 |
| **R1-10（新）工具调用计量** | `RequestBudget` 账本增加工具调用这一类（先覆盖 `web_search`、`web_fetch`）：调用前预检、执行后记账，和模型请求预算分开显示；没有可靠费用依据时只记次数，不显示金额。 | `PrecheckToolCredit`、`ChargeToolCredit` | 遵守 AGENTS.md“请求数预算不等于费用” |
| **R6-04 补充：本机执行安全层** | 文件只在授权根目录内访问，另有受保护路径；写文件前做恢复快照，可以撤销；需要隔离的任务在独立 worktree 执行；终端忙时不把新指令当命令执行；危险命令清单配合 shell 语法解析（Cue 用 `mvdan.cc/sh`，Node 端可以评估等价方案）。 | operator executor 的符号和字符串 | Dailybot 的 `local-files` 已有根目录授权，可以先补“写前快照” |
| **R6-02 补充：电脑操作的代码模式与接管告知** | 电脑操作采用“观察 → 计划 → 批量执行 → 验证”的循环，用受限 JS 脚本一次执行多步，每次执行有调用次数预算；GUI 输入前告知会接管屏幕，并取得用户同意；用户取消或撤销后立即停止，不重试。 | computer-use addon 的 manifest 与指南 | 依赖 R6-01 |

### 列入设计、暂不开工

| 主题 | 设计要点 | 来自 Cue 的依据 |
| --- | --- | --- |
| **能力插件化** | 电脑操作、演示录制等重能力做成版本化插件（manifest 声明 helper 程序和 MCP 入口），独立于主程序升级；插件不自带授权，仍然经过 Gateway。 | `addons/<id>/<version>/addon.json` |
| **执行端类型显式化** | Bot 绑定的执行端分为宿主、本机、未来的云电脑三种，授权和撤销按执行端分别管理；与 Grok Bot 的“出站长连接”形态合并设计（R5-00 / R6-04）。 | `AgentComputerType`、`AuthorizeComputer` |
| **平台 API 对模型和对用户分开** | 工具使用单独的“沙箱 API”接口集合，与用户端 HTTP API 分开校验和审计，避免模型借用户接口扩权。 | `*SandboxService` |
| **项目层** | 项目包含资料、指令版本、成员和项目 Skill，Bot 和 Routine 可以归入项目。适合 M2 之后有多个会议系列的场景。 | `ProjectService` |
| **手机查看本机屏幕** | 手机或网页实时查看本机执行的屏幕，必要时人工接管。 | screen-live-publisher、remote-input |

### 不建议列入

- Skill Hub 的公开市场、许可证审核和社区发布：Dailybot 是单用户产品，目前没有这样的分发需求。
- 电话号码购买、短信、通话；钱包支付；网站开发与托管、视频编辑：与“会议资料 → 成果 → 跟进”主线无关。
- 脚本触发器（用户或模型写代码判断是否触发）：需要沙箱执行环境，等 R5-00 有结论后再评估。

## 限制

- 服务和消息定义只能说明接口存在；“模型工具由沙箱 API 组成”“手机远程控制本机”等是推断。
- 主 agent 的 prompt 不在 Cue 客户端里；客户端里能看到的 prompt 性质文本只有 computer-use 的 manifest 描述和操作指南（本文只转述要点）。
- 只分析了 macOS 客户端 1.0.12，没有看服务端和移动端。
