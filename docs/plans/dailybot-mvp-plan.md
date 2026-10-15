# Dailybot MVP 实现计划

日期：2026-10-13。版本：0.2。状态：P0/P0b 恢复与用户 Bot 纵向流程已实现，后续范围继续执行。详见 [第一阶段验收](../operations/foundation-acceptance.md)；未将全部步骤标为完成。

**Goal：** 交付一个支持用户一句话创建 Bot、直接交代工作和按需协作，并完成会议准备、受控任务创建与持续跟进的常驻个人助手。

**Architecture：** 模块化单体，Pi Adapter 承担执行恢复，产品 SQLite 管理业务状态，文件目录管理成果。主助手与用户按需创建的 Bot 共享运行时宿主，通过统一 Capability Gateway 访问工具。

**Tech Stack：** TypeScript、Node.js 24 LTS、pnpm、Fastify、React/Vite、Vitest、SQLite；依赖精确版本在 P0 核实后锁定。

**Spec：** [详细设计方案](../design/dailybot-design.md)。执行者先读设计与本计划；默认逐项实施，不自动委派，不因本文存在而初始化、接入或部署。

## 全局约束

- 单用户、单宿主；不在多个进程打开同一 Pi storage。
- 所有业务工具进入 Gateway；不给模型通用 bash、任意网络或凭据。
- 默认最多 2 个并发模型请求、每 Run 最多 12 次请求、每请求 90 秒、主动执行最多 15 分钟；子任务/重试/压缩共享预算。
- 用户可按需创建 Bot，创建数量与并发 2 无关；会议与研究只是模板。
- 创建只需名称或职责，服务端不调用模型，创建入口不要求预先配置账号或模型。
- 主助手不得自行更改用户选定的模型；真实调用需已确定 Provider 和费用上限。
- 外部写入仅为一个任务系统的任务创建；原生幂等或可靠结果查询是接入前提。
- 用户或项目来源、截止时间、责任人不足时保留待核，不填造事实。
- UI 与成果明确区分测试模式、真实资料验证和真实写入验收。
- 不自动初始化 Git、提交、推送或部署；执行阶段按实际授权和项目规则处理。

## 重点风险与测试归属

| 风险 | 期望 | 负责步骤 |
|---|---|---|
| Bot 创建响应丢失、编辑期间任务运行、隐藏/归档混用 | 创建去重，旧 Run 保持原角色，后台计划状态明确 | P0b/P2 |
| 创建 Pi 会话后产品映射未落库即退出 | 重复提交找到原会话与原输入 | P0 |
| 用户修正目标时专业 Bot 正在返回 | 旧版本只进历史，不成为新成果 | P2/P3 |
| 外部创建成功但客户端超时/取消 | 待核后关联原回执，不重复创建 | P4 |
| 离线错过计划、前轮未结束 | 严格按补跑与重叠规则，不形成执行风暴 | P5 |
| 资料权限撤销但摘要或成果仍缓存 | 新任务不能获得撤销内容 | P1/P6 |

## 1. 建议目录与责任

以下均为将来创建的文件，当前只有文档。各模块在 `src/` 下按功能组织，首版不拆多包。

```text
src/
  app/bootstrap.ts                # 配置、锁、依赖装配、启动/关闭
  app/config.ts                   # 已验证的模型、预算、来源配置
  contracts/domain.ts             # 产品实体、状态与版本化结果 schema
  runtime/port.ts                 # SDK 无关运行时接口
  runtime/pi-adapter.ts           # Pi 会话、输入、子任务和结果适配
  runtime/pi-docs.ts              # Run 索引、委派索引与持久结果
  runtime/budget.ts               # 调用预留、实际 usage、并发限流
  storage/product-store.ts        # 产品库事务与 migrations
  tasks/service.ts                # Task/Run/revision 及输入 Outbox
  tasks/dispatcher.ts             # Outbox 提交与恢复投影
  bots/catalog.ts                 # 动态用户 Bot 目录与版本
  bots/service.ts                 # 创建、编辑、复制和生命周期
  bots/templates.ts               # 可选角色模板与已验证 Skill
  bots/delegation.ts              # 委派身份、范围和结果校验
  capabilities/gateway.ts         # 可信身份与资源授权
  connectors/port.ts              # 来源和任务系统接口
  connectors/local-files.ts       # 首版受限文件来源
  connectors/calendar.ts          # 选定平台的只读日历适配
  connectors/task-system.ts       # 选定任务平台的查询/创建/核对
  meetings/service.ts             # 简报与纪要输出校验
  evidence/service.ts             # 来源、快照、定位与撤销
  artifacts/service.ts            # 原子文件发布和下载
  actions/service.ts              # Proposal/Grant/Attempt/Receipt
  actions/reconcile.ts            # 未知结果查询
  routines/service.ts             # 计划定义、时区与乐观并发
  routines/scheduler.ts           # Occurrence 去重与补跑
  notifications/service.ts        # 站内通知去重与已读状态
  memory/service.ts               # 保存、更正、检索与撤销
  api/routes.ts                   # HTTP、认证、SSE、下载
web/src/
  App.tsx                         # 响应式 Bot 列表与独立聊天
  BotCreate.tsx                   # 名称/职责创建与重试
  BotProfile.tsx                  # 编辑、工具连接和生命周期
  TaskPanel.tsx                   # 状态、成果、预算和专业任务
  ActionCard.tsx                  # 授权、差异、回执与待核
  RoutinePanel.tsx                # 显式计划创建/修改/暂停
  MemoryPanel.tsx                 # 记忆来源、更正与撤销
tests/
  runtime.contract.test.ts
  gateway.test.ts
  bot-lifecycle.test.ts
  delegation.test.ts
  meeting-flow.test.ts
  action-recovery.test.ts
  scheduler.test.ts
  memory.test.ts
  recovery.e2e.test.ts
scripts/
  recovery-drill.ts               # 子进程强制退出/重启演练
docs/operations/
  runbook.md                      # 启停、备份、升级和故障处理
  acceptance.md                   # 环境、证据与未覆盖项
```

测试 fixtures 必须是合成或脱敏数据。真实附件、凭据和运行数据库进入 Git ignore，不进入测试目录。

## 2. 模块接口基线

下列为 Dailybot 自定义 TypeScript 合同，不是上游 API 声明。P0 先落入 `domain.ts` / `port.ts`，后续修改合同需同步调用方与测试。

```typescript
type Id = string;
type TaskStatus = 'queued' | 'running' | 'waiting_user' | 'waiting_external'
  | 'succeeded' | 'partial' | 'failed' | 'cancelled';

interface BotDefinition {
  botId: Id; ownerId: Id; name: string; purpose: string;
  profileVersion: number; templateId?: Id;
  status: 'active' | 'archiving' | 'archived';
  pinned: boolean; hidden: boolean;
  modelProfileId?: Id; capabilityScope: string[]; skillIds: Id[];
}
interface CreateBotInput {
  name?: string; purpose?: string; templateId?: Id;
}
interface BotService {
  create(input: CreateBotInput, requestId: Id): Promise<{ bot: BotDefinition; chatId: Id }>;
  update(botId: Id, expectedProfileVersion: number, patch: Partial<
    Pick<BotDefinition, 'name' | 'purpose' | 'pinned' | 'hidden'>
  >): Promise<BotDefinition>;
  duplicate(botId: Id, requestId: Id): Promise<{ bot: BotDefinition; chatId: Id }>;
  archive(botId: Id, requestId: Id): Promise<BotDefinition>;
  restore(botId: Id, requestId: Id): Promise<BotDefinition>;
}
interface RunInput {
  runId: Id; taskId: Id; revision: number; projectId: Id;
  originBotId: Id; executorBotId: Id; profileVersion: number;
  objective: string; acceptanceCriteria: string[]; inputRefs: Id[];
  modelProfileId: Id; budgetReservationId: Id;
}
interface RunSnapshot {
  runId: Id; revision: number; status: TaskStatus;
  conversationId: Id; artifactRefs: Id[]; evidenceRefs: Id[];
  resultVersion: number; reason?: string;
}
interface RuntimePort {
  submitRun(input: RunInput): Promise<{ conversationId: Id; submissionId: Id }>;
  inspectRun(runId: Id): Promise<RunSnapshot | null>;
  steerRun(runId: Id, revision: number, instruction: string, requestId: Id): Promise<void>;
  cancelRun(runId: Id, requestId: Id): Promise<void>;
  recover(): Promise<void>;
  close(): Promise<void>;
}
interface CallContext {
  ownerId: Id; projectId: Id; runId: Id; botId: Id;
  taskRevision: number; grantRefs: Id[];
}
interface CapabilityResult {
  value: unknown; evidenceRefs: Id[]; receiptRef?: Id;
}
interface CapabilityGateway {
  invoke(name: string, args: unknown, context: CallContext): Promise<CapabilityResult>;
}
interface DelegationRequest {
  delegationId: Id; parentRunId: Id; taskRevision: number;
  botId: Id; roleVersion: string; skillVersion: string;
  objective: string; acceptanceCriteria: string[]; projectId: Id;
  inputRefs: Id[]; evidenceRefs: Id[]; capabilityScope: string[];
  grantRefs: Id[]; budgetReservationId: Id; deadlineAt: string;
}
interface BotResult {
  delegationId: Id; taskRevision: number;
  status: 'succeeded' | 'partial' | 'failed' | 'cancelled';
  summary: string; artifactRefs: Id[]; evidenceRefs: Id[];
  findings: { text: string; evidenceRefs: Id[]; kind: 'fact' | 'suggestion' }[];
  uncertainties: string[]; proposedActions: Id[];
  usage: { modelRequests: number; inputTokens?: number; outputTokens?: number };
}
interface TaskSystemPort {
  createTask(payload: unknown, idempotencyKey: string): Promise<{ id: Id; url: string }>;
  findByKey(idempotencyKey: string): Promise<
    { state: 'found'; id: Id; url: string } |
    { state: 'absent' } | { state: 'unknown'; reason: string }
  >;
  readTask(id: Id): Promise<{ state: 'open' | 'completed' | 'unavailable'; version?: string }>;
}
```

`unknown` 参数必须由各能力的运行时 schema 校验后使用；禁止直接透传模型值。远端“未查到”只有 Connector 能证明确实不存在时才能返回 absent，超时/权限不足返回 unknown。

补充接口：

- `TaskService.create(input, requestId)` 解析 originBotId、executorBotId 与当前 profileVersion，原子创建 Task、Run 与 Outbox，返回 Task ID。归档中/已归档 Bot 拒绝新工作。
- `DelegationService.execute(request): Promise<BotResult>` 重复 delegationId 返回同一子工作结果。
- `ArtifactService.publish(runId, revision, content, evidenceRefs): Promise<Id>` 发布完整文件。
- `ActionService.propose(context, type, target, payload): Promise<Id>` 保存不可变内容 hash。
- `ActionService.authorize(actionId, expectedRevision, payloadHash, grantInput): Promise<void>` 检查最新状态。
- `ActionService.execute(actionId): Promise<'succeeded' | 'failed' | 'outcome_unknown' | 'needs_review'>` 复用稳定键。
- `Scheduler.tick(nowUTC): Promise<Id[]>` 创建到期 Occurrence，返回已提交 Run ID。
- `MemoryService.retrieve(context, query): Promise<MemoryRecord[]>` 先过滤范围和撤销状态。

GrantInput、MemoryRecord 和实体字段按设计第 6–8 节在负责步骤落入统一 schema；本计划不固定 Provider 或平台专属字段。

## 3. 实现步骤

每个步骤完成其验收后再进入依赖步骤。命令是计划约定，在 P0 创建对应 scripts 后才能运行；本次未执行它们。

### P0：可恢复的单任务纵向切片

文件：`app/*`、`contracts/domain.ts`、`runtime/*`、`storage/product-store.ts`、`tasks/*`、`tests/runtime.contract.test.ts`。

- [ ] 核实 Node 与 Pi/Chord/pi-ai/SQLite 组合，选定精确版本；创建 pnpm lockfile、typecheck、build、test scripts 和运行目录 ignore。
- [ ] 用 Faux Provider 写合同：重复提交同一 Run 只创建一个会话/输入；创建会话后退出再提交仍复用；提交后产品库未确认能恢复投影；终态重启后可查询。
- [ ] 实现 RuntimePort、Pi 自定义 Run 索引、产品库 migrations、Task Outbox 和 Dispatcher；SDK 导入仅出现在 runtime 模块。
- [ ] 实现统一预算：两个并行请求竞争最后一个名额只能一个获准；恢复不重置预算；中断预留不退款。压缩和重试也走同一预留路径。
- [ ] 运行 `pnpm test -- tests/runtime.contract.test.ts`、`pnpm typecheck`、`pnpm build`；记录锁定版本和恢复结果。

交付：CLI/API 创建一个合成任务，强制退出后可继续并读取原结果。没有真实调用预算前仅运行 Faux。

### P0b：一句话创建 Bot 与长期身份

依赖：P0。文件：`bots/service.ts`、`bots/catalog.ts`、`bots/templates.ts`、`contracts/domain.ts`、`storage/product-store.ts`、`tests/bot-lifecycle.test.ts`。

- [ ] 写创建测试：仅名称或仅职责即可创建，两个均为空返回校验错误；相同名称不同请求得到不同 botId，同一 requestId 重试只得到一个 Bot 和聊天；创建时 Provider 调用次数为 0，未配置模型也可创建。
- [ ] 实现 BotService.create 与产品事务：保存 BotDefinition、首个配置版本、BotChat 和欢迎语。默认模型配置在执行任务时解析；缺失时保留任务并引导配置，不回滚 Bot。Pi 会话在实际 Run 才创建。
- [ ] 实现目录查询、可选会议/研究模板和默认个人收件箱 Project；用户自定义职责成为版本化指令，不能自行注册代码或工具。
- [ ] 写并实现生命周期测试：编辑只影响新 Run；名称冲突可接受；hidden 不暂停；archive 阻止新委派、暂停 Routine 并等待 Run/外部动作结算；restore 不自动恢复计划；工作区保留一个 active 主助手。
- [ ] 写并实现复制测试：只复制职责、外观与已验证 Skill 选择，不复制历史、记忆、授权、连接或 Routine；复制后的模型沿用工作区默认值。
- [ ] 运行 `pnpm test -- tests/bot-lifecycle.test.ts`；以 Faux 验证创建响应丢失再重试的结果。HTTP 与页面 p95 在 P7 测量。

交付：任意名字/职责均可创建长期 Bot，服务重启后仍存在。初次只提供主助手，模板不自动实例化；复制/归档不产生未请求的后台工作。

### P1：来源读取与工具权限

文件：`capabilities/gateway.ts`、`connectors/*` 只读部分、`evidence/service.ts`、`tests/gateway.test.ts`。

- [ ] 写测试：跨项目读取、假 grant、过期授权、路径穿越、符号链接越界、嵌套工具旁路均被拒绝；撤销后缓存不能继续提供内容。
- [ ] 实现 Gateway 参数与输出校验、可信 CallContext 解析、Evidence 快照和脱敏错误。
- [ ] 先实现受限 local-files；定义并实现一个只读 Calendar Connector，未选平台时保持接入未完成状态。
- [ ] 运行 `pnpm test -- tests/gateway.test.ts`；用选定账号读取一个已授权事件和一份资料，记录 source URI、版本及读取时间。

交付：真实来源读取可追溯；专业角色无法访问未分配资料。真实连接失败不能回退到 fixture。

### P2：用户 Bot 的动态协作

文件：`bots/catalog.ts`、`bots/delegation.ts`、`runtime/pi-adapter.ts`、`runtime/pi-docs.ts`、`tests/delegation.test.ts`。

- [ ] 写测试：用户创建的不同职责 Bot 工具范围不同；直接任务回到原 Bot 聊天，主助手委派回到原任务；同一委派重放复用子会话；一个成功一个失败返回 partial；未知或不合法结果拒绝汇总。
- [ ] 从 P0b 的动态目录读取 BotDefinition；实现 DelegationRequest/BotResult schema、最小上下文、共享预算和全局并发 2。
- [ ] 实现无递归的委派、完成结果持久保存、取消传播、all-settled 汇总；用户 taskRevision 更新后旧结果只存历史。
- [ ] 运行 `pnpm test -- tests/delegation.test.ts`；强制退出于一个 Bot 已完成、另一个未完成的点，确认恢复没有重复委派或丢失成果。

交付：主助手从用户目录选择两个专业 Bot 协作并交付；任一自定义 Bot 也可直接接任务，结果包含来源、冲突和不足说明。

### P3：会议准备、纪要整理与成果

文件：`meetings/service.ts`、`artifacts/service.ts`、`tasks/service.ts`、`tests/meeting-flow.test.ts`。

- [ ] 写测试：缺责任人/期限保留空值；相互矛盾的纪要标待核；Artifact 未完整写入不能成为 succeeded；旧 revision 不能覆盖新成果。
- [ ] 实现 MeetingBrief、MeetingExtraction schema；事实关联 Evidence，建议单独标记；日期含时区并保留原始表达。
- [ ] 实现任务目录、临时文件与原子改名、Artifact 版本、hash、注册修复队列，以及成果发布与终态同事务。
- [ ] 运行 `pnpm test -- tests/meeting-flow.test.ts`；用真实会议资料生成并打开简报与行动项清单，核对引用和文件版本。

交付：从会议选择到会前简报，以及上传纪要到行动项草稿的可用流程。此时任务写入仍未启用。

### P4：授权写入与未知结果核对

文件：`actions/*`、`connectors/task-system.ts`、`tests/action-recovery.test.ts`。

- [ ] 写测试：已授权相同内容无需再次审批；内容/目标/revision 变化拒绝旧授权；并发重复执行只占一个动作身份；远端成功后断进程仍返回原 Receipt。
- [ ] 实现 Proposal、Grant、Attempt、Receipt、稳定幂等键、结果状态机和 ActionService；获授权动作通过持久 actionId 输入执行，不依赖一个仍在等待的模型工具栈。
- [ ] 实现 TaskSystemPort 的创建、唯一键查询、状态读取；核对超时返回 unknown，不将“未查到”误当安全重试依据。
- [ ] 写取消与失败路径：未发请求可取消，已发请求进入核对；unknown 禁止重发，无法确认进入 needs_review。
- [ ] 运行 `pnpm test -- tests/action-recovery.test.ts`；用户批准具体目标后，在测试资源创建真实任务并读回 ID/链接，演练回执落库前退出。

交付：仅对选定任务系统的受控创建能力。无可靠幂等/核对能力则交付草稿，并将真实写入标为阻塞。

### P5：持久调度与安静的站内提醒

文件：`routines/*`、`notifications/service.ts`、`tests/scheduler.test.ts`。

- [ ] 用虚拟时间写测试：一次性/每日、时区边界、24 小时补跑期限、重复 tick、计划修改、暂停和 skipped_overlap。
- [ ] 实现 Routine 版本、Occurrence 唯一键、与 Run/Outbox 原子关联；按设计第 9 节处理遗漏执行。
- [ ] 优先用 TaskSystemPort 读状态并比较；需要总结时再调用模型；通知按变化指纹去重。
- [ ] 运行 `pnpm test -- tests/scheduler.test.ts`；停服务跨过一次触发时间，恢复后确认仅执行一次、无变化不新增通知。

交付：一个用户显式创建的会议行动项检查计划，能暂停，重启后仍有效。

### P6：可更正与可撤销的记忆

文件：`memory/service.ts`、`contracts/domain.ts`、`tests/memory.test.ts`。Bot 级记忆与工作区/项目级记忆分别过滤。

- [ ] 写测试：明确保存才进入长期记忆；跨项目与跨 Bot 查询不泄露；更正后只注入最新版；资料撤权后旧摘要不能提供内容。
- [ ] 实现用户偏好、项目摘要、来源版本、检索过滤和更正/撤销；首次提供结构化查询或全文检索。
- [ ] 把按 owner、botId、project 与资料范围筛选后的记忆注入主助手/专业任务，记录本 Run 使用的记忆版本；不共享完整历史聊天。
- [ ] 运行 `pnpm test -- tests/memory.test.ts`；保存并更正一条偏好，再开新任务验证实际上下文。

交付：用户能看懂并控制助手保存的内容。

### P7：顺畅创建、Web 流程与常驻验收

文件：`api/routes.ts`、`web/src/*`、`scripts/recovery-drill.ts`、`tests/recovery.e2e.test.ts`、`docs/operations/*`。

- [ ] 实现设计第 10 节的 API、版本冲突、会话认证和权限化下载；SSE 重连以持久快照恢复，不只拼接客户端旧事件。
- [ ] 实现 BotCreate、BotProfile、独立 Bot 聊天、TaskPanel、ActionCard、RoutinePanel、MemoryPanel；显示待核、回执、测试模式和分开命名的取消/暂停操作。
- [ ] 验证点击创建和明确自然语言创建指令使用同一 BotService；建议性表达仅显示建议卡。输入保留、重复提交抑制、失败重试与刷新后导航正确；本机测试环境创建 HTTP 响应 p95 ≤ 1 秒（不含外部网络），模型首回复单独计时。
- [ ] 在真实浏览器验证桌面与手机宽度：新建自定义 Bot → 直接交代工作 → 从模板创建会议 Bot → 主助手协调用户 Bot → 上传纪要 → 审阅/授权 → 打开远端任务 → 定时提醒；刷新后成果与状态一致。
- [ ] 实现恢复演练脚本，覆盖提交映射前、子 Bot 完成后、Artifact 发布前、外部回执前和调度触发后退出；运行 `pnpm test -- tests/recovery.e2e.test.ts` 与 `pnpm recovery:drill`。
- [ ] 在已选常驻设备配置服务监督、独占宿主锁、认证、HTTPS、备份与恢复；备份恢复后核对数据库和成果清单。
- [ ] 运行 `pnpm typecheck`、`pnpm test`、`pnpm build`；在 `acceptance.md` 写明版本、资料、测试/真实证据、成果链接和未覆盖项。

交付：完整 MVP。仅构建通过或本机页面可打开不足以满足此阶段。

## 4. 发布与验收边界

离线通过：合同、合成场景、故障演练通过。

创建体验通过：名字或职责即可创建，直接任务可执行，编辑/隐藏/归档状态清楚，无模型/账号前置配置障碍；按目标记录延迟。

真实资料通过：指定日历和资料可读，真实会议成果已核对。

真实动作通过：具体授权目标的任务创建、读回与幂等恢复已验证。

常驻通过：页面关闭后任务继续，服务重启恢复、计划补跑、远程访问与备份恢复完成。

只有以上对应证据齐备才标记 MVP 完成。没有账号、模型预算或部署目标时记录精确阻塞项，不用模拟成功替代。

## 5. 下一步执行入口

用户启动实现后，从 P0 开始。P0–P3 可先用受限本地材料与 Faux 完成离线部分；真实模型调用、外部接入和部署在对应阶段依据已明确的目标、范围与预算执行。

本计划无需先构建完整多 Bot 平台、浏览器云电脑或全部 Connector。P0 独立形成可验证恢复底座；P0b 交付用户 Bot 创建与管理；P1–P3 形成动态协作与可用会议成果；P4–P7 补齐业务动作、主动跟进与正式验收。
