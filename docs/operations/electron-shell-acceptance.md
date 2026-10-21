# Electron 外壳验收

日期：2026-10-21 · 分支：`main-gtt5m8` · 设计：[electron-shell-design](../design/2026-10-21-electron-shell-design.md) 第 9 节 · 交接：[electron-shell-mac-handoff](../plans/2026-10-21-electron-shell-mac-handoff.md)

## 环境

- Apple Silicon，macOS 27，Node 26.12（仓库要求 ≥ 24.19），pnpm 10.13.1；Electron 44.7.0（内置 Node 24.21.0），electron-builder 26.17.0，electron-updater 6.8.10。
- 签名证书“Dailybot Local Signing”（自签，SHA-1 `D711D46EBBDE02656DC17ED6EDA445D0122C3AC9`），没有 Team ID。
- 用户的数据目录与正在运行的 `com.dailybot.host`（程序 `/Applications/Dailybot.app/Contents/Resources/host/node/bin/node`）全程未被读写或停止：探针应用使用独立的包名（`Dailybot Probe`、`com.dailybot.probe`），正式外壳只在挂载的磁盘映像里启动（走“必须先移动”分支，不安装服务），宿主页面由临时数据目录、4391 端口的隔离宿主提供。验收结束时 `launchctl print` 仍显示正式服务在运行。
- 探针代码在 `desktop/electron/probes/`，未提交。探针在真实 `~/Library` 下留下的目录（`Dailybot Probe*`、`dailybot-probe-*`、`com.dailybot.probe.ShipIt`）已移入废纸篓 `dailybot-electron-probes-20261021/`。
- 没有发起真实模型请求，没有访问 GitHub Releases 以外的远端，没有发布。

## 准备（交接第 0 节）

- `pnpm install --frozen-lockfile`：pnpm 没有运行 `electron` 的安装脚本（`onlyBuiltDependencies` 已列出，但本机 store 中的包被当作已构建），`node_modules/electron/dist` 缺失；手动执行该包的 `install.js` 后补齐。新机器若遇到“Electron failed to install correctly”，同样处理。
- `pnpm check --base 945840f`：✅ 全部通过，172 个测试文件、1641 个测试（含云端因容器环境跑不了的 6 个）。

## 探针（设计第 9.1 节）

| # | 探针 | 结论 | 证据 |
|---|---|---|---|
| 1 | 自签证书与 Squirrel.Mac | ✅ 通过，`hardenedRuntime: false`，不需要 entitlements | 0.0.1 → 0.0.2：`checkForUpdates → downloadUpdate → quitAndInstall` 后约 1.5 秒以 0.0.2 重启。两个版本的 designated requirement 都是 `identifier "com.dailybot.probe" and certificate leaf = H"d711d46ebbde02656dc17ed6eda445d0122c3ac9"` |
| 1a | `autoInstallOnAppQuit=false` 时 Squirrel 何时取包 | ✅ 与代码假设一致 | `update-downloaded` 在下载完成、代理服务器起来后立即发出；Squirrel 向代理请求 `/` 与 zip 发生在 `quitAndInstall()` 返回之后，随后才是 `nativeUpdater.update-downloaded` 与退出 |
| 1b | 签名身份不同时 | ✅ 拒绝且不退出 | ad-hoc 签名的 0.0.3：`quitAndInstall` 后约 1 秒发出 `error`（`Code signature … did not pass validation: code failed to satisfy specified code requirement(s)`），应用继续运行，未安装 |
| 1c | 失败后重试 `quitAndInstall` 的监听累积 | ✅ 不会重复安装 | 同一进程换回正确的 0.0.2 重试：两个 `update-downloaded` 监听都触发，第二次只是重复关闭代理（日志“proxy server wasn't already open”），只安装、重启一次 |
| 1d | `quitAndInstall` 卡住 | ⚠️ 未复现 | 两次安装都在 1 秒内结束；electron-updater 与外壳都没有超时，Squirrel 真卡住时宿主会一直停着，直到用户退出应用（菜单栏仍可退出），重新打开后按 `Prepared` 标记走 `ResumeOld` |
| 2 | 私有 GitHub 与令牌安全 | ✅ 通过（修正一处分类） | 端口 A 扮演 API（`/api/v3/repos/…`），资产请求 302 到端口 B：B 收到的 `latest-mac.yml` 与 zip 请求都不带 `Authorization`；electron-updater 完整 debug 日志与错误堆栈中搜不到令牌（带前缀与不带前缀都搜过） |
| 2a | 错误分类对照 | ✅ 已核对，见下表 | 修正：无法解析的 `latest-mac.yml` 原先显示“无法连接 GitHub”，现在显示“更新信息格式错误”（`feed.ts` 识别 js-yaml 的 `YAMLException`，测试 `classifies an unparseable latest-mac.yml as a bad manifest`） |
| 3 | 打包 | ✅ 通过（修正两处配置） | `main.cjs` 顶部的 `require("node:sqlite")` 在 Electron 44 主进程中正常加载（打包应用从磁盘映像启动、窗口出现、停在“必须先移动”）。`Contents/Resources/host/node/bin/node` 为 v24.19.0。修正见下 |
| 4 | 拖动条 | ⏳ 需人工确认 | 本进程没有辅助功能权限，合成的鼠标事件不会投递（对照用的普通标题栏窗口也拖不动），无法自动验证拖动与双击缩放。已确认：`?shell=desktop` 下页面渲染 28px 的 `.titlebar-drag`，条下方 40px 处是可点的 `chat-header`。**启动页覆盖层 `desktop/electron/ui/index.html` 没有任何 `app-region` 规则**，启动阶段窗口很可能拖不动，需要人工确认 |
| 5 | 接手 Tauri 状态 | ✅ 通过 | 临时 HOME 中放 Rust 格式（snake_case、`phase: "Installed"`）的标记与快照：确认路径清除标记、写 `Updated`；回滚路径恢复快照数据（`credentials.json` 仍为 0600）、失败数据移到 `failed-<时间>`、写 `failed-version`、`previous-app` 换回、先释放锁再 `open -n`；写回的标记仍是 Rust 格式，旧版本再启动得到“更新失败，已回退到 …”。迁移桥打包（`COPYFILE_DISABLE=1 tar -czf … -C mac-arm64 Dailybot.app`）根目录为 `Dailybot.app/`、无 `._` 文件，解开后 `codesign --verify --deep --strict` 通过 |

### 错误分类（探针 2）

检查时先由外壳带令牌请求 `releases/latest`（预请求），通过后才交给 electron-updater。

| 情形 | 预请求 | electron-updater | 界面分类 |
|---|---|---|---|
| 401 / 403 | 401 / 403 → unauthorized | `ERR_UPDATER_LATEST_VERSION_NOT_FOUND`，无状态码 | 令牌无效或已过期 |
| 404（没有 latest） | 404 → notFound | 同上 | 还没有发布的版本 |
| 500 | 500 → network | 同上 | 无法连接 GitHub |
| 连接被断开 / 端口不通 | 抛错 → network | 同上 | 无法连接 GitHub |
| Release 里没有 `latest-mac.yml` | 200 | `ERR_UPDATER_CHANNEL_FILE_NOT_FOUND` | 更新信息格式错误 |
| `latest-mac.yml` 无法解析 | 200 | `YAMLException`（无 code） | 更新信息格式错误（本次修正） |

electron-updater 把 releases/latest 的所有失败都包装成 `ERR_UPDATER_LATEST_VERSION_NOT_FOUND`，所以 401/403/500/断网只能靠预请求区分。`tests/desktop-update-policy.test.ts` 里带 `statusCode` 的 `HTTP_ERROR_<n>` 行来自源码，本次探针没有触发到。

### 探针中修正的问题

1. **Chromium 配置写进宿主数据目录（重要）**。Electron 默认的 `userData` 是 `~/Library/Application Support/<productName>`，即 `~/Library/Application Support/Dailybot`，正是宿主的默认数据目录：Cookies、Local Storage、各类缓存会进入更新快照，回滚恢复数据时还会覆盖运行中的配置。改为 `~/Library/Application Support/Dailybot Client`（`clientProfileDir`，在申请单实例锁之前设置；测试 `keeps the browser profile out of the host data directory and the update snapshots`）。还没有发布过 Electron 版，不需要迁移。打包应用启动后确认配置落在 `Dailybot Client`。
2. **`app.asar` 带上了仓库的全部生产依赖**。electron-builder 收集了根目录的 `node_modules`（12,686 个条目，fastify、各家模型 SDK 等），外壳的 `main.cjs` 是单文件，并不需要。`files` 加 `!node_modules{,/**/*}` 后 asar 只剩 20 个条目，`.app` 从 530 MB 降到 425 MB。
3. **找不到证书时 electron-builder 只警告并跳过签名**。加 `forceCodeSigning: true`；否则一个未签名的版本会让所有已装客户端的更新被 Squirrel 拒绝。
4. 每次构建生成的空 `desktop/electron/app/package-lock.json` 加入 `.gitignore`。

## 发布构建（不发布，交接第 2 节最后一项）

`DAILYBOT_VERSION=0.20261021.99 pnpm build && pnpm payload`，再执行与 `release.ts` 相同的 `electron-builder --projectDir desktop --mac --arm64 --publish never -c.extraMetadata.version=… -c.mac.identity=<SHA-1> -c.releaseInfo.releaseNotesFile=…`。

- ✅ 产物与 `expectedAssets` 一致：`Dailybot-0.20261021.99-arm64.dmg`、`Dailybot-0.20261021.99-arm64-mac.zip`、`.zip.blockmap`、`latest-mac.yml`，应用在 `mac-arm64/`（另有不上传的 `.dmg.blockmap`）。
- ✅ `--publish never` 仍生成 `latest-mac.yml`，带 `releaseNotes`；`latestMacMatches` 对真实文件返回 true，测试夹具已换成这份文件的布局。
- ✅ `-c.mac.identity=<SHA-1>` 被接受，`codesign -dv` 显示 `Authority=Dailybot Local Signing`，`--deep --strict` 校验通过。
- ✅ Fuses：RunAsNode、NODE_OPTIONS、inspect 参数关闭，asar 完整性校验与只从 asar 加载开启。改动 `app.asar` 一个字节的副本启动即 FATAL 退出（`Failed to validate block while ending ASAR file stream`）。
- ✅ `tauri signer sign` 在 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD=''`、stdin 关闭时不提示密码（用一次性生成的空密码密钥验证，没有读取钥匙串里的正式私钥）。
- 体积：`.dmg` 170 MB、`.zip` 164 MB、迁移桥 `.tar.gz` 171 MB；Tauri 版 `v0.20261021.4` 为 `.dmg` 75 MB、`.tar.gz` 74 MB。

## 尚未验证

- **交接第 2 节其余各项与任务 15、16（设计第 9.3 节第 1–8 项）**：都要让外壳真正安装、启动、停止宿主。`ServiceManager` 操作的是 `gui/<uid>/com.dailybot.host`，这个 launchd 标签每个用户只有一个，与 HOME 无关；换临时 HOME 只能隔离数据和服务定义文件，`install` 仍会 `bootout` 正在运行的正式宿主。验收方式待用户决定。
- 探针 4 的拖动与双击缩放（含启动页覆盖层），需要人工确认。
- 第 9 项（Tauri 客户端经迁移桥升级）按计划在合入后的第一次 `pnpm release` 时验收。
