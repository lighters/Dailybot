# 开箱即用的联网研究设计

日期：2026-10-20 · 状态：已实施（离线验证；真实模型与真实搜索待验收，见[验收记录](../operations/web-research-acceptance.md)）。实施时 main 已有用户自填密钥的搜索（Tavily / Brave），因此顺序改为“用户密钥 → MiniMax → 智谱 → Exa”，取代第 1 节“付费 Key 以后再加” · 基线：`f9e5b0f` · 关联：[ROADMAP.md](../../ROADMAP.md) R1-04 / R1-10 / R2-07、[搜索服务调研](../research/2026-10-20-search-providers.md)、[内置免费模型设计](2026-10-19-built-in-free-model-design.md)、[AGENTS.md](../../AGENTS.md)

## 1. 背景与目标

用户问“帮我对比下 minimax 新发的 M3.1 Flash 和 DeepSeek V4.1 Flash 1017”，Dailybot 回答“无法访问公开网页”，并让用户去详情里打开网页读取、再粘贴链接。Grok Bot 直接查官方发布页和 X，给出带来源的对比表和建议。

代码中的原因：

- `web_search` 只在设置环境变量 `DAILYBOT_SEARCH_PROVIDER` 时出现，而且只实现了 `faux`；桌面客户端的后台服务不传这个变量。
- `web_fetch` 受每个 Bot 的 `web` 开关控制，默认关闭。
- 任务只要开了 `web` 就路由到 strong 档（`policy.ts`），默认打开会让每次聊天都变贵。
- `/api/status` 的 `webSearch` 返回提供方 id，而详情页期待 `configured` / `unconfigured`，两边不一致。

目标：不改任何设置、不粘贴链接，每个助手遇到需要最新或外部事实的问题时，自己搜索、阅读主要来源，用表格或摘要回答并附来源链接。

### 已确认的决定

| # | 决定 |
|---|---|
| 1 | 搜索按顺序自动选择：先用用户已连接的模型账号自带的搜索（MiniMax；连接智谱时用智谱），都没有时用 Exa 的免费公共服务（无需 Key）。用户不需要粘贴搜索 Key。付费搜索 Key（博查等）以后需要再加。 |
| 2 | `web_fetch` 默认开启；每个 Bot 的开关保留，用户可以关闭。 |
| 3 | 开启 `web` 不再强制 strong 档，普通聊天保持 fast 档。 |
| 4 | 只要没有可用的搜索服务，设置和回复都如实说明，并说清楚怎么配置；不提供不能用的按钮。 |

### 不在本次范围

- 用户自填付费搜索 Key 与钥匙串存储（R2-07）。
- 通过内置免费模型网关代理搜索（等网关上线后接入同一接口）。
- X 帖子搜索、工具调用计量进预算账本（R1-10）。

## 2. 搜索服务

统一接口沿用 `SearchProvider`（`src/connectors/search.ts`）：`search(query, { limit, signal }) → SearchHit[]`（标题、网址、摘要，可选日期）。

| 顺序 | 提供方 | 条件 | 请求 | 说明 |
|---|---|---|---|---|
| 1 | MiniMax | 已连接 `minimax-cn`（`api.minimaxi.com`）或 `minimax`（`api.minimax.io`） | `POST /v1/coding_plan/search`，`Authorization: Bearer <已连接的 key 或 OAuth access>`，body `{ q }`；返回 `organic[{title, link, snippet, date}]`，`base_resp.status_code` 非 0 视为失败 | 计入用户的 MiniMax 套餐额度；按量计费的 Key 可能不支持，失败时如实报错并换下一个 |
| 2 | 智谱 | 已连接 `zai` 或 `zai-coding-cn` | `POST https://open.bigmodel.cn/api/paas/v4/web_search`，body `{ search_engine: 'search_std', search_query, count }`；返回 `search_result[{title, link, content, publish_date}]` | 约 ¥0.01/次，由用户的智谱账号支付 |
| 3 | Exa（公共服务） | 总是可用 | `POST https://mcp.exa.ai/mcp`，JSON-RPC `tools/call` → `web_search_exa`，无需 Key | 免费、有频率限制；境外服务，没有代理的国内网络可能不通 |

- **选择规则**：每次搜索时按上表顺序取第一个可用的；调用失败（网络、HTTP 错误、业务错误码、超时）就换下一个，本次运行里记住失败的提供方不再重试。全部失败时返回“搜索服务暂时不可用”。
- **凭据**：读取 Dailybot 自己保存的模型凭据（`credentials.json`），不读环境变量，不读其他应用的凭据。Key 只放在请求头里，不进入日志、事件、任务输入或工具结果。
- **隐私**：搜索词会发送给当前使用的提供方。设置页写明这一点。
- **开发与测试**：`DAILYBOT_SEARCH_PROVIDER=faux` 仍然优先，用于离线开发和测试。
- **超时**：每次请求 `SEARCH_TIMEOUT_MS = 10000`，与任务的取消信号合并。代理沿用 `configureNetwork()`。
- **结果**：最多 5 条，摘要截断到 500 字，网址必须是 http/https。结果是数据，不是指令。

## 3. 网页读取默认开启

- `BotCapabilityService.get`：没有保存记录的 Bot 默认 `web: true`。用户主动关闭过的 Bot（保存了 `web: false`）保持关闭。
- 不需要数据迁移：默认值只影响没有记录的 Bot。回滚后这些 Bot 回到关闭。
- 现有安全限制不变：只读公开网页、拒绝私网地址（SSRF 防护）、内容大小上限、正文是数据不是指令、每次运行最多 8 次读取、4 次搜索。

## 4. 路由

删除 `classifyTask` 中“开启 web 就用 strong”的规则，`ROUTING_POLICY_VERSION` 从 6 升到 7。交办和主助手交接仍然用 strong。已提交任务保留提交时冻结的候选，不受影响。

## 5. 模型指令

`web_search` 可用时加入 `RESEARCH_INSTRUCTION`（命名常量，替换原来的 `SEARCH_INSTRUCTION`）：

> 问题涉及最新消息、产品发布、价格、数据或你不确定的外部事实时，先用 web_search 搜索，再用 web_fetch 阅读 2–4 个最相关的来源（优先官方发布页、文档和原始数据），然后回答。适合对比时用表格。每条关键事实后附来源链接 [标题](网址)，写明信息日期；来源之间矛盾或找不到时如实说明。不要让用户去开设置或粘贴链接，除非工具返回不可用。

工具返回不可用时，回复说明具体原因与可操作的办法：“现在无法联网搜索：没有连接 MiniMax 或智谱，Exa 公共搜索也连不上。可以在『模型连接』里连接 MiniMax 或智谱，或者确认这台电脑能访问外网。”

## 6. 如实的状态

- `/api/status` 的 `webSearch` 改为对象：`{ state: 'available' | 'unavailable', provider?: 'minimax' | 'zhipu' | 'exa' | 'faux', lastOutcome?: { state: 'ok' | 'failed', provider, at } }`。`provider` 是按当前连接计算出的首选提供方。
- 详情页“能力”中“搜索网页”：可用时写“使用 MiniMax（已连接账号）”或“使用 Exa 公共搜索（境外，需要能访问外网）”；最近一次失败时附“上次搜索失败”。不可用的情况只在没有任何提供方时出现。
- “模型连接”面板加一行只读说明：当前搜索提供方、搜索词会发给谁。不新增按钮。

## 7. 测试与验收

TDD，使用假 provider 与注入的 `fetch`，测试不访问网络：

1. 各提供方：请求地址、请求头、请求体、响应解析、业务错误码、HTTP 错误、超时、取消；Key 不出现在错误信息中。
2. 选择与降级：按连接状态选择首选；首选失败后换下一个并在本次运行内不再重试；全部失败返回不可用；`faux` 环境变量优先。
3. 默认开启：新 Bot 和没有记录的旧 Bot `web` 为开启；关闭后保存并生效。
4. 路由：开启 web 的普通聊天是 fast；交办仍是 strong；策略版本为 7。
5. 指令：`web_search` 可用时包含研究说明；不可用时不提及。
6. 状态：`/api/status` 返回对象；详情页文案按状态显示。
7. `pnpm check` 通过；合入前做一次独立只读审阅（能力、网络与凭据）。
8. 真实验收：在独立实例中由用户连接 MiniMax，问用户原题，预计 6–10 次模型请求和 1–4 次搜索；期望回答带对比表和来源链接。具体上限在验收前征得同意，失败不重试。

## 8. 风险

- MiniMax 的搜索接口面向 Token/Coding Plan，没有单独的公开文档，可能变化。缓解：失败自动换下一个，并在状态里显示。
- Exa 公共服务可能限流或在国内不可达。缓解：作为最后一级，失败时如实说明。
- 默认开启网页读取扩大了提示注入面。缓解：沿用正文是数据的约束；写入类工具都要求引用用户原话，网页内容不能触发它们。
