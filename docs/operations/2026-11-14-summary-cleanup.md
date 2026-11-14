# B-01：删除未调用的摘要写入包装器

基线 `5ed4ded9`，Rex/agy 实现，Astra 集成，2026-11-14。

`src/bots/summary.ts` 的 `saveSummary` 自 `d4a8ee31` 引入后没有产品/测试/脚本调用。
核对 `SummaryService`、`summaryService` 的bootstrap注入与方法访问、字符串/反射引用，实际只用 `getLatest`、`maybeAdmit`。
真实成功写入仍在 `src/tasks/service.ts` settle事务中直接写 `bot-summary` / `bot-summary-latest`；本轮没有改它。

仅删8行方法和1行分隔空行。不删默认设置、存储键或任何历史记录，不改变摘要准入、读取、模型策略。
无schema迁移，旧数据兼容，无需备份迁移；revert本提交可恢复包装器，不影响数据。

agy定向测试18项通过。主控独立 `TMPDIR=/tmp pnpm check --base 5ed4ded9` 退出0，
303文件/3378测试、typecheck及server/Web/desktop构建通过（本机 `evidence/b01-coordinator-check.log`）。
独立只读agy复核调用链和真实事务写路径，Approve、无阻断；审阅者未亲自复跑。
未读取用户数据、未改变正式应用、未部署。
