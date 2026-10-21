# Notice

提示条是贴在内容里的一行说明：`*-soft` 底、1px `*-line` 边、`*-text` 文字、`radius-m`、内边距 `space-2 space-3`、`footnote`，可带一个同色的文字按钮。四种语气各用自己的一组颜色：警示（warn）、错误（danger）、提示（accent）、中性（`surface-2` + `text-2`）。一屏只放一条，不自动消失，不叠成通知中心。

## 规范

- 结构：可选的 7px 圆点或 15px 图标、一句话（最多两行）、右侧一个文字按钮（`*-text`，600）。
- 位置：和它说的事放在一起——模拟模式条贴在输入框顶部（上两角跟随输入框外壳的圆角），失败原因贴在那条消息下面，表单错误在字段下面，资料冲突在编辑器里。
- 语气：写发生了什么和下一步，不写“错误 500”；失败卡用 `role="status"`，表单错误用 `role="alert"`。
- 颜色成组：底、边、字来自同一个前缀；不在 `warn-soft` 上写 `danger-text`。
- 消费方提供：语气、文字、可选的动作名与处理。

## HIG 对照

macOS 和 iOS 都没有页面级横幅组件，而是把状态放在上下文里（inline validation、Finder 的黄色提示条）；颜色只用系统的 orange / red / tint，并且不只靠颜色——文字说清楚。

## 现状 → 目标

| 现状类 | 现状 | 目标 |
| --- | --- | --- |
| `.simulation-strip` | `warn-soft` + `warn-line` 底边 + `warn-text`，13px | 一致（已引用 `footnote`） |
| `.failed-task-notice` | `warn-soft` + `warn-line`，圆角 12，12px | 一致；按钮改小号次按钮 |
| `.error-banner` | `warn-soft` 底 + `danger-text` 字，圆角 9 | 错误组：`danger-soft` + `danger-line` + `danger-text`，`radius-m` |
| `.pairing-error` | `danger-soft` 底 + `warn-line` 边 | 错误组的边 `danger-line` |
| `.library-conflict`、`.always-allow-prompt` | `warn-line` 边、圆角 9 / 10，11 – 12px | `radius-m`，`footnote` |
| `.archived-notice` | `surface-2`，圆角 12，12px | 中性提示条，`footnote` |
| `.composer-hint`、`.library-context-line span` | 只有 `warn-text` 文字 | 保留为无底的一行，`caption` |
