# 真实工作入门实施计划

2026-11-14。用户已批准执行研究结论，由agy实现、主控集成验收。
基线 `0691d464`，研究分支 `e2185460`。状态：实现与集成验收完成，安装另记；
[验收](../operations/2026-11-14-real-work-onboarding-acceptance.md)。

## 范围

- 正式宿主默认不准入新的Faux任务；显式开发/测试Faux保留。
- 单群首次/回访未连接体验与同一设置连接表单；移除正常客户端的常驻模拟提示。
- 保留草稿、附件、Page与会话归属；连接回调不自动发送或历史重答。
- 到期计划等待连接，不暂停、不耗游标；历史模拟恢复保持Task/Run/Conversation与模拟语义。
- 不改模型档位、预算额度、工具权限、Pi扩展名、现有导航、未完成的旧引导/导航分支。

## 冻结合同

`AppOptions.testSimulation`默认false，true仅可信测试/开发宿主启用；生产server不按环境或缺凭据自动开启。
开发server明确`--dev`，隔离E2E默认传`--test-simulation`；新未连接验收不传。
`ModelAvailability={mode:live|simulation|unconfigured|unavailable,canRun,reason?}`。
`/api/status`的mode与modelAvailability同源，`/api/models.availability`复用同一状态。
新准入HTTP409用MODEL_NOT_CONNECTED/MODEL_UNAVAILABLE code；错误只回滚本次准入，不覆盖成功幂等记录。
模型可运行状态不等于真实回复已验证；无凭据和已配置但不可用分开，未知读取不能降级成空。

## 并行归属

| 线 | 修改范围 | 交付 |
|---|---|---|
| backend | src、三个新onboarding测试及专用recovery worker | 准入/状态/等待/强杀恢复失败先行与修复 |
| web | web、Design、专用UI测试/E2E | 欢迎/连接/回草稿、无隐式发送、三宽截图脚本 |
| fixtures | 既有测试与离线脚本，排除已分配UI文件 | 显式Faux兼容，业务断言与恢复保护窗口不变 |
| 主控 | runner、recovery配置、文档/集成 | 实跑、新旧回归、独立边界审阅、提交交付 |

工作树收在`.agents/worktrees/onboarding/`，不新增Projects顶层临时目录。
证据和调度记录在`Projects/_archives/dailybot/onboarding-20261114/`；生产端口4317不可用于测试。

## 验收与停止条件

1. 新失败测试先证明旧产品会准入Faux/消息；修后拒绝且Task/message/outbox/request/budget不变。
2. 同requestId连接后显式重试成功；群、提问/提议、重试、计划与邮件覆盖，管理功能仍可用。
3. worker+SIGKILL跨版本模拟任务恢复，不丢conversationId，不把其子任务路由真实模型，不重放已保存成功。
4. 连接失败输入保留；取消不消费附件；成功返回原草稿不发POST；切会话/关闭后的迟到回调不得抢回界面。
5. 1280/1920/375浅深色、键盘及IA/sweep；主控看图与独立只读界面/运行时审阅。
6. 完整check及原118E2E继续通过，新场景另计；所有夹具明确synthetic，不声明真实账号验收。
7. 先完成构建，再冻结源码运行浏览器，运行中不重建载荷。失败保留，不删检查求绿。

缺少真实模型授权只阻塞真实模型验收，不阻塞离线实现。实际发布与安装状态另记，不拿分支实现冒充客户端完成。
