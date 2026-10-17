# 本机后台服务验收（R5-01）

日期：2026-10-17 · 基线：`88ccac8` · 设计：`docs/design/2026-10-17-local-host-service-design.md` 第 9.2 节 · 运行说明：[runbook](runbook.md)

## 环境

- Apple Silicon，macOS 27.0.1，Node 26.11.1（Homebrew）。
- 从主仓库 `/Users/example/Dev/Dailybot` 安装；构建信息带“含未提交改动”，原因是构建时主仓库有尚未提交的文档改动，代码与 `88ccac8` 一致。
- 服务处于真实模型模式（`live`），网络为系统代理（`system proxy`）。验收全程没有发起真实模型请求：`calls` 表在验收期间新增 0 行。

## 结果

| # | 项目 | 结论 | 证据 |
|---|---|---|---|
| 1 | `pnpm service install --import-dev-data` 后打开 `http://127.0.0.1:4317` 能看到数据 | ✅ 通过 | 安装并启动（PID 27225），`imported: true`；页面与 `/api/bots` 返回 11 个 Bot；健康正常；服务定义的 `ProgramArguments[0]` 为稳定路径 `/opt/homebrew/bin/node`，环境变量只有 `DAILYBOT_DATA_DIR`、`DAILYBOT_PORT=4317`、`DAILYBOT_BIND_HOST=127.0.0.1`；`host.log` 首行 `Dailybot · live · system proxy · http://127.0.0.1:4317`；`host.err.log` 为空 |
| 2 | 注销后重新登录，服务自动恢复 | ⏳ 未验证 | 安装后（14:37）系统日志没有完成的注销：`loginwindow` 进程始终是同一个（PID 424），服务进程 PID 27611 的启动时间 14:38:56 在约定的注销之前，之后没有变化。需要一次真正的注销 → 登录后重新检查 |
| 3 | `kill -9` 宿主进程，launchd 自动重启 | ✅ 通过（仅重启部分） | PID 27225 被强制结束后 1 秒内出现新 PID 27319（进程已运行超过 10 秒，所以不受 `ThrottleInterval` 延迟）；重启后健康正常，`host.err.log` 无锁错误。“进行中的任务恢复”未在本次验收中覆盖：当时没有进行中的任务，构造任务会产生真实模型请求 |
| 4 | 一次性 Routine 在关闭浏览器的情况下到点执行 | ✅ 通过（每日预算为 0 的变体） | 临时把每日真实请求预算从 100 改为 0，在 Daily 上创建一次性 Routine，到期时间 `2026-10-17T06:48:26.704Z`。调度器在 `06:48:26.742Z`（晚 38 毫秒）处理到期，按规则因预算为 0 未准入任务，记录“等待每日模型预算恢复”（产品事件 `routine.updated` seq 4）。随后先软删除该 Routine，再把预算恢复为 100；之后该 Routine 的任务数为 0、模型请求数为 0 |
| 5 | 睡眠跨过 Routine 时间，唤醒后补跑一次 | ⏳ 未验证 | 本次没有进入睡眠。注意：本机有 `caffeinate` 进程（PID 2987）阻止空闲睡眠，需要手动让电脑睡眠 |
| 6 | 修改后 `pnpm build` + `pnpm service restart`，`status` 版本更新 | ✅ 通过 | 重新构建后 `status` 提示“已构建新版本，尚未重启，运行 pnpm service restart”；`restart` 后构建时间从 `06:37:29.781Z` 更新为 `06:38:42.948Z`，健康正常 |
| 7 | `pnpm service uninstall` 后数据目录和日志仍在 | ✅ 通过 | 输出“服务已卸载”并列出保留的目录；服务定义文件已删除，`product.sqlite` 与 `host.log` 仍在，4317 端口释放。紧接着重新 `install --no-import` 成功启动（PID 27611），没有出现 launchd 拆除未完成导致的错误 |

## 观察到的小问题（不阻塞）

- `pnpm service restart` 在新进程刚启动时就输出状态，因此显示“版本：未知 / 健康：无”；几秒后 `status` 正常。可以让 `restart` 等待健康检查或说明稍后再查。
- 通过 `node --import tsx` 运行时 stderr 会出现 tsx 的 `DEP0205` 弃用提示，不影响 `--json` 的 stdout 输出。

## 待完成

- 第 2 项：完成一次真正的注销 → 登录，确认服务 PID 变化、健康正常，且 `host.log` 新的首行为 `system proxy`（检查服务是否早于代理应用启动）。
- 第 5 项：手动让电脑睡眠跨过一个 Routine 时间，唤醒后确认补跑一次（可以继续使用每日预算为 0 的方式避免真实请求）。
- 第 3 项的“进行中的任务恢复”需要一次真实或可控的任务；可在之后的真实模型验收中一起完成。

在第 2、5 项通过之前，ROADMAP 中 R5-01 保持“已实现，待真实验收”。
