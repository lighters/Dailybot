# Page 设计 token 守卫补齐

日期2026-11-14，基线562e44b2。Rex派agy实现，主控复核精简，独立agy审阅通过。

旧 `tests/design-tokens.test.ts` 手写3个CSS路径，漏掉page.css。临时在page.css插入未知token与非法别名，旧9项测试仍退出0。
本轮自动枚举web/src下自有CSS；不扫描node_modules、不修改生产CSS或依赖。
Page只允许现有根块的三个局部别名，精确指向既有全局token；其余声明仍禁止。
运行时 `--page-dock-clearance` 只在Page允许，检查App和GroupConversation的供应语句。
原titlebar例外与桌面/设计系统镜像断言保留。不是通用CSS语法/DOM继承解析器。

第一版近300行手写解析器被主控退回，最终净增约47行。独审指出无锚点会匹配注释/条件块，
已改为文件开头明确的Page根块合同；允许 `var(` 后空白，避免未知变量逃过检查。
主控负例实跑：未知空格token、额外选择器前缀、media限定根块、注释中的根块均退出1；恢复CSS后9/9通过。
此前非法alias/篡改来源负例也失败。生产CSS恢复与HEAD一致，未将故障注入提交。

最终 `TMPDIR=/tmp pnpm check --base 562e44b2`（含先前清理PR的组合）退出0：304文件/3383测试，类型及全部构建通过。
独审最终Approve；其测试依据为主控日志，不是审阅者自行运行。
证据在本机 `Dailybot-debt-20261114-0830/evidence/token-*.log`、`token-negative-results.json`。
没有产品行为、预算、schema或界面视觉变更；revert测试提交即可回滚。
