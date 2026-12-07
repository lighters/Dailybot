# 飞书连接器调研（C1）

日期：2026-10-22 · 对应 [连接器合同 v2](../design/2026-10-22-connector-contract-v2.md) · 实现：`src/connectors/plugins/feishu/`

标记：**官方说明**＝飞书开放平台文档原文写明；**推断**＝据文档推出、未用真实应用验证；**未确认**＝文档没写、需真实账号验证。今晚没有真实飞书应用，以下都没有在真实租户上调用过。

## 鉴权

- 企业自建应用用 `POST /open-apis/auth/v3/tenant_access_token/internal`，body `{ app_id, app_secret }`，返回顶层 `code`、`msg`、`tenant_access_token`、`expire`（秒，最长 2 小时）。剩余不足 30 分钟时再调用会拿到新令牌，新旧同时有效。**官方说明**（[文档](https://open.feishu.cn/document/server-docs/authentication-management/access-token/tenant_access_token_internal)，该页标为旧版但接口仍在用）
- 框架在过期前 5 分钟换新，正好落在“返回新令牌”的窗口里。**推断**
- 请求头 `Authorization: Bearer <tenant_access_token>`。**官方说明**
- 错误信封：大多数接口失败时 HTTP 状态为 400，body 里 `code` 非 0；例如文档 raw_content 页写明限流是“HTTP 400 + 99991400”，发消息页所有业务错误都是 400。**官方说明**
- 令牌失效（99991663）、缺少权限（99991672）具体用哪个 HTTP 状态，通用错误码页没写。**未确认**；社区常见是 400。插件的 `errorKind` 按 body `code` 分类，不依赖状态码（见下文“协调者决定”）。

## 读取

| 能力 | 接口 | 权限 | 标记 |
| --- | --- | --- | --- |
| 验证 | `GET /bot/v3/info`，返回 `bot.{app_name, open_id, avatar_url, activate_status}`（不在 `data` 下），2＝已启用 | 无 | 官方说明 |
| 机器人所在的群 | `GET /im/v1/chats`，`page_size` ≤100，`sort_type=ByCreateTimeAsc`，游标 `page_token`；用应用身份只返回机器人所在的群，不含单聊 | `im:chat:readonly` 等任一 | 官方说明 |
| 群信息 | `GET /im/v1/chats/:chat_id`，`user_count` 是字符串；机器人不在群里返回 232011 | `im:chat:readonly` 等 | 官方说明 |
| 群消息 | `GET /im/v1/messages?container_id_type=chat&container_id=…`，`start_time` 秒，`sort_type=ByCreateTimeDesc`，`page_size` ≤50；`create_time` 毫秒字符串；`body.content` 是 JSON 字符串；撤回消息 `deleted=true`；普通群只返回话题首条 | 应用身份读群消息需 `im:message:readonly`（或同类）**加** `im:message.group_msg` | 官方说明 |
| 文档元信息 | `GET /docx/v1/documents/:id` → `data.document.{title, revision_id}` | `docx:document:readonly` | 官方说明 |
| 文档纯文本 | `GET /docx/v1/documents/:id/raw_content?lang=0` → `data.content`；id 固定 27 位；应用要在文档“… → 更多 → 添加文档应用”里被加入；限流每应用 5 次/秒 | `docx:document:readonly` | 官方说明 |
| 应用云空间根目录 | `GET /drive/v1/files`（不带 `folder_token`），根目录不分页；返回 `files[].{token, name, type, url}` | `drive:drive:readonly` 等 | 官方说明；用租户令牌时列出的是“应用自己的云空间”是**推断** |
| 富文本 `post` 读回时的 content 形状（`title` + `content` 段落数组，无语言层） | — | — | 推断 |

## 写入（`feishu_send_message`）

- 发群消息：`POST /im/v1/messages?receive_id_type=chat_id`，body `{ receive_id, msg_type: 'text', content: '{"text":"…"}', uuid }`；`receive_id_type` 是**必填查询参数**；`uuid` ≤50 字符，一小时内同一 uuid 至多成功一次；权限 `im:message:send_as_bot`；每群 5 QPS；错误码都以 HTTP 400 返回（230002 机器人不在群、230020 限频、230049 正在发送中等）。**官方说明**（[文档](https://open.feishu.cn/document/server-docs/im-v1/message/create)）
- 读回核对：列消息返回的 `sender` 只有 `id`（`id_type=app_id`）和 `sender_type`，不返回 `uuid`。**官方说明**；所以核对只能按“本应用发出 + 正文相同 + 时间不早于发送”匹配。
- 飞书消息没有隐藏注释，合同要求的 marker 放进正文就会被群成员看到。
- 回执链接：接口不返回单条消息的网页链接；用 AppLink `https://applink.feishu.cn/client/chat/open?openChatId=oc_…` 打开该群。官方能查到的是 JS `enterChat` 接受 `openChatId`、AppLink 示例用 `openId`；AppLink 是否接受 `openChatId` **未确认**，真实验收时要点一次。

## 协调者决定（2026-10-22）

1. 框架加了 `sendJson(…, query)`，发消息用它带 `receive_id_type=chat_id`；旧版 `message/v4/send` 已提示迁移，不用。
2. [飞书错误映射](../../src/connectors/plugins/feishu/shared.ts)和[服务回归](../../tests/connector-feishu-service.test.ts)记录接入结果。
3. 写入核对采用 (a)：按“应用发出 + 正文相同 + 时间不早于发送（减时钟余量）”匹配，接受可能把另一条相同正文认作本条的风险，写进验收记录与工具描述。
4. “添加文档应用”共享来的文档无法授权，今晚不做，记为限制（需要按 id 校验单个资源的钩子）。

## 未做

- 国际版 Lark（`open.larksuite.com`）、用户身份（OAuth）、话题回复（`container_id_type=thread`）、卡片消息正文解析、发送者姓名（需通讯录权限）。
