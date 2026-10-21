Dailybot 是对标 Grok Bot 的个人工作助手：用自然语言创建助手、交办工作、安排计划，在电脑和手机看同一份状态。界面的目标是“更 Apple”——对照 Apple Human Interface Guidelines（macOS 与 iOS），让助手承担得越多、界面问得越少。本手册是写给消费方（代码、设计稿、代理）的使用规则：每条规则点名 token、字号样式或组件。所有值的唯一来源是 `web/src/styles.css` 顶部的 token 块，Mac 客户端的本地页面和这里的 tokens.json 都是它的副本，`tests/design-tokens.test.ts` 核对三者相等。

## 原则（对照 HIG）

- **清晰**：文字从 `caption`（12px）起，不再出现 11px；`text` 在 `bg`、`surface`、`surface-2` 上都不低于 4.5:1。控件的名字就是它打开的东西（Design.md「入口清单」）。
- **顺从**：内容是主角。聊天顶栏只有助手身份，没有工具栏；助手在工作时由头像的环和悬停表达，不放常驻状态带；成果像一份文档，灰气泡只留给对话。
- **层次**：三层——页面（`bg`）、卡片（`surface` + `line` 边框）、浮层（`shadow-pop`，模态用 `shadow-modal`）。静态卡片不加阴影。
- **一致**：一个去处只有一个入口；同一屏只有一套面板样式、一套按钮样式；所有数值来自 token，不在组件里写十六进制颜色和像素。
- **可控**：动效短而有目的，系统“减少动态效果”时全部关闭；没有真实 API 的能力不做假按钮；空态说明当前没有记录，不填充示例。

## 文字与语气

- 界面全部中文。面向用户叫“助手”“主助手”“专业助手”“助手详情”“成果”“计划”“资料”“技能”“记忆”“电脑”；“Bot”只留在代码与 API 里。
- 按钮是动词短语：“连接模型”“保存为技能”“立即更新”“稍后”。确认框的标题写后果，不写“确定吗”。
- 状态如实：模拟模式、还没有真实回复、最近一次回复失败（时间）。模型没说过的事不补成事实；缺负责人、日期或来源时保留“待核”。
- 错误是一句可读中文，不含栈、本机路径和令牌，并给下一步：“重新发送”“编辑后重发”“检查模型连接”。
- 不用感叹号和表情做装饰；表情只出现在用户自己贴上的回应里。
- 数字用等宽数字对齐（`font-variant-numeric: tabular-nums`）；时间只显示时:分，日期分隔线按上海自然日写“今天 / 昨天 / 10月3日”。

## 颜色

| Dailybot | HIG 对应（macOS / iOS） | 用在 |
| --- | --- | --- |
| `bg` | windowBackground / systemBackground | 页面、弹窗、输入框、菜单、白色成果卡 |
| `surface` | underPageBackground / secondarySystemBackground | 左栏、面板卡片、设置卡片 |
| `surface-2` | tertiarySystemFill | 助手气泡、选中项、悬停、分段轨道、灰色圆按钮 |
| `surface-3` | secondarySystemFill | 开关关闭的轨道、进度轨道 |
| `line` / `line-strong` | separator / opaqueSeparator | 分隔线与边框 / 要更清楚的边框 |
| `text` / `text-2` / `text-3` | label / secondaryLabel / tertiaryLabel | 主文字 / 说明 / 时间与标签 |
| `accent` / `on-accent` | accentColor（tint） | 薄荷：主按钮、用户的消息气泡、发送按钮 / 上面的深绿文字 |
| `accent-strong` | （Dailybot 自有） | 深一度的薄荷，白底上 3:1：工作中的环、开关开启、未读点、焦点圈、选中描边 |
| `accent-text` | tint 文字 | 文字按钮、链接、“计划操作已保存” |
| `ink` / `on-ink` | （Dailybot 自有） | 悬停提示的深色填充 / 上面的白字；助手头像上的白色 spark |
| `warn` 一组 / `danger` 一组 | systemOrange / systemRed | 只在状态点、提示条、失败卡里 |

配色是 2026-10-21 用户在 [三个方案](../../directions/palette.html) 里选定的 B「薄荷」：亮薄荷做强调色、上面放深色字，用户气泡也是薄荷，面与线带薄荷；深色模式是带薄荷的深绿灰。

规则：

- 文字只用 `text`、`text-2`、`text-3`；`text-3` 不小于 `caption`（12px）。
- `accent` 填充上的文字和图标一律 `on-accent`（深绿），`ink` 填充与助手头像上一律 `on-ink`（白）；不写 `#fff`。开关的滑块是唯一例外：两种主题都是白色，和系统开关一样。
- `accent` 太亮，不能做文字、细线或细环：文字用 `accent-text`，环、开关轨道、未读点、焦点圈、选中描边用 `accent-strong`（白底上 3.1:1）。
- 一屏只有一个 `accent` 填充的主按钮；链接和文字按钮用 `accent-text`。
- 警示与错误各自成组：`warn-text` 配 `warn-soft` 与 `warn-line`，`danger-text` 配 `danger-soft` 与 `danger-line`，不混用（现状 `.error-banner` 在 `warn-soft` 上写 `danger-text`，`.pairing-error` 用 `warn-line` 包 `danger-soft`，待改）。
- `warn` 与 `danger` 只做小面积填充：状态点、环；不做按钮底色，上面不放字——失败卡的“重新发送”是 `warn-soft` 底 + `warn-text`。
- 深色由系统或账户菜单决定（`<html data-theme>`），两套值都在 token 里；组件规则不写深色分支，不写只在一种主题下可读的字面颜色。

对比度（WCAG 2，浅色 / 深色）：`text` 在 `bg` 16.5:1 / 15.6:1；`text-2` 在 `bg` 8.0:1 / 11.6:1；`text-3` 在 `bg` 5.3:1 / 7.2:1，在 `surface-2` 4.7:1 / 6.1:1；`accent-text` 在 `bg` 5.2:1 / 11.7:1，在 `accent-soft` 4.7:1 / 8.8:1；`on-accent` 在 `accent` 7.9:1 / 10.3:1；`on-ink` 在 `ink` 17:1 / 9.7:1；`accent-strong` 在 `bg` 3.1:1 / 10.1:1；`warn-text` 在 `warn-soft` 6.2:1 / 9.5:1；`danger-text` 在 `danger-soft` 4.9:1 / 7.7:1。

## 字号

| 样式 | 大小 / 行高 / 字重 | HIG 近似 | 用在 |
| --- | --- | --- | --- |
| `caption` | 12 / 1.5 / 400 | iOS Caption 1，macOS Callout | 时间、标签、说明、菜单第二行 |
| `footnote` | 13 / 1.5 / 400 | iOS Footnote，macOS Body | 按钮与控件文字、卡片说明、分区标题 |
| `body` | 14 / 1.65 / 400 | iOS Subheadline 与 Footnote 之间 | 聊天正文、行标题、菜单项、输入 |
| `headline` | 16 / 1.3 / 600 | iOS Callout，macOS Title 3 | 顶栏名字、面板标题、成果卡标题 |
| `title` | 20 / 1.3 / 600 | iOS Title 3 | 身份卡名字、弹窗与设置分区标题、成果一级标题 |
| `display` | 28 / 1.3 / 650 | iOS Title 1，macOS Large Title | 欢迎区标题 |

规则：

- 只用这六个样式。现状 89 处 11px 逐组件迁到 `caption`；14 处 15px 迁到 `body` 或 `headline`；17 – 27px 的标题迁到 `title`。
- 中文系统字体栈 `sans`（PingFang SC 优先，Windows 落到 Microsoft YaHei）；代码、命令输出和耗时用 `mono`。
- 阅读文字（聊天正文、成果）行高 1.65；控件和卡片 1.5；标题 1.3，`title` 以上 `letter-spacing: -0.01em`。
- 标题用 `text-wrap: balance`；长名字单行省略，不换行挤压控件。

## 间距

4 的倍数：`space-1` 4、`space-2` 8、`space-3` 12、`space-4` 16、`space-5` 20、`space-6` 24、`space-8` 32。行内元素之间 `space-2`，行里图标与文字 `space-3`，行与卡片的左右内边距 `space-4`，分区之间 `space-5`，弹窗与窗口页面 `space-6`（目标弹窗 `space-8`）。手机的最小点击区 `control-l`（44px），页面两侧至少 `space-4`。

## 圆角

| token | 值 | 用在 |
| --- | --- | --- |
| `radius-xs` | 4 | 行内代码、复选框 |
| `radius-s` | 8 | 输入框、芯片、菜单项、卡片里的小按钮、悬停提示 |
| `radius-m` | 12 | 聊天里的卡（成果、提议、提问、命令）、菜单、提示条、图标按钮 |
| `radius-l` | 16 | 面板卡片、设置卡片、左栏助手项、账户菜单、成果文档 |
| `radius-xl` | 20 | 消息气泡、弹窗、设置对话框 |
| `radius-2xl` | 28 | 输入框外壳、配对卡片 |
| `radius-pill` | 胶囊 | 按钮、开关、分段控件、标签、回应 |
| `radius-circle` | 圆 | 头像、圆按钮、状态点、滑块 |

规则：嵌套时内层 = 外层 − 内边距，保持同心；同一个控件族只用一种圆角（按钮一律胶囊，现状 6 / 7 / 8 / 9px 的方角按钮待改）；弹窗 19 / 22px 统一到 `radius-xl`。

## 阴影与层次

- 静态卡片（面板卡片、设置卡片、成果文档、聊天里的卡）只有 `line` 边框，不加阴影。
- `shadow-card`：贴在页面上又要微微区分的卡——提问卡、连接卡、分段控件的选中段。
- `shadow-pop`：浮层——账户菜单、输入框菜单、更多菜单、悬停提示、查找条、回到最新。
- `shadow-modal`：模态——弹窗、设置对话框（现状用 `shadow-pop`，待改）、版本对比。
- 深色模式暂用同一组值；输入框外壳和手机面板的几处自定阴影待归入三级。

## 动效

- 一种缓动 `ease-out`；时长三档：`duration-fast`（120ms，显隐）、`duration-base`（160ms，按下、菜单弹出、开关、悬停背景）、`duration-slow`（200ms，面板滑入、弹窗、左栏宽度、手机抽屉）。
- 按下 `transform: scale(.95)`；菜单和弹窗从锚点淡入放大；面板从右侧滑入；新消息轻微上浮。
- 助手工作时头像外 2px 的环以 `duration-breathe`（2.2s）呼吸，是界面上唯一会动的东西；排队是 `fill-muted` 的虚线环，不动。
- `prefers-reduced-motion: reduce` 关闭全部过渡与动画，包括伪元素上的环（环保持实线不动）。

## 图标

本地 SVG，24 的 viewBox，1.7 描边、圆头圆角，颜色跟随 `currentColor`；头像里的两道斜线（spark）和“更多”用 3 描边。尺寸跟随控件：14（芯片）、15（菜单）、16（行末箭头）、18（圆按钮）。不用表情做图标。全套 29 个见「Icons」预览。

头像是圆形色块 + `on-ink` 的白色 spark，顶栏 24、左栏 40、身份卡 88。新助手按顺序领一种头像色（`src/bots/colors.ts`）：橙 `#ee6a1f`、绿 `#18a35a`、紫 `#8b5cf6`、蓝 `#2f7df6`、玫红 `#e8457f`、青蓝 `#0e9fb5`，饱和、中等明度，白色 spark 在上面都不低于 3:1；不用薄荷做头像色，免得和工作中的环混在一起。2026-10-21 之前创建的助手保留记录里的旧色，界面上按 `web/src/avatar-color.ts` 的对照画成这组里的同类色（棕 → 橙、鼠尾草 → 绿、薰衣草 → 紫、钢蓝 → 蓝）。

## 状态

| 状态 | 样子 |
| --- | --- |
| 悬停 | 背景 `surface-2`（圆按钮、菜单项、行） |
| 按下 | `scale(.95)`，`duration-base` |
| 焦点 | 2px `accent` 外圈，offset 3px；输入框外壳改为柔和外圈 |
| 禁用 | `opacity: .4`，不改颜色 |
| 选中 | 背景 `surface-2`（左栏、顶栏身份）或 `surface-3`（设置导航） |
| 工作中 / 排队 | 头像外 `accent-strong` 呼吸环 / `fill-muted` 虚线环 |
| 失败 / 未读 | 头像角上 `warn` 点 / `accent-strong` 点 |

## 组件

| 组件 | 一句规则 |
| --- | --- |
| Button | 三级：主（`accent` 填充 + `on-accent`）、次（`bg` + `line-strong` 边框）、文字（无底 `accent-text`）；一律胶囊，36 高，小号 28 |
| RoundButton | 圆按钮三档 28 / 36 / 44：灰（`surface-2`）、薄荷（`accent`，只给发送）、透明（左栏） |
| Switch | 44 × 26 胶囊，`surface-3` 关 / `accent-strong` 开，白色滑块 |
| Segmented | `surface-2` 轨道，选中段 `bg` + `shadow-card` |
| Card | `surface` + `line` + `radius-l` 的卡片，里面是 44 高的行：标题 `body`、第二行 `footnote text-3`、右侧控件或箭头 |
| Panel | 380 宽的右栏：顶部一行圆按钮，身份卡，然后是分组卡片；子页顶部是圆形返回 |
| Dialog | `bg` + `radius-xl` + `shadow-modal`，`space-8` 内边距，`title` 标题；表单输入 `bg` + `line` + `radius-s`，36 高 |
| Notice | 一行提示条：`*-soft` 底 + `*-line` 边 + `*-text` 文字，`radius-m`，可带一个文字按钮 |
| EmptyState | 居中：28px 图标 `text-3`，一句 `footnote text-2`，一行 `caption text-3`，最多一个文字按钮 |
| Icons | 29 个本地图标的全览 |

## 落地状态（2026-10-21）

- 已落地：token 块是 `styles.css` 的唯一来源，Mac 客户端的三个本地页面改用同一份 token（含深色）；顶栏、左栏、消息气泡、输入框、菜单、弹窗、设置、开关、分段、面板卡片与行、聊天里的卡引用了颜色、字号、圆角、阴影、时长 token。配色 B「薄荷」已落地：主按钮、用户气泡、发送按钮是 `accent` + `on-accent`，环、开关、未读点、焦点圈是 `accent-strong`，链接与文字按钮是 `accent-text`，失败卡的“重新发送”改为 `warn-soft` + `warn-text`；助手头像换成六种饱和色。
- 待逐组件迁移（各开 PR，先出对比稿）：11px 与 15px 文字；按钮的方角；弹窗与设置对话框的圆角、内边距与阴影；`.error-banner` 与 `.pairing-error` 的颜色组；遮罩与查找高亮的字面颜色。
