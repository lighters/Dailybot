# 本机连接设计（在这台电脑上执行命令）

日期：2026-10-19 · 状态：已实施（待真实验收，见[验收记录](../operations/local-computer-acceptance.md)） · 基线：`a7a3dbf` · 关联：[ROADMAP.md](../../ROADMAP.md) R5-00 / R6-01 / R6-04 / M6、[AGENTS.md](../../AGENTS.md)、[桌面客户端设计](2026-10-19-desktop-client-release-design.md)、[天气工具设计](2026-10-19-weather-tool-design.md)

## 1. 背景与目标

用户在桌面客户端说“帮我安装企微 CLI”，Daily 回答“我目前没有直接执行 Shell 命令的能力”，只能列出安装步骤。Grok Bot 在这里会提出要运行的命令，用户点“允许”后直接执行并汇报结果。

本次目标：Bot 能在用户自己的 Mac 上运行 shell 命令。每条命令在执行前按用户的设置决定是否需要确认，确认只能在这台 Mac 上完成；执行过程与结果在聊天、工作记录和 Computer 页签中如实显示。

### 1.1 Grok Bot 的做法（2026-10-19 读取官方文档）

来源：[Computer and apps](https://docs.x.ai/grok-bot/computer-and-apps)、[Approvals, security, and privacy](https://docs.x.ai/grok-bot/approvals-security-and-privacy)、[Settings](https://docs.x.ai/grok-bot/settings-and-notifications)，以及 [架构与差距分析](../research/2026-10-16-grokbot-architecture-and-gap.md) 中的应用包分析。

- 主要的执行环境是账号级云电脑；“在你面前这台电脑上执行”是另一项能力，按电脑设置 **Ask every time（默认）/ Always allow / Never allow**。
- 第一次要在本机运行命令时，聊天里出现“允许 Grok Bot 和所有 Bot 在你的电脑上运行命令？”，按钮为 Always allow / Allow once / Never / Deny once。Always 与 Never 会改写该电脑的设置。
- 审批卡显示拟执行的操作和输入。来自用户不在场的工作（Routine、触发器、其他 Bot 的消息）的审批约 10 分钟后过期，卡片显示 Expired，操作不会执行。
- 本机守护进程用出站长连接注册、心跳、领取请求并提交结果；应用包内置 tree-sitter-bash，推断用于命令语法分析。

### 1.2 Dailybot 的不同点

Dailybot 的宿主本身就是运行在用户 Mac 上的 Node 进程（launchd `com.dailybot.host`，以用户身份运行）。因此“本机连接”不需要新的网络链路：它是宿主内的一个执行器加一项用户授权。远程访问已经由 `DeviceAccess` 区分：`local()` 只在对端与 Host 头都是回环地址时为真，配对的手机走局域网 Cookie。

### 1.3 已确认的决定

| # | 决定 |
|---|---|
| 1 | 只有这台 Mac（桌面窗口或 localhost 浏览器）能批准命令或修改执行设置；配对手机只读，显示“请在电脑上确认”。由宿主强制，不靠界面隐藏。这条边界针对其他设备；同一用户在本机运行的程序（包括已批准的命令本身）也能访问 `127.0.0.1`，无法据此区分。 |
| 2 | 执行模式为 **始终允许 / 每次询问 / 关闭**，默认 **每次询问**，与 Grok 一致。 |
| 3 | 所有 Bot、所有来源（用户聊天、交办子任务、Routine）都可以使用；用户不在场的工作所产生的确认卡按时过期：原为 10 分钟，2026-10-27 起是设置 → 电脑的“无人在场时的确认时限”，默认 24 小时、可调 10 分钟到 7 天（Owner 决定 10 分钟太短；目前没有提醒等待中命令卡的通知，见 backlog R4-10）。 |
| 4 | 执行器运行在宿主进程内（方案 A，见第 2 节），通过 `ExecutorPort` 接入，以后宿主迁到独立机器时可以换成客户端执行器。 |
| 5 | 设置页参考 Grok Bot 的 Settings → Computer：主机名、执行模式下拉框、命令超时。不做“经本机转发流量”和云电脑的更新/重置。 |
| 6 | 切换到“始终允许”必须经过说明风险的确认弹窗；随时可以改回。 |
| 7 | 即使是“始终允许”，硬性确认清单（3.5）命中的命令仍要逐条确认。 |
| 8 | 每条执行过的命令及结果都进入任务步骤与审计记录；子任务与 Routine 的命令除非用户选择了“始终允许”，否则都要单独确认；回复重试没有工具。 |

### 1.4 不在本次范围

截屏、屏幕预览、辅助功能与应用控制（R6-02 / R6-04）；命令语法解析与按只读/写入/联网分级审批（R6-04）；写前快照与撤销；worktree 隔离；“允许这条命令以后自动执行”的规则表；云电脑；跨机器执行。

### 1.5 与 AGENTS.md 的关系

- “Bot 创建不自动授予工具”：本能力的授权来自用户在设置中的账号级执行模式，而不是创建 Bot 时附带；模式为“关闭”时没有任何 Bot 能执行。每个 Bot 是否单独开关留作后续。
- “外部写入需要稳定幂等键、Execution Attempt、回执与 `OUTCOME_UNKNOWN` 核对”：每条命令先写入 `command_runs` 记录再执行，记录 id 就是执行尝试的稳定标识；宿主中断后，正在运行的命令标为“结果未知”，不会重放（第 5 节）。
- “新 Connector 的资源访问通过可信产品上下文校验”：执行前由 `ComputerCapability` 用任务记录（而非模型参数）确认运行存在、未取消，并取得来源与 Bot。

## 2. 方案比较

| 方案 | 说明 | 结论 |
|---|---|---|
| **A. 宿主进程内执行** | 宿主用 `child_process.spawn` 运行登录 shell。无需新进程、IPC 或 Rust；客户端窗口关闭时 Routine 仍可执行。 | **采用** |
| B. Tauri 客户端执行，经本机 IPC | 接近 Grok 的守护进程模型；但只有客户端打开时才能执行，退出应用后 Routine 失效；需要大量 Rust 与令牌握手。宿主与客户端在同一台 Mac 上时没有额外收益。 | 宿主迁到独立机器（M5b）时再做 |
| C. 独立的辅助进程（第二个 launchd 任务） | 同一用户身份运行，现在没有真实隔离收益。 | 留给需要截屏/辅助功能权限的 R6-04 |

## 3. 组件

### 3.1 设置：`src/computer/settings.ts`

- 存在 `records(kind='settings', id='computer')`：`{ execution: 'always' | 'ask' | 'off', commandTimeoutMinutes: number }`。没有记录时为 `{ execution: 'ask', commandTimeoutMinutes: 5 }`。
- `commandTimeoutMinutes` 为 1–30 的整数（`COMMAND_TIMEOUT_MIN_MINUTES`、`COMMAND_TIMEOUT_MAX_MINUTES`、`COMMAND_TIMEOUT_DEFAULT_MINUTES`）。
- 修改时显式校验；未知字段、越界值返回 `AppError('电脑设置无效')`。

### 3.2 命令记录：`command_runs` 表（迁移 7）

```sql
CREATE TABLE IF NOT EXISTS command_runs(
  id TEXT PRIMARY KEY,           -- 由 runId + toolCallId 派生，同一次工具调用重复进入时得到同一行
  task_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  origin TEXT NOT NULL,          -- chat | delegation | routine
  command TEXT NOT NULL,
  cwd TEXT NOT NULL,
  reason TEXT NOT NULL,
  flagged TEXT,                  -- 命中硬性确认清单的原因，未命中为 NULL
  status TEXT NOT NULL,
  decided_by TEXT,               -- auto | user
  expires_at TEXT,               -- 只有无人值守的确认才有
  pid INTEGER,
  started_at TEXT, finished_at TEXT,
  exit_code INTEGER, signal TEXT,
  output TEXT NOT NULL DEFAULT '', -- stdout 与 stderr 合并后的末尾，最多 COMMAND_OUTPUT_KEEP_BYTES
  output_truncated INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_command_runs_task ON command_runs(task_id);
CREATE INDEX IF NOT EXISTS idx_command_runs_status ON command_runs(status);
```

状态：`pending_approval → approved → running → succeeded | failed | timed_out | cancelled | outcome_unknown`，另有 `denied`、`expired`、`cancelled`（确认前取消）。终态不再改变。每次状态变化在一个事务中更新 `status` 与 `updated_at`，状态转换只允许上述方向（`UPDATE … WHERE status = 旧状态`，影响 0 行即视为竞争失败）。

这张表同时是审计记录：命令、目录、原因、谁批准、何时开始结束、退出码和输出末尾。

### 3.3 能力：`src/computer/capability.ts`

`ComputerCapability.run(args, runId, toolCallId, signal)` 的步骤：

1. 用 `runId` 读取任务；任务不存在、已取消或待取消时返回 `unavailable()`。来源 `reply` / `summary` 不会拿到工具（与现有过滤一致）。
2. 校验参数：`command` 去首尾空白后 1–4,000 字符且不含 NUL；`reason` 1–200 字符；`cwd` 可省略（默认用户主目录），展开 `~` 后取 `realpath`，必须位于主目录内，且不在 Dailybot 数据目录与 `Dailybot Updates/` 内。
3. 读取设置。`off` 时返回错误“本机执行已关闭，可在设置 → 电脑中打开”，不写记录。
4. 每次运行上限 `COMMANDS_PER_RUN = 8`，计数来自 `capability_calls`（`name = 'computer.command'`），与天气一致。
5. 计算硬性确认原因（3.5）。
6. 插入 `command_runs`（已存在同 id 的行时直接沿用，见第 5 节）。`always` 且未命中硬性确认 → `approved`、`decided_by = 'auto'`；否则 → `pending_approval`。来源为 `routine` 或 `delegation` 时写入 `expires_at = now + unattendedApprovalMinutes`（电脑设置，默认 1440；2026-10-27 之前是固定 10 分钟的 `UNATTENDED_APPROVAL_MS`），之后改设置不移动已写入的截止时间。
7. 等待确认：内存中按命令 id 保存等待者，由确认接口、取消信号或过期计时器唤醒；唤醒后以数据库中的状态为准。用户聊天中的确认不设过期，任务取消或宿主重启时结束。
8. 执行（3.4），结束后写入终态，返回结果。

返回给模型的 JSON：成功或失败退出 `{ status, exitCode, durationMs, output, outputTruncated }`；未执行 `{ status: 'denied' | 'expired' | 'cancelled', error }`；`status` 不是 `succeeded` 时工具结果带 `isError: true`，工作记录显示为失败步骤。

### 3.4 执行器：`src/computer/executor.ts`

`ExecutorPort.run({ command, cwd, timeoutMs, signal, onOutput }) → { exitCode, signal, timedOut, durationMs }`。本机实现：

- `spawn(shell, ['-l', '-c', command], { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })`。`shell` 为 `/bin/zsh`，测试注入 `/bin/sh`。使用登录 shell，因为 launchd 的 `PATH` 很短，不加 `-l` 时找不到 Homebrew 和 npm。不加 `-i`：交互式 shell 可能等待输入或打印提示。
- 环境变量：继承宿主环境，去掉 `DAILYBOT_` 开头的变量与 `NODE_OPTIONS`，登录 shell 再按用户的 profile 设置 PATH。
- 不分配终端，stdin 关闭；需要输入的命令（例如 sudo 密码）会立即失败，而不是挂起。
- 超时或取消：向进程组发 SIGTERM，5 秒（`COMMAND_KILL_GRACE_MS`）后 SIGKILL。
- 输出：stdout 与 stderr 按到达顺序合并，内存里只保留末尾 `COMMAND_OUTPUT_KEEP_BYTES = 64 KiB`；运行中每 `COMMAND_OUTPUT_FLUSH_MS = 1000` 毫秒把末尾写入 `command_runs.output`，供卡片显示。
- 同一时间只运行一条命令（`COMMAND_CONCURRENCY = 1`）；已批准但在排队的命令保持 `approved`，卡片显示“排队中”。

### 3.5 硬性确认清单

没有语法解析（R6-04），因此这是尽力而为的提醒，不是安全边界；安全来自逐条确认。命中时，即使模式为“始终允许”也必须确认，卡片显示原因。实现为 `src/computer/risk.ts` 中的命名规则表，每条规则有原因文案与测试用例。命令先按 `;`、`&&`、`||`、`|`、`&`、换行切分为命令段，并识别 `$(…)` 与反引号中的子命令。

| 类别 | 规则 | 原因文案 |
|---|---|---|
| 提权 | 任一命令段的第一个词（跳过 `env`、`command`、`exec`、`nohup`、`time` 与 `VAR=…` 前缀）为 `sudo`、`su`、`doas`、`pkexec` | 需要管理员权限 |
| 系统设置 | 第一个词为 `launchctl`、`csrutil`、`diskutil`、`dscl`、`spctl`、`systemsetup`、`osascript`，或 `defaults write` / `defaults delete` | 会修改系统设置或控制其他应用 |
| 凭据存储 | 第一个词为 `security`；或命令文字中出现 `~/.ssh`、`~/.gnupg`、`~/.aws`、`~/.config/gh`、`~/.netrc`、`~/Library/Keychains`、`~/Library/Cookies`、浏览器资料目录（Chrome、Firefox、Edge、Brave 的 `~/Library/Application Support/…`，`~/Library/Safari`）、Dailybot 数据目录（含 `credentials.json`）、`Dailybot Updates`（含更新令牌） | 会读取或修改凭据 |
| 越界写入 | `rm`、`mv`、`cp`、`chmod`、`chown`、`ln`、`tee`、`dd`、`truncate` 的参数中有主目录以外的绝对路径，或 `>`、`>>` 重定向到主目录以外（`/tmp`、`/private/tmp`、`/opt/homebrew`、`/usr/local`、`/dev/null` 除外） | 会写入主目录以外的位置 |
| 大范围删除 | `rm` 带 `-r`/`-R`/`-f`，目标为 `/`、`~`、`$HOME`、`*`、主目录本身或主目录的直接子目录 | 可能删除大量文件 |
| 外传数据 | `curl` / `wget` 带上传参数（`-d`、`--data*`、`-F`、`--form`、`-T`、`--upload-file`、`-X POST`/`PUT`、`--post-data`、`--post-file`）；`nc`、`ncat`、`socat`、`telnet`、`ftp`、`sftp`；`scp`、`rsync` 带 `host:path` 形式的远程目标 | 可能把本机数据发到网络 |
| 下载即执行 | `curl` / `wget` 的输出通过管道交给 `sh`、`bash`、`zsh`、`python*`、`node`、`perl`、`ruby` | 会直接运行网上下载的脚本 |

“下载即执行”是常见的安装方式（例如 Homebrew 的安装脚本），因此只要求确认，不禁止。

### 3.6 工具：`src/tools/computer-tool.ts`

`defineTool({ name: 'run_command', replay: 'unsafe', executionMode: 'sequential', … })`，参数 `command`、`reason`、`cwd?`。在 `bootstrap.ts` 注册；`pi-adapter.ts` 的过滤对真实模型任务开放（`live`），离线模拟任务不开放，`reply` / `summary` 没有工具。

`instructions.ts` 增加 `COMPUTER_INSTRUCTION`：

- 需要在用户电脑上安装软件、查看文件或运行程序时使用 `run_command`，一次只做一步，先用只读命令确认环境（例如 `which npm`）。
- `reason` 用一句中文说明这条命令要做什么。
- 被拒绝或过期时不要换个写法重试同一操作，告诉用户发生了什么。
- 结果为“结果未知”时，先用只读命令检查实际状态，再决定下一步，不要直接重跑。
- 不要运行需要密码或交互输入的命令；需要时请用户自己在终端执行。

### 3.7 HTTP 接口

| 接口 | 说明 | 本机限制 |
|---|---|---|
| `GET /api/computer` | `{ hostname, execution, commandTimeoutMinutes, local, running?: { id, command, botId, taskId }, recent: CommandRun[5] }` | 无（手机可读） |
| `PUT /api/computer/settings` | 修改 `execution` / `commandTimeoutMinutes` | 是 |
| `GET /api/computer/commands/:id` | 单条命令的当前状态与输出末尾 | 无 |
| `POST /api/computer/commands/:id/decision` | `{ decision: 'allow_once' \| 'always' \| 'deny' \| 'never' }` | 是 |
| `POST /api/computer/commands/:id/stop` | 停止运行中的命令 | 是 |

“本机限制”用 `DeviceAccess.local()`，不满足时返回 403“请在这台电脑上操作”。这些接口仍经过现有的来源检查（跨来源请求被拒绝）。`always` 与 `never` 先改写设置，再分别按允许或拒绝处理本条命令。对已经不是 `pending_approval` 的命令做决定时返回 409“这条命令已处理”。

### 3.8 界面

**设置 → 电脑**（外壳由 UI 重设计会话提供：在 `web/src/SettingsDialog.tsx` 的 `SETTINGS_SECTIONS` 中，于“通用”之后加入 `{ id: 'computer', label: '电脑', icon: 'computer', Component: ComputerSettings }`，地址 `#settings/computer`。外壳渲染标题，本组件只渲染下面的卡片，样式用 `.settings-card`、`.settings-row`、`.settings-row-text`、`.settings-row-control`。本次提供无参数的 `web/src/ComputerSettings.tsx`，自行读取 `/api/computer`，错误以中文显示在卡片内；两个分支中后合入的一方负责挂载）：

- “你的电脑”：主机名，只读。
- “在这台电脑上执行”：说明“允许 Bot 在你的电脑上运行命令。每条命令都会记录在工作记录里。”下拉框：始终允许 / 每次询问 / 关闭。切换到“始终允许”时弹确认：“Bot 读到的网页或文件里如果藏有指令，也可能被直接执行。高风险命令仍会先询问你。”
- “命令超时”：1–30 分钟。
- 手机（`local: false`）：控件禁用，注明“请在电脑上修改”。

**聊天命令卡**（随任务显示，数据来自聊天接口返回的 `commands`，运行中每秒刷新）：

- 标题“{Bot 名} 想在你的电脑上运行命令”，原因、等宽显示的命令、工作目录；命中硬性确认时显示原因。
- 等待确认：**允许一次**（主按钮）/ **始终允许** / **拒绝**，更多菜单里有 **永不**。无人值守时显示剩余时间。手机上不显示按钮，显示“请在电脑上确认”。
- 排队中、运行中（输出末尾滚动显示，“停止”按钮）、完成（退出码与用时，可展开输出）、失败、超时、已拒绝、已过期、已取消、结果未知（“宿主在命令运行期间中断，命令可能已部分执行”）。

**Details → Computer 页签**：替换现有的静态说明，显示真实状态：

- 可执行：显示当前模式（始终允许 / 每次询问）。
- 执行中：命令、所属 Bot、“停止”。
- 已关闭：“本机执行已关闭”和“打开设置”链接（设置外壳未合入前链接不显示）。
- 最近 5 条命令，点击打开对应工作记录。
- 不做屏幕预览与“Computer is asleep”：没有屏幕流；宿主未运行时整个界面打不开，不存在“已连接界面但电脑睡着”的状态。
- 不显示“客户端未运行”：执行器在宿主内，客户端窗口关闭时，始终允许模式下命令照样执行；每次询问模式下，确认卡会一直等到用户在这台 Mac 上打开窗口或 localhost 页面（无人值守的卡片按“无人在场时的确认时限”过期，默认 24 小时）。页签显示等待确认的命令数；客户端菜单栏提醒属于 R5-06 后续阶段。

**工作记录**：`run_command` 步骤显示为“运行命令”，摘要为命令前 80 个字符与退出码。

## 4. 可信边界

| 问题 | 处理 |
|---|---|
| 谁能触发 | 只有模型在真实任务中通过 `run_command` 提出；HTTP 没有“直接执行命令”的接口。 |
| 谁能批准 | 只有满足 `DeviceAccess.local()` 的请求（对端与 Host 都是回环地址）。配对手机、局域网其他设备得到 403；跨来源网页被来源检查拒绝。模型没有批准工具。限制：本机以同一用户身份运行的程序也满足 `local()`，它们本来就能直接修改数据目录，因此不属于这条边界能防住的对象。 |
| 远程网页能否调用 | 不能：跨来源请求被现有检查拒绝；局域网请求不满足 `local()`。 |
| 提示注入 | 每次询问模式下每条命令都要人确认；始终允许模式由用户在确认弹窗中接受风险，硬性确认清单兜底提醒。 |
| 永不允许的事 | 修改执行设置、批准命令只能从这台 Mac 上发起；工作目录不能落在 Dailybot 数据目录或更新目录；不提供 stdin，因此不能输入密码。 |
| 凭据 | 不把 `DAILYBOT_*` 环境变量传给命令；输出可能包含用户自己的敏感内容，只保存在本机数据目录，与聊天记录同等保护。 |

## 5. 恢复、取消与预算

- **工具调用重复进入**：`command_runs.id` 由 `runId + toolCallId` 派生。Pi 在记录执行意图前重试同一调用时，得到同一行：已是终态就直接返回该结果，处于等待确认就继续等待，不会出现第二张卡或第二次执行。
- **宿主中断（正常重启或 SIGKILL）**：`run_command` 为 `replay: 'unsafe'`，Pi 恢复时不会重跑，而是给模型一个中断结果。宿主启动时在调度器开始前修复：
  - `pending_approval`、`approved` → `expired`（命令没有开始）。
  - `running` → `outcome_unknown`。若记录的 `pid` 仍存在且其进程组的启动时间早于宿主中断时间，向进程组发 SIGTERM，避免孤儿进程继续运行；无法确认是同一进程时不发信号。
- **取消任务**：等待中的确认变为 `cancelled`；运行中的命令收到 SIGTERM/SIGKILL 后为 `cancelled`。取消先于结果写入。
- **预算**：命令不是模型请求，不占模型请求预算；每轮调用后的模型续写照常计入现有请求预算。等待确认期间不占用模型并发名额（预算在每次模型请求时预留）。调用次数记入 `capability_calls`，与天气相同。

## 6. 错误文案

| 情况 | 返回给模型 / 用户 |
|---|---|
| 设置为关闭 | “本机执行已关闭，可在设置 → 电脑中打开” |
| 目录不合法 | “工作目录必须在你的主目录内” |
| 超过本次上限 | “本次任务的命令次数已用完” |
| 用户拒绝 | “用户拒绝了这条命令” |
| 过期 | “确认已过期，命令没有运行” |
| 超时 | “命令超过 N 分钟未结束，已停止” |
| 启动失败 | “命令无法启动” |
| 宿主中断 | “宿主在命令运行期间中断，结果未知；请先检查实际状态” |

## 7. 数据兼容、备份与回滚

- 迁移 7 只新增 `command_runs` 表与索引，不修改已有表；迁移前沿用 `migrateProductStore` 的自动备份。
- 旧版本读到 `user_version = 7` 的数据库：桌面客户端回滚时恢复的是更新前快照，不受影响；手动用旧版本打开时，旧代码不读这张表，现有功能不受影响。
- 设置记录 `settings/computer` 不存在时按默认值，旧数据目录无需处理。
- 回滚代码：回退提交即可；残留的 `command_runs` 表不影响其他功能。

## 8. 测试与验收

TDD，模型使用 Faux provider，测试使用 `mkdtemp` 数据目录，执行器使用 `/bin/sh`，命令只用 `echo`、`printf`、`sleep`、`exit N` 这类无副作用命令。

1. **设置**：默认值；合法修改；越界与未知字段拒绝；非本机请求修改返回 403。
2. **能力**：关闭模式不建记录；目录越界、数据目录内被拒绝；上限；硬性确认清单命中的例子与不命中的例子；始终允许模式直接执行；每次询问模式等待确认；同一 `toolCallId` 再次进入不产生第二行。
3. **确认接口**：本机允许一次 → 执行并返回输出；拒绝；永不改写设置；始终允许改写设置；非本机请求 403；已处理的命令 409；无人值守的卡按设置的时限过期（默认 24 小时，截止时间在产生时冻结；注入 `now` 与计时器）。
4. **执行器**：输出合并与截断；非零退出码；超时杀进程组；取消；环境变量中没有 `DAILYBOT_*`。
5. **运行时**：Faux 脚本调用 `run_command`，任务步骤与命令卡数据一致；`reply` / `summary` 与离线模拟任务拿不到工具；指令包含 `COMPUTER_INSTRUCTION`。
6. **恢复**：worker 进程运行 `sleep 30` 期间 SIGKILL，重开后记录为 `outcome_unknown`、孤儿进程被终止、任务没有第二次执行；等待确认期间 SIGKILL，重开后为 `expired`。参考 `scripts/recovery-worker.ts`。
7. **界面**：浏览器中验证设置页、聊天卡的各状态（含手机尺寸的只读状态）与 Computer 页签；截图存入 `outputs/local-computer/` 并加入 `.gitignore` 白名单。
8. `pnpm check` 通过；合入前做一次独立只读审阅（涉及权限、存储与 HTTP 接口）。
9. **真实验收**：独立工作树中 `pnpm dev`（4318，临时数据目录）连接 MiniMax，说“帮我看看电脑上装了哪个版本的 node”，确认卡出现、批准后得到真实版本；再说“帮我安装企微 CLI”，观察 Bot 先检查环境、提出安装命令，验收时拒绝安装（不在用户机器上真正安装软件，除非用户当场同意）。最多 6 次模型请求，失败不重试。结果写入 `docs/operations/local-computer-acceptance.md`。

## 9. 后续（另起任务）

- 命令语法解析与按只读/写入/联网分级（R6-04），在此之上提供“允许这类命令自动执行”的规则表。
- 每个 Bot 单独的执行开关。
- 截屏与应用控制，使用独立签名的辅助程序（R6-04）。
- 宿主迁到独立机器后的客户端执行器（`ExecutorPort` 的第二个实现，M5b）。
