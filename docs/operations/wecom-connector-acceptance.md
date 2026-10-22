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

第三方 dayuan-lite（企业微信群摘要）在“按链接或 ID 授权”合入后接上，见下文「企业微信群（大渊）」。

### 工具

| 工具 | 读/写 | 资源参数 | 命令 | 主要参数与上限 |
| --- | --- | --- | --- | --- |
| `wecom_read_doc` | 读 | `page` | `doc contents get` | `format` text/markdown；正文截到 `CONNECTOR_BODY_CHARACTERS`；长正文的 `file_path` 经 `readOutputFile` 读取 |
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
3. ~~会议、日程、通讯录未接入~~：**已接入只读工具（2026-10-23）**，见下文「会议、日程与通讯录」。
4. ~~长正文读不到~~：**已收窄（R2-18，2026-10-23，只用假程序验证）**：CLI 对较长的文档或邮件正文返回 `file_path` 时，`wecom_read_doc` 与 `wecom_read_mail` 用框架的 `readOutputFile` 读它（见[合同 v2 · 读取程序写出的文件](../design/2026-10-22-connector-contract-v2.md#读取程序写出的文件r2-182026-10-23)）：只读状态目录下 `tmp/`（CLI 的 `TMPDIR`）里这次运行写出的普通文件、不超过 256 KiB，正文截到 `CONNECTOR_BODY_CHARACTERS`，读完即删除；状态目录里 CLI 自己的登录与配置即使刚被改写也不读、不删。文件不在 `tmp/` 里、是符号链接或有其他硬链接、过大、不是产生这个输出的那次运行写的，或读取途中消失，正文位置写“正文较长……但没有读到：原因”并标记截断，不给出路径。仍未确认：
   - 字段名：文档的 `file_path` 来自调研时的官方说明；邮件沿用同一个字段名，**没有官方依据**（本机 wecom-cli 二进制的字符串里有 `file_path`，只看了字符串，没有运行它）。
   - 写到哪里：CLI 的 `TMPDIR` 是状态目录下的 `tmp/`，但它实际把文件写在哪个目录**没有确认**；如果写在 `tmp/` 以外（包括状态目录的其他位置或工作目录），工具退回到可读的说明“不在这个连接器自己的目录里”，不会读到正文。真实验收时必须核对这一点，必要时再定参数（二进制里还能看到 `output_dir` 字样，用法未确认）。
   - 证据：`tests/connector-wecom.test.ts`（长文档读取、截断并删除；目录外的文件不读、原样保留且不泄露路径；长邮件正文）、`tests/connector-wecom-integration.test.ts`（经宿主与假模型读到文件正文，文件被删除）。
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

## 会议、日程与通讯录

日期：2026-10-23。**只用假程序验证，没有运行真实 wecom-cli。** 命令与字段只取官方技能文档（WecomTeam/wecom-cli 的 `wecomcli-meeting`、`wecomcli-calendar`、`wecomcli-contact`），见[调研](../research/2026-10-22-wecom-connector.md)。

- 合同新增 `account` 资源种类（参数名 `account`），见[合同 v2「账号类资源」](../design/2026-10-22-connector-contract-v2.md#账号类资源2026-10-23r2-18)。
- 企微连接的资源列表多三项，按助手分别勾选（独立审阅后由一项 `account:me` 拆开）：`account:meetings`“我的会议（含纪要与待办）”、`account:calendar`“我的日程”、`account:contacts`“通讯录（按姓名查人）”。每个工具在运行程序之前核对授权的是不是它那一项，不是就返回“…没有授权给当前助手”；授权了日程不能读会议或通讯录，授权了邮箱也不能读其中任何一项（测试覆盖）。

| 工具 | 授权项 | 命令 | 输入 | 返回与上限 |
| --- | --- | --- | --- | --- |
| `wecom_list_meetings` | `account:meetings` | `meeting list` | 开始 / 结束时间 | 我创建的与我参加的会议：主题、时间、地点、会议室、创建人、人数；最多 `CONNECTOR_LIST_LIMIT` 条，`limit` 20 |
| `wecom_get_meetings` | `account:meetings` | `meeting get` | `meeting_ids` ≤ `WECOM_DETAIL_IDS`（10） | 状态、地点、备注（≤ `WECOM_DESCRIPTION_CHARACTERS`）、参会人姓名（≤ `CONNECTOR_LIST_LIMIT`，另给总数）；`has_note_permission` 为真时才带智能纪要与待办；整个结果不超过 `WECOM_MEETING_RESULT_CHARACTERS`（20000），超出的会议不返回；不返回纪要链接与录制链接 |
| `wecom_list_schedules` | `account:calendar` | `calendar schedules list` | 开始 / 结束时间 | 主题、时间、全天、地点、创建人、参与人姓名；企业微信只返回前后 30 天 |
| `wecom_get_schedules` | `account:calendar` | `calendar schedules get` | `schedule_ids` ≤ 10 | 同上并带描述（≤ `WECOM_DESCRIPTION_CHARACTERS`） |
| `wecom_search_contacts` | `account:contacts` | `contact users search` | `keywords` 1–`WECOM_CONTACT_KEYWORDS`（3）个，纯英文的至少 2 个字母 | 最多 `WECOM_CONTACT_LIMIT`（10）人的姓名、英文名、职务、部门（≤ 5）；不传 `search_mode: "list"`，不返回邮箱与 userid；接口给出 `hint` 时标记截断 |

时间窗口：开始与结束都要给出、是存在的日期、结束晚于开始、跨度不超过 `WECOM_WINDOW_DAYS`（31）天，否则在运行程序前拒绝。任何字段被截断或会议被略去时结果都标记 `truncated`。所有名称、标题、时间等短字段截到 `WECOM_FIELD_CHARACTERS`；`meeting_id`、`schedule_id` 原样返回、不截断（要原样传回详情工具）。智能纪要每场最多 `WECOM_NOTE_LIMIT`（3）条，每条纪要与待办各截到 `WECOM_NOTE_CHARACTERS`（1000）字。会议转写原文（`meeting-original-get`）、日程搜索、闲忙与会议室查询没有接入；周期会议的单场（`sub_meeting_id`）在列表里返回，但详情工具只按 `meeting_id` 查询。

### 验证

| 命令 | 结果 |
| --- | --- |
| `vitest run tests/connector-wecom-account.test.ts`（23：三项分开列出、五个工具各自拒绝别的授权项且不运行程序、五种无效时间窗口、31 天整的窗口可用、会议备注裁剪与整体结果上限、日程描述裁剪标记截断、通讯录关键词个数与英文长度、id 原样返回、纪要条数与长度、字段裁剪与参会人上限） | 通过 |
| `vitest run tests/connector-wecom-integration.test.ts`（4：新增“只授权日程时，会议和通讯录被拒、日程可读，邮箱授权读不了任何一项”） | 通过 |
| `e2e-ia.mjs`、`e2e-sweep.mjs`（隔离宿主 4402） | 通过 |

截图在 `outputs/wecom-account-20261023/`：助手详情 → 工作应用 → 企业微信的选择框（列表里有会议、日程、通讯录三项，勾选日程）和保存后的授权行，1280 与 375。资源名由“会话、文档或邮箱”改为“内容”：原名放进按钮会变成“选择会话、文档、邮箱或账号”，在 1280 宽度下挤成两行。

1. 有没有两个控件去同一个地方：没有。企业微信一行一个“选择内容”。
2. 控件名字和它打开的东西是否一致：一致，“选择内容”打开的列表里有会话、邮箱、会议、日程、通讯录、文档，每项名字写明是什么。两处沿用的通用写法不完全贴切（另一分支在改，本分支不动 `BotConnectors.tsx`）：授权行显示 id（`account:calendar`）而不是名字；“可读写”按连接器是否有写入工具判断，这三项本身只读。
3. 同一屏是否有两套样式：没有，沿用通用选择框。

## 企业微信群（大渊）

日期：2026-10-23。第三方 [dayuan-lite](https://github.com/lighters/dayuan-lite)（与腾讯、企业微信、WorkBuddy 无隶属关系，接口不是公开承诺稳定的 API）。**没有真实账号；本机虽装有 `dayuan`，验收中没有运行它，全部证据来自假程序 `tests/fixtures/wecom/fake-dayuan.mjs`。**

| 项 | 值 |
| --- | --- |
| id | `wecom-dayuan` |
| 程序 | `dayuan serve`（stdio MCP；可在设置页填 `dayuan` 的完整路径） |
| 状态变量 | `DAYUAN_STATE_DIR` → `<数据目录>/connector-state/wecom-dayuan/` |
| 资源 | 群名原样作 id：大渊没有群 id，插件只有一类资源，所以不加 `chat:` 前缀 |
| 写入 | 无 |

### 授权：粘贴群名

- 大渊不能列出群，`listResources` 返回空列表（不运行程序）。选择框里输入准确的群名（占位“输入群名”，来自清单 `resource.pasteHint`），点“加入列表”。
- `checkResource` 用一次只读的群搜索（MCP `dayuan_read_start`，`operation: search_groups`，`query` 为群名，`limit` 1，等待 `DAYUAN_WAIT_SECONDS`）判断能不能找到：完成的摘要里必须出现这个群名，且没有“没有找到 / 未能找到 / 没能找到 / 找不到 / 查无 / 不存在 / 没有匹配 / 暂无 / 0 个 / 没有权限 / 无权 / 不在 / not found / no group”等说法，才返回这个群名（测试覆盖 11 种不同写法的“没找到”和 3 种“找到了”）；否则给出可读原因“大渊没有找到这个群：请填写准确的群名（找没找到是按大渊的搜索摘要判断的）”，不回显输入。设置页的说明也写明：判断依据是大渊的搜索摘要，名字相近的群也可能被当成这个群。
- request_id 按“群名 + 当天日期”固定（`grp-<哈希>-<YYYYMMDD>`）：保存授权时框架再检查一次，续的是同一个远端搜索，不会重复提交；搜索还没完成时返回可读的“请过半分钟再点一次”，而不是拒绝。
- 链接（`http(s):`）、空名、超过 `DAYUAN_TEXT_CHARACTERS` 字或带控制字符的输入不运行程序，直接“访问不到”。
- 检查编号里的日期按上海时间（Asia/Shanghai）算，不按 UTC。
- dayuan-lite 的 `search_groups` 结果只有整理后的文字（`text`），源码里没有结构化的候选群字段（`normalize()` 只取 `artifacts`/`history` 的文字），所以只能按文字判断。
- **这是大渊能给的最好判断，不是严格证明（剩余风险）**：摘要是远端生成的文字，用了词表之外的说法表示“没找到”、又复述了群名时会被误判为找到；同名或名字互相包含的群（例如“项目讨论群”与“项目讨论群（二期）”）无法从摘要里可靠区分，所以没有做“歧义 → 要求填 id”（大渊没有 id 可填）；读取时由大渊自己解析群名，它的说明是“同名或歧义返回候选”，候选会出现在返回的摘要里。

### 工具

| 工具 | 读/写 | MCP 调用 | 说明 |
| --- | --- | --- | --- |
| `dayuan_read_chat` | 读 | `dayuan_read_start`（`read_chat`） | `since`/`until` 成对带时区，`limit` ≤ `CONNECTOR_LIST_LIMIT` |
| `dayuan_chat_result` | 读 | `dayuan_read_result` | 只接受带本群哈希前缀的 request_id |

**没有群内关键词搜索**（独立审阅后去掉）：dayuan 的 `search_messages` 把一段自由文字交给 WorkBuddy 云端的远端代理，由它自己解析群，注入的内容可能让它读到助手没被授权的群。等结果能绑定到已授权的群时再加回（待办 R2-18）。两个保留的工具唯一的输入是已授权的群名。

**数据去向**：设置页说明写明“群名和群消息会发送到 WorkBuddy 云端，由它生成摘要”（与联网搜索里 Exa 的说明同一做法）。

说明与结果都写明“远端摘要，不保证逐字原文”；结果带 `verbatim: false` 和固定的限制说明，不转发上游自带的文字；错误只给经过 `^[A-Z0-9_]{1,80}$` 校验的错误码。

### 验证

| 命令 | 结果 |
| --- | --- |
| `vitest run tests/connector-wecom-dayuan.test.ts`（29：含 11 种“没找到”与 3 种“找到”的写法、上海日期、只有两个读工具、设置说明写明数据去向） | 通过 |
| `vitest run tests/connector-ui.test.ts`（14：只读连接器写“可读取”、空列表不提令牌、占位文字取自连接器、列表外的已授权项排在最前且位置不变、检查后显示找到的标题） | 通过 |
| `vitest run tests/connector-wecom-dayuan-integration.test.ts`（2：未登录安装被拒并给出扫码命令；粘贴群名检查、找不到的群被拒、保存授权、模型读取得到摘要） | 通过 |
| `vitest run tests/connector-*.test.ts`、navigation、instruction-truth（21 个文件） | 通过 |
| `tsc --noEmit`、`pnpm check --style-only`、构建 | 通过 |
| `e2e-ia.mjs`、`e2e-sweep.mjs`（隔离宿主 4402，`DAILYBOT_E2E_BASE`） | 通过（ia `ok: true`，sweep 无横向滚动、无过小文字、无控制台错误） |

截图在 `outputs/wecom-dayuan-20261023/`：设置里的连接行、助手详情 → 工作应用 → 选择群（空列表、找不到时的原因、加入后勾选、保存后的授权行），1280 与 375（375 在 1280 之后拍，所以它的“空列表”图里已有勾选的已授权群）。

选择框的三处通用文案对所有连接器一起改了（`web/src/BotConnectors.tsx`，目录项沿用 main 的 `writable`，新增 `pastable`、`pasteHint`）：空列表写“列表里没有可选的{资源名}”，能填写加入的连接器再加“，可以在下面填写后加入”；占位文字取清单的 `resource.pasteHint`（默认“粘贴链接或 ID”）；授权行只在有写入工具时写“可读写”，否则“可读取”。另修了一处：通过粘贴加入、列表里列不出的已授权项以前不显示，没法取消勾选，现在按授权顺序排在列表最前面，位置固定；授权表只存 id，所以先显示 id（大渊的 id 就是群名），在这个选择框里再检查一次后显示检查找到的标题。

1. 有没有两个控件去同一个地方：没有。设置一行一个“连接 / 断开 / 重新填写”，助手详情一行一个“选择群”。
2. 控件名字和它打开的东西是否一致：一致。“选择群”打开群的选择框；空列表写“列表里没有可选的群，可以在下面填写后加入”，输入框写“输入群名”，授权行写“可读取 1 个群：项目讨论群”。
3. 同一屏是否有两套样式：没有，沿用通用选择框。

### 已知限制

- 扫码登录仍要在终端完成：`DAYUAN_STATE_DIR="<数据目录>/connector-state/wecom-dayuan" dayuan login --open --wait 300`（待办 R2-18）。
- `verify` 只读本地 `dayuan_status`（有没有保存的登录），不代表远端仍接受；远端失效会在检查或读取时报“需要重新连接”。
- Pi 重放读工具会用新的随机 request_id 再提交一次只读查询（多一次远端请求，不写入）。
