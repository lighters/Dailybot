# 群聊四项决定的草稿 PR 集成验收（issue #28，2026-10-24）

分支 `integration/group-drafts-20261024`，从当时的 `origin/main`（`1774979`）切出，按 #36 → #38 → #41 → #39 → #40 的顺序合入五个草稿 PR，逐行审阅后修复。用户已决定：审阅没有问题就合入；本分支只推送，没有合入 main，没有发布客户端。全部用模拟模型（Faux）与隔离数据目录，端口 4401，没有用用户的数据目录，没有调用真实模型。

## 合入与冲突

五个 PR 比 main 落后 74–76 个提交。冲突一律保留 main 的行为，再加上 PR 的意图：

- `Design.md`、`.gitignore`、`scripts/e2e/README.md`：保留 main 的群附件拖放、本机命令卡、成员归档、引用撤回等条目和 `group-command-20261024` 白名单，在后面加各 PR 的条目；去掉“分支方案、待确认”的说法。
- `src/tasks/service.ts`：保留 main 的 `readsChat`、`resendOf` 签名与群附件作用域，再加 #36 的“群消息不读主持资料库”和 #41 的 `reworks` 签名。
- `src/tasks/group-chat.ts`：保留 main 的 `materialsOf`（#42 确认卡带原附件）、成员归档检查（不能 @ 已归档成员）与 `admittedRequest`（丢失响应后的核对），在准入里再加 #41 的继续修改检查、#40 的回答选项。
- `src/api/group-routes.ts`：保留 main 的 `MESSAGE_MAX` 与 `commands`，再加 `deliverables`、`questions` 与 `revisionOf`。
- `web/src/GroupConversation.tsx`、`web/src/App.tsx`、`tests/group-composer-state.test.ts`：保留 main 的命令卡、`staleGroupSend`、`neverAdmitted` 新签名、引用撤回与归档成员过滤，再加成果按钮、继续修改提示条、点名顺序回显与提问卡。

## 审阅发现与修复（每项先写失败测试）

| PR | 发现 | 修复 |
|---|---|---|
| #40 | @ 了成员的群消息里主持先提问：这一轮被记成“群聊交办未完成：…没有开始”，提问卡旁是一条失败消息 | `04adaac` 提问的一轮按主持的回复结束 |
| #40 | “点名的成员已移出”的检查在准入之前：已送达的回答丢了响应、成员移出后重发，得到 409 而不是原来那条消息 | `d24cc23` 检查移进准入 guard，重放直接返回原消息 |
| #40 × #41 | 继续修改的消息里主持先提问，回答后重新发出的请求丢了继续修改：作者读不到上一版，存下的回复成了新成果 | `6ea8229` 回答时带上原来的成果 |
| #39 | 草稿里留着已归档成员时仍回显顺序，但这样的消息发不出去 | `cd4ad9b` 回显只读在任的成员 |
| #41 | 已归档成员的成果仍有“继续修改”，点了生成的草稿发不出去 | `76d042b` 抽出 `reworkable()`，只给在任成员 |
| #38 / #41 | 手机宽度（≤800px）上，回复下的“保存为成果 / 继续修改 / 不算成果”第一次点按无效：按下时焦点进入消息，工具条展开，按钮被推下 28px（`e2e-group-rework` 在 375 失败） | `9401014` 这些按钮按下时不移动焦点；Tab 仍可到达（2026-10-24 夜改为 CSS 规则并删除这一做法，见[手机首次点按验收](2026-10-24-phone-first-tap-acceptance.md)） |
| #41 | 继续修改的草稿把助手的整份资料（职责、所有者等）写进本机草稿 | `faa559e` 只存 id、名字与位置 |
| #41 | `e2e-group-results` 在有“继续修改”后按钮定位不唯一 | `a769877` 按名字点按钮 |
| #40（独立审阅） | 只发了提问卡的那一轮（“请在下面的卡片里回答”）下面有“保存为成果”，接口也能存；单聊同样如此 | `c84e5d7` 服务端拒绝保存问过卡的任务，单聊与群里都不再显示这个按钮 |
| #40 / #41（独立审阅） | 回答群提问卡、群里继续修改只有进程内测试，没有强杀证据 | `2510f7f` 两个 worker + SIGKILL 演练（见下） |

审阅过、没有发现问题的部分：#36 只改一处（群消息不读主持资料库，确认卡、附件、重放不受影响）；#38 的 `setSaved` 条件、群名搜索、撤回后隐藏、不能存入资料、单聊不能继续修改群成果；#41 的准入内检查与重放（签名含成果 id，冻结在主持任务上，成员从父任务的冻结副本读上一版）；#40 的卡片归属（只在群里、主持单聊为空）、归档群拒绝回答与跳过、撤回让卡片失效。预算：回答与继续修改都是新的群消息，按原有每任务上限与父子共享预算计；没有改预算或模型设置。

## 没有改、需要决定或另行处理

- 单聊的“保存为成果”和回复下方的卡片（交办提议卡、提问卡，群里也是）在手机宽度上有同一个“第一次点按被工具条推走”的问题，来自 main 的手机工具条样式（只在聚焦时占位）。这是 main 已有行为，改它要在“消息下方留空行”和“点按时移位”之间取舍，记入 ROADMAP，没有在这里改。
- `QuestionService.setGroups()` 用设置器注入群服务，测试与种子脚本直接构造 `QuestionService`；改成构造参数要动这些调用，属于重构，没有做。

## 验证

- `pnpm install --frozen-lockfile`；`pnpm check --base origin/main`：代码规则通过、typecheck、236 个文件 2,361 项测试（含新的强杀演练）、build 全部通过（独立审阅后的补充之后；没有强杀演练超时）。
- 隔离宿主（`seed.mts` + `seed-group-question.mts`，端口 4401，构建后的 `dist`）：`e2e-ia` 退出码 0（3 个宽度）；`e2e-group-attach`、`e2e-group-results`、`e2e-group-rework`、`e2e-group-mention-echo`、`e2e-group-question` 退出码均为 0，`failures: []`。
- 慢速宿主（`slow-host.mts <目录> 1500 3`，端口 4401）：`e2e-sweep` 退出码 0，桌面与手机都没有横向滚动、没有小于 11px 的文字、没有控制台错误。
- 强杀演练（`tests/group-drafts-recovery.test.ts`，`scripts/group-drafts-worker.ts`，已加入 `RECOVERY_DRILLS`）：(a) 群里回答提问卡，回答准入提交后、后续任务开始运行前 SIGKILL；重开后用同一 requestId 重发回答，得到原来那条任务（同一 taskId）、群里只有一条回答消息、卡片仍是 answered 且指向它、主持单聊为空。(b) 群里继续修改，继续修改的消息准入后 SIGKILL；重开后重发得到同一条消息，只有一条带 `revisionOf` 的成员回复，存下是第 2 版、`previousId` 指向第 1 版，没有第二条继续修改。
- 证据：`outputs/group-drafts-20261024/`（截图与各脚本 JSON）。点名顺序回显三个宽度：[1280](../../outputs/group-drafts-20261024/group-mention-echo-1280.png)、[1920](../../outputs/group-drafts-20261024/group-mention-echo-1920.png)、[375](../../outputs/group-drafts-20261024/group-mention-echo-375.png)；提问卡 [375](../../outputs/group-drafts-20261024/group-question-pending-375.png) 里那一轮下面已经没有“保存为成果”。

## 看图的三个问题（1280 / 1920 / 375）

看过的图：`group-results-saved-1280/1920/375`、`group-results-panel-1280`、`group-rework-chip-1920/375`、`group-rework-saved-1280`、`group-question-pending-375`、`group-mention-echo-1280/1920/375`，以及 sweep 的群聊完成态与 @ 列表（桌面、手机）。

1. 有没有两个控件去同一个地方：没有。回复下“保存为成果 / 继续修改 / 不算成果”各做一件事；成果面板仍只由左栏“成果”打开；成果行点开回到群里的那条回复，版本对比里的“到群里查看”是那一页里唯一回到群的按钮。
2. 名字和打开的东西是否一致：一致。“继续修改”打开带“继续修改成果《…》第 N 版”提示条的草稿，“取消”去掉它；“到群里查看”回到那条回复；回显写“发出后按这个顺序回复：研究助手 → 会议助手”，与发出时冻结的顺序相同。
3. 同一屏上有没有两套样式：没有。成果按钮用单聊同一个 `.result-save-action`，提示条用单聊同一个 `.revision-chip`，提问卡是单聊同一个卡片，回显用“还在回复”同一个 `.composer-hint` 样式。

## 限制

- 模拟模型；没有实体手机，只有 375 宽度的桌面浏览器截图。强杀演练只覆盖上面两个边界。
- 没有合入 main，没有运行 `pnpm release`。
