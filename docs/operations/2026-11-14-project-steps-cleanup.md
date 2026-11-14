# A-02：删除未使用的流式投影旧重载

日期：2026-11-14。Rex 派生 agy 实现，Astra 集成，基线 `5ed4ded9`。

## 删除依据

`src/runtime/step-projection.ts` 历史同时支持 stream-first 与 taskId-first 两种调用。
Git `f5e69087` 引入兼容重载，`447abebc` 后来给两者增加 delta callback。
核对产品、测试、脚本、eval、Web/desktop 的 `projectSteps` / `step-projection` / `DeltaSink`，
没有动态属性调用、别名包装或再导出。唯一产品调用是 `src/runtime/pi-adapter.ts`，传 `task.taskId`；
`tests/streaming.test.ts` 三处调用也传字符串 taskId（其中一处省略可选 delta callback）。
旧历史计划中的二参数示意只作阶段记录，不是可执行消费者。

## 范围与收益

仅移除旧签名、联合参数与 typeof 分派，净删20行、4处类型断言。
自 `const steps = new Map` 起的事件处理体与基线逐字相同。
不改 HTTP/SSE、事件记录、工具、预算、取消、恢复、模型或运维 fallback。
不涉及数据结构迁移，旧数据继续读取；无需数据备份或迁移，回滚本提交即恢复旧重载。
未读取用户业务数据、未更换生产应用。

## 验证与独审

Astra 在独立 worktree 执行 `TMPDIR=/tmp pnpm check --base 5ed4ded9` 退出0：
303文件、3378测试、类型检查、server/Web与desktop构建通过，含streaming、runtime合同及SIGKILL恢复套件。
日志：本机审计目录 `evidence/a02-coordinator-check.log`。
实现代理初次沙盒测试遭回环端口EPERM，不作为产品失败或通过依据；以上为主控独立可复现检查。

另一个只读 agy（Rex `agy-review-A02`）逐字核对diff及全部调用点，结论 Approve、无阻断项；
明确其未亲自复跑测试，依据主控日志。只删内部废弃调用方式，不表示所有运行内核死代码已清空。
