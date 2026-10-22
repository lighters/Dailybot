# IMAP 邮箱连接器调研（C4）

日期：2026-10-22 · 对应夜间计划 C4 · 合同见 [连接器合同 v2](../design/2026-10-22-connector-contract-v2.md)

标记：**官方说明** = 读过服务商自己的页面；**推断** = 由协议标准或常见实现推出、未在该服务商上实测；**未确认** = 只有第三方资料，官方页面今晚没有读到。

## 各邮箱的连接参数

| 邮箱 | IMAP 服务器 | 端口 | 密码 | 依据 |
| --- | --- | --- | --- | --- |
| Gmail | imap.gmail.com | 993，SSL | 应用专用密码（16 位），需先开启两步验证 | **官方说明**：[Gmail IMAP/SMTP](https://developers.google.com/workspace/gmail/imap/imap-smtp) 写明 imap.gmail.com:993、必须 SSL；[应用专用密码](https://support.google.com/accounts/answer/185833) 写明需两步验证，在 myaccount.google.com/apppasswords 创建，改 Google 密码后会被撤销，工作/学校账号、只用安全密钥或开了高级保护时没有这个选项。Google 同时说明应用专用密码“不推荐”，优先用“使用 Google 账号登录”（OAuth，合同 v2 不做）。 |
| QQ 邮箱 | imap.qq.com | 993，SSL | 授权码（16 位），在网页版 设置 → 账号与安全 → 安全设置 开启 IMAP/SMTP 服务后生成，可能需短信验证；改 QQ 密码后已有授权码失效 | **未确认**：QQ 官方帮助页（service.mail.qq.com）今晚只读到标题，参数来自第三方客户端文档（BlueMail、Postbox 等）且彼此一致 |
| 163 邮箱 | imap.163.com | 993，SSL | 授权码（客户端授权密码），在网页版 设置 → POP3/SMTP/IMAP 开启服务后“新增授权密码”，只显示一次 | **未确认**：help.mail.163.com 今晚无法读取，来自第三方资料 |
| 腾讯企业邮箱 | imap.exmail.qq.com | 993，SSL | 开启安全登录后用“客户端专用密码” | **未确认**：官方帮助页无法访问，仅为常见配置 |
| 其他企业邮箱（阿里、Coremail、Exchange 开 IMAP 等） | 由管理员提供 | 通常 993 | 多数要求客户端专用密码；管理员可能整体关闭 IMAP | **推断** |

## 协议与实现要点

- **只读**：选文件夹用 `EXAMINE`（RFC 3501 §6.3.2，只读打开，不改 `\Recent`），取正文用 `BODY.PEEK[...]`（不设 `\Seen`）。插件不发 SELECT、STORE、COPY、EXPUNGE、APPEND。——标准，测试断言。
- **文件夹名**：服务器用修改版 UTF-7（RFC 3501 §5.1.3），例如 163/QQ 的“已发送”是 `&XfJT0ZAB-`。插件把它解码后作为资源 id 给用户和模型看，发命令时再编码回去；解码后编不回原样的名字（非规范编码）不列出。——标准，测试覆盖 RFC 例子。
- **搜索**：模型给的发件人、主题文字一律用 literal 发送；日期只接受 `YYYY-MM-DD` 并由数字重新拼成 `22-Oct-2026`；只有文字含非 ASCII 时才带 `CHARSET UTF-8`。——**推断**：部分服务器对 `CHARSET UTF-8` 回 `NO [BADCHARSET]`；Gmail、Dovecot 支持 UTF-8 搜索，QQ/163 对中文搜索的支持今晚无法实测（**未确认**）。
- **正文**：先取 `BODYSTRUCTURE`，只下载要显示的那一部分（第一个非附件 text/plain，没有时用 text/html 转文字），并用部分读取 `<0.262144>` 限制在 256 KiB，附件只列名字不下载。
- **编码**：base64、quoted-printable、7bit/8bit；字符集交给 Node 的 `TextDecoder`（完整 ICU），GBK/GB2312/GB18030、Big5、ISO-2022-JP 等都能读，不需要新依赖。头部按 RFC 2047 解码；没有声明字符集的 8 位头部先按 UTF-8，不合法时按 GB18030。
- **163 的 ID 命令**：第三方资料称 163 会拒绝不发送 RFC 2971 `ID` 命令的客户端（“Unsafe Login”）。——**未确认**；若真实验收遇到，需要合同允许在 LOGIN 后发 `ID`（插件现在就能通过 `command` 发，但发送哪些字段需要先定）。

## 有意不做

- 不发信（SMTP），不做 OAuth（Gmail XOAUTH2）。
- 不解码 RFC 2231 分段的附件名（`filename*0*=`），这时显示“未命名附件”。
- 不打开附带的邮件（message/rfc822），按附件列出。
