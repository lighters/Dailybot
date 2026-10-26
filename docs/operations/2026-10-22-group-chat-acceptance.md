# 助手群聊（方向 A · 主助手主持）验收 · 2026-10-22

状态：已经 [PR #25](https://github.com/lighters/Dailybot/pull/25) 合入 `main`（`1904917`，2026-10-23），自 [v0.20261023.4](https://github.com/lighters/Dailybot/releases/tag/v0.20261023.4) 起随客户端发布。2026-10-26 用户确认：方向 A（主助手主持），新建入口、收尾规则与成员上限三项都按推荐（见[设计第 11 节](../design/2026-10-22-group-chat-design.md#11-本轮采用的实现2026-10-23-授权合入)）。以下各轮证据只有 Faux 与隔离宿主，没有真实模型调用。

## 范围

按[群聊设计](../design/2026-10-22-group-chat-design.md)与[调研](../research/2026-10-22-group-chat.md)的方向 A 实现（D2）：

| 步骤 | 提交 | 内容 |
| --- | --- | --- |
| 1 合同与存储 | `f0c6f21` | `group-chat` / `group-chat-rev` 记录，`TaskRecord` 可选群字段，迁移 12（`records.group_id` 生成列 + 索引），`listWhere({ groupId })` |
| 2 群服务 | `527c428`、`f064cd8` | 建群、改名、改成员、归档；发送与准入、你的消息、Outbox 同一事务，`group-send:<群>:<请求>` 幂等；一次一条（409）；冻结成员与群记录 |
| 4 工具来源 | `df49d38` | 来源 `group` 只开放读工具与 `delegate_to_bot`；主持与成员的指令 |
| 3 交办接入 | `7874f6b` | `HandoffService.admit` 接受群消息，按冻结的 @ 交办，成员 prompt 固定为原文；不新增 agent loop；提议卡确认后在群里 @ |
| 5 HTTP | `15230a1` | `/api/groups*`，schema 校验；群消息撤回 |
| 6 恢复 | `a513ea6` | `scripts/group-chat-worker.ts` 与 K1–K5 强杀演练 |
| 7 界面 | `4f935f8`、`98aee5f` | 入口清单先改；左栏“新建”菜单、群条目、群对话、@ 列表、停止、群聊详情 |
| 自查修复 | `1cf93f4` | 群忙时确认提议卡不再永久失败（保持待确认）；撤回的群消息连同成员回复都不进入之后的群记录 |
| 8 文档 | `1ce846e` | Design.md、详细设计 2.2、ROADMAP、runbook、本记录 |

### 审阅后的第二轮（两份独立审阅：运行时“同意，需修改”；界面“分支上通过，合入前修”）

| 提交 | 内容 |
| --- | --- |
| `304a1e4` | 合并 `main`（快捷键、头像右键菜单、共用键盘钩子、连接器）。左栏仍是一个“新建”按钮、打开两项菜单；⌘N 仍直接打开“新建助手”对话框，不经过菜单，`aria-keyshortcuts` 与“⌘N”提示移到菜单里“新建助手”一项（Design.md 快捷键）；e2e-shortcuts / e2e-dialog-focus 改读菜单项 |
| `8776f2f` | 新建 / 编辑群聊的 Escape 走 `useModal(onEscape)`；@ 列表是 combobox（输入框 `role=combobox`、`aria-expanded`、`aria-controls`，选项 `tabIndex=-1`），Escape 留在组件里并写明原因（共用的 `useDismiss` 让菜单项拿焦点，combobox 的焦点要留在输入框）；选中的群条目带 `FOCUS_FALLBACK` |
| `046b8ed` | 确认卡发出的群消息记下卡片（`groupCardId`），群里与冻结的群记录都写“你确认的交办”；卡上目标合起来超过 8000 字或目标成员已被移出时卡片失败并写明原因；撤回会清空之后引用了成员回复的引用文字；`GET /api/tasks/:id` 不再返回冻结的群记录 |
| `6aa9d78` | `listWhere` 加 `topLevel`，“最近运行”与“进行中”按查询取；主助手单聊过滤群里的卡片改为一次查询 |
| 本提交 | 回滚检查改为 `group_id IS NOT NULL`（主持与成员都算）并列为回滚前必做；撤回的决定、成员工具、确认卡标注写进设计；本记录与经验教训 |

（第 3、4 步的提交顺序对调：先放开工具来源，交办接入的运行时测试才能在它的提交里通过。）

## 与设计的差异（实现时的决定，供审阅）

- **提议卡确认 = 在群里发一条 @ 消息**：没有 @ 时主持生成的“交给某某？”卡，确认后不是把成员接进已经结束的那条消息，而是以你的名义在群里发一条 @ 这些成员的消息（内容是卡上的目标，请求标识 `proposal-delegate:<卡>`，重复确认返回同一条）。这样走同一个准入、冻结与顺序，只是群里多一条你的消息。
- **群里不开放 `ask_user`**：群对话还没有接入提问卡界面，开放后主持提问会让这条消息一直等回答；先关闭，写进设计。
- **输入框没有 +**：方向稿有 +，但群消息暂不支持附件与常用任务，没有真实动作就不放按钮。
- **群消息不进“成果”**：成果面板“打开”跳到助手单聊里的消息，群消息不在那里；先不记录，成员的子任务本来也不记。
- **只 @ 一位且成功时**，主持仍发一次收尾请求（回复以 `【无需收尾】` 开头、不显示），所以单人 @ 是 3 次请求，与设计表一致。
- **回复群里某条成员消息**：引用冻结进父任务（与单聊相同），成员子任务不带引用。
- **成员的工具**：成员子任务仍是交办子任务（`origin: delegation`），工具与单聊交办相同，包括用户开放本机执行时的 `run_command`；群的允许清单只约束主持。
- **撤回（审阅后决定）**：撤回的消息连同主持与成员的回复都不再进入之后的群记录，之后引用了这些回复的消息失去引用文字；已冻结进别的任务的群记录不改写（模型当时读到的内容，与单聊 history 相同），但接口不再返回。

## 可复现验证

```sh
pnpm typecheck && pnpm check --style-only
pnpm vitest run tests/group-chat-*.test.ts tests/navigation.test.ts tests/tool-registry.test.ts
pnpm check --base add6c2b        # 完整检查，本记录末尾有结果
pnpm build
S=$(mktemp -d)
node --import tsx scripts/e2e/seed.mts "$S" > "$S/seed.json"
DAILYBOT_PORT=4394 node --import tsx scripts/e2e/slow-host.mts "$S" 1500 3 &   # 回复慢到能停下第一位成员
export DAILYBOT_E2E_BASE=http://127.0.0.1:4394
node scripts/e2e/e2e-ia.mjs outputs/group-chat-impl-20261022
node scripts/e2e/e2e-sweep.mjs x outputs/group-chat-impl-20261022
DAILYBOT_E2E_COLOR_SCHEME=dark node scripts/e2e/e2e-sweep.mjs x <临时目录>   # 深色，取一张
```

本次 `DAILYBOT_E2E_PLAYWRIGHT` 用本机 npx 缓存里的 playwright-core，`DAILYBOT_E2E_CHROME` 用 `/Applications/Google Chrome.app`；宿主在 4394，结束后已停止；没有使用 `~/Library/Application Support/Dailybot` 或 4317 上的服务。

## 结果（隔离目录、Faux）

### 行为测试

- `tests/group-chat-store.test.ts`（4）：旧库升级到 12 先写 `product-v11-*.sqlite` 备份、旧记录保留、按群读任务走 `records_kind_group`；上一版打开 12 版库照常运行；迁移中途失败整体回滚（版本仍 11、没有 `group_id` 列）；每次保存群都留一份版本。
- `tests/group-chat-service.test.ts`（5）：建群校验（1–3 位、不能加主助手或归档助手、重复、名字长度、同一请求标识返回同一群）；@ 只能是成员、去重保序、主助手的 @ 不算；消息写进 `group:<id>`、不写进主助手单聊；同一请求标识重放、内容不同 409；一次一条（409），进行中改成员与归档被拒、改名可以；冻结群记录 20 条、每条 2000 字、合计 8000 字、跳过撤回与系统行；归档后不能发。
- `tests/group-chat-instructions.test.ts`（3）、`tests/tool-registry.test.ts`（新增 2）：来源 `group` 只有 `delegate_to_bot`、资料读取、读网页/搜索（随能力）、天气、`simulate_work`（离线）；没有 `create_bot`、`manage_routine`、`search_conversations`、`propose_memory`、`library_write`、`propose_skill`、`run_command`、`ask_user`、连接器工具。
- `tests/group-chat-runtime.test.ts`（8）：群忙时确认提议卡抛 409、卡仍待确认、结束后确认成功；撤回的消息与成员回复不进入下一条消息的群记录；@ 两位依次各回一条、后者 `priorDelegations` 有前者、成员 prompt 是原文、`history` 为空、成员与主助手单聊都没有消息、共 4 次请求；只 @ 一位不显示收尾、原文留在任务；没有 @ 只有主持回答，文字点名只生成提议卡，确认后在群里 @ 那位成员、再确认返回同一条；预算 3 次时第二位“没有开始”、主持仍收尾；停一位只停它、第二位照常、主持收尾；停整条消息家族全停、之后能再发；归档的群不能再交办。
- `tests/group-chat-http.test.ts`（3）：建群 201、发消息 202、进行中再发 409、群对话 4 条消息、聊天列表不带冻结群记录、主助手单聊为空；schema 拒绝 0 位或 4 位成员、41 字群名、5 个 @；非成员 403；旧版本号 409；不存在 404；撤回群消息与停止意图一起保存、原文不再返回。
- `tests/navigation.test.ts`（新增 3）：群对话顶栏只有菜单和 `.group-heading`；左栏每个群一个 `.group-item`、排在助手之后，“新建”一个按钮、菜单两项；群聊详情无标题行、身份卡是群名、顺序固定、无页签。

### SIGKILL 演练（`tests/group-chat-recovery.test.ts`，worker 进程 + SIGSTOP 定点 + SIGKILL，再起一个宿主恢复同一目录）

| 杀点 | 结果 |
| --- | --- |
| K1 消息与会话已保存、主持还没请求 | 只有一个父任务与一条你的消息；同一请求标识重发返回同一任务；恢复后两位成员与收尾各一条 |
| K2 第一位已准入 | 第一位仍是原来的任务（同一 id），回复只写一次；第二位在它之后准入，`priorDelegations` 有第一位 |
| K3 第一位已回复、第二位已准入 | 第一位只有 1 次请求、不重跑；全部 4 次请求状态都是 `done`；群消息不重复 |
| K4 停止意图已保存 | 父任务与第一位保持已取消，第二位从未准入，Outbox 已结清，只有主持那 1 次请求，群里只有你的消息 |
| K5 收尾请求进行中 | 收尾只出现一次、两位成员的回复不变；中断的那次请求记为 `interrupted` 仍计入（主持：done、interrupted、done） |

### 隔离宿主（slow-host，Faux，每秒 3 个模拟 token）

- `e2e-ia.mjs`：退出码 0，1280 / 1920 / 375 全部通过，[ia-e2e.json](../../outputs/group-chat-impl-20261022/ia-e2e.json)。新增规则：“新建”一个按钮、菜单“新建助手、新建群聊”；左栏一个群条目；群对话顶栏只有菜单与群名、没有 `.bot-heading`；群名打开群聊详情，标签“群聊详情”、无标题行、身份卡是群名、只按下群名、一个关闭、无页签、顺序“成员 谁在什么时候说话 最近运行”、“添加助手”子页有返回、再点关闭。
- `e2e-sweep.mjs`：退出码 0，[sweep-20261021.json](../../outputs/group-chat-impl-20261022/sweep-20261021.json)：全部状态无横向滚动、无小于 11px 文字、无露出的文件框、无控制台错误。群聊流程：键盘在 @ 列表选第一位、再 @ 第二位、发送；第一位“正在输入… · 停止”时点停止；结束后第一位那行“已停止”，群里只有研究助手和 Daily（收尾写“会议助手：已停止；研究助手：已完成”）。深色同样通过（[dark-sweep.json](../../outputs/group-chat-impl-20261022/dark-sweep.json)）。
- `e2e-dialog-focus.mjs`：“新建”菜单打开“新建助手”对话框后，Tab 不出对话框、关闭后焦点回到“新建”，桌面与手机都通过。

截图（`outputs/group-chat-impl-20261022/`）：群对话 [1280](../../outputs/group-chat-impl-20261022/ia-群聊-desktop.png) · [1920](../../outputs/group-chat-impl-20261022/ia-群聊-wide.png) · [375](../../outputs/group-chat-impl-20261022/ia-群聊-phone.png)；群聊详情 [1280](../../outputs/group-chat-impl-20261022/ia-群聊详情-desktop.png) · [1920](../../outputs/group-chat-impl-20261022/ia-群聊详情-wide.png) · [375](../../outputs/group-chat-impl-20261022/ia-群聊详情-phone.png) · [深色 1280](../../outputs/group-chat-impl-20261022/dark-group-details-desktop.png)；新建菜单 [1280](../../outputs/group-chat-impl-20261022/ia-新建-desktop.png) · [375](../../outputs/group-chat-impl-20261022/ia-新建-phone.png)；@ 列表 [1280](../../outputs/group-chat-impl-20261022/sweep-group-mention-desktop.png) · [375](../../outputs/group-chat-impl-20261022/sweep-group-mention-phone.png)；成员正在输入 [1280](../../outputs/group-chat-impl-20261022/sweep-group-typing-desktop.png) · [375](../../outputs/group-chat-impl-20261022/sweep-group-typing-phone.png)；停止一位后 [1280](../../outputs/group-chat-impl-20261022/sweep-group-done-desktop.png) · [375](../../outputs/group-chat-impl-20261022/sweep-group-done-phone.png)；新建群聊对话框 [1280](../../outputs/group-chat-impl-20261022/sweep-new-group-dialog-desktop.png) · [375](../../outputs/group-chat-impl-20261022/sweep-new-group-dialog-phone.png)。

### 完整检查

- 第二轮后（`6aa9d78`，含合并的 `main`）：`pnpm check --base add6c2b` 通过——代码规则、typecheck、Test Files 207 passed、Tests 1999 passed、构建。

- `pnpm check --base add6c2b` 第 1 次（存储与运行时完成后，`a513ea6`）：通过——代码规则、typecheck、Test Files 193 passed、Tests 1794 passed、构建。
- 第 2 次（界面完成后，`4f935f8` + 文档）：1 项失败——`tests/zh-labels.test.ts` 断言面板只有“助手详情、成果”，入口清单新增“群聊详情”后按预期更新（`98aee5f`）；其余 192 个文件、1796 项通过，规则与构建通过。
- 之后的 `98aee5f`、`1cf93f4` 与文档只跑了相关测试（群聊全部 9 个文件含强杀演练、multi-delegation、message-recall、proposal-*、zh-labels、navigation）、`pnpm typecheck`、`pnpm build`、`pnpm check --style-only`；按夜间约定（机器共享）完整检查只跑两次，合入前请协调者再跑一次 `pnpm check --base add6c2b`。

### 第二轮的隔离宿主（新数据目录，slow-host，端口 4394，用完已停）

- `e2e-ia.mjs` 退出码 0（1280 / 1920 / 375）；`e2e-sweep.mjs` 浅色与深色退出码 0，无横向滚动、小字、文件框或控制台错误，群聊流程同上（第一位“已停止”，只有研究助手与 Daily 回复）。
- `e2e-shortcuts.mjs` 退出码 0：⌘N 打开新建助手、弹窗打开时 ⌘N 不响应，“新建”菜单里“新建助手”一项 `aria-keyshortcuts=Meta+N`。
- `e2e-dialog-focus.mjs` 退出码 0。
- 确认卡：[卡片待确认](../../outputs/group-chat-impl-20261022/card-pending-desktop.png)、[确认后](../../outputs/group-chat-impl-20261022/card-confirmed-desktop.png)——发出的消息标签是“你确认的交办”，卡片写“已在群里交给「研究助手」”。截图已刷新。

### 第三轮：再次合并 `main`（38425ac）

| 提交 | 内容 |
| --- | --- |
| `441f6b1` | 合并 `main`（飞书 / 企业微信 / 大圆 / Notion / IMAP 连接器、按链接授权、设置 → 权限、扫码登录、`useFocusRescue` 就近回退、`composing()` 的 Escape 防护、触屏回退、死代码清理）。保留 main 的钩子语义与“新建”菜单的决定；`FOCUS_FALLBACK` 不再导出，选中的群条目和助手条目一样直接写 `data-focus-fallback`；e2e-ia 的群规则排在 main 的“权限”规则之前 |
| `dc86ef1` | 群输入框的按键收进 `composerKey()`：输入法组字时（`isComposing` 或 keyCode 229）Escape、Enter 都不处理，组字确认候选词不会关掉 @ 列表或发出消息；群对话框本来就用 `useModal(onEscape)`，已有同样的防护 |

- `pnpm check --base main`（一次）：通过——代码规则、typecheck、Test Files 212 passed、Tests 2080 passed、构建。
- 新数据目录的隔离宿主（slow-host，端口 4394，用完已停）：`e2e-ia.mjs`、`e2e-sweep.mjs`（浅色与深色）、`e2e-shortcuts.mjs`、`e2e-dialog-focus.mjs` 退出码都是 0；扫描无横向滚动、小字、文件框或控制台错误；群聊流程同上；确认卡截图重拍，标签仍是“你确认的交办”。受影响的截图（ia-*、sweep-group-*、新建菜单与对话框、深色群聊详情、确认卡）已刷新并看过：合并后左栏、群对话、群聊详情与新建菜单的样子没有变化，“新建助手”一项仍写“⌘N”。

### 第四轮：再次合并 `main`（8a2cfa8）

| 提交 | 内容 |
| --- | --- |
| `99fbd61` | 合并 `main`（连接器卡片发送前可改正文、授权标题、企业微信账号资源、邮件触发的计划与 `manage_routine` 的触发器、注册表 `outbound` 标记与 `mailSnapshot` 工具规则、带改写记录的 history）。`web_fetch`、`web_search`、`weather_forecast` 保留群的允许清单并带上 main 的 `outbound`；邮件规则独立，群任务不带邮件；群消息仍没有 history（也不带改写记录）；聊天列表同时去掉冻结群记录与邮件快照。确认接口新增的 `editedText` 只用于发送到外部应用的卡，群里的交办卡不受影响（截图里交办卡没有“修改”） |
| `570757a` | 与 main 的确认处理一致：卡被拒时把错误留在卡上（重新抛出），群对话无论成败都重新读取，服务端刚标为失败的卡（太长、成员已移出）不会一直显示待确认 |

- `pnpm check --base main`（一次）：通过——代码规则、typecheck、Test Files 218 passed、Tests 2167 passed、构建。
- 新数据目录的隔离宿主（slow-host，端口 4394，用完已停）：`e2e-ia.mjs`、`e2e-sweep.mjs`（浅色与深色）、`e2e-shortcuts.mjs`、`e2e-dialog-focus.mjs` 退出码都是 0；扫描无横向滚动、小字、文件框或控制台错误；群聊流程同上（第一位“已停止”，研究助手与 Daily 回复）。受影响的截图（ia-*、sweep-group-*、新建菜单与对话框、深色群聊详情、两张确认卡）已重拍并看过，与上一轮一致；确认卡发出的消息标签仍是“你确认的交办”。

## 三个问题（AGENTS.md「界面改动」）

第二轮截图逐张看过：新建菜单里“新建助手”一项写“⌘N”、按钮本身只写“新建”，不重复入口；确认卡发出的消息与你打的字用不同标签区分（气泡样式相同，靠标签区分，是否另换样式留给用户看图决定）。以下是第一轮的答案，第二轮仍成立。

上面的截图逐张看过：

1. **有没有两个控件去同一个地方**：没有。群条目 → 群对话；群名 → 群聊详情；“新建” → 菜单（新建助手 / 新建群聊各一项）；成员行的“停止”只停它，输入框上方“停止这条消息”停整条，二者去处不同。群里没有“交给助手”（用 @ 代替），聊天顶栏没有工具按钮。看图时发现的一处：手机抽屉里点“新建群聊”后抽屉没有收起、压在对话框上，已改为选菜单项时先收起抽屉（新建助手同样）。
2. **控件名字和它打开的东西是否一致**：一致。群名打开以群名为身份卡、标签为“群聊详情”的面板；“新建群聊”打开标题“新建群聊”的对话框；“编辑群聊”打开标题“编辑群聊”的对话框；“添加助手”子页标题“添加助手”、“全部 N ›”子页标题“工作记录”。
3. **同一屏有没有两套样式的面板或按钮**：没有。群聊详情复用助手详情的身份卡、`panel-card`、`panel-row`、`panel-more` 与圆形“返回详情”；“新建”菜单复用输入框 + 菜单的样式；对话框复用新建助手的对话框；成员“正在输入… · 停止”复用任务行的停止按钮；消息气泡与助手单聊相同，只多了头像与名字一行。

## 回滚

- 迁移 12 只加生成列与索引；上一版打开 12 版库不迁移、照常运行（测试覆盖打开与读单聊）。
- 代码阅读（未运行旧版本二进制）：旧版本按 `bot_id` 读消息，`group:<id>` 的消息不会出现在任何助手聊天或检索里；旧版本的工作记录会列出主助手名下的群任务；成果面板的启动补齐会把群消息里成功的主持回复记成主助手的成果（打开时找不到消息，不报错）。
- **回滚前必做**：停止宿主后运行下面的检查，结果必须是 0（主持的群消息与成员子任务都算）；不是 0 就先用当前版本在群里停止，或改用备份恢复。旧版本会把排队的群任务当主助手单聊执行，回复写进主助手单聊，交办被拒（旧版本只接受 `origin: chat`）。

  ```sh
  sqlite3 <数据目录>/product.sqlite "SELECT count(*) FROM records WHERE kind='task' AND group_id IS NOT NULL AND status IN ('queued','running')"
  ```
- 需要完全回到 11 版：停止宿主，用 `<数据目录>/backups/product-v11-<时间>.sqlite` 覆盖 `product.sqlite` 并删掉旁边的 `product.sqlite-wal`、`product.sqlite-shm`，再启动旧版本；备份之后的所有改动（不只群聊）会丢失。

## 交给独立审阅的点

- **授权**：群消息唯一的交办授权是提交时冻结的 `groupMentions`（结构化 id，不解析文字）；`delegate_to_bot` 在群里有 @ 时必须正好是这些成员且顺序一致，否则拒绝；没有 @ 时只能生成提议卡且目标必须是本群成员；`HandoffService.parent()` 再核对群仍 active、任务助手是群主持。确认提议卡等于以用户名义发一条 @ 消息——请审这一步是否合适。
- **工具面**：来源 `group` 的允许清单（`src/tools/registry.ts` 的 `READ_WITH_GROUP`、`CHAT_AND_GROUP`）；群任务冻结的 `connectorGrants` 为空；`search_conversations` 对群任务另有服务端拒绝。
- **上下文隔离**：成员子任务 `history` 为空、只有冻结的群记录（最多 20 条 / 8000 字）、主持的资料快照和前面成员的结果；不写进成员单聊；群记录里的“你/助手名”来自消息与任务快照。
- **预算**：没有新预算种类；父子共用 `maxRequests`、`familyCalls` 统计、`RequestBudget.reserve` 在每次请求前持久预留；准入下一位前要求剩 1 + `SUMMARY_RESERVED_REQUESTS`；K5 证明中断的收尾请求仍计入。
- **一次一条**：`inProgress` 检查在 `store.once` 的事务里；进行中改成员 / 归档被拒；改名允许（不改变已冻结的成员）。
- **存储**：迁移 12 的回滚与备份见上；`put(GROUP_KIND)` 同时写版本记录与 `group.updated` 事件。
- **HTTP**：`/api/groups*` 的 schema 上限引用命名常量；撤回走 `TaskService.recall(host, messageId, group:<id>)`，消息与停止意图同一事务。

## 限制

- 四个待选项已由用户确认（2026-10-26），与已合入的实现一致。
- 只有 Faux：没有真实模型的两位成员小型验收（设计第 10 节），真实模型对 @ 规则、【无需收尾】标记与提议卡的遵守未验证。
- 截图来自隔离宿主的合成数据；Mac 客户端与实体手机未操作；手机只验证 375px 渲染。
- 成员在群里“正在输入”与停止只在慢宿主上截到；真实速度下成员可能在点停止前就答完，这时停止不改变结果（任务已结束）。
- 群里暂不支持附件、常用任务、提问卡和成果记录（见“与设计的差异”）；群的左栏条目在折叠时没有悬停提示（用原生 `title`）。
