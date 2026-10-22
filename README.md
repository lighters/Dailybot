# Dailybot

基于 Pi Durable 的个人工作助手。参考 [xAI Grok Bot](https://x.ai/bot) 的体验：按需创建有名字和职责的助手，用自然语言交代工作、安排 Routine，在电脑和手机上看同一份进展与成果。数据保存在你自己的电脑上，模型由你连接，Dailybot 按任务自动选用。

项目仓库：[lighters/Dailybot](https://github.com/lighters/Dailybot)（私有）。凭据、数据库和本地运行导出不入库。

## 现在能做什么

各项的验证范围以 [ROADMAP](ROADMAP.md) 的能力表为准，这里只列要点。

- **助手与聊天**：表单或对主助手说一句话创建 Bot，各自独立聊天；主助手可以把子目标交办给已有的专业 Bot，回收结果。
- **Routine**：在聊天里用中文创建、修改、暂停、删除定时计划；宿主运行时到点执行，错过的周期合并补跑，结果回到聊天。
- **资料与成果**：Library 支持文本与 PDF/DOCX 导入、版本与引用；回复可复制、下载 Markdown、继续修改或按此方式定时做。
- **记忆**：说“记住……”或说出长期信息（例如所在城市）时生成记忆提议，点确认后才保存，按助手隔离。
- **工具**：资料检索、天气查询（Open-Meteo，无需 Key）、读取公开网页（在助手详情开启）；联网搜索需要配置搜索服务，默认不可用。
- **本机执行**：助手可以在这台 Mac 上运行命令。设置 → 电脑里可选“每次询问”（默认）/“始终允许”/“关闭”；高风险命令（sudo、凭据目录、`curl | sh` 等）始终需要确认，并且只能在这台电脑上批准。
- **模型连接**：用 Pi 原生授权连接你的订阅或 API Key（OpenAI、MiniMax 等），按任务类型自动选 强力 / 快速 / 经济 档，失败时在冻结候选内降级；每日与每任务请求预算可调。
- **界面**：对话优先、支持深色；设置窗口（通用、用量与预算、电脑、更新）与 Grok Bot 风格的助手侧栏；电脑与同一局域网内的手机配对后访问同一宿主。
- **内置免费模型**：代码已合入，网关尚未部署；未配置时界面显示“免费模型暂未开放”。设计见[内置免费模型](docs/design/2026-10-19-built-in-free-model-design.md)。

尚未具备：登录并操作外部应用（日历、邮件、企业微信等 Connector）、合上电脑后继续运行、外部通知。

## 安装（macOS 客户端）

适用于 Apple Silicon Mac。客户端托管本机后台服务（launchd），关掉窗口或退出客户端后 Routine 仍会运行。

1. 从 [Releases](https://github.com/lighters/Dailybot/releases) 下载最新的 `Dailybot_<版本>_aarch64.dmg`，把 Dailybot 拖进“应用程序”。不要在 DMG 里直接运行。
2. 首次打开会被系统拦截（应用未经 Apple 公证）：到“系统设置 → 隐私与安全性”点“仍要打开”。
3. 如果这台电脑之前用 `pnpm service` 从仓库运行过宿主，客户端会询问是否改由客户端托管，数据目录保持不变。
4. 自动更新需要一个 GitHub 只读令牌（fine-grained，仅 `lighters/Dailybot`，Contents 只读）：在菜单栏图标或应用菜单的“更新设置…”里填写；令牌保存在本机 0600 文件中，不会回显。

之后在“Dailybot → 检查更新”或菜单栏里更新：更新窗口显示下载进度和各个阶段；安装前先备份数据，新版本 60 秒内没有正常启动会自动回退。详见[运行说明 · 桌面客户端](docs/operations/runbook.md#桌面客户端)。

## 从源码运行（开发）

需要 Node.js 24.19+ 与 pnpm；构建客户端另需 Rust（rustup stable）。

```sh
pnpm install --frozen-lockfile
pnpm dev          # 后端，默认端口 4318
pnpm dev:web      # 另一个终端：前端（Vite）
```

正式构建：`pnpm build` 后 `pnpm start`，打开 http://127.0.0.1:4317 。默认数据目录 `.dailybot/`，可用 `DAILYBOT_DATA_DIR` 指定；一个数据目录只能由一个宿主占用。

```sh
pnpm check                                         # 代码规则 + typecheck + test + build
pnpm build && pnpm payload && pnpm desktop:build  # 再按运行说明用 electron-builder 打 macOS 客户端
```

不经客户端常驻运行：`pnpm build` 后 `pnpm service install`，见[本机后台服务](docs/operations/runbook.md#本机后台服务)。

## 发布

每个迭代合入 `main` 并推送后，在本机运行 `pnpm release` 发布当日版本（版本号 `0.YYYYMMDD.N`）：检查 → 构建 → 签名 → 草稿 Release → 逐个上传（断线时单独重传，迁移桥期间另有 `latest.json`）→ 发布 → 读回核对。中途失败只清理本次创建的草稿与 tag。前置条件，以及一次性的签名密钥和代码签名证书设置，见[运行说明 · 发布](docs/operations/runbook.md#发布)。

## 项目文档

- [开发协作规则](AGENTS.md)：开发代理与贡献者的约定、提交前检查。
- [ROADMAP](ROADMAP.md)：当前能力、Grok Bot 对照、阶段排期与验收门槛。
- [界面设计](Design.md) · [详细设计](docs/design/dailybot-design.md)：产品对象、运行时边界与目标架构。
- [运行说明](docs/operations/runbook.md)：安装、客户端、发布、模型连接、本机执行、排障。
- 设计：[桌面客户端与每日发布](docs/design/2026-10-19-desktop-client-release-design.md) · [本机执行](docs/design/2026-10-19-local-computer-design.md) · [天气工具](docs/design/2026-10-19-weather-tool-design.md) · [模型提议记忆](docs/design/2026-10-19-propose-memory-design.md) · [界面改版](docs/design/2026-10-19-ui-redesign-design.md) · [模型自动选型](docs/design/2026-10-16-model-auto-routing-design.md)。
- 验收：[桌面客户端](docs/operations/desktop-client-acceptance.md) · [本机执行](docs/operations/local-computer-acceptance.md) · [天气](docs/operations/weather-tool-acceptance.md) · [记忆提议](docs/operations/propose-memory-acceptance.md) · [设置与侧栏](docs/operations/side-panel-settings-acceptance.md)。
- [更新记录](changes/index.html)（每次迭代一页）· [经验教训](docs/operations/lessons-learned.md)。

模型、工具连接和部署环境保持可替换；产品体验以 Grok Bot 为参考。
