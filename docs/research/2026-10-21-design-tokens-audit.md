# 界面 token 与组件现状审计（2026-10-21）

起因：用户要求界面“更 Apple”（对照 Apple HIG for macOS / iOS），先建设计系统再逐步落到代码。本文记录建系统前的现状：有哪些 token、有哪些组件类、哪里不一致。结论落在 [Dailybot 设计系统](https://claude.ai/artifact/FaErZsofzc6EPbvd8nXGeT)（源文件 [docs/design/design-system/](../design/design-system/project/README.md)）和 [验收记录](../operations/design-tokens-acceptance.md)。

## 三套 token 值

| 项 | `web/src/styles.css` :root | `desktop/ui/*.html` | 方向稿 `c-profile.html` | 方向稿 `update-prompt.html` |
| --- | --- | --- | --- | --- |
| 主文字 | `#1d1d1f` | `#292b2e` | `#292b2e` | `#1d1d1f`（深色 `#f2f2f2`，网页 `#ececef`） |
| 辅助文字 | `#6e6e73` | `#6b6f75` | `#8a8d91` | `#6e6e73`（深色 `#98989d`，网页 `#9a9aa1`） |
| 分割线 | `#e6e6e9` | `#ededed` | `#ededed` | `#e6e6e9`（深色 `#2c2c2e`，网页 `#2e2e33`） |
| 强调色 | `#137a72` | `#168a83` | `#168a83` | `#137a72`（深色 `#4fb8ae`，网页 `#17786f`） |
| 浅灰面 | `#f7f7f8` / `#f2f2f4` / `#e4e4e8` | `#fbfbfb` / 轨道 `#e3e5e8` | `#f7f7f8` / `#efeff1` | `#f7f7f8`（深色 `#1c1c1e`，网页 `#0f0f10`） |
| 深色模式 | 有（系统 + `data-theme`） | 没有（`color-scheme: light`） | 没有 | 有，但值与网页不同 |

Design.md「布局与视觉规则」写的 `#ededed` / `#292b2e` / `#168a83` 是旧值，代码早已换成 `#e6e6e9` / `#1d1d1f` / `#137a72`；桌面壳和方向稿各自复制了一份，所以三处漂移。网页端自身也有两个 `:root` 块：颜色在文件开头，`--ease-out` 与 `--shadow-pop` 在 991 行；`#168a8333`（`.scheduled-message:focus`）和 `#168a8340`（配对页焦点圈）仍是旧强调色。

## 没有 token 的维度

| 维度 | 现状（styles.css + details.css + pairing.css） |
| --- | --- |
| 字号 | 19 种：11px × 89、12px × 82、13px × 56、14px × 17、15px × 14、16px × 8、17 – 28px 各 1 – 3 处、32px × 1 |
| 圆角 | 27 种：50% × 25、8px × 22、10px × 20、999px × 15、7px × 12、12px × 12、9px × 11、6px × 7、5px × 5、16px × 5、14px × 5、28px × 4，以及 3 / 4 / 13 / 15 / 17 / 18 / 19 / 20 / 22 / 24 / 27 |
| 阴影 | 13 种字面值：`0 12px 32px #0000001f`、`0 25px 80px #0002`、`0 4px 20px #262c3405`、`0 4px 14px #0000001a`、`0 6px 20px rgba(0,0,0,.08)`、`0 1px 2px rgb(0 0 0 / 4%)`、`0 1px 3px #0000001f`、`0 1px 3px #00000033`、`-20px 0 80px #0002`、`0 12px 48px #24333206`…… |
| 动效时长 | .12 / .14 / .15 / .16 / .18 / .2 / .22s，另有 2.2s 呼吸、1.2s 脉冲、.8 / .9s 转圈 |
| 间距 | 随手写：5 / 7 / 9 / 11 / 13 / 17 / 19 / 21 / 23 / 27 / 29 / 45px 都有 |
| 填充上的文字 | `#fff` / `white` 字面值 17 处 |

## 组件类与不一致

- **主按钮 7 种**：`.primary`（`ink`，圆角 9）、`.connect-card-actions .primary`（`accent` 胶囊）、`.details-primary`（`accent`，7）、`.proposal-btn-confirm`（7）、`.question-submit` / `.delegation-submit` / `.command-primary`（8）、`.pairing-submit`（14）、`.settings-button.primary`（`ink` 胶囊）、`.failed-task-actions button:first-child`（`warn` 填充 + 白字，3.4:1）。
- **次按钮 8 种**：`.details-entry button`（6）、`.retry-reply-button`（8）、`.inline-cancel-button`（7）、`.task-artifact-copy`（7）、`.question-skip`（8）、`.proposal-btn-dismiss`（7）、`.profile-actions button`（7）、`.connection-actions button`（7）；字号 11 – 13。
- **圆按钮 6 种尺寸**：26（`.composer-quote button`）、28（`.message-action`、`.chat-find button`）、30（`.panel-group-heading button`）、36（`.composer-plus`、发送、`.settings-close`）、40（`.panel-round`，带边框）、44（`.rail-button`、`.account-button`）；`.icon-button` 是 40 的方形。
- **开关**：网页 44 × 26、滑块 20；方向稿 38 × 22、轨道 `#d4d4d8`。
- **分段**：`.segmented` 一种，选中段阴影 `0 1px 3px #0000001f` 不是 token。
- **卡片与行两套**：`.panel-card` / `.panel-row`（行 10 / 16，标题 15，分组标题 15）与 `.settings-card` / `.settings-row`（行 13 / 18，标题 15 / 500，分组标题 13）；`.library-row` 又是 9 / 14；旧的 `.details-entry` 列表没有卡。
- **弹窗与菜单圆角**：`.modal` 19、`.settings-dialog` 22、`.recall-dialog` 18、`.result-review` 18；`.account-menu` 16、`.composer-menu-list` 14、`.action-menu` 12。
- **输入框 6 种圆角**：7（`.details-form`）、8（`.question-text`、`.results-filters`）、9（`.modal input`）、10（`.settings-row-control input`、`.rail-search`）、12（`.panel-form`）、13（`.pairing-form`）；底色 `bg` 与 `surface-2` 混用。
- **提示条颜色错配**：`.error-banner` 在 `warn-soft` 上写 `danger-text`；`.pairing-error` 用 `warn-line` 包 `danger-soft`。
- **空态 4 种**：`.details-empty`（28px 字符）、`.task-empty`（32px 字符、上边距 85）、`.rail-empty`、`.panel-computer`（220 高、64px 圆图）。

## 对照 HIG 的结论

1. 颜色按语义命名已经对（label / secondaryLabel / separator / tint 的对应见设计系统「颜色」），缺的是单一来源与深色在三处一致。
2. 字号收敛到 12 / 13 / 14 / 16 / 20 / 28：HIG 的 Caption 1 / Footnote / Subheadline–Footnote 之间 / Callout / Title 3 / Title 1；11px 低于 iOS 的最小正文建议，逐组件迁到 12。
3. 形状：按钮一律胶囊（iOS 26 / macOS Tahoe 的方向），圆角 4 / 8 / 12 / 16 / 20 / 28 六级 + 胶囊 + 圆，嵌套同心。
4. 层次：静态卡只用 `line` 边框，阴影三级只给浮层与模态。
5. 动效：一种缓动、三档时长，`prefers-reduced-motion` 关闭全部（含伪元素上的环）。
