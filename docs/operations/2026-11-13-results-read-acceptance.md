# 成果列表读取事实

日期：2026-11-13，第十三轮。文档基线为 main105 `af032294acbeedd2ce8db03f6013e4b8cdfe0395`。
**main106 组合完整检查300文件/3355项及六专项均通过；main105初次组合九专项也已通过，源码与24＋24独立复验通过。** 未安装、未发布客户端。
第九轮修了提示位置，当时成果 GET 失败仍可能显示空态；本轮单独修读取事实，保留原历史不通过记录。

## 用户看到什么

成果列表按当前搜索词和助手/起始日/截止日区分 loading、ready、unavailable。
没有该条件的成功快照时，数量显示“—”，不写 0、“没有成果”或“没有匹配”；成功空快照才沿用原空态。
同条件刷新可保留上次完整成果与数量，并明确“上次结果，可能未更新”；旧空快照也只说“上次读取时”。
条件变更后，旧条件的成果和数量不混入新条件；晚回应不能回滚新条件或带来旧告警。

成果 GET 错误只在 ResultsPanel 原样式的局部位置显示；不同时再写 App 全局错误。
复用唯一“刷新成果”重试，成功只清自己的读告警，不清其他业务或 App 错误。
搜索、筛选、候选折叠、历史管理和成果打开入口均保留，不新增按钮、错误队列或自动重发。

## 实现与兼容合同

仅改 App 的成果读取状态、条件 key、loadResults/面板接线及 ResultsPanel 渲染。
key 使用 query.trim()、botId、from、to；保留原 resultsRequest 准入顺序，只接收当前请求。
saved/candidate 两次 GET 仍须 Promise.all 全部成功才构成完整快照；部分失败不投影半批次。
旧快照只在同条件下保留；可选 readState 不改变其他直接传入已知列表的原组件消费者。

不改成果保存/候选准入、结果历史回调、Task、API、存储、事件、轮询、模型、预算或权限。
原 context/send/global 顺序、第七/八轮 Goal adapter/回执以及第九轮提示宿主由协调者保留，不能复制整份分支 App 覆盖主干。
producer 的 App `52354d38`、ResultsPanel `cbf8e718` 是专项对象，不是主干 Git 提交。
root 提供的组合 App SHA256 为 `fc8f1e4d41f7847eb628b3849209c222ecef363af12cb589b0b10b91a7dc9885`，
ResultsPanel 保持 `cbf8e718`；逆补丁逐字回 main105 的证明见 `/tmp/dailybot-results-integrated-source-proof.json`。
最终源码与GitHub交付以本PR提交及实际合并状态为准。

## 红绿与实际验证

| 对象 | 已完成事实 | 边界 |
|---|---|---|
| 冻结第九轮构建上的红灯 | 21 个完整真实 UI 场景、62 个针对性断言失败，页面 errors 为空；静态 5 例先 4 红 1 绿 | 成功空态和旧 query 防回退原来已正常，不虚称新修 |
| 最终成果读取专项 | 24 场景：三宽初读 pending/503、旧快照、新助手条件、成功空态、只恢复本域；另核 from/to、断网中文、晚 query 和半批次 | 真生产构建/HTTP，故障显式注入；浏览器写请求与新增模型调用为 0 |
| 第九轮宿主回归迁移 | 24 场景全绿，只将 3 个 results-read 改成局部读取错误可见/未知不假空/无重复；其余 21 分支逐字不动 | 这是错误归属合同迁移，不能为过测试同时复制全局和局部告警 |
| 工程与三宽 | producer 8 文件 71 相关测试、typecheck、build、规则、IA/sweep 通过；同内容三宽已亲看 | 这些是本分支历史结果，不是 root 最后组合结果；测试数不跨阶段相加 |
| 独立审阅 | 另一个代理精确哈希/两源差异及保护域审阅、24 读取＋24 宿主和 5 个聚焦测试通过；三宽已看 | 无 source/dist 写入，无真实模型、账号或实体手机验收 |
| 主干组合 | root 局部增量接入 main105，完整 check 300 文件/3355 测试通过，源逆补丁逐字回该基线 | 追加main106后再次完整300/3355及六专项通过；Goal/CSS布局和原卡状态保持 |

最终 producer 读取目录 `dailybot-results-read-final24-iroCLK/out`，宿主回归 `dailybot-results-error-host-final24-pdCBoB/out`。
IA `dailybot-e2e-Aa0xLj/out`、sweep `dailybot-e2e-KxTTGd/out` 均退出 0。
完整临时路径、命令与冻结哈希见 `/tmp/dailybot-results-read-handoff.json`；
独立结论见 `/tmp/dailybot-results-read-independent-review.json`；补丁正向应用后七文件逐字核对见
`/tmp/dailybot-results-read-patch-apply.json`。没有把组件静态渲染或 Vite 夹具替代生产 UI。

本人查看同内容 1280/1920/375 的旧快照与手机未知/失败整屏：没有两个控件去同一处，
唯一重试仍叫“刷新成果”，面板仍叫“成果”，保留原按钮、筛选与列表样式；红色错误和灰色旧快照说明分开。
独审又核可见、焦点、无重复全局提示。375 是浏览器尺寸，实体手机/读屏与跨网络不在本轮。

## 备份与回滚

这是 Web 读取状态，未增加持久字段、表、迁移、数据回填或迁移失败路径。原成果、候选、消息和版本链格式保持兼容。
没有数据转换需要备份；如按正常运维切换构建，仍沿用停宿主后完整数据目录备份与独占锁流程，
不在线复制单个 SQLite/WAL 文件，不手工重写 Task、成果或请求。
回退 Web 构建只回到旧显示行为，已保存内容与版本保留，不重做保存操作、不需要数据回滚。

没有运行时/存储变更，不新增 SIGKILL 演练；不把此 UI 修复当作持续调度、24×7 或整个目标闭环验收。
本轮只覆盖 saved/candidate 成果列表，计划收件箱及其他资源读态各有自己的合同。
[实施计划](../plans/2026-11-13-results-read.md)由代码包提供，此文档包只登记索引，不重复创建。

## main106 最终组合

最终基线 `4d425c8428326d2c418e4c160c359237231876fc`，与已检查的feature2845f800同一源码树。
`pnpm check --base 2845f800`再次通过300文件/3355项；快进到实际合并提交后单独重建，E2E构建标记准确。
六专项：results-read24、error-host24、goal-owner-layout36、goal-pending-ui6、IA、sweep全部退出0。
此前main105的九专项含bot-context/global-lists/goal-plan-status/goal-receipts，也已全部通过；不把两次重复场景相加成新覆盖。

原负责人布局e31d/d0d及待回答真实状态保持。App fc8f、ResultsPanel cbf8与专项冻结源一致；
逆2d4e增量逐字回main106，证明未覆盖既有context/global/Goal7/8与第九轮错误宿主。另一代理独立逆补丁验证两源逐字main106，
并核error-host其余21场景逐字保持；补审 `/tmp/dailybot-results-final-independent-review.json` 为PASS。
协调者再次亲看本次1280/1920/375同内容失败图；入口、去处和既有样式一致，无横向溢出。

[精简凭证及三宽图](../../outputs/results-read-20261113/verification.json)保存两阶段脚本清单、准确源哈希与边界。
完整日志 `/tmp/dailybot-results-final-check.log`、`/tmp/dailybot-results-final-e2e.log`。
旧 `e2e-results.mjs` 独立探针在已移除的 `.deliverable-card` 选择器超时，属于旧Page交互合同漂移；
失败目录 `dailybot-e2e-3apU0b`保留，安排另一个测试维护增量，不用它的退出状态冒充本轮产品通过。
本轮不覆盖计划收件箱读取；该相邻问题另以真实HTTP反例处理。未安装或发布客户端。
