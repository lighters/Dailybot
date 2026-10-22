# 2026-10-22 夜间迭代计划（22:00–06:00）

> 执行结果（2026-10-23 凌晨）：A、B、C0–C4、E 已合入并随 v0.20261023.0 发布；D 的调研与设计已合入，实现留在 `feat/group-chat` 等用户选方向。见[迭代概要](../iterations/2026-10-22.md)。

来源：用户 2026-10-22 傍晚提出的 6 项。协调者负责合同、集成、合入和发布；每项由子代理在自己的工作树里做，只改分配给它的文件。真实模型与真实外部账号只在用户授权和填写凭据后使用；今晚默认 Faux 加注入的 HTTP。

## 现状（开工前核对过）

| # | 事项 | 现状 |
|---|---|---|
| 1 | 键盘快捷键（⌘B 收起侧边栏） | 只有 ⌘F（`web/src/App.tsx:697`）和 Electron 菜单的设置快捷键；没有统一的快捷键表 |
| 2 | DeepSeek Search & Fetch | DeepSeek 2026-10-17 上线 `POST /v1/tools/search`、`/v1/tools/fetch`，与模型 API 同一个 Bearer 密钥；11-01 起按成功请求计费（二手资料称 RMB 5 / 1000 次、5 QPS，需对照官方文档）。现有搜索链：用户密钥（Tavily/Brave）→ MiniMax → 智谱 → Exa |
| 3 | 企业微信、飞书、Notion、邮件（IMAP）插件（读取 + 确认卡发送；IMAP 只读） | 连接器框架只有 GitHub/Gitee：`contract.ts` 只支持静态令牌、资源类型只有 `repository`、只走 HTTP。飞书/企业微信要用 app secret 换短期令牌，IMAP 不是 HTTP，Notion 的资源是页面/数据库，**合同要先扩展** |
| 4 | 助手右键菜单 | 已在 `feat/avatar-menu` 做完（右键菜单、编辑助手合并、e2e 与验收记录），没合入，落后 main 51 个提交 |
| 5 | 计划可以删除 | 接口与按钮都有，但只在“编辑计划”页最下面的“删除这个例行任务”；计划列表、计划结果里找不到 |
| 6 | 助手群聊 | 没有；需要先用 REA 看 Grok Bot 的做法 |
| 7 | R1-13 资料历史版本缺失不回退（用户 19:30 追加） | 已确认的缺陷：`src/tools/library-tools.ts` 第 56–61、121–126 行在版本记录缺失时读当前内容却标旧版本号；合同与测试要求见 [backlog R1-13](roadmap-backlog.md#r1-13--p0--无依赖--资料历史版本缺失时不回退当前内容) |

## 安排

AGENTS.md 要求“避免一次铺开多个 Connector”。用户今晚明确要 4 个，所以先冻结合同，再并行，每个插件先只读、写入走现有确认卡。

| 子代理 | 范围（今晚完成的标准） | 文件归属 | 依赖 |
|---|---|---|---|
| **A · 界面小项**（顺序做，同一工作树） | ① 把 `feat/avatar-menu` 合上最新 main、重跑 e2e、三宽度截图、独立 UI 审阅后合入；② 计划删除：计划行加“删除”（带确认、说明已运行的结果保留），右键菜单/计划结果按入口清单决定是否加入口；③ 快捷键：⌘B 收起/展开侧边栏，参照 Grok Bot 定一张表（⌘N 新建助手、⌘, 设置、⌘K/⌘F 搜索等），网页与 Electron 菜单一致，输入法组合输入时不触发，Design.md 写入快捷键表 | `web/src/App.tsx`、`Sidebar.tsx`、`RailMenu.tsx`、`BotDetails.tsx`、`desktop/electron/src/tray.ts`/菜单、Design.md 入口清单 | 无 |
| **B · DeepSeek 搜索与读取** | DeepSeek 作为“你填写的密钥”的第三个搜索服务（设置 → 联网搜索），搜索链里排在用户密钥位；有 DeepSeek 密钥时，`web_fetch` 直连失败（被拒、需要渲染）再用 DeepSeek Fetch 兜底，仍受 SSRF 与长度上限约束；计入每日搜索上限；按官方文档核对字段、错误码与计费 | `src/connectors/web-search.ts`、`search-chain.ts`、`web-fetch.ts`、`web/src/SearchSettings.tsx` | 无 |
| **C0 · 协调者：连接器合同 v2** | `contract.ts` 增加：`auth.kind: 'token' | 'app_credentials' | 'local_process'`（框架换取并缓存短期令牌，过期自动刷新；本机进程型由框架启动、限定状态目录）、资源类型 `chat`/`page`/`mailbox`、非 HTTP 传输（IMAP、stdio MCP）；GitHub/Gitee 不变并通过原测试；独立只读审阅（权限与凭据边界） | `src/connectors/framework/*`、`plugins/index.ts` | 先于 C1–C4 |
| **C1 · 飞书** | 自建应用 app_id/app_secret；列出机器人所在群、读最近消息、读云文档；写入：发群消息（确认卡） | `src/connectors/plugins/feishu/` | C0 |
| **C2 · 企业微信** | 用户选定两条通道：**企微 CLI** 负责文档、会议、通讯录、日程、邮件、表格等读取，以及发送消息等写入（写入走确认卡）；**[dayuan-lite](https://github.com/lighters/dayuan-lite)**（Python 标准库 CLI / stdio MCP，经 WorkBuddy 云端扫码授权）只负责查群、读群消息与群内搜索（远端摘要，不保证逐字）。两者都作为本机进程由框架启动，用 Dailybot 自己的数据目录作状态目录（`DAYUAN_STATE_DIR` 等），在设置页发起授权，不读用户其他应用的授权；工具逐个登记注册表并经 Gateway。先调研企微 CLI 的安装、授权方式与命令（官方说明优先，没把握写“未确认”）。接口非公开承诺的部分失败时显示可读状态 | `src/connectors/plugins/wecom/` | C0 |
| **C3 · Notion** | Internal integration token；搜索与读取已共享的页面/数据库；写入：新建页面或追加块（确认卡） | `src/connectors/plugins/notion/` | C0 |
| **C4 · 邮件 IMAP** | 主机/端口/账号/应用专用密码；列文件夹、按条件搜索、读邮件正文（只读，TLS 必须）；发信（SMTP）不在今晚范围。需要新依赖时写明必要性与替代方案 | `src/connectors/plugins/imap/` | C0 |
| **D · 助手群聊** | 用户选定今晚实现。D1（约 01:00 前）：REA 分析 `/Applications/Grok Bot.app`（沿用 `docs/research/grok-cue-local-computer-2026-10-21/` 的方法）：数据模型、谁在什么时候发言、@ 与轮次、上下文隔离与共享、预算与取消、界面，写调研与设计文档，出 2–3 个方向稿并选推荐方向。D2：按推荐方向实现——群聊对象与成员、按轮次的发言调度（复用主助手交办与 `RequestBudget`，不另起 agent loop）、每条发言冻结输入、取消与恢复（SIGKILL 演练）、界面。运行时与存储改动做独立只读审阅。**AGENTS.md 规定等你确认视觉方向的改版不合入 main**：D2 留在分支 `feat/group-chat` 上，早上你看方向稿和截图后再决定合入 | `docs/research/`、`docs/design/`、群聊新模块与界面（与 A 的文件不重叠，入口清单改动由协调者统一） | D1 → D2 |
| **E · R1-13 资料版本缺失** | 先写失败测试（删掉某版本记录后 search / read 不再返回当前内容；同版本同哈希仍可读），再按 backlog 合同返回 `revision_unavailable`；改了工具结果，合入前做独立只读审阅 | `src/tools/library-tools.ts`、对应测试 | 无 |

并发：A、B、C0、D 同时开工；C0 合入后 C1–C4 并行。为避免今天下午那种负载下 SIGKILL 测试超时，子代理只跑与自己相关的测试，完整 `pnpm check` 由协调者在合入时跑，同一时间最多两个完整检查。

## 合入与发布

- 每项合入前：`pnpm check`、界面项跑 e2e-ia / e2e-sweep 和三宽度截图并回答三个问题、运行时/权限/HTTP 改动（B、C0–C4）做独立只读审阅。
- 合入顺序：A①（右键菜单）→ E（R1-13，改动小，先合）→ B → C0 → C1–C4 → A②③；D 的调研与设计文档合入，实现留在 `feat/group-chat` 等你确认。
- 收尾：更新 ROADMAP、changes 页面与 lessons-learned，`pnpm release` 一次（默认只传更新包）。

## 需要用户提供（不在聊天里给密钥）

所有密钥都由你在 Dailybot 设置页的遮蔽表单里填写，开发代理不经手。今晚没有凭据也能完成离线部分，真实验收放到你填好之后。

- DeepSeek API 密钥（设置 → 连接 → 联网搜索）。
- 飞书：自建应用的 App ID / App Secret，开通的权限范围，机器人加入的测试群。
- 企业微信：本机装好企微 CLI 并说明它的授权方式；本机有 Python 3.9+，在 Dailybot 设置里点连接后用企业微信扫码授权 dayuan-lite（只读群消息）。
- Notion：Internal integration token，并把测试页面共享给这个 integration。
- 邮件：邮箱服务商（QQ / 163 / Gmail / 企业邮箱）、IMAP 地址与应用专用密码。
