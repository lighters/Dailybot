# 端到端取证脚本

2026-10-18 夜间迭代的浏览器证据由这些脚本生成（真实 Chromium headless，隔离数据目录，Faux 模型）。它们不是测试套件的一部分，只用于复现 `outputs/` 里的截图与 JSON。

## 前提

- 已 `pnpm build`。
- 本机有 `playwright-core`（不是项目依赖）与一个 Chromium 可执行文件。用环境变量指定：
  - `DAILYBOT_E2E_PLAYWRIGHT`：`playwright-core` 包的路径（例如 `~/.npm/_npx/<hash>/node_modules/playwright-core/index.mjs`）；不设则按 `playwright-core` 解析。
  - `DAILYBOT_E2E_CHROME`：Chromium 或 headless shell 可执行文件路径。

## 用法

```sh
S=$(mktemp -d)
node --import tsx scripts/e2e/seed.mts "$S" > "$S/seed.json"          # 预置合成数据，打印各 id
DAILYBOT_DATA_DIR="$S" DAILYBOT_PORT=4391 node dist/server/app/server.js &   # 隔离宿主
node scripts/e2e/e2e-memory.mjs "$(cat "$S/seed.json")" outputs      # 任一场景脚本；结果写到 outputs/
kill %1
```

| 脚本 | 场景 | 产物 |
|---|---|---|
| `e2e.mjs` | issue #1 F1–F5（失败卡、【】发送、切换助手、对比度五种状态） | `issue1-f1-f5-e2e-*.json` 与截图 |
| `e2e-routine.mjs` | issue #6 计划绑定来源、到点执行 | `routine-source-e2e-*.json` |
| `e2e-unbind.mjs` | issue #6 解除绑定 | `routine-unbind-e2e-*.json` |
| `e2e-docs.mjs` | issue #5 PDF/DOCX 导入 | `library-documents-e2e-*.json` |
| `e2e-select.mjs` | issue #5 发送前选择资料 | `library-selection-e2e-*.json` |
| `e2e-attach.mjs` | issue #5 仅本次附件 | `attachments-e2e-*.json` |
| `e2e-results.mjs` | issue #7 成果面板与版本 | `results-e2e-*.json` |
| `e2e-memory.mjs` | G10 可控记忆 | `memory-e2e-*.json` |
| `e2e-notifications.mjs` | issue #11 计划结果通知（参数：宿主地址、botId、输出前缀） | 设置、左栏、计划卡截图与 JSON（stdout） |
| `style-dump.mjs` | 12 种状态的计算样式（样式整理前后对比） | 传入的输出文件 |
| `shots.mjs` | issue #4 方向稿截图（不需要宿主） | `outputs/directions/` |

每个场景脚本第 1 个参数是 seed 打印的 JSON，第 2 个参数是输出目录。文件名里的日期是写死的（当晚的证据名），复跑会覆盖同名文件。

## 成果工作区补全（2026-10-20）

`scripts/e2e/e2e-results-workspace.mjs` 自建临时宿主与数据，不依赖上述 seed 或端口。
先 `pnpm build`，再按 [runbook 的 pw-local 命令](../../docs/operations/runbook.md#成果选择与导出pr-待合入2026-10-20) 运行。
使用 Playwright 管理的隔离 Chromium；不设置 `DAILYBOT_E2E_CHROME`，不使用日常 Chrome 的可执行文件或登录资料。
覆盖手动保存、取消、候选确认、版本对比、HTML 下载、手机布局、焦点、延迟请求、跨助手修改及 SIGKILL 后取消状态。
