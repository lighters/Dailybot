# 2026-10-21 夜间修复验收记录

四项修复都来自 [经验教训](lessons-learned.md)「反复出现的问题」里标“待修”的条目或今晚 B1 的已知限制；每项先复现，再修，再独立只读审阅。隔离数据目录、模拟模型。

| 提交 | 问题 | 复现 | 修复后 |
|---|---|---|---|
| `5dd5a3d` | 提问卡回答后撤回原消息：回答任务原样复制的请求仍出现在聊天接口里，排队或运行中的回答任务照常执行；“重试回复”的任务也一样 | `tests/user-questions.test.ts` 新用例：回答后、回答任务运行中撤回原消息，原来回答任务 `succeeded`、聊天接口里仍有请求原文 | 撤回沿派生链（回答任务、重试回复、它们的派生）一起撤回：用户消息撤回、`messageRecalledAt`、卡片与提议失效、运行中的停止；`tests/message-recall.test.ts` 覆盖重试回复 |
| `ee3c891` | 确认卡在确认时才发现做不成（计划已删、截止日期已过、资料已满、内容无效）只抛错，卡片一直待确认 | `tests/proposal-confirm-failures.test.ts`：原来 `confirm` 直接抛出 | 400/404/409 写成“失败 + 原因”；助手已归档时保持待确认，恢复后可确认；交办卡先检查全部内容再发送，不会发了一半再失败 |
| `30291e8` | 三个助手可能用完主助手汇总所需的请求（B1 验收里写明的限制） | `tests/store-queries.test.ts`、`tests/iteration-integration.test.ts`：上限 3 时原来汇总失败 | 主助手保留最后一次请求；剩余不足两次不再交办，报告为被拒绝，主助手照常回复 |
| `83e1189` | 设置 → 技能：编辑 A 时归档 B，A 的未保存修改消失 | `scripts/e2e/e2e-skill-editor.mjs` 在上一构建上：`draftKept: false`（[截图](../../outputs/skill-editor-20261021/skill-editor-before-20261021.png)） | 只有拥有编辑器的操作关闭它（[截图](../../outputs/skill-editor-20261021/skill-editor-archive-other-20261021.png)）；编辑器记住打开时的版本，另一台设备期间改过时保存被拒绝并提示（[截图](../../outputs/skill-editor-20261021/skill-editor-conflict-20261021.png)，[JSON](../../outputs/skill-editor-20261021/skill-editor-e2e-20261021.json)） |

| `ad2bc7b` | 搜索时密钥被拒或额度用完，助手只拿到“Capability unavailable”，设置仍显示“已连接” | `tests/web-search-service.test.ts` 新用例：原来抛出 `Capability unavailable` | 助手拿到可读原因与去哪里改；设置显示“已连接，但上次搜索失败：…”（[1280](../../outputs/search-problem-20261021/search-problem-desktop-20261021.png)、[1920](../../outputs/search-problem-20261021/search-problem-wide-20261021.png)、[375](../../outputs/search-problem-20261021/search-problem-phone-20261021.png)）；截图通过拦截 `GET /api/search` 注入失败状态（这里没有真实密钥），只证明渲染，后端路径由单元测试覆盖 |
| `09fd632` | 成果版本下拉每项末尾带 6 位任务 id 片段 | 复核 #7 时看到 | 改为“第 1 版 · 10/21 23:00”；同一分钟的两个分支自动加秒数、再加序号（`tests/result-version-labels.test.ts`） |
| `69c2e04` | 模拟模式下交办汇总写英文状态（`succeeded`） | 多助手截图 | 改为“会议助手：已完成” |

| `d59738b` | 设置计划时看不到它实际什么时候跑（R2-06 预览的一部分） | — | 表单显示接下来三次运行，到截止日期为止，输入不完整时不显示；`tests/routine-upcoming.test.ts`、`scripts/e2e/e2e-routine-preview.mjs`（[1280](../../outputs/routine-preview-20261021/routine-preview-desktop-20261021.png)、[1920](../../outputs/routine-preview-20261021/routine-preview-wide-20261021.png)、[375](../../outputs/routine-preview-20261021/routine-preview-phone-20261021.png)）；固定间隔的计划从现在算，保存后从保存时算，可能早几分钟 |

| `35a300f` | 所有记忆每次都用，“周报用三段式”也会影响写邮件（R4-01：记忆标明使用方式） | `tests/memory-conditions.test.ts`：原来没有条件字段 | 记忆可写“什么时候用”，有条件的只在请求符合时用，任务冻结条件；详情显示“适用：…”（[添加](../../outputs/memory-when-20261021/memory-when-form-phone-20261021.png)、[保存后](../../outputs/memory-when-20261021/memory-when-saved-desktop-20261021.png)，[JSON](../../outputs/memory-when-20261021/memory-when-e2e-20261021.json)）。旧记录无需迁移，回滚后有条件的记忆变成总是使用。模型是否真的按条件取舍只能用真实模型验证，未做 |

| `7cbd68f` | 新建或改过的计划要等到时间才看得到结果 | — | 计划编辑页“现在运行一次”：马上按已保存的设置跑一次，算作最近一次运行，下次时间不变；聊天写“手动运行 · 计划名 · 运行于 …”（[计划页](../../outputs/run-now-20261021/run-now-plan-desktop-20261021.png)、[手机](../../outputs/run-now-20261021/run-now-plan-phone-20261021.png)、[聊天](../../outputs/run-now-20261021/run-now-chat-desktop-20261021.png)，[JSON](../../outputs/run-now-20261021/run-now-e2e-20261021.json)）；一次性计划、上一次还没结束时不可用 |

| `992d736` | 技能改坏了没法回到以前的写法（R2-05：保留历史版本并可恢复） | — | 编辑页“历史版本”列出旧版本，“恢复这一版”存成新的一版，已提交任务的快照不变；`tests/skill-versions.test.ts`（含同名、已归档、主键查询）、`e2e-skill-history`（[375](../../outputs/skill-history-20261022/skill-history-phone-20261022.png)、[1280](../../outputs/skill-history-20261022/skill-history-desktop-20261022.png)） |

| `08f9e03` | 计划页只看得到最近一次运行（R2-10 运行记录） | — | “更早的运行（最近 N 次）”列出最多 10 次（时间、手动或定时、结果、查看），最近一次只在上面那行打开（[375](../../outputs/routine-runs-20261022/routine-runs-phone-20261022.png)、[1280](../../outputs/routine-runs-20261022/routine-runs-desktop-20261022.png)）；只列已加载聊天里的运行 |

| `2b63f17` | 计划结果里每条只有时间，看不出是手动还是定时、用了多少资料（R2-10 运行细节） | — | 每条写“10/22 01:05 · 手动 · 1 篇资料”（[375](../../outputs/inbox-detail-20261022/inbox-detail-phone-20261022.png)、[1280](../../outputs/inbox-detail-20261022/inbox-detail-desktop-20261022.png)）；失败原因仍在聊天里（审阅发现存下的失败类型会把取消标成超时，第一版的原因标签没有发布） |

| `26b5f23` | 专业助手被交办时用不上自己的技能（R2-05 作用范围） | — | 技能可勾“交办时也可用”（默认不勾），交办任务只带上这类技能并能 `use_skill` 读取；`tests/skill-versions.test.ts`、`e2e-skill-history`（[375](../../outputs/skill-history-20261022/skill-handoff-phone-20261022.png)）。审阅：没有扩大权限（`use_skill` 只读任务冻结的文字）；三个问题“否 / 一致 / 否” |

另有样式整理：助手详情（含计划、记忆、资料表单和聊天里的命令卡）的 32 处 11px 改为 12px（`--font-caption`），条目标题升到 13px；前后对照：[计划页](../../outputs/details-12px-20261022/details-12px-plan-phone-before-after.png)、[详情](../../outputs/details-12px-20261022/details-12px-details-phone-before-after.png)、[命令卡](../../outputs/details-12px-20261022/command-card-phone-before-after.png)（左改前、右改后）。

| `e0541c3` | 导入 SKILL.md 后切到别的技能编辑再取消，下一次“添加技能”还带着导入的内容 | `e2e-skill-editor` 在上一构建：`freshAfterImport: false` | “添加技能”总是从空表单开始；导入照常预填 |

另有 `3027344`（refactor）：七个工具 schema 的 `instruction` 长度限制改为引用 `INSTRUCTION_LIMITS`，行为不变。

## 验证

- 发布前回归：`pnpm recovery:drill`（隔离目录，4 个阶段 SIGKILL 后恢复）全部通过；旧的 `e2e.mjs`（F1–F5）、`e2e-message-actions`、`e2e-memory`、`e2e-results`、`e2e-skills` 在隔离宿主上全部通过；`e2e-multi-delegation` 夜里一次未复现的失败，之后在 5 个全新宿主上连续通过（共 10 次 9 通过）。第二轮回归：`e2e-rail`、`e2e-search-settings`、`e2e-result-library`、`e2e-routine`、`e2e-docs`、`e2e-attach` 通过；`e2e-unbind`、`e2e-select` 排在 `e2e-routine` 之后失败、各自在全新宿主上单独运行通过（脚本默认只有一个带来源的计划，属于运行顺序问题，不是回归）；`e2e-inbox` 需要“两个计划已经到点运行过”的宿主，普通种子不满足，在今晚开工前的构建上同样失败，不适用。

- `pnpm check`：通过（代码规则、typecheck、Tests 1442 passed、构建）。
- 技能编辑器：`e2e-skill-editor`、`e2e-ia`（3 个宽度，[ia-e2e.json](../../outputs/skill-editor-20261021/ia-e2e.json)）、`e2e-sweep`（[sweep-20261021.json](../../outputs/skill-editor-20261021/sweep-20261021.json)）在隔离宿主上通过。

## 键盘

`scripts/e2e/e2e-focus-new-controls.mjs`：计划页“现在运行一次”、技能表单“交办时也可用”复选框、“历史版本”展开，都能用 Tab 键到达并显示焦点环（[JSON](../../outputs/focus-20261022/focus-e2e-20261022.json)、[复选框截图](../../outputs/focus-20261022/focus-skill-handoff.png)）。

## 独立只读审阅

- 撤回与确认卡（同一次审阅）：要求先修交办卡“发了一半再标失败”和整段缩进；已改为拆出 `apply()`、发送前检查全部内容；同时补上重试回复、卡片只读一次、各自停止。
- 预算：可以提交；措辞统一为“助手”、预算检查移到目标检查之后、测试一行一句；“保留一次尝试”写进文档。
- 搜索失败原因（能力 + 界面）：可以提交；按意见补了“旧密钥的搜索不会把新密钥标成失败”、额度用完的单独提示、两侧测试与 1920 截图。
- 版本标签（界面）：指出同一分钟两个分支会显示成一样，已加区分与测试。
- 记忆条件（数据 / 接口 / 界面）：代码可以提交；三个问题“否 / 一致 / 否”；要求补证据白名单与本条记录（已补），并在提交正文写明兼容与回滚。
- 现在运行一次（接口 / 预算 / 界面）：可以提交；三个问题“否 / 一致 / 否”；按意见补了“上一次没结束不能再跑”（否则下一次“有变化才提醒”没有已完成的对比结果）和重试拿回原任务；自查补了一次性计划不可用。手动运行和定时运行一样进入“计划结果”并通知（有意保留：一次运行可能要几分钟）。
- 技能历史版本（数据 / 接口 / 界面）：要求先把全量读取换成按主键前缀读取（已改），补同名与已归档的测试（已补），并提示恢复会放弃表单里未保存的修改（已加）。
- 技能编辑器（界面）：三个问题答“否 / 一致 / 否”；指出编辑器存活后会用刷新后的版本号覆盖别处的修改（M1），已修并加进浏览器脚本。未改：只能同时开一个编辑器，点另一个“编辑”会丢掉当前草稿（原有行为）。

## 截图自查（技能页）

看了改前、改后、冲突三张图：没有两个控件去同一个地方（每行“编辑 / 归档”，页底“添加技能 / 从 SKILL.md 导入”各一个）；名称与动作一致；同一屏一套按钮样式（导入按钮的浅色是鼠标悬停）。

## 限制

- 全部是模拟模型 + 隔离宿主；没有在个人环境里复现或验证。
- 确认卡：资料或记忆满了也写成失败，用户腾出空间后要让助手重新生成卡片。

## 第一屏只有一个“连接模型”（2026-10-22，`b562e1b`）

在空数据目录上按首次使用者的路径看第一屏：欢迎卡片的“连接模型”和输入框上方模拟模式提示条里的“连接模型”同时出现，打开的是同一个设置，违反“一个去处只有一个入口”。现在欢迎卡片显示这个按钮时，提示条只留文字；点“先用模拟模式看看”、切到别的助手或发出第一条消息后，提示条的按钮恢复，仍是唯一的入口。

- 测试：`tests/grokbot-ui.test.ts`。隔离宿主（空数据目录）上的 `e2e-first-run.mjs` 在 1280、1920、375 三个宽度下，关闭卡片前后都只有一个连接按钮；`e2e-ia`、`e2e-sweep` 通过。改动前的截图是 `outputs/first-run-20261022/first-run-before-phone-20261022.png`，有两个按钮。
- 三个问题：之前有两个控件去同一处，现在只有一个。按钮名称与打开的设置一致。同屏只有一套样式。
- 独立 UI 审阅：无阻断问题。按它的意见，提示条的条件同时核对显示的聊天就是选中的助手，避免一个连接入口都没有；Design.md 已同步。

## 深色走查与设置页两处排版（2026-10-22，`c27ac1b`）

`e2e-sweep.mjs` 增加 `DAILYBOT_E2E_COLOR_SCHEME=dark`，用深色把各入口和设置页再走一遍。看图时发现两处与深浅色无关的排版问题：

- 设置 → 技能为空时，“还没有技能。”贴着卡片边缘，像一个压扁的胶囊。现在卡片里的说明行和普通行用一样的内边距，“正在读取…”也一样。
- 手机上，用量与预算里的“查找模型服务”换行后，输入框只有 45% 宽。现在占满整行。

改前与改后的截图都在 `outputs/settings-layout-20261022/`。浅色和深色的 sweep 都通过，e2e-ia 也通过。今晚新增的界面（排队中的助手、计划行的暂停原因与等待预算、接下来的计划运行）在深色下也看过，没有问题。

## 弹窗打开时键盘留在弹窗里（2026-10-22）

按首次使用者用键盘走查时发现：所有弹窗都标了 `aria-modal="true"`，但浏览器并不强制，Tab 会从“新建助手”“设置”“编辑助手”“撤回”“成果对比”走到后面的左栏、聊天和输入框，读屏也能读到后面的页面。现在弹窗打开时把它以外的页面设为 `inert`，关闭时还原；两个弹窗同时打开、先关掉的那个不会提前还原。成果对比原有的“关闭后焦点回到打开它的按钮”仍然有效。

- 失败测试：`scripts/e2e/e2e-dialog-focus.mjs` 改动前在 1280 和 375 下，三个弹窗都能 Tab 出去；改动后没有，关闭后不留 `inert`（`outputs/dialog-focus-20261022/`）。
- 回归：`e2e-message-actions`（撤回弹窗）、`e2e-results`（成果对比）、`e2e-skill-editor`、`e2e-focus-new-controls`、`e2e-ia`、`e2e-sweep` 通过。
- 独立只读审阅：无阻断问题；按意见加了每个元素的计数。随后补上：关闭任何弹窗后焦点回到打开它的按钮；在“新建助手”“编辑助手”里按 Escape 不再同时关掉后面的面板（以前会连同“编辑助手”按钮一起关掉）。`e2e-dialog-focus.mjs` 现在也核对焦点回到“新建助手”“编辑助手”，改动前失败。

## 菜单的键盘焦点（2026-10-22，`bdc56d2`）

键盘走查时发现两个问题：

- 输入框的 + 菜单和账户菜单打开后，焦点没有移进菜单。账户菜单的选项在页面里排在按钮前面，所以从按钮按 Tab 会直接离开菜单。
- 在菜单项上按 Escape，菜单关了，焦点却落到页面上。

现在菜单打开时焦点移到第一项，按 Escape 回到打开它的按钮。只在打开的那一刻移动焦点，重新渲染不会把焦点拉回第一项。消息上的“更多操作”菜单原本就这样做，没有改。

- 失败测试：`scripts/e2e/e2e-menu-keyboard.mjs`，改动前两个菜单都失败（`outputs/menu-keyboard-20261022/`）。
- 回归：`e2e-message-actions`、`e2e-focus-new-controls`、`e2e-dialog-focus`、`e2e-rail`、`e2e-ia`、`e2e-sweep`。
- 未改：从顶栏打开“助手详情”后，焦点仍停在聊天里。面板不是弹窗，打开时是否要移动焦点，要和设计稿的面板规则一起定，记入待办。
