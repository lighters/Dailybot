2026-11-13 起，安装包和更新由公开仓库 `lighters/Dailybot-Releases` 提供，
客户端匿名检查更新，不需要 GitHub 只读令牌。下文里的私有仓库更新方式是当时的方案。

# 桌面客户端与每日发布实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付一个开箱即用、可应用内更新的 macOS 客户端（Tauri 2），以及每次迭代结束运行一次的 `pnpm release`。

**Architecture:** 宿主仍是现有 Node 进程，由 R5-01 的 launchd 服务托管；客户端把固定版本的 Node、`dist/` 与生产依赖放进 `Dailybot.app/Contents/Resources/host/`，用这套载荷执行已有的 service CLI 来安装和启停宿主。Rust 侧负责窗口、菜单栏、私有仓库 feed 查询，以及“停止 → 快照 → 替换 → 确认 / 回滚”的更新状态机。`pnpm release` 在本机构建、签名，并以“草稿 → 上传 → 生成 `latest.json` → 正式发布”的顺序发布到 GitHub Releases。

**Tech Stack:** TypeScript / Node 24 / Vitest（宿主与发布脚本）；Tauri 2、Rust、`tauri-plugin-updater`、`tauri-plugin-dialog`、`tauri-plugin-notification`、`keyring`、`reqwest`（客户端）；`gh` CLI。

**Spec:** [docs/design/2026-10-19-desktop-client-release-design.md](../design/2026-10-19-desktop-client-release-design.md)

## Global Constraints

- 只做 macOS Apple Silicon（Tauri 平台键 `darwin-aarch64`）；Linux / Windows / 移动端不写占位代码、不出现不能用的按钮。
- 不签名、不公证；`tauri.conf.json` 的 `bundle.macOS.signingIdentity` 为 `"-"`（ad-hoc）。
- 版本号 `0.YYYYMMDD.N`，日期按 `Asia/Shanghai`，tag 为 `v0.YYYYMMDD.N`；版本号只在构建时注入，不产生改版本号的提交。
- 发布到私有仓库 `lighters/Dailybot` 的 Releases；只由本机 `pnpm release` 发布。
- 应用标识 `com.dailybot.desktop`；Keychain 中客户端令牌：服务 `com.dailybot.desktop`、账户 `github-release-token`；发布签名私钥：服务 `com.dailybot.release`、账户 `tauri-signing-key`。
- 更新状态目录 `~/Library/Application Support/Dailybot Updates/`，其中 `pending-update.json`、`snapshots/pre-<版本>-<时间>/`、`previous-app/Dailybot.app`、失败保留 `failed-<时间>`；快照目录 0700。
- 常量：`UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000`、`UPDATE_CONFIRM_TIMEOUT_MS = 60_000`、`UPDATE_SNAPSHOT_KEEP = 3`、启动页健康等待 30 秒（`HOST_START_TIMEOUT_MS = 30_000`）、停止等待沿用 `EXIT_TIMEOUT_SEC = 20`。
- `NODE_RUNTIME_VERSION = '24.19.0'`，从 `https://nodejs.org/dist/v24.19.0/` 下载 `node-v24.19.0-darwin-arm64.tar.gz`，按同目录 `SHASUMS256.txt` 校验。
- 令牌、签名私钥不进入命令行参数、日志、磁盘文件或提交；开发代理不输入、不读取它们的内容。
- 新依赖锁定精确版本（npm 写入 `pnpm-lock.yaml`，Rust 写入 `Cargo.lock`），必要性写进提交正文。
- AGENTS.md 代码标准：新行 ≤ 140 字符、无 `any` / `as unknown as`、用户可见错误为可读中文、Conventional Commits、每次提交前 `pnpm check`。
- 测试不使用用户的 `.dailybot/` 或正式数据目录；每个测试用独立 `mkdtemp` 目录。

## Review Focus

1. **从下载的 `.dmg` 安装（带 quarantine 属性）后，launchd 拉起应用内的 Node**：预期宿主正常启动。由 Task 10 真实验收第 1 项检查 `xattr -p com.apple.quarantine` 与 `host.err.log`，不通过则记录并在运行说明给出处理方式。
2. **在 DMG 挂载卷或被 App Translocation 的路径直接运行**：路径是临时的，服务定义不能指向它。预期客户端拒绝安装服务，并提示先拖到“应用程序”。测试放在 Task 4 的 `decide_startup`。
3. **4317 端口已被仓库里的 `pnpm start` 占用**：预期启动页显示 service CLI 返回的中文错误，而不是一直转圈。测试放在 Task 4。
4. **数据目录不是默认值且路径含空格**（例如 `--data-dir` 指定的个人环境）：预期接管、快照、回滚都沿用原目录。测试放在 Task 4 与 Task 6。
5. **令牌在两次检查之间失效（401）**：预期菜单显示“更新令牌无效”，不重复发通知、不影响其他功能。测试放在 Task 5。

---

### Task 1: 构建信息加入版本号

**Files:**
- Modify: `src/app/build-info.ts`、`scripts/build-info.ts`、`src/app/health.ts`（`isBuildInfo`、`activeTasks`）、`src/app/bootstrap.ts:139`、`src/service/manager.ts`（`restartNeeded`）、`src/service/cli.ts`（status 文本输出）
- Test: `tests/host-health.test.ts`、`tests/service-manager.test.ts`、新增 `tests/build-info.test.ts`

**Interfaces:**
- Produces: `interface BuildInfo { version: string; commit: string; builtAt: string; dirty: boolean }`；`export const DEV_VERSION = 'dev'`；`readBuildInfo(distDir): BuildInfo | null` 对缺 `version` 的旧文件返回 `version: 'dev'`；`parseHealthReport` 对缺 `version.version` 的旧宿主同样补 `'dev'`。`/api/health` 的 `version.version` 是 Task 7 确认更新的依据。`HealthReport` 增加 `activeTasks: number`（`HealthInput` 同名字段，由 `bootstrap.ts` 传入当前未结束的任务数；`parseHealthReport` 对缺该字段的旧宿主返回 `0`），供更新对话框提示。

- [ ] **Step 1: 写失败测试**
  - `build-info.test.ts`：`readBuildInfo reads version written by the build`（写入含 `version: '0.20261019.0'` 的文件，读回相等）；`readBuildInfo treats a file without version as dev`。
  - `host-health.test.ts`：`parseHealthReport accepts an old host without version field and reports dev`。
  - `host-health.test.ts`：`computeHealth reports the active task count`。
  - `service-manager.test.ts`：`status asks for restart when only the version differs`（commit、builtAt 相同，version 不同 → `restartNeeded: true`）。
- [ ] **Step 2: 运行 `pnpm vitest run tests/build-info.test.ts tests/host-health.test.ts tests/service-manager.test.ts`**，预期失败。
- [ ] **Step 3: 实现**：`scripts/build-info.ts` 写入 `version: process.env.DAILYBOT_VERSION ?? DEV_VERSION`；`restartNeeded` 比较加入 `version`；`pnpm service status` 文本输出在 commit 前显示版本号。
- [ ] **Step 4: 运行同一命令通过，再运行 `pnpm check`**，预期全部通过。
- [ ] **Step 5: 提交** `feat(app): report the release version in build info and health`

### Task 2: 宿主可以从任意载荷目录运行

**Files:**
- Modify: `src/api/routes.ts:508`、`src/service/manager.ts`（`ServiceStatus` 加 `source`）、`src/service/cli.ts`（status 输出）、`scripts/service.ts`
- Create: `src/service/run.ts`、`src/service/bin.ts`
- Test: `tests/service-manager.test.ts`、`tests/service-cli.test.ts`、`tests/http.test.ts`

**Interfaces:**
- Produces:
  - `webRootFor(moduleUrl: string): string`（`routes.ts` 内部，按 `dist/server/api/routes.js` 的位置解析到 `dist/web`），替换 `resolve('dist/web')`。
  - `runService(argv: string[], repoRoot: string): Promise<number>`（`src/service/run.ts`，原 `scripts/service.ts` 的依赖组装整体搬入；`devDataDir` 仍为 `join(repoRoot, '.dailybot')`）。
  - `src/service/bin.ts`：编译后位于 `dist/server/service/bin.js`，以自身位置上溯三级为 `repoRoot` 调用 `runService`。客户端执行 `<host>/node/bin/node <host>/dist/server/service/bin.js <命令> --json`。
  - `ServiceStatus.source: 'app' | 'repo'`：`repoRoot` 含 `.app/Contents/Resources/` 时为 `app`。文本输出“托管方：客户端 / 仓库”。
- [ ] **Step 1: 写失败测试**
  - `http.test.ts`：`serves the web index when the working directory is elsewhere`（`process.chdir` 到临时目录后请求 `/`，返回 `index.html`；测试结束恢复工作目录）。
  - `service-manager.test.ts`：`status reports app source for a bundled payload root` 与 `status reports repo source for a checkout`。
  - `service-cli.test.ts`：`status text shows who owns the service`。
- [ ] **Step 2: 运行这三个测试文件**，预期失败。
- [ ] **Step 3: 实现上述接口**；`scripts/service.ts` 只剩一行调用 `runService(process.argv.slice(2), repoRoot)` 并设置 `process.exitCode`。
- [ ] **Step 4: 验证**：`pnpm check` 通过；`pnpm build && node dist/server/service/bin.js status --json` 输出 `"ok":true` 且 `source` 为 `repo`。
- [ ] **Step 5: 提交** `refactor(app): run the host and service CLI from any payload root`

### Task 3: 组装宿主载荷

**Files:**
- Create: `scripts/payload.ts`（纯函数）、`scripts/package-payload.ts`（入口）
- Modify: `package.json`（脚本 `"payload": "node --import tsx scripts/package-payload.ts"`）、`.gitignore`（`desktop/.cache/`、`desktop/payload/`）
- Test: `tests/payload.test.ts`

**Interfaces:**
- Produces:
  - `NODE_RUNTIME_VERSION = '24.19.0'`；`nodeArchiveName(version: string): string` → `node-v24.19.0-darwin-arm64.tar.gz`。
  - `expectedSha256(shasums: string, fileName: string): string`（找不到时抛出 `Error('SHASUMS256.txt 中没有 <文件名>')`）。
  - 入口产物目录 `desktop/payload/host/`：`node/bin/node`、`dist/`、`node_modules/`、`package.json`。Task 4 的 `tauri.conf.json` 把它映射为资源 `host`。
- [ ] **Step 1: 写失败测试**：`nodeArchiveName builds the darwin-arm64 archive name`；`expectedSha256 finds the matching line`；`expectedSha256 rejects a missing file name`。
- [ ] **Step 2: 运行 `pnpm vitest run tests/payload.test.ts`**，预期失败。
- [ ] **Step 3: 实现入口**，按顺序执行：
  1. 缓存不存在时，下载归档和 `SHASUMS256.txt` 到 `desktop/.cache/`；对归档计算 sha256，不一致就删除缓存文件并失败。
  2. 只解出 `bin/node`。
  3. 复制 `dist/`。
  4. 在暂存目录放入 `package.json`、`pnpm-lock.yaml`，运行 `pnpm install --prod --frozen-lockfile --ignore-scripts --config.node-linker=hoisted`。这里替代 `pnpm deploy`（pnpm 10 下需要 workspace），设计文档第 6 节已同步。
  5. 原子替换 `desktop/payload/host/`。
- [ ] **Step 4: 验证**：`pnpm build && pnpm payload` 后，`desktop/payload/host/node/bin/node --version` 输出 `v24.19.0`；`desktop/payload/host/node/bin/node desktop/payload/host/dist/server/service/bin.js status --json` 输出合法 JSON；`pnpm check` 通过。
- [ ] **Step 5: 提交** `feat(app): assemble a self-contained host payload`

### Task 4: Tauri 外壳、宿主接管与启动页

开始前先征得用户同意安装 Rust（`rustup`，stable）。若用户不同意，本任务及之后的 Rust 任务停止，Task 8、9 中不依赖 Rust 的部分可以继续。

**Files:**
- Modify: `package.json`（开发依赖 `@tauri-apps/cli` 精确版本，脚本 `"tauri": "tauri"`）、`.gitignore`（`desktop/src-tauri/target/`）
- Create:
  - `desktop/src-tauri/Cargo.toml`、`build.rs`、`tauri.conf.json`、`capabilities/default.json`
  - `desktop/src-tauri/src/main.rs`、`src/host.rs`、`src/tray.rs`
  - `desktop/ui/index.html`（启动页）

**Interfaces:**
- Consumes: Task 2 的 `bin.js` 与 `status --json` 字段 `installed / running / dataDir / lan / port / source / health / problems`；失败时的 `{ ok: false, error }`。
- Produces（`host.rs`）：
  - `struct ServiceStatus { installed: bool, running: bool, data_dir: String, lan: bool, port: u16, source: Source, health_ok: bool, version: Option<String> }`，`fn parse_status(json: &str) -> Result<ServiceStatus, HostError>`。
  - `enum StartupDecision { Ready, Install { data_dir: Option<String>, lan: bool }, ConfirmTakeover { data_dir: String, lan: bool }, NeedsMove }`，`fn decide_startup(status: Option<&ServiceStatus>, payload_root: &Path) -> StartupDecision`。规则：
    - 路径在 `/Volumes/` 下或含 `AppTranslocation` → `NeedsMove`；
    - 未安装 → `Install { data_dir: None, .. }`；
    - `source == Repo` → `ConfirmTakeover`（沿用原 `data_dir` 与 `lan`）；
    - 指向本载荷 → 运行中则 `Ready`，否则 `Install`（沿用原值）。
  - `struct HostCli { node: PathBuf, bin: PathBuf }`，方法 `status() / install(data_dir: Option<&str>, lan: bool) / start() / stop() / uninstall()`，均返回 `Result<_, HostError>`；`HostError::Cli(String)` 携带 CLI 的中文 `error`。
  - `fn wait_healthy(port: u16, timeout: Duration, probe: impl Fn(u16) -> Option<HealthSummary>) -> Option<HealthSummary>`，`struct HealthSummary { ok: bool, version: String }`。
- [ ] **Step 1: 搭建骨架**：`tauri.conf.json` 设 `identifier: com.dailybot.desktop`、`bundle.resources: { "../payload/host": "host" }`、`signingIdentity: "-"`、`createUpdaterArtifacts: true`、窗口初始 URL 为本地 `index.html`。`capabilities/default.json` 只授权本地启动页调用 `host_state` 和 `retry_startup` 两个命令，远程的 `http://127.0.0.1:4317` 页面没有任何 IPC 权限。运行 `cargo build --manifest-path desktop/src-tauri/Cargo.toml`，预期成功。
- [ ] **Step 2: 写失败测试（`host.rs` 内 `#[cfg(test)]`）**
  - `parse_status_reads_cli_json`；
  - `cli_error_json_becomes_cli_error`（`{"ok":false,"error":"端口 4317 已被其他程序占用"}` → `HostError::Cli` 原文）；
  - `decide_needs_move_inside_dmg_or_translocation`；
  - `decide_takeover_keeps_custom_data_dir_with_spaces`（`/Users/x/Library/Application Support/Dailybot/personal env` 原样保留）；
  - `decide_ready_when_running_from_this_payload`；
  - `wait_healthy_gives_up_after_timeout`（探测函数总是返回 `None`，超时 0.2 秒）。
- [ ] **Step 3: 运行 `cargo test --manifest-path desktop/src-tauri/Cargo.toml`**，预期失败。
- [ ] **Step 4: 实现 `host.rs`**，再实现 `main.rs` 的启动流程：
  1. `status` → `decide_startup`；
  2. 遇到 `ConfirmTakeover` 用原生对话框询问“将改由客户端托管宿主”，否决则退出；遇到 `NeedsMove` 显示“请先把 Dailybot 拖到‘应用程序’再打开”；
  3. 需要时 `install`，然后 `wait_healthy(HOST_START_TIMEOUT_MS)`；
  4. 成功就把窗口导航到 `http://127.0.0.1:<port>`；失败在启动页显示错误原文、日志目录和“重试”。
  
  `tray.rs` 提供状态、版本、“检查更新”（Task 7 接入，之前不显示）、“更新设置”（Task 5 接入，之前不显示）、“打开日志目录”、“卸载后台服务”（确认后 `uninstall` 再退出）、“退出”。关闭窗口只隐藏窗口，“退出”不停止宿主。
- [ ] **Step 5: 运行 `cargo test`**，预期通过。
- [ ] **Step 6: 手动验证**：`pnpm build && pnpm payload && pnpm tauri build` 生成 `.app`。用临时 HOME 之外的方式运行有风险，因此验证时先 `pnpm service status --json` 记录现有服务配置，然后打开 `.app`：确认出现接管提示、接管后 `status` 显示 `source: app` 且数据目录不变、界面可用。验证结束在仓库中运行 `pnpm service install --no-import`（加原有的 `--data-dir` / `--lan`）恢复为仓库托管，并确认 `status` 回到 `repo`。
- [ ] **Step 7: 提交** `feat(desktop): add the Tauri shell that hosts the launchd service`（正文写明 Tauri 及插件的必要性与替代方案 Electron / 纯启动器的取舍，引用设计文档）

### Task 5: 更新令牌与 feed 查询

**Files:**
- Create: `desktop/src-tauri/src/feed.rs`、`desktop/src-tauri/src/token.rs`、`desktop/ui/settings.html`
- Modify: `desktop/src-tauri/src/tray.rs`（显示“更新设置”与更新状态行）、`capabilities/default.json`（设置页的 `save_token`、`clear_token`、`token_configured`）

**Interfaces:**
- Produces（`feed.rs`）：
  - `enum FeedError { NoToken, Unauthorized, Network, NotFound, BadManifest }`，以及 `fn status_message(&FeedError) -> &'static str`。文案：未设置 → “自动更新未设置”；401/403 → “更新令牌无效或已过期，请在更新设置中重新填写”；网络 → “无法连接 GitHub，稍后自动重试”；404 → “还没有发布的版本”；格式错误 → “更新信息格式错误”。
  - `fn classify_status(code: u16) -> Option<FeedError>`（2xx → `None`）。
  - `fn manifest_asset_url(release_json: &str) -> Result<String, FeedError>`（在 `assets` 中按 `name == "latest.json"` 找 `url`）。
  - `async fn latest_manifest_url(token: &str) -> Result<String, FeedError>`：请求 `https://api.github.com/repos/lighters/Dailybot/releases/latest`，头 `Accept: application/vnd.github+json`、`Authorization: Bearer <token>`、`User-Agent: Dailybot-desktop`。
- Produces（`token.rs`）：`fn load() -> Option<String>`、`fn save(token: &str) -> Result<(), String>`、`fn clear()`，用 `keyring` crate（`apple-native`）访问服务 `com.dailybot.desktop`、账户 `github-release-token`。设置页只显示“已设置 / 未设置”，从不回显令牌。
- [ ] **Step 1: 写失败测试**：
  - `classify_maps_401_and_403_to_unauthorized`；
  - `classify_maps_404_to_not_found`；
  - `manifest_asset_url_picks_latest_json`；
  - `manifest_asset_url_without_asset_is_bad_manifest`；
  - `same_error_twice_notifies_once`：`fn should_notify(prev: Option<&FeedError>, next: &FeedError) -> bool`，同类错误连续出现只通知一次。
- [ ] **Step 2: 运行 `cargo test`**，预期失败。
- [ ] **Step 3: 实现**；错误只记录分类与状态码，不记录响应正文和令牌。
- [ ] **Step 4: 运行 `cargo test`**，预期通过。
- [ ] **Step 5: 手动验证（由用户自己粘贴令牌）**：未设置时菜单显示“自动更新未设置”；用户在设置页粘贴令牌后显示“已设置”；`security find-generic-password -s com.dailybot.desktop -a github-release-token` 能找到条目（不加 `-w`，不读取内容）。
- [ ] **Step 6: 提交** `feat(desktop): store the update token in Keychain and query the release feed`

### Task 6: 更新状态机（快照、确认、回滚、中断恢复）

**Files:**
- Create: `desktop/src-tauri/src/update_state.rs`

**Interfaces:**
- Consumes: Task 4 的 `HostCli`、`wait_healthy`、`HealthSummary`。
- Produces：
  - `struct Pending { target: String, previous: String, data_dir: PathBuf, snapshot: PathBuf, phase: Phase, rolled_back: bool }`，`enum Phase { Prepared, Installed }`，以 JSON 存为 `<updates_root>/pending-update.json`。
  - `fn snapshot_data_dir(data_dir: &Path, updates_root: &Path, target: &str, now: &str) -> io::Result<PathBuf>`：复制整个目录，保留文件权限，快照目录 0700。
  - `fn prune_snapshots(updates_root: &Path, keep: usize)`：按名称时间保留最近 `UPDATE_SNAPSHOT_KEEP = 3` 份。
  - `fn save_previous_app(app_path: &Path, updates_root: &Path) -> io::Result<()>`。
  - `fn restore_data_dir(data_dir: &Path, snapshot: &Path, now: &str) -> io::Result<PathBuf>`：先把当前目录改名为同级的 `failed-<时间>`，再复制快照回原路径，返回保留目录的位置。
  - `enum StartupAction { None, Confirm(Pending), ResumeOld(Pending), Rollback(Pending), RolledBack(Pending) }`，`fn on_startup(pending: Option<Pending>, running_version: &str) -> StartupAction`。规则：
    - 无标记 → `None`；
    - `Prepared` 且当前版本等于 `previous`（替换前中断）→ `ResumeOld`：启动旧宿主并删除标记；
    - `rolled_back` 且当前版本等于 `previous`（回退后旧应用重新启动）→ `RolledBack`：正常启动并提示“更新失败，已回退到 x”，删除标记；
    - 当前版本等于 `target` → `Confirm`；
    - 其他情况 → `Rollback`。
  - `enum ConfirmOutcome { Updated, RolledBack { kept: PathBuf }, RollbackFailed { snapshot: PathBuf } }`。
- [ ] **Step 1: 写失败测试（临时目录，探测函数可注入）**：
  - `snapshot_copies_everything_and_keeps_modes`（含 `credentials.json` 0600 和含空格的目录名）；
  - `prune_keeps_three_newest`；
  - `restore_moves_current_aside_then_copies_snapshot`；
  - `startup_without_marker_does_nothing`；
  - `startup_interrupted_before_install_resumes_old`；
  - `startup_on_target_version_confirms`；
  - `startup_on_unexpected_version_rolls_back`；
  - `startup_after_rollback_reports_rollback`；
  - `marker_roundtrips_through_json`。
- [ ] **Step 2: 运行 `cargo test`**，预期失败。
- [ ] **Step 3: 实现上述函数**，均为不依赖 Tauri 的纯文件系统逻辑。
- [ ] **Step 4: 运行 `cargo test`**，预期通过。
- [ ] **Step 5: 提交** `feat(desktop): add the update snapshot, confirm and rollback state machine`

### Task 7: 接入更新：检查、提示、安装、确认

**Files:**
- Create: `desktop/src-tauri/src/updater.rs`
- Modify: `desktop/src-tauri/src/main.rs`、`tray.rs`、`Cargo.toml`（`tauri-plugin-updater`、`tauri-plugin-dialog`、`tauri-plugin-notification`）、`tauri.conf.json`（`plugins.updater.pubkey`：用户生成密钥后由其提供的公钥）

**Interfaces:**
- Consumes: Task 5 的 `latest_manifest_url`、`token::load`、`should_notify`、`status_message`；Task 6 的全部函数；Task 4 的 `HostCli`。
- Produces: `async fn check(app: &AppHandle) -> CheckResult`、`async fn apply(app: &AppHandle, update: Update) -> Result<(), String>`。
- [ ] **Step 1: 一次性准备（用户执行）**：
  1. 用户运行 `pnpm tauri signer generate -w <临时路径>`；
  2. 用户用 `security add-generic-password -s com.dailybot.release -a tauri-signing-key -w`（交互式输入，不放在参数中）把私钥内容存入 Keychain，然后删除临时私钥文件；
  3. 用户把 `.pub` 内容交给代理写入 `tauri.conf.json`；私钥备份方式写进运行说明（Task 10）。
- [ ] **Step 2: 实现 `check`**：用 `updater_builder().endpoints(vec![manifest_url]).header("Authorization", "Bearer …").header("Accept", "application/octet-stream")` 检查。启动时检查一次，之后每 `UPDATE_CHECK_INTERVAL_MS` 检查；菜单可手动触发。发现新版本时发通知并显示“更新到 <版本>”。
- [ ] **Step 3: 实现 `apply`**，顺序固定：
  1. `download`（插件校验签名）；
  2. 写 `Pending { phase: Prepared }`；
  3. `HostCli::stop`；
  4. `snapshot_data_dir`；
  5. `save_previous_app`；
  6. `install(bytes)`；
  7. 标记改为 `Installed`；
  8. `app.restart()`。
  
  第 3–6 步任一失败：删除标记、`HostCli::start`、提示“更新失败：<原因>”。对话框显示版本、`notes`（含 `changes/` 链接）；`health.activeTasks > 0` 时加一句“正在运行的 N 个任务会在重启后从原处继续”。点“稍后”后本次运行不再弹窗，菜单栏入口保留。
- [ ] **Step 4: 在启动流程最前面接入 `on_startup`**：
  - `Confirm`：`install` 后 `wait_healthy(UPDATE_CONFIRM_TIMEOUT_MS)`，要求版本等于目标；成功则删除标记、`prune_snapshots`、通知“已更新到 x”。
  - `Rollback` 或确认失败：
    1. `stop`；
    2. `restore_data_dir`；
    3. 用 `previous-app` 替换当前应用（先复制到同目录临时名，再交换改名）；
    4. 标记写入 `rolled_back: true`，用 `open -n` 启动旧应用并退出当前进程；旧应用得到 `RolledBack`。
  - 回滚中任一步失败：提示“回退未完成”，并给出快照与日志位置。
- [ ] **Step 5: 运行 `cargo test`**，预期通过；端到端更新留到 Task 10 用真实发布验证。
- [ ] **Step 6: 提交** `feat(desktop): check, install and confirm updates with rollback`

### Task 8: 发布逻辑（纯函数）

**Files:**
- Create: `scripts/release/version.ts`、`scripts/release/manifest.ts`、`scripts/release/preflight.ts`、`scripts/release/notes.ts`
- Test: `tests/release-version.test.ts`、`tests/release-manifest.test.ts`、`tests/release-preflight.test.ts`、`tests/release-notes.test.ts`

**Interfaces:**
- Produces：
  - `nextVersion(now: Date, tags: string[]): string`（上海日期；`tags` 为 `git tag --list 'v0.*'` 的结果）。
  - `buildManifest(input: { version: string; notes: string; pubDate: string; assetApiUrl: string; signature: string }): string`，生成第 5.1 节格式，平台键只有 `darwin-aarch64`。
  - `interface ReleaseEnv { branch: string; dirty: boolean; headSha: string; remoteSha: string; ghReady: boolean; signingKeyPresent: boolean }`，`preflightProblems(env: ReleaseEnv): string[]`，中文问题列表；为空表示可以发布。`pnpm check` 由入口单独执行。
  - `releaseNotes(subjects: string[], changesPage: string | null): string`；`changesPage` 为 `changes/` 下当天（上海日期）文件名中日期最新的那个，没有则为 `null`。
- [ ] **Step 1: 写失败测试**：
  - `nextVersion` 三条：`starts at 0 on a new Shanghai day`、`increments N for a second release the same day`、`uses the Shanghai date at 2026-10-19T16:30Z (already 10-20)` → `0.20261020.0`；
  - `buildManifest writes the darwin-aarch64 entry`；
  - `preflight` 四条：不在 `main`、工作区不干净、`HEAD` 与 `origin/main` 不同、缺签名私钥，各返回对应中文问题；全部满足返回 `[]`；
  - `releaseNotes` 两条：有 / 没有 changes 页面。
- [ ] **Step 2: 运行这四个测试文件**，预期失败。
- [ ] **Step 3: 实现。**
- [ ] **Step 4: 运行通过，再运行 `pnpm check`**，预期通过。
- [ ] **Step 5: 提交** `feat(release): compute versions, manifests and release preflight`

### Task 9: `pnpm release` 入口

**Files:**
- Create: `scripts/release.ts`
- Modify: `package.json`（`"release": "node --import tsx scripts/release.ts"`）

**Interfaces:**
- Consumes: Task 8 的四个模块；Task 3 的 `pnpm payload`；Task 4 的 `pnpm tauri build`。
- 产物路径：`desktop/src-tauri/target/release/bundle/dmg/Dailybot_<版本>_aarch64.dmg`、`bundle/macos/Dailybot.app.tar.gz`、`Dailybot.app.tar.gz.sig`。以实际 Tauri 输出为准，在入口中集中为常量。
- [ ] **Step 1: 实现入口**，顺序固定：
  1. 收集 `ReleaseEnv`（`git`、`gh auth status`；签名私钥只检查是否存在，用 `security find-generic-password -s com.dailybot.release -a tauri-signing-key`，不加 `-w`），`preflightProblems` 非空即退出。
  2. 运行 `pnpm check` 与 `cargo test --manifest-path desktop/src-tauri/Cargo.toml`。
  3. 计算版本；在 `DAILYBOT_VERSION` 下依次运行 `pnpm build`、`pnpm payload`。
  4. 读取私钥（`-w`，只存在内存中），作为 `TAURI_SIGNING_PRIVATE_KEY` 传给 `pnpm tauri build --config '{"version":"<版本>"}'` 子进程；子进程输出不打印环境变量。
  5. 发布：`git tag` 并推送 → `gh release create <tag> --draft --notes-file <临时文件>` → `gh release upload` 三个产物 → `gh api repos/lighters/Dailybot/releases/<id>/assets` 取 `.app.tar.gz` 的 `url` → `buildManifest` 写临时 `latest.json` 并上传 → `gh release edit <tag> --draft=false`。
  6. 读回：`gh api repos/lighters/Dailybot/releases/latest`，核对 `tag_name`、四个资产齐全；再用 `git ls-remote origin refs/tags/<tag>` 核对指向本地 `HEAD`。不一致时输出差异并以非零退出，不删除已发布的版本。
  
  第 5 步任一步失败：删除草稿 Release、远端 tag 和本地 tag。
- [ ] **Step 2: 验证前置检查**：在有未提交改动的工作区运行 `pnpm release`，预期输出“工作区有未提交的改动”并退出码非零，没有创建 tag 或 Release。
- [ ] **Step 3: `pnpm check` 通过后提交** `feat(release): build and publish a release from this Mac`

### Task 10: 文档、首次发布与真实验收

**Files:**
- Modify:
  - `docs/operations/runbook.md`：新增“桌面客户端”“发布”两节：安装、首次放行、令牌、私钥备份、私钥丢失后重新安装、卸载顺序、改回仓库运行、手动从快照恢复。
  - `AGENTS.md`：“并行协作与交付”中写明迭代结束运行 `pnpm release`。
  - `ROADMAP.md`：R5-06 状态改为“第一阶段已实现”；只有验收第 1–6 项全部通过后才写“已验证”。
  - `docs/design/2026-10-19-desktop-client-release-design.md`：状态改为“已实施”。
- Create:
  - `docs/operations/desktop-client-acceptance.md`；
  - `changes/2026-10-19-desktop-client.html`，并更新 `changes/index.html`；
  - `docs/operations/lessons-learned.md` 中追加本次迭代的条目。
- [ ] **Step 1: 发布 `v0.YYYYMMDD.0`**（用户确认后运行 `pnpm release`）。
- [ ] **Step 2: 按设计第 8.2 节逐项验收**。准备一个临时数据目录：先记录用户现有服务配置，验收期间改用 `--data-dir <临时目录>`，结束后恢复原配置。依次检查：
  1. 从 Release 下载 `.dmg` 安装，确认带 quarantine 属性时宿主能启动（Review Focus 1）；
  2. 再发布 `.1`，客户端更新后 `/api/health` 报告 `.1`，数据一致，快照多一份；
  3. 用一个启动即失败的临时测试版本验证回滚，验收后删除该 Release 与 tag；
  4. 令牌缺失、令牌错误、断网时的状态显示；
  5. 更新中途强杀客户端后的恢复；
  6. 关闭窗口、退出应用后 Routine 按时运行（沿用每日预算为 0 的方式，不产生真实模型请求，记录 `calls` 新增行数）。
  
  每项写入验收记录，未通过的标“未验证”或“失败”并说明原因。
- [ ] **Step 3: 检查文档链接与 diff**，提交 `docs: record the desktop client acceptance and daily release step`。
- [ ] **Step 4: 交付说明**：区分已提交、已推送、已发布 Release，以及哪些验收项通过；运行时、存储或接口相关提交需另做一次独立只读审阅，结论写入交付说明。
