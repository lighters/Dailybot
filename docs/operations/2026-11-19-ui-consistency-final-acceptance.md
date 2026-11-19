# Dailybot 三阶段界面统一验收

2026-11-19，基线 `26e797b9`。视觉依据为 [Owner 确认的设置稿](../design/2026-11-04-visual-quality-baseline-design.md)和[入口清单](../../Design.md#入口清单)。本次补齐权限、技能、助手详情，并复验此前的业务入口。提交前用隔离副本核验了三阶段改动和验收材料。

## 三个阶段的结果

| 阶段 | 已实现 | 交互证据 |
|---|---|---|
| 一 · 通用、通知、更新 | 三个分区使用同一组标题、说明、行控件、普通与主要按钮。手机长说明换行，忙碌动作防重复提交。 | [三宽及配对、通知失败重试、桌面协议验收](2026-11-19-settings-phase1-acceptance.md) |
| 二 · Page 与记忆 | 单聊和群聊卡、阅读、历史与两种导出使用同一版本的事实。旧数据按可证实的字段展示。助手与共用记忆统一正文、适用条件、版本和保存，并分别提交到原作用域。 | [同内容七类 Page 样例与真实下载](2026-11-19-page-facts-acceptance.md) · [两类记忆保存、取消、并发和重开](2026-11-19-memory-editor-acceptance.md) |
| 三 · 设置与助手详情 | 模型服务、应用连接、权限、技能共用设置行和操作。助手详情的导航与动作行复用标题和说明，网页、计划与技能使用同一受控 SDK 开关。 | [模型选择、连接与重试](2026-11-19-model-settings-phase3-acceptance.md) · [应用连接、失败重试与断开](2026-11-19-connector-settings-phase3-acceptance.md) · [本轮实际读回](../../outputs/ui-consistency-final-20261119/after/results.json) |

## 本次新增的交互验收

| 实际入口与场景 | 观察到的结果 |
|---|---|
| 设置 → 权限 → 撤销仓库授权 | 首次打开确认框焦点在“取消”，取消发出 0 次写入。确认时发出 1 次 PUT、返回 200，只移除目标仓库；读回仍保留另一仓库，焦点移到相邻撤销按钮。最后一行移除时可以聚焦本组标题。 |
| 设置 → 技能 | 取消后读回仍是第 1 版，保存后读回第 2 版及新正文。归档另一项保留本地草稿；异端先改后，本地保存返回 409，冲突显示在对应编辑器，远端正文和本地草稿各自保留。另验 SKILL.md 预填、保存和恢复历史版本。 |
| 助手详情 → 能力与技能 | 空格可启停网页能力和技能，重进后读回当前开关；另一位助手的授权完整。另一个客户端修改启用列表后，旧开关提交得到 409，读回显示实际状态，错误仍可见；从新状态再点一次保存成功。 |
| 助手详情 → 连接 | 7 个应用行里，原有 5 个同目的地链接合为标题旁 1 个“应用连接”。连接失效时按令牌或扫码给出操作指引。键盘展开飞书资源选择器，焦点进入具名控件组；取消不产生写入，重开读到原授权；成功保存或取消后焦点回到同一行的资源选择按钮。 |
| 助手详情 → 连接 → 应用连接 | 打开设置时焦点在“应用连接”标题；Escape 后回到原链接。断开未完成的合成记录在两个入口显示同一状态，从助手详情走到设置后，“断开”仍可用。 |

文件上传使用系统文件选择器，交办选项使用复选框，技能历史保留原生展开行为。设置目录和子页跳转使用链接或整行导航按钮，保留其键盘、返回与链接语义。新的设置动作由 `SettingsButton` 转发给 SDK。`check-rules.ts` 对新增或修改的行检查原生 `button` 上直接使用的 `settings-button` 类，并从当前字体变量表读取字号，检查设置行和助手详情行重复写入的同值像素字号。

## 同内容、同状态的整屏对照

隔离宿主每次从同一份合成资料开始。桌面浅色为 1280 × 900、1920 × 1080，手机视口为 375 × 900。另在 1280 × 900 检查深色和一套自定义配色。下表每格均按改前、改后顺序。包含三宽及两种主题的原图和尺寸记录见[改前目录](../../outputs/ui-consistency-final-20261119/before)与[改后目录](../../outputs/ui-consistency-final-20261119/after)。

| 视图 | 375 | 1280 | 1920 |
|---|---|---|---|
| 权限 | [前](../../outputs/ui-consistency-final-20261119/before/permissions-light-375.png) · [后](../../outputs/ui-consistency-final-20261119/after/permissions-light-375.png) | [前](../../outputs/ui-consistency-final-20261119/before/permissions-light-1280.png) · [后](../../outputs/ui-consistency-final-20261119/after/permissions-light-1280.png) | [前](../../outputs/ui-consistency-final-20261119/before/permissions-light-1920.png) · [后](../../outputs/ui-consistency-final-20261119/after/permissions-light-1920.png) |
| 技能库 | [前](../../outputs/ui-consistency-final-20261119/before/skills-light-375.png) · [后](../../outputs/ui-consistency-final-20261119/after/skills-light-375.png) | [前](../../outputs/ui-consistency-final-20261119/before/skills-light-1280.png) · [后](../../outputs/ui-consistency-final-20261119/after/skills-light-1280.png) | [前](../../outputs/ui-consistency-final-20261119/before/skills-light-1920.png) · [后](../../outputs/ui-consistency-final-20261119/after/skills-light-1920.png) |
| 技能编辑 | [前](../../outputs/ui-consistency-final-20261119/before/skill-editor-light-375.png) · [后](../../outputs/ui-consistency-final-20261119/after/skill-editor-light-375.png) | [前](../../outputs/ui-consistency-final-20261119/before/skill-editor-light-1280.png) · [后](../../outputs/ui-consistency-final-20261119/after/skill-editor-light-1280.png) | [前](../../outputs/ui-consistency-final-20261119/before/skill-editor-light-1920.png) · [后](../../outputs/ui-consistency-final-20261119/after/skill-editor-light-1920.png) |
| 助手详情首页 | [前](../../outputs/ui-consistency-final-20261119/before/assistant-light-375.png) · [后](../../outputs/ui-consistency-final-20261119/after/assistant-light-375.png) | [前](../../outputs/ui-consistency-final-20261119/before/assistant-light-1280.png) · [后](../../outputs/ui-consistency-final-20261119/after/assistant-light-1280.png) | [前](../../outputs/ui-consistency-final-20261119/before/assistant-light-1920.png) · [后](../../outputs/ui-consistency-final-20261119/after/assistant-light-1920.png) |
| 可用能力 | [前](../../outputs/ui-consistency-final-20261119/before/capabilities-light-375.png) · [后](../../outputs/ui-consistency-final-20261119/after/capabilities-light-375.png) | [前](../../outputs/ui-consistency-final-20261119/before/capabilities-light-1280.png) · [后](../../outputs/ui-consistency-final-20261119/after/capabilities-light-1280.png) | [前](../../outputs/ui-consistency-final-20261119/before/capabilities-light-1920.png) · [后](../../outputs/ui-consistency-final-20261119/after/capabilities-light-1920.png) |
| 助手技能 | [前](../../outputs/ui-consistency-final-20261119/before/assistant-skills-light-375.png) · [后](../../outputs/ui-consistency-final-20261119/after/assistant-skills-light-375.png) | [前](../../outputs/ui-consistency-final-20261119/before/assistant-skills-light-1280.png) · [后](../../outputs/ui-consistency-final-20261119/after/assistant-skills-light-1280.png) | [前](../../outputs/ui-consistency-final-20261119/before/assistant-skills-light-1920.png) · [后](../../outputs/ui-consistency-final-20261119/after/assistant-skills-light-1920.png) |
| 助手连接 | [前](../../outputs/ui-consistency-final-20261119/before/assistant-connections-light-375.png) · [后](../../outputs/ui-consistency-final-20261119/after/assistant-connections-light-375.png) | [前](../../outputs/ui-consistency-final-20261119/before/assistant-connections-light-1280.png) · [后](../../outputs/ui-consistency-final-20261119/after/assistant-connections-light-1280.png) | [前](../../outputs/ui-consistency-final-20261119/before/assistant-connections-light-1920.png) · [后](../../outputs/ui-consistency-final-20261119/after/assistant-connections-light-1920.png) |

- **是否有重复入口？** 助手“连接”子页有一个“应用连接”前往设置。GitHub 的“选择仓库”和飞书的“选择群或文档”分别操作各自授权。权限页各行的“撤销”分别作用于读屏名中的具体助手及资源。
- **名称与目的地是否一致？** “连接”“技能”“可用能力”各自打开同名子页。“应用连接”打开同名设置分区。手机从“返回设置目录”切换分区。
- **同一屏有几套面板或按钮？** 设置用一个对话框，助手详情用一个侧栏；资源选择器在应用行内展开。375 宽度技能编辑器的正文、交办选项、取消和保存完整可辨，权限短按钮与对应授权同排。7 个视图 × 5 种尺寸和主题共 35 张最终截图，页面及面板的横向溢出均为 0，脚本错误 0。[深色连接](../../outputs/ui-consistency-final-20261119/after/assistant-connections-dark-1280.png) · [自定义配色的技能编辑器](../../outputs/ui-consistency-final-20261119/after/skill-editor-custom-1280.png)

## 工程回归与独立审阅

- 完整 `pnpm check` 在两份源码上均通过，覆盖代码规则、TypeScript、全量 Vitest、服务端、Web 和 Electron 构建。原工作区通过 311 个测试文件、3491 项；仅含三阶段提交内容的隔离副本通过 311 个文件、3488 项。两者相差的 3 项属于原工作区的桌面菜单测试。
- 22 个不同的隔离浏览器场景全部通过，包括 IA、sweep、权限、技能创建/冲突/历史/导入、助手详情、按链接授权、断开未完成、目标长名称、计划删除、归档与撤回、设置、Page、记忆、模型服务和扫码。可通过 `pnpm e2e e2e-permissions.mjs e2e-skills.mjs e2e-skill-editor.mjs e2e-grant-by-link.mjs e2e-pending-disconnect.mjs` 复跑本次核心场景。
- 各批验收曾记载工作台原型第 66 行超长。提交前已在原工作区拆行，核对了许可证注释与原 HTML 的字节一致。整个原型仍单独留在原工作区。
- 独立只读审阅按入口清单和三问复核最终工作副本与截图。审阅发现的目标运行摘要长名称换行、连接子页名称、重复设置入口及资源选择器焦点均已修正和复验。对应专项保留成功保存、取消后的实际焦点断言。
- 隔离 Chromium 配合本地宿主与合成上游。飞书资源目录为测试响应，取消后的授权从实际宿主读取。手机证据来自浏览器视口。模型使用 Faux；阶段一的桌面更新验证到协议边界。

## 与远端 main 合并后的复验

在独立工作树合并 `b5de5423` 和 `68a96cce`。设置页复用同一套按钮和状态提示，保留企业微信安装确认、安装中关闭与重开，以及远端的模型准入规则。三个静态渲染断言改为核对状态文字和自动焦点，允许 SDK 添加 HTML 属性。

- `pnpm check --base b5de5423` 通过，包括规则、类型、312 个测试文件的 3525 项测试，以及服务端、Web 和 Electron 构建。
- `e2e-ia.mjs` 在 375、1280、1920 三宽均通过。`e2e-sweep.mjs` 的 72 个布局状态全部通过，三个视口记录的浏览器错误均为 0。
- `e2e-qr-login.mjs` 在合成安装包和扫码宿主上通过 85 项检查。取消安装产生 0 次下载，确认后只下载 1 次，安装中关闭再打开能恢复进度；路径错误后可在原表单更正并重试。
- 主审和独立审阅均逐张查看了 375、1280、1920 宽度的安装弹窗。应用行只有一个扫码入口；“取消”回到发起按钮，“安装并继续”接续二维码；三宽使用同一确认框和设置按钮，初始焦点均在“取消”。独立复审通过。
