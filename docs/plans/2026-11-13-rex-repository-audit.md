# Rex / agy 仓库审计与自动迭代合同

Owner：Miracle。主控：Astra。启动：2026-11-13 23:54（上海）。
冻结主干：`5ed4ded9cd5a5d824c72580c92e26b9c4ea4b9fb`。

## 数据和工作区边界

主 checkout 为 `feat/remove-simulation-onboarding`，包含大量并行修改和原有 ROADMAP 冲突。
不切换、重置、暂存或解决共享工作区冲突。审计在独立 clone 与四个独立 worktree 中进行。
当前文本快照单独保留 SHA-256 清单，不把未完成工作副本视为已验证主干。
不读取用户数据、账号凭据、私有运行日志；工程测试日志与 PR 元数据是允许的证据。
生产客户端保持 `v0.20261113.0`，不安装、发布或改配置。

## 第一批目录归属

| Lane | 目录归属 | 排除/交叉核验 |
| --- | --- | --- |
| A kernel | runtime/tasks/storage/models/routines、主 app 接线 | 业务合同由主控统一；不修改 budget/fallback/恢复 |
| B product | API/contracts/tools/connectors/capabilities/computer/devices/bots/goals/notifications/skills、离线work及其他领域 | 未接HTTP的离线扩展不能按无用删除 |
| C clients | web/desktop/service、release/payload/service/token脚本 | 动态CSS/IPC/协议/打包资源与运维入口必须追踪 |
| D quality | tests/evals、其余scripts、CI/构建配置、AGENTS和文档 | 历史证据不按过期删除；区分环境flaky与行为迁移 |

扫描可跨目录追引用，结论和后续写入须遵守归属；共享文件由主控集成。
四个 agy 在 Rex 新pane中以 plan+sandbox 启动，沿用现有模型设置，未使用跳过权限参数。
首批只读收证，单次15分钟上限；完整回归串行执行，不四路抢同一测试资源。

## 证据门槛

不能将零grep结果、覆盖率0、少被访问或未接线直接等同死代码。
每个候选需列：静态/动态/跨层入口、enum/别名/schema/注册表、Git提交/PR、配置/测试与运维用途。
保护性开关、fallback、熔断、取消恢复、身份/预算/锁、迁移及永久保留标记一律先保留。
覆盖率证据不存在就写缺失。风险有疑义的候选标为人工复核，不为了清零自动删除。

## 四阶段门禁

1. 审计 -> 主控核验候选 -> 充分证据的最小清理卡；一项一分支/提交/PR。
2. 清理后重构与质量加固：只推进行为保持的解耦、可复现的flaky修复与指导文件纠偏，不降低测试约束。
3. 报告和ROADMAP：按ownership/收益/风险排序，Phase节点有交付物、范围和验收；不覆盖既有产品排期。
4. 从验证就绪队列按优先级派生agy，隔离实现 -> 全量check -> 独审 -> 原子提交与状态更新，再领取下一卡。

实现代理不能自行发布或合并main；主控逐行审diff、核对生产不变和回滚方式后才能提交。
需要真实账号、生产行为变更或无法排除运维用途的任务退出自动队列并显式标阻塞，不伪装全部清零。
本轮自动推进的完成条件是“所有证据充分且权限范围内的任务完成，其他任务有明确阻塞和负责人”，不是删除量最大化。
