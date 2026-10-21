# Electron 外壳：Mac 上的剩余工作（交接）

日期：2026-10-21 · 分支：`main-gtt5m8` · 设计：[electron-shell-design](../design/2026-10-21-electron-shell-design.md) · 计划：[electron-shell-implementation](2026-10-21-electron-shell-implementation.md)

云端 session 已完成计划的任务 2–13 和总审阅修复，所有改动都在 `main-gtt5m8` 上；`main` 未改动，也没有发布。下面是只能在 Apple Silicon Mac（钥匙串里有“Dailybot Local Signing”证书和 minisign 私钥）上做的部分，按顺序执行。**第 1 步探针 1 不通过时，停下交给用户决策**，不要继续后面的步骤。

## 0. 准备

```sh
git fetch origin main-gtt5m8 && git switch main-gtt5m8   # 建议在独立工作树里做
pnpm install --frozen-lockfile                           # 本机会下载 Electron 二进制
pnpm check --base 945840f                                # 必须全绿：云端有 6 个与容器环境有关的测试跑不了，Mac 上要确认它们通过
```

所有验证使用临时 HOME 或独立数据目录，不碰 `~/Library/Application Support/Dailybot` 和正在运行的 `com.dailybot.host`。

**不要直接运行 `pnpm desktop:dev` 并设置 `DAILYBOT_DESKTOP_PAYLOAD`**：开发外壳会用仓库载荷重装真实的 `com.dailybot.host`，下次打开正式应用时会弹出“由客户端托管宿主”。需要的话先 `export HOME=$(mktemp -d)`。

## 1. 探针（计划任务 1，设计 §9.1）

结论写入 `docs/operations/electron-shell-acceptance.md` 的“探针”一节。

1. **自签证书与 Squirrel.Mac**（决定整条路线）：签出 `0.0.1`、`0.0.2`，generic provider 指向本机 HTTP 服务器，走 `checkForUpdates → downloadUpdate → quitAndInstall`，期望重启后版本为 `0.0.2`。先试 `hardenedRuntime: false`（当前配置），失败再试 `true` 加 JIT entitlements。记下 designated requirement。**同时确认**：
   - `autoInstallOnAppQuit=false` 时，Squirrel 是在 `quitAndInstall` 里才下载并校验签名（electron-updater 6.8.10 源码如此，代码已按此处理：安装出错会清掉记录并重启宿主）。
   - 每次重试 `quitAndInstall` 都会多挂一个 `update-downloaded` 监听，确认不会重复安装。
   - `quitAndInstall` 没有超时：Squirrel 卡住时宿主一直停着，记录实际表现。
2. **私有 GitHub 与令牌安全**：两个本机端口模拟“API → 跨主机重定向”，确认重定向后的请求不带 `Authorization`；检查后 `~/Library/Logs/Dailybot/client.log` 里搜不到令牌。记下 401、403、404、500、断网、缺少 `latest-mac.yml`、yml 格式错误时，**检查前的预请求**（`desktop/electron/src/updates/electron-updater.ts` 的 `checkLatestRelease`）与 electron-updater 各自报出的分类，与 `tests/desktop-update-policy.test.ts` 的对照表核对；不一致就改表和测试。已知：yml 格式错误目前显示为“无法连接 GitHub”。
3. **打包**：`pnpm desktop:build` 后 `electron-builder --mac --arm64 --dir`，从临时目录启动。确认：
   - **`main.cjs` 顶部会加载 `node:sqlite`**（经 ServiceManager → `src/app/host-lock.ts` 引入）。Electron 44 的 Node 不支持时外壳整个起不来；失败就改成在 `host-lock.ts` 里延迟加载。
   - asar 里没有 `node_modules/electron-updater`；`Contents/Resources/host/node/bin/node` 存在。
4. **拖动条**：`hiddenInset` 下网页顶部 28px（`.titlebar-drag`，同时写了 `app-region` 和 `-webkit-app-region`）能拖动、双击能缩放；条下方和叠在上面的弹层、对话框按钮能点。启动页（`WebContentsView` 覆盖层）盖住了这条区域，确认启动阶段窗口也能拖。
5. **接手 Tauri 状态**：临时 HOME 下放 Tauri 格式的 `pending-update.json`（`phase: "Installed"`）和快照，分别走确认与回滚；用迁移桥方式打出的 `Dailybot.app.tar.gz` 解开后 `codesign --verify --deep --strict` 通过。

## 2. 云端没法运行的检查（任务 11、13 的 [Mac] 步骤）

- `pnpm build && pnpm payload`，然后在临时 HOME 下 `pnpm desktop:dev`：启动页依次显示“正在检查后台服务…”“正在等待宿主就绪…”再进入网页；菜单栏十项齐全；⌘, 打开设置；关窗后从 Dock 恢复；聊天里的外部链接用系统浏览器打开。
- Electron 44 的 `will-navigate` 带有 `event.url`；`loadURL` 不触发 `will-navigate`；菜单栏左键直接弹出菜单。
- 宿主页面加载失败时：启动页保留并显示重试按钮（已知：此时菜单栏宿主状态显示“异常”，即使宿主在运行）。
- 下载的版本与确认的版本不一致时，更新被拒绝且不写更新记录（`update-downloaded` 的版本由 `electron-updater.ts` 捕获，云端无法测）。
- 发布构建（不发布）：`DAILYBOT_VERSION=0.20261021.99 pnpm build && pnpm payload`，再执行 `release.ts` 里同样的 `electron-builder … --publish never` 命令。确认：
  - 产物名与 `scripts/release/bridge.ts` 的 `expectedAssets` 一致（`Dailybot-<v>-arm64.dmg`、`Dailybot-<v>-arm64-mac.zip`、`.blockmap`、`latest-mac.yml`），输出目录是 `mac-arm64`；不一致就改代码和测试。
  - `--publish never` 仍然生成 `latest-mac.yml`，且其中带有发布说明（`releaseInfo.releaseNotesFile`）；用这份真实文件替换 `latestMacMatches` 的测试夹具。
  - `-c.mac.identity=<SHA-1>` 被接受，`codesign -dv` 显示“Dailybot Local Signing”。
  - `npx @electron/fuses read --app <app>` 显示五项 fuse；asar 完整性校验生效。
  - `tauri signer sign` 在空密码环境变量下不弹密码提示；会提示就改为传 `--password ''`。

## 3. 计划任务 14：删除 Tauri 外壳与同步文档

按计划执行，另外合并这些已决定的事项：

- 设计 §4.5 与 §9.3 第 4 项改为：ShipIt 替换失败后，旧版本再次启动会发通知“上次更新没有完成，继续使用 x”（与 Rust 相同，菜单栏状态行之后会被下一次检查覆盖），不是常驻状态行。
- 设计 §4.3 第 3 步改正：`update-downloaded` 时 Squirrel 尚未暂存与校验；校验发生在 `quitAndInstall`，失败时清除记录并重启宿主。
- runbook：去掉 ad-hoc 回退、`tauri.conf.json` 公钥检查、`desktop/src-tauri/target` 路径；写明证书备份与续期、迁移桥、`desktop:dev` 必须用临时 HOME、手动恢复 `previous-app`。
- `web/src/styles.css:3` 的注释还写着 `desktop/ui/tokens.css`，改为 `desktop/electron/ui/tokens.css`。
- **如果探针 1 失败**、需要退回 Tauri：`desktop/ui` 和 `src-tauri/icons` 已经移动，`release.ts` 也不再构建 Tauri，需要先 `git checkout 945840f -- desktop/ui desktop/src-tauri/icons scripts/release.ts`。

## 4. 计划任务 15、16：界面与真实验收

- 任务 15：隔离宿主上跑 `scripts/e2e/e2e-ia.mjs` 与 `e2e-sweep.mjs`；Electron 窗口 1280、1920、380 宽截图亲自看，回答 AGENTS.md「界面改动」三个问题；另做一次独立只读审阅。
- 任务 16：设计 §9.3 第 1–8 项，用 `Dailybot Acceptance` 包名和临时数据目录，更新源用本机 generic provider；记录安装包大小并与 Tauri 版对比。第 9 项（Tauri 客户端经迁移桥升级）在合入 `main` 后第一次 `pnpm release` 时验收。

## 5. 合入与发布

全部通过后合入 `main`。`4a8d999` 单独检出时测试不通过（证书夹具在下一个提交 `a722022` 里），合入时可用 squash merge。合入后的第一次 `pnpm release` 就是首个迁移桥版本。迁移桥在 2026-11-04 之后删除（单独的 `chore`）。

## 云端做过的裁决

完整列表在交接时一并给出（见该 session 的最终说明）；会影响 Mac 步骤的已写进上面各节。
