# Issue #1 G7 · 界面语言与入口名称（2026-10-18）

来源：[issue #1](https://github.com/lighters/Dailybot/issues/1) G7：Details/Library/Computer、Routines/Tasks 与中文混用；多个图标入口的含义靠悬停；头像 M 实际打开使用指南；模型连接与编辑 Bot 的图标难以区分。

## 改动

| 位置 | 之前 | 之后 |
|---|---|---|
| 详情标题 | Assistant workspace | 助手详情 |
| 详情页签 | Details / Library / Computer | 概览 / 资料 / 运行设备 |
| 分区 | Routines、Tasks、Library | 例行任务、工作记录、资料 |
| 身份 | MAIN ASSISTANT / YOUR ASSISTANT | 主助手 / 专业助手 |
| 入门 | WELCOME TO DAILYBOT | 欢迎使用 Dailybot |
| 顶栏“编辑 Bot” | 齿轮（与侧栏“模型连接”相同） | 铅笔 |
| 侧栏底部 | 头像“M”，点开是使用指南 | “?”，标题“使用指南” |

先单独提交了 `style(web)`：把详情面板里最长 2,091 字符的“运行设备”一行等长行拆开，渲染结果前后逐字节相同（概览与资料面板），再做文字修改。

## 验证

| 检查 | 结果 |
|---|---|
| 单元 | `tests/zh-labels.test.ts`：详情面板、页签、分区、身份均为中文，不含英文标签；入门为中文 |
| 全量 | `pnpm check` 通过（655 项测试） |
| 端到端（Faux，临时数据目录） | 逐一读取：助手详情、主助手、概览/资料/运行设备、例行任务、工作记录、资料、运行设备页（当前浏览器、连接另一台设备）、“?”、铅笔图标。截图：[桌面](../../outputs/g7-labels-desktop-20261018.jpg) |

## 未做

- ~~小号浅灰文字的对比度测量~~：2026-10-18 已完成，在浏览器中逐个测量主界面、资料、运行设备、模型设置、使用指南共 593 处文字及手机宽度，全部达到 WCAG AA（4.5:1）且不小于 11px，记录见 [contrast-audit-20261018.json](../../outputs/contrast-audit-20261018.json)。键盘与读屏验收仍未做。
- “运行设备”页本身的内容仍是宿主与配对信息；是否在电脑能力接入前进一步简化，留到 G5。
