# Switch

以下尺寸为 2026 年 10 月方案。现行开关的轨道与命中区见[样式](../../../../../../web/src/styles.css)。

开关是 `role="switch"` 的按钮，44 × 26 的胶囊：关闭时轨道 `surface-3`，开启时 `accent-strong`（白底上 3:1 的薄荷）。它直接执行（暂停 / 恢复计划、允许读网页、启用技能），不需要保存按钮。

## 规范

- 轨道 44 × 26，`radius-pill`；滑块 20，`radius-circle`，距边 3px；开启后滑块位移 18px。
- 关闭：`surface-3`，悬停 `line-strong`；开启：`accent-strong`，悬停不变。滑块两种主题都是白色，是颜色规则里唯一允许的字面白。
- 文字在左侧的行标题里（Card 的行），开关本身没有文字；`aria-checked` 驱动样式，禁用时 `opacity: .4`。
- 请求进行中保持原状态并禁用，成功后再切换；失败不切换并在行下显示原因。
- 消费方提供：`checked`、`onChange`、`aria-label` 或由行标题 `aria-labelledby`。

## HIG 对照

macOS 的 switch 用于“立即生效的单个设置”，并建议只在一列设置里成组出现；iOS 的 UISwitch 同样不带文字、由左侧标签说明。两者都不要用开关做需要“保存”的选择，那是复选框或分段的事。

## 现状 → 目标

| 现状类 | 现状 | 目标 |
| --- | --- | --- |
| `.switch` | 44 × 26，`surface-3` / `accent-strong`，滑块 20 白，`duration-base` | 与目标一致；已引用 token |
| 方向稿 `c-profile.html .switch` | 38 × 22，`#d4d4d8` 轨道 | 稿子改用 token 与 44 × 26 |
