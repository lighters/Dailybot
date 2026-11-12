# Page与持续工作回归维护

日期：2026-11-13。基线：main `ebfe221a`。产品源码未变更；这不是新增功能或客户端发布。

## 发现与处理

扩跑时三脚本都真实失败：group-results等待旧“已保存为成果”，group-rework等待旧“继续修改”，
persistent-chain保存前要求旧deliverable-card。只读持久结果证明保存已落库；现行交互是PageCard/Stage及成果历史管理。
保留现行产品，重写测试的用户路径并增强原有业务断言。

- 群成果：真实UI保存成员回复，核成员、群、版本与逐字正文；三宽从原卡或成果行键盘打开Stage。
  历史取消收藏后saved列表移除，版本及原群完整回复保留。
- 群改稿：原Stage唯一composer内@作者并明确修改，核父/作者任务的pageReference；Faux实际发布同root第2版。
  旧正文不可变，previousId与版本链准确；UI明确收录再取消后，发布正文仍能从群卡打开。
- 持续工作：保存技能不自动启用；UI保存Page不建计划或目标，历史打开计划草稿不持久。
  一次UI保存绑定技能与固定来源，取消/刷新不再新增；关联目标后另用一次HTTP/Faux运行核技能正文、版本及来源快照，
  同request重放复用任务。seed资料快照为空，精确保留空，不宣称真实资料闭环。

## 验证

两部分实现由另一代理只读交叉审阅，无阻塞；协调者逐行阅读所有改动，恢复runner默认4391而非临时调试端口。
最终`pnpm check --base ebfe221a`通过：296文件/3308测试，代码规则、typecheck与全部构建通过。
日志`/tmp/dailybot-page-flow-e2e-integrated-check.log`。
通过pw-local的受管Chromium、独立4536端口运行三个生产dist脚本，均退出0：

| 场景 | 最终证据目录（系统临时根下） |
|---|---|
| group-results | `dailybot-e2e-C3I43I/out` |
| group-rework | `dailybot-e2e-9jvPOe/out` |
| persistent-chain | `dailybot-e2e-JXIqy1/out` |

[群成果JSON](../../outputs/page-flow-e2e-20261113/group-results-e2e.json) ·
[群修订JSON](../../outputs/page-flow-e2e-20261113/group-rework-e2e.json) ·
[持续工作JSON](../../outputs/page-flow-e2e-20261113/persistent-chain-e2e.json)。全部failures为空。
根代理亲看1280群Page、1920计划草稿、375群Stage整屏；实施者看过完整三宽。
测试没有为通过而恢复旧入口、改产品样式或绕过待验按钮。脚本代码与更新后的本地链接经逐项复读。
最终日志`/tmp/dailybot-page-flow-e2e-integrated-final.log`。

本轮只跑表内三脚本及其IA前置，不声称完整--all已通过；ego/CDP浏览器夹具、待核Electron专项及系统剪贴板场景另有边界。
后续批跑前还要修复runner宿主归属与有界收尾，不能仅凭任意/api/bots成功就信任端口。

仅使用新临时数据、Faux和受管Chromium。未改产品模型、预算、授权、用户数据或实际客户端。
