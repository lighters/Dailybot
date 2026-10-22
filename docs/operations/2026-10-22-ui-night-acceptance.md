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

之前删除计划只在“编辑例行任务”子页（审阅后改名“编辑计划”）最下面。现在助手详情 → 计划的每一行在开关左边有一个红字“删除”（读屏名“删除计划“某计划””，一次性计划已运行、没有开关时也有）。它和编辑页的“删除计划”打开同一个页面内确认框：

> 删除计划“某计划”？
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
| `e2e-routine-delete.mjs` 浅色、深色 | 退出码 0；三个宽度都满足：确认文字、“取消”得到焦点（审阅后由确认键改为取消）、Escape 后面板在且焦点回到“删除”且有焦点圈、编辑页打开同一个确认、删除后计划不在而运行任务仍可读、无横向滚动、无页面错误 |

截图（自己看过）：`routine-delete-row-desktop-light.png`、`routine-delete-row-wide-light.png`、`routine-delete-row-phone-light.png`、`routine-delete-row-desktop-dark.png`、`routine-delete-dialog-desktop-light.png`、`routine-delete-dialog-phone-dark.png`、`routine-delete-focus-wide-light.png`。

三个问题：

1. 有没有两个控件去同一个地方？没有。计划行的“删除”和编辑页的“删除计划”是同一个动作，不在同一屏上；行主体仍只开编辑页，开关仍只暂停 / 恢复。
2. 控件名字和它打开的东西是否一致？一致。“删除”打开的确认框标题是“删除计划“某计划”？”，确认键也叫“删除”。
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

## 独立界面审阅后的修改

审阅结论是“改完可合入”，按六条逐一改：

1. **键盘行为只在共用钩子里写一份。** 菜单的 Escape（只关菜单、不再冒泡到页面去关抽屉或面板）、方向键 / Home / End、关闭后焦点回到打开它的控件，都移进 `web/src/popover.ts` 的 `useDismiss`；弹窗的 Escape 移进 `web/src/modal.ts` 的 `useModal(onEscape)`，“焦点回到仍在页面上、没被弹窗盖住的控件”也在这里（`focusBack`）。`RailMenu` 不再自己处理按键（原来 Escape 会被它和 `useDismiss` 各处理一次），`Sidebar` 不再按 id 找头像还焦点：打开菜单时把头像本身交给菜单。从菜单项打开的弹窗按 `menuOpeners` 找回菜单的打开者。附带的变化：账户菜单、+ 菜单、成果卡“更多”也有了方向键，Escape 只关菜单（手机上不再连抽屉一起关）。`git diff f90f028 -- web/src` 新增行里的 `'Escape'`、`isConnected`、方向键与 `.focus()` 只在这两个钩子里，另有 `App.tsx` 原样搬过来的 ⌘F 判断和 ⌘K 聚焦搜索框。
2. **“编辑助手”里置顶 / 隐藏失败写在它自己里面。** 原来写在输入框上方的错误条，被“编辑助手”的遮罩挡住。`botAction` 多一个可选的回报函数，“编辑助手”传自己的 `setError`。e2e 拦截 PATCH 造失败，确认错误在对话框里、页面上只出现一次（`avatar-menu-profile-error.png`）。
3. **撤回消息也用 `ConfirmDialog`。** 归档助手、删除计划、撤回消息是同一个组件。
4. **确认框先停在“取消”。** 三个确认框都是；单元测试查 `autofocus`，e2e 查打开后的焦点。
5. **快捷键：按住不放只算一次（`event.repeat`），菜单打开时不响应。** 单元测试与 e2e 各加一项（账户菜单打开时按 ⌘B，助手列表不动）。
6. **名字与样式。** “编辑助手”里的“归档”与右键菜单一样红字；“复制 Bot”改为“复制助手”。计划的删除统一叫“删除计划”：行上的按钮仍写“删除”，读屏名“删除计划“某计划””；编辑页按钮“删除计划”；确认框标题“删除计划“某计划”？”。

| 检查 | 结果 |
|---|---|
| 先改的测试 | `rail-menu`（复制助手、归档红字）、`routine-delete`（新名字、先停在取消）、`shortcuts`（repeat）在改代码前失败 8 项（`message-actions` 新加的“撤回停在取消”没有在旧代码上单独跑，旧组件的 autoFocus 在“撤回”）；e2e `shortcuts`（repeat）、`routine-delete`（新名字）、`avatar-menu`（“编辑助手”里的错误）在旧构建上失败 |
| 相关单元测试（shortcuts、rail-menu、routine-delete、message-actions、navigation、notification-ui、presence、side-panel、deliverable、routine-changes） | 101 项通过 |
| `pnpm typecheck`、`pnpm check --style-only` | 通过 |
| `pnpm build` 后在 4391 隔离宿主上：e2e-ia、e2e-sweep、e2e-shortcuts、e2e-routine-delete（浅、深）、e2e-dialog-focus、e2e-menu-keyboard、e2e-message-actions、e2e-avatar-menu | 全部退出码 0，`failures: []` |

重新截的图都看过：`routine-delete-*`（标题“删除计划“…”？”，焦点圈在“取消”）、`shortcuts-*`（没有变化）、`avatar-menu-profile-error.png`（错误在“编辑助手”里，“归档”红字，“复制助手”）。三个问题的回答不变：没有新增去处；名字现在三处一致（删除计划）；确认框三处同一个组件，“编辑助手”与右键菜单的危险动作同一种红字。

### 同一屏上的名字（审阅后第二个提交）

改完“删除计划”后看编辑页截图，同一屏上标题和保存还写“编辑例行任务”“保存例行任务”，删除却叫“删除计划”；“删除计划”还是灰字（`.routine-form-actions>button:not(.details-primary)` 的灰色比 `.routine-delete` 的红色更具体，红色从没生效过）。这一页与助手详情的计划区统一叫“计划”：编辑计划 / 添加计划 / 保存计划、+ 的读屏名“添加计划”、空态“还没有计划”；删除计划改成红字，与行上的“删除”一致。聊天、能力列表等别处的“例行任务”不在这一屏，没有改。相关测试（navigation、side-panel）与 e2e（routine-preview、skills 的选择器）一起改；重跑 e2e-ia、e2e-sweep、e2e-routine-delete、e2e-routine-preview、e2e-skills，全部退出码 0。

改前 / 改后对照（同一份合成数据，1280）：`before-plan-row.png` / `after-plan-row.png`、`before-plan-edit.png` / `after-plan-edit.png`、`before-profile.png` / `after-profile.png`。改前的图来自 main f90f028 的构建（`git archive` 到临时目录后构建，build-info 一步因不是 git 目录失败，不影响页面）。

## 第二次只读审阅后的修改（分支 fix/menu-keyboard-followup，main 58a20e5 之后）

1. **方向键跳过不可用的项。** 成果卡“更多”里的“已存入资料”、保存中的“不算成果”是 disabled，原来方向键会停在它前面不动；现在 `useDismiss` 只在可用、可见的项之间走，打开时也聚焦第一个可用项。e2e-result-library 在“下载文档”上按 ↓，旧构建停在“下载文档”，新构建到“按此方式定时做”。
2. **消息工具条的两个菜单完全交给 `useDismiss`。** 去掉组件自己的 Escape 与聚焦；表情、更多各自一个根（各自的按钮），所以菜单的打开者记对了，焦点回到对应按钮。`menuitemradio`（表情）也算菜单项，←→↑↓ 都能走。e2e-message-actions 新加一项：旧构建上 ↓ 不动（三次都是 👍），新构建 👍→❤️、↑↑ 到 🙏、Escape 回到“表情回应”。
3. **设置、新建助手、编辑助手、成果预览的 Escape 也走 `useModal(onEscape)`。** `useModal` 改在 window 上监听，只有最上面的弹窗响应（编辑助手上开着归档确认时，Escape 只关确认）；弹窗里开着的菜单先拿到 Escape。
4. **打开者已离开页面时焦点不再掉到 body。** 左栏当前打开的助手带 `data-focus-fallback`；`focusBack` 在打开者不可用时去那里；`useFocusRescue`（左栏）在焦点所在的头像刷新后被移除时也去那里。审阅建议“下一个或主助手”，这里用“当前打开的助手”：隐藏或归档正在看的助手后它就是主助手。e2e-avatar-menu 新加“隐藏后”“归档后”焦点在 `aria-current="page"` 的头像上，旧构建两项都失败。第一版用 layout effect 抢在菜单收起之前，把账户菜单打开的设置的焦点也带走了（e2e-dialog-focus 抓到），改为普通 effect。
5. **Design.md 的旧说法。** 入口清单与“助手侧栏”里的“例行任务开关”“例行任务编辑视图”改为计划的说法；“从成果到例行任务”里的表单改叫“添加计划”。
6. **编辑助手的标题与关闭。** 标题由“X 的工作方式”改为“编辑助手”，与打开它的按钮同名；关闭按钮读屏名“关闭编辑助手”（原来是“关闭设置”，与设置弹窗重名）。单元测试先失败。

| 检查 | 结果 |
|---|---|
| 相关单元测试（rail-menu、message-actions、navigation、settings、side-panel、shortcuts、routine-delete、notification-ui、presence、deliverable、grokbot-ui） | 139 项通过 |
| `pnpm typecheck`、`pnpm check --style-only` | 通过 |
| 旧构建上的新 e2e 检查 | avatar-menu（hide-focus、archive-focus）、message-actions（emoji-menu-keyboard）、result-library（跳过不可用项）都失败 |
| `pnpm build` 后在 4391：e2e-ia、e2e-sweep、e2e-shortcuts、e2e-dialog-focus、e2e-menu-keyboard、e2e-message-actions、e2e-routine-delete、e2e-avatar-menu；另一个宿主上 e2e-inbox-detail、e2e-results、e2e-result-library | 全部退出码 0 |

看过的截图：`avatar-menu-profile-error.png`（标题“编辑助手”）、消息表情菜单（`message-actions-reaction-menu-desktop`）、e2e-ia 三个宽度。三个问题：没有新增控件或去处；“编辑助手”现在标题与入口同名，关闭不再与设置重名；样式没有变化。

## 第三次审阅后的焦点修改（分支 fix/focus-followup）

1. **离开左栏的焦点不再被拉回。** `useFocusRescue` 在焦点移到容器外的元素时（`focusout` 带着容器外的 `relatedTarget`）忘掉上次的位置；元素被移除时没有新目标，不清。e2e-avatar-menu 新加：焦点从头像移到输入框再失焦，之后这个头像被别处隐藏，焦点不被拉进左栏。旧构建失败。
2. **落点就近。** `focusBack` 不再一律去左栏：打开者离开页面时，从它原来的祖先往外找最近、在屏幕上的 `data-focus-fallback`（左栏当前助手、聊天输入框）。聊天也用 `useFocusRescue`：撤回消息后，焦点先回到“更多”，消息随后被移除，再落到输入框。e2e-message-actions 最后撤回一条自己的消息，旧构建焦点在 body，新构建在输入框。
3. **设置打开时焦点在当前分区。** e2e-dialog-focus 对四种弹窗都检查打开后焦点在弹窗里；从链接打开的设置原来不满足。
4. **组字中的 Escape 不关东西。** `composing()`（`isComposing` 或 keyCode 229）放在 `src/contracts/shortcuts.ts`，快捷键、`useModal`、`useDismiss` 和页面自己的 Escape（关面板、抽屉）都用它。单元测试先失败；e2e-dialog-focus（四种弹窗）与 e2e-menu-keyboard（+ 菜单、账户菜单）在旧构建上失败。
5. **手机抽屉收起时不把焦点送到屏幕外的左栏。** 落点要求在屏幕上；手机上从“编辑助手”归档后焦点在输入框（e2e-avatar-menu 新加，旧构建失败）。

| 检查 | 结果 |
|---|---|
| 相关单元测试（11 个文件） | 140 项通过 |
| `pnpm typecheck`、`pnpm check --style-only` | 通过 |
| `pnpm build` 后在 4391：e2e-ia、e2e-sweep、e2e-dialog-focus、e2e-menu-keyboard、e2e-shortcuts、e2e-routine-delete、e2e-message-actions；另起宿主 e2e-avatar-menu | 全部退出码 0 |

看过设置弹窗截图：打开时“通用”带焦点圈。三个问题：没有新增控件、名字、样式。

## 触屏上的焦点落点（分支 fix/touch-focus-fallback）

1. **触屏上不把焦点落到输入框。** 撤回消息、从“编辑助手”归档后，落点原来是聊天输入框，触屏上会弹出键盘。落点改为分两种：输入框 `data-focus-fallback="pointer"`，聊天区（`.conversation`，`tabIndex=-1`，不显示焦点框）`data-focus-fallback="touch"`；`focusBack` 按 `(pointer: coarse)` 只取其一。e2e：375 触屏下撤回（e2e-message-actions）与归档（e2e-avatar-menu），焦点在聊天区；main 构建上两项都落在输入框（失败）。桌面撤回仍落在输入框。
2. **点空白处离开左栏也算离开。** `useFocusRescue` 在焦点离开容器而没有新目标（点了页面空白处）时也忘掉上次位置；浏览器对“正在被移除的元素”报告的离开不算，用移除完成后它是否还在页面上区分。e2e-avatar-menu 新加：聚焦头像、点顶栏空白处、之后这个头像被别处隐藏，焦点留在 body；main 构建上被拉回左栏（失败）。
3. **聊天内查找的 Escape 也看组字**（`composing()`，原来只看 `isComposing`，漏了 keyCode 229）。

| 检查 | 结果 |
|---|---|
| 相关单元测试 | 102 项通过 |
| `pnpm typecheck`、`pnpm check --style-only` | 通过 |
| main 构建（`git archive` 到临时目录）上的新 e2e 检查 | e2e-avatar-menu 两项失败（focus-clicked-away-stays、phone-archive-focus-not-editable）；e2e-message-actions 的 touch-recall-focus-not-editable 失败 |
| `pnpm build` 后在 4391：e2e-ia、e2e-sweep、e2e-dialog-focus、e2e-menu-keyboard、e2e-message-actions（最后）；另起宿主 e2e-avatar-menu | 全部退出码 0 |

## 无用样式与导出清理（分支 style/dead-css-sweep，不改行为）

- **CSS**：对 `web/src/*.css` 每个选择器里的类名，在 `web`、`src`、`tests`、`scripts` 的源码里按完整类名查找（`-` 算类名的一部分）。只找到 7 个没人写出的类：`status-*` 六个与 `level-2` 由 `status-${…}`、`level-${…}` 拼出（命令卡、提问卡、Markdown 标题），保留；真正无人使用的只有 `.library-note-content`（资料正文用的是 `.details-note-content`），删掉这一条。
- **导出**：`web/src` 里只在定义文件中出现的 13 个导出去掉 `export`（`ProposalCardProps`、`SettingsSection`、`RailMenuItem`、`CapabilityState`、`CapabilityItem`、`NEAR_BOTTOM_PX`、`CreationIntent`、`EventHandlers`、`LIBRARY_FILE_BYTES`、`LIBRARY_FILE_CHARACTERS`、`LibraryTextImport`、`StarterIcon`、`Starter`），都在本文件里用到，定义保留。图标表里没有无人使用的图标。Polish 一节没有无用规则，未动。
- **style-dump.mjs 更新**：旧脚本点的是早已删掉的“详情页签”，跑不起来。改为 13 种不依赖模型运行时序的状态（聊天、成果、助手详情各有浅色与深色；资料正文、成果面板、设置“通用”“用量”；手机聊天、成果、详情），每个可见元素多记边框色、内边距、最大高度、溢出与 display，并在减少动态效果下取（第一次比对时开关正在过渡，背景色不同）。

| 检查 | 结果 |
|---|---|
| style-dump：main 7c61470 的构建 vs 本分支，同一种子、各起隔离宿主 | 13 种状态、2,959 个元素、0 处不同（`outputs/ui-night-20261022/css-sweep-diff.json`） |
| e2e-ia、e2e-sweep（本分支） | 退出码 0 |
| e2e-sweep 截图逐像素比对（浅色、深色，1280 与 375 的聊天、详情、成果、设置） | 设置两页、浅色聊天与成果为 0；其余几十到几百个像素，都在消息时间（两次种子相差一分钟）和开关滑块（截图时正在过渡）上，已放大核对 |
| `pnpm typecheck`、`pnpm check --style-only` | 通过 |
