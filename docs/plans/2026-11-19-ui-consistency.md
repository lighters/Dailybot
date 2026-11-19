# Dailybot 界面复用盘点与分阶段统一方案

2026-11-19。三阶段已在工作副本实现。分项验收及三宽截图见文末。下表保留改动前的盘点，基于 Dailybot 当时的工作副本，Web 源码基线为 `26e797b9`，对照 Linger 的 `71b42436`。范围覆盖生产 Web、与 Electron 本地页共用的变量，以及相关测试。实施沿用已确认的[设置视觉基准](../design/2026-11-04-visual-quality-baseline-design.md)和[聊天 / Page 方向](../design/directions/conversation-next.html)。

## 两个仓库把规则放在哪里

| 层次 | Linger | Dailybot 当前实现 |
|---|---|---|
| 主题 | [Town 基础变量与产品语义](https://github.com/simplexai-labs/linger/blob/71b42436/apps/web/src/app/visual-theme.css)供控件和业务区取用 | [styles.css](../../web/src/styles.css) 定义基础值、字号、控件及会话等变量，也把 SDK 变量映射到产品主题。[桌面同步脚本](../../scripts/sync-tokens.ts)和[测试](../../tests/design-tokens.test.ts)约束跨端副本及设计系统 JSON 的对应项。 |
| 控件 | [Button](https://github.com/simplexai-labs/linger/blob/71b42436/apps/web/src/components/ui/button.tsx) 集中定义用途、尺寸、加载态、焦点和禁用行为。[SettingsGroup / Row](https://github.com/simplexai-labs/linger/blob/71b42436/apps/web/src/components/ui/settings-group.tsx) 定义标签、说明、行间距和动作位置。 | [SettingsButton](../../web/src/SettingsButton.tsx) 转发 SDK props 并合并设置按钮类。部分页面仍自己拼行、按钮和说明的 DOM。 |
| 业务视图 | [Wiki](https://github.com/simplexai-labs/linger/blob/71b42436/apps/web/src/features/wiki/wiki-preview-page.tsx) 和[会议阅读页](https://github.com/simplexai-labs/linger/blob/71b42436/apps/web/src/features/memory/meeting-reader.tsx) 复用只读文档加载器，各自保留业务上下文。 | 单聊和群聊都调用 PageCard、PageStage。聊天、阅读和导出共享 MessageContent。成果状态、记忆编辑表单仍有各自的实现。 |

## 实施前的 Dailybot 覆盖情况

| 对象 | 已共用 | 仍由调用方决定 |
|---|---|---|
| 设计变量 | 默认浅色块 96 个变量，其中 16 个为 `--ui-*`。深色覆盖其中 35 个。三个桌面本地 HTML 接入同步副本。Web 的六套内置配色以及自定义配色由[配色模块](../../web/src/theme-palettes.ts)管理。 | 五份生产 CSS 的变量定义区之外，直接写 `font-size: Npx` 共 183 处。styles.css 131、details.css 30、pairing.css 12、page.css 9、appearance.css 1。例如 [details.css](../../web/src/details.css) 的节标题用了 17px，辅助文字用了 12px，项目已经有这两个字号的语义变量。先迁移同职责同值的声明；预览图内部尺寸、文档版心等独立判断。 |
| ui-sdk | 安装的 core/react 均为 0.1.0-beta.1。生产 TSX 中 4 个文件直接引入 9 个组件子入口。外观设置用 Field、Input、FileInput、Textarea、SegmentedControl、Toggle，通用设置用 Switch，模型面板用 Select，SettingsButton 用 Button。[外观](../../web/src/AppearanceSettings.tsx) · [通用](../../web/src/GeneralSettings.tsx) · [模型](../../web/src/ModelPanel.tsx) | 6 个文件共有 26 处 SettingsButton 调用；另有 11 个文件的 54 处原生 button 直接写了 `settings-button` 类。全站 53 个文件有 256 处原生 button，含以上 54 处；5 个文件有 9 处原生 select。另有 5 处手写 `role="switch"`。优先处理相同职责的设置动作、开关。保留有明确键盘、移动端或复合控件理由的实现。 |
| 设置行与浮层 | 通用、通知、更新、搜索沿用同一套设置行 CSS。7 个视图文件共用 [useModal](../../web/src/modal.ts)，7 个共用 [useDismiss](../../web/src/popover.ts)。 | 设置组、行文字和控件区仍多处手拼，实际 DOM 和无障碍关联由各页负责。[通用设置](../../web/src/GeneralSettings.tsx) · [更新设置](../../web/src/UpdatesSettings.tsx) · [搜索设置](../../web/src/SearchSettings.tsx) |
| 聊天与成果 | 单聊、群聊复用 PageCard、PageStage、ProposalCard、QuestionCard、AttachmentChips。MessageContent 在 6 个文件有 10 处调用，覆盖聊天、交办、卡片、阅读及 HTML 输出。[正文渲染](../../web/src/MessageContent.tsx) · [HTML 输出](../../web/src/ResultDocument.tsx) | [PageCard](../../web/src/PageCard.tsx)从卡片数据取模拟、截断标记，[PageStage](../../web/src/PageStage.tsx)使用详情数据，[ResultHistory](../../web/src/ResultHistory.tsx)还参考历史任务。版本及提示文字也分处拼装。旧记录与新 Page 的可用证据不同。 |
| 记忆 | [助手记忆](../../web/src/MemorySection.tsx)和[全局记忆](../../web/src/MemorySettings.tsx)共用 WhenField，两端均保存打开编辑器时的版本以检测冲突。 | 正文编辑、按钮、适用条件和版本的排列分开实现。两处保存动作分别显示“保存 · v…”和“保存 · 第…版”。适合复用字段和版本表达；全局记忆的导入、作用范围以及各自的提交和冲突处理留在拥有数据的视图。 |

计数以 68 个生产 TSX 为范围，用 TypeScript AST 计 JSX 开始标签和自闭合标签各一次，按文件去重；设置外观按钮筛选原生 button 的 className 源文本含 `settings-button` 的调用点。CSS 计数去掉注释和 styles.css 的变量定义区。一个循环模板只计一次。设计文档组件、测试夹具和浏览器运行时生成的节点均不在调用点分母内。

## 分阶段实施与验收

| 阶段 | 建议改动 | 验收条件 |
|---|---|---|
| 1　设置页试点 | 从通用、通知、更新三个页面提取共用的设置组与设置行。沿用现有 SettingsButton，统一主要、普通、危险动作以及已有的忙碌/禁用反馈。按职责把这三页匹配的字号换成现有变量。 | 同内容的行标题、说明和动作在 1280 / 1920 / 375 宽度对齐。窄屏长说明可换行，焦点可见，有标签的开关可用键盘操作；正在执行的同一动作不会因重复点击再次提交。试点中同职责的普通设置按钮都走同一入口。 |
| 2　统一同一份数据在不同入口的表达 | 先把成果版本、模拟和截断整理为共用的只读展示逻辑，接入聊天卡、阅读页与历史页，核对已有 HTML 导出所需的事实。再把记忆正文、适用条件和版本提示复用到两种编辑器中。提交、重试、权限、草稿归属仍由原视图负责。 | 对同一份样例从单聊、群聊、阅读、历史和导出比对。覆盖真实、模拟、截断及缺旧字段记录，各处对已知事实表述相符，来源不足时保留未知。两种记忆的保存、取消和并发编辑仍按各自业务合同工作。 |
| 3　逐面扩展与防回退 | 按同职责逐批迁移模型、连接器、权限、技能和助手详情。将新写 `settings-button` 的原生普通按钮、已存在字号变量却在设置行里重写的情况纳入增量检查。键盘菜单、复合卡片、手机原生选择器按实际行为分别验收。 | 每批列出迁移范围、保留原生的原因和对照图。浅色、深色和一套自定义配色都能读清状态、识别焦点。改动通过仓库的 IA / sweep、三宽人工审图和独立只读审阅。 |

建议第一批只涉及设置行、设置按钮及对应字号。Page 的状态投影单独交付，保证其验收能清楚区分视觉变化和事实判断变化。各阶段按原设计维护唯一入口、单面板和返回路径。

第一阶段已在工作副本完成，三宽截图、交互与独审详见[设置页验收记录](../operations/2026-11-19-settings-phase1-acceptance.md)。第二阶段的 Page 部分见[五入口验收](../operations/2026-11-19-page-facts-acceptance.md)。两种记忆的正文、适用条件、操作和版本现已共用 [MemoryEditor](../../web/src/MemoryEditor.tsx)，结果见[双会话与三宽验收](../operations/2026-11-19-memory-editor-acceptance.md)。第三阶段已完成首批[模型服务设置页与交互验收](../operations/2026-11-19-model-settings-phase3-acceptance.md)。第三阶段第二批覆盖[应用连接的列表与行内详情](../operations/2026-11-19-connector-settings-phase3-acceptance.md)。权限、技能和助手详情已统一，另有两条增量检查约束设置按钮和行内字号。[三阶段总验收及三宽对照](../operations/2026-11-19-ui-consistency-final-acceptance.md)。

## 盘点时的验证

在当前工作副本运行了 design-tokens、ui-sdk-settings、eager-styles、theme-palettes、navigation、page-components、page-group-ui、result-history、result-version-labels 九组测试，112 项通过。此次为源码盘点与方案；三宽渲染、真实键盘操作和完整 E2E 属于实施验收。
