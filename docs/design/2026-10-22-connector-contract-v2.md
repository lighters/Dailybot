# 连接器合同 v2

日期：2026-10-22 · 对应夜间计划 [C0](../plans/2026-10-22-night-iteration.md) · 基于 [连接器插件设计](2026-10-20-connector-plugins-design.md)

v1 只有一种插件：HTTPS 服务 + 用户粘贴的令牌 + `repository` 资源（GitHub、Gitee）。v2 只补 C1–C4 今晚确实要用的部分，GitHub/Gitee 的代码与存储不变。实现在 `src/connectors/framework/`（`contract.ts`、`http.ts`、`imap.ts`、`process.ts`、`service.ts`）。

## 类型摘要

```ts
type ConnectorPlugin = /* v1 形状，transport 省略即 HTTPS */;
type AnyConnectorPlugin = ConnectorPlugin | ImapConnectorPlugin | ProcessConnectorPlugin; // 按 plugin.transport 分支

auth.kind: 'token' | 'app_credentials' | 'local_process'
resource.kind: 'repository' | 'chat' | 'page' | 'mailbox'   // 工具参数名 = RESOURCE_PARAMETERS[kind]：repo/chat/page/mailbox
```

| transport | 清单 | 插件拿到的客户端 | 写入 |
| --- | --- | --- | --- |
| 省略（HTTPS） | `apiBase` + `TokenAuth` 或 `AppCredentialsAuth`，可选 `headers`（固定请求头） | `ConnectorHttp`（`getJson`、只读的 `postJson`）/ `ConnectorWriteHttp`（另有 `sendJson`） | 有 |
| `'imap'` | `auth`（kind `token`，tokenField 为密码）+ `imap: { hostField, portField, userField }` | `ConnectorImap.command(parts)` | 无 |
| `'process'` | `auth`（kind `local_process`）+ `process: { command, commandField?, stateEnv }` | `ConnectorProcess.run / callMcpTool`，写入另有 `runOnce / callMcpToolOnce` | 有 |

工具上下文仍是 `{ <client>, repo }`：`repo` 是 v1 对“已授权资源 id”的叫法，写入确认卡和 `external-action` 记录都以这个名字持久化，所以各种资源都沿用它。工具可用可选字段 `resource` 指定自己引用哪类资源（默认取清单的 `resource.kind`），授权检查读取对应参数（例如 `chat`）。一个插件有多类资源时共用一张授权表，框架要求资源 id 写成 `<kind>:<id>`（例如 `chat:oc_1`、`page:doc_1`）：授权只接受这种形式，工具也只接受自己那一类前缀的 id，所以授权了某个群不能拿来读同 id 的文档。只有一类资源的插件（GitHub、Gitee）仍用原样 id。

### app_credentials（飞书）

- 表单里 `tokenField`（App Secret）进凭据文件 `connector-credentials.json`，其余非敏感字段（App ID）作为 `settings` 存进安装记录。
- 插件提供 `exchange(fields, http)`：`http` 只能访问 `apiBase` 同源、不带任何凭据；返回 `{ token, expiresInSeconds }`。拒绝时抛 `needs_reauth`。
- 框架把换到的令牌只缓存在内存里；距过期不足 `APP_TOKEN_REFRESH_MARGIN_MS`（5 分钟）先换新；读请求遇到 401 换一次再重试一次，再 401 就标记需要重新连接；写入不重发，401 直接按 v1 规则记为未发送并标记需要重新连接（靠提前换新避免写入时令牌过期）。换令牌失败一律视为不可用，不算“结果不确定”。

### local_process（企业微信：企微 CLI、dayuan-lite）

- 不存任何密钥；程序自己的登录状态放在 Dailybot 数据目录下的 `connector-state/<连接器 id>/`（0700）。
- 启动方式：`spawn(命令, 参数数组, { shell: false })`，独立进程组；超时（`PROCESS_TIMEOUT_MS` 30 秒）、取消（工具调用的 abortSignal）或 stdout 超过 1 MiB 时整组 SIGKILL；stderr 截到 64 KiB。
- 环境只有：宿主的 `PATH`、`LANG`，`HOME` 与 `stateEnv` 里每个变量（如 `DAYUAN_STATE_DIR`）都指向状态目录，`TMPDIR` 在其下。这样程序默认读写的 `~/.xxx` 落在 Dailybot 自己的目录，不会拿到用户在别的应用里已有的登录；但这不是操作系统沙箱，程序按绝对路径仍能读文件。
- 命令：清单的 `command`（绝对路径或在 PATH 上查找）；`commandField` 可让用户在本机设置页填写程序完整路径（必须以 `/` 开头；安装接口只接受本机请求）。
- `callMcpTool(args, tool, input)`：把程序当 stdio MCP 服务器启动，按行发送 JSON-RPC `initialize` → `notifications/initialized` → `tools/call`，返回 `result`，然后结束进程。服务器自己发来的请求/通知和非 JSON 日志行被忽略。读调用时 `result.isError` 原样交给插件；JSON-RPC 错误为 `invalid`。
- `callMcpToolOnce`（写入）：`tools/call` 发出之后，JSON-RPC 错误、`result.isError`、超时、进程退出都记为 `uncertain`，走读回核对、不重发；发出之前的失败（找不到程序、初始化失败）为不可用。C2 用 MCP 写入时必须用它，并给 `reconcile` 提供可靠的读回。
- 错误：找不到程序 → `unavailable`（可读提示）；超时/超限/取消 → 读为 `unavailable`，写入（`runOnce`）一旦启动即为 `uncertain`，走 v1 的读回核对；非 0 退出码原样交给插件判断（例如映射为 `needs_reauth`）。
- 卸载连接器时删除这个状态目录。

### 扫码登录会话（R2-18，2026-10-22）

实现在 `src/connectors/framework/login.ts`，接线在 `service.ts`（`startLogin`、`loginView`、`loginQr`、`cancelLogin`、`close`）。

- 清单可选 `process.login: { args, qrArgs(qrFile) }`：`args` 是终端里的登录命令（企微 CLI 为 `auth init`），也用来拼设置页的终端提示；`qrArgs` 是设置页另加的参数，必须让程序不交互、不开浏览器、把二维码写成 PNG 到 `qrFile`（企微 CLI：`--noninteractive --no-browser --output-qrcode <PATH>`，见其 `docs/cli-reference.md`）。`qrFile` 由框架给出：状态目录下的 `login-qr.png`。
- 启动方式与其他调用相同（参数数组、`shell: false`、独立进程组、同样的环境与状态目录），没有 stdin。会话最长 `LOGIN_TIMEOUT_MS`（5 分钟，与两个程序自己的等待一致）；取消、超时、卸载连接器、宿主关闭都 SIGKILL 整组，程序自己退出时也会清掉它留下的子进程。
- 状态：`starting`（已启动，还没有二维码）→ `waiting_for_scan`（二维码可用）→ `verifying`（程序以 0 退出，正按 `install` 的流程验证并保存）→ `done`；或 `failed`（非 0 退出、找不到程序、超时、验证不通过，带可读原因，不转述程序输出）/ `cancelled`。`verifying` 时取消已来不及，接口返回当前状态。
- 每个连接器同时最多一个会话（并发启动也只成功一个，其余 409）。会话只在内存里：宿主重启后状态读为 `idle`，已保存的安装不受影响。首次登录失败或取消时，删除本次会话新建的状态目录；目录原本就在（用户在终端登录过）则保留。
- 二维码：每 `LOGIN_POLL_MS`（500 毫秒）`lstat` 一次 `qrFile`，只读普通文件（不跟随符号链接，`O_NOFOLLOW` 打开）、不超过 `LOGIN_QR_BYTES`（512 KiB）、以 PNG 签名开头且以 IEND 结尾；文件更新时 `qrVersion` 加一。会话结束即丢弃内存中的图并删除文件。框架不读状态目录里的任何其他文件。
- HTTP（全部只接受本机请求，与安装相同）：`POST /api/connectors/:id/login`（正文同安装表单）、`GET /api/connectors/:id/login`、`DELETE /api/connectors/:id/login`、`GET /api/connectors/:id/login/qr`（`image/png`，`no-store`、`nosniff`、`default-src 'none'`；没有图时 404）。`GET /api/connectors` 只对本机请求返回 `login.stateDir` 与 `login.terminal`（真实状态目录与等价终端命令），局域网设备只看到 `login: {}`。

### IMAP（邮件）

- 只走隐式 TLS（993 类端口），校验证书、最低 TLS 1.2，不提供明文或 STARTTLS。
- 主机、端口（1–65535）、账号存为 `settings`；应用专用密码进凭据文件，只在框架自己的 `LOGIN` 里发送（ASCII 用带转义的引号串，否则用 literal），插件拿不到。
- 每次调用一个会话：连接 → 问候 → LOGIN → 插件命令 → LOGOUT。`command(parts)` 自动加标签，串行执行，返回该命令全部无标签响应的原始字节（含 literal，邮件编码由插件解码）。字符串片段不得含 CR/LF（防止拼出第二条命令），模型给的文字放进 `{ literal }`。
- 问候是 `PREAUTH`（服务器未经 LOGIN 就认定了身份）时直接拒绝、不发送 LOGIN：无法确认是用户填写的账号。
- 错误：LOGIN 被拒 → `needs_reauth`（消息不含密码）；其他 NO/BAD → `invalid`；连接失败、超时（15 秒/命令）、单条响应超过 1 MiB、取消 → `unavailable`。

清单的 `headers` 是服务要求每个请求都带的固定值（例如 Notion 的 `Notion-Version`），只能写在代码里的清单中；`authorization`、`content-type`、`accept`、`host` 不能设置，创建客户端时就拒绝。`postJson` 用于服务只提供 POST 形式的查询（Notion 的搜索与数据源查询），只能发往清单 `queryPaths` 列出的路径（`*` 代表一段路径，相对 `apiBase`，例如 `/data_sources/*/query`），其他路径在发出前拒绝；与令牌请求头同名的固定请求头也会被拒绝。它不改动任何东西，失败一律是 `unavailable`，不会是 `uncertain`；遇到 401 与 `getJson` 一样换新令牌重试一次。读工具和 `listResources` 拿到的客户端只有这两个方法，写入仍只走 `sendJson`。

飞书把大多数失败放在 HTTP 400 的正文 `code` 里。清单可选的 `errorKind(status, body)` 在失败回复时读正文，返回失败类别（例如令牌过期 → `needs_reauth`，限流 → `rate_limited`），返回 undefined 时仍按状态码判断；正文读不出来也按状态码。由它判成 `needs_reauth` 的读取同样换新令牌重试一次。对写入，它只应把文档写明“已拒绝、未执行”的代码判成确定失败；写入遇到 5xx 时框架只采纳它给的 `rate_limited`，其他一律按 `uncertain` 核对。它不会被 2xx 回复调用：2xx 正文里的错误码由插件自己检查。`sendJson` 可带查询参数（飞书发消息要 `receive_id_type=chat_id`），路径仍受 `apiBase` 约束。

## C1–C4 各用哪些

| 项 | 用到的合同 |
| --- | --- |
| C1 飞书 | HTTPS + `app_credentials`（`exchange` 调 tenant_access_token 接口），`errorKind` 读正文错误码，发消息用 `sendJson` 的查询参数；资源 `chat`（群）和 `page`（云文档），工具用 `resource` 区分，id 写成 `chat:…`、`page:…`；写入沿用 v1 确认卡 + marker 核对 |
| C2 企业微信 | `transport: 'process'` + `local_process`；企微 CLI 用 `run`/`runOnce`，dayuan-lite 用 `callMcpTool`（若有 MCP 写入用 `callMcpToolOnce`）；`stateEnv` 设 `DAYUAN_STATE_DIR` 等；资源 `chat` 及 CLI 需要的种类 |
| C3 Notion | HTTPS + `token`（Internal integration token），`headers` 带 `Notion-Version`，搜索与数据源查询用 `postJson`；资源 `page`；写入沿用 v1 |
| C4 IMAP | `transport: 'imap'`，资源 `mailbox`（文件夹），只读 |

## 有意不做

- 不做 OAuth 跳转、令牌落盘缓存、换令牌并发去重（并发时多换一次无害）。
- 交互式/长时间运行的本机程序只支持上面的扫码登录会话（R2-18）；工具调用仍是一次性运行。
- 不发邮件（SMTP）；IMAP 插件的 `writeTools` 类型上就是空。
- 不按资源种类分表存授权（种类写在 id 前缀里）；目录项 `ConnectorResource` 不另带种类字段。

## 存储兼容

- 只增加可选字段：`connector-install` 记录多了可选 `settings`；v1 记录没有它，照常读取（测试覆盖）。GitHub/Gitee 安装时没有非敏感字段，写出的记录形状与 v1 完全相同。
- 凭据文件格式不变（仍是 `{ type: 'api_key', key }`）。新增目录 `connector-state/` 只在使用本机程序连接器时创建。
- 不需要迁移、备份或回滚步骤；回退到 v1 代码时，多出的 `settings` 字段被忽略，v2 专属插件不在 v1 的插件列表里，其安装记录不会被使用。

## 审阅重点

- `exchange` 是插件代码中唯一能看到密钥的地方；IMAP 密码与 HTTP 令牌插件都看不到。
- 本机程序的环境隔离只覆盖环境变量与默认目录，不是文件系统沙箱。
- `runOnce` 启动后任何异常都记为 `uncertain`，不会被当作“未发送”。
