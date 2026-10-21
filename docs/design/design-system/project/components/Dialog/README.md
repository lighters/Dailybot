# Dialog

弹窗与表单。弹窗是 `bg` 底、`radius-xl`、`shadow-modal` 的一张卡，宽 480（设置对话框 880 × 640），`space-8` 内边距，从锚点以 `duration-slow` 淡入放大；背后是模糊 3px 的遮罩。表单里每个字段是“`caption text-2` 标签 + 输入框”，输入框 `bg` 底、1px `line` 边框、`radius-s`、36 高、`body` 文字；底部一行按钮，主按钮在右。

## 规范

- 弹窗：`bg`，1px `line`（深色下才看得出），`radius-xl`，`shadow-modal`，内边距 `space-8`，手机上占满并去掉圆角；关闭是右上角的 RoundButton（36，灰），Escape 也关闭。
- 标题 `title`，下面一句 `footnote text-2` 说明；表单字段之间 `space-4`；按钮行在最后，`space-6` 上边距，主按钮在右、取消是文字按钮。
- 输入框：`bg`，1px `line`，`radius-s`，高 36，左右内边距 `space-3`，`body` 文字，占位符 `text-3`；焦点时边框 `accent` 加 2px 柔和外圈；错误时边框 `danger-text`，错误文字 `caption danger-text` 写在下方。多行文本框最少 3 行，可拉高。
- 选择用原生 `select`，同样式；复选框 `radius-xs`，选中 `accent`。
- 请求期间禁用提交并显示进行时文案；成功才关闭，失败保留输入并显示原因（lessons-learned：表单只在保存成功后关闭或清空）。
- 设置对话框：左侧 220 宽的分区导航（`surface` 底，选中项 `surface-3`），右侧滚动的分组卡片；手机上导航变成顶部一行胶囊。
- 消费方提供：标题、字段、提交 / 取消处理；用 `role="dialog"` 与 `aria-labelledby`。

## HIG 对照

macOS 的 sheet / alert：标题、一句话、底部按钮一行、默认按钮在右；表单用 `Form` 的标签对齐。iOS 的 modal sheet 全屏或半屏，关闭在左上或右上。两者都要求一个弹窗只做一件事，且键盘可完成。

## 现状 → 目标

| 现状类 | 现状 | 目标 |
| --- | --- | --- |
| `.modal` | 480 宽，圆角 19，内边距 36，阴影 `0 25px 80px` | `radius-xl`、`space-8`；阴影已引用 `shadow-modal` |
| `.modal h2` / `.modal p` / `.modal label` | 24px -0.7 / 12px / 12px | `title` / `footnote` / `caption`（p 与 label 已引用 token） |
| `.modal input` | `surface-2` 底，圆角 9，内边距 12 / 13，13px | `bg` 底，`radius-s`，36 高，`body` |
| `.settings-dialog` | 880 × 640，圆角 22，`shadow-pop` | `radius-xl`、`shadow-modal` |
| `.details-form input`（子页表单） | 圆角 7 / 12，9 – 10px 内边距 | `radius-s`，36 高 |
| `.recall-dialog` / `.result-review` | 圆角 18，`shadow-pop` | `radius-xl`、`shadow-modal` |
| `.pairing-form input` / `.pairing-submit` | 50 高，圆角 13 / 14 | 配对页保留更大的高度，圆角改 `radius-m` |
