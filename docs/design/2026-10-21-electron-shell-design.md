2026-11-13 起，安装包和更新由公开仓库 `lighters/Dailybot-Releases` 提供，
客户端匿名检查更新，不需要 GitHub 只读令牌。下文里的私有仓库更新方式是当时的方案。

# Electron 桌面外壳设计（替换 Tauri 2）

日期：2026-10-21 · 状态：设计已确认，未实施 · 基线：`42a4fd6` · 关联：[ROADMAP.md](../../ROADMAP.md) R5-06、[桌面客户端与每日发布设计](2026-10-19-desktop-client-release-design.md)、[AGENTS.md](../../AGENTS.md)

2026-11-19 变化：右上角状态图标及其菜单已从桌面外壳源码移除，维护操作见[现行运行说明](../operations/runbook.md#dailybot-应用菜单)。

本文取代[桌面客户端与每日发布设计](2026-10-19-desktop-client-release-design.md)中与 Tauri 相关的部分：§1 决定 1（外壳选型）、§3.2（目录与组件）、§5.1 的 `latest.json` 与 minisign、§5.3 第 1、6 步（校验与替换）、§6 第 3 步的 `tauri build`。宿主侧改动（§3.3）、首次启动（§4）、确认与回滚（§5.4–5.5）、版本号与发布流程（§6 其余部分）、凭据准备（§7 的令牌部分）继续有效，下文只写变化。

## 1. 目标

用 Electron 外壳替换 `desktop/src-tauri/`，功能与现有客户端等价；已安装的 Tauri 客户端在应用内升级到 Electron 版；同一次合入删除 Rust 外壳。

### 动机

1. **WebView 行为一致**：WKWebView 不实现 `window.confirm`、被通知唤到前台时不报告焦点（见 [lessons-learned](../operations/lessons-learned.md)）。Electron 用 Chromium，与 Chrome 和 E2E 使用同一内核。
2. **外壳改用 TypeScript**：约 5,900 行 Rust 改为 TypeScript，与宿主共用 `src/service/` 等代码，测试并入 `pnpm test`。
3. **为 R6 电脑能力铺路**：之后的受控浏览器可以直接使用 Chromium 的 `webContents`、会话分区与 CDP。本次不实现（见“不在本次范围”）。
4. **对齐 Grok Bot**：Grok Bot 与 Cue 都是 Electron 客户端（[调研](../research/2026-10-17-cue-vs-grokbot.md)）。

### 已确认的决定

| # | 决定 |
|---|---|
| 1 | 外壳使用 **Electron**，打包用 **electron-builder**，更新用 **electron-updater**（GitHub provider，私有仓库模式）。 |
| 2 | 范围是等价迁移加迁移桥。R6 受控浏览器另起一轮，在新外壳上做。 |
| 3 | 系统通知接受降级：不写原生代码，读不到 macOS 真实授权状态，重启前发出的通知被点击时只打开主窗口（第 7 节）。 |
| 4 | 宿主仍是 launchd 托管的独立 Node 24（`Resources/host/node`），不用 Electron 自带的 Node 运行。 |
| 5 | 代码签名身份“Dailybot Local Signing”成为更新的信任根；找不到该证书时停止发布，不再回退到 ad-hoc 签名（第 4.6 节）。 |
| 6 | 迁移桥保留 14 天，到 2026-11-04 为止（第 5 节）。 |
| 7 | bundle id `com.dailybot.desktop`、产品名 `Dailybot`、图标、`Contents/Resources/host` 路径不变。 |

### 被否决的方案

| 方案 | 否决理由 |
|---|---|
| 自研 TypeScript 更新器（移植 `updater.rs`，`node:crypto` 校验 Ed25519，自己替换应用） | 不依赖 Squirrel.Mac 对签名身份的校验，但更新下载、校验与替换都要自研维护。选择了现成的 electron-updater。 |
| Electron Forge | 它的自动更新服务（update.electronjs.org）只支持公开仓库，更新仍要自写，只是多了一层打包框架。 |
| 用 `ELECTRON_RUN_AS_NODE` 运行宿主 | 宿主的 Node 版本会被 Electron 版本绑住，加密库也从 OpenSSL 变为 BoringSSL；本设计还要关闭 RunAsNode 熔断。 |
| 主进程接原生 UserNotifications 模块 | 能保持真实权限与跨重启点击，但要引入原生代码并处理与 Electron 自身通知代理的冲突；选择接受降级。 |
| 不做迁移桥，Electron 版手动安装 | 已装客户端每天都在应用内更新，手动重装会打断这个流程。 |

### 不在本次范围

R6 受控浏览器与 Computer 面板接入；Apple Developer ID 签名与公证；Intel Mac、Linux、Windows；CI 构建；恢复通知真实权限与跨重启点击。

## 2. 现状

- `desktop/src-tauri/src/` 共 14 个模块：`main.rs`（窗口与生命周期）、`startup.rs` 和 `host.rs`（启动决策；调用应用内的 service CLI 并解析 JSON）、`tray.rs`（菜单栏与应用菜单）、`updater.rs`、`update_state.rs`、`feed.rs`、`progress.rs`、`update_prompt.rs`（检查、提示、进度、快照、确认与回滚）、`token.rs`（0600 令牌文件与旧钥匙串迁移）、`notifications.rs` 和 `user_notifications.rs`（计划结果通知）、`titlebar.rs`（原生透明拖动条）、`client_links.rs`（`dailybot-client://` 链接）。另有 4 个本地页面 `desktop/ui/{startup,settings,update,prompt}.js`。
- `scripts/release.ts` 调用 `tauri build`，签名私钥存于钥匙串账户 `tauri-signing-key`；产物为 `.dmg`、`.app.tar.gz`、`.sig`、`latest.json`。代码签名优先使用“Dailybot Local Signing”，找不到时回退到 ad-hoc 签名。
- 本机 `/Applications/Dailybot.app` 为 `0.20261021.4`；2026-10-21 当天发布了 5 个版本。
- Tauri 2.12.4 在更新后用 `open -n <应用包>` 重启（`tauri/src/process.rs`），不依赖可执行文件名；`tauri-plugin-updater` 2.14.0 在 macOS 上把 `.tar.gz` 解到同一卷的临时目录，再与当前应用整包交换。

## 3. 架构

### 3.1 进程模型

| 进程 | 内容 |
|---|---|
| Electron 主进程 | 窗口、菜单栏、启动与宿主管理、更新、通知、令牌。TypeScript 源码由现有 Vite 打成单文件 `main.cjs`（`electron` 为 external），electron-updater 打进这个文件，不进入宿主载荷的 `node_modules`。 |
| 主窗口渲染进程 | 加载宿主提供的 Web 界面，与浏览器访问的是同一份。 |
| 本地页面渲染进程 | 4 个本地页面，每个通过 preload 拿到自己需要的命令。 |
| 宿主（不变） | launchd 服务 `com.dailybot.host`，程序为 `Resources/host/node/bin/node`。关闭窗口、退出应用都不停止它。 |

### 3.2 目录与模块对照

```
desktop/
  electron/
    src/main.ts            生命周期、单实例锁、主窗口
    src/startup.ts         启动决策与“正在启动”页面
    src/tray.ts            菜单栏与应用菜单
    src/updates/           electron-updater 封装、提示、进度、快照/确认/回滚状态机
    src/notifications.ts   计划结果通知
    src/token.ts           令牌文件
    src/client-links.ts    dailybot-client:// 链接
    src/preload.ts         本地页面的 contextBridge
    ui/                    startup / settings / update / prompt 页面（由 desktop/ui 迁入）
    icons/                 由 src-tauri/icons 迁入
  electron-builder.yml
  payload/                 不变
```

| Tauri 模块 | Electron 模块 | 说明 |
|---|---|---|
| `main.rs`、`titlebar.rs` | `main.ts` | 拖动条改由网页提供（第 3.4 节） |
| `startup.rs`、`host.rs` | `startup.ts` | 直接调用 `ServiceManager`（第 3.5 节） |
| `tray.rs` | `tray.ts` | 菜单条目与文案不变 |
| `updater.rs`、`feed.rs`、`progress.rs`、`update_prompt.rs`、`update_state.rs` | `updates/` | 检查、下载与安装交给 electron-updater；状态机原样移植 |
| `token.rs` | `token.ts` | 去掉旧钥匙串迁移（第 3.6 节） |
| `notifications.rs`、`user_notifications.rs` | `notifications.ts` | 第 7 节 |
| `client_links.rs` | `client-links.ts` | 三个动作不变 |

合入时删除 `desktop/src-tauri/` 与 `desktop/ui/`。

### 3.3 依赖

以精确版本加入根目录 `devDependencies`：`electron`、`electron-builder`、`electron-updater`。实施时选当时最新稳定大版本中发布已满两周的补丁版本，并在提交正文写明必要性与第 1 节的替代方案。过渡期保留 `@tauri-apps/cli`，只用于 `tauri signer sign`；删除根目录的 `tauri` 脚本。electron-updater 由 Vite 打进主进程文件，宿主载荷用 `pnpm install --prod` 组装时不会带上这三个包。

### 3.4 窗口与安全边界

- **主窗口**：加载 `http://127.0.0.1:<port>/?shell=desktop`；`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`，不设 preload，远程页面没有任何 IPC。
  - `will-navigate` 拦截 `dailybot-client://`，执行 `check-updates`、`update-settings`、`notification-settings` 三个动作并取消导航；其他协议和地址照常处理。
  - `setWindowOpenHandler` 把外部链接交给系统浏览器，不在应用里打开新窗口。
  - `session.setPermissionRequestHandler` 拒绝所有权限请求。
- **标题栏**：`titleBarStyle: 'hiddenInset'`。网页在 `?shell=desktop` 下本来就让顶部 28px 不放控件，现在再在这条区域渲染一个设了 `app-region: drag` 的空白元素，用来替换原生透明视图。双击缩放由系统处理。这是网页侧的界面改动，按第 9.4 节验收。
- **Chromium 配置**：`userData` 改为 `~/Library/Application Support/Dailybot Client`。Electron 默认的 `Application Support/Dailybot` 正是宿主的默认数据目录，配置会进入更新快照并被回滚覆盖。
- **窗口行为**：⌘, 用 `webContents.executeJavaScript("location.hash = '#settings/general'")` 打开网页设置；关闭主窗口只隐藏；Dock 图标重新打开时显示窗口；`app.requestSingleInstanceLock()` 保证只有一个客户端实例，第二个实例启动时显示已有窗口后退出。
- **本地页面**：从 asar 内的文件加载，CSP 与现在相同（`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'`）。preload 用 `contextBridge` 暴露与现在同名的 10 个命令：`host_state`、`retry_startup`、`token_configured`、`save_token`、`clear_token`、`update_progress`、`cancel_update`、`update_prompt`、`answer_update_prompt`、`open_update_notes`。`ipcMain.handle` 检查 `event.senderFrame.url` 是否为对应本地页面，不是就拒绝。
- **Electron fuses**（electron-builder `electronFuses`）：关闭 `RunAsNode`、`EnableNodeOptionsEnvironmentVariable`、`EnableNodeCliInspectArguments`；开启 `EnableEmbeddedAsarIntegrityValidation`、`OnlyLoadAppFromAsar`。

### 3.5 宿主管理

主进程直接构造 `src/service/manager.ts` 的 `ServiceManager`，载荷根目录传 `process.resourcesPath + '/host'`，不再启动 CLI 再解析 JSON。启动决策（Ready、Start、Install、ConfirmTakeover、NeedsMove）、30 秒健康等待、DMG 与 App Translocation 检测、接管仓库服务前的确认，规则与 `startup.rs` 相同。launchd 服务定义的内容不变；由于 `Resources/host` 路径不变，从 Tauri 版换到 Electron 版时服务定义无需改写。

### 3.6 令牌

令牌仍放在 `~/Library/Application Support/Dailybot Updates/github-release-token`（0600）。从钥匙串迁移旧条目的逻辑不再移植：经迁移桥升级的客户端，在检查到这次更新时已经完成迁移；全新安装的客户端没有旧条目。

## 4. 更新

### 4.1 检查

- `autoUpdater.setFeedURL({ provider: 'github', owner: 'lighters', repo: 'Dailybot', private: true, token })`，每次检查前从令牌文件读取 `token`；`autoDownload = false`，`autoInstallOnAppQuit = false`。
- 检查时机：启动时一次，之后每 6 小时一次（`UPDATE_CHECK_INTERVAL_MS`），菜单栏和 `dailybot-client://check-updates` 都能手动触发。
- 失败仍分五类，显示文案与 `feed.rs` 的 `status_message` 相同：未设置令牌、令牌无效或过期（401/403）、无法连接 GitHub（网络错误、超时、5xx）、还没有发布的版本（没有 latest Release）、更新信息格式错误（缺少或无法解析 `latest-mac.yml`）。electron-updater 的错误码和 HTTP 状态如何对应到这五类，在探针 2 用锁定的版本确定，并写成测试。只显示分类与状态码，**不显示 `error.message`**，因为其中可能含有 URL 或响应正文。
- `autoUpdater.logger` 接到客户端日志；每次检查写一行结果分类。日志不出现令牌（探针 2 核对）。
- 更新清单从 `latest.json` 改为 electron-builder 生成的 `latest-mac.yml`。更新摘要取 Release 正文，正文仍由 `scripts/release/notes.ts` 生成。

### 4.2 提示

规则与[原设计 §5.2](2026-10-19-desktop-client-release-design.md) 相同：本机通知、菜单栏“更新到 x”、提示窗口（版本、摘要、当天 `changes/` 页面、`activeTasks` 大于 0 时说明任务会在重启后继续）、“稍后”在本次运行期间不再弹窗、`failed-version` 记录的版本不自动提示但可以手动重试。

### 4.3 安装

1. 用户点“立即更新”后，调用 `autoUpdater.downloadUpdate(cancellationToken)`，同时打开“更新 Dailybot”进度窗口。进度来自 `download-progress` 事件（已下载字节数与总长度；总长度未知时显示不定进度条）。
2. 只有下载期间可以取消。“下载结束”与“接受取消”在同一把锁下判断：取消要么生效，要么被拒绝并在窗口里说明，不会接受后又丢失。
3. 收到 `update-downloaded` 时，electron-updater 只按 `latest-mac.yml` 校验过 sha512；`autoInstallOnAppQuit` 关闭时 Squirrel.Mac 这时还没有取包，要到 `quitAndInstall()` 里才取包、核对签名身份并暂存（2026-10-21 探针 1 确认）。从这一步起不能再取消，之后的步骤与原设计 §5.3 第 2–5 步相同：写 `pending-update.json`、`service stop`、快照数据目录、把当前应用复制到 `previous-app`。
4. 调用 `autoUpdater.quitAndInstall()`，由 ShipIt 替换应用并重新启动。签名身份不符时 Squirrel 在退出前报 `error`，应用继续运行：按安装失败处理，清除记录、重启宿主、记 `ApplyFailed`，快照保留。Tauri 版是在自己换完包之后才把 `pending-update.json` 的 `phase` 改为 `Installed`；Electron 版在退出前无法知道替换是否成功，所以调用 `quitAndInstall()` 时 `phase` 保持 `Prepared`。新版本启动后，按现有的 `on_startup` 规则（运行的版本等于目标版本即确认，与 `phase` 无关）进入确认。

第 3 步中任一步失败：删除 `pending-update.json`，重新启动服务，提示失败原因；快照保留。

### 4.4 确认与回滚

状态文件和规则**原样保留**，路径都在 `~/Library/Application Support/Dailybot Updates/` 下：`pending-update.json`、`failed-version`、`update-result.json`、`snapshots/pre-<版本>-<时间>/`（保留最近 3 份，`UPDATE_SNAPSHOT_KEEP`）、`previous-app/Dailybot.app`，以及 `.partial-`、`failed-`、`.restoring-`、`.rollback-`、`.replaced-` 这些中间名称。JSON 字段与现有格式完全一致，因为 Electron 版需要接手 Tauri 版写下的记录（第 5 节）。

- 确认：60 秒内（`UPDATE_CONFIRM_TIMEOUT_MS`）`/api/health` 报告 `ok` 且版本等于目标版本。
- 回滚：不经过 Squirrel。先恢复数据快照，再由客户端自己把 `previous-app` 换回原位置，然后调用 `app.releaseSingleInstanceLock()`、执行 `/usr/bin/open -n <应用包>`、`app.exit()`。先释放锁，是为了避免旧版本启动时看到锁还在而立刻退出。
- 回滚失败、结果记录与对话框的规则与原设计 §5.5 相同。

### 4.5 新增的失败方式：ShipIt 替换失败

`quitAndInstall()` 之后如果 ShipIt 替换失败，应用已经退出且不会自动重启，宿主一直停到用户再次打开应用；这段时间 Routine 不运行。旧版本再次启动时，`pending-update.json` 处于 `Prepared`，而运行的是旧版本，于是走现有的 `ResumeOld` 分支：删除记录，正常启动宿主，并发出通知“上次更新没有完成，继续使用 x”（与 Rust 版相同；菜单栏状态行之后会被下一次检查覆盖，不是常驻状态）。不恢复快照，因为新版本从未运行，数据没有被它写过。这不是新规则，Tauri 版在换包前崩溃时走的也是这一支；变化只在于 ShipIt 的失败一定会落到这里。这一点写入第 11 节限制，并在第 9.3 节验收。

### 4.6 信任根的变化

原设计用 minisign 公钥校验更新包。改用 electron-updater 后，sha512 只证明下载完整，可信与否取决于 Squirrel.Mac 对签名身份（designated requirement）的核对：新版本必须由同一张“Dailybot Local Signing”证书签名。因此：

- 证书和私钥要像原来的 minisign 私钥一样备份。证书丢失后，已安装的客户端无法再接受新版本，只能手动下载 `.dmg` 重装。证书过期同样会挡住更新。
- `pnpm release` 找不到证书时停止，不再回退到 ad-hoc 签名，因为 ad-hoc 签名的版本会让所有已装客户端更新失败。
- 前置检查要求证书在 30 天内不过期（`SIGNING_CERT_MIN_VALID_DAYS`）。

## 5. 迁移桥（2026-10-21 至 2026-11-04）

已安装的 Tauri 客户端只读取 `latest.json`，只认 minisign 签名。过渡期内每次 `pnpm release` 额外产出：

1. `Dailybot.app.tar.gz`：把 electron-builder 产出的 `.app` 打包，目录结构与 Tauri 产物相同（根目录是 `Dailybot.app/`），打包时设 `COPYFILE_DISABLE=1`，不带 AppleDouble 文件。
2. `Dailybot.app.tar.gz.sig`：用钥匙串里现有的 minisign 私钥，经 `tauri signer sign` 生成。
3. `latest.json`：格式不变，`darwin-aarch64` 指向这个 `.tar.gz`。

老客户端仍按原流程更新：快照、复制 `previous-app`、换包，最后用 `open -n` 启动 Electron 版。Electron 版启动后读取 Tauri 写下的 `pending-update.json`，完成确认；确认失败就回滚到 `previous-app` 里的 Tauri 版，之后由 Tauri 版处理结果记录。

2026-11-04 之后，另起一个 `chore` 删除 `latest.json`、`.tar.gz` 与 `.sig` 的生成、`@tauri-apps/cli` 依赖和钥匙串里 minisign 私钥的前置检查。届时仍停在 Tauri 版的客户端，需要手动下载 `.dmg` 安装（写入 runbook）。这个删除任务以日期为条件记入 ROADMAP。

## 6. 发布

- 构建：`pnpm build` 与 `pnpm payload` 不变（注入 `DAILYBOT_VERSION`）；主进程用 Vite 构建；然后执行 `electron-builder --mac --arm64 --publish never -c.extraMetadata.version=<版本>`，产出 `.dmg`、`.zip`、`latest-mac.yml` 和 blockmap。`extraResources` 把 `desktop/payload/host` 放到 `Contents/Resources/host`。版本号只在构建时注入，不产生改版本号的提交。
- 签名：`mac.identity` 取“Dailybot Local Signing”，不公证。是否开启 hardened runtime、需要哪些 entitlements，由探针 1 决定并写进配置。
- 前置检查：在原有检查之外，加上证书存在且 30 天内不过期；过渡期内还要求钥匙串里有 minisign 私钥。去掉 `tauri.conf.json` 公钥检查和 `cargo test`。
- 发布流程不变：草稿 → 上传资产 → 正式发布 → 读回核对。上传的资产增加 `.zip`、`latest-mac.yml` 和 blockmap；读回核对时检查 `latest-mac.yml` 中的版本与 `.zip` 的 sha512，过渡期内再检查 `latest.json` 与 `.sig`。第 1–4 步失败时删除草稿和 tag 的规则不变。
- 开发：新增 `pnpm desktop:dev`（构建主进程，并用本地载荷启动 Electron）。删除根目录的 `tauri` 脚本。

## 7. 通知（接受降级）

- 轮询 `/api/notifications/client`、`claim`、`ack` 的逻辑从 `notifications.rs` 移植，间隔与超时不变；宿主只发放一次 claim，客户端崩溃最多丢失回执，不会重复通知，这一点不变。
- 发出通知用 Electron `Notification`。进程运行期间，点击通知会显示主窗口并打开对应聊天；如果主页面还没加载，就等加载完成后打开（与 `PENDING_CHAT` 相同）。
- 权限上报：打包后的客户端上报新值 `unknown`；`app.isPackaged === false` 时上报 `unsupported`。宿主的 `ClientPermission` 增加 `'unknown'`，`web/src/notification-view.ts` 的 `clientLine` 为它显示：“客户端读不到 macOS 的通知权限。计划结果会交给系统弹出；如果一直没看到通知，请在系统设置里检查 Dailybot 的通知。”，“打开系统设置”链接保留。
- 客户端重启前发出的通知，点击后只打开主窗口，不会跳到对应聊天（Electron 的限制）。
- 权限被关闭时，macOS 会静默丢弃通知，客户端无法得知；记录照常标为“系统通知已发出”。设置页的 `unknown` 文案已经说明这一点。

## 8. 兼容性、数据与回滚

- **状态文件**：`Dailybot Updates/` 下的文件名与 JSON 格式不变，Tauri 版和 Electron 版可以互相接手。
- **launchd 服务定义**：不变（第 3.5 节）。
- **宿主数据**：通知客户端记录（`ClientRecord.permission`）多了一个取值 `unknown`，不需要迁移，旧值照常读取。回滚到 Tauri 版后，它连上宿主时会重新上报自己的权限值，覆盖 `unknown`；回滚时还会恢复数据快照，快照里没有这个值。
- **令牌文件**：路径和权限不变。
- **出问题时手动恢复**：Electron 版连启动都失败、因此没人能执行回滚时，按 runbook 新增的步骤，把 `Dailybot Updates/previous-app/Dailybot.app` 拖回“应用程序”，再从 `snapshots/` 恢复数据。

## 9. 测试与验收

### 9.1 第 0 步探针（实施计划的第一步；任何一项失败就停止，回到用户决策）

1. **自签证书与 Squirrel.Mac**：用“Dailybot Local Signing”在本地签出两个版本，electron-updater 改用 generic provider，指向本机临时 HTTP 服务器。确认 `update-downloaded`、替换、重启都成功，并确定 hardened runtime 与 entitlements 的配置。失败时不再继续 B 方案。
2. **私有 GitHub 与令牌安全**：用两个本机端口模拟“API → 跨主机重定向下载”，确认重定向后的请求不带 `Authorization`；检查一次后日志里没有令牌；记下错误码和状态码，确定第 4.1 节五类失败的对应关系。
3. **打包**：确认 Vite 能把主进程连同 electron-updater 打成单文件，打包后的应用能启动并完成一次检查。
4. **拖动条**：在 `hiddenInset` 下，`app-region: drag` 的空白条能拖动窗口，双击能缩放，不挡住顶部控件。
5. **接手 Tauri 状态**：在隔离环境里，用 Tauri 格式的 `pending-update.json` 夹具启动 Electron 版，确认确认和回滚两条路径都正确；同时确认用迁移桥 `.tar.gz` 解出的应用能通过 `codesign --verify --deep --strict`。

### 9.2 自动化（`pnpm test`）

- Rust 测试平移为 vitest：状态机（pending 记录读写、快照保留与跳过、`failed-version`、结果记录、回滚的各个状态转移；文件系统用 `mkdtemp`，健康检查用可注入的探测函数）、错误分类、client links、启动决策、令牌文件权限、通知 claim/ack。
- 更新控制器接一个注入的 `Updater` 端口来测试：用一个按 electron-updater 事件顺序（`update-available`、`download-progress`、`update-downloaded`、`error`）发事件的假实现驱动，覆盖取消竞争、下载失败、安装前失败、`quitAndInstall()` 时 `phase` 保持 `Prepared`，以及 ShipIt 失败后旧版本再次启动走 `ResumeOld`。不 mock 控制器本身。
- 发布：迁移桥 `latest.json` 的生成、资产核对（`latest-mac.yml`、`.zip`、`.sig`）、证书即将过期时前置检查拒绝。
- 宿主：`ClientPermission` 增加 `unknown` 后，`reportClient` 和 `clientLine` 的行为。
- `pnpm check` 去掉 `cargo test`，加入外壳的 typecheck 与构建。

### 9.3 真实验收（记录在 `docs/operations/electron-shell-acceptance.md`）

使用验收构建，不使用用户的正式数据，也不停用户正在运行的宿主。launchd 标签每个用户只有一个，与 HOME 无关；Squirrel.Mac 与 `open -n` 又以真实 HOME 重启应用，所以隔离写在验收包的 `package.json` 里：`dailybotAcceptanceHome`（数据、更新记录、日志、Chromium 配置与服务定义都放在这里，服务标签改为 `com.dailybot.host.acceptance`）和可选的 `dailybotAcceptanceFeed`（本机 generic 更新源）。做法见 [runbook 验收构建](../operations/runbook.md#验收构建)：

1. 全新安装：从 `.dmg` 安装并首次放行后，窗口显示界面；`pnpm service status` 显示服务指向应用、版本号正确。
2. Electron 版之间的更新：先后发布两个版本，客户端检查到新版本，更新后 `/api/health` 报告新版本，数据完整，快照目录多一份。
3. 回滚：发布一个故意启动失败的测试版本（只用于验收的临时 tag），确认客户端回到上一版本、数据恢复；验收后删除这个测试 Release。
4. 安装失败的两种情形：签名身份不同的包在退出前被 Squirrel 拒绝，旧版本继续运行、宿主重启、记 `ApplyFailed`（第 4.3 节第 4 步）；只读的安装位置让 ShipIt 在退出后失败，再次打开应用时收到通知“上次更新没有完成，继续使用 x”（第 4.5 节）。
5. 令牌缺失、令牌错误、断网时，客户端显示对应分类，其他功能正常。
6. 更新中途强杀客户端：重新打开后，根据 `pending-update.json` 继续确认或回滚。
7. 关闭窗口、退出应用后，Routine 照常运行。
8. 通知：测试通知能发出；进程运行期间点击能打开对应聊天；设置页显示 `unknown` 文案。
9. 迁移桥：合入后的第一次桥接发布，在本机已装的 Tauri 客户端上应用内升级到 Electron 版，然后确认版本、服务定义、数据、令牌与通知都正常。这一项只能在真实发布后验收，前置的接手逻辑由探针 5 覆盖。

记录安装包与应用的实际大小，并与 Tauri 版对比。

### 9.4 界面验收

- 在隔离宿主上跑 `scripts/e2e/e2e-ia.mjs` 与 `scripts/e2e/e2e-sweep.mjs`。
- 在 Electron 窗口里按 1280、1920 和最小宽度 380 截图（375 宽由浏览器那边的截图覆盖），亲自看图，并把 AGENTS.md「界面改动」三个问题的答案写入验收记录。
- 入口清单（`web/src/panel.ts`）不变；Design.md 补充桌面外壳的拖动条说明。

### 9.5 审阅

运行时、权限、更新与发布部分，合入前另做一次独立只读审阅（AGENTS.md 提交前检查第 5 项），界面部分按入口清单和三个问题审阅；结论写入交付说明。

## 10. 切换与文档

- 在工作树分支 `feat/electron-shell` 上开发。等价功能、探针、第 9.2–9.5 节都通过后才合入 `main`；同一次合入删除 `desktop/src-tauri/` 与 `desktop/ui/`，不留两套外壳并存。合入后的第一次 `pnpm release` 就是首个桥接版本。
- 同步更新：ROADMAP R5-06（外壳改为 Electron，并加入 2026-11-04 删除迁移桥的任务）、[runbook](../operations/runbook.md) 的桌面客户端与发布章节（证书备份、迁移桥、手动恢复）、Design.md（拖动条）、[lessons-learned](../operations/lessons-learned.md)（WKWebView 与 Tauri 插件相关条目标为“Tauri 时期”）、本次的 `changes/` 页面。
- 工作区中未提交的 `docs/design/2026-10-21-computer-platform-design.md` 与 `docs/design/2026-10-21-native-mac-control-design.md` 写的是“保留 Tauri”，要改为 Electron 外壳。这两份文件不属于本次改动，由它们的作者在提交时修改。

## 11. 已知限制

- 读不到 macOS 通知授权状态；重启前发出的通知被点击时只打开主窗口（第 7 节）。
- ShipIt 替换失败时，宿主一直停到用户再次打开应用（第 4.5 节）。
- 更新的可信与否依赖本机自签证书，证书丢失或过期会让已装客户端无法更新（第 4.6 节）。
- Tauri 换包到 Electron 这一步只能在真实发布后验收；Electron 版连启动都失败时需要手动恢复（第 8 节）。
- 安装包体积明显大于 Tauri 版，实际数字记入验收。
- 仍只支持 Apple Silicon，不公证，首次打开需要在“隐私与安全性”里放行。
