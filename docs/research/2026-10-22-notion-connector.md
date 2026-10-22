# Notion 连接器调研（C3）

日期：2026-10-22 · 对应夜间计划 C3 · 合同见 [连接器合同 v2](../design/2026-10-22-connector-contract-v2.md)

标注：**官方说明** = developers.notion.com 原文所述；**推断** = 由官方说明推出、未实测；**未确认** = 文档未写明。没有真实 Notion 令牌，本文没有任何结论来自真实调用。

## 结论

最初的合同 v2 缺两处框架能力（见“需要的合同变更”）。协调者已补上：清单 `headers`（01cabf2）与只能访问 `queryPaths` 的只读 `postJson`（01cabf2、96fdb8c）。插件按下面的方案实现，验收见 [Notion 连接器验收](../operations/notion-connector-acceptance.md)。

## API 事实

| 项 | 内容 | 来源 |
| --- | --- | --- |
| 地址 | `https://api.notion.com/v1` | 官方说明 |
| 认证 | `Authorization: Bearer <token>`；接受 Internal integration token、公开集成的 OAuth 令牌、个人访问令牌 | 官方说明 |
| 版本头 | `Notion-Version` **每个请求都必须带**；当前文档示例与 SDK 5.12.0 使用 `2026-03-11` | 官方说明（版本页未直接写“最新”，取示例值为推断） |
| 2026-03-11 破坏性变更 | 追加子块不再接受 `after`，改用 `position`；`archived` 改名 `in_trash`；`transcription` 块改名 `meeting_notes` | 官方说明 |
| 2025-09-03 变更 | 数据库拆成 database + data source；查询改为 `POST /v1/data_sources/{id}/query`；`GET /v1/databases/{id}` 返回 `data_sources` 列表；搜索过滤值由 `database` 改为 `data_source` | 官方说明 |
| 身份 | `GET /v1/users/me` 返回集成的 bot 用户 | 推断（常用用法，未逐字核对） |
| 搜索 | `POST /v1/search`，body：`query`、`filter: { property: 'object', value: 'page' \| 'data_source' }`、`sort`、`start_cursor`、`page_size`；只返回已共享给该集成的页面与数据源 | 官方说明 |
| 读页面 | `GET /v1/pages/{id}`；`GET /v1/blocks/{id}/children?page_size&start_cursor`（游标分页） | 官方说明 |
| 查询数据源 | `POST /v1/data_sources/{id}/query`（body 里分页） | 官方说明（升级指南 JSON 示例写 PATCH，SDK 示例为 POST；以参考页 POST 为准） |
| 建页面 | `POST /v1/pages`，`parent: { type: 'page_id', page_id }`，父为页面时 `properties` 只能有 `title`；`children` ≤ 100；内部集成不能建在工作区根 | 官方说明 |
| 追加内容 | `PATCH /v1/blocks/{id}/children`，`children` ≤ 100，默认追加到末尾，返回新建的一级块 | 官方说明 |
| 幂等 | 文档没有幂等键；重试可能重复追加 | 官方未说明 → 必须按 v1 规则读回核对 |
| 分页 | `page_size` 最大 100；`next_cursor` 不透明，GET 放 query，POST 放 body | 官方说明（介绍页“默认 10 条”与参数表“默认 100”矛盾，未确认） |
| 限额 | 每连接约 3 次/秒（Business 及以上 10 次/秒），数据源查询另有约 3 次/秒；429 带 `Retry-After` | 官方说明 |
| 内容上限 | 单个 rich text `text.content` 2000 字符；块数组 100 项；单请求 1000 个块元素、500 KB | 官方说明 |
| 权限 | 集成需在 Notion 里开 Read content / Insert content；页面必须由用户在 Notion 里“连接”给该集成，否则 404 | 官方说明（403 = 缺 Insert content 能力） |

## 需要的合同变更

1. **固定请求头**（阻塞全部请求）：`ConnectorManifest` 增加可选 `headers?: Readonly<Record<string, string>>`，由 `createConnectorHttp` 在每个请求上设置（在默认头之后、认证头之前；拒绝覆盖 `authorization`、`content-type`、`accept`、`host` 等框架头）。Notion 用 `{ 'Notion-Version': '2026-03-11' }`。值来自代码中的清单，不来自模型或用户。
2. **只读的 POST**（阻塞搜索、数据源查询和 `listResources`）：`ConnectorHttp` 增加 `postJson(path, body)`（或 `getJson` 接受可选 body 走 POST），语义与 `getJson` 相同：失败为 `unavailable` 而不是 `uncertain`，401 走读路径的处理。`service.ts` 里给读工具与 `listResources` 的 `{ getJson }` 需要一起带上它。这只用于服务端声明为只读的查询接口；插件的写入仍只走 `sendJson`。
3. **非阻塞**：`listResources(client, page)` 按页码，Notion 只有游标。插件可以每次从头按游标走到第 `page` 页（每页 100，最多走到框架的页数上限），成本是第 N 页多 N−1 次请求，暂可接受；如果协调者愿意，以后可让 `listResources` 接受不透明游标。

## 实现方案（合同补上后）

- 资源：一类 `page`（插件只有一类，id 用原样 UUID，不加前缀）。数据源不单独作资源：授权一个页面后，查询“该页面下的数据源”时先核对数据源的 `parent` 链是否落在已授权页面，否则拒绝（推断可行，需实现时用 `GET /v1/data_sources/{id}` 验证父级）。如果协调者希望数据源也可单独授权，则用两类 `page:`/`data_source:`，资源种类需合同新增 `data_source` 或复用 `page`——待定。
- 读工具：`notion_search`（搜索已共享项，结果只是目录，不授予读取权）、`notion_read_page`（游标分页读块，转成纯文本，按 `CONNECTOR_BODY_CHARACTERS` 截断并标记）、`notion_query_database`（查询已授权页面下的数据源，`page_size` ≤ `CONNECTOR_LIST_LIMIT`）。
- 写工具（确认卡）：`notion_create_page`（在已授权页面下建子页，标题 + 段落）、`notion_append_text`（向已授权页面末尾追加段落）。正文按 2000 字符切成多个 rich text / 段落，总数受 100 块限制。
- 核对：最后追加一个内容为 `markerComment(marker)` 的段落（Notion 不渲染 HTML 注释，所以这行**用户可见**，需在验收文档说明）。追加的核对：沿游标读页面子块，找到含 marker 的段落即成功；读到列表末尾没找到才返回 `absent`。建页的核对：读父页面子块中 `created_time` 不早于 `since − 时钟偏差` 的 `child_page`，逐个读其子块找 marker；超出读取上限返回 `undefined`。
- 用户需要提供：一个 Notion Internal integration token（在 https://www.notion.so/profile/integrations 创建，勾选 Read content、Insert content，不需要用户信息权限），并在 Notion 里把要用的页面“添加连接”给这个集成。

## 来源

- https://developers.notion.com/reference/versioning
- https://developers.notion.com/guides/get-started/upgrade-guide-2026-03-11
- https://developers.notion.com/guides/get-started/upgrade-guide-2025-09-03
- https://developers.notion.com/reference/intro
- https://developers.notion.com/reference/post-search
- https://developers.notion.com/reference/post-page
- https://developers.notion.com/reference/patch-block-children
- https://developers.notion.com/reference/request-limits
