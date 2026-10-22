# OpenBot / OpenMuse 技术架构与 Dailybot 可借鉴增量

日期：2026-10-21（上海时间）。方法：公开仓库固定提交的静态源码检查，交叉核对包清单、调用链与测试源码；没有安装依赖、启动项目、连接真实账号或运行上游测试。

| 项目 | 检查版本 | 许可与定位 |
| --- | --- | --- |
| OpenBot | [`2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b`](https://github.com/CopilotKit/OpenBot/tree/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b) | MIT 源码；alpha 可克隆平台模板，面向多 Bot、执行环境与治理 |
| OpenMuse | [`1ac68f3909f2478ab6280883f1ab5ea65eb5719d`](https://github.com/CopilotKit/openmuse/tree/1ac68f3909f2478ab6280883f1ab5ea65eb5719d) | MIT 源码；跨手机/Web 的个人助手及持续工作 |

结论：OpenBot 最值得参考的是**可信执行目标、统一动作策略、审计和人工接管**；OpenMuse 最值得参考的是**持久任务与审批、可追溯结果、同会话浏览器接管和变化监测**。
两者都不能直接替代 Dailybot 的 Pi 运行时或 Mac 原生辅助程序；适合迁移机制与合同，不适合整栈搬入。
MIT 不代表第三方 Intelligence、模型、E2B 等服务没有独立账号、费用、数据边界与许可约束。

## 1. OpenBot 的架构

### 1.1 技术栈和部署边界

| 层次 | 源码中的实现 | 职责 |
| --- | --- | --- |
| Web | React/Vite，CopilotKit 客户端 | Bot/频道、聊天、电脑画面、管理与策略 |
| API / 产品控制 | Bun + Hono；Better Auth；Drizzle/PostgreSQL | 用户与角色、Bot 授权、产品数据、策略、审批、审计 |
| 会话基础设施 | CopilotKit runtime 1.77.0，AG-UI 1.0.1；Intelligence 必需服务依赖 | 对接 agent 端点和会话/记忆服务；不是仅靠本地 Postgres 即自包含 |
| Agent 后端 | 示例 Bot、LangGraph、可选 harness | 实际推理与工具调用；AG-UI 提供互通接口 |
| 电脑 | ComputerProvider + supervisor + agent-computer | 创建/停止/重置各 Bot 的容器浏览器和工作空间 |
| 自动工作 | routines worker / 工作队列 | 到期触发与持久领取，不依赖网页一直打开 |
| 桌面与本机访问 | Tauri 2 / Rust、host-access broker | 本机目录选择、确认、文件访问及受限容器命令 |

依据：[包清单与运行模式 OB1](#ob1)、[架构和运行时 OB2](#ob2)、[桌面及本机访问 OB7](#ob7)。
OpenBot 的桌面壳不是 Electron；它的主要 computer 是受控 Chromium/工作空间，另有本机文件桥。未据此发现 Grok/Cue 那种 Mac AX 全桌面操作实现。

```mermaid
flowchart LR
  UI[Web / Tauri] --> Server[Hono / Auth / 产品控制]
  Server --> Runtime[CopilotKit Runtime / Intelligence]
  Runtime --> Agent[AG-UI Agent]
  Agent --> Gate[可信 run / 工具网关]
  Gate --> Snapshot[服务端目标快照]
  Snapshot --> Policy[当前策略 / 审批 / 先写审计]
  Policy --> Computer[ComputerProvider / 每 Bot 电脑]
  Computer --> Container[Chromium / workspace 容器]
  Policy --> Host[本机访问 broker / 原生确认]
  Host --> Files[授权目录 / 受限命令容器]
```

### 1.2 关键机制

**目标由服务端解析。** 模型提交的是 opaque ref 和 snapshotId；网关从自己保存的快照找出元素、页面与动作语义，再评估策略。不能让模型提交“这只是继续按钮”来覆盖真实目标。快照还关联 computer session，避免电脑重建后代次重用。当前快照可存 Postgres，以支持多副本读取。[OB3](#ob3)

**策略决策、批准、执行结果是不同记录。** 策略 deny 优先；坏 deny 视为拒绝，坏 allow 不提供许可，但其他有效 allow 仍可能放行。支持规则解释及历史回放。必须先写审计，才向执行器派发；“策略允许”不能显示成“动作成功”。批准后继续执行仍需检查当前状态。[OB4](#ob4)

特别区分两种试运行：`dryRunAgainstHistory` 只重算历史决策；在线 policy `dry-run` 则记录“本应拒绝”但继续放行。引擎的 default-deny 也不等于出厂策略严格：当前默认 allow 包含 `true`。Dailybot 不应照搬在线放行试运行。[OB4](#ob4)

**接管是执行屏障。** `control` 与 action barrier 约束 Bot 准入；人工取得控制前处理在途动作，人工持有期间拒绝 Bot 输入。它不只是一个前端布尔开关；控制状态恢复也有单独处理。[OB5](#ob5)

**运行来源进入可信上下文。** 人发起、Routine、交办的 initiator 可以进入决策和审计；部署工具通过受控 run 身份回调，不能把客户端的 origin 或工具列表直接当权限。[OB6](#ob6)

**本机桥与执行隔离分开。** Rust 端负责目录授权、确认和写前备份；命令运行在受限 Docker/Podman 容器，挂载批准范围，设置网络/资源/能力限制，没有无容器时退回裸宿主命令的路径。它执行的是容器 Linux 命令，不等于 Mac 原生命令。服务端 broker 的 grants/operations 当前为内存 Map，不宜直接复制为 Dailybot 的持久恢复方案。[OB7](#ob7)

**Skill 可帮助收窄工具选择。** OpenBot 按匹配技能的工具需求过滤已授权工具，但未被技能声明的授权工具仍可提供、失败可退回授权全集；因此这是工具选择优化，不是授权边界。Dailybot 可在冻结 Skill 版本后做显式需求与权限交集，不复制自动赋权。[工具选择源码](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/server/src/plugins/selection.ts)

### 1.3 不能直接继承的保证

- 每 Bot 一个容器与 Dailybot“同一用户共享 Mac、按任务授权”不同；不能在 Mac 上为每个 Bot 复制出一个真实桌面。
- 代理 egress 与策略检查不是对任意 raw socket 或任意代码的完整隔离；应按具体执行后端核验。
- 浏览器点击策略必须覆盖 Enter、Space、type-submit 等同效果路径；只拦按钮名不足以约束副作用。
- AG-UI 解决事件/工具互通，不自动解决产品任务授权、外部动作幂等或租户隔离。

## 2. OpenMuse 的架构

### 2.1 技术栈和运行链

| 层次 | 源码中的实现 | 职责 |
| --- | --- | --- |
| 多端 UI | Expo 54、React Native 0.81.5、React 19.1、React Native Web、CopilotKit React Native 1.70.1 | iOS/Android/Web 共用交互和富结果 |
| API | Node/TypeScript + Hono + Zod | 任务、审批、文件、电脑、Google 集成与身份 |
| 模型 | CopilotKit + AG-UI 0.0.59、TanStack AI 适配及外部 AG-UI 接缝 | 流式聊天、结构化工具结果、模型后端 |
| 持久工作 | SQL Store + PGlite 或 PostgreSQL；engine worker | Task 状态、租约、检查点、等待输入/审批、重试与取消 |
| 聊天历史 | CopilotKit Intelligence / Rich Threads | 稳定线程与会话回放；与本地业务数据不是同一存储 |
| 浏览器 | 独立 Playwright/Chromium worker | 持久 profile、串行会话操作、截图与人工接管 |
| 命令工作空间 | ComputerService + Docker provider | 非 root Linux、持久 workspace、命令回执与文件 |
| 可选图形桌面 | E2B Desktop provider | 远端 Linux GUI、截图、输入与认证画面流 |
| 业务集成 | Google OAuth、Gmail/Calendar、PDF | 账号绑定的审批和文档任务链 |

依据：[OM1](#om1)、[任务 worker OM2](#om2)、[浏览器 OM4](#om4)、[电脑 OM5](#om5)。
PGlite 的本地文件模式不能作为多个独立进程共享的数据目录；分离 worker 时用 PostgreSQL。不要将此结构直接套到 Dailybot 单宿主 SQLite 锁之外。

```mermaid
flowchart LR
  UI[Expo 手机 / Web] --> API[Hono / 身份 / 产品 API]
  API --> Chat[CopilotKit / AG-UI / Intelligence]
  API --> DB[业务 SQL Store]
  DB --> Worker[Task Worker / lease / checkpoint]
  Worker --> Review[持久批准 / 输入请求]
  Worker --> Tools[模型与确定性业务工具]
  Tools --> Browser[独立 Chromium worker]
  Tools --> Computer[Docker 或 E2B Computer]
  Tools --> Google[Google / PDF 等适配器]
  Tools --> Result[证据 / 回执 / 富结果]
  Result --> UI
```

### 2.2 关键机制

**任务生命周期独立于聊天连接。** worker 通过条件更新领取任务、续租、检查执行资格；检查点验证 leaseId，丢失租约不能继续写入结果。等待输入和审批成为持久产品状态。借鉴其故障场景与状态合同，不把第二个 worker/agent loop 搬入 Dailybot。[OM2](#om2)

**批准绑定真实账号和目标版本。** 提议保存 task、account、connectionId、目标版本、参数 hash、到期时间；批准时检查任务可执行、连接未替换和内容未变，再原子领取。账号切换后同名目标不能继承旧批准；未知发送结果不得直接重试。[OM3](#om3)

**浏览器结果必须稳定。** 同一线程复用会话，导航与读取按会话串行；历史结果卡应展示当时 URL/内容/预览，而不是浏览器后来打开的页面。实时接管另读当前 session；预览/控制链接有短期签名和身份范围。[OM4](#om4)

**富结果是受校验数据的投影。** 客户端用 `useRenderTool` 按工具类型呈现来源、浏览器、桌面、任务等结果，持久业务仍在后端。适合借鉴其“当前进度 + 原始来源 + 可操作结果”结构，不需要引入整个移动端框架。[工具结果渲染](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/mobile/src/chat.tsx)

**电脑输入先持久化。** 桌面操作绑定 operationId 和完整参数 hash；重入返回已存回执，不为刷新截图重新输入。派发前记录不确定意图，失败时要求新截图核对，截图与动作完成分开处理。[OM5](#om5)

**网页跟踪减少无效提醒。** 基线、规范化行差异、相对时间噪声处理、条件边沿、通知去重、失败退避组成一个确定性流水线。无需每次让模型判定是否有变化；保留实际来源再让模型总结变化。[OM6](#om6)

### 2.3 README 与源码的差异

README 的部分文字仍把 graphical desktop 称为未来能力，但此提交已有 `computer-e2b-desktop.ts`、`use_desktop` 工具、路由、界面和测试源码。
因此准确状态是“存在可选 E2B 图形桌面实现，本次未运行验证”；不能写“只有浏览器，没有 GUI”，也不能据测试文件存在宣布 E2B 已验收。[OM5](#om5)
E2B GUI 和 Docker 工作空间的网络及暴露边界不同：该 E2B 后端开启出站网络、监听端口公开，VNC 链接持有者可获得完整键鼠控制直至 Stop。提示词中的敏感操作要求不是 OpenBot 风格的强制动作策略网关，不应作为 Dailybot 授权执行器直接使用。
OpenMuse 的共享 access key/单 owner 部署也不能代替 Dailybot 未来公网、多用户身份设计。

## 3. 两个项目的关系与主要差别

| 维度 | OpenBot | OpenMuse | Dailybot 的选择 |
| --- | --- | --- | --- |
| 产品组织 | 多 Bot、频道、角色和平台治理 | 个人任务、跨端交互与成果 | 保留 Bot/Task/Routine；吸收治理与结果表达 |
| Agent 接入 | AG-UI 多 harness | 内置 agent + 外部接缝 | Pi 唯一内部运行时，外部协议后置 |
| 数据 | Postgres 产品数据 + Intelligence | PGlite/Postgres 业务数据 + Intelligence | 继续现有产品库/Pi 持久化，不引入第二真相源 |
| 电脑归属 | 主要按 Bot 分配电脑容器；另有 host bridge | 浏览器会话与 owner 工作空间；可选 E2B | device/session/resource 明确归属；Mac 与 Linux 区分 |
| 人工控制 | 动作屏障与持久控制状态 | 同会话预览、签名链接、移动接管 | 合并执行互斥和可追溯体验 |
| 外部写入 | 策略/审批/审计网关 | 业务提议、账号与版本绑定 | 强化现有 connector action，不重复建系统 |

OpenMuse 已有 `OpenBotAdapter`，但默认禁用、通过注入 transport 接入，只覆盖部分操作，不是两个项目已打通的产品。
它固定的合同仍是 OpenBot `a96d88c6` 和 runtime 1.70.1，而本次 OpenBot 源码已用 runtime 1.77.0、AG-UI 1.0.1。
其 runtime descriptor 指向 Intelligence 接入，不能当作裸 SSE 端点。未来互通必须先跑固定版本合同与身份测试。[OM7](#om7)

## 4. 写入 Dailybot roadmap 的具体增量

不是重新排列现有阶段，也不把已实现的 SSE、任务恢复、Skill、Routine、connector_write 再列成从零开发。
以下条目均为待实现/待验证的增量，详细验收写入 [ROADMAP](../../ROADMAP.md)。

| Roadmap | 优先级 / 依赖 | 借鉴内容与落点 |
| --- | --- | --- |
| R1-12 | P1；R1-07/R4-02 | 离线策略回放与拒绝解释：固定历史上下文、按动作效果而非工具名比较策略，不执行真实动作 |
| R4-05 | P0；扩展 R4-02 | 外部批准绑定 connection revision、真实账号、目标版本、参数 hash、有效期；替换账号/参数后重新批准 |
| R3-05 | P1；R1-02/R3-03 | 持久富结果投影：结果卡引用 task/action/evidence 版本，历史预览不漂移；不让模型生成可执行任意界面 |
| R6-05 | P1；R6-01/02/04 | 可信 observation/snapshot 代次 + 人工接管屏障，覆盖键盘与点击同效果路径、在途动作和恢复 |
| R6-06 | P2；R5-00/R6-04 | 执行后端能力与限制合同；原生 Mac、隔离 Linux、浏览器分别声明网络/目录/权限；选一个隔离工作空间做原型 |
| R2-13 | P2；R2-06/R1-10 | 只读变化监测：基线、确定性差异、边沿通知、稳定去重、退避和自动暂停 |
| R2-14 | P2；R2-05/R1-07 | Skill 版本化工具需求与可信授权取交集；收窄工具选择，不从技能获得新权限 |
| R3-06 | P2、条件触发；R3-01/R1-07 | 出现真实外部 agent 接入需求后，做一个 AG-UI 单任务适配器；不更换 Pi，不导入 OpenBot 私有 workspace 包 |

建议顺序：先 R4-05 与 R1-12，作为新增副作用能力的治理基础；再 R3-05 和 R6-05，直接改善成果与电脑操作。
R6-06 待执行环境决策后做一个后端，R2-13 待选定真实跟踪场景，R2-14 随技能工具选择问题推进，R3-06 不在无需求时先写适配层。

### 和本仓库已确认设计保持一致

- [完整电脑能力设计](../design/2026-10-21-computer-platform-design.md)已包含 GUI、设备、动作、远控、录制与恢复；本次补足可核验实现机制，不再建另一套 Computer 系统。
- 当前新增的[Electron 外壳设计](../design/2026-10-21-electron-shell-design.md)标记为已确认、未实施。本研究不会因 OpenBot 使用 Tauri 而反向改变该决定；宿主独立运行和原生 helper 边界继续保留。
- Dailybot 当前主链已支持有界多 Bot 顺序交办；不按历史“单 Bot”描述重做。任务准入、预算、取消及快照仍属于当前主链。
- UI 借鉴结果可追溯和接管反馈，不复制 OpenMuse 的多导航布局；遵守 Dailybot 入口清单和已选视觉方向。
- 不新增 CopilotKit Intelligence、PGlite、Better Auth、TanStack agent loop、Expo 或 CEL 依赖。规则先用当前结构化策略实现，表达式语言须有具体需求。
- 不因这次调研部署 Docker/E2B、连接 Google、启用公网或改变模型与预算。

## 5. 验证范围

本次两路独立源码分析，主代理核对关键调用与当前 Dailybot 模块后整合。上游测试源码和验收文档只作为设计证据，没有被本次执行。
本次仅编辑研究报告和 ROADMAP 增量，检查本地链接、固定提交路径和文档差异；没有修改产品代码，也没有提交、推送或发布。

## 固定版本证据

以下链接均固定提交；仓库主分支继续变化不影响本报告定位。

### OB1

[OpenBot root package](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/package.json)、[server dependencies](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/server/package.json)、[runtime config](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/server/src/config.ts)。

### OB2

[Architecture](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/docs/architecture.md)、[Copilot runtime wiring](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/server/src/copilot.ts)。

### OB3

[Gateway](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/server/src/computer/gateway.ts)、[SnapshotStore](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/server/src/computer/snapshot-store.ts)。

### OB4

[Policy](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/server/src/computer/policy.ts)、[Default policy](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/server/src/computer/policy-store.ts)、[Historical dry run](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/server/src/computer/policy-dry-run.ts)。

### OB5

[Control state and admission](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/agent-computer/src/control.ts)、[Control persistence](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/agent-computer/src/control-store.ts)。

### OB6

[Signed agent authorisation](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/shared/agent-authorisation.ts)、[Audit](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/server/src/audit.ts)。

[Signed callback context](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/server/src/agents/callback-token.ts)、[Approval resume](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/server/src/approvals/service.ts)。

### OB7

[Desktop package](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/desktop/package.json)、[Host broker](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/server/src/host-access/broker.ts)、[Native host access](https://github.com/CopilotKit/OpenBot/blob/2fbeb1bfa0481c65b418f1871eaadf200d7bbd9b/desktop/src-tauri/src/host_access.rs)。

### OM1

[OpenMuse dependencies](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/package.json)、[Mobile dependencies](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/mobile/package.json)、[AG-UI agent](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/server/src/agent.ts)。

### OM2

[Worker leases](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/server/src/engine/worker.ts)、[SQL Store](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/server/src/db.ts)、[Task service](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/server/src/engine/service.ts)。

### OM3

[Action proposals and decisions](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/server/src/actions.ts)。

### OM4

[Browser session](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/server/src/browser.ts)、[Browser console](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/server/src/browser-console.ts)。

### OM5

[Computer actions and receipts](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/server/src/computer.ts)、[E2B Desktop provider](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/server/src/computer-e2b-desktop.ts)、[Tool surface](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/server/src/computer-tools.ts)。

[Computer backend isolation](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/server/src/computer-backend.ts)、[Computer boundaries](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/docs/COMPUTER.md)、[E2B smoke prerequisites](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/computer/e2b-desktop-smoke.test.ts)。

### OM6

[Page diff](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/server/src/engine/page-diff.ts)、[Tracking execution](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/apps/server/src/engine/service.ts)。

### OM7

[OpenBotAdapter](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/packages/backends/src/openbot.ts)、[Integration boundary](https://github.com/CopilotKit/openmuse/blob/1ac68f3909f2478ab6280883f1ab5ea65eb5719d/docs/OPENBOT-INTEGRATION.md)。
