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

## ③ 键盘快捷键

之前只有 ⌘F（`App.tsx` 里单独一个监听）和 Mac 客户端菜单里的“设置…（⌘,）”。现在一张表 `src/contracts/shortcuts.ts` 同时给网页和 Mac 客户端菜单用，写进 Design.md「快捷键」：⌘N 新建助手、⌘K 搜索助手、⌘B 展开或收起助手列表、⌘F 在聊天中查找、⌘, 设置…。

- 网页：`App.tsx` 一个 keydown 监听按表分派，原来的 ⌘F 并入。输入法组字（`isComposing` 或 keyCode 229）、带 Shift / Option、弹窗打开时都不响应；Mac 上只认 ⌘（Ctrl+B、Ctrl+F 留给文字框移动光标；原来 ⌘F 也认 Ctrl+F，这里收紧了）。⌘B 与左栏底部的展开 / 收起按钮走同一个状态（从 `Sidebar` 提到 `App` 的 `useRailExpanded()`，仍记在 `dailybot.rail`）；手机上 ⌘B 开关抽屉，⌘K 打开抽屉并聚焦搜索。展开 / 收起按钮、搜索框、新建助手带 `aria-keyshortcuts`，按钮提示文字带按键。
- Mac 客户端：菜单模板移到不加载 Electron 的 `desktop/electron/src/app-menu.ts`（测试能读）。“文件 → 新建助手 ⌘N”“显示 → 展开或收起助手列表 ⌘B / 搜索助手 ⌘K / 在聊天中查找 ⌘F”只显示按键、不向系统登记（`registerAccelerator: false`），按键由页面处理，一次只执行一次；从菜单点选时 `windows.runShortcut()` 在宿主页里重放同一个按键。“设置… ⌘,”保持登记。
- 浏览器自己占用的 ⌘N、⌘, 页面拿不到，只在 Mac 客户端里生效（Design.md 写明）；无头 Chromium 会把它们交给页面，所以 e2e 能测到。

| 检查 | 结果 |
|---|---|
| 先写的失败测试 `tests/shortcuts.test.ts` | 改代码前整个文件因模块不存在而失败；之后 11 项通过（按键映射、输入法、Mac 上的 Ctrl、控件的 `aria-keyshortcuts`、Design.md 表、菜单名字与按键、菜单不登记、点选调用页面动作、重放脚本与按键走同一条路） |
| 相关测试（shortcuts、navigation、notification-ui、presence、rail-menu、routine-delete） | 58 项通过 |
| `pnpm typecheck`、`pnpm check --style-only`、`pnpm desktop:build` | 通过 |
| `e2e-ia.mjs`、`e2e-sweep.mjs`（浅色；另跑一次深色） | 退出码 0；两次都无横向滚动、无小于 11px 的字、无控制台错误 |
| `e2e-shortcuts.mjs` | 退出码 0，`failures: []`：1280、1920、1280 深色下 ⌘B 两次展开再收起并记住、聊天输入框里按也不写入字、组字中的 ⌘B 与 keyCode 229 和 Ctrl+B 不动、⌘K 展开并聚焦搜索、⌘N 打开新建助手且其间 ⌘B 不动、⌘F 打开查找并聚焦、⌘, 打开设置的“通用”；375 浅色与深色下 ⌘B 开关抽屉、⌘K 在抽屉里聚焦搜索；全部无横向滚动、无页面错误 |
| 同一宿主上重跑 `e2e-routine-delete.mjs`（浅、深）、`e2e-dialog-focus.mjs`、`e2e-menu-keyboard.mjs`、`e2e-avatar-menu.mjs` | 全部退出码 0 |

没有在真的 Mac 客户端里点菜单：本机 `node_modules/electron` 没有下载二进制，菜单只用模板测试和 `desktop:build` 证明；客户端里的实际按键与菜单点选留给合入后在客户端上看一次。

截图（自己看过）：`shortcuts-rail-desktop.png`、`shortcuts-rail-wide.png`、`shortcuts-rail-desktop-dark.png`、`shortcuts-search-desktop.png`、`shortcuts-drawer-phone.png`、`shortcuts-search-phone-dark.png`。

三个问题：

1. 有没有两个控件去同一个地方？没有新增控件。⌘B 是展开 / 收起按钮的按键，⌘N 是 + 的按键，⌘K 只是把光标放进已有的搜索框；菜单项是同一动作的另一种触发，不是新的去处。
2. 控件名字和它打开的东西是否一致？一致。菜单名“新建助手”“搜索助手”“在聊天中查找”“设置…”与页面控件同名；“展开或收起助手列表”对应按钮的“展开助手列表 / 收起助手列表”。
3. 同一屏上有没有两套样式的面板或按钮？没有。快捷键不新增任何可见控件，只在提示文字里加了按键。

另：375 宽无横向滚动；所有动作都能只用键盘完成；搜索框得到焦点时有焦点圈（`shortcuts-search-phone-dark.png`）。
