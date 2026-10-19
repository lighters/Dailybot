# 内置免费模型 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 受邀用户输入邀请码后即可使用由服务端网关代理的 MiniMax M3，MiniMax 密钥只存在于网关服务器。

**Architecture:** 新增独立进程 `src/gateway/`（Fastify + `node:sqlite`），提供 Anthropic Messages 兼容的 `/v1/messages`、邀请码兑换、用量查询和仅本机可用的管理 CLI。本机宿主用 Pi 的 `createProvider` 注册 `dailybot-free` provider 指向网关，只在用户自己的模型没有候选时作为兜底参与自动路由。

**Tech Stack:** TypeScript、Node 24.19+、Fastify 5.6.1、`node:sqlite`、Pi AI 1.1.0（`createProvider`、`anthropicMessagesApi`）、React 19、Vitest。不新增 npm 依赖。

**Spec:** [docs/design/2026-10-19-built-in-free-model-design.md](../design/2026-10-19-built-in-free-model-design.md)

## Global Constraints

- MiniMax 密钥只从网关进程的环境变量 `MINIMAX_API_KEY` 读取；不进入仓库、测试夹具、日志、HTTP 响应或宿主。测试用假上游和假密钥 `sk-upstream-TEST`。
- 设备令牌与邀请码在网关只存 SHA-256 哈希；令牌只在兑换响应中返回一次；宿主不把令牌返回给浏览器、不写日志、不放进错误信息。
- 额度默认值：每用户每上海自然日 `100` 次、每用户并发 `2`；全体每日、每月上限和总开关在网关 `settings` 表中，管理 CLI 可改。所有档位都按 1 次计。
- 上游固定为 `https://api.minimaxi.com/anthropic`，模型改写为 `MiniMax-M3`（网关常量 `UPSTREAM_MODEL`）。单次请求 `max_tokens` 上限 `8192`，请求体上限 `2 MiB`。
- 请求在转发上游之前扣减额度；失败、中断都计入，不退还。
- 错误 `error.type` 取值且仅取：`invalid_token`、`device_revoked`、`invite_invalid`、`user_quota_exhausted`、`concurrency_limited`、`service_paused`、`global_quota_exhausted`、`upstream_error`；同值写入响应头 `x-dailybot-free-error`。
- 网关不保存、不记录请求与回复正文（Fastify logger 只记录方法、路径、状态码、耗时）。
- Provider id `dailybot-free`（`dailybot` 已被路由器保留）；模型 id `dailybot-free`，元数据复制 Pi 1.1.0 `MINIMAX_CN_MODELS['MiniMax-M3']`。
- 网关地址：`AppOptions.freeGatewayUrl` ?? `process.env.DAILYBOT_FREE_GATEWAY_URL`；都没有时不注册 provider，界面显示“免费模型暂未开放”。
- 用户可见文案（逐字）：隐私说明“免费模型的请求会经过 Dailybot 服务器转发给 MiniMax。服务器只记录次数和 token 用量，不保存对话内容。连接自己的模型后，请求将直接发往你选择的服务。”；额度用完“今日免费额度已用完，可连接自己的模型”；服务暂停“免费模型暂时暂停，可连接自己的模型”；用量读取失败“暂时无法读取免费额度”。
- 遵守 AGENTS.md 代码标准：新增行 ≤140 字符，无 `any` / `as unknown as`，长文案为命名常量，每个提交过 `pnpm check`。

## Review Focus

- 同一邀请码被两个请求同时兑换：只有一个成功拿到令牌，另一个收到 `invite_invalid`。→ Task 1 测试 `redeem is single-use under concurrent calls`。
- 客户端在流中途断开：网关释放并发名额，这次请求仍计入当日次数。→ Task 2 测试 `client abort releases the concurrency slot and still counts`。
- 上海零点前后：23:59 用完额度的用户在 00:00 恢复；UTC 零点不重置。→ Task 1 测试 `quota resets at Shanghai midnight, not UTC midnight`。
- 网关不可达：用量接口返回明确不可用而不是旧数字；路由按 `network` 降级，不把设备标为需要重新授权。→ Task 4 测试 `usage reports unavailable when the gateway is down`、Task 5 测试 `unreachable gateway falls back as network, not auth`。
- 令牌泄漏：兑换成功、兑换失败、`/api/models` 状态、错误响应里都不出现令牌原文。→ Task 4 测试 `device token never appears in host responses`。

---

### Task 1: 网关存储与额度

**Files:**
- Create: `src/gateway/store.ts`
- Test: `tests/gateway-store.test.ts`

**Interfaces:**
- Consumes: `shanghaiDayWindow(now)` from `src/models/budget-settings.ts`（纯函数，唯一允许从宿主导入的符号）。
- Produces:
  - `class GatewayStore { constructor(path: string, now?: () => Date); close(): void }`
  - `createInvite(userName: string): { code: string }` — 新建用户与一次性邀请码（格式 `DB-` + 12 位大写 base32，分 4 段）。
  - `redeem(code: string, deviceName: string): { token: string; deviceId: string } | undefined` — 单事务完成；无效、已用、已撤销返回 `undefined`。令牌为 32 字节随机数 base64url，前缀 `dbf_`。
  - `authenticate(token: string): { userId: string; deviceId: string } | 'revoked' | undefined`
  - `reserve(userId: string): { callId: string } | GatewayErrorType` — 按顺序检查 `paused` → 全体每日/每月上限 → 用户当日上限 → 用户并发；通过则写一条 `usage` 行（状态 `pending`）并占用并发名额。
  - `settle(callId: string, result: { status: number; inputTokens?: number; outputTokens?: number }): void` — 写状态与 token，释放并发名额；对同一 `callId` 幂等。
  - `usageOf(userId: string): { used: number; limit: number; service: 'ok' | 'exhausted' | 'paused' }`
  - `revokeUser(userId: string): void`、`revokeDevice(deviceId: string): void`、`listUsers(): { userId: string; name: string; usedToday: number }[]`
  - `readSettings(): GatewaySettings`、`updateSettings(patch: Partial<GatewaySettings>): GatewaySettings`，其中 `GatewaySettings = { perUserDaily: number; perUserConcurrency: number; globalDaily: number; globalMonthly: number; paused: boolean }`，默认 `{100, 2, 2000, 30000, false}`；数值校验为非负整数，非法值抛 `Error('设置无效')`。
  - `type GatewayErrorType`（Global Constraints 中的 8 个字面量联合）。
- 并发名额保存在 SQLite（`usage.status='pending'`），进程启动时把遗留的 `pending` 改为 `interrupted`，保证重启后名额不被永久占用。

- [ ] **Step 1: 写失败测试** — 每个测试用 `mkdtemp` 目录、注入的 `now`：
  - `redeemed invite yields a token that authenticates`：`authenticate(token)` 返回同一 `userId`。
  - `redeem is single-use under concurrent calls`：`Promise.all` 两次 `redeem(code)`，恰好一个非 `undefined`。
  - `stores only hashes`：读 SQLite 文件原始字节，不包含令牌和邀请码原文。
  - `revoked device authenticates as revoked`。
  - `reserve counts failures and refuses the 101st request`：100 次 `reserve`+`settle(status: 500)` 后第 101 次返回 `'user_quota_exhausted'`。
  - `concurrency limit is per user`：同一用户两次未结算的 `reserve` 后第三次返回 `'concurrency_limited'`；另一用户不受影响。
  - `quota resets at Shanghai midnight, not UTC midnight`：`2026-10-20T15:59:00Z` 用完后，`2026-10-20T16:00:00Z` 可再预留；`2026-10-21T00:00:00Z`（UTC 零点）与前者同一天计数。
  - `paused and global caps are checked before the user quota`：`paused` 返回 `'service_paused'`；`globalDaily: 1` 时第二个用户返回 `'global_quota_exhausted'`。
  - `restart clears pending reservations`：未结算即 `close()` 后重开，同一用户可再预留 2 个并发。
- [ ] **Step 2: 运行确认失败** — `pnpm vitest run tests/gateway-store.test.ts`，预期 FAIL（模块不存在）。
- [ ] **Step 3: 实现 `src/gateway/store.ts`** — `DatabaseSync` + `PRAGMA journal_mode=WAL`；所有检查与写入在同一 `BEGIN IMMEDIATE` 事务内完成；月窗口按上海时区当月 1 日 00:00 计算。
- [ ] **Step 4: 运行确认通过** — 同一命令，预期 PASS。
- [ ] **Step 5: 提交** — `git add src/gateway/store.ts tests/gateway-store.test.ts`；`feat(gateway): add invite, device and quota store`。

### Task 2: 网关 HTTP 服务

**Files:**
- Create: `src/gateway/server.ts`（`createGatewayServer`）
- Create: `tests/fixtures/fake-anthropic.ts`（假上游：记录收到的请求头与 `model`，按脚本返回 SSE 或错误，可在流中途挂起）
- Test: `tests/gateway-http.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `GatewayStore`。
- Produces:
  - `createGatewayServer(options: { store: GatewayStore; upstreamUrl: string; upstreamKey: string; fetch?: typeof fetch }): FastifyInstance`
  - `POST /v1/devices/redeem` 请求 `{ code: string; deviceName: string }`（`deviceName` 1–64 字符），响应 `200 { token, deviceId }`，失败 `400 invite_invalid`。
  - `POST /v1/messages`：`Authorization: Bearer <token>` 或 `x-api-key: <token>`（Pi 的 Anthropic 适配器发送哪一个由实现时核对，二者都接受）。转发时只设置 `x-api-key: upstreamKey`、`anthropic-version`、`content-type`，丢弃客户端其他请求头；`model` 改写为 `UPSTREAM_MODEL`，`max_tokens` 截断到 `8192`；上游响应原样流式返回，结束时从 `message_start` / `message_delta` 的 `usage` 取 token 并 `settle`。
  - `GET /v1/usage` → `200 { used, limit, service }`。
  - `POST /v1/devices/self/revoke` → 撤销当前令牌，`204`。
  - 错误统一为 `{ type: 'error', error: { type, message } }` + `x-dailybot-free-error` 头；状态码按 spec 3.1 表，上游连接失败或 5xx 为 `502 upstream_error`。
  - 导出常量 `UPSTREAM_MODEL = 'MiniMax-M3'`、`MAX_OUTPUT_TOKENS = 8192`、`BODY_LIMIT_BYTES = 2 * 1024 * 1024`。

- [ ] **Step 1: 写失败测试**（`server.inject` 或监听随机端口 + 假上游）：
  - `forwards with the upstream key and rewritten model`：假上游收到 `x-api-key: sk-upstream-TEST`、`model: 'MiniMax-M3'`、`max_tokens` ≤ 8192，且未收到客户端的 `authorization`。
  - `streams the upstream body and records usage`：SSE 原样返回；`usageOf` 的 `used` 为 1，usage 行有 input/output token。
  - `rejects bad and revoked tokens`：分别得到 `401 invalid_token`、`401 device_revoked`，响应头一致。
  - `quota and pause errors carry the header`：`429 user_quota_exhausted`、`429 concurrency_limited`、`503 service_paused`、`503 global_quota_exhausted`，均不触达假上游。
  - `upstream failure is 502 and still counts`。
  - `client abort releases the concurrency slot and still counts`：假上游挂起，客户端中止；随后同一用户可再发 2 个并发请求，`used` 计入中止的那次。
  - `only the messages path is proxied`：`GET /v1/models` → 404，不触达上游。
  - `request bodies are not logged`：用捕获的 logger 流发送含 `SECRET-PROMPT` 的请求，日志中不含该字符串，也不含上游密钥。
- [ ] **Step 2: 运行确认失败** — `pnpm vitest run tests/gateway-http.test.ts`。
- [ ] **Step 3: 实现 `src/gateway/server.ts`** — 用 `request.raw` 的 `close` 事件和 `AbortController` 在客户端断开时中止上游 fetch；`settle` 放在 `finally`，保证一次请求只结算一次。
- [ ] **Step 4: 运行确认通过。**
- [ ] **Step 5: 提交** — `feat(gateway): proxy Anthropic messages with quota enforcement`。

### Task 3: 网关进程入口与管理 CLI

**Files:**
- Create: `src/gateway/main.ts`（读取环境变量 `MINIMAX_API_KEY`、`GATEWAY_DATA_DIR`、`GATEWAY_PORT`（默认 `8787`）、`GATEWAY_HOST`（默认 `127.0.0.1`，由反向代理终止 TLS），缺少密钥时以可读中文退出，退出信息不含任何密钥片段）
- Create: `src/gateway/admin.ts`（子命令：`invite <name>`、`users`、`revoke-user <id>`、`revoke-device <id>`、`settings`、`set <key> <value>`、`pause`、`resume`；直接打开同一 SQLite，不经过 HTTP）
- Modify: `package.json` scripts：`"gateway": "node --import tsx src/gateway/main.ts"`、`"gateway:admin": "node --import tsx src/gateway/admin.ts"`
- Modify: `docs/operations/runbook.md` 新增“免费模型网关”一节：环境文件（权限 600、由 Owner 本人在服务器上填写）、启动、Caddy/Nginx 反向代理 + Let's Encrypt、管理命令、SQLite 每日备份与恢复
- Test: `tests/gateway-admin.test.ts`

**Interfaces:**
- Consumes: Task 1、Task 2。
- Produces: `runAdmin(argv: string[], dataDir: string, out: (line: string) => void): number`（返回退出码，便于测试）。

- [ ] **Step 1: 写失败测试**：`invite prints a code that redeems`、`set rejects invalid values with exit code 1`、`pause makes reserve return service_paused`、`revoke-device makes the token revoked`。
- [ ] **Step 2: 运行确认失败。**
- [ ] **Step 3: 实现 `admin.ts` 与 `main.ts`。**
- [ ] **Step 4: 运行确认通过**；另外手动 `MINIMAX_API_KEY= pnpm gateway` 确认缺少密钥时退出码非 0、输出为中文且不含密钥。
- [ ] **Step 5: 提交** — `feat(gateway): add gateway entry point and admin CLI`（包含 runbook）。

### Task 4: 宿主的免费 provider、兑换与用量接口

**Files:**
- Create: `src/models/free-model.ts`
- Modify: `src/models/service.ts`（注册 provider；`connections()` 跳过 `dailybot-free`；`status()` 增加 `free` 字段；新增 `redeemFree`、`freeUsage`、`disconnectFree`）
- Modify: `src/app/bootstrap.ts`（`AppOptions.freeGatewayUrl?: string`，传给 `ModelService`）
- Modify: `src/api/routes.ts`（`POST /api/models/free/redeem`、`GET /api/models/free/usage`、`DELETE /api/models/free`）
- Modify: `src/service/plist.ts`（安装时环境中有 `DAILYBOT_FREE_GATEWAY_URL` 就写入 `EnvironmentVariables`，值经 `escapeXml`；没有就不写）
- Test: `tests/free-model.test.ts`（真实启动 Task 2 的网关 + 假上游，宿主用临时数据目录）、`tests/service-plist.test.ts`（追加 `writes the free gateway url only when configured`）

**Interfaces:**
- Consumes: Task 2 的 `createGatewayServer`（仅测试中）。
- Produces:
  - `FREE_PROVIDER_ID = 'dailybot-free'`、`FREE_MODEL_ID = 'dailybot-free'`
  - `freeProvider(gatewayUrl: string): Provider` — `createProvider({ id, name: 'Dailybot 免费模型', baseUrl: gatewayUrl, auth: { apiKey }, models: [freeModel], api: anthropicMessagesApi() })`；`apiKey` 认证不提供 `login`（不出现在普通连接列表）。
  - `ModelService.status().free: { available: boolean; status: 'disconnected' | 'connected' | 'needs_reauth' }`
  - `redeemFree(code: string, deviceName: string): Promise<status>` — 调用网关兑换，把令牌以 Pi 的 api_key 凭据形式写入 `credentials.json` 的 `dailybot-free` 条目，然后 `connectionChanged`；网关返回 `invite_invalid` 时抛 `AppError('邀请码无效或已使用', 400)`；网关不可达抛 `AppError('暂时无法连接免费模型服务，请稍后重试', 503)`。
  - `freeUsage(): Promise<{ available: true; used: number; limit: number; service: 'ok' | 'exhausted' | 'paused' } | { available: false; message: string }>`
  - `disconnectFree(): Promise<status>` — 尽力调用网关 `/v1/devices/self/revoke`（失败不阻断），再删除本机凭据。
  - 未配置网关地址时：`status().free.available === false`，三个接口返回 `AppError('免费模型暂未开放', 404)`。

- [ ] **Step 1: 写失败测试**：
  - `redeem stores the token and routes chat through the gateway`：兑换后发送一条聊天消息，假上游收到请求，任务完成，`calls` 表有一条 `dailybot-free` 记录（本机预算计数）。
  - `device token never appears in host responses`：兑换响应、`GET /api/models`、一次兑换失败的错误响应中都不含令牌原文；`credentials.json` 中有。
  - `invalid invite returns readable error`。
  - `usage reports unavailable when the gateway is down`：关闭网关后 `GET /api/models/free/usage` 返回 `{ available: false, message: '暂时无法读取免费额度' }`。
  - `revoked device shows needs_reauth`：网关侧撤销后发送消息，`status().free.status === 'needs_reauth'`。
  - `disconnect removes the credential and revokes the device`。
  - `free model is unavailable without a gateway url`。
  - `dailybot-free is not listed among user connections`。
- [ ] **Step 2: 运行确认失败。**
- [ ] **Step 3: 实现。**
- [ ] **Step 4: 运行确认通过**，并运行 `pnpm vitest run tests/model-connections.test.ts tests/model-connection.test.ts` 确认原有连接行为不变。
- [ ] **Step 5: 提交** — `feat(models): connect the built-in free model through the gateway`。

### Task 5: 自动路由中的兜底与额度失败

**Files:**
- Modify: `src/models/routing/policy.ts`（`rankCandidates`：先对排除 `dailybot-free` 的目录排名；结果为空时返回 `dailybot-free` 单个候选，`crossTier: false`；`ROUTING_POLICY_VERSION` 加 1）
- Modify: `src/models/routing/failures.ts`（`FallbackReason` 增加 `'free_quota'`；`FailureSignal` 增加 `freeError?: string`；`freeError` 为 `user_quota_exhausted` / `service_paused` / `global_quota_exhausted` 时返回 `'free_quota'`，`concurrency_limited` 返回 `'rate_limit'`，`invalid_token` / `device_revoked` 返回 `'auth'`；规则放在最前）
- Modify: `src/runtime/budget.ts`（`tracedFetch` 在 `status >= 400` 时额外记录响应头 `x-dailybot-free-error`，只接受 Global Constraints 中的取值；`tryCandidate` 在候选当天（`shanghaiDayWindow`）已有 `free_quota` 失败时直接返回 fallback 且不预留预算，与 `needsReauth` 同样处理；所有候选都以 `free_quota` 失败时，最终消息为 `FREE_QUOTA_MESSAGE` 或 `FREE_PAUSED_MESSAGE`，而不是 `ALL_CANDIDATES_FAILED_MESSAGE`）
- Modify: `src/models/routing/health.ts`（若需要，提供 `freeQuotaExhaustedToday(now: Date): boolean`）
- Modify: `web/src/ModelUsage.tsx`（`FALLBACK_REASONS.free_quota = '免费额度用完'`）
- Modify: `docs/design/2026-10-16-model-auto-routing-design.md`（兜底规则与新原因各一段）
- Test: `tests/model-routing-policy.test.ts`、`tests/free-model.test.ts`（追加）

**Interfaces:**
- Consumes: Task 4 的 `FREE_PROVIDER_ID`；Task 2 的响应头。
- Produces: `FallbackReason` 新值 `'free_quota'`；导出常量 `FREE_QUOTA_MESSAGE = '今日免费额度已用完，可连接自己的模型'`、`FREE_PAUSED_MESSAGE = '免费模型暂时暂停，可连接自己的模型'`。

- [ ] **Step 1: 写失败测试**：
  - 策略：`own models outrank the free model in every tier`（目录同时有一个用户 provider 和 `dailybot-free`，三档首选均非免费）、`free model fills every tier when nothing else is connected`、`own provider needing reauth lets the free model in`。
  - 集成：`quota exhausted shows the free quota message and skips further attempts today`（假上游前的网关返回 `user_quota_exhausted`；聊天失败状态为 `FREE_QUOTA_MESSAGE`；当天第二条消息不触达网关，也不新增 `calls` 记录）、`concurrency limit falls back like a rate limit`、`unreachable gateway falls back as network, not auth`（`status().free.status` 仍为 `connected`）、`saved plan operations are not reapplied when the reply fails on free quota`（沿用 `tests/reply-retry.test.ts` 的断言方式）。
- [ ] **Step 2: 运行确认失败。**
- [ ] **Step 3: 实现。**
- [ ] **Step 4: 运行确认通过**，并运行 `pnpm vitest run tests/model-router.test.ts tests/model-routing-catalog.test.ts tests/model-fallback.test.ts tests/routing-recovery.test.ts`。
- [ ] **Step 5: 提交** — `feat(models): route to the free model only as a last resort`。

### Task 6: 界面

**Files:**
- Modify: `web/src/ModelPanel.tsx`（最前面加“使用 Dailybot 免费模型”卡片：邀请码输入、隐私说明常量、兑换按钮、已连接/需要重新输入/暂未开放三种状态、断开）
- Modify: `web/src/Onboarding.tsx` 与连接模型提示（主按钮在 `free.available` 时为“输入邀请码”，否则保持“连接模型”）
- Modify: `web/src/SettingsDialog.tsx` 的 `UsageSettings`（免费模型今日已用/上限、服务状态；不可用时显示“暂时无法读取免费额度”；与本机请求预算分行，不显示金额）
- Modify: `web/src/api.ts`（三个接口的类型化调用）
- Modify: `Design.md`（免费模型卡片与用量行的规则）
- Test: `tests/grokbot-ui.test.ts`（追加，沿用该文件现有渲染方式）

**Interfaces:**
- Consumes: Task 4 的 `status().free` 与三个接口；Task 5 的消息常量（聊天失败状态直接显示服务端消息，不在前端另写）。

- [ ] **Step 1: 写失败测试**：`free model card shows the privacy notice before redeeming`、`redeem success switches the card to connected`、`unavailable gateway shows 暂未开放 and no redeem button`、`usage row shows used and limit`、`usage row shows unavailable message instead of stale numbers`。
- [ ] **Step 2: 运行确认失败。**
- [ ] **Step 3: 实现**（遵守 Design.md 的响应式与可访问性：输入有 label，错误用 `role="alert"`）。
- [ ] **Step 4: 运行确认通过**；用 `pnpm dev`（临时数据目录、`DAILYBOT_FREE_GATEWAY_URL` 指向本机 `pnpm gateway` + 假上游）在 1280×800 与 375×812 下实际查看兑换、已连接、额度用完三种状态并截图。
- [ ] **Step 5: 提交** — `feat(web): add the free model card and usage row`。

### Task 7: 文档、验收记录与审阅

**Files:**
- Modify: `ROADMAP.md`（能力表新增“内置免费模型”一行，状态为“代码完成，未部署”）
- Create: `docs/operations/free-model-acceptance.md`（Task 1–6 的测试命令与结果、截图位置、尚未完成的部署与真实验收）
- Modify: `docs/operations/lessons-learned.md`（追加本次经验）

- [ ] **Step 1:** 运行 `pnpm check --base main`，预期全部通过；记录测试数。
- [ ] **Step 2:** 请另一个代理做只读审阅（本次涉及模型路由、预算与 HTTP 接口，AGENTS.md 第 5 条要求），重点检查 Review Focus 五项和令牌/密钥泄漏；结论写入验收记录。
- [ ] **Step 3:** 提交 — `docs: record the built-in free model acceptance`。

### Task 8: 部署与真实验收（每一步都需要用户在聊天中明确授权）

不属于代码实现，列出以便执行者停在正确的位置。

- [ ] **Step 1:** 向用户确认：服务器地区与供应商（建议香港）、域名、全体每日/每月上限与人民币月度上限、Token Plan 的限额与条款。未得到答复前不做 Step 2–5。
- [ ] **Step 2:** 用户自己在服务器上创建环境文件并填写 `MINIMAX_API_KEY`（不经过聊天）；按 runbook 启动网关和反向代理，`gateway:admin set` 写入用户确认的上限。
- [ ] **Step 3:** 用户用 `DAILYBOT_FREE_GATEWAY_URL=<网关地址> pnpm service install` 重新安装本机服务（命令以 runbook 为准）；`gateway:admin invite Owner` 生成邀请码，由用户在自己的 Dailybot 中兑换。
- [ ] **Step 4:** 真实验收：一台设备、不超过 10 次真实请求，到 10 次或出现第一次非预期失败即停止；核对宿主 `calls` 记录数与 `gateway:admin users` 的计数一致；记录首字延迟。
- [ ] **Step 5:** 把结果写入 `docs/operations/free-model-acceptance.md`，ROADMAP 状态改为“已验证”；经用户授权后按 runbook 用 `pnpm release` 发布，发布前确认安装流程会带上 `DAILYBOT_FREE_GATEWAY_URL`。
