# 模型自动选型设计

日期：2026-10-16 · 状态：待审阅 · 基线：`b7349e7` · 关联：[ROADMAP.md](../../ROADMAP.md)、[AGENTS.md](../../AGENTS.md)

## 2026-11-19 · 工作区默认模型

用户可在「设置 → 模型服务」从已授权目录明确指定一个对话模型。
选项按服务及模型 ID 识别，沿用对话适用性和授权检查。手动选择覆盖自动分档、去重和单价排序。
新聊天、交办、计划和摘要在各自提交时冻结单一候选，复用原运行时、预算账本与任务档位。
指定模型从目录移除或授权失效时，保留偏好并拒绝新任务。调用失败沿用任务错误回执。
切回自动选择后，新任务恢复下文的分档与降级。此前的设计决策保存在下文。

## 2026-11-03 · policy 8 修正

Magpie 目录 `pricing.completion`（USD/token）乘一百万进入分档；保留已知零与未知的区别。
Magpie 缺失或无效输出价归 strong，不作为已知经济候选；>15 到80归strong，不依赖 reasoning 元数据，>80排除。
输入价缺失不抹掉已知输出价，防止partial目录绕过上限。未知同档排已知之后；其他provider旧规则保持。
这是输出基础单价策略，不是总费用硬上限；既有跨档候选/冻结旧任务/预算规则不变。

## 1. 目标

Grok Bot 内置 Grok 与 Opus 的模型连接，用户不用配置。Dailybot 没有自己的模型额度，用户至少需要连接一个模型账号；连接通过 Pi AI 原生能力完成。连接之后，**由 Dailybot 按任务类型自动选用模型，不可用时自动降级**，用户不需要、也不能在对话里挑选模型。

### 已确认的需求

| # | 决定 |
|---|---|
| 1 | 按任务类型自动选档位，不可用时降级切换。 |
| 2 | 支持 Pi 原生支持的全部 provider，每家用 Pi 提供的授权方式（订阅 OAuth 和/或 API key）。 |
| 3 | 全自动：连接页只负责连接与断开；任务里只读展示实际使用的模型、档位和是否降级。 |
| 4 | 实现方式为“虚拟路由 provider”：Pi 会话固定在 Dailybot 的档位模型上，真实模型在每次请求时由产品层选择。 |
| 5 | 流开始前的重试策略从“同一模型 1 次计数重试”改为“最多 3 个冻结候选各 1 次，每次计入预算”，并同步 AGENTS.md。 |

### 不在本次范围

按 token 或费用控制预算；按 Bot 或档位手动固定模型；图片输入的路由；把凭据迁到系统钥匙串（见 R2-07）；Pi 之外的模型接入。

## 2. 现状

- `src/models/service.ts` 只注册 OpenAI provider，通过 ChatGPT OAuth 授权；用户在模型面板手动选模型，写入 `settings/model`。
- `TaskService.send()` 在提交时把 `settings/model` 冻结为 `TaskRecord.model`；`PiAdapter.run()` 用它配置 Pi 会话的 `{ provider, modelId }`。
- `RequestBudget.wrap()` 包装 provider：预留预算、计数、流开始前遇到 `Connection error.` 时同一模型重试 1 次。
- Pi AI 1.1.0 提供：`models.login(providerId, 'oauth' | 'api_key', interaction)`、`logout`、`checkAuth`、`getAvailable()`（只返回已授权 provider 的对话模型），以及每个模型的 `reasoning`、`contextWindow`、`maxTokens`、`input`、`cost`。provider 对象带 `name` 与 `auth.{apiKey,oauth}`，其中 `oauth.isSubscription` 标记订阅授权。
- Pi 元数据**没有“是否支持工具调用”字段**；约 1,591 个对话模型中约 8% 没有价格信息，多为订阅类 provider。

## 3. 档位与任务归类

### 3.1 档位

| 档位 | 用途 | 入选条件（每百万输出 token 价格） |
|---|---|---|
| `strong` | 推理、工具调用、交办与汇总 | `reasoning = true`，且 $15 < 价格 ≤ $80 |
| `fast` | 普通对话、日常定时任务 | $2 < 价格 ≤ $15 |
| `economy` | 摘要、只确认结果的回复 | 价格 ≤ $2 |

- 价格分界是 `src/models/routing/policy.ts` 中的命名常量：`ECONOMY_MAX_OUTPUT_PRICE = 2`、`FAST_MAX_OUTPUT_PRICE = 15`、`STRONG_MAX_OUTPUT_PRICE = 80`。
- 价格超过 $80 的模型不自动选用。
- 没有价格信息（`cost` 缺失或输入、输出价格都为 0）的模型：`reasoning = true` 归入 `strong`，否则归入 `fast`。
- 选型策略整体有版本号 `ROUTING_POLICY_VERSION`（当前为 7：2026-10-21 去掉“开启网页读取就用 strong”，见下方第 4 条；版本 6 及以前：2026-10-17 加入拒绝模型 24 小时观察期与 provider 分散，随后加入多次拒绝后只信任已回复过的模型；2026-10-19 加入同系列代际比较，见 3.3 第 4 步；2026-10-20 加入内置免费模型兜底，见 3.3 第 9 步），写入每个任务的路由记录，便于以后调整规则后对账。已冻结的路由不按新版本重排。

### 3.2 任务归类 `classifyTask(task): Tier`

固定规则，按顺序取第一个命中的，不额外调用模型：

1. `origin` 为 `summary` 或 `reply` → `economy`
2. `origin` 为 `delegation` → `strong`
3. 主助手的 `chat` 任务，且 `delegationIntent(prompt)` 为真、`delegationContext` 非空 → `strong`
4. 其他 → `fast`

（2026-10-21 起，策略版本 7）网页读取默认开启后，原来的“任务冻结的 `capabilities.web` 为真 → `strong`”会让每次聊天都用强力档，已删除，见 [联网研究设计](2026-10-20-web-research-design.md)。

提交后还有一条升档规则：估算的输入长度（提示 + 历史 + 摘要 + 资料快照目录，按 1 token ≈ 2 个中文字符或 4 个英文字符粗算）超过 `fast` 首选候选的 `contextWindow` 的 70% 时，改为 `strong`。

### 3.3 候选排序 `rankCandidates(models, health, tier, now): Candidate[]`

输入是 `models.getAvailable()` 的结果（排除 `faux` 与 `dailybot`）。

1. **去重**：同一模型既能直连、也能经聚合服务访问时，只保留直连。聚合服务列表是命名常量 `AGGREGATOR_PROVIDERS`，包含 `openrouter`、`vercel-ai-gateway`、`cloudflare-ai-gateway`、`opencode`、`opencode-go`、`all`、`radius`、`together`、`huggingface`、`baseten`、`fireworks`、`github-copilot`、`amazon-bedrock`、`azure`、`google-vertex`。判断“同一模型”时，用去掉 provider 前缀和日期后缀后的模型 id 比较。
2. **排除**：provider 状态为“需要重新连接”的模型全部排除。
3. **入档**：按 3.1 的条件筛出本档位的模型。
4. **排序**，依次比较：
   1. 健康：最近没有在流开始前失败的优先。一般失败的观察期是 15 分钟（`HEALTH_WINDOW_MS`）；provider 拒绝提供该模型（`model_unavailable`，例如订阅不包含该模型）的观察期是 24 小时（`REFUSED_MODEL_WINDOW_MS`），因为同一凭据会一直被拒绝。重新连接或断开 provider 会清除这些记录，成功一次也会清除。同一 provider 在 24 小时内被拒绝的不同模型达到 3 个（`REFUSALS_BEFORE_DISTRUST`）时，说明它的模型目录不能代表实际可用范围：该 provider 只有成功回复过的模型（`model-served` 记录）保持原排序，其余视为不健康、排到后面。成功记录在重新连接或断开 provider 时清除；
   2. 仅 `strong`：没有被同系列新一代取代的模型优先（见下文“同系列代际”）；
   3. 补位时来源档位：低一档先于高一档；
   4. 订阅授权（`isSubscription`）优先于 API key；
   5. `strong` 价格高者优先（补位时也是）；`fast`、`economy` 价格低者优先；
   6. 仅 `fast`、`economy`：价格相同时，没有被取代的模型优先；
   7. 最后按 `providerId/modelId` 字典序，保证结果确定。

   **同系列代际**（2026-10-19，策略版本 5）：价格只能跨 provider 近似代表能力。同一 provider 内，把模型 id（去掉 provider 前缀和日期后缀）中的第一个版本号（如 `m2.7`、`5.4`、Anthropic 的 `4-5`）换成占位符得到“系列”，再去掉速度变体词（`highspeed`、`ultraspeed`、`flash`、`lite`、`turbo`、`mini`、`nano`、`instant`、`fast`）得到“基础系列”。同一 provider 有一个非速度变体模型与它基础系列相同，且版本更高，或版本相同而它本身是速度变体时，它算“被取代”。四位数字视为发布日期（`2604`），后面紧跟字母的数字视为参数规模（`14b`、`8x22b`），都不算版本；没有版本号的模型不参与比较。例：只连 MiniMax 时，`MiniMax-M2.7` 被 `MiniMax-M3` 取代，`MiniMax-M2.7-highspeed` 被同代的 `MiniMax-M2.7` 取代，所以 `strong` 选 `MiniMax-M3`。名字规则只用于排序，不改变入档条件。
5. **补位**：`fast`、`economy` 按“本档位 → 低一档 → 高一档”逐档拼接；`strong` 先排本档位，再把 `fast` 与 `economy` 合在一起按第 4 步排序（代际先于来源档位），这样同一 provider 的新一代经济档模型可以排在旧一代或速度变体之前。补进来的候选标记 `crossTier: true`。
6. **分散 provider**（2026-10-17，issue #1）：按排序顺序取候选，同一 provider 最多取 2 个（`MAX_CANDIDATES_PER_PROVIDER`），只要还有其他 provider 的候选；其他 provider 都没有候选时再按顺序补满。首选候选不变。这样一个 provider 拒绝服务时，第 3 次尝试会换到别家，即使那一家只在其他档位（标记 `crossTier`）。
7. 最多 3 个候选（`MAX_ROUTE_CANDIDATES = 3`）。
8. 没有任何已连接 provider 时返回空列表，任务走模拟模式（`faux`），界面显示“未连接模型”。
9. **免费模型兜底**（2026-10-20，策略版本 6，见 [内置免费模型设计](2026-10-19-built-in-free-model-design.md)）：第 1–7 步只对排除 `dailybot-free` 后的目录执行。结果不为空就直接使用，免费模型不占任何候选位置；结果为空（用户没有连接自己的模型，或自己的 provider 都需要重新连接）时，返回 `dailybot-free` 作为唯一候选，三个档位都可以使用，`crossTier: false`。`dailybot-free` 本身需要重新连接时，仍返回空列表。

### 3.4 提交时冻结

`TaskService.send()`、`retryReply()`、交办子任务与摘要任务在提交时调用路由器，写入：

```ts
interface ModelRoute {
  tier: Tier;
  candidates: { providerId: string; modelId: string; subscription: boolean; crossTier: boolean }[];
  policyVersion: number;
  routedAt: string;
}
// TaskRecord 新增
modelRoute?: ModelRoute;
modelUsage?: {
  providerId: string; modelId: string; tier: Tier; crossTier: boolean;
  fallbacks: { providerId: string; modelId: string; reason: FallbackReason }[];
};
```

已提交的任务不受之后连接变化影响；候选在运行时不可用时按第 4 节降级。

## 4. 虚拟路由 provider 与降级

### 4.1 注册

- 启动时向 Pi 的 `models` 注册 provider `dailybot`，`getModels()` 返回 `strong`、`fast`、`economy` 三个模型。`contextWindow`、`maxTokens` 填保守的固定值（命名常量），真实上限已在排序时检查。
- 每次请求的输出上限按真实候选模型是否 `reasoning` 取值（`src/runtime/budget.ts`）：不推理的模型 `REQUEST_MAX_TOKENS` = 4096；推理模型 `REASONING_REQUEST_MAX_TOKENS` = 6144。推理强度固定为 `low`，Pi 对该强度的思考预算是 2048：Anthropic Messages 风格的 API（MiniMax 在内）由 Pi 把预算加在上限之上，实际 `max_tokens` = 6144 + 2048 = 8192，正好是免费网关的 `MAX_OUTPUT_TOKENS`；OpenAI 兼容 API 的思考与回答共用上限。2026-10-25 之前上限是 2048，推理模型实际停在 4096（#71）。
- 流以 Pi 的 stop reason `length` 结束时，任务记录加 `responseTruncated: true`（旧记录缺省视为完整，无需迁移），成果记录带 `truncated`，交办结果附“（此结果在输出上限处被截断）”；上限内结束的请求不写该字段，同一任务后一次完整回复会清掉它。
- `PiAdapter.run()`：任务有非空 `modelRoute` 时，会话配置为 `{ provider: 'dailybot', modelId: route.tier }`；没有路由时保持 `faux`。旧任务仍按自身的 `model` 字段配置，不变。
- 虚拟 provider 每次启动都会注册，Pi 恢复旧会话时一定能找到。

### 4.2 每次请求

在 `RequestBudget` 中实现，替换现在对真实 provider 的直接包装：

1. 从请求内容中解析 `runId`（现有 `payload()`），读取任务的 `modelRoute.candidates`。
2. 依次尝试候选，单次请求最多 `MAX_ROUTE_CANDIDATES` 次：
   1. `models.getModel(providerId, modelId)` 找不到 → 记 `model_unavailable`，换下一个，**不预留**；
   2. provider 被标记为需要重新连接 → 换下一个，不预留；
   3. 调用现有 `reserve(runId, providerId)` 预留预算（每日、每任务、父子共享上限照旧；超限直接失败，不再尝试其他候选）；
   4. 调用 `models.streamSimple(realModel, transcript, options)`，由 Pi 完成授权解析与 OAuth 刷新；
   5. 第一个非错误事件到达前出现错误，按 4.3 分类：属于可降级类型就把这次预留结算为 `error`、记录健康信息并换下一个候选；否则直接失败。
3. 流开始后出现错误，不重放、不换模型，按现有方式结算并失败。
4. 删除现有“同一模型 `Connection error.` 重试 1 次”的逻辑，由候选切换取代。只剩一个候选时，网络错误不再重试。

> 实现前置验证：`models.streamSimple` 接收的是 `Context`，而虚拟 provider 收到的是已规范化的 `TranscriptContext`。实施计划第一步用 Faux 验证二者可以直接传递；如不行，改为在虚拟 provider 内调用真实 provider 的 `streamSimple` 并用 `models.getAuth(realModel)` 补授权参数。

### 4.3 可降级的失败类型 `FallbackReason`

| 值 | 判断依据 |
|---|---|
| `auth` | Pi `ModelsError` 的 `oauth` / `auth` 码，或 HTTP 401、403 |
| `network` | 连接失败、连接超时（现有 `TransportError` 与 `Connection error.`） |
| `rate_limit` | HTTP 429 |
| `server_error` | HTTP 5xx |
| `model_unavailable` | HTTP 404，或目录中找不到 |
| `unsupported_feature` | 错误信息表明不支持工具调用等功能 |
| `context_overflow` | 错误信息表明输入超过上下文长度 |
| `free_quota` | 免费模型网关响应头 `x-dailybot-free-error` 为 `user_quota_exhausted`、`service_paused` 或 `global_quota_exhausted` |

分类逻辑集中在 `src/models/routing/failures.ts` 的 `classifyFailure(error): FallbackReason | undefined`，按 HTTP 状态码与错误码判断，错误文本匹配只用于后两类。其他错误返回 `undefined`，即不降级。

**免费额度**（2026-10-20）：`tracedFetch` 在状态码 ≥ 400 时除状态外只读取 `x-dailybot-free-error`，且只对 `dailybot-free` 的请求读取；用户自己的 provider、聚合服务或代理返回同名响应头时一律忽略，按原有规则分类。只接受网关定义的 8 个取值，其他值忽略；错误正文仍不保留。网关的取值优先于状态码：`concurrency_limited` 按 `rate_limit`，`invalid_token` / `device_revoked` 按 `auth`（设备显示需要重新连接），三种额度/暂停取值按 `free_quota`。`free_quota` 的健康记录同时保存网关取值；之后再遇到免费模型候选时，若拒绝仍然有效就直接跳过，不预留预算、不访问网关，与 `needs_reauth` 的跳过相同：`user_quota_exhausted` 在同一上海自然日内（`shanghaiDayWindow`）有效，因为个人额度只在零点重置；`service_paused`、`global_quota_exhausted` 可由运营者随时恢复，只在 `HEALTH_WINDOW_MS`（15 分钟）内有效。成功一次会清除记录。所有尝试过的候选都以 `free_quota` 结束时，最终错误不是“所有可用模型暂时不可用”，而是“今日免费额度已用完，可连接自己的模型”；网关说明的是 `service_paused` 或 `global_quota_exhausted` 时为“免费模型暂时暂停，可连接自己的模型”。网关不可达按 `network` 降级，不标记重新连接。

### 4.4 健康记录

- 存储：产品库 `records`，kind 为 `model-health`，id 为 `providerId/modelId`；值为 `{ lastFailureAt, reason, consecutiveFailures }`。成功调用后清零。
- `auth` 失败额外写 `provider-health/<providerId>`：`{ status: 'needs_reauth', since }`。重新登录成功或断开时清除。
- 健康记录只影响新任务的排序，不改已冻结的候选列表；但运行时遇到 `needs_reauth` 的 provider 会直接跳过（4.2 第 2.2 步）。

### 4.5 账本与展示

- 迁移 `to: 6`：`calls` 新增可空列 `model_id TEXT`、`tier TEXT`、`attempt INTEGER`、`fallback_reason TEXT`。现有 `provider` 列写真实 provider id，所以 `todayLiveCalls` 等统计口径不变。
- 每次尝试结束更新 `TaskRecord.modelUsage`：成功的那次写入 `providerId`、`modelId`、`tier`、`crossTier`，之前的失败尝试写进 `fallbacks`。
- 前端在任务卡片与 Details 任务列表中只读显示一行，例如“Claude Opus 4.7 · strong · 已降级 1 次（限流）”；跨档时加“跨档”。

### 4.6 恢复

- 候选列表冻结在任务里，重启后照用。Pi 已保存的成功结果直接投影，不新发请求。
- 中断时已预留的请求在启动时标为 `interrupted`，仍计入预算（现有行为）。
- 重启后 Pi 重新发起的请求是一次新的请求周期，最多再尝试 3 个候选；总次数由每任务上限约束。

## 5. 连接界面与接口

### 5.1 界面

原“模型设置”面板改为“模型连接”：

- 上部只读展示“当前自动选用”：每个档位排第一的候选（按当前连接与健康状态计算）。
- 中部是 provider 列表，可搜索。排序：已连接 → 支持订阅授权 → 仅 API key；同组按名称排序。每项显示 Pi 的 provider 名称、状态（未连接 / 已连接·订阅 / 已连接·API key / 需要重新连接），以及按 Pi 授权方式提供的按钮：“用订阅登录”“填写 API key”“断开”。
- 下部保留每日预算、单任务预算、并发与自动摘要设置。
- 删除“选择模型”“启用所选模型”“切回模拟 Provider”。没有连接时自动用模拟模式；暂停真实请求用每日预算 0。
- 遵守 Design.md：空态写明“还没有连接模型账号，任务将以模拟模式运行”；不提供没有真实接口的按钮。

### 5.2 接口

| 接口 | 说明 |
|---|---|
| `GET /api/models` | `{ connections, routing: { strong, fast, economy }, budget, maxConcurrentRequests, autoSummary, liveLimit, liveUsed, lifetimeLiveUsed, login }` |
| `POST /api/models/connections/:providerId/login` `{ type: 'oauth' }` | 发起订阅授权；同一时间只允许一个；跳转地址必须是 https，域名返回给前端显示 |
| `POST /api/models/connections/:providerId/login/callback` `{ callbackUrl }` | 手动回调，沿用现有逻辑 |
| `POST /api/models/connections/:providerId/login/cancel` | 取消授权 |
| `POST /api/models/connections/:providerId/api-key` `{ key }` | 通过 Pi `login(providerId, 'api_key', …)` 保存；`key` 长度 1–4096；响应和错误信息都不包含 key |
| `DELETE /api/models/connections/:providerId` | 调用 Pi `logout`，并清除该 provider 的健康记录 |
| `POST /api/models/budget`、`POST /api/models/context` | 不变 |

删除 `POST /api/models/login`、`/api/models/activate`、`/api/models/simulation`；前端同版本更新，不保留旧接口。

- `connections` 每项：`{ providerId, name, authTypes: { type: 'oauth' | 'api_key'; name: string; subscription: boolean }[], status: 'disconnected' | 'connected' | 'needs_reauth', connectedType?: 'oauth' | 'api_key' }`。
- `providerId` 必须是 Pi 已注册的 provider，且不能是 `faux` 或 `dailybot`，否则返回 404。

### 5.3 凭据

继续用 Pi 的凭据存储（现有 `FileCredentials`，`credentials.json`，权限 0600）。API key 不进入产品库、事件、SSE、日志或任务记录。迁到系统钥匙串放在 R2-07。

## 6. 数据迁移、兼容与回退

- **已有 ChatGPT 授权**：凭据已经是 Pi 格式，升级后显示为“OpenAI 已连接”，无需重新登录。
- **`settings/model`**：不再读取。迁移 `to: 6` 把它改写为 `{ ...旧值, deprecated: true }`，不删除。
- **`ModelService` 构造函数**：去掉“目录缺少 `gpt-6.1-sol` 就报错”和 `gpt-6-astra` 改名逻辑。
- **旧任务**：保留 `model` 字段，按原方式运行；只有新任务写 `modelRoute`。
- **`calls` 新列**：都可为空，旧版本程序可以继续读写。迁移前自动备份，失败回滚（M1 迁移框架）。
- **回退到旧版本**：旧版本读取 `settings/model` 时不认识 `deprecated` 字段，仍按其中的 `mode/providerId/modelId` 工作；新版本期间新增连接的其他 provider 在旧版本里不会使用。
- **AGENTS.md 同步修改**：
  - “产品默认真实模型为 GPT-6.1 Sol，可配置”改为“真实模型由 Dailybot 按档位自动选择，规则见 docs/design/2026-10-16-model-auto-routing-design.md”。
  - “仅允许既有策略中的流开始前一次已计数连接重试”改为“流开始前，每次请求最多尝试 3 个冻结候选，每个一次并计入预算；流开始后中断不自动重放”。

## 7. 测试与验收

### 7.1 自动测试

| 范围 | 用例 |
|---|---|
| `classifyTask` | 表格覆盖 3.2 的每条规则与升档规则 |
| `rankCandidates` | 价格分界；超过 $80 不选；无价格模型按 `reasoning` 归档；直连优先于聚合；订阅优先；跨档补位且标记；健康记录后排；`needs_reauth` 排除；最多 3 个；结果确定 |
| `classifyFailure` | 每种 `FallbackReason` 与不降级的错误 |
| 虚拟 provider 集成 | 用两个 Faux 假 provider：首个候选流开始前失败 → 切到第二个，两次都预留；流开始后失败 → 不切换；`auth` 失败 → provider 标记 `needs_reauth`；每日、每任务上限触发时不再尝试其他候选；`calls` 新列与 `modelUsage` 正确 |
| 恢复 | worker 在第一次尝试已预留后 SIGKILL；重启后沿用同一 `modelRoute`，中断的预留计入，任务完成且总次数不超过每任务上限 |
| 迁移 | 带旧 `settings/model` 与 OpenAI 凭据的目录：显示已连接，新任务有 `modelRoute`，旧任务不变；旧版本程序可读写迁移后的库 |
| 接口与安全 | 未知或保留的 `providerId` 返回 404；同时发起两个 OAuth 时第二个被拒；提交 API key 后在 `product.sqlite` 原始文件、事件表、SSE 流和接口响应里都搜不到该 key |
| 界面 | 连接列表的空态、已连接、需重连状态；任务模型标记的跨档与降级显示 |

### 7.2 人工与真实验收

- 桌面与 390×844 手机尺寸实际渲染连接页与任务标记。
- 在你授权的账号与预算内完成三个场景，每个场景最多 3 个已计数预留，失败不重试：
  1. 普通聊天走 `fast`；
  2. 开启联网能力的 Bot 走 `strong`；
  3. 真实降级：同时连接一个已失效的 API key 和一个正常账号，确认失败候选被跳过并标记，任务由下一个候选完成。
- 记录实际使用的模型、预留次数与降级原因，写入 `docs/operations/` 的验收记录；Faux 结果与真实结果分开报告。

## 8. 风险

| 风险 | 应对 |
|---|---|
| 价格不能完全代表质量，个别模型可能被错误归档 | 规则集中在一个文件并带策略版本；验收记录实际选中的模型，必要时调整常量 |
| 不支持工具调用的模型被选中 | 运行时 `unsupported_feature` 降级，并通过健康记录让它在后续排序中靠后 |
| Pi 目录随版本变化，冻结的候选在运行时不存在 | 4.2 中按 `model_unavailable` 跳过且不预留 |
| `strong` 档用量大导致费用上升 | 请求数预算照旧约束；本次不做费用预算，界面不显示费用 |
| 订阅类 provider 没有价格，排序依据弱 | 订阅优先 + `reasoning` 归档；在验收中核对 |
