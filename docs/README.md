# 文档地图

整理日期：2026-10-27。这里说明每类文档放在哪、怎么命名、从哪进；各目录的 README 是该目录的索引，新增文件时同一提交补一行。

## 从哪进

| 想知道 | 看 |
|---|---|
| 当前排期、能力状态、测试基线 | [ROADMAP.md](../ROADMAP.md)（核心短清单）；[任务卡与候选池](plans/roadmap-backlog.md)不自动构成排期，旧版见[历史归档](plans/2026-11-03-roadmap-archive.md) |
| 产品为谁服务、核心旅程、需求与验收 | [design/dailybot-prd.md](design/dailybot-prd.md)；[本轮协作取舍](plans/2026-11-03-roadmap-prd-review.md) |
| 界面与交互规则、入口清单 | [Design.md](../Design.md) |
| 产品对象、运行时边界、目标架构 | [design/dailybot-design.md](design/dailybot-design.md)，Pi 的取舍见 [design/pi-concessions.md](design/pi-concessions.md) |
| 怎么运行、发布、排障 | [operations/runbook.md](operations/runbook.md) |
| 每一夜做了什么、发布了什么版本 | [iterations/README.md](iterations/README.md)（索引），用户视角的更新说明在 [changes/index.html](../changes/index.html) |
| 某个功能验收到什么程度、证据在哪 | [operations/README.md](operations/README.md)（索引）。验收截图与日志留在本机 `outputs/`，不进入仓库 |
| 做过哪些实施计划、方案选了没有 | [plans/README.md](plans/README.md)（索引） |
| 竞品与技术调研 | 本文下方“调研”一节 |
| 设计文档与方向稿 | 本文下方“设计”一节；方向稿的 HTML 在 [design/directions/](design/directions/) |
| 每次迭代的经验教训 | [operations/lessons-learned.md](operations/lessons-learned.md) |

## 目录与命名

| 目录 | 放什么 | 命名 |
|---|---|---|
| `iterations/` | 每晚的迭代概要：做了什么、issue、版本与服务、未完成、明天 | `YYYY-MM-DD.md`（日期用开工当天） |
| `operations/` | 验收记录、独立审阅、运行说明、经验教训 | 新记录用 `YYYY-MM-DD-<主题>-acceptance.md`；审阅用 `YYYY-MM-DD-<对象>-review.md`。2026-10-22 之前的记录没有日期前缀，不改名（其他文档和验收证据按文件名引用它们） |
| `plans/` | 实施计划、方案与待选项、夜间计划、积压清单 | `YYYY-MM-DD-<主题>.md`；夜间计划固定为 `YYYY-MM-DD-night-iteration.md`，夜间任务开工时先执行它 |
| `research/` | 竞品与技术调研：对方怎么做、Dailybot 现状、差距、建议、不照搬的理由 | `YYYY-MM-DD-<主题>.md` |
| `design/` | 设计文档与方向稿（文字）；`directions/` 放方向稿 HTML；`design-system/` 放设计系统；`assets/` 放图 | `YYYY-MM-DD-<主题>-design.md`，方向稿 `YYYY-MM-DD-<主题>-directions.md` |
| `../changes/` | 用户视角的更新说明，每次发布一页 HTML，`index.html` 顶部加一项 | `YYYY-MM-DD-<主题>.html` |
| `../outputs/` | 本机验收截图、日志、E2E 结果；被 `.gitignore` 排除，不提交 | `<主题>-YYYYMMDD/` 或 `<主题>-YYYYMMDD.<ext>` |

规则：

- 一份记录只写一次，其他地方链接它。状态变化（例如“待修”改“已修复”）改在原记录里并注明日期，不复制一份新的。
- 方向稿选定后，把标题和状态行改成“已选 X（日期）”，决定写进 ROADMAP 或 backlog 对应条目；不删方向稿。
- 历史记录保留当时的结论。当前能力见[路线图](../ROADMAP.md)和[验收索引](operations/README.md)。
- 不把 `outputs/` 里的截图或日志提交进仓库。

## 调研（`research/`，按日期）

| 日期 | 文件 | 内容 |
|---|---|---|
| 12-13 | [从第一份资料到持续跟进](research/2026-12-13-grok-bot-domestic-apps.md) | Grok Bot 公开能力对标，国内应用、插件市场、任务授权与 Gitee 状态跟进 |
| 12-12 | [Grok Bot 对标与每周交付](research/2026-12-12-grok-bot-weekly-review.md) | 从一次交付建立计划、按期保存与对比 |
| 11-14 | [alma-onboarding](research/2026-11-14-alma-onboarding.md) | Alma 0.4.607 官网/快速开始与公开包首启静态核对；欢迎、权限与模型连接分离，Dailybot去默认模拟建议 |
| 11-04 | [ui-component-reuse](research/2026-11-04-ui-component-reuse.md) | Beautiful UI / Rare UI / beUI 组件选型、许可与桌面设置接入建议；尚未实施 |
| 11-04 | [alma-local-implementation](research/2026-11-04-alma-local-implementation.md) | Alma 0.4.415：技术栈、电脑 / 浏览器、飞书 / 微信渠道、Appshot、搜索实现与 Dailybot 取舍（REA 静态研究） |
| 10-16 | [grokbot-architecture-and-gap](research/2026-10-16-grokbot-architecture-and-gap.md) | Grok Bot 技术架构与 Dailybot 的 Tools / Skill 对比 |
| 10-16 | [grokbot-skills-tools-prompts](research/2026-10-16-grokbot-skills-tools-prompts.md) | Grok Bot 能力逆向：Skill、Tools 与内置 Prompt |
| 10-17 | [cue-vs-grokbot](research/2026-10-17-cue-vs-grokbot.md) | Cue 与 Grok Bot 设计对比及借鉴 |
| 10-20 | [agent-products-and-frameworks](research/2026-10-20-agent-products-and-frameworks.md) | 2025–2026 个人/工作 Agent 产品与技术框架 |
| 10-20 | [connector-plugins-cue-grokbot](research/2026-10-20-connector-plugins-cue-grokbot.md) | Cue 与 Grok Bot 的连接器 / 插件实现（静态分析） |
| 10-20 | [search-providers](research/2026-10-20-search-providers.md) | 搜索服务调研 |
| 10-21 | [architecture-performance](research/2026-10-21-architecture-performance.md) | 架构与性能检查 |
| 10-21 | [design-tokens-audit](research/2026-10-21-design-tokens-audit.md) | 界面 token 与组件现状审计 |
| 10-21 | [multi-agent-collaboration](research/2026-10-21-multi-agent-collaboration.md) | 多助手协作：Grok Bot、Cue、Muse 的做法 |
| 10-21 | [navigation-references](research/2026-10-21-navigation-references.md) | 顶栏与右栏：Grok Bot、Cue、Muse 的做法 |
| 10-21 | [openbot-openmuse-architecture](research/2026-10-21-openbot-openmuse-architecture.md) | OpenBot / OpenMuse 架构与可借鉴增量 |
| 10-21 | [grok-cue-local-computer-2026-10-21/](research/grok-cue-local-computer-2026-10-21/) | Grok Bot 与 Cue 的本机电脑能力（逆向材料目录） |
| 10-22 | [deepseek-search-fetch](research/2026-10-22-deepseek-search-fetch.md) | DeepSeek Search & Fetch 接口核对 |
| 10-22 | [feishu-connector](research/2026-10-22-feishu-connector.md) · [wecom-connector](research/2026-10-22-wecom-connector.md) · [notion-connector](research/2026-10-22-notion-connector.md) · [imap-connector](research/2026-10-22-imap-connector.md) | 四个连接器的调研（C1–C4） |
| 10-22 | [grokbot-0.75-delta](research/2026-10-22-grokbot-0.75-delta.md) | Grok Bot 0.75.0 能力变化与取舍 |
| 10-22 | [group-chat](research/2026-10-22-group-chat.md) | 助手群聊：三家做法与差距 |
| 10-22 | [scheduled-runs](research/2026-10-22-scheduled-runs.md) | 定时任务的结果与失败：Grok、Cue、Manus 对照 |
| 10-23 | [deepseek-bot](research/2026-10-23-deepseek-bot.md) | DeepSeek Bot 分析 |
| 10-23 | [group-materials-results](research/2026-10-23-group-materials-results.md) | 群聊里的资料、成果与提问 |
| 10-23 | [product-updates](research/2026-10-23-product-updates.md) | Grok Bot、Cue、Muse 近两周更新 |
| 10-23 | [workbuddy-wecom-feishu](research/2026-10-23-workbuddy-wecom-feishu.md) | WorkBuddy 企业微信、飞书连接器拆解 |
| 10-24 | [grokbot-0.75.5-cue-1.1.3-delta](research/2026-10-24-grokbot-0.75.5-cue-1.1.3-delta.md) | Grok Bot 0.75.5 与 Cue 1.1.3 的版本差异 |
| 10-25 | [handoff-material-competitors](research/2026-10-25-handoff-material-competitors.md) | 竞品巡检：交办时的材料与命令确认 |
| 11-03 | [grokbot-page-canvas](research/2026-11-03-grokbot-page-canvas.md) · [证据清单](research/2026-11-03-grokbot-page-canvas-evidence.json) | Grok Bot 0.78.1 静态分析：Page / Canvas、伴随聊天、当前文档引用与 Share 边界 |
| 11-02 | [grokbot-product-priorities](research/2026-11-02-grokbot-product-priorities.md) | 本轮官方正文对照、去重与恢复/目标/连接优先级 |
| 10-26 | [muse-feed-ideas-goals](research/2026-10-26-muse-feed-ideas-goals.md) | Muse Feed、Ideas、Goals 分析与 R7 规划 |

## 设计（`design/`，按日期）

| 日期 | 文件 | 内容 | 状态 |
|---|---|---|---|
| 11-16 | [服务窗口与工作台](design/2026-11-16-workbench-mode-design.md) · [交互原型](design/directions/workbench-next.html) | 研究与操作融合；总览 / 聚焦、可编辑文稿与文件、隔离预览、协作演示 | v0.2 原型供评选；19 项行为与导出检查通过，未接入产品 |
| 11-14 | [真实工作入门](design/2026-11-14-real-work-onboarding-design.md) | 简洁欢迎、共用模型连接、返回草稿；未连接准入与旧模拟恢复边界 | Owner批准执行；309/3411、119E2E与独审通过，见[验收](operations/2026-11-14-real-work-onboarding-acceptance.md) |
| 11-08 | [Dailybot 记忆设计 v1](design/2026-11-08-memory-selection-and-correction-design.md) | 每轮选取、确认纠正与下次交付评测 | 提案，未实施、未验收 |
| 11-04 | [product-experience-design](design/2026-11-04-product-experience-design.md) · [完整交互稿 04](design/directions/workspace-next.html) · [验证记录](design/2026-11-04-product-prototype-verification.md) | 全产品体验提案 4：共享 token / 控件、账户菜单、导航文字态、设置密度与三宽联动原型 | 已确认；隔离分支已实现与验收，未安装发布，见 [实施验收](operations/2026-11-05-workspace-next-acceptance.md) |
| 11-04 | [impeccable-settings-audit](design/2026-11-04-impeccable-settings-audit.md) · [优化稿 02](design/directions/alma-settings-refined.html) | 设置原型五维审计、桌面优先精修与 162 项状态/尺寸检查 | 优化稿待审阅，未改客户端 |
| 11-04 | [visual-quality-baseline-design](design/2026-11-04-visual-quality-baseline-design.md) | Owner 确认的视觉底线、冻结截图、设计方法、验收与优化优先级 | 视觉标准已确认；优化待实施 |
| 11-04 | [alma-settings-design](design/2026-11-04-alma-settings-design.md) · [交互稿](design/directions/alma-settings.html) | Alma 借鉴：模型连接、消息渠道、应用快照/电脑/搜索、更新；四份 spec 与一版 UI/UX | 更新稿视觉确认为最低标准；功能方案未实施 |
| 11-03 | [grok-page-directions](design/2026-11-03-grok-page-directions.md) | Grok 对齐：多 Bot 聊天、Page 阅读、自然对话修订与 Share 本地导出 | 离线实现与独立审阅通过，主干集成 |
| 11-03 | [conversation-next-directions](design/2026-11-03-conversation-next-directions.md) | 对话体验 B 原型，保留评选过程 | 已否决；先对齐 Grok Bot 实际设计 |
| 11-03 | [dailybot-prd](design/dailybot-prd.md) | 产品 PRD：会议持续交付、目标进展、真实资料、交办与通知边界 | 需求基线，增量待实施 |
| 10-13 / 11-03 | [dailybot-design](design/dailybot-design.md) | 技术边界与历史目标合同参考，按节区分主宿主与未接入模型 | 非产品排期依据 |
| 10-16 | [daily-assistant-ui-ux-review](design/2026-10-16-daily-assistant-ui-ux-review.md) | 每日助理 UI/UX 审阅与改进 | 历史 |
| 10-16 | [model-auto-routing-design](design/2026-10-16-model-auto-routing-design.md) | 模型自动选型 | 现行规则 |
| 10-17 | [local-host-service-design](design/2026-10-17-local-host-service-design.md) | 本机后台服务（R5-01） | 已实现 |
| 10-19 | [built-in-free-model-design](design/2026-10-19-built-in-free-model-design.md) | 内置免费模型 | 已实现 |
| 10-19 | [desktop-client-release-design](design/2026-10-19-desktop-client-release-design.md) | 桌面客户端与每日发布（Tauri 版） | 外壳已换 Electron |
| 10-19 | [local-computer-design](design/2026-10-19-local-computer-design.md) | 本机连接（执行命令） | 已实现第一阶段 |
| 10-19 | [propose-memory-design](design/2026-10-19-propose-memory-design.md) | 模型提议记忆 | 已实现 |
| 10-19 | [ui-redesign-design](design/2026-10-19-ui-redesign-design.md) | 对话优先的界面改版 | 已实现 |
| 10-19 | [weather-tool-design](design/2026-10-19-weather-tool-design.md) | 天气查询工具 | 已实现 |
| 10-20 | [connector-plugins-design](design/2026-10-20-connector-plugins-design.md) | 连接器插件框架与 GitHub / Gitee | 已实现，合同已升 v2 |
| 10-20 | [message-recall-design](design/2026-10-20-message-recall-design.md) | 撤回与复制消息 | 已实现 |
| 10-20 | [routine-notifications-design](design/2026-10-20-routine-notifications-design.md) | 计划结果的系统通知 | 已实现 |
| 10-20 | [web-research-design](design/2026-10-20-web-research-design.md) | 开箱即用的联网研究（含默认开启的 Owner 批准） | 现行规则 |
| 10-21 | [computer-platform-design](design/2026-10-21-computer-platform-design.md) | 完整电脑能力方案 | 规划 |
| 10-21 | [electron-shell-design](design/2026-10-21-electron-shell-design.md) | Electron 桌面外壳 | 已实现 |
| 10-21 | [free-model-gateway-workers-design](design/2026-10-21-free-model-gateway-workers-design.md) | 免费模型网关迁到 Cloudflare Workers | 方案，未实施 |
| 10-21 | [native-mac-control-design](design/2026-10-21-native-mac-control-design.md) | Mac 原生 GUI 操作第一阶段 | 方案，未实施 |
| 10-22 | [connector-contract-v2](design/2026-10-22-connector-contract-v2.md) | 连接器合同 v2 | 现行合同 |
| 10-22 | [group-chat-design](design/2026-10-22-group-chat-design.md) | 助手群聊 | 已实现（方向 A） |
| 10-22 | [library-semantic-retrieval-design](design/2026-10-22-library-semantic-retrieval-design.md) | 本地资料语义检索 | 规划（R1-13、R2-17） |
| 10-23 | [connector-onboarding-design](design/2026-10-23-connector-onboarding-design.md) | 企业微信、飞书连接向导 | 已实现 |
| 10-23 | [group-results-and-questions](design/2026-10-23-group-results-and-questions.md) | 群聊的资料范围、成果与提问 | 已实现 |
| 10-24 | [connect-flow-directions](design/2026-10-24-connect-flow-directions.md) | 连接工作应用（#27）两个方向 | 等 Owner 选 |
| 10-24 | [pending-summary-directions](design/2026-10-24-pending-summary-directions.md) | 待处理汇总（R4-07）三个方向 | 已选 B，已实现 |
| 10-24 | [pi-concessions](design/pi-concessions.md) | Pi Durable 集成取舍与待验证限制 | 现行 |
| 10-26 | [goals-directions](design/2026-10-26-goals-directions.md) | 目标（R7-01）三个入口方向 | 已选 A，分支收尾中 |
| 10-27 | [feed-directions](design/2026-10-27-feed-directions.md) | 动态（R7-02）三个方向 | 已选 C，分支收尾中 |
