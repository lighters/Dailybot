# 连接器合同 v2

日期：2026-10-22 · 对应夜间计划 [C0](../plans/2026-10-22-night-iteration.md) · 基于 [连接器插件设计](2026-10-20-connector-plugins-design.md)

v1 只有一种插件：HTTPS 服务 + 用户粘贴的令牌 + `repository` 资源（GitHub、Gitee）。v2 只补 C1–C4 今晚确实要用的部分，GitHub/Gitee 的代码与存储不变。实现在 `src/connectors/framework/`（`contract.ts`、`http.ts`、`imap.ts`、`process.ts`、`service.ts`）。

## 类型摘要

```ts
type ConnectorPlugin = /* v1 形状，transport 省略即 HTTPS */;
type AnyConnectorPlugin = ConnectorPlugin | ImapConnectorPlugin | ProcessConnectorPlugin; // 按 plugin.transport 分支

auth.kind: 'token' | 'app_credentials' | 'local_process'
resource.kind: 'repository' | 'chat' | 'page' | 'mailbox' | 'account'   // 工具参数名 = RESOURCE_PARAMETERS[kind]：repo/chat/page/mailbox/account
```

| transport | 清单 | 插件拿到的客户端 | 写入 |
| --- | --- | --- | --- |
| 省略（HTTPS） | `apiBase` + `TokenAuth` 或 `AppCredentialsAuth`，可选 `headers`（固定请求头） | `ConnectorHttp`（`getJson`、只读的 `postJson`）/ `ConnectorWriteHttp`（另有 `sendJson`） | 有 |
| `'imap'` | `auth`（kind `token`，tokenField 为密码）+ `imap: { hostField, portField, userField }` | `ConnectorImap.command(parts)` | 无 |
| `'process'` | `auth`（kind `local_process`）+ `process: { command, commandField?, stateEnv }` | `ConnectorProcess.run / callMcpTool / readOutputFile`，写入另有 `runOnce / callMcpToolOnce`；写入与 `reconcile` 都没有 `readOutputFile` | 有 |

工具上下文仍是 `{ <client>, repo }`：`repo` 是 v1 对“已授权资源 id”的叫法，写入确认卡和 `external-action` 记录都以这个名字持久化，所以各种资源都沿用它。工具可用可选字段 `resource` 指定自己引用哪类资源（默认取清单的 `resource.kind`），授权检查读取对应参数（例如 `chat`）。一个插件有多类资源时共用一张授权表，框架要求资源 id 写成 `<kind>:<id>`（例如 `chat:oc_1`、`page:doc_1`）：授权只接受这种形式，工具也只接受自己那一类前缀的 id，所以授权了某个群不能拿来读同 id 的文档。只有一类资源的插件（GitHub、Gitee）仍用原样 id。

### app_credentials（飞书）

- 表单里 `tokenField`（App Secret）进凭据文件 `connector-credentials.json`，其余非敏感字段（App ID）作为 `settings` 存进安装记录。
- 插件提供 `exchange(fields, http)`：`http` 只能访问 `apiBase` 同源、不带任何凭据；返回 `{ token, expiresInSeconds }`。拒绝时抛 `needs_reauth`。
- 写入工具的 `reconcile` 上下文另有 `settings`：这个连接的非敏感表单字段（飞书即 App ID，不含 Secret），让读回能分清本连接发出的内容和别人的（R2-18，2026-10-23）。框架总会传入；插件拿不到需要的设置时应返回 `undefined`（不确定），不能判为 `absent`。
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
- 5 分钟的等待和二维码轮询在程序真正启动（`spawn` 事件）后才开始；`spawn()` 直接抛错或找不到程序都成为可读的 `failed`，不是接口 500。程序路径不能含控制字符（NUL、换行等），在任何进程启动前以 400 拒绝。
- 启动、取消与卸载按连接器排队，一次一个：卸载或宿主关闭遇到正在准备的登录时，先等它启动、再结束它、等它收尾，然后才删状态目录。宿主关闭后不再接受新的登录（503）。
- 每个连接器同时最多一个会话（并发启动也只成功一个，其余 409）。会话只在内存里：宿主重启后状态读为 `idle`，已保存的安装不受影响；宿主启动时删除上次留下的 `login-qr.png`。宿主被强杀时，独立进程组里的登录程序不会随之退出，可能继续等完它自己的 5 分钟（期间扫码仍可能让它在状态目录里登录成功，下次“验证”或使用时生效）。
- 重新登录在现用的状态目录里进行：程序可能在用户扫码确认的那一刻就替换了原来的登录，之后再取消也不会恢复旧登录。首次登录失败或取消时，删除本次会话新建的状态目录；目录原本就在（用户在终端登录过）则保留。
- 二维码：每 `LOGIN_POLL_MS`（500 毫秒）`lstat` 一次 `qrFile`，只读普通文件（不跟随符号链接，`O_NOFOLLOW` 打开）、不超过 `LOGIN_QR_BYTES`（512 KiB）、以 PNG 签名开头且以 IEND 结尾；文件更新时 `qrVersion` 加一。会话结束即丢弃内存中的图并删除文件。登录会话不读状态目录里的任何其他文件（读工具读程序写出的正文文件见下一节）。
- HTTP（全部只接受本机请求，与安装相同）：`POST /api/connectors/:id/login`（正文同安装表单）、`GET /api/connectors/:id/login`、`DELETE /api/connectors/:id/login`、`GET /api/connectors/:id/login/qr`（`image/png`，`no-store`、`nosniff`、`default-src 'none'`；没有图时 404）。`GET /api/connectors` 只对本机请求返回 `login.stateDir` 与 `login.terminal`（真实状态目录与等价终端命令），局域网设备只看到 `login: {}`。

### 读取程序写出的文件（R2-18，2026-10-23）

有的程序把较长的结果写成本机文件、只在输出里给路径（企微 CLI 的长文档与长邮件正文，返回 `file_path`）。读客户端多一个 `readOutputFile(path, from)`，实现在 `process.ts`：

- 只给读工具、`listResources` 与 `checkResource` 拿到的客户端（`ConnectorProcess`）；写入的 `send`（`ConnectorWriteProcess`）和 `reconcile`（`ConnectorProcessRuns`）拿到的客户端在类型上和运行时都没有它（2026-10-23 独立审阅后去掉了 `reconcile` 的）。路径只能取自程序的输出，工具参数里不能有路径。
- `from` 是写出这个文件的那次 `run` 返回的输出对象：客户端按对象记下每次 `run` 的开始时间（`WeakMap`），新鲜度只和这一次比，之后的读或写运行不会改变它。不是这个客户端的 `run` 返回的对象（伪造的或别的客户端的）没有开始时间，一律按“不是这次运行写出的”拒绝。
- 只读状态目录下 `tmp/`（`PROCESS_TMP_DIR`，即程序的 `TMPDIR`，宿主每次调用前按 0700 建好）里或其下各层的文件。状态目录其余部分放着程序自己的登录与配置，程序可能在这次运行中改写它们（例如换新令牌），所以无论多新都不读、不删（2026-10-23 协调者决定）。相对路径按状态目录（进程的 `cwd`）解析；路径里有 `..` 一段就拒绝（即使绕回目录内）；按名字检查一次，解析全部符号链接后（`realpath`）再检查一次：`tmp` 本身必须仍在状态目录里，文件必须在 `tmp` 里，覆盖 `tmp` 或其下目录是链接的情况。
- 只读只有一个链接的普通文件：`lstat` 不是普通文件（符号链接、目录等）或链接数不是 1（硬链接可能就是别处的文件）就拒绝；以 `O_NOFOLLOW | O_NONBLOCK` 打开，打开后的 `fstat` 必须仍是普通文件、链接数为 1、且设备号与 inode 与检查时相同，否则拒绝。检查途中文件消失或某一步出错（`realpath`、打开、读取）都转成可读的拒绝（不存在为 `unavailable`），不会抛出别的异常，所以一封邮件的文件读不到不会让整次读邮件失败。
- 只读那次运行写出的：修改时间不早于 `from` 那次 `run` 的开始时间（向下取整到秒，兼容只记到秒的文件系统）。这样 `tmp` 里上一次的输出读不到。每次工具调用都新建客户端。
- 大小不超过 `PROCESS_OUTPUT_FILE_BYTES`（256 KiB），超过时不读；按 UTF-8 解码（非法字节换成替换字符），截到 `CONNECTOR_BODY_CHARACTERS` 并返回 `{ text, truncated }`。
- 删除：只有打开后证实是检查过的那个文件（inode 比对与链接数通过）才删，读完或因超过大小而不读都删：它是程序的临时输出，不在状态目录里留存私有正文。删除前再 `lstat` 一次并重新解析路径，必须仍是同一设备号与 inode、仍在真实的 `tmp` 里，才 `unlink`；否则留着。没通过检查的文件不动。删除失败不影响读取结果。
- 拒绝是带可读原因的 `ConnectorError`（`invalid`；文件不存在为 `unavailable`），原因不含路径。企微插件把它写进正文位置（“正文较长……但没有读到：原因”），并标记截断，不让整个调用失败。
- 证据：`tests/connector-process.test.ts`（「reading a file the program wrote」：`tmp` 内读取并删除、相对路径与截断、本次运行写出但在 `tmp` 外的 `token.json` 与 `config/auth.json` 被拒且保留、`tmp` 本身是链接、目录外、`..`、符号链接与链接的父目录、目录、硬链接被拒且两个名字都保留、超过大小、旧文件、伪造的或别的客户端的输出被拒而之后的写入运行不影响、同一文件并发读取只出现可读拒绝）、`tests/connector-process-integration.test.ts`（程序看到的 `TMPDIR` 就是状态目录下的 `tmp`）、`tests/connector-wecom.test.ts` 与 `tests/connector-wecom-integration.test.ts`（经宿主读到文件正文、文件被删除）。

### IMAP（邮件）

- 只走隐式 TLS（993 类端口），校验证书、最低 TLS 1.2，不提供明文或 STARTTLS。
- 主机、端口（1–65535）、账号存为 `settings`；应用专用密码进凭据文件，只在框架自己的 `LOGIN` 里发送（ASCII 用带转义的引号串，否则用 literal），插件拿不到。
- 每次调用一个会话：连接 → 问候 → LOGIN → 插件命令 → LOGOUT。`command(parts)` 自动加标签，串行执行，返回该命令全部无标签响应的原始字节（含 literal，邮件编码由插件解码）。字符串片段不得含 CR/LF（防止拼出第二条命令），模型给的文字放进 `{ literal }`。
- 问候是 `PREAUTH`（服务器未经 LOGIN 就认定了身份）时直接拒绝、不发送 LOGIN：无法确认是用户填写的账号。
- 错误：LOGIN 被拒 → `needs_reauth`（消息不含密码）；其他 NO/BAD → `invalid`；连接失败、超时（15 秒/命令）、单条响应超过 1 MiB、取消 → `unavailable`。

清单的 `headers` 是服务要求每个请求都带的固定值（例如 Notion 的 `Notion-Version`），只能写在代码里的清单中；`authorization`、`content-type`、`accept`、`host` 不能设置，创建客户端时就拒绝。`postJson` 用于服务只提供 POST 形式的查询（Notion 的搜索与数据源查询），只能发往清单 `queryPaths` 列出的路径（`*` 代表一段路径，相对 `apiBase`，例如 `/data_sources/*/query`），其他路径在发出前拒绝；与令牌请求头同名的固定请求头也会被拒绝。它不改动任何东西，失败一律是 `unavailable`，不会是 `uncertain`；遇到 401 与 `getJson` 一样换新令牌重试一次。读工具和 `listResources` 拿到的客户端只有这两个方法，写入仍只走 `sendJson`。

飞书把大多数失败放在 HTTP 400 的正文 `code` 里。清单可选的 `errorKind(status, body)` 在失败回复时读正文，返回失败类别（例如令牌过期 → `needs_reauth`，限流 → `rate_limited`），返回 undefined 时仍按状态码判断；正文读不出来也按状态码。由它判成 `needs_reauth` 的读取同样换新令牌重试一次。对写入，它只应把文档写明“已拒绝、未执行”的代码判成确定失败；写入遇到 5xx 时框架只采纳它给的 `rate_limited`，其他一律按 `uncertain` 核对。它不会被 2xx 回复调用：2xx 正文里的错误码由插件自己检查。`sendJson` 可带查询参数（飞书发消息要 `receive_id_type=chat_id`），路径仍受 `apiBase` 约束。

## 按链接或 ID 授权（2026-10-22，R2-18）

授权原来只接受 `listResources` 列得出的 id；飞书通过“添加文档应用”共享来的文档不在应用云空间根目录，列不出来，也就授权不了。插件可以另外实现可选的 `checkResource(client, input)`：

- 清单可选 `resource.pasteHint` 给选择框的占位文字（默认“粘贴链接或 ID”，大渊为“输入群名”）；目录项另带 `writes`（有写入工具）与 `pastable`（实现了 `checkResource`），界面据此写“可读写 / 可读取”和空列表提示。
- 输入是用户粘贴的链接或 ID（去掉首尾空白，最长 `RESOURCE_INPUT_CHARACTERS` = 500 字，超出在发请求前拒绝）。插件拿到与读工具相同的只读客户端，必须用一次读取证明这个连接现在打得开它，返回 `ConnectorResource`；不是它的资源或不存在时返回 `undefined`；服务拒绝且能说清原因时可抛出带可读原因的 `ConnectorError`。
- 返回的 `id` 就是要授权的规范 id，与列表里的 id 同一规则：多类资源的插件必须是 `<kind>:<id>`，不带种类的结果按“访问不到”处理。
- 设置里的选择框（助手详情 → 连接 → 选择…）多一行“粘贴链接或 ID”与“加入列表”。宿主接口 `POST /api/connectors/:id/resources/check`（`{ input }`，只读，用 POST 是为了不把链接放进 URL 和日志）先检查，通过后这一项加进列表并勾选，仍要点“保存”才授权。与列出资源、保存授权一样不限本机：它不涉及令牌。
- 检查失败的原因不回显粘贴的原文（它可能带分享令牌或查询参数），只写“访问不到这个…：链接或 ID 不对，或这个连接没有权限”，或插件给出的可读原因。
- 保存授权（`setGrant`）对列表里找不到、且这个助手还没有授权的 id 再调一次 `checkResource`，只有解析结果的 id 与它完全相同才授权；所以存下的永远是规范 id，粘贴的链接本身不会进授权表，新加入的资源在检查之后被撤走访问时保存会被拒（已授权的不重复检查，读取时仍以服务的实际答复为准）。一个 id 被拒不会中断其余检查，报错一次列出所有打不开的 id；只有登录失效（`needs_reauth`）会立即停止。同一个连接器同一时间只有一次保存在检查，第二次返回 409“上一次保存正在检查”。没有实现 `checkResource` 的插件行为不变（检查接口返回“只能从列表里选择”，409）。
- 飞书：`https://*.feishu.cn/docx/<27 位 id>` 链接、`page:<id>` 或裸 id 用 `GET /docx/v1/documents/:id` 证明能读，得到 `page:<id>`；`oc_…` 或 `chat:oc_…` 用 `GET /im/v1/chats/:id` 证明机器人在群里，得到 `chat:oc_…`。其他域名（包括 `acme.feishu.cn.evil.com` 这类仿冒域名）、带用户名或密码的链接、`http:`、知识库（`/wiki/`）链接和格式不对的 id 不发请求，直接是 `undefined`；国际版 Lark（`larksuite.com`）的链接还不认；不存在是 `undefined`；被拒时说明要“添加文档应用”或把机器人拉进群。

### 授权列表写名称（2026-10-23，R2-18）

授权表原来只存 id，助手详情 → 连接和设置 → 权限只能写 `chat:oc_…`、`page:doxcn…` 这类原始 id。

- 保存授权时，新加入的每个 id 带上这一次列表（`listResources`）或检查（`checkResource`）给出的 `name`，按 `GRANT_TITLE_CHARACTERS`（100 字）截断，存进 `connector-grant` 记录的可选 `titles`（id → 名称）。已经授权的 id 不重新检查；但这次保存为新 id 读到的列表里如果也有它，就换成列表里现在的名称（补上旧授权没有的名称、跟上改名），否则沿用上次存的名称；只是缩小授权时什么都不读，名称不变。撤销一项时它的名称一起去掉。名称只取宿主自己读到的结果，不接受请求里传来的名称。有的连接器的 id 是自由文字（企微大渊的群名），所以读取存下的名称只认自身属性（`Object.hasOwn`），`constructor`、`toString`、`__proto__` 这类 id 不会读到原型上的东西（测试覆盖）。
- 名称只用于显示：授权检查、冻结进任务的授权（`frozenConnectorGrants`）、工具调用都只看 `resources` 里的 id 和服务的实际答复；任务里冻结的授权不带名称。
- 接口：`GET /api/bots/:id/connectors/:connectorId` 与保存的 `PUT` 都返回 `{ resources, titles }`；`GET /api/permissions` 的每个连接器多 `titles`。界面写 `titles[id]`，没有就写 id。
- 名称是保存时的快照：群或文档之后改名，页面仍写旧名，直到下一次加入新项的保存读到新名称，或重新授权这一项。
- 可读写还是可读取按资源种类判断（`resourceWritable(plugin, id)`：有写入工具的 `resource` 种类与这个 id 相符）。接口在 `titles` 旁另给 `writable`（已授权 id 中可写的那些），由宿主按插件算出、不存储；目录项的 `writable` 仍表示“这个连接器有没有写入工具”。飞书的群可读写、文档只读。

## 账号类资源（2026-10-23，R2-18）

会议、日程、通讯录属于连接的账号整体，不属于某个群、页面或邮箱文件夹。资源种类多了 `account`，工具参数名也是 `account`；它和其他种类同一套规则：多类资源的插件里写成 `account:<id>`，授权只接受这个前缀，账号类工具也只接受 `account:` 开头的 id（授权了 `mailbox:me` 不能拿来读会议）。企微 CLI 把账号数据分成三项，在列表里与群、文档、邮箱并列，按助手分别勾选：`account:meetings`（我的会议，含纪要与待办）、`account:calendar`（我的日程）、`account:contacts`（通讯录，按姓名查人）。框架只按 `account:` 前缀匹配种类，所以每个账号类工具在调用程序之前自己核对授权的是不是它那一项（不是就给出可读的“没有授权”），授权了日程不能读会议或通讯录。合同本身只加了一个枚举值和参数名，授权存储与检查逻辑不变。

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
- `connector-grant` 记录多了可选 `titles`（2026-10-23）：之前保存的授权没有它，照常读取，页面写 id（测试覆盖）；不做迁移，旧授权在下一次加入新项时也只给新项补名称。回退到之前的代码时 `titles` 被忽略，授权本身不受影响。

## 审阅重点

- `exchange` 是插件代码中唯一能看到密钥的地方；IMAP 密码与 HTTP 令牌插件都看不到。
- 本机程序的环境隔离只覆盖环境变量与默认目录，不是文件系统沙箱。
- `readOutputFile` 只读状态目录下 `tmp/` 里这次运行写出的普通文件，程序的登录与配置不在可读范围；检查与打开之间的换文件由 `O_NOFOLLOW`、inode 比对与链接数防住；删除前重新核对 inode 与真实路径，但核对与 `unlink` 之间仍有极短的窗口，父目录恰好在这之间被换成链接时仍可能删到目录外的同名文件（只有以同一用户运行的程序能这样做，而它本来就能删这些文件）。这个窗口没有测试：需要在两次系统调用之间注入换目录，现有测试手段做不到。
- `runOnce` 启动后任何异常都记为 `uncertain`，不会被当作“未发送”。
- `checkResource` 只拿到只读客户端；授权表只存与解析结果完全相同的规范 id，保存时重新检查一次。
