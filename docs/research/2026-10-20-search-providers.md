# 搜索服务调研（2026-10-20）

问题：Pi、ChatGPT、Claude、Grok、Cue、MiniMax、GLM、DeepSeek、Kimi 分别用什么搜索？为什么用户使用时没有被要求单独付费？Dailybot 怎么内置？

结论：消费级应用把搜索成本包进订阅或免费额度，所以用户看不到单独收费；它们的 API 大多把搜索做成模型接口的服务端工具，按次另计费用。Pi AI 1.1.0 不透传这类服务端工具，Dailybot 只能直接调用各家的搜索接口。因此首选是“用户已连接的模型账号自带的搜索”，加一个免费公共服务兜底。

| 产品 | 搜索方式 | 费用 | 来源 |
|---|---|---|---|
| ChatGPT / OpenAI API | 服务端 `web_search` 工具，底层提供方未公开 | ChatGPT 订阅内含；API 约 $10–25 / 千次，另计结果 token | [OpenAI 社区](https://community.openai.com/t/heads-up-web-search-tool-billing-can-be-higher-than-you-expect-here-s-why/1236954)、[Parallel 对比](https://parallel.ai/articles/openai-responses-agents-how-to-choose-the-right-web-search-backend) |
| Claude / Anthropic API | 服务端 `web_search` 工具，外界推测基于 Brave（未经官方确认） | Claude 订阅内含；API $10 / 千次，另计 token | [Simon Willison](https://simonwillison.net/b/8675)、[费用说明](https://claudecodeguides.com/claude-web-search-costs-10-per-thousand/) |
| Grok / xAI API | 服务端 `web_search` 与 `x_search`（X 帖子） | 订阅内含；API 约 $5 / 千次（第三方数据） | [CometAPI](https://www.cometapi.com/grok-api-pricing-cost-guide/) |
| Kimi | 聊天接口内置函数 `$web_search` | 中文站 ¥0.03 / 次，另计结果 token | [Kimi 工具价格](https://platform.kimi.com/docs/pricing/tools)、[使用说明](https://platform.kimi.com/docs/guide/use-web-search) |
| GLM（智谱） | 独立 Web Search API（`search_std` / `search_pro` / 搜狗 / 夸克） | 约 ¥0.01–0.05 / 次（第三方数据） | [智谱文档](https://docs.bigmodel.cn/cn/guide/tools/web-search) |
| DeepSeek | 应用内有搜索；OpenAI 兼容 API 没有；Anthropic 兼容端点据称支持服务端 `web_search` | 应用免费 | [说明](https://chat-deep.ai/docs/deepseek-api-web-search/)、[pi-deepseek-search](https://pi.dev/packages/pi-deepseek-search) |
| MiniMax | `POST /v1/coding_plan/search`，用 Token / Coding Plan 的 Key | 计入套餐请求额度，无单独账单 | [官方 MCP](https://github.com/MiniMax-AI/MiniMax-Coding-Plan-MCP)、[Token Plan](https://platform.minimax.io/docs/token-plan/intro) |
| Pi（coding agent） | 不内置；社区扩展用 Exa、Brave、DuckDuckGo；Exa 有官方免 Key 的公共 MCP | 免费（限频） | [pi-agent-web-access](https://pi.dev/packages/pi-agent-web-access)、[pi-exa](https://pi.dev/packages/pi-exa) |
| Cue（Manus） | 未公开，未查到 | 应用内含 | — |
| 博查 | 国内面向大模型的搜索 API | 按量付费，需要 Key | [bocha-search-mcp](https://glama.ai/mcp/servers/BochaAI/bocha-search-mcp) |

补充核实：

- Exa 公共 MCP（`https://mcp.exa.ai/mcp`，`tools/list` 返回 `web_search_exa`）在本机经代理可访问；没有代理的国内网络未验证。
- MiniMax 搜索接口的请求与返回格式取自官方 MCP 源码（`minimax_mcp/server.py`、`client.py`）：body `{ q }`，返回 `organic` 与 `base_resp`。
- 多数价格来自第三方页面，可能已经过时；以各家控制台为准。
