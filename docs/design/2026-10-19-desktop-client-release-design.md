2026-11-13 起，安装包和更新由公开仓库 `lighters/Dailybot-Releases` 提供，
客户端匿名检查更新，不需要 GitHub 只读令牌。下文里的私有仓库更新方式是当时的方案。

# 桌面客户端与每日发布设计（R5-06 第一阶段）

日期：2026-10-19 · 状态：已实施（待真实验收） · 基线：`6ecaf67` · 关联：[ROADMAP.md](../../ROADMAP.md) R5-06、[本机后台服务设计](2026-10-17-local-host-service-design.md)、[AGENTS.md](../../AGENTS.md)

> 2026-10-21 起外壳改为 Electron：本文中与 Tauri 相关的部分（§1 决定 1、§3.2、§5.1 的 `latest.json` 与 minisign、§5.3 第 1、6 步、§6 第 3 步的 `tauri build`）已被 [Electron 外壳设计](2026-10-21-electron-shell-design.md) 取代，其余部分继续有效。

## 1. 目标

1. **开箱即用的客户端**：从 Release 下载 `.dmg`，拖进“应用程序”打开即可使用；不需要安装 Node、pnpm，也不需要构建。客户端支持应用内升级。
2. **每日发布**：每次迭代结束运行 `pnpm release`，生成一个新版本；第二天客户端提示更新，点一下即可用上最新版本。

### 已确认的决定

| # | 决定 |
|---|---|
| 1 | 外壳使用 **Tauri 2**。原因：一套代码覆盖 macOS / Linux / Windows 桌面与 iOS / Android 移动端；官方更新插件用自有签名，不依赖 Apple 签名。 |
| 2 | 暂不签名、不公证。首次打开在“系统设置 → 隐私与安全性”中点“仍要打开”；之后的应用内更新不再出现提示。 |
| 3 | 发布包放在私有仓库 `lighters/Dailybot` 的 GitHub Releases；客户端用只读令牌下载。 |
| 4 | 由本机 `pnpm release` 构建并发布，不使用 CI。 |
| 5 | 版本号格式为 `0.YYYYMMDD.N`（上海日期，`N` 从 0 开始，同一天再次发布时加 1），例如 `0.20261019.0`。 |

### 本次范围

macOS Apple Silicon 桌面客户端、应用内更新与回滚、`pnpm release`。Linux、Windows 与移动端只保留第 3 节所述的扩展点，**不写占位实现，也不提供不能用的按钮**。

### 不在本次范围

菜单栏的待处理事项与运行中任务列表、基于事件流的本机通知（R5-06 后续阶段）；Apple 签名与公证；Intel Mac；Linux、Windows、移动端实现；CI 构建；手动回退到任意旧版本。

## 2. 现状

- 宿主是 Node 进程（`dist/server/app/server.js`），需要 Node ≥ 24.19。R5-01 的 `pnpm service` 通过 launchd LaunchAgent `com.dailybot.host` 托管它；服务定义里的 `ProgramArguments` 指向仓库内的构建产物，`WorkingDirectory` 是仓库根目录。
- `src/api/routes.ts` 用 `resolve('dist/web')` 找界面文件，依赖工作目录。
- `GET /api/health` 返回 `version: { commit, builtAt, dirty }`，没有版本号。
- 数据目录默认 `~/Library/Application Support/Dailybot/`，也可以用 `--data-dir` 指定其他目录（当前个人环境即如此）。启动时 `migrateProductStore` 会先备份再迁移，迁移只能向前。
- 仓库没有 tag、Release 或 CI。本机没有签名证书、Xcode 和 Rust。

## 3. 架构

### 3.1 桌面端与移动端的角色

| | 桌面（macOS 现在；Linux / Windows 以后） | 移动（iOS / Android 以后） |
|---|---|---|
| 角色 | 宿主 + 客户端：在本机运行 Node 宿主，并在窗口中显示界面 | 只是客户端：连接一台已配对的桌面宿主，不带 Node，也不打开数据库 |
| 宿主管理 | 每个平台一个 `HostManager` 适配器：launchd（本次）、systemd 用户单元（Linux）、计划任务或用户服务（Windows） | 无 |
| 升级 | Tauri updater，应用内完成 | 应用商店 / TestFlight / APK，不属于本发布流程 |

这与 AGENTS.md 的约束一致：一个数据目录只有一个宿主；手机只读取同一后端，不运行第二个调度器。

### 3.2 目录与组件

```
desktop/
  src-tauri/
    tauri.conf.json      # 应用标识 com.dailybot.desktop、更新公钥、窗口
    src/main.rs          # 窗口、菜单栏、启动流程
    src/host.rs          # HostManager：调用应用内的 service CLI
    src/update.rs        # 私有仓库 feed 查询、更新、确认与回滚
scripts/release.ts       # pnpm release
scripts/package-payload.ts  # 组装应用内的宿主载荷
```

- **窗口** 加载 `http://127.0.0.1:4317`，也就是宿主提供的现有 Web 界面，与浏览器访问的是同一份。宿主还没就绪时显示原生的“正在启动”页面；30 秒内健康检查仍未通过时，显示日志位置与“重试”按钮。
- **菜单栏** 本次只放：宿主状态（运行中 / 已停止 / 异常）、当前版本、“检查更新”、“更新设置”、“打开日志目录”、“卸载后台服务”（确认后执行 `service uninstall`，保留数据）、“退出”。关闭窗口或退出应用都不停止宿主，Routine 照常运行。
- **宿主载荷**（放在 `Dailybot.app/Contents/Resources/host/`）：固定版本的 Node 二进制、`dist/`（服务端、Web 界面、编译后的 service CLI）、生产依赖 `node_modules`。
- **HostManager** 不在 Rust 中重写 launchd 逻辑，而是用载荷里的 Node 执行载荷里的 service CLI（`install / start / stop / status --json`），复用 R5-01 已测试的服务定义生成。以后 Linux / Windows 在 TypeScript 侧增加适配器，Rust 侧的调用方式不变。

### 3.3 宿主侧需要的改动

1. `BuildInfo` 增加 `version: string`，构建脚本从环境变量 `DAILYBOT_VERSION` 读取，开发构建为 `dev`；`/api/health` 与 `pnpm service status` 展示该字段。`/api/health` 另增加 `activeTasks`（未结束的任务数），供更新对话框提示。读取旧格式 `build-info.json`（没有 `version`）时按 `dev` 处理，不报错。
2. `routes.ts` 的界面目录改为相对构建产物自身的位置解析，不再依赖工作目录。
3. service CLI 编译进 `dist/`，可以脱离 `tsx` 运行；仓库根目录改为“载荷根目录”参数，由入口决定（仓库内运行时是仓库根，应用内运行时是 `Resources/host/`）。
4. `pnpm service status` 显示服务当前指向“应用”还是“仓库”。客户端安装服务时会把服务定义改为指向应用；之后若在仓库里运行 `pnpm service install`，会改回指向仓库，status 会明确显示这一点。

## 4. 客户端首次启动

1. 读取已安装的 launchd 服务定义，沿用其中的数据目录、端口和局域网设置；没有安装过时使用默认数据目录 `~/Library/Application Support/Dailybot/`。
2. 若服务未安装，或服务定义指向的不是本应用的载荷，调用 `service install`（保留原有的数据目录与局域网设置，`--no-import`）。服务原本指向仓库时，先弹窗说明“将改由客户端托管宿主”，用户确认后才改写。
3. 等待 `/api/health` 通过，然后打开窗口。
4. 没有配置 GitHub 令牌时，菜单栏显示“自动更新未设置”，不影响其他功能。

## 5. 更新流程

### 5.1 检查

- 应用启动时检查一次，之后每 6 小时检查一次（`UPDATE_CHECK_INTERVAL_MS`），菜单栏也可以手动触发。
- Rust 侧从 `Dailybot Updates/github-release-token`（0600 文件，与 `credentials.json` 中模型密钥的保护方式相同）读取令牌。最初存在 Keychain（服务名 `com.dailybot.desktop`，账户 `github-release-token`），但没有 Apple 团队 ID 时钥匙串的分区 ID 是 `cdhash`，“始终允许”无法跨版本保留，每次更新都弹授权，因此改为文件；旧条目在第一次真正检查更新时读取一次、写入文件后删除，写入失败则本次沿用钥匙串、下次重试。之后请求 `GET https://api.github.com/repos/lighters/Dailybot/releases/latest`，在资产中找到 `latest.json`，再用 `Accept: application/octet-stream` 下载它。草稿不会出现在 `latest` 中，因此半完成的发布不会被客户端看到。
- `latest.json` 采用 Tauri updater 的静态格式，按平台分键（本次只有 `darwin-aarch64`；以后增加 `linux-x86_64`、`windows-x86_64`）：

```json
{
  "version": "0.20261019.0",
  "notes": "……",
  "pub_date": "2026-10-19T14:00:00Z",
  "platforms": {
    "darwin-aarch64": {
      "url": "https://api.github.com/repos/lighters/Dailybot/releases/assets/<id>",
      "signature": "<minisign 签名>"
    }
  }
}
```

- 下载更新包时带 `Authorization` 与 `Accept: application/octet-stream` 头。GitHub 会重定向到另一个主机的签名地址，HTTP 客户端在跨主机重定向时丢弃 `Authorization`，令牌不会发给第三方。
- 失败分类显示：令牌无效或过期（401/403）、网络不可用、没有新版本、`latest.json` 格式错误。只显示状态码与分类，不显示响应正文或令牌。

### 5.2 提示

发现新版本时发出本机通知，菜单栏出现“更新到 0.YYYYMMDD.N”。点击后打开原生对话框：版本号、更新摘要、当天 `changes/` 页面链接，按钮为“立即更新”和“稍后”。`/api/health` 的 `activeTasks` 大于 0 时，对话框说明“正在运行的 N 个任务会在重启后从原处继续”。“稍后”在本次运行期间不再弹窗，菜单栏入口保留。

回退过的版本记在 `Dailybot Updates/failed-version`（第 5.5 节）。自动检查发现的正是这个版本时，不通知、不弹窗，菜单栏只显示“上次更新失败，不再自动提示”；手动“检查更新”照常弹窗并注明这个版本上次失败并已回退，用户可以有意重试。有更新的版本时照常提示；某个版本确认成功后，指向它的记录被删除。“检查更新”与“更新设置…”同时出现在菜单栏和应用菜单“Dailybot”中。

### 5.3 安装

1. 下载更新包，用 `tauri.conf.json` 中的公钥校验 minisign 签名；校验失败直接拒绝，不执行任何后续步骤。
2. 在更新状态目录 `~/Library/Application Support/Dailybot Updates/` 写入 `pending-update.json`（目标版本、当前版本、数据目录、快照位置）。这个目录在所有数据目录之外，避免快照把自身复制进去。
3. `service stop`：发送 SIGTERM，最多等 20 秒（沿用服务定义中的 `ExitTimeOut`）。
4. **数据快照**：宿主已停止、数据库文件没有写入者，此时把整个数据目录复制到 `Dailybot Updates/snapshots/pre-<目标版本>-<时间>/`，包括 SQLite 主文件、WAL、`credentials.json` 和资料文件；目录权限 0700，文件权限保持不变。这与 AGENTS.md “不复制活动 SQLite 主文件”的要求一致，因为复制时没有活动写入。
5. 把当前 `Dailybot.app` 复制到 `Dailybot Updates/previous-app/Dailybot.app`。
6. Tauri updater 替换应用并重新启动。

任何一步失败：删除 `pending-update.json`，重新 `service start` 启动旧版本，提示失败原因；快照保留。

**进度与取消**（2026-10-20）：用户同意更新后打开本地“更新 Dailybot”窗口（只有 `update_progress` 与 `cancel_update` 两个命令，远端界面没有 IPC），以进度条和逐行步骤显示：下载（来自插件下载回调的字节数与 Content-Length，长度未知时显示字节数和不定进度条）→ 校验签名 → 停止后台服务 → 备份数据 → 安装新版本 → 重新启动；菜单栏状态行同步显示阶段，点它重新打开窗口，关闭窗口不中断更新。查找应用与后台服务的准备阶段不是列出的步骤，在这里失败不会把“下载”标成失败。只有下载期间可以取消：下载任务被中止，此时还没有写入任何东西；“下载结束并进入校验”与“接受取消”在同一把锁下判断，取消要么生效，要么被拒绝并在窗口中说明，不会被接受后又丢失。校验开始后不能取消，停止后台服务之后窗口说明更新必须完成或自动回退。

### 5.4 确认

新版本启动后发现 `pending-update.json`：

1. 调用 `service install`，确认服务定义指向新应用的载荷并启动服务。应用路径不变时，服务定义内容不变，这一步只负责启动。
2. 轮询 `/api/health` 最多 60 秒（`UPDATE_CONFIRM_TIMEOUT_MS`），要求 `ok` 为真，且 `version.version` 等于目标版本。存储迁移在宿主启动时自动执行，迁移失败会导致健康检查不通过。
3. 成功：删除 `pending-update.json`，快照只保留最近 3 份（`UPDATE_SNAPSHOT_KEEP`），把“已更新到 x”记入 `Dailybot Updates/update-result.json` 并通知。系统通知可能被关闭，所以结果以应用内对话框为准：应用回到前台时显示一次，关闭后删除记录，没看到的下次启动再显示；菜单栏更新状态行同时显示简短结果。清理快照时跳过 `pending-update.json` 指向的快照；记录无法读取时不清理。

### 5.5 回滚

确认失败时：

1. 把目标版本写入 `failed-version`，然后 `service stop`。
2. 把数据目录恢复为第 5.3 节第 4 步的快照：先把当前目录改名为 `failed-<时间>` 保留下来，再把快照复制回原位置。
3. 用 `previous-app` 替换当前应用，启动旧版本；旧版本启动后执行 `service install` 并做同样的健康检查。
4. 提示“更新失败，已回退到 x”，并给出日志位置（与第 5.4 节相同，记入 `update-result.json`，以应用内对话框和菜单栏状态行为准，通知为额外渠道）；删除 `pending-update.json` 后按第 5.4 节的规则清理快照，避免反复失败时累积。
5. 回滚本身也失败时，单独显示“回退未完成”，给出快照与日志的位置和手动恢复步骤，**不显示成功**；这一结果只在回滚失败时记录一次，之后每次启动由窗口显示。替换应用之前的安装失败同样记入 `update-result.json`：更新窗口可见时由窗口在失败的步骤上显示原因，并把记录视为已看到而删除；窗口被关闭时改为结果对话框；记录写不进去时直接显示错误对话框。

更新确认成功后又想退回旧版本，不在本次范围；快照目录保留最近 3 份，可以按运行说明手动恢复。

## 6. `pnpm release`

本机运行，一次发布一个版本。

1. **前置检查**，任何一项不满足就停止：
   - 当前分支是 `main`，工作区干净，`HEAD` 已推送到 `origin/main`；
   - `pnpm check` 通过；
   - `gh auth status` 可用，且能读取仓库；
   - Keychain 中有更新签名私钥。
2. **版本号**：取上海当前日期，查询已有的 `v0.YYYYMMDD.*` tag，`N` 取最大值加 1，没有则为 0。版本号只在构建时注入（`DAILYBOT_VERSION` 环境变量与 `tauri build --config`），不产生“改版本号”的提交。
3. **构建**：
   - `pnpm build`（注入版本号）；
   - 下载固定版本的 Node（`NODE_RUNTIME_VERSION`，与开发要求一致：≥ 24.19）`darwin-arm64` 包，按 nodejs.org 发布的 `SHASUMS256.txt` 校验后缓存在 `desktop/.cache/`（已加入 `.gitignore`）；
   - 在暂存目录用 `pnpm install --prod --frozen-lockfile --config.node-linker=hoisted` 组装生产依赖（pnpm 10 的 `pnpm deploy` 需要 workspace），与 `dist/`、Node 一起放入载荷；
   - `tauri build` 生成 `.dmg`、`.app.tar.gz` 和 `.app.tar.gz.sig`。签名私钥从 Keychain 读取，只通过环境变量传给 `tauri build` 子进程，不写入磁盘、日志或提交。
4. **发布**：
   1. 创建 tag `v0.YYYYMMDD.N` 并推送；
   2. 创建**草稿** Release，上传 `.dmg`、`.app.tar.gz`、`.sig`；
   3. 用上传后的资产 ID 生成 `latest.json` 并上传；
   4. 把 Release 改为正式发布；
   5. 读回 `releases/latest`，核对版本、资产完整、tag 指向的提交 SHA 与本地 `HEAD` 一致。
   
   第 1–4 步任一步失败：删除草稿和 tag（本地与远端），不留下半完成的发布。第 5 步核对失败时报告差异，不自动删除已发布的版本。
5. **更新说明**：上一个 tag 以来的提交标题，加上当次迭代 `changes/` 页面的链接（没有对应页面时只放提交标题）。
6. **每日流程**：AGENTS.md 的交付说明与运行说明增加“迭代结束运行 `pnpm release`”；当天的迭代以一次发布收尾。

## 7. 凭据与一次性准备

以下步骤由用户完成，开发代理不输入、不读取令牌或私钥的内容：

- 在 GitHub 创建 fine-grained token：仅 `lighters/Dailybot` 仓库，权限仅 Contents 只读。首次启动客户端后在“更新设置”中粘贴，保存为 `Dailybot Updates/github-release-token`（0600，见第 5.1 节）。令牌过期后，客户端提示重新填写。
- 安装 Rust 工具链与 Tauri CLI（开发代理可以执行，执行前先征得同意）。`@tauri-apps/cli` 以精确版本加入根目录开发依赖；Rust crate（`tauri`、`tauri-plugin-updater`、`tauri-plugin-dialog`、`tauri-plugin-notification`）在 `Cargo.lock` 中锁定。具体版本在实施时选定，必要性写入提交说明。
- 生成更新签名密钥对（`tauri signer generate`）：私钥存入 Keychain，公钥写入 `tauri.conf.json` 并提交。私钥丢失后，已安装的客户端无法再验证新版本，需要用户手动下载新的 `.dmg` 重新安装；运行说明要写明这一点和备份私钥的方法。

## 8. 测试与验收

### 8.1 自动化（`pnpm test` / `cargo test`）

- 版本号计算：日期边界（上海时区）、同日多次发布、tag 列表为空。
- `latest.json` 生成与解析：平台键、资产 URL、签名字段；格式错误时报告明确错误。
- `BuildInfo` 新旧格式读取；`/api/health` 返回版本号。
- 发布前置检查：脏工作区、未推送、不在 `main` 时拒绝（`git` / `gh` 调用通过可注入的执行器替换）。
- Rust：feed 查询的状态码分类；`pending-update.json` 的读写；确认与回滚的状态转移（文件系统用临时目录，宿主健康检查用可注入的探测函数）。

### 8.2 真实验收（记录到 `docs/operations/desktop-client-acceptance.md`）

使用独立的临时数据目录，不使用用户的正式数据：

1. 全新安装：从 `.dmg` 安装，首次打开放行后，窗口显示界面，`pnpm service status` 显示服务指向应用、版本号正确。
2. 发布 `v0.YYYYMMDD.0` 后再发布 `.1`：客户端检查到新版本，更新后 `/api/health` 报告 `.1`，数据完整（Bot 数量、对话一致），快照目录多一份。
3. 回滚：发布一个故意启动失败的测试版本（只在验收用的临时 tag 上），客户端确认失败后回到上一版本，数据恢复为快照内容；验收完成后删除该测试 Release。
4. 令牌缺失、令牌错误、断网时，客户端显示对应状态，界面其他功能正常。
5. 更新中途强杀客户端：重新打开后，根据 `pending-update.json` 继续确认或回滚，不会停在宿主已停止的状态。
6. 关闭窗口、退出应用后，Routine 仍按时运行。

不使用真实模型请求；验收期间每日真实请求预算保持现有设置，记录 `calls` 新增行数。

## 9. 数据兼容、备份与回滚

- 数据目录位置与格式不变；客户端只改写 launchd 服务定义，并在数据目录之外新建 `Dailybot Updates/`。
- 每次更新前做完整快照；确认失败自动恢复。迁移失败的数据目录改名保留为 `failed-<时间>`，不删除。
- 卸载客户端：删除应用不会删除数据目录、快照或服务定义。先在菜单中点“卸载后台服务”，再删除应用；运行说明写明这一顺序。
- 从客户端改回仓库开发运行：在仓库中运行 `pnpm service install` 即可，数据目录不变。
