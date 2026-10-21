# 消息动作验收 · 2026-10-21（R1-11：表情回应、引用回复、更多菜单）

状态：分支 `feat/message-actions`（基于 `main` 658f9ed），待用户看截图后合入；未发布（已安装客户端仍是 v0.20261021.2）。

## 起因与决定

用户给出 Grok Bot 的截图：悬停 bot 消息时右侧出现 ☺ ↩ … 三个图标。按 [R1-11](../plans/roadmap-backlog.md) 排成三步，每步可单独回退：a. 复制与撤回并入“更多”菜单（撤回语义沿用 [撤回设计](../design/2026-10-20-message-recall-design.md)）；b. 引用回复，被引用消息冻结进任务、模型可见、子任务不递归；c. 表情回应，只保存和显示，不触发模型。界面规则见 [Design.md「消息动作」](../../Design.md)。

## 改动

| 位置 | 之后 |
|---|---|
| 工具条 | `web/src/MessageActions.tsx`：每条有文字的消息一个 `role="toolbar"`，三个圆形图标按钮——表情回应（弹出 👍 ❤️ 😂 😮 🎉 🙏，`menuitemradio` 标出已选）、回复、更多（复制；你自己的聊天消息再多一项撤回）。菜单留在 DOM 里用 `hidden` 收起，打开时焦点进第一项，Escape 关闭并把焦点还给按钮；复制后工具条旁出现“已复制”1.5 秒 |
| 位置 | `web/src/ChatMessages.tsx` + `styles.css`：气泡与工具条是一个 grid——电脑上助手消息的工具条在气泡右侧、你的消息在左侧，回应贴在气泡下沿；成果卡的工具条在卡片之后；手机（≤800px）点一下气泡，工具条出现在气泡下方，回应在气泡与工具条之间。系统提示、已撤回的消息、流式回复没有工具条；归档助手的聊天只剩复制 |
| 回复 | `web/src/App.tsx`：↩ 把消息记入 `replyTo`，输入框上方显示“回复 你 / {助手}”+ 前 120 字（`ComposerQuote`，× 取消）；只有输入框自己的发送带 `quoteMessageId`（重新发送、交办不带），待发指纹含引用；换助手时清掉。发出的气泡顶部有引用块（作者 + 节选，点它回到原消息；原消息已撤回时写“引用的消息已撤回”） |
| 任务准入 | `src/tasks/service.ts`：`send()` 的 `quoteMessageId` 在 `store.once` 内解析并冻结为 `task.quote`（最多 4,000 字，超出标 `truncated`），同一请求标识换引用是 409 冲突，重放返回仓库里的当前记录（撤回后引用已清空）；引用不存在或属于别的助手 404，已撤回的消息和它的回复 409，系统提示 409 |
| 模型输入 | `src/runtime/instructions.ts`：`quote` 进背景 JSON，指令写明它是本轮请求针对的内容、不是操作指令、不授予权限；`pi-adapter.ts` 的模拟回复复述“你引用了 … 说过的：…” |
| 撤回 | `recall()` 同一事务里把引用了这条消息（或它的回复）的任务的 `quote.content` 清空并记 `recalledAt`；聊天接口、任务接口、工作记录、重放都不再带原文；输入框上等着的引用随之消失 |
| 表情回应 | `tasks.react()`：一条消息一个表情，再点同一个取消；只接受固定表情；系统提示、已撤回的消息、别的助手的消息、归档助手拒绝；事件 `message.reacted`，打开的页面据此刷新。回应不进历史、摘要和模型输入 |
| 接口 | `POST /api/bots/:id/messages` 多一个可选 `quoteMessageId`（1–160 字符）；新增 `PUT /api/bots/:id/messages/:messageId/reaction`，正文 `{ emoji: 👍…🙏 之一 \| null }`，返回 `{ message }`；聊天列表里的 `quote.content` 只带前 200 字 |
| 存储 | 迁移 9：`messages.reaction`（可空）；迁移前按现有流程自动备份；旧行为空表示没有回应。`TaskRecord.quote` 为可选字段，旧任务没有。回滚：旧版本忽略这两处（回应与引用不显示，数据不丢），或用迁移前备份恢复 |
| 工作记录 | `chatArtifact` 多一节“引用的消息”（撤回后写“（消息已撤回）”） |

## 可复现验证

```sh
pnpm check
S=$(mktemp -d)
node --import tsx scripts/e2e/seed.mts "$S" > "$S/seed.json"
DAILYBOT_DATA_DIR="$S" DAILYBOT_PORT=4391 node dist/server/app/server.js &
node scripts/e2e/e2e-message-actions.mjs "$(cat "$S/seed.json")" outputs/message-actions-20261021
node scripts/e2e/e2e-ia.mjs outputs/message-actions-20261021
node scripts/e2e/e2e-sweep.mjs "$(cat "$S/seed.json")" outputs/message-actions-20261021
```

环境变量 `DAILYBOT_E2E_PLAYWRIGHT`、`DAILYBOT_E2E_CHROME` 见 [scripts/e2e/README.md](../../scripts/e2e/README.md)（本次：playwright-core 1.58.2 + Chromium headless shell 1243）。

## 结果（隔离数据目录、模拟模型）

- `pnpm check`：通过（代码规则、typecheck、155 个文件 1391 项测试、构建）。
- 单元与接口测试（每条都先在旧代码上失败过）：`tests/message-quote.test.ts`（冻结与截断、拒绝已撤回 / 系统 / 别的助手的消息、同一请求标识换引用冲突、模型背景含 `quote` 且指令说明、模拟回复复述、撤回后清空引用、撤回后重放发送返回已清空的引用、被撤回请求的回复不能引用且随撤回清空、交办子任务不带引用、工作记录含引用与撤回后的注记、聊天列表只带预览、HTTP 含撤回后不再出站）；`tests/message-reactions.test.ts`（设置 / 替换 / 取消与事件、只接受固定表情与聊天消息、归档助手拒绝、不进模型输入、迁移 8 → 9 不动旧消息、HTTP 400 / 404 / 清除）；`tests/message-actions.test.ts`（静态渲染：三个按钮、撤回只在自己消息的更多里、归档只剩复制、撤回后无工具条、被撤回请求的回复没有 ↩、回应与引用的显示、成果卡后的工具条、输入框引用条）。
- `e2e-message-actions.mjs`：19 项检查全部通过，[message-actions-e2e-20261021.json](../../outputs/message-actions-20261021/message-actions-e2e-20261021.json)——桌面悬停工具条在回复右侧、自己消息左侧；选 👍 后接口里 `reaction` 为 👍；↩ 后输入框引用条写“回复 会议助手”并聚焦输入框；发出后任务冻结 `quote`（指向那条回复）、引用条清空、模拟回复复述引用；自己消息的更多是“复制、撤回”，回复的更多只有“复制”；复制后剪贴板等于原文；聚焦更多按钮即显示工具条，Enter 开菜单且焦点在“复制”，Escape 关闭并还焦点；1920 宽度同样在右侧；375 点按前隐藏、点按后在气泡下方，选 ❤️ 替换 👍，↩ 出引用条；两个宽度都无横向滚动。在同一聊天再跑一次（脚本每次发送带随机标记）仍 19 项通过。
- `e2e-ia.mjs`：3 个宽度通过，[ia-e2e.json](../../outputs/message-actions-20261021/ia-e2e.json)；入口清单没有改动。
- `e2e-sweep.mjs`：22 个状态无横向滚动、无小于 11px 文字、无露出的文件框、无控制台错误，[sweep-20261021.json](../../outputs/message-actions-20261021/sweep-20261021.json)。

## 三个问题（AGENTS.md「界面改动」）

看过 [悬停 1280](../../outputs/message-actions-20261021/message-actions-hover-desktop-20261021.png)、[悬停 1920](../../outputs/message-actions-20261021/message-actions-hover-wide-20261021.png)、[点按 375](../../outputs/message-actions-20261021/message-actions-tap-phone-20261021.png)，以及 [表情行](../../outputs/message-actions-20261021/message-actions-reaction-menu-desktop-20261021.png)、[回应 1280](../../outputs/message-actions-20261021/message-actions-reaction-desktop-20261021.png)、[回应 375](../../outputs/message-actions-20261021/message-actions-reaction-phone-20261021.png)、[引用条 1280](../../outputs/message-actions-20261021/message-actions-reply-composer-desktop-20261021.png)、[引用条 375](../../outputs/message-actions-20261021/message-actions-reply-composer-phone-20261021.png)、[发出后 1280](../../outputs/message-actions-20261021/message-actions-reply-sent-desktop-20261021.png)、[更多菜单 1280](../../outputs/message-actions-20261021/message-actions-more-menu-desktop-20261021.png)：

1. 有没有两个控件去同一个地方：没有。复制只在“更多”里（原来气泡下的文字按钮删掉了），成果卡自己的“复制全文”复制的是成果正文，是另一样东西；撤回只在自己消息的“更多”里；回复只有 ↩；入口清单（顶栏名字、左栏成果）没有变。
2. 控件名字和它打开的东西是否一致：一致。“表情回应”打开一行表情，“回复这条消息”把这条消息放进输入框上方的“回复 …”条，“更多操作”打开“复制 / 撤回”菜单；菜单的无障碍名称不重复按钮名称（第一版重复，静态测试数出 4 个“更多操作”后改掉）。
3. 同一屏有没有两套样式的面板或按钮：没有。三个图标按钮同一个 `.message-action`；表情行和更多菜单同一个 `.action-menu`（与输入框的 + 菜单同一套弹出样式 `pop-in`、`--shadow-pop`）；回应 chip 一种；引用块在气泡里一种、在输入框上一种（位置不同，形态都是“作者 + 节选”）。看 375 截图发现第一版（flex 列）回应压在了工具条上，改为 grid 区域后回应在气泡与工具条之间。

## 独立只读审阅

另一个代理对未提交的 diff 做只读审阅（可运行测试，不改文件），结论：

- 阻断 1 项，已修：同一请求标识重放发送时，`send()` 返回的是 `store.once` 缓存的准入时记录，撤回后引用文字（和被撤回请求的 `prompt`）仍会从这条路径出站。改为返回仓库里的当前记录，并加测试“撤回后重放发送返回已清空的引用”。
- 应修 4 项，已修：被撤回请求的回复仍可被引用（模型已不读它）——准入时拒绝（409），撤回时连同回复的引用一起清空，界面上这条回复没有 ↩；`react()` 没有归档检查——归档助手 409，并加测试；验收记录当时尚未写（本文件）；`ReactionEmoji` 是无人使用的导出——改为类型守卫 `isReactionEmoji`，服务层用它收窄类型。
- 建议 8 项，已采纳 5 项：撤回时清掉输入框上等着的引用（本机撤回与别处的 `message.recalled` 事件都处理）；聊天列表只带引用前 200 字（任务接口与工作记录仍是全文）；指令写明 `quote.recalledAt` 的含义；Tab 离开打开的菜单时关闭它；JSX 属性一行一个。未采纳 3 项并记入限制：`scrubQuotes` 每次撤回读这个助手的全部任务（撤回很少发生）；切片不避开代理对（与现有 history 切片一致）；引用块的半透明白色与现有深色气泡的白字写法一致。
- 审阅确认无误：幂等准入与引用冻结在同一事务；撤回与清空引用同一事务、先于调度器取消；聊天、任务、工作记录、事件、摘要、检索、成果、交办子任务都不再带被撤回的文字；调度器在标记运行后重读任务，整条记录的写入都在同步读后立即写，清空不会被旧副本覆盖；`quote` 只进背景且指令写明不授予权限；回应不进任何模型输入；接口 schema、状态码与错误文案；迁移备份、旧版本读写；Design.md 的工具条规则、键盘与减少动态效果；代码规则与测试写法。
- 审阅跑过的测试：四个文件 42 项通过（修复后 47 项）。

## 限制

- 只用模拟模型验证；真实模型是否正确理解 `quote` 未验收（指令已写明）。
- 一条消息只有一个回应；回应只是你的标记，不会进入对话摘要或模型输入。
- 引用的文字冻结在任务里，对话摘要不另外带引用；被引用消息超过 4,000 字时模型只读到前 4,000 字（标 `truncated`）。
- 输入框上方的引用只保存在页面里，刷新后消失（草稿文字仍保留）。
- 撤回被引用的消息后，复述过它的回复仍在聊天里（撤回设计既有限制）；已经交给 Pi 运行的任务，其对话输入里的引用文字无法收回（确认框已写明“已经发给模型的内容无法收回”），清空的只是任务记录与之后出站的内容。
- 每次撤回会读一遍这个助手的全部任务来找引用了它的任务（撤回很少发生，助手有上千条计划任务时再做索引）；引用与节选按字符切片，不避开 emoji 的代理对（与现有 history 切片一致）。
- 复制依赖浏览器允许写剪贴板，不允许时提示“复制失败，请长按选中”；Mac 客户端与实体手机未操作，截图来自隔离数据目录与模拟模型，不是真实对话。
