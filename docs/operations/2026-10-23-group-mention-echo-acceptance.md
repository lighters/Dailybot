# 发送前回显点名顺序验收（issue #28 决定 4，分支方案，2026-10-23 夜）

分支 `feat/group-mention-echo`（叠在 `feat/group-attachments` 上），**草稿，等用户在 #28 选定后再合入**。模拟模型、隔离数据目录（端口 4396），未发布。

- 草稿里点了两位以上成员时，输入框上方一行“发出后按这个顺序回复：研究助手 → 会议助手”，顺序与发出后冻结的顺序相同（按点名在文字里的位置，同一位只算一次，主持与已失效的点名不算）。只点一位或没点时不显示。
- 样式沿用“还在回复”那一行（`.composer-hint.group-next` 与 `.group-busy` 同一条规则，`--text-2`），不新增颜色。第一版用了默认的 `.composer-hint`（警告色、贴边），看图后改掉。
- 测试：`tests/group-composer-state.test.ts` 新增 `mentionOrder`（先写，失败）。浏览器：`scripts/e2e/e2e-group-mention-echo.mjs`，1280 / 1920 / 375 只点一位不显示、点两位显示正确顺序、无横向滚动，`failures: []`；同一宿主 `e2e-ia` 退出码 0。
- 截图：[1280](../../outputs/group-mention-echo-20261023/group-mention-echo-1280.png)、[1920](../../outputs/group-mention-echo-20261023/group-mention-echo-1920.png)、[375](../../outputs/group-mention-echo-20261023/group-mention-echo-375.png)。

看图三问：没有两个控件去同一处（这是一行文字，不是控件）；文字与实际顺序一致；与“还在回复”同一样式，没有第二套。

## 独立审阅（只读代理）

无阻塞。MEDIUM：第一版自己算顺序，没走发送时的校验，会出现“行里有顺序、发送却被拒”（点名失效、成员改名或移出、超过 3 位）以及同名两位只显示一位。已改为直接用发送时构建请求的 `groupMessage()` 得出顺序：草稿发不出去或超过上限时不显示，按助手 id 去重。LOW：这一行移到 @ 列表上方，不再夹在列表与输入框之间。审阅对三问的回答与上文一致。重跑 `e2e-group-mention-echo`、`e2e-ia` 通过，`pnpm check` 通过。
