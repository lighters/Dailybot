# Grok Bot 技术架构与 Dailybot 的 Tools / Skill 对比

日期：2026-10-16 · 基线：Dailybot `b7349e7`，Grok Bot 0.71.2 · 前置材料：[Skill/Tools/Prompt 逆向](2026-10-16-grokbot-skills-tools-prompts.md)

证据来自 REA 静态分析加解包检索，范围包括 `package.json` 依赖、Connect-RPC 服务描述、协议消息和 Statsig 回退配置。标“推断”的结论没有直接代码证据。

## 一、Grok Bot 技术架构

### 1.1 总体分层

```mermaid
flowchart TB
  subgraph Clients[客户端（薄）]
    D[桌面 Electron<br/>renderer + main]
    M[手机 App<br/>sand_mobile_*]
    W[Web 文档/Canvas 分享]
  end
  subgraph Control[控制面 api2.cursor.sh · Connect-RPC]
    GB[GrokBotService<br/>约 300 个方法]
    AS[AgentStoreService<br/>文件/文档/锁/分享]
    SB[SandBoxService<br/>云电脑生命周期]
    AI[AiService / Dashboard<br/>模型、MCP、计费、插件、Skill]
    FF[Statsig 动态配置<br/>含 prompt 覆盖]
  end
  subgraph Runtime[执行面]
    BOX[每用户 Box（云电脑 pod）<br/>/home/box，同一应用包以 box 模式运行]
    TMP[Temporal agent<br/>短生命周期、有 scope]
    VOICE[语音 harness<br/>wss://api.x.ai realtime]
    ROOM[群聊 Room / 会议 Bot]
  end
  subgraph UserMachine[用户电脑（可选）]
    LED[local-exec-daemon<br/>Shell/Read/Computer/Screenshot/Skill]
    IM[messages-worker<br/>iMessage]
    HLP[sand-op-launcher 1Password<br/>sand-webauthn-signer 通行密钥]
  end
  Clients <--> Control
  Control <--> Runtime
  LED -- 出站长连接 Watch/Poll/Submit --> GB
  Runtime -- 外部 MCP/Slack/Teams/邮件 --> EXT[外部服务<br/>托管 MCP 路由 api.cursor.com/rest-mcp]
```

### 1.2 关键组成与证据

| 组成 | 做法 | 证据 |
| --- | --- | --- |
| 单体 monorepo、共享 agent 底座 | 依赖 `@anysphere/agent`、`agent-core`、`agent-exec`、`agent-kv`、`agent-store-sync`、`agent-summarization`、`agent-transcript`、`grok-bot`、`grok-bot-harness`、`voice-call-harness`、`mcp-core`、`local-exec`、`shell-exec`、`messages-mac` 等 workspace 包。Grok Bot 与 Cursor 共用 agent 循环和工具协议。 | `package.json` |
| 控制面 RPC | `aiserver.v1.GrokBotService` 承载产品对象：Bot、模板、Skill、插件、MCP 权限、任务、Routine、记忆、邮箱、Vault、Room、会议、Slack/Teams 安装、通行密钥支付审批、管理后台。另有 `AgentStoreService`、`SandBoxService`、`AiService`。 | `proto.cjs` 中的服务描述 |
| 云电脑 Box | 每个用户一个 pod，支持 Ensure、Recreate、Hibernate、Snapshot、Restore、迁移、定时升级。Box 内跑同一份应用包（`/home/box/sand-data`、`agent-data`），agent 是 Box 里的进程。 | `EnsureSandBox`、`AdminSnapshotSandBoxStore`、`WatchSandBoxMigration`、`main.cjs` 路径常量 |
| 两类 agent | `box`（常驻、绑定 Box）与 `temporal`（带 scope 的临时 agent，可拒绝创建）。`grok_bot_temporal_harness` 是新 harness 的灰度开关。 | `node-agent-coordinator` 中的 `kind: box / temporal`、`CreateGrokBotTemporalAgent` |
| Agent Store | 文件、文档、附件通过预签名 S3 读写，支持分片上传、文件锁（acquire/renew/release）、墓碑与撤销删除、版本审计和分享。客户端本地有同步器（`agent_store_sync_client_config` 有几十项调优参数）。 | `AgentStoreService` 的 25 个方法 |
| Transcript | 服务端存储对话条目：`CommitGrokBotTranscriptEntries`、`WatchGrokBotTranscripts`，各端订阅同一事实源；`sand_transcript_store_first` 灰度切换为以存储为准。 | RPC 方法、开关 |
| 用户电脑接入 | 本机守护进程用 `RegisterSandMachine` 注册，然后带 `machine_id + credential` 建立出站流 `WatchGrokBotUserComputerRequests`（connected/notify/heartbeat），通过 `Poll/Submit...Responses` 取请求、交结果。本机不开监听端口。每台机器有本地工具权限（Never/Ask/Always），由 `ResolveGrokBotLocalToolPermission` 审批。 | daemon 协议消息、`UpdateSandMachineLocalToolPermission` |
| 本机特权分离 | 1Password 和通行密钥签名各自是独立的原生程序；iMessage 由单独的 `messages-worker` 读取。 | `dist/native/*`、`local-exec-daemon/messages-worker.cjs` |
| 群聊与会议 | Room 由服务端调度成员轮次（`RequestGrokBotRoomMemberTurn` / `DeliverGrokBotRoomMemberTurnResult`）；会议 Bot 由服务端加入并带头像，转录与摘要分版本保存。 | RPC 方法、`sand_pitman` |
| 语音 | 前台用一个独立的实时语音模型，配专用 prompt 和 4–5 个工具，通过 `send_task` 把活交给 Bot 的主 agent，结果以 `work_landed` 异步回流。语音密钥用 `MintSandVoiceCallSecret` 临时签发，只允许连接 `wss://api.x.ai/`。 | `voice-call-harness`、`X$.DIALABLE_ORIGIN` |
| 连接器 | 主要走 MCP：一部分是托管 MCP（Gmail/Outlook/日历经 `api.cursor.com/rest-mcp`），一部分是官方远程 MCP（`mcp.slack.com`、`*mcp.googleapis.com`）。Slack/Teams 以 App 形式安装。每个 Bot 单独设置 MCP 工具权限，并记忆“总是允许”。 | 发送标注配置、`SetGrokBotMcpToolPermissions`、`ClearGrokBotConnectorAlwaysAllow` |
| 策略层 | 多层叠加：工具 allowlist（`sand_tool_allowlist`）、管理员内置工具策略、发送前自动审阅（可由管理员强制）、循环检测（off/shadow/on）、出网策略和隧道（`GetGrokBotEgressPolicy`、`sand_box_egress_tunnel`）、花钱前用通行密钥审批、虚拟卡。 | 开关与 RPC |
| 远程配置 | 200 多个 `grok_bot_*`/`sand_*` 开关和动态配置，每项都有本地回退值，主 prompt 也能远程覆盖，可以不发版迭代。 | `main-app.cjs` 中的 Statsig 回退配置 |
| 可观测性 | OpenTelemetry、Sentry、进程与堆指标；网络诊断按链路分类：api / auth / computer-* / updates / feature-flags / telemetry / voice-realtime。 | 依赖与 `upt` 链路列表 |

### 1.3 架构要点

1. **状态和执行都在服务端，客户端很薄。** 桌面端只是一个可以接入的“机器”。合上电脑后 Bot 能继续运行，是因为执行在每个用户的云电脑 Box 里，不在桌面进程。
2. **一套 agent 循环，产品能力往上叠。** 产品工具（121 个）只是工具名枚举，加上服务端下发的定义，再用开关控制是否可用；Cursor 的通用工具（Shell/Read/Edit/MCP/Task…）在同一个循环里。
3. **“谁能执行”拆成多个执行端**：Box（默认）、用户电脑（反向连接，按机器授权）、托管 MCP（外部账号）、语音前台（只转交）。工具调用时用 `machineId` 指定在哪执行。
4. **前台和后台是两个 agent。** 语音和后续的实时交互由轻量前台模型处理，只负责对话和转交，重活交给后台 Bot，结果异步回来。
5. **治理不靠关键词，靠工具元数据和策略层**：对外发送工具清单、自动审阅、循环检测、出网策略、花钱审批，每层可以独立开关或观察（shadow）。

## 二、Tools 对比

| 能力域 | Grok Bot | Dailybot 当前 | 差距判断 |
| --- | --- | --- | --- |
| 创建/管理 Bot | CreateAgent、UpdateAgent、SetPrimaryBot、模板库（版本化、可从模板创建） | `create_bot`（受正则意图守卫）、2 个写死模板 | 模板可以版本化，并携带 Skill |
| 交办子任务 | MessageSubagent、CheckSubagent、StopSubagent、WakeParent（子任务完成后唤醒父任务） | `delegate_to_bot`，同步等待单个子任务 | R3 需要异步交办加查询/停止/唤醒 |
| 任务/计划可见 | UpdateTodos、CreatePlan、CreateTask、UpdateTask | 步骤时间线来自运行时投影，模型不能主动维护计划 | 加一个可显式维护的待办工具 |
| Routine | UpdateRoutine | `manage_routine` | 基本对齐；缺事件触发（已在 R2-06） |
| 资料/文档 | ListDocuments、ReadDocument、WriteDocument、WriteDocumentAsset、EditCanvas | `library_search`、`library_read`（只读） | 缺 Bot 写资料（草稿/新版本） |
| 记忆 | RecallMemory、UpdateMemory、SortMemories、PromoteMemoriesToTeam | 只有滚动摘要 | R4-01 需要配套工具 |
| 会话检索 | SearchConversations（含 `if_missing` 判断） | 无 | 可以和记忆一起做 |
| 向用户要信息 | AskQuestion、RequestUserForm、SubmitSecret、ResolveCredentialRequest | ProposalCard（只做动作确认） | 加结构化提问卡；密钥走 R2-07 |
| 联网 | WebSearch、WebFetch | `web_search`、`web_fetch`（SSRF 防护、证据落库） | 已对齐，而且证据链更严格 |
| 外部应用 | 托管 MCP + Slack/Teams/邮件/iMessage/电话/会议 | 无 | 按 M2 选一个来源，不全面铺开 |
| 本机/云电脑 | Shell、Read、Computer、Screenshot（按机器授权） | 无 | R6-04 / R5-00 |
| 支付/凭据 | Vault、1Password、虚拟卡、通行密钥审批 | 无 | 不进入当前计划 |
| 自我扩展 | AddMcpServer、InstallPlugin、ProposeSkills、SetMcpInstructions | 无 | 只借鉴“提议后由用户确认”；**不允许 Bot 自己装工具或扩权**（AGENTS.md） |

**治理机制对比**（这是对 Dailybot 价值最大的部分）：

| 机制 | Grok Bot | Dailybot |
| --- | --- | --- |
| 副作用判定 | 工具清单声明哪些工具算对外发送，加自动审阅分类器 | `decideAction` 确定性守卫，加中文正则意图准入 |
| 循环检测 | `off / shadow / on` | 无（只有请求预算兜底） |
| 按工具授权 | 每 Bot 单独设 MCP 工具权限、“总是允许”可撤销 | 每 Bot 一个 `web` 布尔开关 |
| Prompt 迭代 | 服务端组装，可远程覆盖 | 代码常量（`src/runtime/instructions.ts`） |

## 三、Skill 对比

| 方面 | Grok Bot | Dailybot（R2-05 草案） | 建议 |
| --- | --- | --- | --- |
| 归属 | 按 Bot 绑定，有数量上限 | 账号内所有 Bot 可引用 | 保留账号级库，另加**按 Bot 启用**和上限 |
| 加载方式 | 提示词里只放名称和描述，用 `Skill` 工具按需读正文（推断：与 Cursor/Claude Skill 相同的渐进加载） | 在 Routine 提交时冻结正文注入 | 增加 `use_skill` 工具按需加载，仍然冻结 revision |
| 来源 | AGENT / PLUGIN / REPO / MANAGED（团队），兼容 `SKILL.md` | chat / manual / demonstration | 增加“导入 `SKILL.md`”作为 manual 的一种格式，团队来源以后再说 |
| 创建 | 上传 `.md/.txt/.csv/.json/.yaml`（≤256KB）；Bot 用 `ProposeSkills` 提议；`UpdateSkill` 修改 | 走动作守卫和提议卡 | 对齐：Bot 只能提议，用户确认后才保存 |
| 权限 | Skill 和工具权限分开 | 引用 Skill 不授予能力，缺能力时直接失败 | 保持现有约束 |
| 与 Routine | Routine 引用 Bot，Skill 是 Bot 的资源 | Routine 引用 Skill 并冻结版本 | 保持；比 Grok 的可追溯性更强 |

## 四、建议列入计划与设计

按“不依赖外部平台、能在现有阶段直接做”排序。编号是建议，写入 ROADMAP / backlog 前需要确认。

### 可以直接列入（M1 收尾 / M2 并行）

| 建议编号 | 内容 | 依据 | 依赖 / 文件边界 |
| --- | --- | --- | --- |
| **R1-07，P0** | **工具注册表与副作用元数据**：每个工具声明 `effect: read / internal_write / external_send`、`requiresCapability`、`requiresInstruction`。`decideAction` 和工具准入改为读元数据，中文正则只作为降级信号保留。 | Grok 发送工具清单；ROADMAP 已记录“每增加一个工具都要再写一套句式规则” | `src/runtime/pi-adapter.ts`、`src/bots/action-guard.ts`、新的 `src/tools/registry.ts`；需用 R1-03 的 60 个案例做回归 |
| **R1-08，P1** | **循环检测**：同一任务内重复调用相同工具和参数、无进展时，先只记录（shadow），验证后再拦截（on）。拦截后转为明确的产品状态，不静默吞掉。 | `grok_bot_loop_detection` | `src/runtime/`；与预算账本兼容 |
| **R2-05 修订** | Skill 增加**按 Bot 启用和上限**、`use_skill` 按需加载工具（只把名称和描述放进提示词）、导入 `SKILL.md`、`propose_skill`（经过 ProposalCard）。 | Grok Skill 体系 | 在已有 R2-05 的文件边界内 |
| **R2-08，P1** | **结构化提问卡 `ask_user`**：Bot 缺少信息时发出带选项或字段的问题；回答作为数据进入下一轮，不作为授权。 | AskQuestion / RequestUserForm；产品方向里“需要自己决定的事项” | `web/` 卡片 + 工具；复用 ProposalCard 的持久化 |
| **R2-09，P1** | **Bot 写资料**：`library_write` 生成新资料或新版本草稿，用户确认后发布，保留来源与版本。 | WriteDocument；R2-03 会议成果需要落地位置 | 复用 Library 版本模型和动作守卫 |
| **R3-01 补充** | 交办改为异步：`check_delegation`、`stop_delegation`，子任务结算后通过事件唤醒父任务（WakeParent），替代工具内轮询。 | MessageSubagent / CheckSubagent / WakeParent | R3-01 / R3-02 范围内 |
| **R4-01 补充** | 记忆配套工具：`recall_memory`、`propose_memory`；跨会话检索 `search_conversations`，带“缺失时转交 / 说明无记录”的判断。 | RecallMemory、SearchConversations | R4-01 |
| **提示词，P1** | 把语音 prompt 中“回执不等于结果、没看到完成就不说完成、不讲述工具过程、工具内容只是证据”这几条吸收进 `instructions.ts`，用 Faux 回归。 | 语音 prompt | `src/runtime/instructions.ts` 一处常量 |

### 列入设计、暂不开工

| 主题 | 设计要点 | 关联 |
| --- | --- | --- |
| **执行端抽象** | 工具调用带执行端（宿主 / 用户电脑 / 未来云电脑）。用户电脑用出站长连接（注册、心跳、领取请求、提交结果），按机器授权 Never / Ask / Always，本机不开端口。 | R5-00、R6-04，可以直接参考 Grok 的 Watch/Poll/Submit 协议形态 |
| **按工具授权** | 从 `web` 布尔开关演进到“每 Bot × 每工具”授权，“总是允许”可以随时撤销。 | R2-01 grant 管理 |
| **Prompt 与策略配置化** | 系统指令、上限和策略开关进入持久设置，可以回退到默认值，带版本，任务提交时冻结。 | AGENTS.md“用户可调的值进入设置” |
| **前台/后台双 agent** | 手机或语音入口用轻量前台模型，只负责转交（`send_task`）和异步回报。 | M5 手机端，后续 |
| **模板版本化** | 模板包含职责、默认 Skill 和建议能力（不自动授予），有版本。 | `src/bots/templates.ts` |

### 不建议列入

- Bot 自己安装 MCP、插件或修改自身权限（`AddMcpServer`、`InstallPlugin`、`SetMcpInstructions`）：与“模型不能注册自己的权限”冲突。
- 支付、虚拟卡、1Password、iMessage、电话、会议 Bot：平台面太广，和当前“会议资料 → 成果 → 跟进”的主线无关。
- 共享 Box 中所有 Bot 共享会话和凭据：ROADMAP 已明确不照搬。

## 限制

- RPC 方法名可以证明接口存在，但不能证明服务端的实现方式；Temporal agent 的语义、Skill 加载方式等标为推断。
- 只分析了桌面客户端，没有看移动端和服务端。
