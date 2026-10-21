# Segmented

分段控件在 2 – 4 个互斥选项里选一个，立即生效：`surface-2` 的胶囊轨道、3px 内边距，选中段是 `bg` 底 + `shadow-card` 的凸起，文字 `footnote`，图标 15px。用在外观（跟随系统 / 浅色 / 深色）和设置里的少量切换；选项多于 4 个用下拉。

## 规范

- 轨道 `surface-2`，`radius-pill`，内边距 3px，段间 2px；段高 26，纯图标段宽 30，文字段左右 `space-3`。
- 未选中 `text-3`，悬停 `text-2`；选中 `bg` 底、`text`、`shadow-card`；按下 `scale(.95)`。
- 每个段是 `aria-pressed` 的按钮，整组 `role="group"` 带 `aria-label`；方向键在段之间移动。
- 消费方提供：选项（文字或图标 + `aria-label`）、当前值、`onChange`。

## HIG 对照

macOS 的 segmented control 用于“在几个视图或互斥选项间切换”，选中段凸起；iOS 的 UISegmentedControl 自 iOS 13 起也是圆角轨道 + 白色凸起段。两者都要求各段宽度一致或按内容等分，不要用来触发动作。

## 现状 → 目标

| 现状类 | 现状 | 目标 |
| --- | --- | --- |
| `.segmented` / `.segmented button` | `surface-2` 胶囊，30 × 26 段，选中 `bg` + `0 1px 3px #0000001f` | 阴影改为 `shadow-card`，其余一致 |
| `.segmented-text button` | 文字段 13px，左右 12px | 与目标一致；引用 `footnote` |
| 提问卡的选项 `.question-option` | 一组胶囊单选，选中 `accent` 描边 + `accent-soft` | 保留（它是多选项的单选，不是分段） |
