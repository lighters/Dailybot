# 企业微信连接器调研（C2）

日期：2026-10-22 · 对应夜间计划 C2 · 合同见 [连接器合同 v2](../design/2026-10-22-connector-contract-v2.md)

标注：**官方说明**＝企业微信团队仓库或 npm 包里写明；**推断**＝从源码或第三方材料推出，未经官方文档确认；**未确认**＝没有找到依据。今晚没有任何真实账号，下面没有一条经过联机验证。

## 1. 官方企业微信 CLI（wecom-cli）

来源：npm 包 `@wecom/cli`（描述 “The official CLI for WeCom”，1.3.4，2026-09-24）、GitHub [WecomTeam/wecom-cli](https://github.com/WecomTeam/wecom-cli) 的 README、`docs/cli-reference.md` 与 `skills/` 下各业务技能。

| 项 | 结论 | 标注 |
| --- | --- | --- |
| 安装 | `npm install -g @wecom/cli`，需要 Node.js ≥ 18；命令名 `wecom-cli`（`bin/wecom.js`，Node 启动平台二进制） | 官方说明 |
| 授权方式 | `wecom-cli auth init`：默认扫码绑定一个“智能机器人”，扫码等待最长 5 分钟；`--noninteractive` 非交互扫码，`--manual` 手填 Bot ID/Secret | 官方说明 |
| 非交互扫码 | `auth init` 的 `--noninteractive`（跳过选择直接扫码）、`--no-browser`（不自动开浏览器）、`--output-qrcode <PATH>`（二维码输出为 PNG，相对路径按当前目录）；没有 TTY 时自动走扫码。退出码只有通用的 0/1/2，扫码过程的输出未写明 | 官方说明（`docs/cli-reference.md`，2026-10-22 补查；本机 1.3.4 二进制里也有这三个参数名） |
| 授权状态 | `wecom-cli auth show --status` 只输出 `authorized` / `unauthorized` | 官方说明 |
| 凭据位置 | 配置目录默认 `~/.config/wecom`，可用 `WECOM_CLI_CONFIG_DIR` 覆盖；`credentials.enc`（AES-256-GCM），密钥在系统 keyring 或 `<config_dir>/.encryption_key` | 官方说明 |
| keyring 是否按目录隔离 | keyring 用户名取配置目录路径的 SHA-256，所以不同目录互不覆盖 | 推断（`auth/crypto/keystore.rs`） |
| 命令模型 | `wecom-cli <service> [resource...] <method> --json '<body>'`；服务目录在线下发（缓存 60 秒） | 官方说明 |
| 输出与错误 | stdout 为 JSON；退出码 0 成功、1 运行时错误、2 用法错误；错误为 `{ error: { type, code, message } }`，CLI 自身码 893000–893999，后台 errcode 原样透传；日志走 stderr | 官方说明 |
| 令牌失效码 | 853004（`WECOM_CLI_ACCESS_TOKEN` 说明里出现）；853005 | 853004 官方说明，853005 未确认（只见于 dayuan-lite 源码） |
| 853004 时的行为 | 用已保存的机器人凭据静默换令牌并重放原请求一次；刷新失败或重放仍失败才返回 853004 | 推断（`transport/backend.rs`、`auth/session.rs`） |
| `AuthError` | 893201，没有令牌时在发出请求之前报错 | 推断（`error.rs`、`transport/backend.rs`） |
| 身份 | `wecom-cli identity whoami` 返回机器人或授权人身份；返回字段 | 命令官方说明，字段未确认 |
| 会话列表 | `message aibot sessions list` → `sessions[].chat_id / chat_name / chat_type / last_msg_time`，只含机器人最近有往来的会话 | 官方说明 |
| 发消息（写） | `message aibot send --json {chat_id, msg_type:"markdown", markdown:{content}}`，content ≤ 20480 字节；chat_id 必须取自本次 sessions list | 官方说明 |
| 读已发消息 | 没有找到读取会话消息或已发消息的命令 | 未确认（视为没有） |
| 文档正文 | `doc contents get --json {docid, content_type: text/markdown/ooxml}`；较长正文写到本机文件并返回 `file_path` | 官方说明 |
| 文档搜索 | `doc search --json {keywords, limit}` | 官方说明（cli-reference 示例） |
| 最近文件 | `disk files list --json {limit, cursor}` → `files[].docid / type / file_name / doc_url`，游标分页 | 官方说明 |
| 表格 | `sheet workbook get`（子表清单）、`sheet cells get --json {docid, sheet, range, csv}`，单次最多 8000 格 | 命令官方说明；workbook get 的返回字段未确认 |
| 邮件 | `mail search`（条件至少一个，`YYYY-MM-DD HH:mm:ss`）、`mail get --json {mail_ids}`，单封失败在 `mail_list[].errcode` | 官方说明 |
| 会议 / 日程 / 通讯录 | `meeting …`、`calendar …`、`contact …` 都有官方技能文档 | 官方说明（本次未接入，见第 3 节） |

## 2. dayuan-lite

来源：[lighters/dayuan-lite](https://github.com/lighters/dayuan-lite) README 与 `dayuan.py`（只读阅读，未安装、未运行授权）。它是第三方项目，README 写明与腾讯、企业微信、WorkBuddy 无隶属关系，所用接口不是承诺稳定的公开 API。

| 项 | 结论 | 标注 |
| --- | --- | --- |
| 运行 | Python 3.9+ 标准库；`pipx install git+https://github.com/lighters/dayuan-lite.git` 得到 `dayuan` 命令 | 项目说明 |
| 授权 | `dayuan login --open --wait 300`：浏览器企业微信扫码，经 WorkBuddy 云端轮询取票，最长等 5 分钟；之后按需自动续期 | 项目说明 |
| 状态目录 | `--state-dir` > `DAYUAN_STATE_DIR` > `~/.config/dayuan-lite` | 项目说明 |
| MCP | `dayuan serve`（stdio）；工具 `dayuan_status`、`dayuan_read_start`、`dayuan_read_result`、`dayuan_wecom_read` | 源码 |
| 查询 | `operation` 为 `search_groups`（按关键词找群）、`read_chat`（读指定群）、`search_messages`（群内搜关键词）；`chat`/`query` ≤ 200 字，`limit` 1–50，`since`/`until` 成对且带时区 | 源码 |
| 异步 | 先提交（`request_id` 必须稳定，`[A-Za-z0-9_-]{8,80}`），再按同一 ID 取结果；`wait_seconds` ≤ 30；`outcome_unknown` 不能换号重发 | 源码 |
| 结果 | 远端大渊生成的文字摘要（`evidence: agent_generated`、`raw_messages_verified: false`），不是原始聊天记录，不保证逐字、条数或完整性 | 项目说明 |
| 错误 | `isError` 结果里只有一个错误码（如 `AUTH_REQUIRED`、`LOGIN_REQUIRED*`、`AUTH_BUSY`、`INVALID_TIME_RANGE`） | 源码 |
| 群列表 | 没有“列出全部群”；`search_groups` 必须给关键词，返回的也是摘要文字，不是结构化的群 ID 列表 | 源码 |
| 写入 | 只有查询模板；不提供发送 | 项目说明 |

## 3. 与合同 v2 的差距

1. **扫码登录是长时间交互**：两种通道都要在终端里等最多 5 分钟扫码。已由 R2-18 的扫码登录会话补上（企微 CLI 已接入，见[扫码登录验收](../operations/2026-10-22-qr-login-acceptance.md)）；dayuan-lite 的 `dayuan login` 在上表里只见 `--open`（开浏览器）与 `--wait`，未确认有写二维码文件的参数，合入时需另查并定 `qrArgs`。
2. **dayuan 不能列出群**：`listResources` 无法实现，而授权检查要求资源出现在列表里，所以大渊的群现在不能授权给助手；因此今晚只上线官方 CLI 连接器，大渊插件留在分支 `worktree-agent-a871c8a1918b0f433`，等按名称授权。
3. **账号级数据没有对应的资源种类**：会议、日程、通讯录不属于某个群、文档或邮箱；合同只有 `repository | chat | page | mailbox`。
4. **长正文落盘**：wecom-cli 把较长的文档或邮件正文写成本机文件，插件只拿得到进程输出，读不到文件。已由框架的 `readOutputFile` 补上（R2-18，2026-10-23，只读状态目录下 `tmp/` 里这次运行写出的文件）；CLI 实际写文件的目录与邮件的字段名仍待真实验收。

这些差距作为已知限制写在[验收记录](../operations/wecom-connector-acceptance.md#已知限制已进待办)。
