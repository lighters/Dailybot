# Dailybot

基于 Pi Durable 的常驻个人工作助手。用户按需创建有名字和职责的 Bot，直接交代工作或由主助手协调，并把资料、任务、成果和持续跟进连成可检查的工作闭环。

项目仓库：[lighters/Dailybot](https://github.com/lighters/Dailybot)。凭据、数据库和本地运行导出不入库；`outputs/` 仅收录检查过的合成验收材料。

当前状态：Pi Durable 恢复底座、用户创建和管理 Bot、独立聊天、主助手自然语言创建已实现。默认使用 Faux Provider；“连接模型”提供 Pi 原生 ChatGPT 订阅授权与模型选择，默认真实模型为 GPT-6.1 Sol，模型预算可配置，默认每日 100 次真实请求、每任务 12 次。Grokbot 风格界面、三步入门、Details / Library / Computer 右栏与局域网配对已实现。聊天可创建和管理 Routine，并到点执行、回传结果。Library 支持文本导入和版本编辑；主助手可交办一个已有专业 Bot，查看独立执行结果和下载 Markdown 成果。真实模型协作已验证，父子任务共享预算与取消。外部工作工具尚未连接，`work-*` 多 Bot/证据模块保持独立离线扩展。

## 本地运行

需要 Node.js 24.19 或更新版本与 pnpm。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

打开 [Dailybot](http://127.0.0.1:4317)，在 Daily 主助手中发送“创建一个会议助手，负责准备会议和整理纪要”，完成后直接进入新 Bot 的独立聊天。也可点击“新建 Bot”填写名字或职责。模拟回复明确标记模拟。

开发：`pnpm dev` 启动后端（默认端口 4318，不与 4317 冲突），`pnpm dev:web` 启动 Vite。正式构建使用 `pnpm start`。

常驻使用（macOS）：`pnpm build` 之后运行 `pnpm service install`，登录后自动启动于 4317；升级用 `pnpm build` 加 `pnpm service restart`。详见[运行说明](docs/operations/runbook.md#本机后台服务)。

```sh
pnpm typecheck:foundation
pnpm test:foundation
pnpm recovery:drill
```

完整项目检查仍为 `pnpm typecheck` 和 `pnpm test`；它们也包含独立的 `work-*` 扩展，不能与基础阶段检查或真实集成验收混为一谈。

默认数据在 `.dailybot/`，可用 `DAILYBOT_DATA_DIR` 指定其他目录。服务仅监听本机地址，一个数据目录只能由一个宿主占用。停止服务再备份整个目录；不要只复制活动 SQLite 主文件。

## 项目文档

- [开发协作规则](AGENTS.md) · [Roadmap](ROADMAP.md)：当前能力、Grok Bot 对照、阶段排期与验收门槛。
- [详细设计方案](docs/design/dailybot-design.md)：产品目标、Pi Durable 职责边界、协作协议、状态与存储、首版 MVP。
- [MVP 实现计划](docs/plans/dailybot-mvp-plan.md)：模块结构、接口、实施顺序、验证与验收要求。
- [界面设计](Design.md) · [电脑/手机共享访问](docs/operations/device-access.md)。
- [Routine 与可配置预算验收](docs/operations/routine-budget-acceptance.md)。
- [Grok Bot 对照迭代](docs/plans/grokbot-iteration-20261015.md) · [资料、协作与成果验收](docs/operations/grokbot-iteration-acceptance.md)。
- [第一阶段验收](docs/operations/foundation-acceptance.md) · [运行说明](docs/operations/runbook.md)。

会议与研究是可选模板，会议准备与会后跟进是首个完整工作闭环的验收方向。长期记忆、外部通知和受控外部写入属于后续规划；当前支持各 Bot 的聊天历史与 Library 快照，不能等同于这些完整能力。

以 [xAI Grok Bot](https://x.ai/bot) 的持续工作体验为产品参考；模型、工具连接和部署环境保持可替换。
