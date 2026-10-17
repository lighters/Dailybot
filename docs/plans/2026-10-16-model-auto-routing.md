# 模型自动选型 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用户只需连接任意 Pi 支持的模型账号，Dailybot 按任务类型自动选择 `strong` / `fast` / `economy` 档位的真实模型，流开始前失败时在冻结的候选之间降级，并在任务中只读展示实际使用的模型。

**Architecture:** 新增 `src/models/routing/`：纯函数完成任务归类、候选排序与失败分类；`ModelRouter` 维护已授权模型目录的内存快照，供同步的任务准入使用；`ModelHealth` 把失败记录存进产品库。Pi 会话固定配置为虚拟 provider `dailybot/<tier>`，由 `RequestBudget` 实现的路由 provider 逐个尝试候选：每次尝试都预留预算，通过 `models.getAuth()` 拿到授权后直接调用原始的真实 provider。所有真实 provider 仍以预算包装后的形式注册给 Pi，保证旧任务（直接配置为 `openai`）照常计数。

**Tech Stack:** TypeScript、Node 24.19+、Pi AI / Pi Durable 1.1.0（`builtinProviders()`、`Models.getAvailable/getAuth/login/logout`）、Fastify 5、React 19、Vitest 3。不新增依赖。

**Spec:** [docs/design/2026-10-16-model-auto-routing-design.md](../design/2026-10-16-model-auto-routing-design.md)

## Global Constraints

- 遵守 [AGENTS.md](../../AGENTS.md) 的代码标准、测试标准与提交前检查；每个任务提交前运行 `pnpm check`（只改文档的提交除外）。
- 不新增 npm 依赖；Pi 系列保持 `1.1.0`。
- 价格分界常量：`ECONOMY_MAX_OUTPUT_PRICE = 2`、`FAST_MAX_OUTPUT_PRICE = 15`、`STRONG_MAX_OUTPUT_PRICE = 80`（每百万输出 token，美元）；`HEALTH_WINDOW_MS = 15 * 60_000`；`MAX_ROUTE_CANDIDATES = 3`；`ROUTING_POLICY_VERSION = 1`。
- 流开始前，单次请求最多尝试 `MAX_ROUTE_CANDIDATES` 个冻结候选，每个一次，每次尝试都预留预算；流开始后不重放、不换模型。删除“同一模型 `Connection error.` 重试 1 次”的旧逻辑。
- 预算规则不变：每日真实请求上限、每任务上限、父子共享上限、失败与中断计入。`calls.provider` 写真实 provider id。
- API key 不得出现在 `product.sqlite`、事件、SSE、日志、任务记录、接口响应或错误信息中。
- 没有已连接 provider 时任务走 `faux`，行为与现在完全一致；现有测试不得因此修改断言。
- 旧任务的 `TaskRecord.model` 保持原样运行；只有新任务写 `modelRoute`。
- 界面文字为中文；不提供没有真实接口的按钮。

## Review Focus

1. **授权在两次请求之间过期**：同一任务第一轮请求成功，工具调用后第二轮请求时 OAuth 刷新失败，必须换到下一个候选完成任务，而不是整个任务失败 → Task 6 `token expiry between turns falls back on the next request`。
2. **用户在任务运行中断开账号**：已冻结的候选指向刚断开的 provider，路由必须把它当作不可用跳过，且不预留预算 → Task 6 `disconnected provider is skipped without a reservation`。
3. **只连接了一个聚合服务**（例如只有 OpenRouter）：去重规则不能把它的模型全部删掉；没有直连时聚合服务的模型照常入选 → Task 1 `aggregator models are kept when no direct provider offers them`。
4. **每日预算在两个候选之间耗尽**：第一个候选失败后预算正好用完，必须以预算错误结束，不能继续尝试第二个，也不能把任务标成降级成功 → Task 6 `budget exhaustion stops fallback`。
5. **Pi 目录更新后旧路由引用的模型消失**：重启后读取到的候选不在目录里，跳过并记 `model_unavailable`，不预留 → Task 6 `missing catalog model is skipped without a reservation`。

## 文件结构

| 文件 | 职责 | Task |
|---|---|---|
| `src/models/routing/policy.ts`（新） | 类型、常量、`classifyTask`、`rankCandidates`、`estimateInputTokens` | 1 |
| `src/models/routing/failures.ts`（新） | `classifyFailure` | 2 |
| `src/models/routing/health.ts`（新） | `ModelHealth`：健康记录读写 | 3 |
| `src/storage/migrations.ts` | 迁移 `to: 6` | 3 |
| `src/models/routing/router.ts`（新） | `ModelRouter`：目录快照、`route()`、`preview()` | 4 |
| `src/contracts/domain.ts` | `ModelRoute`、`ModelUsage` 字段；`isLiveTask()` | 5 |
| `src/tasks/service.ts`、`src/tasks/handoff.ts` | 准入时写 `modelRoute` | 5 |
| `src/runtime/pi-adapter.ts` | 会话配置 `dailybot/<tier>`；`live` 判断 | 5 |
| `src/runtime/budget.ts` | 路由 provider 与降级；删除旧重试 | 6 |
| `src/models/service.ts` | 注册全部内置 provider；连接管理；状态 | 6, 8 |
| `scripts/routing-recovery-worker.ts`（新） | 强杀演练 worker | 7 |
| `src/api/routes.ts` | 连接接口，删除旧接口 | 8 |
| `web/src/ModelPanel.tsx`、`web/src/ModelUsage.tsx`（新）、`web/src/App.tsx`、`web/src/BotDetails.tsx` | 连接界面与模型标记 | 9 |
| `AGENTS.md`、`ROADMAP.md`、`Design.md`、`docs/operations/runbook.md`、`docs/operations/model-routing-acceptance.md`（新） | 文档与验收 | 10 |

依赖顺序：1、2、3 可并行 → 4 → 5 → 6 → 7；8 依赖 4、6；9 依赖 8；10 最后。共享文件 `domain.ts`、`pi-adapter.ts`、`budget.ts`、`routes.ts` 按任务顺序串行修改。

---

### Task 1: 档位策略纯函数

**Files:**
- Create: `src/models/routing/policy.ts`, `tests/model-routing-policy.test.ts`

**Interfaces:**
- Produces:

```ts
export type Tier = 'strong' | 'fast' | 'economy';
export interface CatalogModel {
  providerId: string; modelId: string; name: string; reasoning: boolean;
  contextWindow: number; outputPrice: number | undefined; subscription: boolean;
}
export interface RouteCandidate { providerId: string; modelId: string; subscription: boolean; crossTier: boolean }
export interface ModelRoute { tier: Tier; candidates: RouteCandidate[]; policyVersion: number; routedAt: string }
export interface HealthSnapshot {
  failures: Record<string, { lastFailureAt: string }>; // key: `${providerId}/${modelId}`
  needsReauth: ReadonlySet<string>;                    // providerId
}
export const AGGREGATOR_PROVIDERS: ReadonlySet<string>; // 值见 spec 3.3
export function tierOf(model: CatalogModel): Tier | undefined;      // undefined = 价格超过上限
export function classifyTask(task: TaskRecord): Tier;               // spec 3.2 规则 1–5
export function estimateInputTokens(task: TaskRecord): number;      // 中文 2 字符 ≈ 1 token，其余 4 字符 ≈ 1 token
export function rankCandidates(models: readonly CatalogModel[], health: HealthSnapshot, tier: Tier, now: Date): RouteCandidate[];
```

- `outputPrice` 为 `undefined` 表示没有价格信息（`cost` 缺失或输入、输出都为 0）。
- “同一模型”的比较键：`modelId` 去掉第一个 `/` 之前的前缀、去掉末尾 `-YYYYMMDD` 或 `-YYYY-MM-DD`、转小写。

- [ ] **Step 1: 写失败测试** `tests/model-routing-policy.test.ts`，用内联的 `CatalogModel` 数组：

```ts
test('tierOf follows price bands and reasoning', ...)
  // 输出价 1.5 → economy；2.5 → fast；15 → fast；16 且 reasoning → strong；16 非 reasoning → fast；81 → undefined
  // 无价格 + reasoning → strong；无价格 + 非 reasoning → fast
test('classifyTask applies rules in order', ...)
  // summary/reply → economy；delegation → strong；主助手 '让「会议助手」负责：整理纪要' 且 delegationContext 非空 → strong
  // capabilities.web=true 的 routine → strong；普通 chat → fast
test('rankCandidates prefers healthy, subscription, then price', ...)
  // strong：同为健康、订阅优先；同为 API key 时价格高者在前；fast/economy 价格低者在前；同分按 providerId/modelId 字典序
test('recent failures sort last and needs_reauth providers are excluded', ...)
  // 10 分钟前失败的排到同档最后；16 分钟前失败的不受影响；needsReauth 中的 provider 一个都不出现
test('direct providers win over aggregators for the same model', ...)
  // anthropic/claude-opus-x 与 openrouter 的 'anthropic/claude-opus-x' 只保留 anthropic
test('aggregator models are kept when no direct provider offers them', ...)
test('cross-tier fill takes the lower tier first and is marked', ...)
  // 只有 1 个 strong、2 个 fast、1 个 economy → strong 路由 = [strong, fast1(crossTier), fast2(crossTier)]
  // 只有 strong 模型时 fast 路由全部来自 strong 且 crossTier=true
test('returns at most three candidates and an empty list when nothing is connected', ...)
```

- [ ] **Step 2: 运行确认失败** — `pnpm vitest run tests/model-routing-policy.test.ts`，Expected: FAIL（模块不存在）。
- [ ] **Step 3: 实现 `policy.ts`**，常量取 Global Constraints 中的值；`classifyTask` 的规则 3 复用 `delegationIntent()`。
- [ ] **Step 4: 运行通过** — 同上命令 PASS；`pnpm check --style-only` 通过。
- [ ] **Step 5: Commit** — `git add src/models/routing/policy.ts tests/model-routing-policy.test.ts && git commit -m "feat(models): add tier classification and candidate ranking policy"`

### Task 2: 失败分类

**Files:**
- Create: `src/models/routing/failures.ts`, `tests/model-routing-failures.test.ts`

**Interfaces:**
- Produces:

```ts
export type FallbackReason = 'auth' | 'network' | 'rate_limit' | 'server_error'
  | 'model_unavailable' | 'unsupported_feature' | 'context_overflow';
export interface FailureSignal { status?: number; modelsErrorCode?: string; transportCode?: string; message?: string }
export function classifyFailure(signal: FailureSignal): FallbackReason | undefined;
```

- 规则按顺序：`modelsErrorCode` 为 `oauth`/`auth`，或 `status` 为 401/403 → `auth`；`transportCode` 存在，或 `message === 'Connection error.'` → `network`；`status` 429 → `rate_limit`；500–599 → `server_error`；404 → `model_unavailable`；`message` 匹配 `/tool|function call/i` 且包含 `support` → `unsupported_feature`；匹配 `/context (length|window)|too many tokens|maximum context/i` → `context_overflow`；否则 `undefined`。

- [ ] **Step 1: 写失败测试**：`test.each` 覆盖上述每条规则；`{ status: 400, message: 'invalid request' }` 与 `{}` 返回 `undefined`。
- [ ] **Step 2: 运行确认失败** — `pnpm vitest run tests/model-routing-failures.test.ts`。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 运行通过**。
- [ ] **Step 5: Commit** — `git commit -m "feat(models): classify pre-stream model failures for fallback"`

### Task 3: 迁移 `to: 6` 与健康记录

**Files:**
- Create: `src/models/routing/health.ts`, `tests/model-health.test.ts`
- Modify: `src/storage/migrations.ts`, `tests/store-migration.test.ts`

**Interfaces:**
- 迁移 `to: 6`：
  - `ALTER TABLE calls ADD COLUMN model_id TEXT`；`tier TEXT`；`attempt INTEGER`；`fallback_reason TEXT`。
  - `UPDATE records SET data = json_set(data,'$.deprecated',json('true')) WHERE kind='settings' AND id='model'`。
- Produces:

```ts
export class ModelHealth {
  constructor(store: ProductStore);
  recordFailure(providerId: string, modelId: string, reason: FallbackReason, now: Date): void;
  recordSuccess(providerId: string, modelId: string): void;
  markNeedsReauth(providerId: string, now: Date): void;
  clearProvider(providerId: string): void;      // 删除该 provider 的 provider-health 与全部 model-health
  needsReauth(providerId: string): boolean;
  snapshot(): HealthSnapshot;
}
```

- 存储：kind `model-health`，id `${providerId}/${modelId}`，值 `{ providerId, modelId, lastFailureAt, reason, consecutiveFailures }`；kind `provider-health`，id `providerId`，值 `{ status: 'needs_reauth', since }`。`recordFailure` 的 `reason` 为 `auth` 时同时调用 `markNeedsReauth`。

- [ ] **Step 1: 写失败测试**
  - `tests/store-migration.test.ts` 追加 `v5 store gains routing columns and keeps settings/model readable`：v5 库含 `settings/model` 记录，迁移后 `PRAGMA table_info(calls)` 含 4 个新列，`settings/model` 的原字段不变并多出 `deprecated: true`；用旧代码的 `INSERT INTO calls(id,run_id,status,usage,created_at,provider)` 仍可写入。
  - `tests/model-health.test.ts`：失败累计 `consecutiveFailures`、成功清零；`auth` 失败使 `needsReauth` 为真；`clearProvider` 只清该 provider；`snapshot()` 结构与 Task 1 的 `HealthSnapshot` 一致；重新打开 store 后记录仍在。
- [ ] **Step 2: 运行确认失败**。
- [ ] **Step 3: 实现** 迁移步骤与 `ModelHealth`。
- [ ] **Step 4: 运行通过** — `pnpm vitest run tests/store-migration.test.ts tests/model-health.test.ts`。
- [ ] **Step 5: Commit** — `git commit -m "feat(storage): add routing columns and model health records"`（正文写明：新增列可空、迁移前自动备份、旧版本可读写、回退方式）

### Task 4: `ModelRouter` 目录快照

**Files:**
- Create: `src/models/routing/router.ts`, `tests/model-router.test.ts`

**Interfaces:**
- Consumes: Task 1 全部导出；`ModelHealth.snapshot()`
- Produces:

```ts
export class ModelRouter {
  constructor(deps: { models: Models; health: ModelHealth; now?: () => Date });
  refresh(signal?: AbortSignal): Promise<void>;          // 读取 models.getAvailable()，排除 'faux'、'dailybot'
  route(task: TaskRecord): ModelRoute | undefined;       // 同步；快照为空时返回 undefined
  preview(): Record<Tier, RouteCandidate | undefined>;    // 各档位第一个候选
  connected(): boolean;
}
```

- `refresh()` 对每个已授权 provider 调用 `models.checkAuth(providerId)` 得到授权类型，`subscription` 取 `provider.auth.oauth?.isSubscription === true && type === 'oauth'`。
- `route()`：`tier = classifyTask(task)`；若 `estimateInputTokens(task)` 大于 `fast` 首选候选 `contextWindow` 的 70%，且 `tier === 'fast'`，改为 `strong`；候选由 `rankCandidates(snapshot, health.snapshot(), tier, now)` 得出；返回 `{ tier, candidates, policyVersion: ROUTING_POLICY_VERSION, routedAt }`。

- [ ] **Step 1: 写失败测试** `tests/model-router.test.ts`：用 `createModels()` 注册两个 `fauxProvider({ provider: 'fake-a', models: [...] })`、`fauxProvider({ provider: 'fake-b', models: [...] })`，模型带 `cost`、`reasoning`、`contextWindow`。

```ts
test('route is undefined before any provider is available', ...)
test('refresh builds candidates from available models and excludes faux', ...)
test('long inputs upgrade fast tasks to strong', ...)
test('preview reports the first candidate per tier', ...)
test('a provider marked needs_reauth disappears from new routes', ...)
```

- [ ] **Step 2–4: 确认失败 → 实现 → `pnpm vitest run tests/model-router.test.ts` PASS。**
- [ ] **Step 5: Commit** — `git commit -m "feat(models): add model router over the available Pi catalog"`

### Task 5: 准入时写入路由并配置虚拟模型

**Files:**
- Modify: `src/contracts/domain.ts`, `src/tasks/service.ts`, `src/tasks/handoff.ts`, `src/runtime/pi-adapter.ts`, `src/app/bootstrap.ts`, `src/models/service.ts`
- Test: `tests/model-route-admission.test.ts`

**Interfaces:**
- Consumes: `ModelRouter.route()`（Task 4）
- Produces（`domain.ts`）：
  - `TaskRecord.modelRoute?: ModelRoute`
  - `TaskRecord.modelUsage?: { providerId: string; modelId: string; tier: Tier; crossTier: boolean; fallbacks: { providerId: string; modelId: string; reason: FallbackReason }[] }`
  - `export function isLiveTask(task: TaskRecord): boolean` — `(task.modelRoute?.candidates.length ?? 0) > 0 || task.model?.mode === 'chatgpt'`
- `TaskService` 构造参数 `selectModel?: () => ModelSelection` 改为 `routeModel?: (task: TaskRecord) => ModelRoute | undefined`。`send()`、`retryReply()` 在构造完 `TaskRecord` 后、写入前调用它，有结果时写 `modelRoute`，不再写 `model`。`HandoffService` 为子任务单独调用 `routeModel(child)`，不再复制父任务的 `model`。
- `PiAdapter.run()`：`const live = isLiveTask(task)`；`configure` 的 `model` 为 `task.modelRoute?.candidates.length ? { provider: 'dailybot', modelId: task.modelRoute.tier } : { provider: task.model?.providerId ?? 'faux', modelId: task.model?.modelId ?? 'faux-1' }`。
- `bootstrap.ts`：创建 `ModelHealth`、`ModelRouter`，启动时 `await router.refresh()`；把 `task => router.route(task)` 传给 `TaskService`；应用对象新增 `router`。
- `ModelService`：删除 `gpt-6.1-sol` 校验与 `gpt-6-astra` 改名逻辑；`selection()` 仅供旧任务兼容，不再被准入使用。

- [ ] **Step 1: 写失败测试** `tests/model-route-admission.test.ts`（用 bootstrap 的 `testHooks` 或注入 `routeModel` 的 `TaskService`）：

```ts
test('without connected providers tasks keep the faux path unchanged', ...)
  // modelRoute 为 undefined，回复包含 '模拟模式'
test('chat, summary, reply and delegation tasks get their own tiers', ...)
  // fast / economy / economy / strong
test('delegated child is routed for itself instead of copying the parent', ...)
test('legacy task with model field still runs on its recorded provider', ...)
```

- [ ] **Step 2: 运行确认失败**。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 运行通过** — 本测试与 `pnpm test` 全部 PASS（现有 Faux 测试不改断言）。
- [ ] **Step 5: Commit** — `git commit -m "feat(tasks): freeze model routes at admission and configure tier models"`

### Task 6: 路由 provider 与降级

**Files:**
- Modify: `src/runtime/budget.ts`, `src/runtime/pi-adapter.ts`, `src/models/service.ts`
- Test: `tests/model-fallback.test.ts`；修改 `tests/provider-retry.test.ts`（旧的“同模型重试 1 次”断言改为新策略）

**Interfaces:**
- Consumes: Task 2 `classifyFailure`、Task 3 `ModelHealth`、Task 5 `modelRoute`
- Produces:
  - `RequestBudget.reserve(runId: string, provider = 'faux', meta?: { modelId: string; tier: Tier; attempt: number }): string` — `meta` 写入 `calls` 新列。
  - `RequestBudget.routerProvider(deps: { raw: ReadonlyMap<string, Provider>; models: Models; health: ModelHealth }): Provider` — `id: 'dailybot'`，`getModels()` 返回 `strong`、`fast`、`economy` 三个模型（`contextWindow: ROUTER_CONTEXT_WINDOW = 128_000`，`maxTokens: 2048`，`reasoning: true`，`input: ['text']`，`cost` 全 0），无 `auth` 字段。
  - `export function applyResolvedAuth(model: Model<Api>, resolution: AuthResult, options: SimpleStreamOptions | undefined): { requestModel: Model<Api>; requestOptions: SimpleStreamOptions }` — 合并规则与 Pi `Models.applyAuth` 相同：显式 `apiKey` 优先，`headers` 合并，`env` 合并，`auth.baseUrl` 覆盖 `model.baseUrl`。
  - `ModelService` 构造：用 `builtinProviders()` 得到全部原始 provider；`models.setProvider(budget.wrap(raw))` 逐个注册（旧任务直连路径仍计数）；保留原始 provider 的 `Map` 供路由 provider 使用。`PiAdapter.open` 改为注册 `routerProvider` 与包装后的 `faux`，删除只注册 `connectedModels.provider` 的那一行。
- 每次请求的算法（实现在 `routerProvider().streamSimple` 内）：

```
input = payload(transcript); route = input.modelRoute; fallbacks = []
for attempt, candidate in route.candidates (最多 MAX_ROUTE_CANDIDATES):
  if health.needsReauth(candidate.providerId): fallbacks.push(auth); continue          // 不预留
  realModel = models.getModel(candidate.providerId, candidate.modelId)
  if !realModel: fallbacks.push(model_unavailable); continue                           // 不预留
  callId = reserve(runId, candidate.providerId, { modelId, tier, attempt })             // 预算错误直接失败并结束
  try resolution = await models.getAuth(realModel) catch ModelsError → 结算 error，按 classifyFailure 处理
  if !resolution: 结算 error，记 auth，continue
  stream raw.get(providerId).streamSimple(applyResolvedAuth(...))，fetch 用带状态码记录的 tracedFetch
  首个非错误事件之前出现 error → reason = classifyFailure({ status, modelsErrorCode, transportCode, message })
      reason 存在：结算 error、写 fallback_reason、health.recordFailure、fallbacks.push、continue
      reason 不存在：推送 error 事件并结束
  之后的事件原样推送；done → health.recordSuccess，写 modelUsage（含 crossTier 与 fallbacks），结束
全部候选失败：推送 error 事件，errorMessage 为 '所有可用模型暂时不可用，请检查模型连接'
```

- `tracedFetch` 在响应 `status >= 400` 时记录状态码，供 `classifyFailure` 使用；不读取响应体。

- [ ] **Step 1: 写失败测试** `tests/model-fallback.test.ts`：两个 Faux 假 provider，用 `appendResponses` 的工厂在流开始前抛出指定错误或返回正常回复。

```ts
test('pre-stream failure falls back to the next candidate and both attempts are reserved', ...)
  // calls 两行：attempt 0 status 'error' fallback_reason 'rate_limit'；attempt 1 status 'done'
  // modelUsage = { providerId: 'fake-b', fallbacks: [{ providerId: 'fake-a', reason: 'rate_limit' }] }
test('failure after the stream started does not switch models', ...)
test('auth failure marks the provider needs_reauth', ...)
test('budget exhaustion stops fallback', ...)
  // dailyLiveRequests=1：首个候选失败后不再尝试第二个，任务以每日上限错误结束
test('disconnected provider is skipped without a reservation', ...)
test('missing catalog model is skipped without a reservation', ...)
test('token expiry between turns falls back on the next request', ...)
  // 第一轮工具调用成功后让 fake-a 的 getAuth 抛 ModelsError('oauth')，第二轮由 fake-b 完成
test('all candidates failing ends with a readable error', ...)
test('legacy direct provider calls are still reserved', ...)
```

- [ ] **Step 2: 运行确认失败** — `pnpm vitest run tests/model-fallback.test.ts`。
- [ ] **Step 3: 实现**；同步修改 `tests/provider-retry.test.ts`：原“同模型重试 1 次”的用例改为“只有一个候选时网络错误不再重试”，其余断言保留。
- [ ] **Step 4: 运行通过** — `pnpm test` 全部 PASS。
- [ ] **Step 5: 独立只读审阅** — 本任务修改运行时与预算，合入前按 AGENTS.md 提交前检查第 5 条请另一个代理只读审阅 `budget.ts` 的 diff，结论写入交付说明。
- [ ] **Step 6: Commit** — `git commit -m "feat(runtime): route tier models across frozen candidates with fallback"`（正文写明重试策略变化与验证命令）

### Task 7: 降级中的强杀恢复

**Files:**
- Create: `scripts/routing-recovery-worker.ts`, `tests/routing-recovery.test.ts`

**Interfaces:**
- Consumes: Task 6 的路由 provider；`TestHooks.afterModelResponseHeaders`
- worker 参数：`<seed|recover> <dataDir>`。`seed` 注册 `fake-a`（流开始前返回 429）与 `fake-b`（正常但在响应头之后挂起），在 `fake-b` 的 `afterModelResponseHeaders` 处 `process.send({ event: 'boundary' })` 后挂起；`recover` 只注册 `fake-b`（正常）并等待任务完成后上报任务与 `calls`。

- [ ] **Step 1: 写失败测试** `tests/routing-recovery.test.ts`：`seed` 到达边界后 SIGKILL；`recover` 后断言：
  - 任务的 `modelRoute` 与 seed 时完全相同；
  - seed 期间的预留：`fake-a` 一行 `error`，`fake-b` 一行在启动时被标为 `interrupted`；
  - 任务 `succeeded`，`modelUsage.providerId === 'fake-b'`；
  - `calls` 总行数 ≤ 任务 `maxRequests`。
- [ ] **Step 2–4: 确认失败 → 实现 worker → `pnpm vitest run tests/routing-recovery.test.ts` PASS。**
- [ ] **Step 5: Commit** — `git commit -m "test(runtime): drill SIGKILL recovery during model fallback"`

### Task 8: 连接管理接口

**Files:**
- Modify: `src/models/service.ts`, `src/api/routes.ts`
- Test: `tests/model-connections.test.ts`；修改 `tests/model-connection.test.ts`、`tests/http.test.ts` 中引用已删接口的用例

**Interfaces:**
- Consumes: `ModelRouter.refresh()/preview()`、`ModelHealth.clearProvider()`、`needsReauth()`
- Produces（`ModelService`）：
  - `connections(): Promise<ConnectionInfo[]>`，`ConnectionInfo = { providerId; name; authTypes: { type: 'oauth' | 'api_key'; name: string; subscription: boolean }[]; status: 'disconnected' | 'connected' | 'needs_reauth'; connectedType?: 'oauth' | 'api_key' }`，排序：已连接 → 有订阅授权 → 其他，同组按 `name`。
  - `beginLogin(providerId: string, type: 'oauth')`：同一时间只允许一个，否则 409 `已有一个授权正在进行`；`auth_url` 只校验 `https:`，`login` 状态新增 `host` 字段。
  - `saveApiKey(providerId: string, key: string)`：调用 `models.login(providerId, 'api_key', interaction)`，`interaction.prompt` 直接返回 `key`；失败时错误为 `API key 未保存，请检查后重试`，不含原始错误信息。
  - `disconnect(providerId: string)`：`models.logout` + `health.clearProvider` + `router.refresh()`。
  - 登录成功、保存 key 后都调用 `health.clearProvider(providerId)` 与 `router.refresh()`。
  - `status()` 返回 spec 5.2 的结构：`{ connections, routing: router.preview(), budget, maxConcurrentRequests, autoSummary, liveLimit, liveUsed, lifetimeLiveUsed, login }`。
- 路由：按 spec 5.2 新增 5 个连接接口，`providerId` 不在 `builtinProviders()` 中或为 `faux`/`dailybot` 时 404；`api-key` body schema `{ key: string, minLength 1, maxLength 4096 }`。删除 `/api/models/login`（旧路径）、`/api/models/activate`、`/api/models/simulation`。

- [ ] **Step 1: 写失败测试** `tests/model-connections.test.ts`：

```ts
test('connections list Pi providers with their auth types and sort connected first', ...)
test('unknown and reserved provider ids return 404', ...)
test('a second concurrent oauth login is rejected', ...)
test('api key is saved through Pi and never echoed or stored in product data', ...)
  // 保存 'sk-test-SECRET-123' 后：响应体、GET /api/models、eventsAfter(0)、readFileSync(product.sqlite) 均不含该字符串
test('disconnect removes credentials, health and routing preview', ...)
test('existing openai oauth credential shows as connected after upgrade', ...)
```

- [ ] **Step 2–4: 确认失败 → 实现 → `pnpm test` PASS。**
- [ ] **Step 5: 独立只读审阅**（修改 HTTP 接口与凭据处理）。
- [ ] **Step 6: Commit** — `git commit -m "feat(api): manage Pi model connections instead of manual model selection"`

### Task 9: 连接界面与任务模型标记

**Files:**
- Create: `web/src/ModelUsage.tsx`
- Modify: `web/src/ModelPanel.tsx`, `web/src/App.tsx`, `web/src/BotDetails.tsx`, `web/src/styles.css`, `tests/grokbot-ui.test.ts`

**Interfaces:**
- Consumes: Task 8 的 `/api/models` 结构；`TaskRecord.modelUsage`
- Produces:
  - `ModelUsageBadge(props: { usage?: TaskRecord['modelUsage'] }): JSX.Element | null` — 文案：`<模型名或 modelId> · <档位>`；`crossTier` 时追加 ` · 跨档`；有 `fallbacks` 时追加 ` · 已降级 N 次（<第一个原因的中文>）`。原因中文：`auth` 授权失效、`network` 网络错误、`rate_limit` 限流、`server_error` 服务异常、`model_unavailable` 模型不可用、`unsupported_feature` 功能不支持、`context_overflow` 内容过长。
  - `ModelPanel` 结构：标题“模型连接”；“当前自动选用”三行只读（`strong`/`fast`/`economy`，无候选时显示“未连接”）；可搜索的 provider 列表与状态、按钮；预算、并发、自动摘要设置保持原样。空态文案：`还没有连接模型账号，任务将以模拟模式运行。`
- 删除面板中的模型选择、启用、切回模拟三处控件。

- [ ] **Step 1: 写失败测试**（追加到 `tests/grokbot-ui.test.ts`）：
  - `ModelUsageBadge` 渲染正常、跨档、降级三种文案；`usage` 为空时返回 null。
  - `ModelPanel` 的连接行在 `connected`、`needs_reauth`、`disconnected` 下分别显示“断开”、“重新连接”、“用订阅登录 / 填写 API key”。
- [ ] **Step 2–4: 确认失败 → 实现 → `pnpm test`、`pnpm build` 通过。**
- [ ] **Step 5: 实际渲染** — 临时数据目录 `pnpm build && pnpm start`，桌面与 390×844 截图连接页与带标记的任务卡片；截图放 `outputs/` 并加入 `.gitignore` 白名单。
- [ ] **Step 6: Commit** — `git commit -m "feat(web): show model connections and read-only routing badges"`

### Task 10: 文档、AGENTS.md 与真实验收

**Files:**
- Create: `docs/operations/model-routing-acceptance.md`
- Modify: `AGENTS.md`, `ROADMAP.md`, `Design.md`, `docs/operations/runbook.md`, `docs/design/2026-10-16-model-auto-routing-design.md`（状态改为“已实现”）

- [ ] **Step 1: AGENTS.md** — 按 spec 第 6 节替换两句：默认模型一句、流开始前重试一句。
- [ ] **Step 2: ROADMAP / Design / runbook** — 能力表新增“模型连接与自动选型”一行；Design.md 记录模型连接页与任务标记；runbook 写明连接方式、档位规则入口、如何暂停真实请求（每日预算 0）。
- [ ] **Step 3: 全量检查** — `pnpm check`，记录文件数与用例数。
- [ ] **Step 4: 真实验收（需你授权的账号与预算）** — 按 spec 7.2 的三个场景执行，每个场景最多 3 个已计数预留，失败不重试；记录任务 id、`modelUsage`、`calls` 行与降级原因，写入 `docs/operations/model-routing-acceptance.md`，Faux 与真实结果分开。
- [ ] **Step 5: Commit** — `git commit -m "docs: record model auto-routing behaviour and acceptance"`
