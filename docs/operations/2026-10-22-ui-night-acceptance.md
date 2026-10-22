# 2026-10-22 夜 · 界面小项验收（A 组）

隔离宿主：`scripts/e2e/seed.mts` 写入的合成数据，`DAILYBOT_DATA_DIR=<mkdtemp> DAILYBOT_PORT=4391 node dist/server/app/server.js`，Faux 模型，跑完即停。浏览器：playwright-core 1.58.2 驱动本机 Google Chrome 的无头模式（Playwright 自建临时用户目录，不用日常资料；本机的 Chromium headless shell 缓存已不在）。截图在 [outputs/ui-night-20261022/](../../outputs/ui-night-20261022/)。

## ① 头像右键菜单合上最新 main

`feat/avatar-menu` 的两个提交（45b9ab1、2369707）摘到本分支（main f90f028 之上），只有 `changes/index.html` 冲突：两边都在 2026-10-22 下加了条目，按时间把“右键助手头像”放在最上，其余保留。原分支未改写。

| 检查 | 结果 |
|---|---|
| `pnpm typecheck` | 通过 |
| `tests/rail-menu.test.ts` 等 4 个相关测试文件 | 41 项通过 |
| `e2e-ia.mjs`（1280 / 1920 / 375） | 退出码 0 |
| `e2e-sweep.mjs` | 退出码 0，无横向滚动、无小于 11px 的字、无控制台错误 |
| `e2e-avatar-menu.mjs` | 退出码 0，`failures: []` |

截图（右键菜单 1280、手机长按）看过：菜单只有宿主真有的动作，主助手只有“复制链接”，菜单不压住头像以外的控件。原分支的验收记录见 [avatar-menu-acceptance-20261022.md](avatar-menu-acceptance-20261022.md)。

## ② 计划行上的删除

之前删除计划只在“编辑例行任务”子页最下面。现在助手详情 → 计划的每一行在开关左边有一个红字“删除”（读屏名“删除 某计划”，一次性计划已运行、没有开关时也有）。它和编辑页的“删除这个例行任务”打开同一个页面内确认框：

> 删除“某计划”？
> · 以后不会再按时运行。
> · 已经运行过的结果会保留，仍在聊天和成果里。

确认框与“归档助手”“撤回消息”同一套样式（两者现在共用 `web/src/ConfirmDialog.tsx`）；渲染在 `document.body` 下，手机上盖住顶栏和整块面板。Escape 只关确认框，面板留着，焦点回到“删除”；删除失败时原因写在确认框里，框不关。

入口清单的判断（写进 Design.md「入口清单」下方）：删除是动作，不是去处，不进清单；行上与编辑页的两个删除在不同的屏上，走同一个确认。头像右键菜单是助手的动作，不放计划；成果 → 计划结果列的是运行结果，删一条结果不等于删计划，也不放。

| 检查 | 结果 |
|---|---|
| 先写的失败测试 `tests/routine-delete.test.ts` | 改代码前 5 项失败（行上没有删除、没有确认框）；“删除后运行仍在、不再出现在接下来”一项是对现有软删除的刻画，一开始就通过 |
| 相关测试（routine-delete、rail-menu、routine-changes、side-panel、deliverable、notification-ui、navigation） | 65 项通过 |
| `pnpm typecheck`、`pnpm check --style-only` | 通过 |
| `e2e-ia.mjs`、`e2e-sweep.mjs` | 退出码 0 |
| 归档确认改用共用组件后重跑 `e2e-avatar-menu.mjs`、`e2e-dialog-focus.mjs` | 退出码 0；归档确认框截图与改动前一致 |
| `e2e-routine-delete.mjs` 浅色、深色 | 退出码 0；三个宽度都满足：确认文字、确认键得到焦点、Escape 后面板在且焦点回到“删除”且有焦点圈、编辑页打开同一个确认、删除后计划不在而运行任务仍可读、无横向滚动、无页面错误 |

截图（自己看过）：`routine-delete-row-desktop-light.png`、`routine-delete-row-wide-light.png`、`routine-delete-row-phone-light.png`、`routine-delete-row-desktop-dark.png`、`routine-delete-dialog-desktop-light.png`、`routine-delete-dialog-phone-dark.png`、`routine-delete-focus-wide-light.png`。

三个问题：

1. 有没有两个控件去同一个地方？没有。计划行的“删除”和编辑页的“删除这个例行任务”是同一个动作，不在同一屏上；行主体仍只开编辑页，开关仍只暂停 / 恢复。
2. 控件名字和它打开的东西是否一致？一致。“删除”打开的确认框标题是“删除“某计划”？”，确认键也叫“删除”。
3. 同一屏上有没有两套样式的面板或按钮？没有。确认框与归档、撤回同一个组件；行上的红字“删除”与资料卡、记忆卡的“删除”同色同字号。

另：375 宽无横向滚动（e2e 量了 `scrollWidth - clientWidth = 0`）；键盘可操作（Tab 到“删除”、Enter 打开、Escape 关）；焦点圈可见（截图 `routine-delete-focus-wide-light.png`）。
