# RoundButton

只放一个图标的圆按钮，三档尺寸：`control-s`（28，行内）、`control-m`（36，工具）、`control-l`（44，左栏与触控）。默认是灰底 `surface-2` + `text-2` 图标，没有边框；薄荷 `accent` 底只给输入框的发送；左栏和消息工具条上透明，悬停才出现 `surface-2`。

## 规范

| | 灰 | 薄荷 | 透明 |
| --- | --- | --- | --- |
| 填充 | `surface-2` | `accent` | 无，悬停 `surface-2` |
| 图标 | `text-2`，18 / 16 / 14px 跟随尺寸 | `on-accent` | `text-2`；按下的状态（`aria-pressed`）`surface-2` + `text` |
| 圆角 | `radius-circle` | 同 | 同 |
| 按下 | `scale(.95)`，`duration-base` | 同 | 同 |

- 每个圆按钮必须有 `aria-label`，名字就是它做的事（“编辑助手”“关闭”“发送”）；不用 `title`。
- 角标（未读 `accent-strong`、失败 `warn`、模拟 `warn`）是 7 – 12px 的圆点，带 `surface` 色的 2px 描边，贴在右上角。
- 消费方提供：图标名、`aria-label`、点击处理；可选的 `aria-pressed` 与角标。

## HIG 对照

macOS 的 circular / help button 与 iOS 的圆形 UIButton 都是单图标、无文字、靠无障碍名称说明；iOS 要求 44pt 触控目标，所以手机上的工具条按钮按 `control-l` 的点击区放大（视觉可以保持 28）。

## 现状 → 目标

| 现状类 | 现状 | 目标 |
| --- | --- | --- |
| `.rail-button`、`.account-button` | 44 圆，透明 / `surface-2` | 透明 44，按下态 `surface-2` |
| `.panel-round` | 40 圆，`surface-2` + 1px `line` 边框 | 灰 36，无边框 |
| `.settings-close` | 36 圆，`surface-2` | 灰 36（已接近） |
| `.composer-plus` / `.composer-bottom>button` | 36 圆，透明 / `accent` | 透明 36 / 薄荷 36（已接近） |
| `.message-action`、`.composer-quote button`、`.chat-find button` | 28 / 26 / 28 圆，透明 | 透明 28 |
| `.panel-group-heading button` | 30 圆 | 透明 28 |
| `.icon-button` | 40 方（圆角 10） | 删除或改为透明 36 |
