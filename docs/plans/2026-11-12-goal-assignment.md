# 目标运行归属与可核对进展

日期：2026-11-12。基线：`e9d7202`。本轮只完成R7的精确归属与最近运行，不自动判断目标完成。

- 在TaskService.send的store.once事务中、guard之后冻结goalAssignment={goalId,revision}。
  新定时、手动、邮件运行以当前可信计划关联的active目标为准。goalContext仅是提示材料，不是归属。
- 同请求/恢复保留原任务；重发、回答、明确改稿与补回复继承源字段，材料/引用/计划来源不继承。
  无字段的历史不回填；暂停目标下显式接管计划的新运行不归暂停目标。
- GET /api/goals/:id/progress只投影精确匹配的最近10条归属运行；排除撤回与仅补回复任务。
  返回taskId、goalRevision、createdAt、status、kind、可选routine及明确保存/发布的deliverable标识；
  不返回prompt、response、raw error、phase、邮件或凭据。历史关联变化不改变归属。
- 先写行为/HTTP红灯，后实现并跑绿；真实SIGKILL覆盖定时准入、手动提交与邮件准入/游标。
  页面由并行UI任务实现，root负责集成E2E、独立审阅和文档索引。

兼容与回滚：仅新增可选JSON字段，无新表、依赖或数据库迁移；旧记录不改写。
安装前按现行发布流程备份数据；回滚代码保留新字段，旧宿主不以当前关联回填历史。
