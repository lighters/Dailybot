# B-06：群聊分页复用共享合同常量

基线 `5ed4ded9`，Rex/agy 实现，Astra 集成，2026-11-14。

`src/api/group-routes.ts` 本地定义的 `CHAT_PAGE=200`、`CHAT_PAGE_MAX=1000`
与 `src/contracts/domain.ts` 已导出的合同值相同，单聊HTTP已使用合同值。
本轮删两条重复定义，从原本已经导入的domain模块追加这两个导入。
`pageSize`、路由、schema、HTTP状态和响应结构逐字不变，无新模块依赖或循环。
收益为消除单聊/群聊分页上限未来漂移的重复来源，不宣称已测得性能提升。

主控 `TMPDIR=/tmp pnpm check --base 5ed4ded9` 退出0：303文件/3378测试，
规则、typecheck、server/Web/desktop构建通过（本机 `evidence/b06-coordinator-check.log`）。
独立只读agy审阅实际diff、常量值和模块依赖，Approve、无阻断，未亲自复跑。
无schema迁移/数据改写，不需数据备份迁移；revert本提交恢复本地常量即可。
未改生产设置、未发布或部署。
