# G10 方向 B1 实施计划：一次请求依次交给最多 3 个助手（2026-10-22 夜）

上位方案：[2026-10-21-multi-bot-delegation.md](2026-10-21-multi-bot-delegation.md)。截至 2026-10-21 收尾没有收到选择，按默认 B1 实施。

## 现状（读代码得出）

- `src/tasks/handoff.ts` `admit(parentTaskId, { botId, objective })`：一次性键 `handoff:${parentTaskId}`，用户原话由 `namedDelegation(parent)`（`src/bots/delegation-intent.ts`）解析出**一个**被点名的助手和目标；模型给的 `botId` 必须与之一致；`parent.delegationResult` 或已有子任务即拒绝（“主任务已经交给一个 Bot”）。
- `delegate_to_bot` 工具（`src/runtime/pi-adapter.ts`）在工具内 `waitForSettled` 同步等待子任务，再把结果交回主助手汇总。
- 授权来自用户原话，不来自模型参数——B1 必须保持这一点：能交给谁、按什么顺序，只由用户这一轮的原话决定。

## 合同

- `namedDelegations(parent): { candidate; objective }[]`：从原话里按出现顺序解析最多 `DELEGATION_MAX = 3` 个被点名的助手（同一助手出现两次只算一次）；超过 3 个时返回提问（“一次最多交给 3 个助手”），不截断。
- `admit(parentTaskId, { botId, objective, step })`：`step` 从 0 开始；一次性键改为 `handoff:${parentTaskId}:${step}`，`step === 0` 的键与旧键兼容（旧任务重放仍命中原记录）。只允许交给 `namedDelegations[step]` 指定的助手；前一步未结束不能开始下一步。
- `TaskRecord.delegationResult` 保持为第一个子任务（旧读者不变），新增 `delegationResults?: { childTaskId; botId; botName; status }[]`；聊天里每个交办一张卡片，状态带按子任务各一行。
- 父子共享一份请求预算（现状不变）；取消父任务级联取消所有活动子任务；某一步失败时后续步骤不再开始，汇总写明哪一步没完成，已完成的结果保留。

## 步骤

1. 先改 AGENTS.md 与设计文档：“每个主任务一个专业 Bot” → “每个主任务最多 3 个，按用户点名的顺序依次执行”。
2. `namedDelegations` 解析与测试（中文顿号、“再请”、“然后让”、重复点名、超过 3 个、只讨论或否定不算点名）。
3. `admit` 的 step 化与一次性键兼容（旧数据目录重放测试）。
4. 工具：`delegate_to_bot` 每次调用推进一步并等待；提示词说明顺序与“前一步结果会给你，下一步由你转述目标”。
5. UI：多张交办卡、状态带多行；手机 375px。
6. 恢复：worker + SIGKILL 在“第二步已提交、未开始”与“第二步执行中”两个边界强杀，重启后不重复第一步、不跳过第二步（参考 `scripts/recovery-worker.ts`）。
7. 独立只读审阅（运行时、存储、权限都动到）。

## 验收

- Faux：两个助手依次完成，主助手汇总两份结果；第二个失败时诚实显示部分结果；取消父任务两个子任务都停；预算用尽时停在当前步。
- 真实模型：等用户授权一次小场景（约 6–8 次请求）。
