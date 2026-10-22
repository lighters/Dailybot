# DeepSeek Search & Fetch 接口核对（2026-10-22）

问题：DeepSeek 2026-10-17 上线的 Search / Fetch 接口能否作为 Dailybot“你填写的密钥”的第三个搜索服务，并在 `web_fetch` 直连失败时兜底？字段、错误码、限速和计费以官方文档为准。

来源：官方指南 [api-docs.deepseek.com/guides/search](https://api-docs.deepseek.com/guides/search)（英文）与 [中文版](https://api-docs.deepseek.com/zh-cn/guides/search)，2026-10-22 读取；夜间计划里的二手资料来自 [braindetox](https://braindetox.kr/en/posts/deepseek_search_fetch_api_pricing.html)、[ppc.land](https://ppc.land/deepseek-prices-web-search-for-ai-agents-at-0-75-per-1-000-calls/) 等转述。

标记：**官方说明**＝官方指南原文写明；**推断**＝据官方说明推出、未经真实调用验证；**未确认**＝官方没写或与二手资料冲突。

## 接口

| 项 | 内容 | 标记 |
|---|---|---|
| 地址 | `POST https://api.deepseek.com/v1/tools/search`、`POST https://api.deepseek.com/v1/tools/fetch` | 官方说明 |
| 认证 | `Authorization: Bearer <DeepSeek API Key>`，`Content-Type: application/json`；与模型 API 同一个密钥 | 官方说明 |
| Search 请求 | `query`（必填，1–128 个字符，不能全是空白，支持 `site:`、`-site:`、`"短语"`、`lang:`、`after:`/`before:` 等运算符）、`count`（1–50，默认 10）、`ori_question`（可选，1–128）、`localization`（可选，IP）、`need_content`（默认 false）；未知字段忽略 | 官方说明 |
| Search 返回 | `{ results: [{ rerank_score, title, url, snippet, summary, content, site_name, site_icon, date, authority }] }`；没有结果时 `results` 为空数组。`snippet` 约 100–200 字，`summary` 约 600–800 字（给模型读），`date` 为 RFC 3339 或 null | 官方说明 |
| Fetch 请求 | `url`（必填，最长 8192 字符，http/https，必须有主机，不能带用户名或密码） | 官方说明 |
| Fetch 返回 | `{ title, content }`，`content` 为 Markdown，`title` 可能为空；官方未写正文最大长度 | 官方说明 |
| 错误格式 | OpenAI 兼容：`{ error: { message, type, param: null, code } }` | 官方说明 |

## 错误码

| HTTP | 含义（官方说明） | Dailybot 的处理 |
|---|---|---|
| 400 | 请求头或请求体不合法 | 搜索服务暂时不可用（请求由 Dailybot 构造，用户无法修复） |
| 401 | API Key 缺失或无效 | 密钥被拒，设置里显示“上次搜索失败”，提示更换密钥 |
| 402 | 账号余额不足 | 余额不足，提示去 DeepSeek 充值或换一个搜索服务 |
| 403 | Fetch 被安全策略拒绝 | 兜底失败，`web_fetch` 返回直连结果 |
| 404 | Fetch 拿不到可用正文（站点拦截、内容类型不支持、无可提取正文等） | 同上 |
| 408 / 413 | 读取请求体超时 / 请求体过大 | 暂时不可用 |
| 429 | 超过 Search 或 Fetch 的 QPS（账号级；Fetch 另有按目标域名的限制） | 暂时不可用（这是限速而不是额度用完，不提示换密钥；搜索链冷却后换下一个服务） |
| 500 / 504 | 内部错误 / 下游超时 | 暂时不可用 |

官方重试建议：408、429、5xx 等待后重试；402 充值后重试；其他 4xx 不改请求不要重试。Dailybot 不在同一次调用里重试，失败交给搜索链降级与冷却（推断：与现有 Tavily/Brave 处理一致即可）。

## 限速与计费

| 项 | 官方说明 | 二手资料 | 标记 |
|---|---|---|---|
| 限速 | Search 100 QPS、Fetch 25 QPS，按账号计，与 Key 和模型并发无关；Fetch 另有按目标域名的限制 | 5 QPS | 二手资料与官方冲突，以官方为准；5 QPS 未确认，可能是旧版文档 |
| 价格 | 中文版：每 1000 次成功请求 5 元；英文版：$0.75 / 1000 次；Search 与 Fetch 同价，`count` 不影响价格 | RMB 5 / 1000 次 | 官方说明 |
| 计费条件 | 只计 HTTP 200 且有结果的请求：Search 的 `results` 非空、Fetch 返回正文；失败、无结果、超时不计 | — | 官方说明 |
| 开始收费 | 通过 DeepSeek Harness、Claude Code、Codex 的服务端工具调用暂不计费，北京时间 2026-11-01 00:00 起收费 | 11-01 起 | 官方说明。直接调用 `/v1/tools/*`（Dailybot 的用法）现在是否已计费，官方没有单独写明：**未确认** |

## 对 Dailybot 的影响

- **搜索**：`count` 用助手请求的条数（最多 5）；`query` 截到 128 字（`web_search` 允许 200 字）。摘要优先用 `summary`（给模型读），没有时用 `snippet`，仍截到 500 字。连接时试搜一次，最多花一次计费请求（约 0.005 元）。
- **读取兜底**：只在直连已拿到响应、但被拒（403、406、429、451、503），或 2xx 的 HTML 正文不足 200 字且页面带 `<script>`/`<noscript>`（需要脚本渲染）时调用 Fetch。网址用直连最后到达的地址——它的每一跳都已通过私网地址检查；带用户名、密码、查询参数（`?`）或片段（`#`）的网址不发给 DeepSeek，因为它们常带签名令牌或会话。DeepSeek 的回答按字节计数读取，超过 2 MB 立即停止并视为失败，且必须是 `application/json`；正文按直连同样的 8000 字截断。读到的结果和保存的证据都标记 `readBy: deepseek`，助手和成果能说明是谁读的。
- **误判代价**：判断“需要脚本渲染”是推断。误判为需要（短而真实的页面恰好带脚本）时多花一次请求：计入每日上限，DeepSeek 有正文时按 5 元/1000 次计费，并用 DeepSeek 的 Markdown 替换直连结果；漏判时助手只拿到直连的短页面，与接入前一样。
- **计数**：兜底读取写入 `capability_calls`（`web.fetch.deepseek`），与 `web.search` 一起计入每日联网搜索上限；达到上限时不兜底，直接返回直连结果。
- **隐私**：搜索词、以及直连读不了的网页地址（不含带参数或片段的链接）会发送给 DeepSeek（境内服务）。设置页写明。
- **推断/未确认**：真实密钥的请求与返回未在本机验证（没有授权的 DeepSeek 密钥与成本范围）；`summary` 字段在真实返回里是否总有值、Fetch 正文上限、直接调用的计费起始日，待真实验收时核对。
