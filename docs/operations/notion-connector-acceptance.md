# Notion 连接器验收（C3）

日期：2026-10-22 · 夜间迭代 C3 · 合同：[连接器合同 v2](../design/2026-10-22-connector-contract-v2.md) · 调研：[Notion 连接器调研](../research/2026-10-22-notion-connector.md)

**今晚没有真实 Notion 令牌**：下面的结论都来自注入的假 HTTP 服务和隔离宿主上的界面渲染，没有一次真实的 Notion 请求。真实验收需要的东西见文末。

## 交付

插件在 `src/connectors/plugins/notion/`，HTTPS + `token`（内部集成密钥，`Authorization: Bearer`），每个请求带固定头 `Notion-Version: 2026-03-11`。资源只有一类 `page`（id 为 Notion 返回的带连字符 UUID，不加前缀）。

| 工具 | 类型 | 做什么 | 主要参数与上限 |
| --- | --- | --- | --- |
| `notion_search` | 读 | `POST /search` 按标题找页面和数据库，只返回位于已授权页面之内的结果 | `page`、`query`、`limit` ≤ `CONNECTOR_LIST_LIMIT`；每次最多检查 50 条结果 |
| `notion_read_page` | 读 | 读已授权页面或其下的子页面，转成纯文本，列出子页面与数据库 id | `page`、`subpage`；最多 5 页 × 100 块，正文按 `CONNECTOR_BODY_CHARACTERS` 截断 |
| `notion_query_database` | 读 | 已授权页面下的数据库：取第一个数据源，并用 `GET /data_sources/{id}` 核对它的 `parent.database_id` 就是这个数据库，再 `POST /data_sources/{id}/query` 按最近编辑排序 | `page`、`database`、`limit`；每个属性值截到 200 字 |
| `notion_create_page` | 写（确认卡） | `POST /pages` 在已授权页面下新建子页面 | `page`、`title` ≤ 200 字、`body` ≤ 20000 字 |
| `notion_append_text` | 写（确认卡） | `PATCH /blocks/{page}/children` 在已授权页面末尾追加段落 | `page`、`body` ≤ 20000 字 |

- **授权范围**：Notion 里把页面连接给集成时，子页面一并共享，所以授权一个页面也覆盖它下面的子页面和数据库。读子页面、查数据库或接受搜索结果前，插件沿 `parent`（page / block / database / data_source）向上最多 6 层，必须走到已授权页面；走不到、或某个上级令牌看不到（404）都按“在范围外”拒绝，且不读取内容。写入只写已授权页面本身，不写子页面。
- **检查与读取之间**：先查上级链、再读内容，中间隔一次请求；这期间页面被移出授权范围，会被多读一次。Notion 没有带条件的读取，接受这个窗口。
- **搜索的 `truncated`**：有结果因不在范围内或 id 无法识别被略去、到达条数上限时还有没检查的结果、或 Notion 还有下一页时都为 true。
- **只读 POST**：`postJson` 只用于清单 `queryPaths` 列出的 `/search` 与 `/data_sources/*/query`；两个写入只走 `sendJson`（测试把 `postJson` 换成会报错的版本后，写入照常完成）。
- **正文**：空行分段；每段按 Notion 的 2000 字符上限切成多个 rich text；超过 99 段时余下的并入最后一段，加上标记共 ≤ 100 块。
- **标记与核对**：每次写入最后追加一个段落，文字是 `<!-- dailybot:<动作 id> -->`。**Notion 不会隐藏 HTML 注释，这一行在页面上对用户可见。** 结果不确定时：
  - 追加：沿游标读页面子块（最多 10 页 × 100 块），找到标记即成功；读到末尾没有才返回 `absent`；超过上限返回“无法判断”。
  - 新建：读父页面子块，挑出 `created_time` 不早于发送时间减 5 分钟（Notion 时间精确到分钟）的子页面，逐个读第一页内容找标记；全部看过都没有才返回 `absent`；候选超过 10 个或父页面超过读取上限时返回“无法判断”。框架另外在发送后 60 秒内不采信 `absent`。
- **列出页面（授权选择）**：`POST /search` 只取页面，每页 100 条；Notion 只有游标，第 N 页要从头走 N 次请求。授权校验最多看 10 页，最坏 55 次请求（按 3 次/秒约 18 秒），共享页面不超过 100 个时只需 1 次。

## 自动化证据

- `tests/connector-notion.test.ts` 30 项（先写，导入失败后再实现）：清单（版本头、`queryPaths`、令牌字段、资源种类）、每个请求带版本头和令牌、校验与 401、游标分页与走过末尾、搜索只留范围内结果并复用已知上级、读页面文本与子项与游标、子页面上级链校验与范围外拒绝且不读内容、截断、非法 id 不发请求、数据库属性转文字、范围外数据库不查询、数据库列出的数据源属于别的数据库时拒绝、参数长度上限、写入预览、新建与追加的请求体（分段、按 UTF-16 的 2000 上限切分且不拆开 emoji、标记恰好一次在最后、100 块上限）、无回执记为不确定、写入不用 `postJson`、两种写入的读回（找到 / `absent` / 超上限无法判断 / 读失败向上抛出）。测试经过真实的框架 HTTP 客户端（含 `queryPaths` 守卫），只替换 `fetch`。
- `pnpm vitest run tests/connector-*.test.ts tests/navigation.test.ts`：13 个文件 166 项通过；`pnpm typecheck`、`pnpm check --style-only` 通过。没有运行完整 `pnpm test` / `pnpm check`（按分工由协调者集成时运行）。

## 界面（隔离宿主，端口 4403，临时数据目录，Faux 模型）

设置 → 连接 → 工作应用里出现 Notion 行；点“连接”展开通用表单：一个密码类型的“内部集成密钥”输入框（占位 `ntn_…`）、权限与“添加连接”说明、“去创建令牌”链接、取消 / 验证并连接。没有提交任何密钥。截图在 `outputs/notion-connector-20261022/`（`notion-connect-row-*`、`notion-connect-form-*`，1280 与 375），检查结果 `notion-connect-e2e.json`：无页面错误、无横向滚动、只有一个密码框。

看图后的三个问题：

1. 有没有两个控件去同一个地方：没有，Notion 行只有一个“连接”，展开后只有一个表单。
2. 控件名字和它打开的东西是否一致：“连接”打开的就是连接表单；“去创建令牌”打开 Notion 的集成页面，Notion 把它叫“密钥”，名字略有出入（通用表单的固定文字，不在本插件范围）。
3. 同一屏上有没有两套样式：没有，Notion 与 GitHub、Gitee 的行和表单样式一致。

发现但没有改（共享界面文件，交给协调者）：工作应用分组的固定说明写的是“选择它能读写哪些仓库”和“助手要新建 issue 或评论时……”，对 Notion（页面、子页面、追加文字）不准确，应改成按插件的 `resource.label` 或通用说法。

## 真实验收需要用户提供

1. 一个 Notion 内部集成密钥：https://www.notion.so/profile/integrations → 新建 Internal 集成，能力勾选 Read content、Insert content，用户信息选“不需要”。在设置 → 连接 → Notion 里本人填写。
2. 在 Notion 里建一个测试页面（含一个子页面和一个内联数据库），在页面 ··· → 连接 里加入该集成。
3. 验收场景（真实模型、在已授权成本范围内）：搜索、读页面与子页面、查数据库、读一个未连接给集成的页面应被拒；新建子页面与追加文字各一次，确认卡显示内容，确认后页面里恰好多一份内容和一行标记；核对 `Notion-Version` 被接受（若 Notion 已不接受 2026-03-11，会返回 400）。

## 限制

- 页面文字里的 @提及 按 Notion 返回的 `plain_text` 显示，可能露出共享给集成、但不在本助手授权范围内的其他页面的**标题**（只有标题，不含内容）。数据库属性里的关联只显示数量，不显示标题。
- 标记行对用户可见；Notion 没有隐藏注释，也没有写入幂等键。
- 读页面不展开嵌套块（开关、分栏里的内容只显示第一层）；数据库只查第一个数据源，有多个时标记为截断。
- 搜索按标题匹配，结果受 Notion 搜索本身的索引延迟影响。
- 写入只写已授权页面本身；要写子页面，需要把子页面单独授权。
