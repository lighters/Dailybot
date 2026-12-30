# 端到端取证脚本

`pnpm check` 覆盖代码规则、类型、Vitest、Web 和 Electron 构建。浏览器与桌面端验收单独执行 `pnpm e2e --all`。脚本使用隔离数据、合成服务和真实渲染器，早期场景还可以复现 `outputs/` 的历史截图与 JSON。

本轮共 148 个 `e2e*.mjs` 脚本。全量执行后，核对每个文件都有且仅有一次成功退出。需要复核截图时增加 `--keep`，在输出目录中查看对应脚本的 `out/` 与日志。成功场景默认清理，失败场景保留供排查。

Magpie 专项：`pnpm e2e e2e-magpie.mjs --keep` 自建隔离假网关，真实产品 HTTP/Pi/账本，
覆盖连接前不探测、坏目录/401/断网、目录检查无推理、实际聊天、刷新、断开和预算保持，产出三宽截图与 JSON。
默认模型流程另验证键盘操作、迟到状态读回、手选后的真实请求账本，以及断开后的恢复。
不使用用户实际 Magpie、账号或凭据。

原型同内容对照：`pnpm e2e e2e-page-parity.mjs --keep`，独立合成四项目报告，1280/1920/375 浅深色共 18 张截图；
断言卡片宽度、打开阅读不改变头像尺寸、目录键盘焦点与滚动、短三列表格无横向溢出。不得用这组截图替代真实模型改稿验收。

Page专项：`pnpm e2e e2e-pages.mjs --keep` 先运行真实Faux/Pi种子，验证单群生成/同输入修订/只读不改、
Stage即时新版与伴随、切换清引用、真实MD/HTML下载及安全、群@author与顺序、失败已存、三宽浅深。
恢复另由 `tests/page-recovery.test.ts` 的worker+SIGKILL证明，不能用浏览器刷新代替。

控件样式覆盖：`pnpm e2e e2e-form-styles.mjs --keep` 使用真实 React 组件、合成只读 API 数据，
检查 12 类表单 × 三宽 × 浅深色共 72 个渲染状态；原生 inset 边框、主题缺失、复选框误拉宽与溢出会失败。
`e2e-sweep.mjs` 现在也对横向溢出、可见文件框和过小文字退出失败，不只写入 JSON。

企业授权专项：`pnpm e2e e2e-enterprise.mjs --keep` 使用独立临时网关、合成上游与真实产品 HTTP/Pi，
覆盖未授权、无效输入保留、启用、刷新、一次真实本地调用、停用及三宽浅深色；不访问真实 s2api 账号。

## 连续交办与原文核对

安装[运行前提](#前提)后，在同一提交运行。下面列的是定向复测，完整回归仍使用 `pnpm e2e --all`。

```sh
pnpm build
pnpm e2e e2e-steer.mjs e2e-issue-recovery.mjs e2e-meeting-evidence.mjs --keep
pnpm e2e e2e-app-tools.mjs e2e-helper-progress.mjs e2e-adopt-skill.mjs --keep
pnpm e2e e2e-memory-editor.mjs e2e-memory-retry.mjs e2e-result-reuse.mjs e2e-return-inbox.mjs e2e-workspace-return.mjs
```

| 脚本 | 从用户入口验证 |
| --- | --- |
| `e2e-steer` | 选择一项改口，另开任务，丢失响应后查询回执，双端抢改仅一份生效，失败草稿留在原端。 |
| `e2e-issue-recovery` | 从待处理返回 Gitee 计划，手动试读后确认。另测从聊天回到连接与资源选择，不使用真实扫码。 |
| `e2e-meeting-evidence` | 从聊天、成果阅读和历史版本打开原文，比较两期、标出缺失日期，保存修改原因。 |
| `e2e-app-tools` | 对比未点名与明确点名应用时的工具清单、真实 Pi 工具调用及模拟接口请求。 |
| `e2e-helper-progress` | 查看各项协作进度和结果，分别停止一项或整项。 |
| `e2e-adopt-skill` | 显式采用、撤销、跨端更新统计，从相同格式预览保存技能，保存后不自动启用。 |

另用 `tests/recall-cancel-recovery.test.ts` 与 `tests/app-tools-recovery.test.ts` 强制终止独立宿主，验证改口回执、恢复后的原授权及撤权。浏览器刷新不覆盖这两个边界。

## 国内应用与插件市场

使用下方的隔离环境与前提。在当前提交执行 `pnpm build` 和 `pnpm desktop:build` 后，可先跑以下脚本取证。`pnpm e2e --all` 仍是整体验收入口。默认在临时数据目录运行，无需企业账号、正式客户端或真实模型。

```sh
pnpm e2e e2e-market-start.mjs e2e-market-touch.mjs e2e-plugin-market.mjs e2e-guided-task.mjs --keep
pnpm e2e e2e-app-sources.mjs e2e-work-links.mjs e2e-read-check.mjs --keep
pnpm e2e e2e-work-material.mjs e2e-meeting-evidence.mjs --keep
pnpm e2e e2e-plan-source.mjs e2e-issue-watch.mjs e2e-market-native.mjs --keep
pnpm e2e e2e-web-assets.mjs e2e-chat-steps.mjs --keep
```

应用资料脚本还会延迟加载助手列表，检查草稿不会写入错误会话。公开资料脚本覆盖按需读取、选节、重试、取消、草稿切换和跨次对照。隔离测试与[真实资源及模型评测](../../docs/operations/2026-12-30-public-work-acceptance.md)分开记录。

| 场景 | 要在真实入口核对的行为 |
| --- | --- |
| `market-touch` | 320×568 和 375×667 的 Chromium 触摸操作。首屏标题、示例动作、应用入口可见，缩短视口输入，取消连接和模型设置后保留草稿。 |
| `web-assets` | 用原文与 gzip 从运行中的宿主分别读取每个构建脚本和样式，逐字节比对解码结果。 |
| `goals` / `error-host` | 悬停或聚焦只准备目标面板，打开时不重复加载。模拟滚动后助手详情才返回 404，核对重试按钮确实可点击、提示到达和关闭时的滚动位置及键盘焦点。 |
| `market-start` | 无模型欢迎页的三组示例、材料占位、按任务筛选、保留草稿、模板添加与启用、冲突和回包丢失。含 375、1280、1920 像素与深浅色。 |
| `plugin-market` | 侧栏和聊天短语入口，Gitee 分页和授权，企微扫码确认，飞书与 Lark 分域，切换助手、迟到响应及读取记录。 |
| `guided-task` | 飞书已授权文档的情况下增加一项群授权，拒绝无关文档链接。启用研发周报，选仓库、试读、重载、发送，核对工具结果。换域后旧撤销框不得删除新授权。 |
| `app-sources` / `work-links` | 输入法、方向键、触控、小屏、材料替换、单链接、域冲突、Wiki 原件、重复授权与撤回期间的响应。 |
| `read-check` | 核对所选资源和返回范围。空结果、权限不足、服务不可用与身份失效分别处理。试读不生成模型请求。 |
| `plan-source` / `issue-watch` | 草稿与历史成果建计划，编辑、限定来源、手动运行、状态起点、服务异常、丢失回包、无变化跳过、变更准入、撤权暂停和跨窗口冲突。 |
| `market-native` | 隐藏的 Electron 开发窗口与真实本机宿主，点击取消和安装、解码二维码图像、模拟扫码、授权与试读、创建限定计划、发送、刷新后核对读取记录。 |

用 `market-host.mts` 构造隔离上游。企微下载与登录、远程接口、模型输出均为合成数据。真实账号验收还需要服务域、权限、用户允许的样本和原文逐条核对。另跑 `e2e-chat-steps.mjs` 验证步骤事件、聊天快照失效与自动恢复。性能复测见[应用读取与浏览器测量](../../docs/operations/2026-12-13-domestic-apps-acceptance.md)。

## 前提

- 已 `pnpm build`，源代码与构建一致。
- 优先复用已安装 Playwright：将 `DAILYBOT_E2E_PLAYWRIGHT` 指向其 `playwright-core/index.js`。
  若有 `~/.local/bin/pw-local`，可用 `--project /absolute/project/path info` 与 `module-path` 查路径；不要求另装 ego-browser。
- `workspace-native` 与 `market-native` 使用本工作树 Electron 开发依赖。设置 `DAILYBOT_E2E_ELECTRON` 为其可执行文件，
  例如 macOS 的 `node_modules/electron/dist/Electron.app/Contents/MacOS/Electron`；不能指向正式 Dailybot.app。
- 默认使用Playwright管理的Chromium和全新隔离context。清除`DAILYBOT_E2E_CHROME`，不指定系统Chrome、用户profile或CDP。
  浏览器缺失时按AGENTS与wrapper信息处理，不临时npx安装或借用日常浏览器。
- 多工作树设置不同且确认空闲的`DAILYBOT_E2E_PORT`；不得使用正式客户端4317或用户数据目录。

## 一条命令跑（2026-10-27）

`pnpm e2e <脚本>...`（`scripts/e2e/run.mts`；`pnpm e2e --all` 按表里的顺序跑全部脚本，发布前的整套界面回归用它）按下表的规则，为每个脚本单独准备临时目录、种子和宿主，并传入正确的参数：要慢宿主的用 `slow-host.mts`，要群的先跑 `e2e-ia`，需要数据目录的设置 `DAILYBOT_E2E_DATA_DIR`。跑完停掉宿主。通过的临时目录会删掉（加 `--keep` 保留）；失败的保留，并打印路径，里面有数据、`out/` 和日志。不认识的脚本退出码为 2，需要先在 `run.mts` 的 `RECIPES` 里加上它的做法。仍然需要先 `pnpm build`：构建不是当前提交的，或 `src/`、`web/src/` 里有文件比构建新时，直接退出（退出码 2）并说明原因；构建之后只改了文档或脚本的提交不算（2026-10-27，切换分支后用错了构建）。还需用`pw-local module-path`设置`DAILYBOT_E2E_PLAYWRIGHT`，清除`DAILYBOT_E2E_CHROME`。宿主默认用 4391 端口；几个工作树同时跑时，各设一个不同的 `DAILYBOT_E2E_PORT`（2026-10-27 夜，所有脚本都从 `DAILYBOT_E2E_BASE` 取宿主地址）。

隔离runner（2026-11-13）：runner宿主端口占用即失败，不能借用或停止已有服务。
宿主就绪核对存活child、精确
`health.instance`和临时数据目录，IA失败不再运行主场景。每个seed/IA/场景默认300秒，
`DAILYBOT_E2E_TIMEOUT_MS`仅允许1000–300000毫秒；就绪10秒、单次HTTP1秒，TERM5秒后KILL再等1秒。
逐场超时显示124；wrapper有失败退出1，中断退出130/143。失败、中断或清理异常保留目录，成功加`--keep`可保留。
host与场景日志直接落盘；seed使用`.stdout.log`、`.stderr.log`，仅stdout最后64KiB的最后一行作为种子JSON。
POSIX只清理自身新建PGID，Windows仅直接child fallback、子孙未实测。
详见[验收与测试范围](../../docs/operations/2026-11-13-e2e-host-acceptance.md)；自建组件宿主不替代产品dist。

本轮恢复专项：`pnpm e2e e2e-recovery-retry.mjs --keep` 使用独立合成故障宿主、真实产品 HTTP 与 Pi/Faux，
覆盖等待、刷新、到期恢复、停止与普通模型失败，生成 1280 / 1920 / 375 截图及 `recovery-retry-e2e.json`。
不使用用户数据、模型账号或外部写入。

## 每周交付

按上面的环境说明配置 Playwright。下列场景用本机临时数据、独立宿主和模拟模型，不需要企微登录或模型密钥。

```sh
pnpm build
pnpm e2e e2e-result-reuse.mjs e2e-routine-goal.mjs e2e-goal-plan.mjs e2e-routine-delivery.mjs \
  e2e-goal-deliveries.mjs e2e-result-periods.mjs e2e-goal-active.mjs e2e-draft-materials.mjs --keep
```

每个场景的临时目录由命令打印。检查 `out/` 下对应 JSON 和各宽度截图。无需留存截图时去掉 `--keep`。

| 场景与证据文件名 | 验证重点 |
| --- | --- |
| `result-reuse` | 跨助手与群聊、选定版本、取消、原会话草稿、迟到的文档请求 |
| `routine-goal` | 同名目标、版本变化、丢回执重试、刷新失败、实际运行与读取交付 |
| `goal-plan` | 从目标添加计划、显式选择频率、取消返回、原输入与明确清空的资料范围保留、保存一次 |
| `routine-delivery` | 自动保存开关、运行时冻结的版本正文、目标交付、撤回来源后关闭保存与解除绑定 |
| `goal-deliveries` | 从目标打开旧原稿、晚到的修订、跨期差异、阅读后返回、漏收更新、慢响应和失败重试 |
| `result-periods` | 未关联目标的计划、改稿和上期交付、原文与焦点返回、跨标签更新和事件流断开 |
| `goal-active` | 只停止一次运行、迟到回执、停止失败与完成竞态、另一个任务保持独立 |
| `draft-materials` | 跨助手回看、切回原草稿与刷新后，核对发送请求、附带资料和可检索资料，验证发送后的重置 |

## 用法

真实工作入门：`pnpm e2e e2e-onboarding.mjs --keep` 使用connect-model专用合成provider，
验证未连接无准入、失败/取消保留输入附件、显式发送、单群迟到409与Settings关闭重开保护，三宽浅深。
正常host默认未连接；runner仅为离线场景传 `--test-simulation`，first-run/workspace-visual等生产模式不传。
宿主fixture显式 `testSimulation: true`；不能在用户环境用此选项做真实工作，也不通过HTTP开启。

原118个场景、新增真实工作入门与主题配置共120个 `e2e*.mjs` 已登记；`tests/e2e-registry.test.ts` 对照 runner 公布列表与实际文件。
新增脚本必须同步 recipe；登记不等于执行通过，实跑状态见[118项验收](../../docs/operations/2026-11-14-e2e118-acceptance.md)。

`pnpm e2e e2e-routine-runs.mjs --keep` 验证计划历史身份/顺序、同名其他计划隔离、单群聊天原消息焦点、
缺失目标、正常关闭返回与迟到读取取消，保留[#130](https://github.com/lighters/Dailybot/issues/130)的375px失败断言。
双问答卡、收件箱、搜索设置、连接器编辑和 selfHosted 场景由 recipe 单独准备，不依赖上一个场景的数据。

主题配置：`pnpm e2e e2e-appearance.mjs --keep`，空隔离正式宿主、真实 App 和设备本地偏好，
验证旧明暗偏好、浅深独立选择、系统切换、跨标签同步、草稿预览与取消恢复、刷新、实际 JSON 下载和本地文件导入、
无效输入不覆盖、删除回退、存储失败提示；外观／编辑／导入三宽截图，无真实模型调用。
只支持 Dailybot 的颜色 JSON，不支持 T3/VS Code 文件或任意 CSS。

ui-sdk 设置基础控件：`pnpm e2e e2e-ui-sdk-settings.mjs --keep`，真实组件与合成 API，
通用/外观/通知/更新三宽浅深色、44px、对比度、模式方向键、浅深配色 agent 动作、开关空格、等待防重复、配对失败重试与 agent 确认/隐藏边界。
不创建真实配对码，不发送系统通知，不注册生产 agent bridge。直接运行脚本并加 `--baseline` 可只取旧版配对图。

公开发行页验收：`pnpm e2e e2e-public-release-ui.mjs --keep`，使用真实本地 HTML/JS 与合成 shell IPC。
覆盖三宽浅深色无令牌表单、单一下载动作、44px、键盘、打开失败和版本读取失败；不代表真实 Electron 下载或安装。
设置 `DAILYBOT_PUBLIC_RELEASE_BASELINE=<ref>` 可额外生成旧版配对图；正常复跑不依赖旧提交。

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
| `e2e-questions.mjs` | R2-08 提问卡（种子：`seed-questions.mts`，参数：桌面种子、输出目录、手机种子） | `question-card-*` 截图 |
| `e2e-ia.mjs` | 入口清单规则：顶栏只有助手身份，名字开助手详情、左栏“成果”“待处理”“目标”各开同名面板（入口的名字就是面板名，后面只能跟件数），面板一次一种内容、无页签、一个关闭、子页能返回、再点关闭；宿主有目标时，目标只按状态分组，点一项进目标页：一个“返回目标”、名字只写一次、无页签、返回回到列表（`pnpm e2e` 先跑 `seed-goals.mts`）；左栏“新建”是一个按钮、菜单两项；群对话顶栏只有群名，群名开群聊详情（身份卡是群名、成员 → 谁在什么时候说话 → 最近运行、添加助手子页能返回、再点关闭）；宿主没有群时先用 API 建一个；设置 → 权限只命名一次、没有授予控件、按钮只有撤销 / 关闭；1280 / 1920 / 375 三个宽度（参数只有输出目录，失败退出码 1） | `ia-*` 截图与 `ia-e2e.json` |
| `e2e-group-attach.mjs` | #28 第 1 项群里的本次附件：+ 选文件、芯片没有“保存为资料”、刷新保留、键盘到 +、@ 一位发送后主持与成员的快照都含校验内容、附件用掉、消息下写“附件：”；1280 / 1920 / 375 无横向滚动（参数：种子 JSON、输出目录；会新建一个“附件验收组”，放在 e2e-ia 之后；失败退出码 1） | `group-attach-*` 截图与 `group-attach-e2e.json` |
| `e2e-group-results.mjs` | 真实UI保存成员回复；三宽从卡片/成果行键盘打开Page；历史取消收藏后原文及版本保留 | `group-results-*` 与 `group-results-e2e.json` |
| `e2e-group-rework.mjs` | 原Stage唯一composer内@作者改稿；核pageReference、同root第2版及previousId；UI收录再取消，正文仍可读 | `group-rework-*` 与 `group-rework-e2e.json` |
| `e2e-group-question.mjs` | #28 决定 3：群里主持的提问卡（种子：`seed-group-question.mts <目录>`，输出 JSON 作第一个参数）：卡片只在群里、选择并提交后群里出现回答消息、新任务在群里、主持单聊没有新增；1280 / 1920 / 375（放在 e2e-ia 之后；失败退出码 1） | `group-question-*` 截图与 `group-question-e2e.json` |
| `e2e-group-mention-echo.mjs` | #28 决定 4：草稿里 @ 两位成员时输入框上方回显“发出后按这个顺序回复：A → B”，只 @ 一位时不显示；1280 / 1920 / 375 无横向滚动（参数：种子 JSON、输出目录；会新建“点名验收组”，放在 e2e-ia 之后；失败退出码 1） | `group-mention-echo-*` 截图与 `group-mention-echo-e2e.json` |
| `e2e-group-quote-recall.mjs` | 群聊引用自己消息后撤回：`.composer-quote` 同步消失、下一条消息仍可发出；1280×800（自建“引用验收组”，使用 `seed.mts` 默认宿主；参数：种子 JSON、输出目录；已登记 `pnpm e2e`，失败退出码 1） | `group-quote-recall-1280.png` 与 `group-quote-recall-e2e.json` |
| `e2e-pending.mjs` | R4-07 左栏“待处理”：入口写件数、按聊天列出两张卡、无横向滚动；点一项打开那张卡所在的聊天；聊天里没有排在滚动区外面的绝对定位元素（2026-10-25，否则点开会把整个窗口滚上去）；1280 / 1920 / 375（种子：`seed.mts` 之后再跑 `seed-pending.mts <目录>`，写入后再启动宿主；参数：种子 JSON、输出目录；失败退出码 1） | `pending-*` 截图与 `pending-e2e.json` |
| `e2e-pending-group.mjs` | 2026-10-27：从“待处理”打开群里的卡片，滚到放着它的那条消息：主持的提问卡在主持回复下，成员的命令卡在发起这件事的用户消息下；焦点落在那条消息上，卡片在视口内，没有“太早”的提示；先在群里 @ 成员发一条、写入一行等确认的命令（像 `e2e-group-command.mjs` 那样），再发 6 条消息把两张卡推出视口；1280 / 1920 / 375（种子：`seed.mts` 之后再跑 `seed-group-question.mts <目录>`，它输出的 JSON 作第一个参数；`DAILYBOT_E2E_DATA_DIR` 设为宿主的数据目录；失败退出码 1） | `pending-group-*` 截图与 `pending-group-e2e.json` |
| `e2e-open-older.mjs` | 2026-10-27：从“待处理”打开一张早于聊天先加载的 200 条的卡片，聊天多加载到 1000 条并聚焦到那条回复；1280 / 375（种子：`seed.mts` 之后再跑 `seed-older-card.mts <目录>`，它输出的 JSON 作第一个参数；写入后再启动宿主；失败退出码 1） | `open-older-*` 截图与 `open-older-e2e.json` |
| `e2e-responsibility.mjs` | BotDetails 责任摘要：真实 details HTTP 与合成持久记录，目标/计划/失败/模拟/待处理/未查看一致，空态、读取失败撤下旧摘要、键盘打开和 Escape 焦点返回，1280 / 1920 / 375；仅失败读取用网络拦截 | `responsibility-*.png` 与 `responsibility-e2e.json` |
| `e2e-goal-progress.mjs` | 目标详情最近运行：真实冻结归属 HTTP、显式保存/发布成果、模拟与状态、键盘查看记录、失败运行回原消息（焦点与视口断言）、刷新、实际 Faux 运行事件；旧记录不推断，1280×900 / 1920×900 / 375×812 同四条记录截图。#112 检查零滚动时标题、完整首条摘要与查看入口可见，空态也在首屏；字段完整且 Tab 顺序跟随视觉顺序。recipe 仅配置合成 seed，使用默认生产 dist 宿主 | `goal-progress-*.png` 与 `goal-progress-e2e.json` |
| `e2e-goal-progress-ui.mjs` | 真实 GoalsPanel 合成读取夹具：任务事件、reset 失败、断线轮询恢复、切目标迟到运行/计划响应、同访问旧失败不覆盖新成功，键盘查看记录；无持久写入 | `goal-progress-ui.json` |
| `e2e-persistent-chain.mjs` | P1 已有可见链：技能卡确认与刷新 → 研究助手成果保存 → 原“按此方式定时做”表单指定技能、冻结资料 → 目标页关联已有计划；1280 / 1920 / 375 截图，取消草稿与刷新不新增计划，读取真实后端核对唯一对象；种子 `seed.mts` + `seed-skill-draft.mts` + `seed-goals.mts`，已登记 `pnpm e2e` | `chain-{result,draft,goal}-*.png` 与 `persistent-chain-e2e.json` |
| `e2e-goals.mjs` | R7-01 目标（方向 A）：左栏“目标”打开同名面板，只按“进行中 / 已暂停 / 已完成或结束”分组（没有“等你决定”，2026-10-27 Owner）、无横向滚动；点一行进目标页，按钮是暂停 / 标为完成 / 结束目标；1280 下打开计划开关（键盘空格、焦点留在开关）、暂停目标计划跟着暂停、继续后恢复、结束要再点一次确认；1280 / 1920 / 375（种子：`seed.mts` 之后再跑 `seed-goals.mts <目录>`，它输出的 JSON 作第一个参数；失败退出码 1） | `goals-*` 截图与 `goals-e2e.json` |
| `e2e-goal-hold.mjs` | 目标暂停后，仍由目标控制的计划“现在运行一次”返回 409，页面显示原因且无新任务；继续目标后准入一次 Faux 运行并回到原聊天，1280 / 1920 / 375（种子：`seed.mts` + `seed-goals.mts`） | `goal-hold-{refused,result}-*.png` 与 `goal-hold-e2e.json` |
| `e2e-inbox.mjs` | R2-10 计划结果收件箱 | `inbox-*` 截图 |
| `e2e-rail.mjs` | 可展开的助手栏 | `rail-*` 截图 |
| `e2e-search-settings.mjs` | 联网搜索设置 | `search-settings-*` 截图 |
| `e2e-presence.mjs` | 在场感与 P0 roster：工作时顶栏与左栏头像的环、展开列表/手机抽屉当前动作与读屏名一致、身份完整、工作优先历史失败、375 无横溢出、悬停、任务停止与减少动态效果（宿主：`slow-host.mts`，参数只有输出目录；1280 / 1920 / 375） | `presence-*` 截图与 JSON |
| `e2e-result-library.mjs` | R2-09 候选的“历史与管理”→存入资料，HTTP201与来源持久化；Tab跳过禁用的“已存入资料”，手机无横溢出（独立宿主） | `result-library-*` 截图与 JSON |
| `e2e-library-draft.mjs` | R2-09 助手写资料草稿（种子：`seed-library-draft.mts`） | `library-draft-*` 截图与 JSON |
| `e2e-skills.mjs` | R2-05 技能：设置里添加、助手详情里启用、下一条任务冻结 | `skills-*` 截图与 JSON |
| `e2e-skill-draft.mjs` | R2-05 技能草稿卡确认、从 SKILL.md 导入（种子：`seed-skill-draft.mts`） | `skill-draft-*`、`skill-import-*` 截图与 JSON |
| `e2e-adopt-skill.mjs` | 本机显式采用、撤销、格式复用与跨设备预览确认（隔离合成种子 `seed-adopt-skill.mts`） | `adoption-*.png`、`adoption.json` |
| `e2e-skill-history.mjs` | R2-05 技能历史版本恢复与交办适用范围：展开历史列表恢复第 1 版生成第 3 版、勾选 `forHandoffs`（交办时也可用）并保存，核 `/api/skills` 落库与页面无报错；1280 / 1920 / 375 无横向溢出（`noSeed` 空隔离宿主、`outOnly` 参数只有输出目录；已登记 `pnpm e2e`，失败退出码 1） | `skill-history-*`、`skill-handoff-*` 截图与 `skill-history-e2e-20261022.json` |
| `e2e-profile-proposal.mjs` | R4-06 职责修改提议：卡片写原因、与现在的职责逐行对比（含新增与删除）、在助手详情里设置的说明；1280 / 1920 / 375 无横向滚动、文字不小于 11px；待处理写“修改职责”、点一行回到卡片；键盘从对比框 Tab 到“更新职责”有焦点环，Enter 确认后写“已更新职责（第 2 版）”、标题变为“与原来的职责相比”、助手详情显示新职责（种子：`seed.mts` 之后再跑 `seed-profile-proposal.mts <目录>`，写入后再启动宿主；参数：种子输出的 JSON、输出目录；会改数据；失败退出码 1） | `profile-*` 截图（PNG，提交前转为 JPEG）与 `profile-proposal-e2e.json` |
| `e2e-memory-editor.mjs` | 两个独立浏览器会话分别从同一版编辑 Bot 和共用记忆，断言 409 保留草稿、取消后重开最新版，并保存至第 3 版。 | 隔离宿主 HTTP 回执和页面断言 |
| `e2e-shared-memory.mjs` | R4-01 所有助手共用的记忆：设置 → 共用记忆标题与说明、用表单添加一条、1280 / 1920 / 375 无横向滚动且文字不小于 11px、“共用记忆”紧跟“联网搜索”，点一次“删除”只出现“确认删除（所有助手）”；“从其他 AI 导入”粘贴 5 行（含一行密码、一行重复），候选只有 2 条、焦点在说明上，添加后共 3 条；在 Daily 的聊天里说“所有助手都记住……”出卡并确认；之后给 Daily 发消息，任务的 `memoryContext` 带这些共用记忆且有 `shared`（参数只有输出目录；宿主用 `seed.mts` 的数据；会改数据；失败退出码 1） | `shared-memory-*` 截图与 `shared-memory-e2e.json` |
| `e2e-permissions.mjs` | R2-16 设置 → 权限：每个助手一组、合成授权都列出（飞书一项写保存的名称“群 · 项目周会群”而不是 id，GitHub 一项是没有名称的旧记录、写 id）、没有授权的助手写明、无横向滚动；1280 / 1920 / 375 浅色与 1280 深色；撤销一个仓库后接口与助手详情 → 连接一致（种子：`seed-permissions.mts`，写入后再启动宿主；参数：种子 JSON、输出目录；会改数据；失败退出码 1） | `permissions-*` 截图与 `permissions-e2e.json` |
| `e2e-sweep.mjs` | 全部主要界面在桌面与 375px 下的截图，检查横向滚动、小于 11px 的文字、露出的原生文件框和控制台错误；群聊：@ 列表、@ 两位、停止正在输入的第一位、群聊详情、新建菜单与“新建群聊”对话框（宿主用 `slow-host.mts <目录> 1500 3`，回复慢到能停下第一位；`DAILYBOT_E2E_BASE` 可改宿主） | `sweep-*` 截图与 `sweep-20261021.json` |
| `e2e-message-actions.mjs` | R1-11 消息动作：桌面悬停、1920 宽度、手机点按后的工具条位置，表情回应、引用回复（输入框条、发出的气泡、任务冻结的引用、模拟回复复述）、更多菜单（复制、撤回只在自己的消息上）、键盘（聚焦显示、Enter 开菜单、Escape 还焦点）、表情菜单的方向键与 Escape、最后撤回一条自己的消息后焦点落在输入框（会改数据，放在同一宿主的最后，e2e-avatar-menu 另起宿主）；任一规则不满足退出码 1 | `message-actions-*` 截图与 `message-actions-e2e-20261021.json` |
| `e2e-phone-first-tap.mjs` | 手机（375，触屏）上回复下方的“保存为成果”第一次点按就生效：点它时工具条不展开、不占位，一次点按后回复已保存；点气泡本身仍显示工具条；无横向滚动（参数：种子 JSON、输出目录；会改数据；失败退出码 1） | `phone-first-tap-*` 截图与 `phone-first-tap-e2e-20261024.json` |
| `e2e-multi-delegation.mjs` | G10 B1：一句话交给两个助手，聊天里每个助手一张卡、按顺序执行；1280 / 1920 / 375（参数：种子 JSON、输出目录；`DAILYBOT_E2E_BASE` 可改宿主） | `multi-delegation-*` 截图与 JSON |
| `e2e-delegation-queue.mjs` | API核对父失败/唯一子任务成功/后两位零任务，页面绑定确切父消息、子卡片与未开始队列；三宽/浏览无副作用（`noSeed` + `seed-delegation-queue.mts`，真实admit后手工finish，已登记） | `delegation-queue-*` 截图与 JSON |
| `e2e-routine-failures.mjs` | 三失败Task归属、计划paused/revision/lastTaskId与页面开关/原因一致；预算等待仅人工lastError夹具；三宽/浏览无副作用（`noSeed` + `seed-routine-failures.mts`，已登记） | `routine-failures-*` 截图与 JSON |
| `e2e-inbox-upcoming.mjs` | R2-10：成果 → 计划结果上方列出“接下来”的计划运行，跨助手按时间排（参数：种子 JSON、输出目录） | `inbox-upcoming-*` 截图与 JSON |
| `e2e-first-run.mjs` | 空宿主唯一连接入口 → 设置模型服务 → 添加服务 → 返回并关闭，焦点回原入口、无新任务/消息/真实调用；1280/1920/375（`noSeed`、`outOnly`，已登记 `pnpm e2e`；失败退出1） | `first-run-*` 截图与 JSON |
| `e2e-connect-model.mjs` | 首次连接与重答：空目录启动 `connect-model-host.mts`，合成 Pi provider 经真实 HTTP / Key 验证 / 存储 / 任务运行时；401、402、断网不保存 Key，验证不占任务预算，成功只准入一次重答、刷新保留关联，回复失败不显示完成；1280 / 1920 / 375 截图。没有 page.route 成功兜底 | `connect-{empty,success}-*.png`、`connect-testing-1280.png`、`connect-model-e2e.json` |
| `e2e-connect-dialog-state.mjs` | 组件交互：Vite 加载真实弹窗，内存 API 覆盖 OAuth 有界轮询、手动回调、取消、超时及迟到结果、Key 切页一致性、方向键和写请求互斥；自建隔离服务，不依赖产品宿主；`DAILYBOT_CONNECT_DIALOG_BASELINE=<ref>` 可证明旧实现失败 | `results.json` 与 1280 / 1920 / 375 截图 |
| `e2e-handoff-card.mjs` | 交给几个助手的确认卡写明“确认后会同时交给这些助手”（种子：`seed-handoff-card.mts`，写入后再启动宿主） | `handoff-card-*` 截图与 JSON |
| `e2e-card-expiry-setting.mjs` | 2026-10-27 R4-08：设置 → 电脑 → 无人在场时的确认时限，默认 1 天；改成 2 小时、Tab 到单位时不提交、离开后保存，刷新仍是 2 小时；8 天提示“请填写 10 分钟到 7 天之间的整数时长，未保存”且不提交；1280 / 1920 / 375 无横向滚动、文字不小于 11px，截图遮住主机名（参数只有输出目录；会改数据；失败退出码 1） | `card-expiry-*` 截图与 `card-expiry-setting-e2e.json` |
| `e2e-digest.mjs` | 动态 C（分支）：计划运行的回复下出动态卡，两条都显示、第二条写“转述 · 未核实”、卡片底部写“按 10/24 的偏好生成”；先输入“先说一句”再点“少一点这类”，输入框是原文加一行、焦点在输入框、引用这条回复、没有发送；1280 / 1920 / 375 无横向滚动；PR85 补充实际讨论发送的条目索引与可信 quote、复制/HTML 下载/入资料正文一致、无回复的失败与停止 fallback 各一张且无成功下载（种子：`seed.mts` 之后再跑 `seed-digest.mts <目录>`，它输出的 JSON 作第一个参数；失败退出码 1） | `digest-*` 截图与 `digest-e2e.json` |
| `e2e-dialog-focus.mjs` | 新建助手、设置、编辑助手三个弹窗打开时，Tab 到不了后面的页面，关闭后页面恢复可用、焦点回到打开它的按钮；1280 / 375 | `dialog-focus-e2e-*.json` |
| `e2e-avatar-menu.mjs` | 左栏头像右键菜单：右键 / Shift+F10 / 手机长按打开，菜单项、Esc 还焦点、复制链接、置顶、隐藏、归档先确认、“编辑助手”里置顶失败写在它自己里面；1280 / 1920 / 375；会改数据，放在最后跑（参数：种子 JSON、输出目录；失败退出码 1） | `avatar-menu-*` 截图与 JSON |
| `e2e-menu-keyboard.mjs` | 用键盘打开输入框的 + 菜单和账户菜单时，焦点在第一项；按 Escape 后回到菜单按钮 | `menu-keyboard-e2e-*.json` |
| `e2e-skill-editor.mjs` | 归档其他技能保留草稿；并发改写后HTTP409、可见错误、本地草稿和远端版本保留；导入切走后新建全空且未落库（`noSeed`、`outOnly`，已登记 `pnpm e2e`；失败退出1） | `skill-editor-*` 截图与 JSON |
| `e2e-chat-lost-response.mjs` | 单聊带附件准入后丢回执、刷新/查回原requestId不新增Task/用户消息，原附件快照保留；未到达后改写仅新消息准入（默认seed，参数seed JSON/out；已登记，失败退出1） | `chat-lost-response-*` 与 JSON |
| `e2e-group-lost-send.mjs` | 群聊未到达改写、已准入丢回执后刷新重放，同requestId返回原taskId；按id集合差核唯一任务与用户消息（默认seed，自建群，已登记；失败退出1） | `group-lost-send-*` 与 JSON |
| `e2e-search-problem.mjs` | 设置 → 连接 → 联网搜索的“上次搜索失败”：拦截 `GET /api/search` 注入失败状态（无真实密钥，只证明渲染） | `search-problem-*` 截图与 JSON |
| `e2e-grant-by-link.mjs` | R2-18 助手详情 → 连接 → 选择框里“粘贴链接或 ID”与“加入列表”：打不开时原因写在输入框下（`aria-describedby` 关联）、输入保留，改动输入后原因消失；打得开时加进列表并勾选、输入清空；保存后授权行写文档名称且是“可读取”（文档没有写入工具）、再打开选择框时这一项也写名称而不是 id；拦截 `/api/connectors` 等接口假装飞书已连接（无真实应用，只证明界面）；1280 / 1920 / 375（参数只有输出目录；失败退出码 1） | `grant-by-link-*` 截图与 JSON |
| `e2e-mail-trigger.mjs` | R2-19 计划表单“新邮件到达时”与等邮件的计划行：文件夹只列已授权的、没有时间预览、编辑页只有“试一下”没有“现在运行一次”、试一下的结果以“（只是试一下，没有运行）”结尾（接口回答在页面里拦截为合成数据，只证明渲染）、改了条件未保存时试一下不可用、没有授权文件夹的助手只写“先在助手详情的“连接”里…”、没有去连接的按钮、撤权暂停的原因写在行内；1280 / 1920 / 375（种子：`seed-mail-trigger.mts`，写入后再启动宿主；参数只有输出目录；默认宿主 4410；失败退出码 1） | `mail-trigger-*` 截图与 `mail-trigger-e2e.json` |
| `e2e-mail-plan-chat.mjs` | R2-19 在聊天里说“…的邮件一到，就整理成纪要”：确认卡写“新邮件到达时 · 文件夹 · 条件”、确认后回执“等邮件：…”且计划已保存、出卡后撤销收件箱授权再确认时卡片失败并写去哪授权；1280 / 375（种子：`seed.mts` + `seed-mail-trigger.mts` 写入同一目录后再启动宿主；参数：`seed.mts` 的 JSON、输出目录；默认宿主 4412；会改数据；失败退出码 1） | `mail-plan-card-*` 截图与 `mail-plan-chat-e2e.json` |
| `e2e-routine-preview.mjs` | 计划表单“接下来三次运行”，输入不完整时不显示 | `routine-preview-*` 截图与 JSON |
| `e2e-memory-when.mjs` | 记忆的“什么时候用”：添加、保存后显示“适用：…”（参数：种子 JSON、输出目录） | `memory-when-*` 截图与 JSON |
| `e2e-shortcuts.mjs` | Design.md 快捷键：⌘B 展开 / 收起助手列表（手机开关抽屉）、⌘K 聚焦搜索、⌘N 新建助手、⌘F 查找、⌘, 设置；输入法组字（`isComposing`、keyCode 229，包括查找框里的 Escape）、Mac 上的 Ctrl+B 和弹窗或菜单打开时、按住不放的重复都不响应；1280 / 1920 / 375，浅色与深色（参数只有输出目录；失败退出码 1） | `shortcuts-*` 截图与 `shortcuts-e2e.json` |
| `e2e-routine-delete.mjs` | 计划行的“删除”：页面内确认写明已运行的结果保留、Escape 只关确认框并把焦点还给“删除”、编辑页的删除打开同一个确认框、删除后计划消失而运行留下；1280 / 1920 / 375；会改数据（使用 `seed.mts` 默认宿主，参数：种子 JSON、输出目录；`DAILYBOT_E2E_COLOR_SCHEME=dark` 走深色；已登记 `pnpm e2e`，失败退出码 1） | `routine-delete-*` 截图与 JSON |
| `e2e-qr-login.mjs` | R2-18 设置 → 应用连接 → 企业微信 → 扫码登录，使用隔离假程序与夹具生成的合成安装包，覆盖先确认、取消零下载、校验安装后自动出码，以及“高级设置与诊断”默认折叠，程序路径和终端验证收在其中且目录只出现一次、二维码与状态行、等待时只有一个“取消”、焦点移到“取消”、手机上取消后焦点回到“扫码登录”、等待时切换表单保留登录、迟到响应不关闭新表单、刷新后重开恢复同一二维码且不重复发起或取消、深色模式二维码白底、桌面写入 `scanned` 后显示已连接且焦点回到该行；375 / 1920 / 1280 与深色 1280（参数：输出目录、`connector-state/wecom` 根目录、假程序路径；脚本在当前凭据代次的 `auth/scanned` 写入模拟扫码标记；会改数据，放在 e2e-ia、e2e-sweep 之后；失败退出码 1） | `qr-login-*` 截图与 `qr-login-e2e.json` |
| `e2e-edit-before-send.mjs` | R4-09 确认卡上先改再发：只用键盘编辑、超过上限禁用、取消修改还焦点、输入法组字时的 Escape 不结束编辑、被拒时保留改动、发送后逐行对比与焦点；1280 / 1920 / 375 浅色与 1280 深色；最后核对假服务收到的正文全是改后的文字（宿主：`connector-edit-host.mts <临时目录>`，默认端口 4409，它把种子写到 `<临时目录>/seed.json`；参数：该 seed.json、输出目录；会改数据；失败退出码 1） | `edit-*` 截图与 `edit-before-send-e2e.json` |
| `e2e-routine-run-now.mjs` | 计划“现在运行一次”：计划页按钮、聊天里“手动运行 · 计划名”、下次时间不变（参数：种子 JSON、输出目录） | `run-now-*` 截图与 JSON |
| `shots-command-card.mts` | 聊天命令卡分别套用某个 git 版本与工作区的样式表截图（`node --import tsx`，参数：git 版本、输出目录；不需要宿主） | `command-card-*` 截图与字号 JSON |
| `shots-result-actions.mjs` | 方向 C 第三步“成果卡动作收敛”方向稿截图：现在与三个方案、菜单展开、对照板浅色与深色（不需要宿主） | `outputs/result-actions-20261022/` |
| `style-dump.mjs` | 13 种状态（聊天、成果、助手详情的浅色与深色，资料、成果面板、设置两页，手机三页）每个可见元素的计算样式，减少动态效果下取，样式整理前后各跑一次比对（参数：种子 JSON、输出文件） | 传入的输出文件 |
| `shots.mjs` | issue #4 方向稿截图（不需要宿主） | `outputs/directions/` |
| `shots-presence.mjs` | 方向 C 第二步（在场感）方向稿截图：三个方案、1280 / 375 / 1920、悬停、减少动态效果、状态对照板（不需要宿主） | `outputs/presence-20261021/` |
| `shots-connect.mjs` | #27 连接工作应用方向稿截图（`docs/design/directions/connect.html`）：方向 A 任务里的连接卡各状态、方向 B 设置里的向导，1280 / 375 / 1920，检查无横向溢出（不需要宿主；参数只有输出目录，默认 `outputs/connect-directions-20261024/`） | `a-*`、`b-*` 截图 |
| `shots-palette.mjs` | 配色方向稿（`docs/design/directions/palette.html`）截图：现状与 A / B / C 三个方案，各有聊天与“色板 + 对比度 + 控件”两页，浅色与深色（不需要宿主；参数只有输出目录） | `outputs/palette-20261021/` |
| `e2e-pending-disconnect.mjs` | 2026-10-27 review #79：断开未完成的连接（种子：`seed-pending-disconnect.mts <空目录>`，写入后再启动宿主；它把凭据文件写坏，启动恢复删不掉密钥）。设置 → 应用连接写“断开未完成，请重试断开”并有“断开”，助手详情 → 连接显示同一状态；通过唯一的“应用连接”入口实走返回设置的路径，核对“断开”可达，1280 / 1920 / 375 无横向滚动（参数只有输出目录；不改数据；失败退出码 1） | `pending-disconnect-*` 截图与 `pending-disconnect-e2e.json` |
| `shots-tokens.mjs` | 设计 token 证据：隔离宿主上的聊天、助手详情、设置在 1280 / 1920 / 375 的浅色与深色截图，以及 Mac 客户端三个本地页（`desktop/electron/ui`，直接从文件系统打开）的浅色与深色；改 token 前后各跑一次比对（参数只有输出目录） | `app-*`、`shell-*` 截图与 `tokens-shots.json` |

在同一个宿主上连续跑多个脚本时：`e2e-select` 和 `e2e-inbox-detail` 会核对种子刚写入时的资料数量，要放在会添加资料的脚本之前，或者单独起一个宿主跑；`e2e-presence` 要用 `slow-host.mts` 起的慢速宿主，普通宿主上任务结束得太快，没法停止其中一个。

`e2e-sweep.mjs` 默认连 4391，设 `DAILYBOT_E2E_BASE` 可改宿主（几个代理并行时各用自己的端口）；默认浅色；设 `DAILYBOT_E2E_COLOR_SCHEME=dark` 用深色再走一遍（截图供人工查看，门槛仍是浅色那次）。

每个场景脚本第 1 个参数是 seed 打印的 JSON，第 2 个参数是输出目录；`e2e-ia.mjs` 和 `e2e-sweep.mjs` 是界面改动的提交前检查（AGENTS.md「提交前检查」第 6 条），`e2e-ia.mjs` 只收输出目录，任一规则不满足退出码为 1。文件名里的日期是写死的（当晚的证据名），复跑会覆盖同名文件。

## 成果工作区补全（2026-10-20）

`scripts/e2e/e2e-results-workspace.mjs` 自建临时宿主与数据，不依赖上述 seed 或端口。
先 `pnpm build`，再按 [runbook 的 pw-local 命令](../../docs/operations/runbook.md#成果选择与导出2026-10-21) 运行。
使用 Playwright 管理的隔离 Chromium；不设置 `DAILYBOT_E2E_CHROME`，不使用日常 Chrome 的可执行文件或登录资料。
覆盖手动保存、取消、候选确认、版本对比、HTML 下载、手机布局、焦点、延迟请求、跨助手修改及 SIGKILL 后取消状态。

## #23 群聊可靠性回归

`e2e-group-reliability.mjs <输出目录>` 只在临时数据目录、Faux 宿主上运行，使用已有 Playwright managed Chromium。
设置 `DAILYBOT_E2E_BASE`、`DAILYBOT_E2E_DATA_DIR`（宿主的临时目录）和 `DAILYBOT_E2E_PLAYWRIGHT`（用 `pw-local module-path` 取得）。
脚本自行创建合成助手和群；1280 / 375 两种宽度覆盖点名草稿跨群与刷新、提交后丢响应、401 后原请求回放、成员移出后核对、前缀与同名编辑。
调用账本以只读 SQLite 检查；失败退出 1。引用通过真实键盘聚焦和 Enter 激活，不代表手机触控命中范围已验证。

## #7 已保存计数与手机首屏（2026-10-23）

先 pnpm build，使用现有依赖与 managed Chromium。results-saved-host.mts 只在 /tmp/dailybot-results-saved-* 创建合成数据，使用4个随机端口。
在一个终端启动宿主，另一个终端使用它输出的 manifest：

```sh
RESULTS_E2E_DIR=$(mktemp -d)
node --import tsx scripts/e2e/results-saved-host.mts "$RESULTS_E2E_DIR/manifest.json"
# 在另一个终端，使用相同的 RESULTS_E2E_DIR：
export DAILYBOT_E2E_PLAYWRIGHT=$(~/.local/bin/pw-local --project "$PWD" module-path)
~/.local/bin/pw-local --project "$PWD" node scripts/e2e/e2e-results-saved.mjs "$RESULTS_E2E_DIR/manifest.json" "$RESULTS_E2E_DIR/evidence"
```

每次从全新宿主重跑，避免保存/取消用例污染计数；结束后停止自己启动的宿主。
覆盖0保存与候选找回、55新候选不挤旧保存、两区搜索/助手/上海日期、计划未读、保存/取消/恢复/刷新，桌面与375尺寸。
脚本任一断言失败退出1；页面错误与横向溢出也会失败。原有 e2e-results-workspace.mjs 继续覆盖版本、导出及SIGKILL恢复。


## 未结 issue 补充回归（2026-10-23）

以下三个脚本均在构建后自建临时 Faux 宿主，随机端口、managed Chromium 和全新上下文，不使用正式数据或真实模型：

- `e2e-rich-copy.mjs <输出目录>`：成果按钮实际写剪贴板，读取刚写的合成内容，再用键盘粘入富文本区域，检查标题、表格、来源、待核、逐字原文及 HTML 转义。
- `e2e-group-reference.mjs <输出目录>`：1280 / 1920 / 375，前序停止无回复与前序成功有回复各一例，后继执行、参考说明、刷新一致性、溢出和页面错误。
- `e2e-assistant-scale.mjs <输出目录>`：1 / 10 / 30 个助手（含 Daily），1280 / 1920 / 375，浅深色；搜索、同名区分、滚动定位、长名可读与正确聊天共 18 组。P0 补充：真实宿主合成失败任务与待确认卡片，列表可见失败与待处理、读屏名含身份与计数、不增加嵌套入口、键盘 Tab/Enter 选择同名助手、拒绝卡片后 SSE 清除待处理计数。任务在调度前同步结束，模型请求数为 0；可用 `pnpm e2e e2e-assistant-scale.mjs --keep` 统一运行。

运行前用 `pw-local --project "$PWD" info` 检查既有环境；设置
`DAILYBOT_E2E_PLAYWRIGHT=$(pw-local --project "$PWD" module-path)`，再用
`pw-local --project "$PWD" node scripts/e2e/<脚本> /tmp/<独立输出目录>`。
这证明隔离浏览器行为，不代表原生办公软件、实体设备或最终审美验收。


## workspace-next 布局验收

使用上文隔离 runner 与 `pw-local` 提供的受管 Chromium；不接触生产数据或日常浏览器资料。

- `e2e-workspace-layout.mjs`：三宽设置、输入框末行、手机抽屉和授权等待 / 读取失败投影。
- `e2e-workspace-models.mjs`：真实模型连接 HTTP / 持久化，验证 Provider 为本地合成服务，不调用真实模型。
  同时检查密钥表单的 1280 / 1920 / 375 浅深色、44px 点击区、主题底色、纵向排列、无溢出及失败保留输入。
- `e2e-workspace-return.mjs`：真实已存卡片 / 失败任务，合成 unread / Inbox 响应覆盖延迟、第二批到达、已读过滤与折叠/焦点。
- `e2e-return-inbox.mjs`：真实持久计划通知、真实 Inbox/seen 路由；只延迟回包，验证新旧混排、跨助手、失败跳转和清零后目标保留。
- `e2e-workspace-controls.mjs`：共享 CSS 控件夹具，三宽、双主题、四状态；不是业务执行证据。
- `e2e-workspace-visual.mjs`：冻结源码作为参考，首屏 / 模型标题动作几何与文字范围误差不超过 1 CSS px。
- `e2e-workspace-native.mjs`：另设 `DAILYBOT_E2E_ELECTRON` 为项目锁定版本的已校验二进制；
  仅渲染器、临时 profile，不安装、不启动生产客户端主进程或更新服务；报告保留真实 Retina DPR。

配对 PNG、测量 JSON 与归因记录一同复核，不能用总体相似度掩盖单个控件偏移。


`e2e-memory-retry.mjs`：真实宿主保存后丢浏览器回执、共用/助手重试、部分导入、慢/失败刷新、满额确认；
1280/1920/375，纯合成资料。只跑容量边界可设`DAILYBOT_E2E_MEMORY_CAPACITY_ONLY=1`，不得使用用户目录。

## Page与持续工作回归维护（2026-11-13）

群成果、群改稿与persistent-chain按现行Page/Stage交互验收；上表历史说明保留当时上下文，以本节为准。
不等待旧deliverable-card、修订chip或已移除菜单。保存、改稿、收录和取消由真实UI发起，
HTTP只准备合成任务和读回事实；持续工作末尾另以一次HTTP/Faux运行核技能与来源冻结。
技能保存不等于启用，计划草稿不等于持久计划，Page发布不等于收藏，取消收藏不删除正文。
三宽维持1280×800、1920×1080、375×812；persistent-chain维持其原三宽高度。
[本轮验收](../../docs/operations/2026-11-13-page-flow-e2e-acceptance.md)。

完整批跑有额外边界：`e2e-connect-dialog-state`现有ego/CDP夹具、native的Electron二进制须另行核验；
需要保留系统剪贴板时排除avatar-menu、message-actions、digest。不能把本节三专项通过称为`--all`全部通过。

## 目标负责人名称布局（2026-11-13）

`e2e-goal-owner-layout.mjs`使用noSeed加`seed-goal-owner-layout.mts`，参数为种子JSON与输出目录。
真实临时Faux宿主覆盖三宽完整中文/连续英文名称、唯一短动作与Enter/Space正确助手导航，共36场景。
输出`goal-owner-layout-e2e.json`及整屏截图；不调用真实模型，不修改目标或计划协议。

## 群聊迟到读取（2026-11-13）

`e2e-group-read`用真实临时Faux宿主，重放已读HTTP响应的延迟，核新消息不回退、附件消费后不复活、旧错误不串聊天。
`e2e-group-read-ui`标明mockApi，单独核Page回调、卸载/重开、StrictMode首次effect和发送finally；不能替代真实HTTP证据。
[验收](../../docs/operations/2026-11-13-group-read-acceptance.md)。

`e2e-group-attachment-ack` 使用 outOnly/noSeed 隔离宿主；16 个生产构建/真实 HTTP 场景核对
已消费附件、后来新文件、AB/ABA 草稿、双标签页持久草稿和 W1/W2 未知回执。
延迟真实回包或明确注入 503/网络断开，不伪造写入成功；只读404来自实际 API。

## 2026-11-13 纵向工作与成果读态

- `pnpm e2e e2e-goal-journey.mjs --keep`：自建临时宿主，三期资料/成果、同一期修订、真实工具503与原卡回答恢复。
  用 `DAILYBOT_GOAL_JOURNEY_PORT` 指定自有空闲端口（自建宿主不使用外层端口）；16次为本地 Faux 工具路径，不代表真实账号或付费调用。
- `pnpm e2e e2e-goal-pending-ui.mjs --keep`：自建 StrictMode 夹具，6项待回答/原taskId/失败运行状态/读取恢复/焦点，输出三宽截图。
- `pnpm e2e e2e-results-read.mjs --keep`：`seed-results-read.mts` 的临时合成数据，24项首次读取、失败、完整旧快照、筛选与晚回应、局部恢复。
  浏览器写请求与模型调用均为0；只用原“刷新成果”，与 `e2e-error-host.mjs` 24项联合验证。

这些专项均遵守上方 managed Chromium / pw-local 前提；375截图仅为浏览器视口。


## 助手详情读取状态（2026-11-13）

`pnpm e2e e2e-botdetails-read.mjs e2e-botdetails-read-ui.mjs --keep`：构建当前树后用默认生产dist后端，
两条recipe均为`noSeed: true, seeds: ['seed-botdetails-read.mts']`，不要设selfHosted跳过后端。
前者19场景为实际产品HTTP/UI和明确故障GET；后者额外Vite真实StrictMode组件+隔离真实HTTP，受控事件单列。
覆盖首次失败/200恢复、同助手旧快照、AB/ABA、操作/能力错误保持、记忆已保存/未知回执与实际SSE30秒轮询下5秒更新。
只用临时Faux、managed Chromium，modelRequests/liveRequests0；不访问用户宿主/真实账号，不重复POST代替读取。
[证据与限制](../../docs/operations/2026-11-13-botdetails-read-acceptance.md)，最新主干组合结果由协调者另填。

## 计划结果读取（2026-11-13）

`pnpm e2e e2e-inbox-read.mjs --keep`采用selfHosted/noSeed/outOnly；脚本自建临时数据及随机loopback宿主。
21项核初读未知、局部失败/旧完整快照、较晚GET无效、现刷新读取两域及原任务定位。
5条Task仅为通过产品服务创建并收尾的读取夹具，dispatcher已关闭、模型0，不当作真实模型交付或持续调度证据。

## Page、技能和资料草稿验收维护（2026-11-13）

在已构建的当前树上用明确清单运行：

```sh
pnpm e2e e2e-results.mjs e2e-skills.mjs e2e-skill-draft.mjs e2e-library-draft.mjs --keep
```

results 按真实 UI 保存后再以 PageStage/原 composer 的 pageReference 修订同 root v2，65 项覆盖三宽和 HTTP 搜索。
三份技能/资料草稿脚本把记录字段变成 HTTP 状态、全文/版本、唯一对象和保存不等于启用的硬断言；
skills 动态等原 actualTask succeeded，不能只等准入即退出。失败非零、finally 留报告并收自有浏览器。
Node 产品访问只有 GET；额外 SQLite 核验在自有宿主停止后只读打开，不通过 Node 写入替代 UI 保存。
保留原截图尺寸，不把技能草稿原桌面截图补称三宽。
[证据与范围](../../docs/operations/2026-11-13-e2e-maintenance-acceptance.md)分开记录旧红灯、真实 UI 正例与纯合成失败传播。
此四项不是 `--all`；50 项明确清单、可选隔离 Electron renderer 和最后 fullcheck 由协调者另记。

### 2026-11-13 长时与最终组合证据

[四小时与UI30分钟记录](../../docs/operations/2026-11-13-nightly-endurance-acceptance.md)分开验收：旧76d四小时要求原runner＋停止后RO sidecar双门槛；main109真实30分钟要求1手动＋3天然10min、中点正常重启及停止后独审。
PR110的显式50清单全部退出0，完整check302/3364；不等同pnpm e2e --all，也不替代真实模型/业务/手机/睡眠验收。
outputs/nightly-20261113的四份.mjs是逐字审计来源，不登记recipe、不安装常驻任务、不直接对当前宿主或用户目录运行。
