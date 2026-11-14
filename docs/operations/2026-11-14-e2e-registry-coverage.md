# E2E 登记覆盖与计划行定位修复

日期2026-11-14，基线562e44b2。Rex派agy盘点/登记，主控浏览器验证，独立只读agy审阅Approve。

## 盘点与最小接线

目录共118个e2e*.mjs（117个e2e-加e2e.mjs），原RECIPES为78项，无指向不存在文件的条目。
未登记40项不能当死代码删除：静态分类13项可继续验证、21项需处理旧选择器/软断言/参数合同，6项特殊宿主。
分类是审计结果，不是全部40项都实际跑过；本轮只补3项，最终81项登记，仍有37项待分类推进。

- 群聊引用撤回：默认seed与宿主，脚本自建群，参数seed JSON/out。
- 技能历史恢复：outOnly/noSeed，空临时宿主，自建技能，参数out。
- 删除计划：默认seed与宿主，参数seed JSON/out。

登记前3项实际退出2（未知场景）；登记后前两项直接通过，删除计划首次退出1。
原因是旧 `.panel-row` 文本定位同时命中责任摘要和实际计划，strict locator匹配3行。
改为包含精确“删除计划「名称」”按钮的行；没有改生产DOM、移除断言或用first()吞歧义。

## 验证

修复后计划删除三宽通过：确认文案、取消初始焦点、Escape回焦点和focus-visible、编辑页同一确认、
API确认计划已删/旧Task仍在、无横滚与页面异常，全部原断言保留。
最终集成7场景退出0：ui-sdk、IA、sweep、Page parity、群聊引用撤回、技能历史、删除计划；
另以dark重跑删除计划退出0。独立端口4497，Faux/合成数据，不调用真实模型/外部账号。
`TMPDIR=/tmp pnpm check --base 562e44b2` 304文件/3383测试及全部构建通过。

本机证据：`Dailybot-debt-20261114-0830/evidence/new-e2e-run.log`（保留首次失败）、
`routine-e2e-retest.log`、`final-combined-e2e.log`、`routine-dark-e2e.log`。
不宣称pnpm e2e --all全部已通过，不通过删除历史测试清债。没有产品API或schema变更。
