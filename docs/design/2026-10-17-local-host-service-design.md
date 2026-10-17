# 本机后台服务设计（R5-01）

日期：2026-10-17 · 状态：待审阅 · 基线：`86b700b` · 关联：[ROADMAP.md](../../ROADMAP.md) M5a、[roadmap-backlog.md](../plans/roadmap-backlog.md) R5-01、[AGENTS.md](../../AGENTS.md)

## 1. 目标

不再需要打开终端运行 `pnpm start`：宿主在登录后自动启动、崩溃后自动重启，关掉浏览器也不影响 Routine。安装、启停、查看状态、卸载各一条命令；卸载不删除数据。这一步只覆盖这台 Mac，不涉及公网访问。之后的桌面端（R5-06）直接复用这里的服务和命令接口，不另起第二个宿主。

这是本机客户端三个子项目中的第一个，后续依次是 R5-03 备份与恢复、R5-06 桌面外壳。

### 已确认的决定

| # | 决定 |
|---|---|
| 1 | 服务直接运行这个仓库的构建产物；升级方式是 `pnpm build` 之后重启服务。 |
| 2 | 正式数据放在 `~/Library/Application Support/Dailybot/`；首次安装时提示是否复制仓库里的 `.dailybot/`；开发继续使用仓库里的副本。 |
| 3 | 服务使用端口 `4317`；`pnpm dev` 和 Vite 开发代理默认改用 `4318`。 |
| 4 | 实现为 `pnpm service` 命令行工具，管理 launchd 的 LaunchAgent，所有命令支持 `--json`。 |
| 5 | 默认只监听本机；`install --lan` 才开放同一局域网的手机访问（沿用现有配对机制）。 |

### 不在本次范围

备份与恢复命令（R5-03）、桌面应用与菜单栏（R5-06）、内置 Node 运行时、Windows、公网访问。

## 2. 现状

- 宿主入口 `src/app/server.ts` 从环境变量读取 `DAILYBOT_DATA_DIR`（默认 `.dailybot`）、`DAILYBOT_PORT`（默认 `4317`）、`DAILYBOT_BIND_HOST`、`DAILYBOT_ALLOWED_HOSTS`，收到 SIGINT/SIGTERM 时正常关闭。
- `src/api/routes.ts` 用 `resolve('dist/web')` 找界面文件，依赖当前工作目录。
- 每个数据目录由 `host-lock.sqlite` 的独占锁保证只有一个宿主。
- Routine 调度器每 1 秒执行一次（`src/bots/workspace.ts`），任务分发器每 75 毫秒执行一次（`src/tasks/dispatcher.ts`）。
- `vite.config.ts` 把 `/api` 固定代理到 `127.0.0.1:4317`。
- 本机工具链：Apple Silicon，macOS 27，Node 26，只有 Command Line Tools；本项目不需要 Xcode、Rust 或签名证书。

## 3. 文件位置与服务定义

### 3.1 固定位置

命名常量集中在 `src/service/paths.ts`：

| 项 | 位置 |
|---|---|
| 服务标签 | `com.dailybot.host` |
| 服务定义 | `~/Library/LaunchAgents/com.dailybot.host.plist` |
| 数据目录 | `~/Library/Application Support/Dailybot/`（权限 0700） |
| 日志 | `~/Library/Logs/Dailybot/host.log`、`host.err.log` |
| launchctl 域 | `gui/<uid>` |

### 3.2 服务定义内容

- `ProgramArguments`：安装时 Node 可执行文件的绝对路径（`process.execPath`），加上仓库 `dist/server/app/server.js` 的绝对路径。
- `WorkingDirectory`：仓库根目录。
- `EnvironmentVariables`：只有 `DAILYBOT_DATA_DIR`、`DAILYBOT_PORT=4317`、`DAILYBOT_BIND_HOST`（默认 `127.0.0.1`，`--lan` 时为 `0.0.0.0`）。**不包含任何密钥或凭据。**
- `RunAtLoad: true`、`KeepAlive: true`、`ThrottleInterval: 10`、`ExitTimeOut: 20`。
- `LimitLoadToSessionType: Aqua`：只在图形登录会话中加载。
- `StandardOutPath` / `StandardErrorPath`：指向 3.1 的日志文件。

## 4. 命令

入口 `scripts/service.ts`，在 `package.json` 中注册为 `pnpm service <命令>`。所有命令支持 `--json`：成功时输出 `{ ok: true, ... }`，失败时输出 `{ ok: false, error }` 并以非零退出码结束；非 `--json` 模式输出可读中文。

| 命令 | 行为 |
|---|---|
| `install [--lan] [--import-dev-data \| --no-import]` | 依次检查：构建产物 `dist/server/app/server.js` 与 `dist/web/index.html` 存在（否则提示先运行 `pnpm build`）；Node 版本 ≥ 24.19；端口 4317 空闲或正由本服务占用；数据目录的独占锁没有被其他宿主持有。然后按需复制开发数据（4.1），写服务定义，`launchctl bootstrap` 启动。已安装且配置相同时不做任何改动；配置不同时重写定义并重启。 |
| `uninstall` | `launchctl bootout` 并删除服务定义；**保留数据目录与日志**，输出它们的位置。 |
| `start` | 未加载时 `bootstrap`；已运行时不做改动。 |
| `stop` | `bootout`（否则 `KeepAlive` 会立刻把进程拉起）。 |
| `restart` | `launchctl kickstart -k`。 |
| `status` | 合并 launchd 状态（`launchctl print`）与 `GET /api/health`，输出：是否安装、是否运行、PID、端口、数据目录、是否开放局域网、正在运行的 commit 与构建时间、健康状态、日志路径。服务定义里的 Node 路径或仓库路径不存在时，提示重新运行 `pnpm service install`。磁盘上的构建信息与运行中服务的版本不同时，提示“已构建新版本，尚未重启，运行 `pnpm service restart`”。 |
| `logs [--lines N]` | 输出两份日志的末尾 N 行（默认 50）。 |

`install`、`start`、`restart` 执行前先做日志轮转（第 7 节）。

launchctl 调用通过可注入的执行器完成（`ServiceRunner`），便于测试替换；生成服务定义与“命令 → launchctl 参数”的映射都是纯函数。

### 4.1 首次复制开发数据

- 只在目标数据目录为空（或不存在）且仓库 `.dailybot/` 存在时提供。
- 交互式终端中询问；`--json` 模式不询问，必须显式传 `--import-dev-data` 或 `--no-import`，否则报错。
- 复制前对源目录尝试获取与宿主相同的独占锁；如果 `pnpm dev` 正在使用，拒绝并提示先停止它，避免复制到写了一半的数据库。
- 复制源目录的全部文件（包括数据库 WAL 文件和凭据文件），目标目录权限 0700；原目录不移动、不删除。复制后两份数据各自独立。

## 5. 健康检查与构建信息

### 5.1 `GET /api/health`

```ts
{
  ok: boolean;
  reasons: string[];              // ok 为 false 时的可读原因
  version: { commit: string; builtAt: string; dirty: boolean } | null;
  schemaVersion: number;
  uptimeSec: number;
  scheduler: { routineTickAt: string | null; dispatcherTickAt: string | null };
}
```

- Routine 调度器或任务分发器最近一次执行距今超过 `SCHEDULER_STALL_MS = 30_000` 时，`ok` 为 `false`，`reasons` 写明是哪一个。
- 不返回数据目录路径、凭据或任务内容；与其他接口一样经过设备访问检查（本机请求直接通过，局域网只允许已配对设备）。
- `WorkspaceService` 与 `Dispatcher` 各新增一个只读的“最近一次执行时间”，不改变调度行为。

### 5.2 构建信息

- `pnpm build` 额外写出 `dist/build-info.json`：`{ commit, builtAt, dirty }`，`dirty` 表示构建时工作区有未提交改动。
- 宿主启动时读取它并通过健康检查返回；文件缺失时 `version` 为 `null`，不影响启动。

## 6. 开发端口

- `pnpm dev` 改为传入 `--dev` 参数；`server.ts` 在带 `--dev` 时默认端口为 `4318`，否则为 `4317`；`DAILYBOT_PORT` 始终优先。
- `vite.config.ts` 的代理目标改为 `http://127.0.0.1:${process.env.DAILYBOT_PORT ?? 4318}`。
- 开发数据目录仍是仓库 `.dailybot/`。
- `pnpm start` 仍使用 `4317`；服务运行时手动 `pnpm start` 会因端口占用而失败，runbook 说明正式使用请用 `pnpm service`。

## 7. 运行行为、升级与日志

| 情况 | 行为 |
|---|---|
| 关闭浏览器或终端 | 不受影响，Routine 照常到点执行 |
| 登录 | 自动启动 |
| 进程崩溃 | launchd 10 秒后重启；任务按现有持久记录恢复 |
| 停止或卸载 | launchd 发送 SIGTERM，宿主正常关闭；20 秒未退出则强制结束，重启后按现有规则恢复 |
| 睡眠 | 不运行；唤醒后错过的 Routine 合并补跑一次（现有行为） |
| 关机或注销 | 不运行。这不等于“合上电脑也执行”，那需要 M5b 的独立宿主 |

- **升级**：`pnpm build` → `pnpm service restart`。带数据库迁移的新版本沿用现有迁移框架的自动备份与失败回滚；完整的备份恢复命令属于 R5-03。重启失败时 `status` 显示失败并指向错误日志；回退方式是检出上一个 commit、`pnpm build`、重启。
- **日志轮转**：`install`、`start`、`restart` 前检查两份日志，超过 `LOG_ROTATE_BYTES = 10 * 1024 * 1024` 时把当前文件改名为 `.1`（只保留一代）。日志继续遵守不输出密钥、令牌和私人聊天内容的规定。

## 8. 文件结构

| 文件 | 职责 |
|---|---|
| `src/service/paths.ts`（新） | 标签、目录、日志、端口等常量与路径计算（以 HOME 为参数，便于测试） |
| `src/service/plist.ts`（新） | 生成服务定义 XML 的纯函数 |
| `src/service/launchctl.ts`（新） | `ServiceRunner` 接口、真实执行器、命令到 launchctl 参数的映射 |
| `src/service/manager.ts`（新） | install/uninstall/start/stop/restart/status/logs 的编排、开发数据复制、日志轮转 |
| `src/app/health.ts`（新） | 健康检查结果的计算 |
| `scripts/service.ts`（新） | 命令行入口与参数解析 |
| `scripts/build-info.ts`（新） | 构建时写出 `dist/build-info.json` |
| `src/app/server.ts`、`src/api/routes.ts`、`src/bots/workspace.ts`、`src/tasks/dispatcher.ts`、`vite.config.ts`、`package.json` | `--dev` 端口、健康接口、执行时间、代理端口、脚本注册 |
| `docs/operations/runbook.md`、`README.md` | 本机后台服务章节与快速开始 |

## 9. 测试与验收

### 9.1 自动测试

所有测试使用临时 HOME 和临时数据目录，不触碰真实的 `~/Library` 或 launchd。

| 范围 | 用例 |
|---|---|
| 服务定义 | 快照对比；`--lan` 的差异；不出现任何凭据类环境变量 |
| launchctl 映射 | 每个命令对应的 `bootstrap` / `bootout` / `kickstart -k` / `print` 参数与域 `gui/<uid>` |
| 命令编排（注入假的 launchctl 和健康接口） | 相同配置重复安装不做改动；配置不同时重写并重启；缺少构建产物时拒绝；端口被其他程序占用时拒绝；数据目录被其他宿主锁定时拒绝；卸载保留数据和日志；`--json` 的输出结构与非零退出码 |
| 开发数据复制 | 源目录被锁定时拒绝；未锁定时完整复制且原目录不变；目标非空时不提供复制；`--json` 下未显式选择时报错 |
| 日志轮转 | 超过阈值改名为 `.1`，旧的 `.1` 被覆盖；未超过时不变 |
| 版本比较 | 磁盘构建信息与运行版本不同时给出提示；构建信息缺失时显示未知版本 |
| 健康检查 | 正常；调度器停滞超过 30 秒时 `ok: false` 且带原因；未配对的局域网请求被拒绝 |
| 开发端口 | 带 `--dev` 时默认 4318；`DAILYBOT_PORT` 优先 |

### 9.2 本机真实验收

结果写入 `docs/operations/` 的验收记录：

1. `pnpm service install`（选择是否复制开发数据），打开 `http://127.0.0.1:4317` 能看到数据。
2. 注销后重新登录，服务自动恢复。
3. `kill -9` 宿主进程，launchd 自动重启，进行中的任务恢复。
4. 创建一个几分钟后的一次性 Routine，关闭浏览器，到点照常执行。
5. 让电脑睡眠跨过某个 Routine 时间，唤醒后补跑一次。
6. 修改代码后 `pnpm build` + `pnpm service restart`，`status` 显示的版本更新。
7. `pnpm service uninstall` 后数据目录和日志仍在。

## 10. 风险

| 风险 | 应对 |
|---|---|
| 升级 Node 或删除 Node 后服务定义里的路径失效 | `status` 检查该路径是否存在并给出“重新运行 `pnpm service install`”的提示 |
| 移动仓库目录后路径失效 | 同上 |
| 开发与正式数据分离后用户混淆 | runbook 写清两份数据的位置与用途；`status` 显示正式数据目录 |
| 手动运行 `pnpm start` 与服务争用端口 | 端口占用时给出可读提示；runbook 说明 |
| 服务运行在未提交改动的构建上 | 构建信息记录 `dirty`，`status` 显示 |
