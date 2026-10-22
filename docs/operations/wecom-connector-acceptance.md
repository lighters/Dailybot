# 企业微信连接器验收记录（C2）

日期：2026-10-22 · 调研：[2026-10-22-wecom-connector.md](../research/2026-10-22-wecom-connector.md) · 合同：[连接器合同 v2](../design/2026-10-22-connector-contract-v2.md)

**今晚没有任何真实企业微信账号或机器人。** 下面所有通过的检查都用假程序（`tests/fixtures/wecom/fake-wecom-cli.mjs`）完成，不能当作真实企业微信可用的证据。本机虽然装有 `wecom-cli`，验收中没有运行它。

## 交付范围

一个本机程序连接器：官方企业微信 CLI。框架以 `transport: 'process'` 启动它，`shell: false`，环境只有 PATH、LANG、HOME 与 `WECOM_CLI_CONFIG_DIR`，后两者都指向 `<数据目录>/connector-state/wecom/`，所以它不会用到用户在别处已有的 `~/.config/wecom` 登录。

| 项 | 值 |
| --- | --- |
| id | `wecom` |
| 程序 | `wecom-cli`（可在设置页填写完整路径） |
| 资源 | `chat:<chat_id>`（机器人最近的会话）、`page:<docid>`（最近查看的在线文档/表格）、`mailbox:me` |

第三方 dayuan-lite（企业微信群摘要）也做了插件，但它不能列出群，现在的授权流程无法把群授权给助手，上线只会是一个用不了的连接按钮，所以留在分支 `worktree-agent-a871c8a1918b0f433`（提交 2d4cb09），等“按名称授权”到位再合入。

### 工具

| 工具 | 读/写 | 资源参数 | 命令 | 主要参数与上限 |
| --- | --- | --- | --- | --- |
| `wecom_read_doc` | 读 | `page` | `doc contents get` | `format` text/markdown；正文截到 `CONNECTOR_BODY_CHARACTERS` |
| `wecom_read_sheet` | 读 | `page` | 无 `sheet`：`sheet workbook get`；有：`sheet cells get`（csv） | `range` 必须是大写 A1 区域 |
| `wecom_search_mail` | 读 | `mailbox` | `mail search` | 关键词 ≤ `WECOM_KEYWORD_LIMIT`，条件至少一个，`limit` ≤ `CONNECTOR_LIST_LIMIT` |
| `wecom_read_mail` | 读 | `mailbox` | `mail get` | `mail_ids` ≤ `WECOM_MAIL_READ_LIMIT`；逐封检查 errcode |
| `wecom_send_message` | 写（确认卡） | `chat` | 先 `message aibot sessions list` 重新找到会话，再 `runOnce` 执行 `message aibot send`（markdown） | `text` ≤ `CONNECTOR_BODY_CHARACTERS` |

### 写入语义

- 只经确认卡；`send` 先读一次会话列表，会话已不在列表 → 明确失败、不发送。
- 发送用 `runOnce`。明确未发送只有三种：用法错误（退出码 2，本地校验即拒绝）、`AuthError`（893201，没有可发送的令牌，请求前就失败）、853004。
- 853004 的依据：CLI 源码 `transport/backend.rs` 捕获 853004 后用已保存的机器人凭据静默换令牌并把原请求重放一次；刷新失败或重放仍是 853004 才返回，所以它表示请求被拒、登录已失效（标记需要重新连接）。853005 没有官方说明，按未知码处理。
- 其余一律 `uncertain`：程序启动后超时、被杀、输出不可读、CLI 自身错误码（893xxx）、-1（系统繁忙）以及任何其他后台 errcode——企业微信没有公布“保证未执行”的错误码清单。读取时，-1 为暂时不可用，其他后台 errcode 为可读的明确拒绝。
- 企业微信没有读回已发消息的命令，`reconcile` 恒返回 `undefined`：不确定的发送一直保持“结果不确定”，由用户在企业微信里核对，绝不重发。因此也不往消息里加 marker（加了也只会变成会话里可见的杂字）。

## 验证

| 命令 | 结果 |
| --- | --- |
| `vitest run tests/connector-wecom.test.ts`（23：含发送结果判定表、以 `-` 开头的文字与 id 只出现在 `--json` 值里、名称/标题/子表裁剪与邮件条数上限） | 通过 |
| `vitest run tests/connector-wecom-integration.test.ts`（2：未授权安装被拒且不保存；授权文档读取、页面 id 被发送工具拒绝、确认卡发送只发一次、没有消息 id 的回执被记为成功） | 通过 |
| 相关连接器测试（process、process-integration、service、service-v2、ui、integration、github、gitee、notion） | 通过 |
| `tsc --noEmit`、`pnpm check --style-only` | 通过 |

未运行完整 `pnpm test` / `pnpm check`（夜间分工约定）。

### 界面（隔离宿主，端口 4402，假程序）

截图在 `outputs/wecom-connector-20261022/`：连接表单与“需要授权”状态，1280 与 375 两个宽度（1920 未拍，表单与 1280 同一布局）。

1. 有没有两个控件去同一个地方：没有。连接器一行一个“连接”。
2. 控件名字和它打开的东西是否一致：一致；通用文案已在 main（6966e6d）改为不限于令牌和仓库的说法，截图按该版本重拍。
3. 同一屏是否有两套样式：没有，沿用通用表单。

## 已知限制（已进待办）

1. ~~扫码登录要在终端完成~~：**已在设置页完成（R2-18，2026-10-22）**，见[扫码登录验收](2026-10-22-qr-login-acceptance.md)。连接表单里点“扫码登录”，宿主运行 `wecom-cli auth init --noninteractive --no-browser --output-qrcode <状态目录>/login-qr.png`，表单显示二维码，扫码后自动验证并保存；只用假程序验证过，真实 CLI 的二维码与退出行为仍待用户验收。
2. ~~提示里看不到真实状态目录~~：**已完成**：本机打开的设置页写出真实状态目录和等价的终端命令（局域网设备看不到路径）。
3. **会议、日程、通讯录未接入**：它们是账号级数据，合同没有对应的资源种类（例如 `account:me`）；命令已在调研中确认，种类到位后可直接补工具。
4. **长正文读不到**：CLI 对较长的文档或邮件正文返回本机文件路径，插件读不到文件，工具返回“正文较长，读不到”并标记截断。
5. **确认卡上的目标是 `chat:<chat_id>`，不是会话名**：`preview` 只拿到工具参数，不能联网，而模型自报的会话名不可信。要显示会话名，需要框架用授权时保存的资源名称渲染确认卡。
6. 首次安装失败时删除状态目录的问题已在 main 修复（99449cf：只删除本次安装新建的目录）。

## 用户要完成真实验收需提供

- 企业微信账号，以及在设置页“扫码登录”（或终端 `wecom-cli auth init`）扫码绑定的智能机器人；首次真实验收顺带核对：`--output-qrcode` 写出的 PNG 能被手机扫出、扫码成功后 CLI 以 0 退出、超时或拒绝时以非 0 退出（机器人要和目标会话有过往来，才会出现在会话列表里）。
- 本机 `wecom-cli` ≥ 1.3.4 与 Node.js ≥ 18 在 Dailybot 宿主的 PATH 上（或在设置页填完整路径；`#!/usr/bin/env node` 仍需 PATH 里有 node）。
- 一个可以接收测试消息的会话、一篇在线文档、一张在线表格、几封邮件，用作小范围验收；验收时核对 `identity whoami` 的真实字段、`sheet workbook get` 的返回字段、发送成功的返回体（是否有 msgid）。

## 独立审阅要点

- HOME 与 `WECOM_CLI_CONFIG_DIR` 指向 Dailybot 自己的目录，不读用户已有的 `~/.config/wecom`（不是文件系统沙箱，程序按绝对路径仍能读文件）。
- CLI 的错误正文不转给模型，只给错误码。
- 写入不重发；不确定的结果不会被核对成“未发送”；会话列表在发送前重新读取，不信任记住的 chat_id。
- 写入只把用法错误、`AuthError` 与 853004 当作明确未发送，其余后台 errcode（含 -1）都是结果不确定（独立审阅后收紧）。
- 名称、标题、子表字段裁剪到 `WECOM_FIELD_CHARACTERS`，邮件一次最多 `WECOM_MAIL_READ_LIMIT` 封，子表最多 `CONNECTOR_LIST_LIMIT` 个且只保留 `sheet_id`/`title`/`range`。
