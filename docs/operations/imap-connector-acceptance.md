# IMAP 邮箱连接器验收（C4）

日期：2026-10-22 · 插件 `src/connectors/plugins/imap/` · 调研 [2026-10-22-imap-connector](../research/2026-10-22-imap-connector.md) · 合同 [v2](../design/2026-10-22-connector-contract-v2.md)

## 范围

只读。连接方式是合同 v2 的 `transport: 'imap'`：隐式 TLS（993）、校验证书、TLS ≥ 1.2；主机、端口、账号存为安装设置，授权码/应用专用密码是唯一的敏感字段，进凭据文件，插件代码拿不到。

| 项 | 内容 |
| --- | --- |
| 资源 | `mailbox`（邮箱文件夹），只有一类，id 就是文件夹名（修改版 UTF-7 已解码，例如 `INBOX`、`已发送`）；`LIST "" "*"` 列出，跳过 `\Noselect` |
| 工具 `mail_search_messages` | 参数 `mailbox`、`from?`、`subject?`（≤200 字）、`since?`（YYYY-MM-DD）、`unseen?`、`limit?`（1–30，默认 10）；返回 uid、发件人、收件人、抄送、主题、日期、是否未读、大小，从新到旧；超出 limit 时 `truncated` |
| 工具 `mail_read_message` | 参数 `mailbox`、`uid`；返回头部、附件名（不下载）与正文文字（≤4000 字，纯文本优先，HTML 转文字），被截断时 `truncated` |
| 写入 | 无（`writeTools: []`，合同在类型上禁止） |

## 已验证（全部用假服务器，没有真实账号）

今晚没有任何真实邮箱凭据，下面全是合成数据：`tests/fixtures/imap/fake-mail-server.ts`（脚本化的 IMAP 服务器，记录收到的每条命令和 literal）+ `tests/fixtures/imap/messages.ts`。

`tests/connector-imap-plugin.test.ts`（19 项，经 `ConnectorService` 端到端走框架的 IMAP 会话）：

- 修改版 UTF-7 编解码（RFC 3501 示例、`&-`）、RFC 2047 的 GB2312/UTF-8 B/Q、base64/QP/未知字符集回退、HTML 转文字、响应解析（literal、嵌套、带空格的 section、含不配对引号的状态行）、超深嵌套被拒。
- 文件夹列表显示可读名，`\Noselect` 不列出；授权只接受能列出的文件夹。
- 搜索：恶意主题 `x" ALL\r\nD99 DELETE INBOX` 只作为 literal 发送，服务器从未收到 DELETE；只用 EXAMINE，从未出现 SELECT/STORE/COPY/EXPUNGE/APPEND/DELETE；摘要只取头部字段，不取正文；from/subject/unseen/since 组合的命令形状；ASCII 文字不带 CHARSET；非法日期（2026-02-30）在发送前被拒。
- 读取：multipart/mixed 里 GBK 的 text/plain 被选中并解码，附件名 `周报.pdf` 解出；只部分读取 `BODY.PEEK[1.1]<0.262144>`；QP 正文；带引号的文件夹名正确转义；只有 HTML 的邮件去掉 script/style 并按 4000 字截断；不存在的 uid 返回“没有这封邮件”。
- 独立审阅后补充（`8cfb181`）：256 KiB 的恶意 HTML（大量 `<`、`<script`、`<style`、`&#`、空格等）、`&` 串的文件夹名与编码字头部各自在 200 ms 内处理完（修复前 HTML 需要数十秒，会卡住宿主的事件循环）；`<header>` 不被当作 `<head>` 删除；响应里多余的 `]` 或跨行的 `[` 被判为无法识别；服务器回 `BODY[1.1]`（不带 `<0>`）也能取到正文；超长附件名按 300 字截断；名为 `a"b\c` 的文件夹正确转义；字符串参数都有长度上限；工具说明写明邮件内容是数据、不是指令。
- 账号显示：连接后显示框架给出的 `<账号> · <服务器>`（main `908ed33`），换另一个邮箱账号重新连接会清除旧授权。

相关回归：`connector-imap`、`connector-service(-v2)`、`connector-ui`、`connector-integration`、`connector-github/gitee`、`connector-write-recovery`、`connector-process-integration`、`morning-report-scenario`、`bot-capabilities`、`http`、`navigation`、`instruction-truth` 通过；`pnpm typecheck`、`pnpm check --style-only` 通过。

## 界面

设置 → 连接由通用表单渲染，未改共享前端文件。隔离宿主（临时数据目录，端口 4404，Faux）上的截图：`outputs/imap-connector-20261022/imap-connect-{1280,375}.png`（整张表单与说明文字）。看过后的三个问题：

1. 有没有两个控件去同一个地方：没有，新增的只有这一行“邮箱（IMAP）”和它自己的“连接”。
2. 控件名字与打开的东西是否一致：“连接”打开该连接器的表单，一致；但表单底部通用链接写“去创建令牌”，对邮箱应是“生成授权码/应用专用密码”，且只能指向一个网址（现在指向 Google 应用专用密码页）——见下方“待协调”。
3. 同一屏上有没有两套样式：没有，与 GitHub/Gitee 同一套表单样式。

## 真实验收需要用户提供

1. 一个邮箱（建议 QQ 或 163 各一个，Gmail 可选）及其**授权码 / 应用专用密码**（不是网页登录密码），由用户本人在设置 → 连接里填写。
2. 至少一封含中文主题的未读邮件、一封带附件的邮件、一个中文名文件夹（如“已发送”）。
3. 验收步骤：连接 → 助手详情授权 INBOX → 聊天里“帮我看看今天收件箱有哪些未读邮件” → “读第一封”；在网页邮箱确认这些邮件仍是未读。
4. 停止条件：登录被拒（授权码错误）一次即停，不重试；163 若报 Unsafe Login，记录并交协调者（可能需要发送 `ID` 命令）。

## 已知限制

- 不发信、不做 OAuth；Gmail 官方更推荐 OAuth。
- 附件名的 RFC 2231 分段编码不解码（显示“未命名附件”）；附带的邮件按附件列出不打开。

## 待协调（框架/共享界面，C4 未改）

- 通用表单没有默认值：端口要用户自己填 993（占位符提示）。
- 通用文案按令牌/仓库写：“去创建令牌”“更换令牌”“令牌已失效”“选择它能读写哪些仓库”“助手要新建 issue 或评论时…”，以及 `tools.ts` 的未授权提示“这个仓库没有授权给当前助手”。
