# Panel

右栏只有一个面板，380px 宽（≤1100px 时 340，手机在顶栏之下全宽覆盖），`bg` 底、左侧 1px `line`，从右侧以 `duration-slow` 滑入。它要么是助手详情（顶栏名字打开，身份卡就是标题），要么是成果（左栏打开，有标题）；面板里没有页签，长列表进带“返回详情”的子页。

## 规范

- 顶部一行高 56：右侧 1 – 2 个 RoundButton（36，灰）；有标题时标题 `headline` 在左侧（成果、子页的资料 / 可用能力 / 电脑），身份卡做标题的页不写标题文字。
- 身份卡：88px 圆头像（助手色 + 白色 spark，工作时带环）、名字 `title`、一行“主助手 / 专业助手” `caption text-3`、两行以内的职责 `footnote text-3`，居中，左右内边距 28。
- 之后是分组：分组标题 + Card，分组之间 `space-5`，左右内边距 `space-4`；滚动区独立滚动，顶部一行固定。
- 子页：顶部一行左侧是圆形“返回详情”（RoundButton 36 灰），内容自己没有标题的子页才在旁边写 `headline` 标题；子页的表单输入 `radius-m`、`body`。
- Mac 客户端（`data-shell="desktop"`）顶部多留 28px 的标题栏。
- 消费方提供：面板内容（`PANEL_SECTIONS` 里的一种）、关闭回调；入口与标题由 `web/src/panel.ts` 的清单决定，不在面板里另起入口。

## HIG 对照

macOS 的 inspector / sidebar：固定宽度、独立滚动、顶部工具栏只放这块内容的动作；iOS 的 detail view 以资料卡开头、下面是分组表格。Grok Bot 的“View conversation details”也是一页资料，不是页签。

## 现状 → 目标

| 现状类 | 现状 | 目标 |
| --- | --- | --- |
| `.side-panel` | 380 / 340 / 全宽，`bg`，`line`，`slide-in .2s` | 一致；已引用 `duration-slow` |
| `.panel-top` / `.panel-round` | 14px 内边距，40px 圆按钮带边框 | 顶行 56 高，36px 灰圆按钮无边框 |
| `.panel-profile` / `.panel-name` / `.panel-role` / `.panel-purpose` | 88 头像，20 / 12 / 13px | 一致；已引用 `title` / `caption` / `footnote` |
| `.panel-group` / `.panel-group>h3` | 12 / 16 内边距，标题 15px | 标题改 `footnote` 500；分组间距 `space-5` |
| `.panel-subhead` / `.panel-title` | 子页标题 16px 600 | 一致（`headline`） |
| `.panel-computer` | 220 高的空态区，64px 图 | 用 EmptyState |
