# E2E第三批：连续失败暂停与预算等待显示

基线45d3a38b，2026-11-14，Rex/agy实现、主控验证。仅修改场景与种子，不改产品调度、预算或界面。

旧脚本通过计划名文本选中两行（责任摘要与真实计划），实际退出1。
现按精确删除计划按钮限定可操作行，断言唯一行、paused开关false/恢复名称、waiting开关true/暂停名称。
HTTP真实读取计划状态、lastTaskId、revision、3个失败Task的bot/routine/revision/error，浏览前后Task ID与revision及liveRequests不变。
移除600ms动画sleep，使用reducedMotion和可见条件，不削弱断言。

种子真实runRoutineNow准入3次，但通过tasks.finish手工标失败，随后真实tick触发自动暂停；
这不是实际provider失败。预算等待状态是手工lastError夹具，绝不声称真实预算耗尽或恢复执行已验证。
种子输出确切两个计划和三个Task的身份，并try/finally关闭应用；真实路径必须在OS临时目录内。
两种子均实测拒绝目录外、临时根目录及symlink逃逸（6项exit2，未写任何数据库）。

主控三宽1280/1920/375实跑通过并看图；负例把waiting页面回包改为paused=true时明确退出1，注入已恢复。
check304文件/3383测试、类型与全部构建通过；6项相关E2E组合通过。独立只读审阅通过，未亲自重跑测试。
本机证据在 `Dailybot-e2e-debt-20261114-1445/evidence/` 的baseline/updated/states-final、negative和combined-regression记录。
无真实模型/用户数据、无schema迁移或生产发布；revert本测试提交即可回滚。
