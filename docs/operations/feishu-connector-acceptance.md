# 飞书连接器验收（C1，只读）

日期：2026-10-22 · 实现：`src/connectors/plugins/feishu/` · 调研：[飞书连接器调研](../research/2026-10-22-feishu-connector.md)

## 范围

- 鉴权：企业自建应用的 App ID（存为安装设置）+ App Secret（只进 `connector-credentials.json`），框架用插件的 `exchange` 换 `tenant_access_token`，只缓存在内存。
- 资源：群 `chat:oc_…`、新版文档 `page:<27 位 id>`，共用一张授权表；读群的工具拿不到 `page:` 资源，反之亦然。
- 读取工具：

| 工具 | 资源 | 参数 | 返回 |
| --- | --- | --- | --- |
| `feishu_get_chat` | chat | `chat` | 名称、简介（截断）、人数、是否外部群、状态；不返回成员 id |
| `feishu_read_messages` | chat | `chat`，可选 `since`（ISO 8601）、`limit`（1–`CONNECTOR_LIST_LIMIT`，默认 20） | 最近消息按时间先后：id、时间、发送方类型（user/app）、消息类型、文字（text 与 post 取文字，其他只写类型，撤回写“[已撤回]”，超长截断） |
| `feishu_read_doc` | page | `page` | 标题、版本号、纯文本（截断） |

- 写入：**未实现**（`writeTools` 为空，设置页说明“目前只读取”）。原因与所需的框架改动见调研“需要协调者”。

## 证据

| 项 | 方式 | 结果 |
| --- | --- | --- |
| 插件行为 | `pnpm vitest run tests/connector-feishu.test.ts`（假飞书服务，无网络） | 17 通过 |
| 经 ConnectorService 安装、授权、读取、401 换新 | `pnpm vitest run tests/connector-feishu-service.test.ts`（临时目录、假服务） | 4 通过 |
| 相关连接器测试 | `pnpm vitest run tests/connector-*.test.ts tests/instruction-truth.test.ts` | 15 个文件、184 通过 |
| 类型与代码规则 | `pnpm typecheck`、`pnpm check --style-only` | 通过 |
| 设置 → 连接 表单 | 隔离宿主（空数据目录，端口 4401），1280 与 375 截图：[1280](../../outputs/feishu-connector-20261022/feishu-connect-1280.png)、[375](../../outputs/feishu-connector-20261022/feishu-connect-375.png)、[JSON](../../outputs/feishu-connector-20261022/feishu-connect-e2e.json) | 两个字段渲染正确，App Secret 是密码框，无横向滚动、无页面错误 |

看图结论：通用表单可以渲染；但共享文案仍写着 GitHub 的说法——简介“选择它能读写哪些仓库”、底部“助手要新建 issue 或评论时…”、链接“去创建令牌”、按钮“更换令牌”。这些在 `web/src/ConnectorSettings.tsx`，不属于本插件，已报告协调者。

## 没有真实凭据

今晚没有真实飞书应用，以上全部是假服务上的证据，不能说明真实租户可用。真实验收需要用户提供：

1. 一个企业自建应用的 App ID 与 App Secret（在设置 → 连接 → 飞书里填写，不经过聊天）。
2. 应用已启用机器人，并开通 `im:chat:readonly`、`im:message:readonly`、`im:message.group_msg`、`docx:document:readonly`、`drive:drive:readonly`，已发布版本。
3. 一个测试群（机器人已在群里，有几条测试消息）和一篇测试新版文档（已“添加文档应用”）。
4. 验收步骤：连接 → 助手详情授权该群 → 让助手“总结测试群最近的消息”→ 回答引用真实消息；授权文档后让助手读取文档；然后在飞书后台重置 App Secret，确认读取失败后状态变为需要重新连接（当前已知会显示“服务拒绝了这次请求的内容”，见调研第 2 条）。

## 已知限制

- 失效令牌/缺权限/限流以 HTTP 400 返回时，提示是通用的“服务拒绝了这次请求的内容”，且不会自动换新令牌（框架钩子未提供）。
- 只能授权应用云空间根目录里的文档；“添加文档应用”共享来的文档列不出来，无法授权（框架钩子未提供）。
- `listResources` 第 n 页需从头走 n 次游标（每页 100 个群）；授权检查最多 10 页。
- 账号显示为机器人的 `open_id`（稳定，用于判断换了应用）。
