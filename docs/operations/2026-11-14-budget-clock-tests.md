# D-06：固定预算测试日期并覆盖上海跨日

基线 `5ed4ded9`，Rex/agy 实现，Astra 集成，2026-11-14。

风险来自真实 `new Date()` 写入calls与await模型状态读取之间跨过上海午夜，旧断言可能读到不同自然日。
本轮是静态识别的脆弱性修复，未声称复现过历史午夜失败。只改 `tests/budget-settings.test.ts`，没有生产代码改动。

beforeEach只替换Date、固定合法日期；setTimeout与异步工作仍走真实时间，afterEach恢复Date并关闭存储/清理目录。
保留原7项测试和全部断言。新增真实ProductStore/RequestBudget/ModelService跨日用例：
UTC15:59:59预留1次并触发每日限额，UTC16:00当天归零而lifetime不变，再预留后当天1次/lifetime2次。
不mock被测对象、不改变预算规则或生产时钟。

agy单文件连续3次均8/8通过（约0.5秒/次），不把短样本称为长期无flaky。
主控 `TMPDIR=/tmp pnpm check --base 5ed4ded9` 退出0，303文件/3379测试、typecheck和全部构建通过。
独审静态代码通过；审阅当时全量尚未结束所设门禁，已由最终日志 `evidence/d06-coordinator-check.log` 的退出0解除。
未减少测试、不提高超时、不删除恢复演练。无产品数据迁移；revert测试提交即可回滚。
