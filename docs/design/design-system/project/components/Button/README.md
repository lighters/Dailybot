# Button

以下为 2026 年 10 月组件方案，保留拟定的控件层级与迁移对照。

按钮三级，一律胶囊。主按钮是 `accent` 填充 + `on-accent` 文字，一屏只有一个；次按钮是 `bg` 底 + `line-strong` 边框 + `text`；文字按钮没有底，用 `accent-text`（删除、撤回用 `danger-text`）。

## 规范

| | 主 | 次 | 文字 |
| --- | --- | --- | --- |
| 填充 / 边框 | `accent` / 无 | `bg` / 1px `line-strong` | 无 |
| 文字 | `on-accent`，`footnote` 600 | `text`，`footnote` | `accent-text`，`footnote` 500 |
| 高度 | `control-m`（36）；卡片内小号 `control-s`（28） | 同左 | 同左，左右内边距 `space-1` |
| 圆角 | `radius-pill` | `radius-pill` | 无 |
| 内边距 | 0 `space-5` | 0 `space-4` | 0 `space-1` |
| 悬停 | 不变色 | 背景 `surface-2` | 背景 `surface-2` |
| 按下 | `scale(.95)`，`duration-base` | 同左 | 同左 |
| 禁用 | `opacity: .4` | 同左 | 同左 |

- 文案是动词短语，不超过 6 个字；主按钮放在一组的最右（macOS）或最下（手机），危险操作用次按钮或 `danger-text` 文字按钮，并先确认。
- 消费方提供：文案、点击处理、禁用状态；请求进行中禁用并把文案改为进行时（“正在停止…”）。

## HIG 对照

macOS 的 push button 以 accent 填充表示默认操作、bordered 表示其他操作、borderless 表示次要操作；iOS 的 prominent / bordered / plain 三级一致。两者都要求一组按钮里只有一个突出，触控目标不小于 44pt——手机上按钮的高度升到 `control-l`。

## 现状 → 目标

| 现状类 | 现状 | 目标 |
| --- | --- | --- |
| `.primary`（弹窗） | `ink` 填充，圆角 9px，内边距 12 / 17，13px | 主按钮：`accent`，胶囊，36 高 |
| `.connect-card-actions .primary` | `accent` 胶囊，600 | 主按钮（已接近） |
| `.details-primary`、`.proposal-btn-confirm`、`.question-submit`、`.delegation-submit`、`.command-primary` | `accent` 填充，圆角 7 / 8px，11 – 13px | 小号主按钮：胶囊，28 高，`footnote` |
| `.settings-button` | 胶囊，`line-strong` 边框，13px | 次按钮（已接近）；`.settings-button.primary` 的 `ink` 改为 `accent` |
| `.details-entry button`、`.retry-reply-button`、`.inline-cancel-button`、`.question-skip`、`.task-artifact-copy` | `line` 边框，圆角 6 – 8px，11 – 12px | 小号次按钮：胶囊，28 高，`footnote` |
| `.failed-task-actions button:first-child` | `warn` 填充 + 白字（3.4:1） | `warn-soft` 底 + `warn-line` + `warn-text` |
| `.text-button`、`.panel-more`、`.library-context-adjust` | `accent` 或下划线 | 文字按钮：`accent-text`，无下划线 |
