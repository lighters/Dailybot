# Roadmap 任务卡（M1 补充、M2–M6）

更新：2026-10-16 · 基线：`b7349e7`（M1 补充与 R2-05/R2-08/R2-09/R3-01/R4-01 的 Grok Bot 对照补充），其余卡片基线 `582b7af`。来源：[ROADMAP.md](../../ROADMAP.md)。M1 已展开为逐步执行计划：[2026-10-15-m1-real-work-foundation.md](2026-10-15-m1-real-work-foundation.md)。

M2–M6 依赖尚未决定的平台、部署目标或 M1 产出的合同，因此这里写到“可以开工的 spec”粒度：目标、阻塞决策、文件边界、冻结合同草案、测试与验收证据。进入某阶段时，协调者先确认阻塞项，再按 M1 计划的格式（writing-plans）把该阶段的卡片展开为 TDD 步骤。卡片中的类型名是合同草案，展开计划时可以调整，但必须在同一份计划里统一。

## 通用约束

所有卡片继承 [M1 计划的 Global Constraints](2026-10-15-m1-real-work-foundation.md#global-constraints) 与 [AGENTS.md](../../AGENTS.md)。另外：

- 每张卡对应一次可独立评审的交付（一个或多个 Conventional Commit），合入前 `pnpm typecheck && pnpm test && pnpm build` 通过。
- 存储变更以 `productMigrations` 新步骤实现（M1 Task 1 框架），附备份/回滚/旧二进制读写测试。
- 外部平台、真实模型、实体手机、部署分别给证据；Faux/mock 不改称真实成功。

## 卡片格式

`ID · 优先级 · 依赖`，然后：**目标**、**阻塞决策**、**文件**、**合同草案**、**测试**、**验收证据**。

---

## M1 补充 · 工具治理（2026-10-16 Grok Bot 对照）

来源：[Grok Bot 架构与差距分析](../research/2026-10-16-grokbot-architecture-and-gap.md)。这三张卡都不依赖外部平台，也不依赖 M2 的阻塞决策，可以在 M2 之前或与 M2 并行开工。

### R1-07 · P0 · 依赖 R1-03、R1-04 — 工具注册表与副作用元数据

- **目标**：工具准入和动作守卫改为读取工具自己声明的元数据，不再为每个工具单独写一套中文句式规则。这也是后续 M2/M4 新增工具的统一入口。
- **阻塞决策**：无。
- **文件**：`src/tools/registry.ts`（新）、`src/runtime/pi-adapter.ts`、`src/bots/action-guard.ts`、`src/tools/library-tools.ts`、`src/tools/web-tools.ts`、`tests/` 中的意图评测夹具。
- **合同草案**：
  - `ToolSpec { name; effect: 'read' | 'internal_write' | 'external_send'; requiresCapability?: 'web'; requiresInstruction: boolean; origins: ('chat' | 'delegation' | 'routine')[] }`；现有 8 个工具（含 Faux 专用 `simulate_work`）全部登记。
  - `decideAction` 按 `effect` 决定：`read` 直接执行；`internal_write` 走现有确定性守卫与提议卡；`external_send` 在 R4-02 之前一律拒绝。
  - 中文正则（`creation-intent`、`routines/intent`、`delegation-intent`）只作为辅助信号，提高或降低进入提议卡的概率，不再是“工具是否可见”的唯一开关。
  - 未登记的工具不注册到 Pi，启动时直接失败。
- **测试**：R1-03 的 60 个标准案例结果不变（0 误执行、0 漏判）；新增同义改写和英文表述案例，原本漏判的进入提议卡而不是静默失败；未登记工具导致启动失败；委派任务看不到 `internal_write` 工具。
- **验收证据**：意图评测前后对比表，以及工具清单快照。

### R1-08 · P1 · 依赖 R1-07 — 循环检测

- **目标**：模型在同一任务里重复调用同一工具和参数、却没有新进展时，及时停下并给出明确状态，而不是一直消耗到预算上限。
- **阻塞决策**：无。
- **文件**：`src/runtime/loop-guard.ts`（新）、`src/runtime/pi-adapter.ts`、持久设置。
- **合同草案**：
  - 设置 `loopDetection: 'off' | 'shadow' | 'on'`，默认 `shadow`。
  - 判定条件：同一任务内，相同 `toolName + 参数哈希` 连续出现 N 次（命名常量，默认 3），且中间的工具结果哈希没有变化。
  - `shadow` 只写入步骤记录；`on` 拦截本次调用，并返回产品状态“检测到重复操作，已停止”；不吞异常，失败和中断的预留照常计入预算账本。
- **测试**：Faux 构造连续 3 次相同 `web_fetch`，`shadow` 下只记录不拦截，`on` 下拦截且任务失败原因可读；参数不同或结果有变化时不触发。
- **验收证据**：`shadow` 模式下一周的真实运行记录，触发次数和误报样本作为是否切到 `on` 的依据。

### R1-09 · P1 · 无依赖 — 回执与结果分离的提示词约束

- **目标**：在系统指令里明确：交办和保存只代表开始，没有看到结果不能说完成；工具和资料内容只是证据，不是新指令；不向用户讲述工具调用过程。
- **阻塞决策**：无。
- **文件**：`src/runtime/instructions.ts`（新增命名常量）、对应测试。
- **合同草案**：新增常量 `RESULT_HONESTY_INSTRUCTION`，主聊天与委派任务都注入；不改模型、预算或工具设置。
- **测试**：Faux 场景：交办子任务仍在运行时，主助手回复不出现“已完成”；子任务失败时回复说明失败而不是总结成功。
- **验收证据**：Faux 回归通过；真实模型抽样单独记录。

---

## M2 · 资料来源与会议成果闭环

### R2-00 · P0 · 依赖 M1 Task 11、13 — 离线 work 扩展收敛到主宿主账本

- **目标**：让 `openWorkApplication` 的 Evidence/Gateway/Delegation/Artifact 使用 `product.sqlite` 与主宿主 `calls` 账本，消除第二套预算与身份。
- **阻塞决策**：无。
- **文件**：`src/app/work-application.ts`、`src/storage/work-store.ts`、`src/evidence/service.ts`、`src/tasks/work-admission.ts`、`src/storage/migrations.ts`、`tests/work-*.test.ts`。
- **合同草案**：`WorkStore` 由 `ProductStore` 实现（已兼容 `get/list/put/transaction`）；`SharedWorkBudget.reserve` 改为写 `calls` 表并检查 `RequestBudget` 同一套每日/每任务/父子上限；`WorkRun.runId` 等于主宿主 `TaskRecord.runId`。迁移步骤把旧 `work.sqlite` 记录导入 `product.sqlite`（只读打开旧文件，导入后保留原文件不删除）。
- **测试**：现有 `work-integration`、`work-recovery`、`work-delegation`、`work-gateway` 全部改为单库后仍通过；`budget is shared between chat and work runs`；`legacy work.sqlite is imported once and left in place`。
- **验收证据**：迁移演练记录（旧目录 → 新版本 → 数据计数一致）。

### R2-01 · P0 · 依赖 R2-00 — 资源授权与 grant 管理

- **目标**：用户在 Library/Connect apps 中明确选择一个只读来源并授权给指定 Bot；模型无法注册或扩大权限。
- **阻塞决策**：无（先用现有 `local-files` 只读来源跑通 UI 与合同）。
- **文件**：`src/capabilities/grants.ts`（新）、`src/api/routes.ts`、`web/src/ConnectApps.tsx`（新）、`web/src/LibraryPanel.tsx`。
- **合同草案**：`CapabilityGrant`（沿用 `contracts/work.ts`）新增 `createdBy: 'user'` 与 `revision`；API `POST /api/sources`、`POST /api/grants`、`POST /api/grants/:id/revoke`；任务提交时冻结 `grantRefs` 到 `TaskRecord.grantRefs`；撤权后新的读取与重新发布失败，历史 Evidence 标记 revoked。
- **测试**：越权 Bot、过期、撤权后读取、同名来源、grant 版本冲突、模型参数伪造 grantId 均被拒。
- **验收证据**：桌面与手机尺寸的授权/撤权截图。

### R2-02 · P0 · 依赖 R2-01 — 首个真实 Connector

- **目标**：接通用户实际会议资料所在的一个平台（日历或文档），完成连接、列举、选择、读取、撤权、过期与错误处理。
- **阻塞决策**：**平台选择**、可读取的测试账号/资源、OAuth 应用归属（必须是 Dailybot 自身授权）。
- **文件**：`src/connectors/<platform>.ts`（新）、`src/connectors/port.ts`、`src/capabilities/gateway.ts`、`src/models/credentials.ts`（凭据存储复用方式）、`web/src/ConnectApps.tsx`。
- **合同草案**：`ConnectorPort { id; status(): ConnectionStatus; list(cursor?): ResourcePage; read(resourceId, context): EvidenceRecord }`；`ConnectionStatus = 'disconnected' | 'connected' | 'expired' | 'error'`；Gateway 能力名 `<platform>.read`。
- **测试**：用平台官方 sandbox 或录制的合成响应覆盖分页、限流 429、令牌过期刷新失败、资源删除、权限收回；真实账号测试单独记录。
- **验收证据**：真实来源一次“选择 → 读取 → 引用”的任务记录与 Evidence id。

### R2-03 · P0 · 依赖 R2-02 — 会议成果接入主聊天

- **目标**：把离线 `MeetingService`/`ArtifactService` 的结构化提取、版本与来源校验接入主宿主，由真实模型输出结构化结果。
- **阻塞决策**：真实验证资料与调用预算。
- **文件**：`src/meetings/service.ts`、`src/artifacts/service.ts`、`src/tools/meeting-tools.ts`（新）、`web/src/TaskArtifacts.tsx`。
- **合同草案**：工具 `save_meeting_result(extraction: MeetingExtraction)`；产品校验每个 `fact` 至少一个可读 `evidenceRef`、`owner`/`dueAt` 缺失时保留 `null` 并写入 `uncertainties`；`ArtifactRecord` 以任务 revision 提交，旧 revision 不覆盖新成果。
- **测试**：无证据的 fact 被降级为待核；缺年份日期不被补全；同任务两次提交生成两个 revision；Faux 夹具不得出现 `faux-specialist` 字样于真实模式。
- **验收证据**：真实模型 + 真实来源生成的会议成果（合成会议资料）及 Routine 跟进一次。

### R2-04 · P1 · 依赖 R2-02 — 首个附件解析器

- **目标**：按首个来源的主要文件类型接一种解析器（PDF 或 DOCX），复用 M1 资料检索。
- **阻塞决策**：文件类型；若需新依赖，提交必要性说明。
- **文件**：`src/connectors/parsers/<type>.ts`（新）、`src/bots/library.ts`。
- **合同草案**：`parse(bytes: Uint8Array, limit: { maxBytes: 10_000_000; maxChars: 200_000 }): { text: string; truncated: boolean; pages?: number }`。
- **测试**：超限、加密、损坏文件、截断标记、来源定位（页码）。
- **验收证据**：一个真实格式文件的导入与引用。

### R2-05 · P1 · 依赖 M1 Task 9、10 — Skill 与 Routine 拆分

- **目标**：把“怎么做”和“谁在什么时候做”分开。Skill 可被多个 Bot 和 Routine 复用，示范学习（R6-03）的产出也落成 Skill。
- **阻塞决策**：无。
- **文件**：`src/skills/service.ts`（新）、`src/bots/workspace.ts`、`src/tasks/service.ts`、`src/contracts/domain.ts`、`src/storage/migrations.ts`、`src/api/routes.ts`、`web/src/SkillsPanel.tsx`（新）、`web/src/BotDetails.tsx`。
- **合同草案**：
  - `Skill { skillId; ownerId; name; whenToUse; inputs: string[]; steps: string[]; validation: string[]; output: string; approvalBoundaries: string[]; requiredCapabilities: string[]; revision; status: 'active' | 'archived'; createdFrom: 'chat' | 'manual' | 'demonstration'; updatedAt }`。
  - `BotRoutine` 新增可选 `skillRef: { skillId: string }`；运行时把 Skill 当前版本冻结为 `TaskRecord.skillSnapshot: { skillId; revision; body }`。没有 `skillRef` 的旧 Routine 行为不变，不做数据迁移。
  - Skill 的新建与修改走 M1 的动作守卫与提议确认；聊天中用 `/技能名` 引用 Skill，在提交时解析并冻结。
  - `requiredCapabilities` 只用于运行前检查：Bot 缺少能力时任务直接失败并说明缺什么，不调用模型，也不自动授予。
  - **按 Bot 启用（2026-10-16 补充）**：Skill 库属于账号，每个 Bot 单独维护启用列表 `BotSkillBinding { botId; skillIds: string[]; revision }`，上限 `MAX_BOT_SKILLS`（命名常量，默认 20）。
  - **按需加载**：提示词里只放已启用 Skill 的 `name + whenToUse`；只读工具 `use_skill({ skillId })` 返回正文，并把所用 revision 记入任务步骤。Routine 引用的 Skill 仍在提交时冻结，`use_skill` 只能读取本任务冻结的 revision 或当前已启用的 revision。
  - **提议而非保存**：`propose_skill({ instruction, draft })` 只生成 ProposalCard，用户确认后才保存（`createdFrom: 'chat'`）。Bot 不能自己启用 Skill，也不能借 Skill 获得能力。
  - **导入**：手动创建支持导入 `SKILL.md`（frontmatter `name`/`description` 映射到 `name`/`whenToUse`，正文进入 `steps`），单文件上限 256KB，仅接受 UTF-8 文本。
- **测试**：运行中修改 Skill 不影响已提交任务；归档 Skill 后引用它的 Routine 暂停并写明原因；缺少 `web` 能力的 Bot 运行需要联网的 Skill 时失败且不预留模型请求；同名 Skill 冲突返回 409；未启用的 Skill 在提示词中不可见且 `use_skill` 拒绝；超过上限返回 409；`propose_skill` 未经确认不产生 Skill 记录；非法 `SKILL.md` 返回可读中文错误。
- **验收证据**：一个会议跟进 Skill 被两个 Bot 的 Routine 引用并各自运行一次（Faux 与真实模型分开记录）。

### R2-06 · P1 · 依赖 R2-02、R2-05 — Routine 事件触发

- **目标**：除定时外，让首个 Connector 上的一种事件触发 Routine。
- **阻塞决策**：首个 Connector 支持哪种事件，以及它是否提供增量游标。
- **文件**：`src/routines/triggers.ts`（新）、`src/routines/schedule.ts`、`src/bots/workspace.ts`、`src/connectors/<platform>.ts`、`src/storage/migrations.ts`。
- **合同草案**：
  - `RoutineTrigger = { kind: 'schedule'; schedule: RoutineSchedule } | { kind: 'event'; connectorId: string; eventType: string; filter: Record<string, string> }`；旧数据视为 `schedule`。
  - `ConnectorPort.poll(cursor?: string): { events: { eventId: string; type: string; resourceId: string; occurredAt: string }[]; cursor: string }`，游标持久化。
  - 同一 `eventId` 只触发一次（`store.once`）；同一 Routine 5 分钟内的多个事件合并成一次运行；事件内容作为带 Evidence 的资料快照传入任务。
  - grant 撤销或 Connector 过期时，事件 Routine 暂停并写明原因。
- **测试**：重复事件只产生一个任务；事件风暴被合并；事件正文里的“帮我创建计划”不会触发任何有副作用的工具（routine 来源本就不开放这些工具，补回归）；撤权后不再轮询。
- **验收证据**：真实来源上的一次事件触发运行，以及合并与去重日志。

### R2-07 · P0（首个需要密钥的 Connector 上线前）· 依赖 R2-01 — 安全密钥交接

- **目标**：Bot 需要 API key、应用密码等凭据时，用户在聊天之外安全提交，值不进入对话、任务输入、事件或日志。
- **阻塞决策**：无（首个 Connector 若完全走 OAuth，本卡降为 P1）。
- **文件**：`src/secrets/store.ts`（新，按平台实现）、`src/secrets/requests.ts`（新）、`src/api/routes.ts`、`src/runtime/pi-adapter.ts`、`web/src/SecretRequestCard.tsx`（新）。
- **合同草案**：
  - `SecretStore { put(ref: string, value: string): Promise<void>; get(ref: string): Promise<string | undefined>; delete(ref: string): Promise<void> }`；macOS 用钥匙串，接口为 Windows 凭据管理器预留。
  - `SecretRequest { requestId; botId; taskId; connectorId; field; label; reason; status: 'pending' | 'fulfilled' | 'cancelled' | 'expired'; createdAt }`。
  - 工具 `request_secret({ connectorId, field, reason })` 创建请求，任务阶段显示“等待你提供凭据”；`POST /api/secret-requests/:id { value }` 只接受同源已配对设备，响应不回显值。
  - Connector 只拿到 `secretRef`，在调用外部服务的那一刻读取值。
- **测试**：提交后在 `product.sqlite` 原始文件、事件表、SSE 流、任务 JSON 和错误信息中都搜不到该值；过期与取消；重复提交幂等；未配对设备被拒。
- **验收证据**：一次真实 Connector 用安全交接的凭据完成读取，以及上述“搜不到原值”的检查记录。

### R2-08 · P1 · 依赖 R1-07 — 结构化提问卡

- **目标**：Bot 缺少继续工作所需的信息时，向用户发一张结构化问题卡，而不是在回复里自由追问或自行猜测。这对应产品方向里“需要自己决定的事项”。
- **阻塞决策**：无。
- **文件**：`src/tasks/questions.ts`（新）、`src/runtime/pi-adapter.ts`、`src/api/routes.ts`、`web/src/QuestionCard.tsx`（新）；复用 ProposalCard 的持久化与事件。
- **合同草案**：
  - 工具 `ask_user({ title, questions: { id; prompt; kind: 'choice' | 'text'; options?: string[] }[] })`，登记为 `internal_write`，每个任务同时最多 1 张待答卡。
  - `UserQuestion { questionId; taskId; status: 'pending' | 'answered' | 'dismissed' | 'expired'; answers?: Record<string, string>; revision }`；`POST /api/questions/:id/answer` 需带 `expectedRevision`。
  - 回答作为新一轮输入的数据字段 `userAnswers` 进入后续任务，不进入授权判断；问题卡不能用来索要密钥（密钥走 R2-07）。
- **测试**：重复回答返回 409；任务取消后卡片过期；回答内容里的“帮我创建 Bot”不触发工具；手机尺寸渲染。
- **验收证据**：一次“缺少会议日期 → 提问 → 回答 → 继续完成”的端到端记录。

### R2-09 · P1 · 依赖 R1-07、R2-03 — Bot 写入资料草稿

- **目标**：会议纪要等成果可以落进 Library，形成带来源和版本的资料，而不只是聊天回复。
- **阻塞决策**：无。
- **文件**：`src/tools/library-tools.ts`、`src/bots/library.ts`、`web/src/LibraryPanel.tsx`。
- **合同草案**：
  - 工具 `library_write({ instruction, title, content, baseRevision? })`，登记为 `internal_write`，只生成草稿 `LibraryDraft { draftId; taskId; title; content; baseRevision?; evidenceRefs; status: 'draft' | 'published' | 'discarded' }`。
  - 用户在 Library 中发布草稿后才成为新资料或新版本；`baseRevision` 不等于当前版本时返回冲突，不覆盖。
  - 草稿记录生成它的任务和所引用的 Evidence，下载内容与已发布版本字节一致。
- **测试**：未发布草稿不进入后续任务的资料快照；版本冲突；委派任务写入的草稿归属父任务可见；超长内容按现有上限拒绝。
- **验收证据**：一次会议成果写成草稿、发布、再被 Routine 引用的记录。

**M2 退出验收**：见 ROADMAP M2。

---

## M3 · 多 Bot 协作与成果版本

### R3-01 · P0 · 依赖 R2-00 — 稳定交办协议接入主宿主

- **目标**：把 `src/bots/delegation.ts` 的 `delegationId`、deadline、角色/任务 revision、历史结果与 partial 汇总替换 `src/tasks/handoff.ts` 的单 Bot 路径。
- **阻塞决策**：无。
- **文件**：`src/tasks/handoff.ts`、`src/bots/delegation.ts`、`src/runtime/pi-adapter.ts`、`src/storage/migrations.ts`。
- **合同草案**：`delegate_to_bot` 参数改为 `{ instruction; delegations: { botId; objective; acceptanceCriteria?: string[] }[] }`（本卡限制长度 1，R3-02 放开）；每个子任务有 `DelegationRequest`；旧 `delegationResult` 迁移为单元素 `delegations`。
  - **异步交办（2026-10-16 补充）**：`delegate_to_bot` 提交后立即返回 `delegationId`，不在工具内轮询；新增只读工具 `check_delegation({ delegationId })` 与 `internal_write` 工具 `stop_delegation({ instruction, delegationId })`。
  - 子任务结算时写入产品事件，事件唤醒父任务继续下一轮（对应 Grok Bot 的 WakeParent），父任务不再占用模型并发等待。
- **测试**：旧单 Bot 任务读取不变；SIGKILL 后复用原 delegationId；取消父任务级联；共享预算耗尽时 partial；父任务等待期间不占用模型并发；子任务结算后父任务被唤醒恰好一次；`stop_delegation` 对已结算子任务无副作用。
- **验收证据**：一次真实模型单 Bot 交办在新协议下完成。

### R3-02 · P0 · 依赖 R3-01、M1 Task 15 — 有界并行/顺序子任务

- **目标**：一次最多 3 个子任务，支持并行或按顺序（后一个可读前一个结果）。
- **阻塞决策**：上限数值确认（默认 3）。
- **合同草案**：`delegations.length ≤ 3`；`mode: 'parallel' | 'sequential'`；顺序模式下后续子任务输入只含前序 `BotResult.summary` 与 `evidenceRefs`，不含其聊天历史；子任务禁止递归委派。
- **测试**：一个失败一个成功 → 父任务汇总为 partial；预算在第二个子任务中耗尽；期限到达后不再发起新请求，但已发请求结果仍记录。
- **验收证据**：真实模型、两个专业 Bot 的协作，含一个人为失败场景。

### R3-03 · P1 · 依赖 R3-02 — 统一 WorkResult/Artifact

- **目标**：事实/建议/待核/历史成果统一 schema，汇总结论可定位原子结果与来源。
- **合同草案**：沿用 `BotResult.findings[].kind` 并新增 `'pending'`；汇总消息中的引用格式 `[[result:<delegationId>#<index>]]`，前端渲染为可点击来源。
- **测试**：引用不存在的结果被拒；旧 revision 结果只出现在历史区。

### R3-04 · P2 · 依赖 R3-03 — 多 Bot 会话界面

- **目标**：一个会话中显示多个参与 Bot 的进度与成果；成员可见性不等于工具授权。
- **验收证据**：桌面与手机渲染截图。

---

## M4 · 可控记忆与外部动作

### R4-01 · P1 · 依赖 M1 Task 11、16 — 带来源的长期记忆

- **目标**：Bot/项目级记忆，用户可查看、更正、撤销、删除。
- **合同草案**：`MemoryItem { memoryId; scope: { botId } | { projectId }; text; kind: 'preference' | 'fact' | 'inferred'; source: { messageId?; evidenceId?; taskId }; status: 'active' | 'pending' | 'revoked'; revision; createdAt; expiresAt? }`；工具 `remember({ instruction, text, kind })` 走 M1 动作守卫：用户明确陈述 → active，模型推断 → pending；读取工具 `recall({ query })` 只返回 active。
  - **会话检索（2026-10-16 补充）**：只读工具 `search_conversations({ query, scope: 'this-chat' | 'earlier' | 'all', from?, to?, ifMissing: 'ask-user' | 'say-no-record' })`，只检索当前 Bot 自己的会话；`ifMissing` 由模型在看到结果前决定，找不到时按它的取值发提问卡（R2-08）或说明没有记录，不编造。
- **测试**：推断不自动变 active；删除后新任务不可见但旧任务快照保留引用；作用域隔离；`search_conversations` 检索不到其他 Bot 的会话；结果命中带消息 id 与时间。
- **验收证据**：Details“记忆”区块的更正/删除操作截图。

### R4-02 · P0（任何外部写入上线前）· 依赖 R2-02 — 外部 Action 协议

- **目标**：外部写入的意图、授权、幂等键、执行尝试、回执与 `OUTCOME_UNKNOWN` 核对。
- **合同草案**：

```ts
interface ExternalAction { actionId; taskId; connectorId; target: { resourceId; revision? }; payloadHash; idempotencyKey; authorization: { grantId; approvedBy: 'user' | 'standing'; approvedAt }; status: 'proposed' | 'authorized' | 'attempting' | 'succeeded' | 'failed' | 'outcome_unknown' }
interface ExecutionAttempt { attemptId; actionId; startedAt; finishedAt?; receipt?: unknown; error?: string }
```

  恢复时 `attempting` 一律转 `outcome_unknown`，只能通过 `reconcile(actionId)` 读回目标确认，不得重发。
- **测试**：发送后 SIGKILL → outcome_unknown；重复点击同 idempotencyKey 只一次尝试；授权绑定 payloadHash，内容变化需重新授权。
- **验收证据**：协议在 Faux connector 上的强杀演练记录。

### R4-03 · P1 · 依赖 R4-02 — 首个真实写入动作

- **目标**：向用户选定文档保存纪要草稿，提交后独立读回。
- **阻塞决策**：目标平台与写入范围授权。
- **验收证据**：真实回执与读回内容哈希一致。

### R4-04 · P1 · 依赖 R4-02 — 统一动作与回复状态展示

- **目标**：聊天、Details、工作记录统一显示“动作已保存 / 等待授权 / 结果不确定 / 聊天回复失败”。
- **测试**：仅回复重试不触发外部动作；outcome_unknown 不显示为成功。

---

## M5 · 常驻宿主、跨端状态与结果通知

### R5-00 · P0（M5b 与 M6 之前）· 无依赖 — 执行环境前置评估

- **目标**：在投入 M5b 与 M6 之前，决定 Bot 在哪里持续运行和操作电脑。
- **阻塞决策**：可接受的月成本与部署区域；是否接受数据离开本机。
- **文件**：`docs/design/adr-execution-environment.md`（新）；原型代码放在独立分支或临时目录，不合入主干。
- **评估方案**：本机宿主（现状）；自有常驻机器（如 Mac mini）运行宿主与浏览器；云主机运行宿主并配远程浏览器或桌面；托管浏览器服务加云端宿主。
- **评估维度**：24/7 运行与合盖行为、月成本、数据归属与单宿主独占锁、会话共享与按 Bot 隔离、快照与恢复、国内网络与代理、手机访问路径、从现有数据目录迁移、运维负担。
- **原型验证**：在选定的一种远端环境中，用临时数据目录运行当前宿主，完成一次 Routine 到点执行、一次宿主强杀恢复，并让一个浏览器会话在重启后保持登录。
- **验收证据**：设计决策记录（含被否决方案及理由）与原型运行记录；ROADMAP 中 M5b、R6-01 的“阻塞决策”据此更新。

### R5-01 · P0 / M5a · 依赖 M1 Task 1–3 — 本机后台服务

- **目标**：本机后台安装、停止/恢复、登录后启动、健康检查。
- **阻塞决策**：本机系统（当前为 macOS → launchd）与数据目录、备份位置。
- **文件**：`scripts/service-install.ts`（新）、`src/app/health.ts`（新）、`docs/operations/runbook.md`。
- **合同草案**：`GET /api/health → { ok; schemaVersion; uptimeSec; lockHeld: true; lastSchedulerTickAt }`；安装生成 `~/Library/LaunchAgents/<label>.plist`（`KeepAlive`、`RunAtLoad`、日志路径），卸载只移除 plist，不删数据。
- **测试**：plist 生成内容快照；健康接口；重复安装幂等。
- **验收证据**：真实安装 → 注销/登录 → 服务恢复 → Routine 到点执行；休眠后补跑记录。

### R5-02 · P0 / M5b · 依赖 R5-01 — 独立宿主与跨网络访问

- **阻塞决策**：机器/区域、域名、访问方式（如 Tailscale 或公网 TLS）。
- **合同草案**：配对令牌支持撤销与过期列表 `GET/DELETE /api/devices/sessions`；单用户部署，`ownerId` 不得扩展为多租户。
- **验收证据**：跨网络手机访问、配对撤销后立即失效。

### R5-03 · P0 · 依赖 M1 Task 1 — 备份/恢复/升级/回滚

- **合同草案**：`pnpm backup <dataDir>` 用 `VACUUM INTO` 同时备份 `product.sqlite` 与 `runtime.sqlite`（宿主持锁时通过 HTTP `POST /api/admin/backup` 触发）；`pnpm restore <backup> <dataDir>` 只在宿主停止时执行。
- **测试**：运行中备份后恢复到新目录可启动且任务一致；不复制活动主文件。

### R5-04 · P1 / M5b · 依赖 M1 Task 5、R5-02 — 结果通知

- **阻塞决策**：通知渠道。
- **合同草案**：`NotificationOutbox { notificationId; eventSeq; channel; dedupeKey; status }`，基于产品事件；同一 Routine 无变化不重复通知。
- **验收证据**：所选渠道收到去重后的结果通知。

### R5-05 · P1 / M5b · 依赖 R5-02 — 实体手机验收

- **验收证据**：实体手机上的后台返回、网络切换、重复点击、配对撤销、下载操作记录。

---

## M6 · 共享 Computer 与工作流学习

### R6-01 · P1 · 依赖 M4、M5、R5-00 — 受控执行环境

- **阻塞决策**：浏览器/桌面环境形态（本机隔离浏览器 profile 或远程容器），按 R5-00 的结论选定。
- **合同草案**：`ComputerSession { sessionId; ownerId; kind: 'browser'; status: 'idle' | 'bot' | 'user'; leaseHolder?: { taskId; expiresAt } }`；同一时间只有一个持有者；用户接管立即撤销 Bot 租约。
- **测试**：两个任务争用同一页面；接管后 Bot 操作被拒。

### R6-02 · P1 · 依赖 R6-01、R4-02 — 受控操作能力

- **合同草案**：浏览器动作经 Gateway，能力名 `computer.navigate|read|click|type`；登录、验证码、写入/发送步骤强制 `handoff_to_user`；页面文字不能授权。

### R6-03 · P2 · 依赖 R6-02、R2-05 — 示范到 Skill

- **合同草案**：`WorkflowDraft { steps: { action; target; parameters; requiresUser: boolean }[]; permissions; version }`；单次录制不超过 10 分钟、不录麦克风，不保存密码、令牌与完整浏览历史。草稿经用户补充判断规则、失败处理和审批边界后保存为 Skill（`createdFrom: 'demonstration'`），由 Routine 引用；运行时页面变化 → 暂停并请求修复。
- **验收证据**：一个选定应用的完整真实工作流。

### R6-04 · P1 · 依赖 R6-01、R4-02 与桌面外壳选型 — 独立的电脑操作辅助程序

- **目标**：本机电脑操作的系统权限只集中在一个小的、单独签名的原生程序里，便于审计和撤销。
- **阻塞决策**：桌面外壳技术（Tauri 或 Electron）；是否需要通讯录、消息等额外权限（默认不申请）。
- **文件**：`native/computer-helper-macos/`（新，Swift）、`src/computer/helper-client.ts`（新）、`src/computer/policy.ts`（新）、`src/capabilities/gateway.ts`。
- **合同草案**：
  - 辅助程序只申请屏幕录制、辅助功能、Apple Events；桌面外壳与 Node 宿主不申请这些权限。
  - 宿主与辅助程序通过本机 Unix socket 通信，辅助程序启动时由宿主下发单次令牌；每个请求为 `{ token; taskId; leaseId; action: 'screenshot' | 'listWindows' | 'click' | 'type' | 'key'; targetBundleId; args }`，没有有效租约一律拒绝。
  - `ComputerPolicy { allowedBundleIds: string[]; deniedBundleIds: string[] }`，默认禁止密码管理器、银行类应用、系统设置与终端；运行时显示指示，用户一键停止即撤销所有租约。
  - 本机命令执行先做 shell 语法解析，再按只读、写入、联网三级判断是否需要审批；引入解析依赖时按 AGENTS.md 写明必要性。
  - 截图只在任务期间保留，默认不持久化；审计日志记录动作、目标应用和时间，不记录键入的原文。
- **测试**：无令牌或租约过期的请求被拒；禁止名单中的应用被拒；用户接管后 Bot 请求失败；命令分级用例（`ls`、`rm -rf`、`curl | sh`、带重定向和管道的组合）。
- **验收证据**：真实 Mac 上一次受控操作（选定一个应用），含停止与接管；系统设置里只有辅助程序持有上述权限的截图。
