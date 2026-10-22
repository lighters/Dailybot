# Electron 桌面外壳实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用 Electron 外壳替换 `desktop/src-tauri/`，功能等价，已装 Tauri 客户端经迁移桥在应用内升级，同一次合入删除 Rust 外壳。

**Architecture:** 主进程逻辑拆成不依赖 `electron` 模块的纯 TypeScript 模块（状态机、启动决策、令牌、通知投递、发布脚本），通过注入端口测试；只有 `main.ts`、`tray.ts`、`windows.ts`、`updates/electron-updater.ts` 引用 `electron`。宿主仍由 `ServiceManager` 管理 launchd 服务，主进程直接调用而不是解析 CLI JSON。更新的下载与替换交给 electron-updater 与 Squirrel.Mac，快照、确认、回滚状态机从 Rust 原样移植，与 Tauri 版共享 `Dailybot Updates/` 下的文件格式。

**Tech Stack:** Electron、electron-builder、electron-updater（精确版本在任务 2 选定），TypeScript 5.9、Vite 7（主进程与 preload 打包）、Vitest 3、Node 24.19 宿主载荷。

**Spec:** [docs/design/2026-10-21-electron-shell-design.md](../design/2026-10-21-electron-shell-design.md)（下称“设计”）。Rust 行为以 `desktop/src-tauri/src/` 为准，任务里写的是移植时容易丢的部分；源文件在任务 15 删除前一直可读。

## Global Constraints

- bundle id `com.dailybot.desktop`，产品名 `Dailybot`，宿主载荷路径 `Contents/Resources/host`，图标沿用 `desktop/src-tauri/icons/`。
- 只支持 macOS Apple Silicon（`--mac --arm64`），不公证；签名身份“Dailybot Local Signing”（`scripts/release/signing.ts` 的 `SIGNING_IDENTITY_NAME`），找不到时停止发布，不回退 ad-hoc。
- 宿主由 `Resources/host/node/bin/node` 运行，不用 `ELECTRON_RUN_AS_NODE`；传给 `ServiceManager` 的 `nodeVersion` 是 `v${NODE_RUNTIME_VERSION}`（`scripts/payload.ts`，当前 `24.19.0`），不是 Electron 的 `process.version`。
- `Dailybot Updates/` 下的文件名与 JSON 字段与 Tauri 版逐字一致（snake_case；`phase` 取 `"Prepared"`/`"Installed"`；`outcome` 取 `"Updated"`/`"RolledBack"`/`"RollbackIncomplete"`/`"ApplyFailed"`；`kept` 缺省读作 `null`；时间戳 `YYYYMMDDTHHMMSSZ` UTC）。
- 常量：`UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000`，`UPDATE_CONFIRM_TIMEOUT_MS = 60_000`，`UPDATE_SNAPSHOT_KEEP = 3`，`HOST_START_TIMEOUT_MS = 30_000`，健康轮询 250 ms、单次 2 s，托盘宿主状态 15 s，通知轮询与请求超时各 5 s、通知送达等待 10 s，`SIGNING_CERT_MIN_VALID_DAYS = 30`，迁移桥截止 `2026-11-04`。
- 用户可见文案逐字取自 Rust 源码（包括 `feed.rs` 五类失败、`updater.rs`、`startup.rs`、`tray.rs`、`desktop/ui/*.js`）；只有设计第 7 节的 `unknown` 文案是新增的。
- 主窗口：`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、无 preload、拒绝所有权限请求、新窗口交给系统浏览器。本地页面 CSP `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'`。
- Fuses：关闭 `RunAsNode`、`EnableNodeOptionsEnvironmentVariable`、`EnableNodeCliInspectArguments`；开启 `EnableEmbeddedAsarIntegrityValidation`、`OnlyLoadAppFromAsar`。
- 更新失败只显示分类与状态码，任何界面与日志都不出现 `error.message`、令牌或带令牌的 URL。
- AGENTS.md 代码标准适用于 `desktop/electron/src/`：不用 `any`/`as unknown as`/`@ts-ignore`，新行 ≤140 字符，文案放命名常量，边界处显式校验 IPC 参数与磁盘 JSON。
- 提交使用 `<type>(devices): …`（外壳与发布）或 `docs: …`；每个提交前 `pnpm check --base <分支起点>`。
- 标 **[Mac]** 的步骤需要在本机 macOS（Apple Silicon、钥匙串里有签名证书）上执行；云端容器只能做纯 TypeScript 部分。

## Review Focus

1. **更新进行中退出应用**（⌘Q、托盘“退出”、关机）：下载阶段退出等同取消，不写 `pending-update.json`、不停宿主；已经写下记录之后退出，下次启动按 `onStartup` 继续。测试放在任务 5。
2. **未打包运行**（`pnpm desktop:dev`、`app.isPackaged === false`、或可执行文件不在 `.app` 内）：绝不读写 `Dailybot Updates/` 的状态文件，不检查更新，不做回滚。测试放在任务 6。
3. **主窗口里的普通链接**（聊天中 `target` 为空的 `https://` 链接、`http://127.0.0.1:<别的端口>`）：用系统浏览器打开，主窗口始终停在宿主页面；只有同源的宿主地址在窗口内导航。测试放在任务 11。
4. **回滚重启撞上自己的单实例锁**：必须先 `releaseSingleInstanceLock()` 再 `open -n`，最后 `exit`；顺序错了，旧版本启动后看到锁会立即退出，用户面前什么都没有。测试放在任务 6。
5. **错误信息里带令牌或签名 URL**（electron-updater 的 `HttpError.message` 含请求 URL 与响应正文）：托盘状态行、提示窗、更新进度窗和客户端日志里只出现分类文案与状态码。测试放在任务 7。

---

## 文件结构

```
desktop/electron/
  app/package.json            electron-builder 的应用目录：name、productName、version 0.0.0、main build/main.cjs，无依赖
  vite.config.ts              主进程与 preload 打包（cjs、electron external、其余全部内联）
  src/
    main.ts                   生命周期、单实例锁、启动顺序（引用 electron）
    windows.ts                主窗口、启动覆盖层、设置/进度/提示窗口、导航决策接线（引用 electron）
    navigation.ts             navigationDecision()：client-action / in-app / external（纯）
    tray.ts                   菜单栏与应用菜单、宿主状态轮询（引用 electron）
    startup.ts                decideStartup、waitHealthy、runStartup、HostState（纯，注入端口）
    host.ts                   ServiceManager 构造、健康探测（纯 Node）
    token.ts                  令牌文件（纯 Node）
    client-links.ts           dailybot-client:// 解析与系统设置打开（纯 Node）
    notifications.ts          轮询/claim/ack 投递循环（纯，注入 Notifier）
    ipc.ts                    PAGE_COMMANDS、commandAllowed()（纯）
    preload.ts                contextBridge：window.dailybotShell.invoke
    updates/
      state.ts                update_state.rs 移植：标记、结果、failed-version、快照、修剪、恢复、onStartup
      recover.ts              recover()：确认、回滚、Relaunch/Halt
      feed.ts                 FeedError、statusMessage、classifyUpdaterError
      policy.ts               offer、keptLineUse、resultLine、failureDisplay、promptMessage、readNotes、ownPage
      progress.ts             ApplyProgress、cancel 判定、trayText
      apply.ts                applyUpdate()：下载→记录→停宿主→快照→保存旧应用→quitAndInstall
      controller.ts           refresh/schedule/prompt 流程，连接 policy、progress、apply 与界面端口
      electron-updater.ts     Updater 端口的 electron-updater 实现（引用 electron）
  ui/                         index.html+startup.js、settings、update、prompt（由 desktop/ui 迁入）
  icons/                      由 desktop/src-tauri/icons 迁入
desktop/electron-builder.yml
scripts/release.ts、scripts/release/{preflight,signing,bridge}.ts
web/src/App.tsx、web/src/styles.css             桌面拖动条
src/notifications/service.ts、web/src/notification-view.ts   ClientPermission 'unknown'
tests/desktop-*.test.ts、tests/release-*.test.ts
```

`tests/` 下的外壳测试只导入纯模块；任何被测模块导入 `electron` 都算结构错误。

---

### Task 1: 第 0 步探针 [Mac]

设计第 9.1 节的五个探针。任何一项失败就停止整个计划，把结果交回用户决策。探针代码放在 `desktop/electron/probes/`（不提交到 `main`），结论写入 `docs/operations/electron-shell-acceptance.md` 的“探针”一节并提交。

**Files:**
- Create: `docs/operations/electron-shell-acceptance.md`（只写“探针”一节）
- Temporary: `desktop/electron/probes/**`（验收后删除）

**Interfaces:**
- Produces: 探针 1 得出的 `hardenedRuntime`（true/false）和 entitlements 文件内容，供任务 13 使用；探针 2 得出的错误对照表（electron-updater `error.code` / `statusCode` → `FeedError`），供任务 7 使用；探针 3 确认 Vite 单文件打包方式，供任务 2 使用。

- [ ] **Step 1: 探针 3，打包。** 先做完任务 2，得到最小 `main.cjs`：开一个空窗口，构造 `autoUpdater` 并调用一次 `checkForUpdates()`。`electron-builder --mac --arm64 --dir` 打出来后从 `/Applications` 外的临时目录启动。期望：窗口出现，日志里有一行检查结果，`app.asar` 内没有 `node_modules/electron-updater`。
- [ ] **Step 2: 探针 1，自签证书与 Squirrel.Mac。** 用“Dailybot Local Signing”签出版本 `0.0.1` 与 `0.0.2`（两份 `.zip` 与 `latest-mac.yml`）。用 `python3 -m http.server` 在本机提供，`autoUpdater.setFeedURL({ provider: 'generic', url: 'http://127.0.0.1:<port>/' })`。在 `0.0.1` 里依次调用 `checkForUpdates`、`downloadUpdate`，等到 `update-downloaded` 后调用 `quitAndInstall`。期望：应用重启后 `app.getVersion() === '0.0.2'`。先试 `hardenedRuntime: false`；失败时改为 `true` 加 `com.apple.security.cs.allow-jit`、`allow-unsigned-executable-memory` 再试。记录哪一组成功，以及 `codesign -dv --verbose=4` 中两个版本的 designated requirement。
- [ ] **Step 3: 探针 2，私有 GitHub 与令牌安全。** 用两个本机 HTTP 端口：端口 A 扮演 `api.github.com`（返回 releases JSON，下载资产时回 302 指向端口 B），端口 B 记录收到的请求头。配置 `provider: 'github'`、`private: true`、`token: 'probe-token-<随机>'`，并把 host 指向端口 A（electron-updater 的 `GitHubOptions.host` 加 `protocol: 'http'`）。期望：端口 B 的请求不带 `Authorization`；`autoUpdater.logger` 收到的全部文本中搜不到这个令牌。再让端口 A 依次回 401、403、404（latest 不存在）、500、断开连接、缺少 `latest-mac.yml`、无法解析的 `latest-mac.yml`，记下每次 `error` 事件里的 `code` 和 `statusCode`，整理成对照表。
- [ ] **Step 4: 探针 4，拖动条。** 在探针窗口里设 `titleBarStyle: 'hiddenInset'`，加载一页：顶部 28 px 是设了 `app-region: drag` 的空白条，条下有按钮。期望：拖动条能移动窗口，双击能缩放，条下按钮能点。另外确认只写 `app-region` 时 Chromium 是否生效；不生效就同时写 `-webkit-app-region`，并记下来。
- [ ] **Step 5: 探针 5，接手 Tauri 状态。** 在临时 HOME（`HOME=$(mktemp -d)`）下放一份 Tauri 格式的 `pending-update.json`（`phase: "Installed"`，`target` 等于探针应用版本），再放一份数据目录快照。启动探针应用并调用任务 6 的 `recover()`，走确认和回滚两条路径。另外用设计第 5 节的方式把 `.app` 打成 `Dailybot.app.tar.gz`（`COPYFILE_DISABLE=1 tar -czf … -C <dir> Dailybot.app`），解到临时目录后运行 `codesign --verify --deep --strict`。期望：两条路径的结果都与 Rust 版相同，`codesign` 通过。这一步依赖任务 4–6，可以等它们完成后再做，但必须在任务 13 之前做完。
- [ ] **Step 6: 记录结论并提交**

```bash
git add docs/operations/electron-shell-acceptance.md
git commit -m "docs: record Electron shell probe results"
```

---

### Task 2: 工具链、依赖与目录骨架

**Files:**
- Modify: `package.json`（devDependencies、scripts）、`pnpm-lock.yaml`、`tsconfig.json`（include 加 `desktop/electron/src`）、`scripts/check.ts`（`SCANNED_ROOTS` 加 `desktop/electron/src`）、`scripts/check-rules.ts`（`PRODUCT_SOURCE` 覆盖 `desktop/electron/src`）、`.gitignore`
- Create: `desktop/electron/app/package.json`、`desktop/electron/vite.config.ts`、`desktop/electron/src/main.ts`（最小）、`desktop/electron-builder.yml`（最小）
- Test: `tests/check-rules.test.ts`

**Interfaces:**
- Produces: `pnpm desktop:build`，产出 `desktop/electron/app/build/main.cjs` 与 `preload.cjs`；`pnpm desktop:dev`，先构建主进程，再用 `DAILYBOT_DESKTOP_PAYLOAD=<repo>/desktop/payload/host` 启动 `electron desktop/electron/app`。

- [ ] **Step 1: 写失败测试。** 在 `tests/check-rules.test.ts` 加 `it('applies product source rules to the desktop shell', …)`：用 `findViolations` 检查一个路径为 `desktop/electron/src/x.ts`、含 `const a: any = 1;` 的 `SourceFile`，断言产生的违规里有 `any` 规则那一条。
- [ ] **Step 2: 运行，确认失败。** `pnpm vitest run tests/check-rules.test.ts`，期望：新用例 FAIL。
- [ ] **Step 3: 扩大规则范围。** 把 `PRODUCT_SOURCE` 改为 `/^(?:src|web\/src|desktop\/electron\/src)\/.+\.tsx?$/u`；`SCANNED_ROOTS` 加 `'desktop/electron/src'`。
- [ ] **Step 4: 选版本并加依赖。** 用 `npm view electron time --json` 等命令，取最新稳定大版本里发布已满两周（2026-10-07 及以前）的最高补丁版本，`electron-builder` 与 `electron-updater` 按同样规则取。以精确版本写入 `devDependencies`；`electron` 加入 `pnpm.onlyBuiltDependencies`，以便安装二进制。云端安装时设 `ELECTRON_SKIP_BINARY_DOWNLOAD=1`。提交正文写明必要性，以及设计第 1 节被否决的几种方案。
- [ ] **Step 5: 写骨架。**
  - `desktop/electron/app/package.json`：`{"name":"dailybot-desktop","productName":"Dailybot","version":"0.0.0","main":"build/main.cjs","private":true}`。electron-builder 以它为应用目录，所以 asar 里不会带上根目录的生产依赖。
  - `desktop/electron/vite.config.ts`：`build.ssr: true`；`rollupOptions.input` 为 `{ main, preload }`，输出 `format: 'cjs'`、`entryFileNames: '[name].cjs'`、`outDir: 'desktop/electron/app/build'`；`external: ['electron']`；`ssr.noExternal: true`。
  - `desktop/electron-builder.yml`：`appId: com.dailybot.desktop`、`productName: Dailybot`、`directories: { app: electron/app, output: electron/dist }`、`electronVersion` 与根依赖一致；`files` 包含 `build/**`，以及 `{ from: ../ui, to: ui }`、`{ from: ../icons, to: icons }`；`extraResources: [{ from: payload/host, to: host }]`；`mac.target` 为 `dmg` 与 `zip`，arch `arm64`；`publish: { provider: github, owner: lighters, repo: Dailybot, private: true }`。签名和 fuses 留到任务 13。
  - scripts：`"desktop:build": "vite build -c desktop/electron/vite.config.ts"`，`"desktop:dev": "pnpm desktop:build && electron desktop/electron/app"`。
  - `.gitignore`：加入 `desktop/electron/app/build/` 和 `desktop/electron/dist/`。
  - `scripts/check.ts`：依次运行的脚本改为 `['typecheck', 'test', 'build', 'desktop:build']`（设计第 9.2 节：`pnpm check` 加入外壳的构建）。
- [ ] **Step 6: 验证。** 跑 `pnpm vitest run tests/check-rules.test.ts`（PASS）和 `pnpm desktop:build`，期望 `main.cjs` 中没有 `require("electron-updater")`，只有 `require("electron")`。再跑 `pnpm check`，期望通过。
- [ ] **Step 7: 提交**

```bash
git add package.json pnpm-lock.yaml tsconfig.json scripts/check.ts scripts/check-rules.ts tests/check-rules.test.ts .gitignore \
  desktop/electron/app/package.json desktop/electron/vite.config.ts desktop/electron/src/main.ts desktop/electron-builder.yml
git commit -m "chore(devices): add the Electron toolchain for the desktop shell"
```

---

### Task 3: 更新状态文件（移植 `update_state.rs`）

**Files:**
- Create: `desktop/electron/src/updates/state.ts`
- Test: `tests/desktop-update-state.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const UPDATE_SNAPSHOT_KEEP = 3;
  export type Phase = 'Prepared' | 'Installed';
  export interface Pending { target: string; previous: string; data_dir: string; snapshot: string;
    phase: Phase; rolled_back: boolean; kept: string | null }
  export type Outcome = 'Updated' | 'RolledBack' | 'RollbackIncomplete' | 'ApplyFailed';
  export interface UpdateResult { outcome: Outcome; version: string; message: string }
  export type StartupAction = { kind: 'None' } | { kind: 'ResumeOld' | 'Confirm' | 'Rollback' | 'RolledBack' | 'RollbackIncomplete';
    pending: Pending };
  export class MarkerUnreadable extends Error {}
  export function timestamp(now: Date): string;                       // 20261019T143000Z
  export function readPending(root: string): Pending | null;           // 损坏时抛 MarkerUnreadable
  export function writePending(root: string, pending: Pending): void;  // .tmp 后 rename，pretty JSON
  export function clearPending(root: string): void;
  export function readResult(root: string): UpdateResult | null;       // 缺失或损坏 → null
  export function keepResult(root: string, result: UpdateResult): void;
  export function clearResultIfShown(root: string, shown: UpdateResult): void;
  export function readFailedVersion(root: string): string | null;
  export function recordFailedVersion(root: string, version: string): void;
  export function clearFailedVersion(root: string): void;
  export function snapshotPath(root: string, target: string, now: string): string;
  export function snapshotDataDir(dataDir: string, root: string, target: string, now: string): string;
  export function pruneSnapshots(root: string, keep: number): void;
  export function savePreviousApp(bundle: string, root: string): void;
  export function restoreDataDir(dataDir: string, snapshot: string, root: string, now: string): string | null; // 失败抛 RestoreError
  export class RestoreError extends Error { constructor(message: string, readonly kept: string | null) }
  export function restorePreviousApp(root: string, bundle: string, now: string): void;
  export function onStartup(pending: Pending | null, running: string): StartupAction;
  ```
  `readPending` 用显式校验收窄字段：缺 `kept` 读作 `null`，其余字段缺失或类型不对就抛 `MarkerUnreadable`。`copyTree` 是模块内部函数，保留文件权限，符号链接按链接复制，目录在内容复制完后再设成源目录的权限。

- [ ] **Step 1: 写失败测试。** 把 `update_state.rs` 的 27 个 `#[test]` 逐个改写成 vitest，名字改成英文句子。例如 `snapshot_copies_everything_and_keeps_modes` 改为 `it('copies the data dir into the snapshot and keeps file modes', …)`。断言与 Rust 相同：快照根目录 0700、文件 0600、`.partial-` 不被修剪、5 份保留最新 3 份、标记文件指向的快照受保护（`../` 写法也算）、标记损坏时什么都不删、`clearResultIfShown` 只删完全一致的记录、恢复数据后 `kept === join(root, 'failed-T2')`、`restorePreviousApp` 恢复后可执行文件仍为 0755，以及 `onStartup` 的 6 条分支。每个用例用 `mkdtemp` 目录，在 `afterEach` 中清理。另加一个跨版本兼容用例：
  ```ts
  it('reads a marker written by the Tauri client unchanged', () => {
    writeFileSync(join(root, 'pending-update.json'), JSON.stringify({ target: '0.20261021.5', previous: '0.20261021.4',
      data_dir: '/Users/m/Library/Application Support/Dailybot', snapshot: `${root}/snapshots/pre-0.20261021.5-20261021T090000Z`,
      phase: 'Installed', rolled_back: false, kept: null }, null, 2));
    expect(onStartup(readPending(root), '0.20261021.5')).toMatchObject({ kind: 'Confirm' });
    writePending(root, readPending(root)!);
    expect(Object.keys(JSON.parse(readFileSync(join(root, 'pending-update.json'), 'utf8')))).toEqual(
      ['target', 'previous', 'data_dir', 'snapshot', 'phase', 'rolled_back', 'kept']);
  });
  ```
- [ ] **Step 2: 运行，确认失败。** `pnpm vitest run tests/desktop-update-state.test.ts`，期望 FAIL，原因是模块不存在。
- [ ] **Step 3: 实现 `state.ts`。** 用 `node:fs` 的同步 API（与 Rust 同步语义一致）。`pruneSnapshots` 的排序键是 `(名称最后一个 '-' 之后的时间戳, 名称)`，降序。
- [ ] **Step 4: 运行，确认通过。** 同上命令，期望全部 PASS。
- [ ] **Step 5: 提交**

```bash
git add desktop/electron/src/updates/state.ts tests/desktop-update-state.test.ts
git commit -m "feat(devices): port the update marker, snapshot and rollback state"
```

---

### Task 4: 更新策略与文案（移植 `feed.rs`、`update_prompt.rs` 与 `updater.rs` 的纯函数）

**Files:**
- Create: `desktop/electron/src/updates/feed.ts`、`desktop/electron/src/updates/policy.ts`
- Test: `tests/desktop-update-policy.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // feed.ts
  export type FeedError = 'noToken' | 'unauthorized' | 'network' | 'notFound' | 'badManifest';
  export function statusMessage(error: FeedError): string;   // feed.rs 的五条文案
  export function shouldNotify(previous: FeedError | null, next: FeedError): boolean;
  export function classifyUpdaterError(error: unknown): { category: FeedError; status: number | null }; // 对照表见任务 7
  // policy.ts
  export type Offer = 'prompt' | 'retry' | 'skip';
  export function offer(version: string, failedVersion: string | null, manual: boolean): Offer;
  export interface KeptLine { text: string; retry: boolean; version: string }
  export type KeptLineUse = { kind: 'drop' } | { kind: 'show'; backsRetry: boolean };
  export function keptLineUse(kept: KeptLine, found: { version: string; skipped: boolean } | null,
    manual: boolean, tokenProblem: boolean): KeptLineUse;
  export function resultLine(result: UpdateResult): { text: string; retry: boolean };
  export type FailureDisplay = 'window' | 'resultDialog' | 'errorDialog';
  export function failureDisplay(windowVisible: boolean, recorded: boolean): FailureDisplay;
  export interface Highlight { title: string; summary: string }
  export function readNotes(body: string | null): { highlights: Highlight[]; changesUrl: string | null };
  export function ownPage(url: string): string | null;
  export interface PromptInfo { version: string; current: string; highlights: Highlight[]; changesUrl: string | null;
    activeTasks: number | null; failedBefore: boolean }
  export function promptInfo(version: string, current: string, notes: string | null, activeTasks: number | null,
    failedBefore: boolean): PromptInfo;
  export function promptMessage(info: PromptInfo, notes: string | null): string; // 提示窗打不开时的原生对话框文案
  ```
  这个任务只把 `classifyUpdaterError` 的签名和“未知错误一律 `network`、`status` 取 `statusCode`”的兜底写进来；具体对照表在任务 7 依据探针 2 补全。

- [ ] **Step 1: 写失败测试。** 平移这些 Rust 测试：`feed.rs` 中除 `manifest_asset_url*` 以外的全部测试（`latest.json` 解析由 electron-updater 负责，不再移植）；`updater.rs` 中的 `tray_lines_for_results_are_short…`、`automatic_checks_keep_a_result_line…`、`token_problems_replace_a_kept_result_line`、`a_skipped_failed_version_backs_the_retry_entry…`、`a_failure_is_shown_in_exactly_one_place`、`a_failed_version_is_offered_again_only_on_a_manual_check`、`retry_prompt_says_the_version_failed_before`、`prompt_mentions_running_tasks_only_when_some_are_known`；`update_prompt.rs` 的 3 个测试，其中被拒链接包括 `Dailybot.evil.com`、`/../../attacker`、`http:`、带 `?query` 的地址。文案断言写成字面量，例如 `expect(statusMessage('noToken')).toBe('自动更新未设置')`。
- [ ] **Step 2: 运行，确认失败。** `pnpm vitest run tests/desktop-update-policy.test.ts`，期望 FAIL。
- [ ] **Step 3: 实现两个模块。** `ownPage` 用 `new URL()`，条件：`protocol === 'https:'`、`host === 'github.com'`、`pathname` 以 `/lighters/Dailybot/` 开头、`search` 与 `hash` 都为空；满足时返回 `url.toString()`。
- [ ] **Step 4: 运行，确认通过。** 同上命令，期望 PASS。
- [ ] **Step 5: 提交**

```bash
git add desktop/electron/src/updates/feed.ts desktop/electron/src/updates/policy.ts tests/desktop-update-policy.test.ts
git commit -m "feat(devices): port update offer, result line and release note rules"
```

---

### Task 5: 下载进度、取消与安装步骤

**Files:**
- Create: `desktop/electron/src/updates/progress.ts`、`desktop/electron/src/updates/apply.ts`
- Test: `tests/desktop-update-apply.test.ts`

**Interfaces:**
- Consumes: 任务 3 的 `writePending`、`clearPending`、`snapshotDataDir`、`snapshotPath`、`savePreviousApp`、`keepResult`。
- Produces:
  ```ts
  // progress.ts
  export type Stage = 'prepare' | 'download' | 'verify' | 'stopHost' | 'backup' | 'install' | 'restart';
  export interface ApplyProgressState { version: string; stage: Stage; received: number; total: number | null;
    cancellable: boolean; error: string | null; cancelled: boolean }
  export class ApplyProgress {
    constructor(onChange: (state: ApplyProgressState, trayText: string) => void);
    begin(version: string): void; enter(stage: Stage): void; downloaded(chunk: number, total: number | null): void;
    /** 页面的取消按钮；只有下载阶段且尚未结束时接受。 */ cancel(): boolean;
    /** 下载最后一个字节到达时调用；已接受取消则返回 false。 */ leaveDownload(): boolean;
    failed(error: string): void; markCancelled(): void; active(): boolean; snapshot(): ApplyProgressState | null;
  }
  export function trayText(state: ApplyProgressState): string;
  // apply.ts —— Updater 端口，electron-updater 实现见任务 7
  export type DownloadEvent = { kind: 'chunk'; bytes: number; total: number | null } | { kind: 'received' };
  export interface Updater {
    download(onEvent: (event: DownloadEvent) => void): { done: Promise<void>; abort(): void };
    quitAndInstall(): void;
  }
  export interface ApplyHost { stop(): Promise<void>; start(): Promise<void> }
  export interface ApplyPlan { target: string; previous: string; dataDir: string; bundle: string; updatesRoot: string; now: string }
  export type ApplyOutcome = { kind: 'installing' } | { kind: 'cancelled' } | { kind: 'failed'; message: string };
  export function applyUpdate(plan: ApplyPlan, updater: Updater, host: ApplyHost, progress: ApplyProgress): Promise<ApplyOutcome>;
  ```
  步骤顺序与 `apply_steps` 相同：download → `writePending(Prepared)` → stopHost → backup（快照 + `savePreviousApp`）→ install（`updater.quitAndInstall()`）。`phase` 保持 `Prepared`，不写 `Installed`（设计第 4.3 节第 4 步）。download 之后任一步失败：`clearPending`，`host.start()`，返回 `failed`，消息为 `"更新失败：" + 原因`；重启宿主也失败时，再接上 `"。后台服务没有重新启动：" + e`。返回 `failed` 时同时写 `keepResult(ApplyFailed)`，返回 `cancelled` 时什么都不写。`received` 之后的失败报 `"更新包签名校验未通过"`，之前的报 `"下载更新失败"`。

- [ ] **Step 1: 写失败测试。** 平移 `progress.rs` 的 6 个测试与 `updater.rs` 的这些测试：`apply_runs_the_steps_in_order…`（期望步骤日志改为 `['download', 'stop:Prepared', 'install:Prepared']`，结束后标记仍为 `Prepared`）、`apply_reports_each_stage_in_order`、`download_loop_*`、`a_cancel_accepted_as_the_download_ends_is_not_lost`、`a_failure_after_the_last_byte_is_a_signature_failure`、`a_task_that_ends_before_the_last_byte_is_a_download_failure`、`cancelling_during_the_download_changes_nothing`、`a_failing_stage_is_the_last_one_reported`、`apply_failing_at_snapshot_*`、`apply_failing_to_stop_the_host_*`、`apply_failing_at_install_*`、`apply_failure_is_kept_as_a_result_to_show`。假 `Updater` 由测试脚本按顺序发出 `chunk`/`received` 事件，并控制 `done` 何时 resolve 或 reject；不 mock `applyUpdate`。再加 Review Focus 第 1 项的用例：
  ```ts
  it('quitting during the download writes nothing and leaves the host running', async () => {
    // 发出一个 chunk 后调用 progress.cancel()（应用退出时也走这里），然后让 done reject
    expect(await outcome).toEqual({ kind: 'cancelled' });
    expect(existsSync(join(updatesRoot, 'pending-update.json'))).toBe(false);
    expect(hostCalls).toEqual([]);
  });
  ```
- [ ] **Step 2: 运行，确认失败。** `pnpm vitest run tests/desktop-update-apply.test.ts`，期望 FAIL。
- [ ] **Step 3: 实现 `progress.ts` 与 `apply.ts`。** 主进程是单线程，`cancel()` 与 `leaveDownload()` 都是同步方法，直接读写同一个状态对象，这就是设计里说的“同一把锁”。不要在两者之间插入 `await`。
- [ ] **Step 4: 运行，确认通过。** 同上命令，期望 PASS。
- [ ] **Step 5: 提交**

```bash
git add desktop/electron/src/updates/progress.ts desktop/electron/src/updates/apply.ts tests/desktop-update-apply.test.ts
git commit -m "feat(devices): port update download, cancel and install steps"
```

---

### Task 6: 启动时确认与回滚（移植 `recover`）

**Files:**
- Create: `desktop/electron/src/updates/recover.ts`
- Test: `tests/desktop-update-recover.test.ts`

**Interfaces:**
- Consumes: 任务 3 的全部状态函数与 `onStartup`。
- Produces:
  ```ts
  export const UPDATE_CONFIRM_TIMEOUT_MS = 60_000;
  export interface RecoverHost {
    bringUp(): Promise<{ port: number; instance: string | null }>;
    waitHealthy(port: number, instance: string | null, timeoutMs: number): Promise<{ ok: boolean; version: string } | null>;
    stop(): Promise<void>;
  }
  export interface Relauncher { releaseLock(): void; open(bundle: string): void; exit(): void }
  export interface UpdateRoots { updatesRoot: string; bundle: string; logDir: string }
  export type RecoveryNotice = 'confirming' | 'rollingBack';
  export function noticeMessage(notice: RecoveryNotice): string; // "正在确认新版本…（最多 60 秒）"、"更新失败，正在回退…"
  export type Recovery = { kind: 'continue'; message: string | null } | { kind: 'relaunch' } | { kind: 'halt'; message: string };
  export function recover(host: RecoverHost, roots: UpdateRoots, running: string, now: string,
    notice: (notice: RecoveryNotice) => void): Promise<Recovery>;
  /** 外壳入口：bundle 为 null（未打包、不在 .app 内）时直接返回 continue(null)，不碰任何文件。 */
  export function recoverAtStart(roots: UpdateRoots | null, host: RecoverHost, running: string, now: string,
    notice: (notice: RecoveryNotice) => void, relauncher: Relauncher): Promise<Recovery>;
  ```
  回滚顺序与 `roll_back_steps` 相同：`recordFailedVersion` → 写 `rolled_back: true` → 停宿主 → `restoreDataDir` → 再写一次记录 → `restorePreviousApp` → `relaunch`。出现 `halt` 时只在这一次写 `keepResult(RollbackIncomplete)`。`recoverAtStart` 收到 `relaunch` 时依次调用 `releaseLock()`、`open(bundle)`、`exit()`；`open` 抛错时返回 `halt('已回退到上一版本，请手动重新打开 Dailybot')`。

- [ ] **Step 1: 写失败测试。** 平移 `updater.rs` 的这些测试：`the_confirm_notice_names_the_real_timeout`、`startup_says_when_it_confirms_and_when_it_rolls_back`、`confirmed_update_is_kept_as_a_result_to_show`、`completed_rollback_is_kept_as_a_result_to_show`、`failed_rollback_is_kept_once_not_on_every_halted_start`、`startup_without_marker_continues_silently`、`confirm_success_clears_the_marker_then_prunes_old_snapshots`、`confirm_timeout_restores_data_swaps_the_app_and_marks_rolled_back_before_relaunch`、`rollback_interrupted_from_the_stop_on_halts…`、`confirm_on_a_different_version_rolls_back`、`failed_rollback_halts_with_locations_and_never_reconfirms`、`old_app_after_rollback_clears_the_marker_and_reports_failure`、`rollback_records_the_failed_version_and_a_later_success_clears_it`、`old_app_after_rollback_prunes_old_snapshots_but_keeps_the_restored_one`、`interrupted_before_install_resumes_the_old_version`、`unreadable_marker_continues_and_names_the_file`。`RecoverHost` 用记录调用的假实现。再加三条：
  ```ts
  it('an install that ShipIt never applied resumes the old version without restoring data', …);
  // 标记为 Prepared、running === previous → continue('上次更新没有完成，继续使用 <previous>')，数据目录与快照都不动
  it('an unpackaged shell never reads or writes the update state', …);
  // recoverAtStart(null, …) → continue(null)，即使 updatesRoot 里有损坏的标记也不报错，目录内容不变
  it('releases the single instance lock before opening the previous app', …);
  // relauncher 调用顺序严格等于 ['releaseLock', 'open:<bundle>', 'exit']
  ```
- [ ] **Step 2: 运行，确认失败。** `pnpm vitest run tests/desktop-update-recover.test.ts`，期望 FAIL。
- [ ] **Step 3: 实现 `recover.ts`。**
- [ ] **Step 4: 运行，确认通过。** 同上命令，期望 PASS。
- [ ] **Step 5: 提交**

```bash
git add desktop/electron/src/updates/recover.ts tests/desktop-update-recover.test.ts
git commit -m "feat(devices): port update confirmation and rollback at startup"
```

---

### Task 7: electron-updater 适配与更新控制器

**Files:**
- Create: `desktop/electron/src/updates/controller.ts`、`desktop/electron/src/updates/electron-updater.ts`
- Modify: `desktop/electron/src/updates/feed.ts`（补全 `classifyUpdaterError` 对照表）
- Test: `tests/desktop-update-controller.test.ts`、`tests/desktop-update-policy.test.ts`

**Interfaces:**
- Consumes: 任务 4 的 `offer`/`keptLineUse`/`resultLine`/`failureDisplay`/`promptInfo`/`statusMessage`/`classifyUpdaterError`，任务 5 的 `Updater`/`applyUpdate`/`ApplyProgress`，任务 3 的状态读取函数，任务 8 的 `loadToken`（这里先按签名使用）。
- Produces:
  ```ts
  export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
  export interface AvailableUpdate { version: string; notes: string | null }
  export interface UpdateFeed { check(token: string): Promise<AvailableUpdate | null> } // null = 已是最新
  export interface UpdateUi {
    setStatus(text: string, actionable: boolean): void; notify(text: string): void;
    ask(info: PromptInfo): Promise<boolean>; info(title: string, text: string): void;
    error(title: string, text: string): Promise<void>; showProgress(): void; progressVisible(): boolean;
  }
  export interface ControllerDeps { feed: UpdateFeed; updater: Updater; host: ApplyHost; ui: UpdateUi; progress: ApplyProgress;
    roots: UpdateRoots; current: string; loadToken(): string | null; activeTasks(): Promise<number | null>;
    dataDir(): Promise<string>; now(): Date; log(line: string): void }
  export class UpdateController {
    constructor(deps: ControllerDeps);
    refresh(manual: boolean): Promise<void>; schedule(setTimer: (fn: () => void, ms: number) => void): void;
    openPrompt(): Promise<void>; cancel(): boolean; showResult(): Promise<void>; refreshTokenStatus(): void;
  }
  // electron-updater.ts
  export function electronUpdater(log: (line: string) => void): { feed: UpdateFeed; updater: Updater };
  ```
  控制器的流程按 `refresh`/`prompt`/`report_apply_failure`/`show_result` 原样移植。`electronUpdater` 的约定如下：
  - 每次 `check` 时调用 `setFeedURL({ provider: 'github', owner: 'lighters', repo: 'Dailybot', private: true, token })`，并设 `autoDownload = false`、`autoInstallOnAppQuit = false`。
  - `download` 调用 `downloadUpdate(new CancellationToken())`，`abort` 调用 `token.cancel()`。
  - `download-progress` 事件转成 `chunk`；当 `transferred === total`，或者 `update-downloaded` 到来而之前从未发过 `received` 时，发出 `received`。
  - `autoUpdater.logger` 接到 `log`，但只写 `info` 级别的固定文本，不转写 `error` 级别的原始对象。

- [ ] **Step 1: 写失败测试（错误对照表）。** 在 `tests/desktop-update-policy.test.ts` 加 `it('reduces electron-updater errors to the five feed categories', …)`，按探针 2 记录的每一行对照表各断言一次。表的形状是 `{ code?: string; statusCode?: number } → FeedError`；示例行：`{ statusCode: 401 } → unauthorized`、`{ code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' } → notFound`、`{ code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' } → badManifest`、`{ code: 'ECONNREFUSED' } → network`。以探针实测为准，测试里只放实测过的行。
- [ ] **Step 2: 写失败测试（控制器）。** 在 `tests/desktop-update-controller.test.ts` 中用假 `UpdateFeed`、假 `Updater`、记录调用的 `UpdateUi`，以及真实的 `ApplyProgress` 和 `mkdtemp` 状态目录，覆盖：
  - 自动检查发现新版本：`setStatus('更新到 0.2', true)`，通知 `'发现新版本 0.2'` 只发一次，弹出提示；
  - 用户点“稍后”之后，同一次运行里的自动检查不再弹提示，手动检查仍然弹；
  - `failed-version` 等于新版本：自动检查时状态为 `'0.2 上次更新失败，不再自动提示；可以用“检查更新”重试'`，不弹提示；手动检查弹出提示，且 `failedBefore === true`；
  - 已是最新：`setStatus('已是最新版本', false)`；手动检查时另有一个标题为 `'检查更新'` 的信息框；
  - 没有令牌时状态为 `'自动更新未设置'`，并且不发通知；
  - 进度窗口打开时失败只显示在窗口里，不弹对话框；
  - 两次自动检查中间被 `schedule` 隔开 `UPDATE_CHECK_INTERVAL_MS`。

  再加 Review Focus 第 5 项的用例：
  ```ts
  it('never shows or logs the raw updater error text', async () => {
    const secret = 'ghp_probe_secret';
    feed.check = async () => { throw Object.assign(new Error(`GET https://x/?token=${secret} 403 {"message":"Bad"}`), { statusCode: 403 }); };
    await controller.refresh(true);
    expect(JSON.stringify([ui.calls, logLines])).not.toContain(secret);
    expect(ui.calls).toContainEqual(['setStatus', '更新令牌无效或已过期，请在更新设置中重新填写', false]);
  });
  ```
- [ ] **Step 3: 运行，确认失败。** `pnpm vitest run tests/desktop-update-controller.test.ts tests/desktop-update-policy.test.ts`，期望 FAIL。
- [ ] **Step 4: 实现。** 先补全对照表，再写 `controller.ts` 与 `electron-updater.ts`。`electron-updater.ts` 引用 `electron`，不进测试；它的正确性由探针 1、2 和任务 16 的真实验收覆盖。
- [ ] **Step 5: 运行，确认通过。** 同上命令，期望 PASS；再跑 `pnpm typecheck`，期望 PASS。
- [ ] **Step 6: 提交**

```bash
git add desktop/electron/src/updates/controller.ts desktop/electron/src/updates/electron-updater.ts desktop/electron/src/updates/feed.ts \
  tests/desktop-update-controller.test.ts tests/desktop-update-policy.test.ts
git commit -m "feat(devices): check and apply updates through electron-updater"
```

---

### Task 8: 令牌文件与 client links

**Files:**
- Create: `desktop/electron/src/token.ts`、`desktop/electron/src/client-links.ts`
- Test: `tests/desktop-token.test.ts`、`tests/desktop-client-links.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // token.ts —— updatesRoot 由调用方传入（真实路径为 ~/Library/Application Support/Dailybot Updates）
  export const EMPTY_TOKEN = '令牌不能为空';
  export const WRITE_FAILED = '无法写入令牌文件，令牌没有保存';
  export function tokenConfigured(updatesRoot: string): boolean;
  export function saveToken(updatesRoot: string, input: string): void;   // 抛 Error(EMPTY_TOKEN | WRITE_FAILED)
  export function clearToken(updatesRoot: string): void;
  export function loadToken(updatesRoot: string): string | null;
  // client-links.ts
  export type ClientAction = 'check-updates' | 'update-settings' | 'notification-settings';
  export function clientAction(url: string): ClientAction | null;
  export const NOTIFICATION_SETTINGS_URL = 'x-apple.systempreferences:com.apple.Notifications-Settings.extension';
  ```
  不移植钥匙串迁移（设计第 3.6 节），也不读取 `keychain-token-failed`。

- [ ] **Step 1: 写失败测试。** 平移 `token.rs` 中与钥匙串无关的测试：`saved_token_is_trimmed_private_and_loads_back`、`blank_input_is_rejected_without_touching_the_file`、`missing_or_blank_file…means_not_set`（去掉钥匙串部分）、`existing_loose_modes_are_tightened`、`clearing_removes_the_file`（含重复清除）、两个 `normalize_*`；`saving_replaces_an_old_file…` 只保留“覆盖后文件仍为 0600”这一半。再平移 `client_links.rs` 的测试：三个动作；`dailybot-client://uninstall`、`http://`、`https://` 返回 `null`。
- [ ] **Step 2: 运行，确认失败。** `pnpm vitest run tests/desktop-token.test.ts tests/desktop-client-links.test.ts`，期望 FAIL。
- [ ] **Step 3: 实现。** 写入流程：`mkdir` 后把目录设为 0700 → 删除残留的 `.tmp` → 以 `wx` 标志、0600 权限打开 → 写入 → `fsync` → `rename`。读取时尽力把文件权限改回 0600。
- [ ] **Step 4: 运行，确认通过。** 同上命令，期望 PASS。
- [ ] **Step 5: 提交**

```bash
git add desktop/electron/src/token.ts desktop/electron/src/client-links.ts tests/desktop-token.test.ts tests/desktop-client-links.test.ts
git commit -m "feat(devices): port the update token file and client links"
```

---

### Task 9: 启动决策与宿主管理

**Files:**
- Create: `desktop/electron/src/startup.ts`、`desktop/electron/src/host.ts`
- Test: `tests/desktop-startup.test.ts`

**Interfaces:**
- Consumes: `src/service/manager.ts` 的 `ServiceManager`、`ServiceStatus`、`ServiceDeps`；`src/service/launchctl.ts` 的 `systemRunner`；`src/app/health.ts` 的 `parseHealthReport`；`scripts/payload.ts` 的 `NODE_RUNTIME_VERSION`。
- Produces:
  ```ts
  // host.ts
  export interface HealthSummary { ok: boolean; version: string; activeTasks: number | null; instance: string | null }
  export function serviceManager(payloadRoot: string, home: string): ServiceManager;
  // 构造 ServiceDeps：repoRoot 为 payloadRoot，nodePath 为 join(payloadRoot, 'node/bin/node')，nodeVersion 为 `v${NODE_RUNTIME_VERSION}`，
  // devDataDir 为 join(payloadRoot, '.dailybot')；portInUse 与 fetchHealth 复用 src/service/run.ts 的实现（导出它们，不复制）
  export function probeHealth(port: number, fetchImpl?: typeof fetch): Promise<HealthSummary | null>; // 单次 2 s 超时，非 200 返回 null
  export function sameInstall(found: string | null, expected: string | null): boolean;
  export function waitHealthy(probe: () => Promise<HealthSummary | null>, timeoutMs: number,
    sleep?: (ms: number) => Promise<void>): Promise<HealthSummary | null>;   // 轮询间隔 250 ms
  // startup.ts
  export const HOST_START_TIMEOUT_MS = 30_000;
  export type StartupDecision = { kind: 'ready' } | { kind: 'start' } | { kind: 'install'; dataDir: string | null; lan: boolean }
    | { kind: 'confirmTakeover'; dataDir: string; lan: boolean } | { kind: 'needsMove' };
  export function decideStartup(status: ServiceStatus | null, payloadRoot: string): StartupDecision;
  export type HostState = { phase: 'starting' | 'blocked' | 'updating'; message: string }
    | { phase: 'failed'; error: string; logDir: string } | { phase: 'ready' };
  export interface StartupPorts { manager: Pick<ServiceManager, 'status' | 'install' | 'start'>;
    recover(notice: (message: string) => void): Promise<boolean>;  // false = 正在重启到旧版本，停止启动
    confirmTakeover(): Promise<boolean>; probe(port: number, instance: string | null): Promise<HealthSummary | null>;
    openHost(port: number): void; onReady(port: number, instance: string | null): void; setState(state: HostState): void;
    setHostLabel(label: 'starting' | 'running' | 'stopped' | 'failed'): void; quit(): void; logDir: string }
  export function hostUrl(port: number, pendingChat: string | null): string; // http://127.0.0.1:<port>/?shell=desktop[#open/<id>]
  export function runStartup(payloadRoot: string, ports: StartupPorts): Promise<void>;
  ```
  文案常量逐字取自 `startup.rs`（`CHECKING`、`INSTALLING`、`STARTING`、`WAITING`、`NEEDS_MOVE`、`NOT_READY`、`FOREIGN_HOST`、`UNHEALTHY`）。安装时传 `{ lan, importChoice: 'skip', dataDir }`。`ServiceError` 的消息原样显示；其他异常显示 `'后台服务程序返回了无法识别的结果'`，不显示栈。

- [ ] **Step 1: 写失败测试。** 平移 `startup.rs` 与 `host.rs` 中启动决策和健康检查的测试：`decide_*` 6 个、`wait_healthy_*` 2 个、`health_response_*` 3 个、`another_installs_host_is_not_ours…`、`waiting_for_our_host_ignores_another_installs_healthy_host`、`host_url_marks_the_page…`（期望值 `http://127.0.0.1:4317/?shell=desktop`；传入待开聊天时以 `#open/<id>` 结尾）。`parse_status_*` 与 `cli_error_json_*` 不再移植，因为不再解析 CLI JSON。`probeHealth` 对一个 `node:http` 临时服务器测试：返回 200 的读出 `ok`/`version`/`activeTasks`，返回 503 的得到 `null`，`version` 为 null 时读作 `'dev'`。再用假 `StartupPorts` 测 `runStartup` 的四条路径：
  - 已安装且在运行：`openHost` 后进入 `ready`；
  - 由仓库托管且用户拒绝接管：调用 `quit()`；
  - 30 秒内一直没有就绪：进入 `failed`，`error` 为 `'宿主在 30 秒内没有就绪'`，宿主标签为 `failed`；
  - `recover` 返回 false：不调用 `manager.status()`。
- [ ] **Step 2: 运行，确认失败。** `pnpm vitest run tests/desktop-startup.test.ts`，期望 FAIL。
- [ ] **Step 3: 实现。** 从 `src/service/run.ts` 导出 `portInUse` 与 `fetchHealth`，供 `host.ts` 复用。改动只限导出，不改行为。
- [ ] **Step 4: 运行，确认通过。** `pnpm vitest run tests/desktop-startup.test.ts tests/service-*.test.ts`，期望 PASS。
- [ ] **Step 5: 提交**

```bash
git add desktop/electron/src/startup.ts desktop/electron/src/host.ts src/service/run.ts tests/desktop-startup.test.ts
git commit -m "feat(devices): decide startup and manage the host through ServiceManager"
```

---

### Task 10: 计划结果通知与 `unknown` 权限

**Files:**
- Create: `desktop/electron/src/notifications.ts`
- Modify: `src/notifications/service.ts:29`（`CLIENT_PERMISSIONS` 加 `'unknown'`）、`web/src/notification-view.ts:36`（`clientLine`）
- Test: `tests/desktop-notifications.test.ts`、`tests/routine-notifications.test.ts`、`tests/notification-ui.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type ShellPermission = 'unknown' | 'unsupported';
  export interface ClaimItem { id: string; ids: string[]; title: string; body: string; botId: string | null }
  export type Delivery = 'sent' | 'failed' | 'noAnswer';
  export interface Notifier { show(item: ClaimItem, onClick: (botId: string | null) => void): Promise<Delivery> } // 10 s 内无回应 → noAnswer
  export function nextStep(pending: number, permission: ShellPermission): 'wait' | 'deliver';
  export function ackBody(item: ClaimItem, delivery: Exclude<Delivery, 'noAnswer'>): string;
  export function deliverRound(port: number, permission: ShellPermission, notifier: Notifier,
    onClick: (botId: string | null) => void, fetchImpl?: typeof fetch): Promise<void>;
  export function startNotifications(port: number, instance: string | null, deps: { permission: ShellPermission; notifier: Notifier;
    onClick(botId: string | null): void; probe(port: number, instance: string | null): Promise<HealthSummary | null> }): void; // 只启动一次，5 s 一轮
  export function openChatScript(botId: string): string | null; // location.hash = '#open/' + encodeURIComponent(<JSON 字面量>)
  ```
  请求都带 `Origin: http://127.0.0.1:<port>` 和 `Content-Type: application/json`。`ackBody` 的结果是 `{"ids":[…],"result":"sent"}` 或 `{"ids":[…],"result":"failed","reason":"system-error"}`；`unknown` 权限下不会出现 `permission-denied`。`clientLine` 对 `unknown` 返回 `{ text: '客户端读不到 macOS 的通知权限。计划结果会交给系统弹出；如果一直没看到通知，请在系统设置里检查 Dailybot 的通知。', warn: false }`。

- [ ] **Step 1: 写失败测试。** 平移 `notifications.rs` 中仍适用的测试：`nothing_pending_or_no_support_means_no_claim`、`answers_say_what_macos_did`（只保留 sent 与 system-error）、`claim_items_read_single_results_and_summaries`、`clicking_opens_the_chat_through_the_page_hash`（包括构造过的 id 仍是 JSON 字面量、空 id 返回 null）、`requests_carry_the_client_origin_and_length`（对一个 `node:http` 临时服务器检查 `Origin` 头）、`only_a_200_answer_has_a_body`。另加：
  - `unknown` 权限且有待发项时，先 claim 再 ack sent；
  - `noAnswer` 不发 ack。

  在 `tests/routine-notifications.test.ts` 加：`reportClient('unknown')` 能被保存和读回，旧记录 `granted` 照常读取。在 `tests/notification-ui.test.ts` 加：`clientLine` 对 `unknown` 返回上面的文案。
- [ ] **Step 2: 运行，确认失败。** `pnpm vitest run tests/desktop-notifications.test.ts tests/routine-notifications.test.ts tests/notification-ui.test.ts`，期望 FAIL。
- [ ] **Step 3: 实现，并改宿主与网页。** 检查 `src/api/routes.ts` 中 PUT `/api/notifications/client` 的 schema 是否由 `CLIENT_PERMISSIONS` 生成；不是的话同步加入 `'unknown'`。
- [ ] **Step 4: 运行，确认通过。** 同上命令，期望 PASS。
- [ ] **Step 5: 提交**

```bash
git add desktop/electron/src/notifications.ts src/notifications/service.ts src/api/routes.ts web/src/notification-view.ts \
  tests/desktop-notifications.test.ts tests/routine-notifications.test.ts tests/notification-ui.test.ts
git commit -m "feat(devices): deliver routine notifications from the Electron shell"
```

---

### Task 11: 窗口、IPC、托盘与本地页面

**Files:**
- Create: `desktop/electron/src/navigation.ts`、`desktop/electron/src/ipc.ts`、`desktop/electron/src/preload.ts`、`desktop/electron/src/windows.ts`、`desktop/electron/src/tray.ts`
- Modify: `desktop/electron/src/main.ts`
- Move: `desktop/ui/*` → `desktop/electron/ui/`（`git mv`），`desktop/src-tauri/icons/*` → `desktop/electron/icons/`（`git mv`）
- Modify: `desktop/electron/ui/*.js`，把 `window.__TAURI__.core.invoke` 改成 `window.dailybotShell.invoke`
- Test: `tests/desktop-navigation.test.ts`、`tests/desktop-ipc.test.ts`

**Interfaces:**
- Consumes: 任务 6–10 的全部 Produces。
- Produces:
  ```ts
  // navigation.ts
  export type Navigation = { kind: 'clientAction'; action: ClientAction } | { kind: 'inApp' } | { kind: 'external' };
  export function navigationDecision(url: string, hostOrigin: string | null): Navigation;
  // ipc.ts
  export type LocalPage = 'index.html' | 'settings.html' | 'update.html' | 'prompt.html';
  export const PAGE_COMMANDS: Record<LocalPage, readonly string[]>; // index: host_state, retry_startup；settings: token_configured, save_token,
    // clear_token；update: update_progress, cancel_update；prompt: update_prompt, answer_update_prompt, open_update_notes
  export function commandAllowed(command: string, senderUrl: string, uiRoot: string): boolean; // senderUrl 必须是 file://<uiRoot>/<页面>
  export function saveTokenArgs(args: unknown): string;     // 显式校验 { token: string }，否则抛错
  export function answerPromptArgs(args: unknown): boolean; // 显式校验 { accept: boolean }
  ```
  窗口规格：
  - **主窗口**：1280×820，最小 380×560，`titleBarStyle: 'hiddenInset'`，安全选项见 Global Constraints，无 preload。
  - **启动覆盖层**：用一个 `WebContentsView` 盖满主窗口内容区，它带 preload，加载 `ui/index.html`。宿主就绪后移除这层，主窗口自己的 webContents 加载 `hostUrl()`。这样远程页面所在的 webContents 从来没有 preload（设计第 3.4 节），启动页仍显示在同一个窗口里。
  - **其他窗口**：设置窗 460×380，标题“更新设置”；进度窗 440×400，标题“更新 Dailybot”；提示窗 480×440，标题“更新 Dailybot”，不能缩放、最小化或最大化。三者都不可缩放，带 preload。
  - **主窗口行为**：关闭只隐藏；提示窗关闭等于点“稍后”；主窗口获得焦点时调用 `controller.showResult()`；Dock 图标被点击时显示窗口。`second-instance` 事件显示已有窗口；拿不到单实例锁时直接 `app.quit()`。
  - **菜单**：托盘与应用菜单的 id、文案、顺序和动作按 `tray.rs`；⌘, 调用 `executeJavaScript("location.hash = '#settings/general'")`。

- [ ] **Step 1: 写失败测试。** `tests/desktop-navigation.test.ts`：
  ```ts
  const host = 'http://127.0.0.1:4317';
  expect(navigationDecision('dailybot-client://check-updates', host)).toEqual({ kind: 'clientAction', action: 'check-updates' });
  expect(navigationDecision(`${host}/?shell=desktop#settings`, host)).toEqual({ kind: 'inApp' });
  expect(navigationDecision('http://127.0.0.1:4399/', host)).toEqual({ kind: 'external' });
  expect(navigationDecision('https://github.com/lighters/Dailybot', host)).toEqual({ kind: 'external' });
  expect(navigationDecision('dailybot-client://uninstall', host)).toEqual({ kind: 'external' });
  expect(navigationDecision('file:///etc/passwd', host)).toEqual({ kind: 'external' });
  ```
  `tests/desktop-ipc.test.ts`：
  - 每个页面只允许自己的命令；
  - 宿主地址 `http://127.0.0.1:4317/` 请求任何命令都被拒绝；
  - `file://` 的同名页面若不在 `uiRoot` 下，也被拒绝；
  - `saveTokenArgs({ token: 1 })` 抛错；
  - `answerPromptArgs({ accept: 'yes' })` 抛错。
- [ ] **Step 2: 运行，确认失败。** `pnpm vitest run tests/desktop-navigation.test.ts tests/desktop-ipc.test.ts`，期望 FAIL。
- [ ] **Step 3: 实现纯模块与 preload。** `navigationDecision` 的规则：`inApp` 只在 `new URL(url).origin === hostOrigin` 时成立；系统浏览器打开前只放行 `http:`、`https:`，其他协议直接丢弃。preload 只暴露 `invoke(command: string, args?: unknown): Promise<unknown>`，转发到 `ipcRenderer.invoke('shell', command, args)`。
- [ ] **Step 4: 实现 `windows.ts`、`tray.ts`、`main.ts` 并迁移页面。** `main.ts` 的启动顺序：
  1. 拿单实例锁；
  2. `app.whenReady()`；
  3. `session.defaultSession.setPermissionRequestHandler((_, __, cb) => cb(false))`；
  4. 建托盘与应用菜单；
  5. 建主窗口和启动覆盖层；
  6. 调用 `runStartup`，其 `recover` 端口接任务 6 的 `recoverAtStart`；只有 `app.isPackaged` 且可执行文件位于 `.app` 内时才传入 `UpdateRoots`；
  7. `onReady` 时启动托盘的宿主轮询（15 s）、`startNotifications` 和 `controller.schedule`。

  主窗口通过 `will-navigate` 与 `setWindowOpenHandler` 调用 `navigationDecision`。`ipcMain.handle('shell', …)` 先检查 `commandAllowed(command, event.senderFrame.url, uiRoot)`，不通过就抛 `Error('不允许的命令')`。通知权限：`app.isPackaged` 时为 `'unknown'`，否则为 `'unsupported'`。`DAILYBOT_DESKTOP_PAYLOAD` 只在未打包时读取；打包后宿主载荷一律是 `process.resourcesPath + '/host'`。
- [ ] **Step 5: 运行与手动验证。** 跑 `pnpm vitest run tests/desktop-*.test.ts`、`pnpm typecheck`、`pnpm desktop:build`，期望全部 PASS。**[Mac]** 再依次执行 `pnpm build && pnpm payload && pnpm desktop:dev`，期望：
  - 启动页依次显示“正在检查后台服务…”和“正在等待宿主就绪…”，之后显示网页；
  - 托盘菜单十项齐全；
  - ⌘, 打开设置；
  - 关窗后从 Dock 点开能恢复；
  - 聊天里的外部链接在系统浏览器打开。
- [ ] **Step 6: 提交**

```bash
git add desktop/electron/src desktop/electron/ui desktop/electron/icons tests/desktop-navigation.test.ts tests/desktop-ipc.test.ts
git commit -m "feat(devices): add the Electron windows, tray and local pages"
```

（`git mv` 带来的旧路径删除会一起暂存。提交前检查 `git diff --staged --stat`，确认没有混入其他文件。）

---

### Task 12: 网页拖动条

**Files:**
- Modify: `web/src/App.tsx`（在根布局里加拖动条元素）、`web/src/styles.css`（`:root[data-shell="desktop"]` 段，约 1141 行）、`Design.md`
- Test: `tests/navigation.test.ts` 或新增 `tests/desktop-titlebar.test.ts`

**Interfaces:**
- Produces: `<div className="titlebar-drag" aria-hidden="true"/>`，只在 `document.documentElement.dataset.shell === 'desktop'` 时渲染。CSS：`position: fixed; inset: 0 0 auto 0; height: var(--titlebar); app-region: drag;`，如果探针 4 发现需要，再加 `-webkit-app-region: drag`。另设一个低于弹层的 `z-index`，不加 `pointer-events: none`，因为拖动由系统处理。

- [ ] **Step 1: 写失败测试。** 静态渲染 `App`：设置 `dataset.shell = 'desktop'` 时，输出恰好有一个 `.titlebar-drag`，且它带 `aria-hidden="true"`、内部没有可聚焦元素；不设时没有这个元素。入口清单的现有断言保持不变。
- [ ] **Step 2: 运行，确认失败。** `pnpm vitest run tests/desktop-titlebar.test.ts`，期望 FAIL。
- [ ] **Step 3: 实现，并在 Design.md 写一段桌面拖动条说明。** 顶部 28 px 空白，可拖动，双击缩放，不放控件。入口清单 `web/src/panel.ts` 不改。
- [ ] **Step 4: 运行，确认通过。** `pnpm vitest run tests/desktop-titlebar.test.ts tests/navigation.test.ts`，期望 PASS。
- [ ] **Step 5: 提交**

```bash
git add web/src/App.tsx web/src/styles.css Design.md tests/desktop-titlebar.test.ts
git commit -m "feat(web): render the desktop drag strip under the hidden title bar"
```

---

### Task 13: 打包、签名与迁移桥发布

**Files:**
- Modify: `desktop/electron-builder.yml`、`scripts/release.ts`、`scripts/release/preflight.ts`、`scripts/release/signing.ts`
- Create: `scripts/release/bridge.ts`，以及按探针 1 结论决定是否创建 `desktop/electron/entitlements.mac.plist`
- Test: `tests/release-preflight.test.ts`、`tests/release-signing.test.ts`、`tests/release-bridge.test.ts`

**Interfaces:**
- Consumes: `scripts/release/manifest.ts` 的 `buildManifest`（迁移桥的 `latest.json` 继续用它）。
- Produces:
  ```ts
  // signing.ts
  export const SIGNING_CERT_MIN_VALID_DAYS = 30;
  export function certificateExpiry(pem: string): Date;           // 用 node:crypto X509Certificate().validTo 解析
  export function certificateExpiresSoon(expiry: Date, now: Date): boolean;
  // preflight.ts —— ReleaseEnv 去掉 updaterConfigured，增加：
  //   signingIdentity: string | null; certificateExpiry: Date | null; now: Date
  export const PROBLEM_SIGNING_CERT = '找不到代码签名证书“Dailybot Local Signing”，已停止发布（见 runbook“一次性设置：代码签名证书”）';
  export const PROBLEM_CERT_EXPIRING = '代码签名证书将在 30 天内过期，请先续期，否则已装客户端无法更新';
  // bridge.ts
  export const BRIDGE_END = '2026-11-04';
  export function bridgeActive(now: Date): boolean;               // 上海日期 <= BRIDGE_END
  export function expectedAssets(version: string, bridge: boolean): string[];
  // 始终包含：Dailybot-<v>-arm64.dmg、Dailybot-<v>-arm64-mac.zip、其 .blockmap、latest-mac.yml；bridge 为 true 时另加
  // Dailybot.app.tar.gz、Dailybot.app.tar.gz.sig、latest.json。实际文件名以第 3 步首次构建的产物为准，并写进这个测试
  export function latestMacMatches(yaml: string, version: string, zipSha512: string): boolean;
  ```
  对 `release.ts` 的改动：
  - **去掉**：`cargo test`、`TAURI_CONFIG`/`updaterConfigured`、`AD_HOC_*` 回退、`CARGO_*`。
  - **`packageApp`**：执行 `pnpm desktop:build`，再执行 `electron-builder --mac --arm64 --publish never -c.extraMetadata.version=<v> -c.mac.identity=<证书 hash>`。
  - **迁移桥（`bridgeActive` 为真时）**：
    1. 打包：`COPYFILE_DISABLE=1 tar -czf Dailybot.app.tar.gz -C <dist>/mac-arm64 Dailybot.app`；
    2. 签名：`pnpm exec tauri signer sign Dailybot.app.tar.gz`，环境变量 `TAURI_SIGNING_PRIVATE_KEY` 取钥匙串里的私钥，`TAURI_SIGNING_PRIVATE_KEY_PASSWORD=''`；
    3. 生成 `latest.json`，沿用现有流程。
  - **`verify`**：用 `expectedAssets` 核对资产；下载 `latest-mac.yml`，用 `latestMacMatches` 核对其中的版本与 `.zip` 的 sha512。

  `electron-builder.yml` 补上 `mac.identity`（由命令行覆盖）、`mac.hardenedRuntime`，以及按探针 1 决定的 `entitlements`、`notarize: false` 和 Global Constraints 列出的 `electronFuses` 五项。

- [ ] **Step 1: 写失败测试。**
  - `release-preflight`：
    - 找不到签名身份时报 `PROBLEM_SIGNING_CERT`；
    - 证书在 29 天后过期时报 `PROBLEM_CERT_EXPIRING`，31 天时不报；
    - `bridgeActive` 时要求钥匙串里有 minisign 私钥（沿用 `PROBLEM_SIGNING_KEY`），2026-11-05 起不再要求；
    - 不再出现 `PROBLEM_UPDATER`。
  - `release-signing`：`certificateExpiry` 能解析一份测试 PEM。PEM 在测试里用 `openssl req -x509` 生成后作为夹具存进 `tests/fixtures/`，只放公钥证书，不放私钥。
  - `release-bridge`：
    - `bridgeActive(new Date('2026-11-04T15:59:00Z'))` 为 true，`2026-11-04T16:00:00Z`（上海 11-05）为 false；
    - `expectedAssets` 在两种情况下给出的列表；
    - `latestMacMatches` 遇到版本不符或 sha512 不符时返回 false。
- [ ] **Step 2: 运行，确认失败。** `pnpm vitest run tests/release-*.test.ts`，期望 FAIL。
- [ ] **Step 3: 实现。** 先做纯函数，再改 `release.ts`。**[Mac]** 首次实际构建 `electron-builder --dir`，用产物文件名校正 `expectedAssets` 和它的测试。
- [ ] **Step 4: 运行，确认通过。** `pnpm vitest run tests/release-*.test.ts`，期望 PASS。**[Mac]** 不发布，只做构建：`DAILYBOT_VERSION=0.20261021.99 pnpm build && pnpm payload`，再执行 `electron-builder … --publish never`。检查 `codesign -dv` 显示的身份；用 `npx @electron/fuses read --app <app>` 确认五项 fuse；用 `npx @electron/asar list` 确认 asar 中没有 `node_modules`；确认 `Contents/Resources/host/node/bin/node` 存在。
- [ ] **Step 5: 提交**

```bash
git add desktop/electron-builder.yml scripts/release.ts scripts/release/preflight.ts scripts/release/signing.ts scripts/release/bridge.ts \
  tests/release-preflight.test.ts tests/release-signing.test.ts tests/release-bridge.test.ts tests/fixtures/<证书夹具>
git commit -m "feat(devices): build, sign and publish the Electron client with a Tauri bridge"
```

---

### Task 14: 删除 Tauri 外壳与同步文档

**Files:**
- Delete: `desktop/src-tauri/`（`git rm -r`）
- Modify: `package.json`（删除 `"tauri"` 脚本；保留 `@tauri-apps/cli`，迁移桥期间要用它的 `signer sign`）、`.gitignore`（删除 `desktop/src-tauri/*` 三行）
- Modify docs:
  - `ROADMAP.md` R5-06：外壳改为 Electron；新增“2026-11-04 后删除迁移桥”任务，状态“计划”；
  - `docs/operations/runbook.md` 桌面客户端与发布章节：证书备份与续期、迁移桥、`desktop:dev`、手动恢复 `previous-app`、2026-11-04 后停在 Tauri 版的客户端需手动安装 `.dmg`；删除 `tauri build` 和 `tauri.conf.json` 公钥相关步骤，签名私钥一节标注“迁移桥期间仍需要”；
  - `docs/operations/lessons-learned.md`：WKWebView 与 Tauri 插件条目标注“Tauri 时期”，并追加本次教训；
  - `docs/design/2026-10-19-desktop-client-release-design.md`：在开头加一行，说明 Tauri 部分已被新设计取代；
  - `changes/` 新页面及 `changes/index.html` 条目。

- [ ] **Step 1: 确认没有残留引用。** `git rm -r desktop/src-tauri` 之后运行 `rg -n "src-tauri|__TAURI__|tauri build|cargo test" --glob '!docs/plans/**' --glob '!docs/design/2026-10-1*'`。期望：只剩历史验收记录与迁移桥里的 `tauri signer sign`。
- [ ] **Step 2: 更新文档。**
- [ ] **Step 3: 验证。** `pnpm check --base <分支起点>`，期望通过；文档链接逐个点开检查。
- [ ] **Step 4: 提交。** 分成两个提交：一个只做删除与脚本改动，一个只改文档。

```bash
git add -u desktop/src-tauri package.json .gitignore
git commit -m "refactor(devices): remove the Tauri shell"
git add ROADMAP.md docs/operations/runbook.md docs/operations/lessons-learned.md docs/design/2026-10-19-desktop-client-release-design.md changes/
git commit -m "docs: describe the Electron shell, its bridge and recovery"
```

---

### Task 15: 界面验收与独立审阅

**Files:**
- Modify: `docs/operations/electron-shell-acceptance.md`

- [ ] **Step 1: 跑 E2E。** 在隔离宿主上按 `scripts/e2e/README.md` 运行 `scripts/e2e/e2e-ia.mjs` 与 `scripts/e2e/e2e-sweep.mjs`，期望全部通过。
- [ ] **Step 2: 截图 [Mac]。** 在 Electron 窗口里按 1280、1920 和最小宽度 380 截图，每张亲自看。在验收记录里回答 AGENTS.md「界面改动」的三个问题，并记下拖动条可拖动、双击能缩放、不挡控件。
- [ ] **Step 3: 独立只读审阅。** 交给另一个代理，审阅范围：运行时、权限（IPC 白名单、导航、fuses、令牌）、更新状态机与发布脚本、界面入口清单。审阅结论写进验收记录。对每条发现，要么修复，要么写明不修的理由。
- [ ] **Step 4: 提交**

```bash
git add docs/operations/electron-shell-acceptance.md
git commit -m "docs: record Electron shell UI acceptance and review"
```

---

### Task 16: 真实验收 [Mac]

设计第 9.3 节第 1–8 项。使用临时 HOME 和临时数据目录，以及只用于验收的 `Dailybot Acceptance` 包名与 bundle id（`-c.appId=com.dailybot.desktop.acceptance -c.productName="Dailybot Acceptance"`）。更新源用 generic provider，指向本机 HTTP 服务器，不碰正式 Release。第 9 项（桥接升级）只能在合入后的第一次真实 `pnpm release` 之后验收，记为“待首次发布”。

- [ ] **Step 1: 逐项执行第 1–8 项。** 每项记下命令、观察到的结果，以及 `Dailybot Updates/` 与快照目录的实际状态。
- [ ] **Step 2: 记录大小。** 记下 `.dmg`、`.zip` 和 `.app` 的实际大小，并与最近一个 Tauri 版本对比。
- [ ] **Step 3: 提交验收记录。** 然后按设计第 10 节合入 `main`；合入后执行第一次 `pnpm release`，再回来补第 9 项。

```bash
git add docs/operations/electron-shell-acceptance.md
git commit -m "docs: record Electron shell end-to-end acceptance"
```
