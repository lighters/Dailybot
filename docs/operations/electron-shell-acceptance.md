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
5. **安装包里的宿主没有 `node_modules`（重要，云端配置原有的问题）**。第一个验收包的宿主起不来（`ERR_MODULE_NOT_FOUND: @earendil-works/pi-ai`）。electron-builder 的复制过滤器写死丢弃 `from` 目录根下的 `node_modules`（app-builder-lib `util/filter.js`），`filter` 怎么写都没用，去掉第 2 条的排除也一样。改为从上一级 `payload` 复制、`filter: host/**/*`，149 个依赖包都在；打包出来的 Node 能用打包出来的载荷起一个健康的宿主。`pnpm release` 增加检查：打包后的宿主缺运行时、服务端、网页或依赖时，在任何远端操作之前停止。上面“发布构建”一节的 0.20261021.99 也有这个问题，当时只在“必须先移动”分支启动、没有起宿主，所以没发现。

## 发布构建（不发布，交接第 2 节最后一项）

`DAILYBOT_VERSION=0.20261021.99 pnpm build && pnpm payload`，再执行与 `release.ts` 相同的 `electron-builder --projectDir desktop --mac --arm64 --publish never -c.extraMetadata.version=… -c.mac.identity=<SHA-1> -c.releaseInfo.releaseNotesFile=…`。

- ✅ 产物与 `expectedAssets` 一致：`Dailybot-0.20261021.99-arm64.dmg`、`Dailybot-0.20261021.99-arm64-mac.zip`、`.zip.blockmap`、`latest-mac.yml`，应用在 `mac-arm64/`（另有不上传的 `.dmg.blockmap`）。
- ✅ `--publish never` 仍生成 `latest-mac.yml`，带 `releaseNotes`；`latestMacMatches` 对真实文件返回 true，测试夹具已换成这份文件的布局。
- ✅ `-c.mac.identity=<SHA-1>` 被接受，`codesign -dv` 显示 `Authority=Dailybot Local Signing`，`--deep --strict` 校验通过。
- ✅ Fuses：RunAsNode、NODE_OPTIONS、inspect 参数关闭，asar 完整性校验与只从 asar 加载开启。改动 `app.asar` 一个字节的副本启动即 FATAL 退出（`Failed to validate block while ending ASAR file stream`）。
- ✅ `tauri signer sign` 在 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD=''`、stdin 关闭时不提示密码（用一次性生成的空密码密钥验证，没有读取钥匙串里的正式私钥）。
- 体积：`.dmg` 170 MB、`.zip` 164 MB、迁移桥 `.tar.gz` 171 MB；Tauri 版 `v0.20261021.4` 为 `.dmg` 75 MB、`.tar.gz` 74 MB。

## 验收隔离（交接第 2 节与任务 15、16 的前提）

`ServiceManager` 操作 `gui/<uid>/com.dailybot.host`，这个标签每个用户只有一个、与 HOME 无关；Electron 的 `userData` 也不看 HOME 环境变量，Squirrel.Mac 与 `open -n` 又以真实 HOME 重启应用。用户选择加验收专用配置（`4006b72`）：验收包在 `package.json` 里带 `dailybotAcceptanceHome` 与可选的 `dailybotAcceptanceFeed`（由 `-c.extraMetadata` 写入，受 asar 完整性校验保护），外壳据此把数据、更新记录、日志、Chromium 配置和服务定义放到验收目录，服务标签改为 `com.dailybot.host.acceptance`，更新读本机 generic 源。正式包两个字段都没有。做法见 [runbook 验收构建](runbook.md#验收构建)。

第一次启动验收包时确认：服务定义在 `<验收目录>/Library/LaunchAgents/com.dailybot.host.acceptance.plist`，数据目录在验收目录内，端口顺延到 4319；正式 `com.dailybot.host` 的 pid 前后都是 99708、状态一直是 running，`~/Library/LaunchAgents` 只有原来的 `com.dailybot.host.plist`。

## 独立只读审阅（2026-10-22，另一个代理）

范围：`945840f..HEAD` 全部改动；重点为更新状态机、信任边界、验收隔离、打包与发布、服务改动和入口清单。

| # | 发现 | 级别 | 处理 |
|---|---|---|---|
| 1 | `quitAndInstall` 先关闭所有窗口、之后才发 `before-quit`，而外壳窗口在 `quitting` 未置位时取消关闭并隐藏，安装永远不会执行，进度停在“安装新版本”、宿主一直停着 | 高 | 已修（`3a49895`）：监听 Electron 原生 `autoUpdater` 的 `before-quit-for-update`（只在 Squirrel 暂存成功后发出）置位 `quitting`；签名不符时不会发出，窗口照旧只隐藏。端到端更新见任务 16 |
| 2 | `quitAndInstall` 没有超时 | 中 | 不修：超时后若重启宿主而 Squirrel 稍后仍完成安装，新版本会在没有更新记录的情况下运行，失去确认与回滚，比宿主停着更糟。记为已知限制：卡住时宿主停到用户从菜单栏退出并重新打开（重新打开时按 `Prepared` 记录走 `ResumeOld`） |
| 3 | 验收宿主（launchd 进程）的 `bootstrap.ts` 仍用真实 HOME 计算 `Dailybot Updates` 等受保护目录 | 低 | 不修：只影响验收宿主的电脑工具保护范围，验收期间不使用电脑工具、不发真实模型请求；正式包不受影响。记为验收限制 |
| 4 | 服务端重定向不经过 `will-navigate`，离开宿主源的重定向会在主窗口里加载 | 低 | 已修（`3a49895`）：`will-redirect` 中离开宿主源的重定向被阻止 |

审阅确认无问题的部分：更新记录格式与 Rust 版一致、回滚顺序、取消/接受的同步锁、本地页面的 IPC 白名单与参数收窄、主窗口无 preload 且沙箱、fuses 与 `forceCodeSigning`、令牌 0600 不入日志、正式包不会读到验收配置、`pnpm service` 默认行为不变、载荷检查在远端操作之前、迁移桥资产按日期开关、入口清单无新增入口。

## 真实验收（设计第 9.3 节，验收构建）

验收目录 `/Users/example/Dev/Dailybot-acceptance`（数据、`Dailybot Updates`、日志、Chromium 配置、服务定义都在里面），包名 `Dailybot Acceptance`（`com.dailybot.desktop.acceptance`），本机更新源 `http://127.0.0.1:47831/`，令牌文件放一个占位字符串。窗口里的按钮经 Chromium 调试端口（只在验收时用 `--args --remote-debugging-port=9333` 打开）点击，走的是页面本身的 IPC；菜单栏与原生对话框没法自动操作，见“需要人工确认”。

| # | 项目 | 结论 | 证据 |
|---|---|---|---|
| 1 | 全新安装 | ✅ 通过 | A（0.20261022.1）首次打开：服务 `com.dailybot.host.acceptance` 运行验收包里的 Node，服务定义在验收目录的 `LaunchAgents`，数据目录在验收目录内，端口顺延到 4319；`/api/health` ok、版本 0.20261022.1；主窗口是 `http://127.0.0.1:4319/?shell=desktop`。正式宿主 pid 99708 前后不变。本机源为空时启动检查记为 badManifest |
| 2 | Electron 版之间的更新（A → B） | ✅ 通过（修正 `2713fa0` 后） | 本机源提供 B，打开 A 后自动弹出提示窗（版本、当前版本、摘要、立即更新）；点“立即更新”后依次完成下载 188.6 MB、校验、停止后台服务、备份数据，约 22 秒后由 ShipIt 重启为 B：应用与宿主都是 0.20261022.2，`codesign --verify --deep --strict` 通过，更新记录清除；快照 `pre-0.20261022.2-…`（0700），`previous-app` 为 0.20261022.1，`update-result.json` 为 `Updated`；更新前创建的标记助手仍在 |
| 3 | 启动即失败的版本回退 | ✅ 通过 | 本机源提供 C（宿主一启动就退出）：B 接受更新后约 22 秒装上 C，60 秒确认超时后标记写入 `rolled_back`，随即恢复数据、换回 B 并重启，全程约 90 秒。之后应用与宿主为 0.20261022.2，在 B 上新建的助手仍在（来自 C 之前的快照），出错时的数据在 `failed-<时间>`，`failed-version` 为 0.20261022.3，结果 `RolledBack` 并给出数据与日志位置；只有一个外壳实例。再次打开 B，本机源仍是 C 时不再弹出提示 |
| 4 | 安装失败 | ✅ 签名不符的情形通过；⏳ ShipIt 退出后失败未构造 | 本机源提供 ad-hoc 签名的 D：在“安装新版本”一步显示“更新失败：无法替换应用”，外壳还是同一个进程，宿主重启并健康（0.20261022.2），更新记录清除，快照保留。只读安装位置导致 ShipIt 在退出后失败的情形没有构造 |
| 5 | 令牌缺失、错误、断网 | ⚠️ 部分 | 删除令牌文件后启动：不发起检查、不弹提示（状态只显示在菜单栏，未能自动查看）。验收包读本机源、跳过 GitHub 预请求，令牌错误与断网的分类由探针 2 在两个本机端口上覆盖，没有端到端经过 GitHub |
| 6 | 更新中途强杀客户端 | ✅ 通过 | 接受 D 的更新，`pending-update.json`（`Prepared`）一出现就 `kill -9` 外壳，此时宿主已停。重新打开后记录被清除、宿主重新启动并健康（0.20261022.2） |
| 7 | 退出客户端后宿主照常运行 | ✅ 宿主存活 | 客户端退出（SIGTERM）后，验收宿主仍 running、健康；没有专门等一个 Routine 到点 |
| 8 | 通知 | ✅ 部分 | `POST /api/notifications/test` 后约 5 秒，记录为 `sent`，客户端 `connected: true`、`permission: unknown`；设置页显示“客户端读不到 macOS 的通知权限……”和“打开系统设置”。点击通知打开聊天需人工确认 |

第一次端到端更新（A → B）暴露了一个问题：

- **备份旧应用失败（已修，`2713fa0`）**。进度停在“备份数据”，显示“更新失败：无法保存当前版本的应用”。原因是 Electron 改过的 `fs` 把应用包里的 `app.asar` 当目录，复制正在运行的应用包时递归进归档失败（Rust 版看到的是普通文件；纯 Node 的单元测试也测不出来）。现在保存 `previous-app` 与回滚换回旧应用时临时设 `process.noAsar`。在 Electron 进程里复制验收包后，副本中的 `app.asar` 是 2.3 MB 的普通文件，副本通过 `codesign --verify --deep --strict`。
- 这次失败本身按设计处理：宿主重启并健康（仍为 0.20261022.1），更新记录已清除，窗口在“备份数据”上标红；窗口可见，所以结果视为已看到，没有留下 `update-result.json`。
- 验收包的产品名带空格，`latest-mac.yml` 里的文件名按 GitHub 的上传规则把空格写成了 `-`，本机源要按这个名字提供文件；正式包的文件名没有空格，不受影响。

### 界面验收（任务 15）

- 隔离宿主（种子数据、4391 端口）上：`scripts/e2e/e2e-ia.mjs` 通过（3 个宽度，`ok: true`）；`scripts/e2e/e2e-sweep.mjs` 通过（24 个状态，桌面与手机都没有控制台错误、小于 11px 的文字或露出的文件框）。
- Electron 窗口（`hiddenInset`、`?shell=desktop`）用 `capturePage` 截 1280、1920、380 三个宽度的聊天页与设置页，并亲自看过：三个宽度都没有横向滚动，都有 28px 的 `.titlebar-drag`。这台 Mac 屏幕宽 1470pt，1920 的窗口被系统压到 1470，1920 宽以浏览器端 `e2e-ia` 的截图为准。`capturePage` 只截网页，不含原生交通灯按钮。
- 三个问题：没有两个控件去同一个地方（左栏的助手、新建、成果、面板、账户各一个入口，顶栏只有助手身份）；控件名字和它打开的东西一致（设置左栏项名与右侧标题一致）；同一屏上没有两套样式的面板或按钮。入口清单没有变化。

### 人工确认（2026-10-22，用户在验收包上操作）

用户在 Mac 上逐项确认，结论为通过：

- 拖动条：主窗口顶部能拖动、双击能缩放与还原、交通灯不压页面内容、顶栏可点；启动页阶段的拖动（启动页只显示几秒）也包括在内。
- 菜单栏各项（宿主状态、版本、更新状态、打开 Dailybot、打开日志目录、检查更新、更新设置…、卸载后台服务…、退出），应用菜单的“检查更新/更新设置…/设置…”，⌘, 打开设置，关窗后从 Dock 恢复。
- 点系统通知把窗口带出来。
- 外部链接（第 5 节验收项）：`[文字](网址)` 在系统浏览器打开。用户指出直接贴的网址点不了，原因是网页本来就只识别 Markdown 链接写法（浏览器里一样），与外壳无关，另在分支 `feat/autolink-urls` 处理。

### 其他观察

- 外壳启动时宿主已在运行的情况下，`client.log` 会记一行“a window page did not load”，而主窗口正常显示宿主页面、启动页覆盖层也已移除。推测是覆盖层的启动页还没加载完就被关闭，`loadFile` 被中止；未进一步定位。
- 正式宿主 `com.dailybot.host` 在验收期间重启过两次（02:26:54、约 02:29:18，退出码 0），第二次发生时我只在读状态。验收没有操作这个标签（验收包用 `com.dailybot.host.acceptance`，宿主自身的接口不控制 launchd）；正式数据目录没有被读写。之后发现已装的 Tauri 客户端在这段时间里应用内更新到了当晚发布的 `v0.20261022.0`，这很可能就是重启的原因。
- 验收产物（`desktop/acc-*`、验收目录 `/Users/example/Dev/Dailybot-acceptance`）保留以便人工复查，没有提交。验收服务已 `bootout`。

## 合入与首次迁移桥发布（2026-10-22）

- 用户确认后在独立工作树合入 `main`：`2b977d7`（`e578f96` 快进）。4 处冲突都是两边各自新增，两边都保留（`.gitignore`、`changes/index.html`、`lessons-learned.md`、`tests/check-rules.test.ts`）。合入后代码规则、typecheck、build、`desktop:build` 通过；全量测试在其他程序造成的负载 80–215 下有计时敏感的 SIGKILL 演练超时，单独重跑通过。
- 在单独克隆的干净仓库里运行 `pnpm release`：发布前 `pnpm check` 184 个测试文件全部通过；发布 `v0.20261022.1`，tag 指向 `2b977d7`，7 个资产齐全：`Dailybot-0.20261022.1-arm64.dmg`（197 MB）、`-mac.zip`（197 MB）与 `.blockmap`、`latest-mac.yml`、迁移桥的 `Dailybot.app.tar.gz`（197 MB）、`.sig`、`latest.json`。

| # | 项目 | 结论 | 证据 |
|---|---|---|---|
| 9 | Tauri 客户端经迁移桥升级 | ✅ 通过 | 用户在已装的 Tauri 版 0.20261022.0 里“检查更新 → 立即更新”。之后：`/Applications/Dailybot.app` 是 Electron 版 0.20261022.1（可执行文件 `Dailybot`），`Authority=Dailybot Local Signing`，指定要求 `identifier "com.dailybot.desktop" and certificate leaf = H"d711d46e…"`，`codesign --verify --deep --strict` 通过；`com.dailybot.host` 运行应用内的 Node，宿主 0.20261022.1 健康；数据目录仍是 `Dailybot/personal`，其中没有浏览器文件，Chromium 配置在 `Dailybot Client`；`pending-update.json` 已清除、`update-result.json` 已显示并删除；新快照 `pre-0.20261022.1-…`，`previous-app` 为 Tauri 版 0.20261022.0；令牌文件仍为 0600，升级后经 GitHub 的首次检查没有失败；通知客户端已连接、权限 `unknown` |

### 第一次经 GitHub 的 Electron 版之间更新（2026-10-22）

发布 `v0.20261022.2`（菜单栏图标改为 18pt、网址自动链接、PR #20）后，用户在客户端“检查更新 → 立即更新”。之后应用与宿主都是 0.20261022.2，`Authority=Dailybot Local Signing`，深度校验通过；更新记录已清除、结果已显示；新快照 `pre-0.20261022.2-…`，快照只保留最近 3 份（`pre-0.20261021.4-…` 已清理），`previous-app` 为 0.20261022.1；助手与通知客户端正常。这是第 2 项在真实私有 GitHub 源上的复验。

## 尚未验证

- 第 4 项中 ShipIt 在退出后失败的情形；第 5 项中经过 GitHub 的令牌错误与断网（分类由探针 2 覆盖）。
- 迁移桥在 2026-11-04 之后删除（ROADMAP R5-06a）。
