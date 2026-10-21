# Card

卡片与行：`surface` 底、1px `line` 边框、`radius-l` 的卡片，里面是一行行 44px 以上的内容——左侧可选的图标或文件小图，中间是 `body` 标题和 `footnote text-3` 的第二行，右侧是开关、状态标签或 `text-3` 的箭头。它是助手详情、设置和成果面板的基本单位，一屏只用这一种卡。

## 规范

- 卡片：`surface`，1px `line`，`radius-l`，上下内边距 `space-1`，没有阴影；分组标题在卡片上方：`footnote` 500 `text-3`，左边距 6px，右侧可带“全部 N ›”文字按钮。
- 行：高度 ≥ 44，内边距 10px `space-4`，元素间距 `space-3`；行与行之间 1px `line`，从左侧文字起算（左侧有图标时从图标起）。
- 标题 `body`，单行省略；第二行 `footnote text-3`，1 – 2 行；警示写 `warn-text`。
- 右侧只放一个控件：Switch、状态标签（`caption`，`accent-text` / `warn-text` / `text-3`）、Button（小号）或 16px 的箭头 `text-3`。
- 整行可点时整行是按钮，悬停 `surface-2`；行里有开关时只有开关可点。
- 文件小图 34 × 40，`surface-3` 底、`radius-s`，底部写类型（PDF / MD / 笔记）。
- 消费方提供：标题、第二行、左侧图标、右侧控件；空卡片用 EmptyState 的一行。

## HIG 对照

iOS 的 inset grouped table view：圆角分组、行内 title / subtitle / accessory，右侧 chevron 表示进入子页，开关表示立即生效；macOS 的 grouped form 同样一组一卡、每行标题 + 控件。两者都把分组标题放在卡片外、文字浅一级。

## 现状 → 目标

| 现状类 | 现状 | 目标 |
| --- | --- | --- |
| `.panel-card` / `.panel-row` | `surface` + `line` + 16px；行 10 / 16，标题 15px，第二行 13px | 标题改 `body`（14）；其余已引用 token |
| `.settings-card` / `.settings-row` | 同样的卡；行 13 / 18，标题 15px 500，第二行 13px | 与 `.panel-row` 合并为一种行：10 / 16，标题 `body` |
| `.panel-group>h3`（15px）与 `.settings-group>h3`（13px） | 两种分组标题 | 一种：`footnote` 500 `text-3` |
| `.library-row` / `.library-tile` | 9 / 14 内边距，标题 15px，小图 34 × 40 圆角 7 | 行内边距 10 / 16，标题 `body`，小图 `radius-s` |
| `.details-entry`（旧列表） | 13px 上下内边距的无卡列表 | 并入卡片与行 |
| 方向稿 `.box` / `.row` | 圆角 14，行 48 高 | 用 `radius-l` 与本规范 |
