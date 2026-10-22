# 飞书连接器验收（C1）

日期：2026-10-22 · 实现：`src/connectors/plugins/feishu/` · 调研：[飞书连接器调研](../research/2026-10-22-feishu-connector.md)

## 范围

- 鉴权：企业自建应用的 App ID（存为安装设置）+ App Secret（只进 `connector-credentials.json`），框架用插件的 `exchange` 换 `tenant_access_token`，只缓存在内存。
- 资源：群 `chat:oc_…`、新版文档 `page:<27 位 id>`，共用一张授权表；读群的工具拿不到 `page:` 资源，反之亦然。
- 失败分类：飞书多数失败是 HTTP 400 + body `code`。清单的 `errorKind` 按 code 分类（99991661/63/64、10014 → 需要重新连接，读取时框架先换一次令牌；99991672、1770032、230002、232011 等 → 无权限；99991400、230020 → 限流；1770002/3、232009 → 不存在；230049“同一 uuid 正在发送” → 结果不确定）；未知 code 按 HTTP 状态。2xx 里 code 非 0 由插件自己按同一张表处理。
- 读取工具：

| 工具 | 资源 | 参数 | 返回 |
| --- | --- | --- | --- |
| `feishu_get_chat` | chat | `chat` | 名称、简介（截断）、人数、是否外部群、状态；不返回成员 id |
| `feishu_read_messages` | chat | `chat`，可选 `since`（ISO 8601）、`limit`（1–`CONNECTOR_LIST_LIMIT`，默认 20） | 最近消息按时间先后：id、时间、发送方类型（user/app）、消息类型、文字（text 与 post 取文字，其他只写类型，撤回写“[已撤回]”，超长截断） |
| `feishu_read_doc` | page | `page` | 标题、版本号、纯文本（截断） |

- 写入工具 `feishu_send_message`（资源 chat；参数 `chat`、`text` 1–`CONNECTOR_BODY_CHARACTERS` 字，外加框架要求的 `instruction`）：
  - 只生成确认卡（目标群、正文、“以应用机器人的身份发送，群里所有人可见”），确认后才发送一次：`POST /im/v1/messages?receive_id_type=chat_id`，body `{ receive_id, msg_type: 'text', content, uuid: marker }`。
  - 回执 id 是 `message_id`；链接是打开该群的 AppLink（`applink.feishu.cn/client/chat/open?openChatId=…`，参数名未在官方文档里确认，见调研）。
  - 400 拒绝视为确定没发；5xx、断连、读不了的回复、230049、2xx 却带非 0 code 或没有 `message_id`，都视为结果不确定，走读回核对。

### 读回核对与已知风险

飞书消息里没有隐藏注释，marker 放进正文会被群成员看到，所以按协调者决定 (a) 核对：

- 从 `since` 往前 5 分钟（时钟偏差余量）起按时间正序读该群消息（每页 50，最多 3 页）。
- 找到“发送方是本应用（`sender_type=app` 且 `sender.id` 等于已连接的 App ID，2026-10-23 起）、文本消息、未撤回、正文去掉首尾空白后与这次完全相同、创建时间不早于 `since` 减余量”的一条，就认作这次发送。
- 列表读完（`has_more=false`）仍没有才判为“未发送”；读到上限仍没读完就保持“不确定”。
- **风险**：同一时段里本应用另发过一条相同正文（另一张确认卡、同一应用的其他集成），会被认作这一条，于是一条实际没发出的消息被记为“已发送”。工具描述里也写明了这一点。群里其他机器人发的相同正文已排除（见下）。
- 飞书会改写含 `<at …>` 标记的正文，读回对不上不能证明没发：这类正文读完列表仍没找到时保持“不确定”，不判为“未发送”。其他未知的改写仍可能让核对误判为“未发送”。
- 只认本应用（R2-18，2026-10-23）：官方[获取会话历史消息](https://open.feishu.cn/document/server-docs/im-v1/message/list)写明应用发送方的 `sender.id_type` 为 `app_id`、`sender.id` 是应用的 app_id（示例 `cli_9f427eec54ae901b`），不是机器人的 `open_id`（2026-10-23 核对）。框架把连接的非敏感设置（`settings`，即表单里的 App ID，不含 Secret）交给 `reconcile`，飞书只匹配 `sender.id` 等于它的消息；拿不到 App ID 时不做任何判断，返回“不确定”，不会判为“未发送”。证据：`tests/connector-feishu.test.ts`（别的机器人发的相同正文不算、没有 App ID 时不确定且不发请求）与 `tests/connector-feishu-service.test.ts`（经框架核对：只有别的机器人发过时为“未发送”，本应用发过时找到它），均先失败后通过，假 HTTP。没有真实飞书群验收。
- `uuid` 让飞书在 1 小时内对同一 uuid 至多成功一次，但 Dailybot 从不因此盲目重发：不确定时只读回核对。

## 证据

| 项 | 方式 | 结果 |
| --- | --- | --- |
| 插件行为 | `pnpm vitest run tests/connector-feishu.test.ts`（假飞书服务，无网络） | 25 通过；去掉 `errorKind` 时 400 分类的 2 个测试失败 |
| 经 ConnectorService 安装、授权、读取、400+99991663 换新、发送 | `pnpm vitest run tests/connector-feishu-service.test.ts`（临时目录、假服务） | 5 通过 |
| 相关测试 | `pnpm vitest run tests/connector-*.test.ts tests/instruction-truth.test.ts tests/morning-report-scenario.test.ts` | 15 个文件、185 通过 |
| 类型与代码规则 | `pnpm typecheck`、`pnpm check --style-only` | 通过 |
| 设置 → 连接 表单 | 隔离宿主（空数据目录，端口 4401），`pnpm build` 后 1280 与 375 截图：[1280](../../outputs/feishu-connector-20261022/feishu-connect-1280.png)、[375](../../outputs/feishu-connector-20261022/feishu-connect-375.png)、[JSON](../../outputs/feishu-connector-20261022/feishu-connect-e2e.json) | 两个字段，App Secret 是密码框；无横向滚动、无页面错误 |

看图结论（合并 main 上的共享文案修正之后）：同一屏没有两个去同一处的控件；“连接”打开的就是飞书的填写表单，链接写“去获取密钥”；表单与上下的 Gitee、联网搜索卡片是同一套样式。

## 没有真实凭据

今晚没有真实飞书应用，以上全部是假服务上的证据，不能说明真实租户可用。真实验收需要用户提供：

1. 一个企业自建应用的 App ID 与 App Secret（在设置 → 连接 → 飞书里填写，不经过聊天）。
2. 应用已启用机器人，并开通 `im:chat:readonly`、`im:message:readonly`、`im:message.group_msg`、`docx:document:readonly`、`drive:drive:readonly`、`im:message:send_as_bot`，已发布版本。
3. 一个测试群（机器人已在群里，有几条测试消息）和一篇在应用云空间根目录里的测试新版文档。
4. 验收步骤：连接 → 助手详情授权该群和文档 → 让助手“总结测试群最近的消息”、读取文档，回答引用真实内容 → 让助手往测试群发一句话，确认卡确认后群里出现一条，卡片显示已发送 → 在飞书后台重置 App Secret，确认读取失败后连接显示需要重新连接。

## 已知限制

- 列表只显示应用云空间根目录里的文档；通过“添加文档应用”共享来的文档在选择框里粘贴文档链接（`https://*.feishu.cn/docx/…`）添加，宿主先读一次文档证明能打开（2026-10-22，见[按链接授权验收](2026-10-22-grant-by-link-acceptance.md)）。知识库（`/wiki/`）链接和国际版 Lark（`larksuite.com`）链接还不支持。
- 读回核对的误认风险见上文。
- `listResources` 第 n 页需从头走 n 次游标（每页 100 个群）；授权检查最多 10 页。
- 账号显示为机器人的 `open_id`（稳定，用于判断是否换了应用）。
- 非 2xx 失败只给出框架的通用说明（例如“缺少访问这类数据的权限”），“机器人不在这个群里”这类具体提示只在 2xx 带非 0 code 时出现。
