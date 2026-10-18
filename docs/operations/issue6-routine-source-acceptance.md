# Issue #6 · 从成果创建的例行任务绑定来源（2026-10-18）

来源：[issue #6](https://github.com/lighters/Dailybot/issues/6)。此前“按此方式定时做”只复制末轮指令，届时执行又读取当时的摘要与最近聊天，“上一版”“其余保持”没有稳定指向。

## 改动

| 部分 | 内容 |
|---|---|
| 合同（`src/contracts/domain.ts`） | `RoutineSource { taskId; materials: 'snapshot' \| 'latest'; title }`；任务记录新增 `sourceContext { taskId; prompt; response; createdAt; materials }`，准入时冻结。 |
| 计划（`src/bots/workspace.ts`） | 计划记录可带 `source`；创建与修改时校验来源任务存在、属于同一助手、已成功且有回复、不是摘要任务；来源缺失按现有机制暂停计划并写明 `lastError`。 |
| 准入（`src/tasks/service.ts`） | 带来源的定时执行：`history` 为空、不带摘要；`sourceContext` 取来源任务的请求、回复与时间；`materials: 'snapshot'` 复用来源任务冻结的资料快照与清单，`'latest'` 用助手当前资料。 |
| HTTP（`src/api/routes.ts`） | `POST/PATCH /api/bots/:id/routines` 接受 `source`（schema 校验 materials 枚举）。 |
| 模型指令（`src/runtime/instructions.ts`） | 说明 sourceContext 是上一版成果、本轮以它为基准重做，并说明资料是冻结快照还是最新资料。Faux 回复写明“基于 … 的上一版成果重做（资料：…）”。 |
| 界面（`web/src/BotDetails.tsx`、`App.tsx`） | 表单显示“基于成果《…》（时间 的回复）”，单选“固定当时的 N 篇资料快照 / 每次读取这个助手的最新资料”；计划条目显示“基于成果《…》 · 固定当时的资料快照/每次读取最新资料”。 |

兼容：没有 `source` 的旧计划行为不变；`sourceContext` 随任务记录持久化，重启恢复的执行保留它。无迁移；回滚检出 `1fa2df9`、`pnpm build`、`pnpm service restart`。已知缺口：绑定后不能解除（backlog）。

## 验证

| 检查 | 结果 |
|---|---|
| 单元（先写失败测试，`tests/routine-source.test.ts`） | 创建后修订资料、追加 30 条消息、更新摘要，执行任务 `history=[]`、无摘要、`sourceContext` 正确、`libraryContext` 与来源任务冻结快照逐字相同（revision 1）；`latest` 模式取 revision 2；来源不存在/属于别的助手/失败任务被拒；来源删除后计划暂停且 `lastError` 含“来源成果不存在”；HTTP 创建与 PATCH 绑定、非法 materials 返回 400；模型指令含 sourceContext 说明、不含摘要。界面：表单显示绑定与两种选择，条目显示绑定（`tests/deliverable.test.ts`）。 |
| 全量 | `pnpm check --base 1fa2df9` 通过（693 项测试） |
| 独立审阅 | 另一个代理只读审阅：通过，附意见。采纳：类型导入消除循环依赖、编辑已保存计划时不显示草稿的时间/篇数、CSS 令牌、Faux 回复用上海时间、补 PATCH 绑定与指令测试。未采纳：`title` 作为客户端提供的显示文本保留。审阅确认：来源只能绑定同一助手的任务；模型的 `manage_routine` 路径无法创建绑定；`once` 签名对旧请求兼容；恢复不丢失 `sourceContext`。 |
| 端到端（Faux，临时数据目录，真实 Chromium headless，端口 4391） | 会议助手有 1 篇资料和一份结构化成果。点击“按此方式定时做”：表单显示“基于成果《项目晨报（合成）》（10月18日 22:37 的回复）”与两种选择，选一次性 1 分钟后保存；条目显示绑定。保存后通过 API 把资料修订为 v2 并追加 6 条无关消息。到点执行：`history=[]`、无摘要、`sourceContext.materials='snapshot'`、`libraryContext` 仍是 v1 原文；Faux 回复写明“基于 10/18 22:37 的上一版成果重做（资料：当时的快照）”。记录：[routine-source-e2e-20261018.json](../../outputs/routine-source-e2e-20261018.json)。375px 无横向滚动。 |

截图：[表单（桌面）](../../outputs/routine-source-form-desktop-20261018.png)、[执行结果与计划条目](../../outputs/routine-source-run-desktop-20261018.png)、[表单（手机）](../../outputs/routine-source-form-mobile-20261018.png)。

## 限制

- 全程 Faux，没有真实模型；“以上一版为基准重做”的效果只在模型指令中声明，真实模型下的输出质量未验收。
- 重启恢复只依据代码阅读与审阅（`sourceContext` 是任务记录的一部分），没有新的 SIGKILL 演练。
- 来源任务被删除的路径目前产品内不可达，属防御性测试。
- 未在正式环境创建计划。

## 补充：解除绑定（2026-10-18）

- `PATCH /api/bots/:id/routines/:routineId` 的 `patch.source` 接受 `null`：计划去掉 `source` 字段、版本 +1；之后的执行不再带 `sourceContext`，重新读取当时的聊天与摘要。
- 编辑已绑定的计划时，表单在来源区块下提供“解除绑定，改为按当时的聊天执行”；点击后来源区块消失，保存即生效。
- 验证：单元（PATCH null、解除后执行带聊天历史）；`pnpm check --base 4acf420` 通过（714 项测试）；真实 Chromium：从成果创建计划 → 编辑 → 解除绑定 → 保存后计划条目不再显示“基于成果”，`details` 中 `source` 为空、`revision` 为 2。记录 [routine-unbind-e2e-20261018.json](../../outputs/routine-unbind-e2e-20261018.json)，截图 [表单](../../outputs/routine-unbind-form-desktop-20261018.png)、[条目](../../outputs/routine-unbind-entry-desktop-20261018.png)。

