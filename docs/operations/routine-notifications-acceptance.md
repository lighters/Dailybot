# 计划结果系统通知验收（issue #11）

日期：2026-10-20 · 分支 `claude/adoring-payne-5296ff` · 设计：[计划结果的系统通知](../design/2026-10-20-routine-notifications-design.md)

## 环境与边界

- 宿主：工作树 `pnpm build` 产物，隔离临时数据目录，端口 4399，Faux 模型（模拟回复）。没有使用用户的数据目录，也没有碰 `com.dailybot.host`。
- 客户端：`pnpm tauri build --debug` 构建的独立测试包 **Dailybot Acceptance**（bundle id `com.dailybot.desktop.acceptance`，ad-hoc 签名），以 `DAILYBOT_CLIENT_ATTACH_PORT=4399` 连接隔离宿主。通知权限与正式 Dailybot 分开。用户正在使用的 `/Applications/Dailybot.app` 保持运行、未改动。
- 计划经 HTTP 接口创建（一次性，约 1 分钟后），不是经聊天里的自然语言；到点执行、通知记录、领取、弹出和点击都走真实路径。
- 系统通知权限的允许由用户本人在“系统设置 → 通知”里操作；横幅与通知中心由用户目视确认，截图由用户截取，只保留 Dailybot 条目的裁切（原图含其他应用的私人消息，未入库）。
- 未验证：客户端退出后点击通知中心里的旧通知（由 macOS 启动客户端）；这一路径在独立审阅后改为等宿主页面加载时带上 `#open/<botId>`，只有单元测试。真实模型下的回复内容、电脑睡眠/唤醒、超过 12 小时的过期、超过 3 条的合并通知（这三项只有单元测试）；正式签名版本（`pnpm release`）下的权限是否随更新保留。

## 结果

| 场景 | 过程 | 结果 |
|---|---|---|
| 权限被拒 | 测试包的系统权限为拒绝；15:39 一次性提醒到点 | 计划执行、聊天有回复；通知记为 `failed / permission-denied`；左栏“1 条未查看的计划结果”；设置 → 通知显示“系统通知已关闭”和“打开系统设置”；打开聊天后变为已查看。[设置](../../outputs/issue-11-notify-denied-20261020-settings.png)、[左栏](../../outputs/issue-11-notify-denied-20261020-sidebar.png)、[计划卡](../../outputs/issue-11-notify-denied-20261020-plan-card.png)、[数据](../../outputs/issue-11-notify-denied-20261020.json) |
| 允许后到点通知 | 用户在系统设置里允许，客户端 5 秒内报告 `granted`；15:43:47 一次性提醒 | 15:43:49 领取并被 macOS 接受（`sent`），用户看到横幅；点击后窗口到前台、打开“下班助手”聊天。[通知中心](../../outputs/issue-11-notify-macos-routine-20261020.png) |
| 客户端退出期间到点 | 杀掉客户端，宿主继续运行；15:45:38 一次性提醒 | 计划照常执行，通知保持 `pending`，设置显示客户端未运行 |
| 客户端重启 | 重新启动客户端 | 15:46:00 补发退出期间的那一条（一次）；之前已发出的那条 `claimedAt` 未变、没有重弹；通知中心里只有一条“退出期间”。从通知中心点击它打开聊天并标为已查看 |
| 应用内状态（15:49 前截取） | 打开设置 → 通知 | 已允许；当时的四条最近通知分别显示发出/未发出与查看状态。[设置](../../outputs/issue-11-notify-granted-20261020-settings.png)、[数据](../../outputs/issue-11-notify-granted-20261020.json) |
| 测试通知 | 之后 15:49:30 发送测试通知 | 宿主记为 `sent`（07:49:30.765Z UTC 回报），出现在通知中心。[截图](../../outputs/issue-11-notify-macos-test-20261020.png)；它在上面的应用内截图之后，所以不在其中 |

## 验收中发现并修复的问题

- **点击通知打开了聊天，却没有标为已查看**。页面只在 `document.hasFocus()` 为真时标记，而客户端的 WKWebView 在被通知唤到前台的那一刻还没有报告焦点，之后也没有 `focus` 事件。修复：`#open/<botId>`（只来自点击通知）直接标记那个助手；页面里的点击或按键也算看过。修复后从通知中心点击，两条结果都变为已查看。
- **测试通知显示“未查看”**。测试通知没有聊天可看，去掉查看状态。

## 独立只读审阅

另一个代理只读审阅了 `cb0af76..HEAD`，结论“修复后合入”。已处理：`#open/<botId>` 未校验就拼进请求路径，任何网站可借链接让宿主页面发出同源 POST（例如领取全部待发通知）——现在只接受 UUID 并编码路径，加了构造哈希的测试；畸形哈希会让页面报错——同一修复；客户端被点击通知启动时聊天打不开——改为记下 Bot，宿主页面加载时打开；模型说法“会弹出”改为“通常会弹出（看过的不再弹）”；本节测试通知的时序说明；打开系统设置的 `open` 子进程不再遗留。未处理：通知记录用宿主时钟而非注入的 `now`（与 `TaskService` 其他时间一致）；已查看的旧记录不清理；macOS 的“临时授权”按已允许显示。

## 自动化证据

- `pnpm test`：新增 `tests/routine-notifications.test.ts`（记录、至多一次领取、重启不重发、未回报转未知、过期与已查看跳过、合并、权限拒绝、局域网只允许本机领取）、`tests/notification-ui.test.ts`，以及设备访问、指令说法与设置分区的更新。
- `cargo test`（120 项）覆盖客户端的权限决策、回报内容、领取解析、点击脚本与请求格式；`cargo clippy --all-targets`、`cargo fmt --check` 通过。
- 截图脚本：`scripts/e2e/e2e-notifications.mjs`。
