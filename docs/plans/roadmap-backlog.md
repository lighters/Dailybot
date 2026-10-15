# Roadmap 任务卡（M2–M6）

更新：2026-10-15 · 基线：`582b7af`。来源：[ROADMAP.md](../../ROADMAP.md)。M1 已展开为逐步执行计划：[2026-10-15-m1-real-work-foundation.md](2026-10-15-m1-real-work-foundation.md)。

M2–M6 依赖尚未决定的平台、部署目标或 M1 产出的合同，因此这里写到“可以开工的 spec”粒度：目标、阻塞决策、文件边界、冻结合同草案、测试与验收证据。进入某阶段时，协调者先确认阻塞项，再按 M1 计划的格式（writing-plans）把该阶段的卡片展开为 TDD 步骤。卡片中的类型名是合同草案，展开计划时可以调整，但必须在同一份计划里统一。

## 通用约束

所有卡片继承 [M1 计划的 Global Constraints](2026-10-15-m1-real-work-foundation.md#global-constraints) 与 [AGENTS.md](../../AGENTS.md)。另外：

- 每张卡对应一次可独立评审的交付（一个或多个 Conventional Commit），合入前 `pnpm typecheck && pnpm test && pnpm build` 通过。
- 存储变更以 `productMigrations` 新步骤实现（M1 Task 1 框架），附备份/回滚/旧二进制读写测试。
- 外部平台、真实模型、实体手机、部署分别给证据；Faux/mock 不改称真实成功。

## 卡片格式

`ID · 优先级 · 依赖`，然后：**目标**、**阻塞决策**、**文件**、**合同草案**、**测试**、**验收证据**。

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

**M2 退出验收**：见 ROADMAP M2。

---

## M3 · 多 Bot 协作与成果版本

### R3-01 · P0 · 依赖 R2-00 — 稳定交办协议接入主宿主

- **目标**：把 `src/bots/delegation.ts` 的 `delegationId`、deadline、角色/任务 revision、历史结果与 partial 汇总替换 `src/tasks/handoff.ts` 的单 Bot 路径。
- **阻塞决策**：无。
- **文件**：`src/tasks/handoff.ts`、`src/bots/delegation.ts`、`src/runtime/pi-adapter.ts`、`src/storage/migrations.ts`。
- **合同草案**：`delegate_to_bot` 参数改为 `{ instruction; delegations: { botId; objective; acceptanceCriteria?: string[] }[] }`（本卡限制长度 1，R3-02 放开）；每个子任务有 `DelegationRequest`；旧 `delegationResult` 迁移为单元素 `delegations`。
- **测试**：旧单 Bot 任务读取不变；SIGKILL 后复用原 delegationId；取消父任务级联；共享预算耗尽时 partial。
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
- **测试**：推断不自动变 active；删除后新任务不可见但旧任务快照保留引用；作用域隔离。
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

### R6-01 · P1 · 依赖 M4、M5 — 受控执行环境

- **阻塞决策**：浏览器/桌面环境形态（本机隔离浏览器 profile 或远程容器）。
- **合同草案**：`ComputerSession { sessionId; ownerId; kind: 'browser'; status: 'idle' | 'bot' | 'user'; leaseHolder?: { taskId; expiresAt } }`；同一时间只有一个持有者；用户接管立即撤销 Bot 租约。
- **测试**：两个任务争用同一页面；接管后 Bot 操作被拒。

### R6-02 · P1 · 依赖 R6-01、R4-02 — 受控操作能力

- **合同草案**：浏览器动作经 Gateway，能力名 `computer.navigate|read|click|type`；登录、验证码、写入/发送步骤强制 `handoff_to_user`；页面文字不能授权。

### R6-03 · P2 · 依赖 R6-02 — 示范到流程

- **合同草案**：`WorkflowDraft { steps: { action; target; parameters; requiresUser: boolean }[]; permissions; version }`；录制不保存密码、令牌与完整浏览历史；运行时页面变化 → 暂停并请求修复。
- **验收证据**：一个选定应用的完整真实工作流。
