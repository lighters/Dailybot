# 本机后台服务（R5-01）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用 `pnpm service` 把 Dailybot 宿主安装为 macOS launchd LaunchAgent：登录自启、崩溃重启、可查状态与健康、卸载保留数据；开发改用 4318 端口与仓库数据，正式服务使用 4317 与 `~/Library/Application Support/Dailybot/`。

**Architecture:** 新增 `src/service/`：路径常量、服务定义生成、launchctl 调用映射都是纯函数；`ServiceManager` 编排命令，launchctl、HTTP 健康检查、端口探测都通过注入的接口完成，测试用假实现和临时 HOME。宿主侧新增 `GET /api/health`（调度器最近执行时间 + 构建信息），构建时写出 `dist/build-info.json`。

**Tech Stack:** TypeScript、Node 24.19+（`node:child_process`、`node:net`、`node:readline/promises`、`node:sqlite`）、Fastify 5、Vitest 3。不新增依赖。

**Spec:** [docs/design/2026-10-17-local-host-service-design.md](../design/2026-10-17-local-host-service-design.md)

## Global Constraints

- 遵守 [AGENTS.md](../../AGENTS.md) 的代码标准、测试标准、提交前检查；每个任务提交前 `pnpm check` 通过（只改文档的提交除外）。不新增 npm 依赖。
- 常量：标签 `com.dailybot.host`；服务定义 `~/Library/LaunchAgents/com.dailybot.host.plist`；数据目录 `~/Library/Application Support/Dailybot/`（0700）；日志 `~/Library/Logs/Dailybot/host.log`、`host.err.log`；launchctl 域 `gui/<uid>`；服务端口 `4317`；开发端口 `4318`；`ThrottleInterval` 10；`ExitTimeOut` 20；`SCHEDULER_STALL_MS = 30_000`；`LOG_ROTATE_BYTES = 10 * 1024 * 1024`；最低 Node `24.19.0`；`logs` 默认 50 行。
- 服务定义的环境变量只允许 `DAILYBOT_DATA_DIR`、`DAILYBOT_PORT`、`DAILYBOT_BIND_HOST`；不得写入任何密钥或凭据。
- 自动测试不得触碰真实的 `~/Library`、launchd 或 4317 端口：HOME、uid、launchctl、端口探测、健康请求全部注入。
- `--json` 模式输出单个 JSON 对象（成功 `{ ok: true, ... }`，失败 `{ ok: false, error }`），失败时退出码非零；非 `--json` 输出可读中文。
- 卸载不删除数据目录和日志；开发数据只复制，不移动、不删除。

## Review Focus

1. **安装时数据目录正被手动运行的 `pnpm start` 占用**：应明确报“数据目录已由另一个宿主占用”，不写服务定义、不调用 launchctl → Task 4 `install refuses when the data directory lock is held`。
2. **端口 4317 被其他程序（不是本服务）占用**：安装应拒绝并说明端口占用，而不是装上一个启动即崩溃、被 launchd 每 10 秒拉起一次的服务 → Task 4 `install refuses when port 4317 belongs to another process`。
3. **Node 升级或仓库移动后服务定义路径失效**：`status` 应提示重新安装，而不是只显示“未运行” → Task 4 `status reports missing node or repo paths`。
4. **`--json` 模式下首次安装且存在 `.dailybot/`，但没有传复制选项**：必须报错要求显式选择，不能静默跳过或静默复制 → Task 4 `json install requires an explicit import choice`。
5. **路径含空格与中文**（`Application Support`、仓库目录名）：生成的服务定义必须正确转义，launchctl 参数是独立的 argv 项而不是拼接的命令行 → Task 1 `plist escapes xml and keeps paths with spaces intact`、Task 2 `launchctl args are passed as argv items`。

## 文件结构

| 文件 | 职责 | Task |
|---|---|---|
| `src/service/paths.ts`（新） | 常量与 `servicePaths(home)` | 1 |
| `src/service/plist.ts`（新） | `buildPlist(config)` 纯函数 | 1 |
| `src/service/launchctl.ts`（新） | `ServiceRunner`、`launchctlArgs()`、`parseLaunchctlPrint()`、真实执行器 | 2 |
| `src/service/logs.ts`（新） | `rotateLog()`、`tailLines()` | 2 |
| `src/app/host-lock.ts`（新） | 从 bootstrap 抽出的独占锁获取 | 3 |
| `src/app/health.ts`（新） | `computeHealth()` 纯函数 | 3 |
| `src/app/build-info.ts`（新）、`scripts/build-info.ts`（新） | 读取 / 写出 `dist/build-info.json` | 3 |
| `src/app/bootstrap.ts`、`src/api/routes.ts`、`src/bots/workspace.ts`、`src/tasks/dispatcher.ts` | 锁复用、健康接口、最近执行时间 | 3 |
| `src/service/manager.ts`（新） | 命令编排、开发数据复制、端口与版本检查 | 4 |
| `scripts/service.ts`（新）、`package.json` | 命令行入口与注册 | 5 |
| `src/app/server.ts`、`vite.config.ts`、`package.json` | 开发端口 | 6 |
| `docs/operations/runbook.md`、`README.md`、`docs/operations/host-service-acceptance.md`（新）、`ROADMAP.md` | 文档与验收 | 7 |

依赖：1 → 2 → 4 → 5；3 → 4；6 独立；7 最后。

---

### Task 1: 路径常量与服务定义生成

**Files:**
- Create: `src/service/paths.ts`, `src/service/plist.ts`, `tests/service-plist.test.ts`

**Interfaces:**
- Produces:

```ts
export const SERVICE_LABEL = 'com.dailybot.host';
export const SERVICE_PORT = 4317;
export const DEV_PORT = 4318;
export const THROTTLE_INTERVAL_SEC = 10;
export const EXIT_TIMEOUT_SEC = 20;
export const MIN_NODE_VERSION = '24.19.0';
export interface ServicePaths { plist: string; dataDir: string; logDir: string; stdoutLog: string; stderrLog: string }
export function servicePaths(home: string): ServicePaths;
export interface ServiceConfig { nodePath: string; repoRoot: string; dataDir: string; port: number; lan: boolean; stdoutLog: string; stderrLog: string }
export function buildPlist(config: ServiceConfig): string;   // src/service/plist.ts
export function parsePlistConfig(xml: string): ServiceConfig | undefined; // 读回已安装定义，用于幂等比较与 status
```

- `buildPlist` 输出：`Label`、`ProgramArguments` = `[nodePath, <repoRoot>/dist/server/app/server.js]`、`WorkingDirectory` = repoRoot、`EnvironmentVariables` 仅三项（`DAILYBOT_BIND_HOST` = lan ? `0.0.0.0` : `127.0.0.1`）、`RunAtLoad` true、`KeepAlive` true、`ThrottleInterval`、`ExitTimeOut`、`LimitLoadToSessionType` `Aqua`、`StandardOutPath`、`StandardErrorPath`。字符串做 XML 转义（`& < > " '`）。

- [ ] **Step 1: 写失败测试** `tests/service-plist.test.ts`

```ts
test('servicePaths places files under the given home', ...)
  // servicePaths('/Users/a').dataDir === '/Users/a/Library/Application Support/Dailybot'
  // .plist === '/Users/a/Library/LaunchAgents/com.dailybot.host.plist'; .stdoutLog === '/Users/a/Library/Logs/Dailybot/host.log'
test('plist matches snapshot for local-only install', ...)  // toMatchSnapshot()
test('lan install only changes DAILYBOT_BIND_HOST', ...)
test('plist contains no credential-like environment variables', ...)
  // 解析出的 EnvironmentVariables 键集合严格等于 ['DAILYBOT_BIND_HOST','DAILYBOT_DATA_DIR','DAILYBOT_PORT']
test('plist escapes xml and keeps paths with spaces intact', ...)
  // repoRoot '/Users/a/我的 项目 & co'：输出含 '&amp;'；parsePlistConfig(buildPlist(c)) 深等于 c
```

- [ ] **Step 2: 运行确认失败** — `pnpm vitest run tests/service-plist.test.ts`
- [ ] **Step 3: 实现** `paths.ts`、`plist.ts`（`parsePlistConfig` 只需解析本函数生成的格式，不必是通用 plist 解析器）。
- [ ] **Step 4: 运行通过**，并 `pnpm check`。
- [ ] **Step 5: Commit** — `feat(service): add launchd paths and plist generation`

### Task 2: launchctl 映射、执行器与日志工具

**Files:**
- Create: `src/service/launchctl.ts`, `src/service/logs.ts`, `tests/service-launchctl.test.ts`

**Interfaces:**
- Produces:

```ts
export type LaunchctlAction = 'bootstrap' | 'bootout' | 'kickstart' | 'print';
export function launchctlArgs(action: LaunchctlAction, uid: number, plistPath: string): string[];
// bootstrap → ['bootstrap', `gui/${uid}`, plistPath]; bootout → ['bootout', `gui/${uid}/${SERVICE_LABEL}`];
// kickstart → ['kickstart', '-k', `gui/${uid}/${SERVICE_LABEL}`]; print → ['print', `gui/${uid}/${SERVICE_LABEL}`]
export interface RunResult { code: number; stdout: string; stderr: string }
export interface ServiceRunner { launchctl(args: string[]): Promise<RunResult> }
export function systemRunner(): ServiceRunner;  // execFile('/bin/launchctl', args)，不经过 shell
export interface LaunchdState { loaded: boolean; pid: number | undefined; lastExitCode: number | undefined }
export function parseLaunchctlPrint(result: RunResult): LaunchdState;  // 非 0 退出码 → loaded false；解析 'pid = N'、'last exit code = N'
export const LOG_ROTATE_BYTES = 10 * 1024 * 1024;
export function rotateLog(path: string, maxBytes?: number): boolean;  // logs.ts；超过阈值时改名为 `${path}.1`（覆盖旧的），返回是否轮转；文件不存在返回 false
export function tailLines(path: string, lines: number): string[];      // logs.ts；文件不存在返回 []
```

- [ ] **Step 1: 写失败测试**：

```ts
test('launchctl args per action', ...)
test('launchctl args are passed as argv items', ...)  // plistPath 含空格时仍是数组里的单个元素
test('parseLaunchctlPrint reads running and unloaded states', ...)  // 用真实格式的示例输出片段
test('rotateLog renames above the threshold and overwrites the previous .1', ...)
test('rotateLog leaves small or missing files alone', ...)
test('tailLines returns the last N lines', ...)
```

- [ ] **Step 2–4:** 确认失败 → 实现 → `pnpm vitest run tests/service-launchctl.test.ts` 与 `pnpm check` 通过。
- [ ] **Step 5: Commit** — `feat(service): map service commands to launchctl and rotate logs`

### Task 3: 健康接口、调度器执行时间、构建信息与宿主锁抽取

**Files:**
- Create: `src/app/host-lock.ts`, `src/app/health.ts`, `src/app/build-info.ts`, `scripts/build-info.ts`, `tests/host-health.test.ts`
- Modify: `src/app/bootstrap.ts`, `src/api/routes.ts`, `src/bots/workspace.ts`, `src/tasks/dispatcher.ts`, `package.json`（`build` 脚本末尾追加 `&& node --import tsx scripts/build-info.ts`）

**Interfaces:**
- Produces:

```ts
// host-lock.ts — 与 bootstrap 现有逻辑相同（host-lock.sqlite + BEGIN EXCLUSIVE），bootstrap 改为调用它
export interface HostLock { release(): void }
export function tryAcquireHostLock(dataDir: string): HostLock | undefined;  // 被占用返回 undefined
// build-info.ts
export interface BuildInfo { commit: string; builtAt: string; dirty: boolean }
export function readBuildInfo(distDir: string): BuildInfo | null;  // 文件缺失或格式错误返回 null
// scripts/build-info.ts：用 git rev-parse HEAD 与 git status --porcelain 写出 dist/build-info.json
// health.ts
export const SCHEDULER_STALL_MS = 30_000;
export interface HealthReport {
  ok: boolean; reasons: string[]; version: BuildInfo | null; schemaVersion: number; uptimeSec: number;
  scheduler: { routineTickAt: string | null; dispatcherTickAt: string | null };
}
export function computeHealth(input: { now: Date; startedAt: Date; schemaVersion: number; version: BuildInfo | null;
  routineTickAt: Date | null; dispatcherTickAt: Date | null }): HealthReport;
```

- `WorkspaceService.lastTickAt: Date | null` 与 `Dispatcher.lastTickAt: Date | null` 在各自 `tick()` 开始处更新。
- `openApplication` 返回对象新增 `health(): HealthReport`（读取上面两个时间、`store.schemaVersion()`、启动时读取一次的 `readBuildInfo(resolve('dist'))`）。
- 路由 `GET /api/health` 返回 `app.health()`；经过现有设备访问检查。
- `reasons` 文案：`Routine 调度器超过 30 秒未执行`、`任务分发器超过 30 秒未执行`。

- [ ] **Step 1: 写失败测试** `tests/host-health.test.ts`：

```ts
test('computeHealth is ok when both schedulers ticked recently', ...)
test('computeHealth reports each stalled scheduler with a reason', ...)  // 31 秒前 → ok false 且 reasons 含对应文案
test('GET /api/health returns version and scheduler times from a running app', ...)  // mkdtemp + openApplication + createHttpServer
test('unpaired LAN request to /api/health is rejected', ...)  // 复用 device-access 测试的 LAN 选项，期望 403
test('tryAcquireHostLock returns undefined while a host holds the directory', ...)
test('readBuildInfo returns null for missing or malformed files', ...)
```

- [ ] **Step 2–4:** 确认失败 → 实现 → 本测试与 `pnpm check` 通过（含 `pnpm build` 后存在 `dist/build-info.json`）。
- [ ] **Step 5: Commit** — `feat(app): add health endpoint, scheduler tick times and build info`

### Task 4: `ServiceManager` 命令编排

**Files:**
- Create: `src/service/manager.ts`, `tests/service-manager.test.ts`

**Interfaces:**
- Consumes: Task 1、2、3 的全部导出。
- Produces:

```ts
export interface ServiceDeps {
  home: string; uid: number; repoRoot: string; nodePath: string; nodeVersion: string;
  runner: ServiceRunner;
  portInUse(port: number): Promise<boolean>;                 // 真实实现：尝试 listen 127.0.0.1:port
  fetchHealth(port: number): Promise<HealthReport | null>;   // 真实实现：GET http://127.0.0.1:port/api/health，超时 2 秒
  confirmImport?(source: string, target: string): Promise<boolean>;  // 仅交互模式提供
  devDataDir: string;                                         // <repoRoot>/.dailybot
}
export type ImportChoice = 'import' | 'skip' | 'ask';
export interface InstallOptions { lan: boolean; importChoice: ImportChoice }
export interface ServiceStatus {
  installed: boolean; running: boolean; pid: number | undefined; port: number; dataDir: string; lan: boolean;
  version: BuildInfo | null; builtVersion: BuildInfo | null; restartNeeded: boolean;
  health: HealthReport | null; logs: { stdout: string; stderr: string }; problems: string[];
}
export class ServiceError extends Error {}
export class ServiceManager {
  constructor(deps: ServiceDeps);
  install(options: InstallOptions): Promise<{ changed: boolean; imported: boolean; status: ServiceStatus }>;
  uninstall(): Promise<{ removed: boolean; dataDir: string; logDir: string }>;
  start(): Promise<ServiceStatus>;
  stop(): Promise<ServiceStatus>;
  restart(): Promise<ServiceStatus>;
  status(): Promise<ServiceStatus>;
  logs(lines: number): { stdout: string[]; stderr: string[] };
}
```

- `install` 检查顺序与错误文案（`ServiceError`）：
  1. 缺 `dist/server/app/server.js` 或 `dist/web/index.html` → `请先运行 pnpm build`；
  2. `nodeVersion` 低于 `24.19.0` → `需要 Node 24.19 或更高版本`；
  3. 已安装且 `parsePlistConfig` 与新配置相同 → `changed: false`，不调用 launchctl；
  4. 端口 4317 被占用且不是本服务（未加载或 PID 不存在）→ `端口 4317 已被其他程序占用`；
  5. 正式数据目录的锁被持有且本服务未运行 → `Dailybot 数据目录已由另一个宿主占用`（用 `tryAcquireHostLock`，获取成功后立即 release）；
  6. 开发数据复制（下方）；
  7. 写定义（目录 0700，日志目录创建）、`rotateLog` 两份日志；已加载则先 `bootout`，再 `bootstrap`。
- 开发数据复制：仅当正式数据目录不存在或为空且 `devDataDir` 存在时：`importChoice` 为 `ask` 且无 `confirmImport` → `ServiceError('请使用 --import-dev-data 或 --no-import 明确选择')`；`ask` 且有 `confirmImport` → 询问；源目录锁被持有 → `请先停止正在使用 .dailybot 的 pnpm dev`；复制用 `cpSync(src, dest, { recursive: true })`，随后 `chmodSync(dest, 0o700)`；源目录不变。
- `status().problems`：服务定义中的 `nodePath` 或 `<repoRoot>/dist/server/app/server.js` 不存在时加入 `服务定义中的路径已失效，请重新运行 pnpm service install`。
- `restartNeeded`：运行版本（health.version）与磁盘构建信息的 `commit` 或 `builtAt` 不同。
- `start`/`restart` 前 `rotateLog`；`stop` = `bootout`；`restart` = `kickstart -k`（未加载时报 `服务未安装`）。

- [ ] **Step 1: 写失败测试** `tests/service-manager.test.ts`（临时 HOME、临时 repoRoot 带假的 `dist/` 文件、记录调用的假 runner、可控的 `portInUse`/`fetchHealth`）：

```ts
test('install writes the plist, bootstraps and creates 0700 data and log dirs', ...)
test('repeated install with the same config changes nothing', ...)       // 第二次 changed false，runner 未收到新调用
test('install with --lan rewrites the plist and restarts', ...)
test('install refuses without build output', ...)
test('install refuses when the data directory lock is held', ...)        // 测试内先 tryAcquireHostLock(正式数据目录)
test('install refuses when port 4317 belongs to another process', ...)
test('json install requires an explicit import choice', ...)
test('import copies the dev data and leaves the source untouched', ...)  // 源有 product.sqlite 与 credentials.json；目标出现两者；源仍在
test('import refuses while pnpm dev holds the dev data directory', ...)
test('uninstall boots out and removes the plist but keeps data and logs', ...)
test('status reports running state, version and restart-needed', ...)
test('status reports missing node or repo paths', ...)
test('stop uses bootout and restart uses kickstart -k', ...)
```

- [ ] **Step 2–4:** 确认失败 → 实现 → 本测试与 `pnpm check` 通过。
- [ ] **Step 5: Commit** — `feat(service): orchestrate install, status and lifecycle commands`

### Task 5: `pnpm service` 命令行入口

**Files:**
- Create: `scripts/service.ts`, `tests/service-cli.test.ts`
- Modify: `package.json`（`"service": "node --import tsx scripts/service.ts"`）

**Interfaces:**
- Consumes: `ServiceManager`、`systemRunner()`、`servicePaths`。
- Produces: `export async function runServiceCli(argv: string[], deps: ServiceDeps, io: { out(text: string): void; isTTY: boolean }): Promise<number>`（返回退出码）；`scripts/service.ts` 只组装真实依赖并调用它。
- 子命令：`install [--lan] [--import-dev-data | --no-import]`、`uninstall`、`start`、`stop`、`restart`、`status`、`logs [--lines N]`；全局 `--json`。未知子命令或参数 → 退出码 2，打印用法。
- 交互确认只在 `isTTY && !json` 时提供（`node:readline/promises`），提示：`发现开发数据 <source>，是否复制到 <target>？原目录不会改动 [y/N]`。
- 非 `--json` 输出：`status` 逐行显示安装/运行/PID/端口/数据目录/局域网/版本/健康/日志路径/problems；`restartNeeded` 时加一行 `已构建新版本，尚未重启，运行 pnpm service restart`。

- [ ] **Step 1: 写失败测试** `tests/service-cli.test.ts`（注入假依赖）：

```ts
test('status --json prints one JSON object with ok true', ...)
test('errors return non-zero and print { ok: false, error } in json mode', ...)
test('unknown subcommand prints usage and exits with 2', ...)
test('logs --lines limits output', ...)
test('non-tty install without import flag fails with the explicit-choice message', ...)
```

- [ ] **Step 2–4:** 确认失败 → 实现 → 本测试与 `pnpm check` 通过。
- [ ] **Step 5: Commit** — `feat(service): add pnpm service command line`

### Task 6: 开发端口

**Files:**
- Modify: `src/app/server.ts`, `vite.config.ts`, `package.json`（`"dev": "node --import tsx src/app/server.ts --dev"`）
- Create: `src/app/port.ts`, `tests/dev-port.test.ts`

**Interfaces:**
- Produces: `export function resolvePort(argv: readonly string[], env: NodeJS.ProcessEnv): number`（`port.ts`）：`env.DAILYBOT_PORT` 优先；否则含 `--dev` 时为 `DEV_PORT`（4318），否则 `SERVICE_PORT`（4317）；沿用现有 1024–65535 校验与错误信息 `Invalid DAILYBOT_PORT`。
- `vite.config.ts` 代理目标：`http://127.0.0.1:${process.env.DAILYBOT_PORT ?? 4318}`。

- [ ] **Step 1: 写失败测试**：`resolvePort` 三种情况与越界报错。
- [ ] **Step 2–4:** 确认失败 → 实现（`server.ts` 改用 `resolvePort(process.argv, process.env)`）→ 本测试与 `pnpm check` 通过。
- [ ] **Step 5: Commit** — `feat(app): default development backend to port 4318`

### Task 7: 文档与本机真实验收

**Files:**
- Create: `docs/operations/host-service-acceptance.md`
- Modify: `docs/operations/runbook.md`, `README.md`, `ROADMAP.md`

- [ ] **Step 1: 文档** — runbook 新增“本机后台服务”章节：安装（含复制开发数据的说明与两份数据的位置）、升级（`pnpm build` → `pnpm service restart`）、`status`/`logs`、卸载保留数据、端口 4317/4318 分工、运行行为表（设计文档第 7 节）、常见错误与处理（端口占用、数据目录被占用、路径失效）。README 快速开始加入 `pnpm service install`。ROADMAP R5-01 状态改为“已实现，待真实验收”（真实验收完成后再改为“已验证”）。
- [ ] **Step 2: 检查** — `pnpm check --style-only`、文档内相对链接全部存在。
- [ ] **Step 3: Commit** — `docs: document the local host service`
- [ ] **Step 4: 本机真实验收（需用户确认后执行，会在用户的 `~/Library/LaunchAgents` 写入服务定义）** — 按设计文档 9.2 的 7 项执行，其中注销/登录与睡眠两项由用户操作；每项记录命令、`pnpm service status --json` 输出（删除 PID 以外无关信息）与结论，写入 `host-service-acceptance.md`；全部通过后把 ROADMAP R5-01 改为“已验证”。
- [ ] **Step 5: Commit** — `docs: record local host service acceptance`
