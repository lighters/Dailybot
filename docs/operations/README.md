# 验收记录与运行文档索引

整理日期：2026-10-27。这个目录放验收记录、独立审阅、运行说明和经验教训。新记录命名 `YYYY-MM-DD-<主题>-acceptance.md`，写完在对应分组加一行；2026-10-22 之前的文件没有日期前缀，不改名。每条记录写明日期、基线提交、验证方式与限制；状态变化改在原记录里。

## 持续更新的文档

| 文件 | 内容 |
|---|---|
| [runbook.md](runbook.md) | 本地运行、服务、发布、排障 |
| [dailybot-maintain.md](dailybot-maintain.md) | 连接器写入说明的历史核对记录 |
| [lessons-learned.md](lessons-learned.md) | 迭代复盘与已知问题 |
| [device-access.md](device-access.md) | 电脑和手机访问同一个 Dailybot（2026-10-15 写，runbook 引用） |
| [real-acceptance-20261024.md](real-acceptance-20261024.md) | 真实模型验收记录（MiniMax，10-24 起，含修复后重跑与缺陷 D1–D9）；用例见 [plans/2026-10-24-real-acceptance-e2e-cases.md](../plans/2026-10-24-real-acceptance-e2e-cases.md) |

## 本轮

- [公开工作资料与真实模型评测](2026-12-30-public-work-acceptance.md) · 企业微信、飞书、Gitee 公开来源，两期纪要对照和 12 项真实模型场景。

- [连续交办与原文核对](2026-12-30-continuous-work.md) · 改口与恢复、受阻计划、会议依据、分层记忆、交付采用、空闲调度与输入对照。

- [国内应用与首次交办](2026-12-13-domestic-apps-acceptance.md) · 插件市场、应用资料、状态跟进、完整测试与浏览器性能对照。

- [开发代理文档审计](../../evals/context-audit/README.md) · 逐条复核、盲测结果及自动检查。

- [公开历史清理](2026-12-05-public-history-note.md)：从重写后的历史移除验收截图和换电脑副本，并改掉“源码保持私有 / 更新需要只读令牌”的现行说法。

- [企业微信按需安装连接组件](2026-11-19-wecom-cli-setup-acceptance.md)：确认、固定发布包校验、安装后自动出码及隔离验收。

- [三阶段界面统一总验收](2026-11-19-ui-consistency-final-acceptance.md) · 各阶段结果、权限与技能交互、助手详情和三宽改前改后截图

- [应用连接列表与行内详情](2026-11-19-connector-settings-phase3-acceptance.md) · 三宽改前改后、令牌失败重试、扫码与断开

- [模型服务设置行、按钮与状态提示](2026-11-19-model-settings-phase3-acceptance.md) · 三宽改前改后、键盘选型与连接失败重试

- [Bot 与共用记忆编辑器](2026-11-19-memory-editor-acceptance.md) · 三宽截图、两个独立会话的版本冲突、取消与读回

- [Page 版本、模拟与截断提示](2026-11-19-page-facts-acceptance.md) · 单群、阅读、历史及实际双格式下载对照

- [通用、通知与更新设置行统一](2026-11-19-settings-phase1-acceptance.md) · 三宽图、交互实测及独立审阅
- [默认模型选择](2026-11-19-default-model-acceptance.md)：工作区级指定模型、持久路由、跨设备状态与三宽验收。

- [桌面状态图标移除](2026-11-19-desktop-menu-acceptance.md)：检查更新、日志与卸载入口归入 Dailybot 应用菜单。

- [外观与主题配置](2026-11-16-appearance-themes-acceptance.md)：T3 风格预览卡、六套主题、自定义颜色与 JSON、本地偏好、三宽及独审修复；含 11/17 整卡点击及说明／返回对齐。

- [桌面窗口按钮间距](2026-11-16-desktop-titlebar-spacing-acceptance.md)：客户端收起栏加宽 24px，三宽渲染与独立源码审阅；未安装发布。

- [真实工作入门](2026-11-14-real-work-onboarding-acceptance.md)：正式宿主拒绝默认Faux、新欢迎/共用连接/返回草稿，计划等待与旧模拟恢复；119全集及独审。

- [原消息聚焦与成果导航](2026-11-14-navigation-focus-acceptance.md)：#130、手机归档、未保存候选与保存后迟到筛选；真实浏览器失败/修后和独立审阅。
- [118项E2E统一验收](2026-11-14-e2e118-acceptance.md)：全部脚本登记、旧入口与特殊宿主维护；完整冻结集合、失败记录与合成边界。

- [E2E债务第三批](2026-11-14-e2e-debt-batch3.md)：失败计划/交办队列状态投影、种子边界和负例；87/118登记，计划历史手机焦点#130独立保留。

- [E2E债务第二批](2026-11-14-e2e-debt-batch2.md)：首屏、技能编辑与单双聊丢回执4项纳入runner；85/118登记、负例和6项相关回归通过。

- [技术债当前主干集成](2026-11-14-debt-integration.md)：既有8PR与新token/E2E守卫组合304/3383、7场景及独审通过；保留未完成与像素差异边界。

- [E2E登记补齐](2026-11-14-e2e-registry-coverage.md)：三个场景纳入runner，修复计划删除严格定位；完整业务/焦点断言保留。

- [Rex / agy 全仓审计与架构迭代](2026-11-14-repository-audit.md)：四路证据、主控纠偏、五个原子PR与后续门禁；生产未变更。

- [A-02 流式投影旧重载清理](2026-11-14-project-steps-cleanup.md)：20行冗余分派移除，调用链/Git证据、全量检查与独审；生产未更换。

- [工作区改动整理](2026-11-14-worktree-reconciliation.md)：PRD/路线图保留，ui-sdk独立验证；模型引导与导航未完成改动隔离，备份和恢复位置。

- [ui-sdk 设置控件统一审阅](2026-11-13-ui-sdk-settings-review.md)：通用/通知/更新接线、共享视觉 token 和手机对齐；三宽前后图、键盘、隔离回归与独审边界。
- [ui-sdk 安装](2026-11-13-ui-sdk-setup.md)：依赖、默认样式及 Pi 技能本地接入；保留现有 Vite 框架。

- [固定自签名与公开发行](2026-11-13-public-release-acceptance.md)：首个固定签名版已公开发布，匿名下载安装与同机隔离原生升级通过；另一台 Mac 仍待实测。

- [目标详情首屏进展（#112）](2026-11-13-goal-first-screen-acceptance.md)：状态后优先显示原最近运行，三宽同批四记录前后对照、空态与待回答检查；完整检查与独审结果见记录。

- [遗留分支取舍](2026-11-13-legacy-branches-review.md)：八个固定旧头静态复核；已替代、恢复档案和候选分开，不合旧头、不扩排期，不冒称旧分支通过E2E。

- [夜间长时验收](2026-11-13-nightly-endurance-acceptance.md)：76d冻结载荷四小时双门槛与main109保留页面30分钟独审通过；PR110显式50/0与完整302/3364分别通过；保留版本、headless与in-flight边界，未发布。

- [Page、技能与资料草稿回归维护](2026-11-13-e2e-maintenance-acceptance.md)：13脚本独审、完整302/3364与明确50项通过，原生渲染器另验；保留首次39通过/11失败与修正证据。

- [计划结果读取事实与顺序](2026-11-13-inbox-read-acceptance.md)：21真实UI/HTTP、301/3360及IA/sweep已验；独审及main108组合完整检查与八专项通过。

- [助手详情读取状态与写后保鲜](2026-11-13-botdetails-read-acceptance.md)：19项/Strict3/三宽草稿独审与分支完整检查通过；main107组合301/3359与相关E2E通过，未发布。

- [成果列表读取事实](2026-11-13-results-read-acceptance.md)：24＋24、71 相关测试与独审通过；当前条件未知不假空、旧快照标明；main106 组合完整检查与六专项通过。

- [目标负责人名称与聊天动作](2026-11-13-goal-owner-layout-acceptance.md)：36真实UI/HTTP、38测试及producer三宽/Goals/IA/sweep通过；独审及main105隔离组合通过。

- [目标里的原提问卡与三期交付链](2026-11-13-goal-pending-acceptance.md)：51 项、Strict/SSE 和 5 Task/16 本地 Faux 的独审通过；主干组合完整检查与八项 E2E 已通过。

- [当前上下文中的全局错误提示](2026-11-13-error-host-acceptance.md)：24项、44测试、IA/sweep及最终独审通过；root组合通过，成果失败误空态另记。
- [目标操作可信回执](2026-11-13-goal-receipts-acceptance.md)：33业务状态/独审及九项组合E2E通过；四项手机读取错误随后由第九轮修复，历史反例保留。
- [目标计划时间与阻塞摘要](2026-11-13-goal-plan-status-acceptance.md)：独审、3333项测试与八项组合E2E通过；未发布客户端。
- [全局列表与新建助手回执](2026-11-13-global-lists-acceptance.md)：14项、Strict2、合成连接及独审chat/context已验；与第五轮e088组合297/3325与七专项通过。
- [单聊资料快照与发送回执](2026-11-13-bot-context-acceptance.md)：资料访问/读取排序、消费回执与草稿/请求拥有权；主干组合与独审已通过。
- [E2E宿主隔离与有界收尾](2026-11-13-e2e-host-acceptance.md)：精确instance归属、IA失败传播与自有PGID收尾；17项独审和完整check通过，presence按真实准入与取消回执复验通过。
- [聊天与记忆可靠性](2026-11-12-context-reliability-acceptance.md)：访问归属、丢回执幂等、慢刷新及满额导入确认；2026-11-12夜间迭代。
- [群聊读取可靠性](2026-11-13-group-read-acceptance.md)：新消息、消费附件、Page与旧访问错误统一隔离，含StrictMode红绿。
- [Page与持续工作回归维护](2026-11-13-page-flow-e2e-acceptance.md)：三份旧UI测试按真实Page路径核验版本和持久状态，未新增产品功能。
- [目标归属与最近运行](2026-11-13-goal-progress-acceptance.md)：任务冻结目标版本，历史不推断；原目标子页显示确切记录并定位原消息。
- [目标暂停屏障](2026-11-12-goal-hold-acceptance.md)：事务内拒绝仍受目标暂停控制的手动运行，保留重放、单计划接管与历史计划复用；完整目标进展链仍待实施。

- [2026-11-08 换电脑代码交接](2026-11-08-computer-transfer.md)：主干同步、未合入工作备份分支、恢复验证与应用数据迁移边界。

- [PR #93 审阅修复](2026-11-07-enterprise-review-fixes.md)：非法网关拒绝降级、重装/接管保留地址、旧固定码不进入额度请求。

- [2026-11-07 企业授权版分支验收](2026-11-07-enterprise-authorization-acceptance.md)：设置授权码按需启用、网关隔离与SIGKILL；离线验证完成，真实部署待指定。

- [全界面控件样式检查](2026-11-06-control-styles-acceptance.md)：351 处声明与 72 个表单状态检查，五类补修及巡检失败门槛。

- [模型密钥表单修复](2026-11-06-model-key-form-acceptance.md)：原生灰框与横排修复，复用设置样式；六组尺寸/主题与失败保留输入验证。

- [Issue #87–#90 修复](2026-11-06-issues-87-90-acceptance.md)：未读回访、刷新与设置焦点、差异视觉；隔离 E2E 和独立审阅。

- [workspace-next 实施验收](2026-11-05-workspace-next-acceptance.md)：隔离分支实现、三宽对照与独立复验；未安装或发布。

- [Page 原型逐项还原](2026-11-03-page-parity-acceptance.md)：独立分支的同内容对照、三宽浅深截图与目录/阅读回归；尚未发布。
- [Page 主干集成与本地发布](2026-11-03-page-local-release.md)：main 已推送；本机安装 0.20261103.0 / de206931，健康核对通过。
- [Page 三项 P1 修复复验](2026-11-03-page-fixes-acceptance.md)：自然指令、取消收录与撤回引用修复；3238 测试与浏览器复验通过，agy 独立审阅 Pass（87 项定向测试），未合入发布。

- [Page 独立复验：需修后再验](2026-11-03-page-independent-review.md)：专项与浏览器通过，但额外复现自然语言误拒、取消收录不可达、撤回引用出站三项 P1。

- [Page实施分支验收](2026-11-03-page-acceptance.md)：显式产物、Stage/Share、群/父链权限、SIGKILL与三宽浅深。

- [Magpie 价格分档修复](2026-11-03-magpie-pricing-fix.md)：修复昂贵/未知模型误入经济，价格单位与policy 8回归。

- [2026-11-03 Magpie 验收](2026-11-03-magpie-acceptance.md)：本机网关、动态目录、Pi 流、撤销与三宽浏览器验收。

- [2026-11-02 持久恢复验收](2026-11-02-persistent-recovery-acceptance.md)：退避、诚实状态、SIGKILL、独立审阅及本机发布。

- [账号遗留CSS清理](2026-11-14-account-css-cleanup.md)：死选择器证据、完整回归、三宽像素一致和独审。

## 验收记录（按能力分组，组内按日期）

### 聊天与消息

| 日期 | 记录 | 范围 |
|---|---|---|
| 10-17 | [chat-ergonomics](chat-ergonomics-acceptance.md) | 聊天体验 |
| 10-17 | [steps-timeline](steps-timeline-acceptance.md) | 工具步骤时间线 |
| 10-17 | [issue1-failure-recovery](issue1-failure-recovery-acceptance.md) | 回复失败与模型路由（issue #1 G1） |
| 10-18 | [g2-status](g2-status-acceptance.md) · [g3-starters](g3-starters-acceptance.md) · [g7-labels](g7-labels-acceptance.md) | 模型状态如实显示、起步任务、界面语言与入口名称 |
| 10-20 | [message-recall](message-recall-acceptance.md) | 撤回与复制消息 |
| 10-20 | [question-card](question-card-acceptance.md) | 提问卡（R2-08） |
| 10-21 | [message-actions](message-actions-acceptance.md) | 表情回应、引用回复、更多动作（R1-11） |
| 10-21 | [conversation-search](conversation-search-acceptance.md) | 聊天检索 |
| 10-22 | [autolink](autolink-acceptance.md) | 网址自动变链接 |
| 10-23 | [edit-before-send](2026-10-23-edit-before-send-acceptance.md) | 确认卡上先改再发（R4-09） |
| 10-24 | [phone-first-tap](2026-10-24-phone-first-tap-acceptance.md) · [phone-message-gaps](2026-10-24-phone-message-gaps-acceptance.md) | 手机上第一次点按、消息下方空行 |
| 10-27 | [pending-group](2026-10-27-pending-group-acceptance.md) | 从“待处理”打开群里的卡片 |

- [Page旧说明CSS清理](2026-11-14-page-css-cleanup.md)：旧DOM替代证据、Page回归、三宽像素一致与独审。

- [Page token 守卫](2026-11-14-page-token-coverage.md)：CSS枚举、局部别名合同、负例验证；仅测试改动。

### 资料与成果

| 日期 | 记录 | 范围 |
|---|---|---|
| 10-18 | [g4-library-in-chat](g4-library-in-chat-acceptance.md) | 聊天里添加资料 |
| 10-18 | [issue5-documents](issue5-documents-acceptance.md) | 导入 PDF 与 Word |
| 10-18 | [g8-deliverable](g8-deliverable-acceptance.md) · [g9-schedule-from-result](g9-schedule-from-result-acceptance.md) | 成果卡、从成果到例行任务 |
| 10-18 | [issue7-results](issue7-results-acceptance.md) | 成果入口与版本关系 |
| 10-20 | [result-workspace-20261020](result-workspace-acceptance-20261020.md) | 成果工作区补全 |
| 10-21 | [result-to-library](result-to-library-acceptance.md) · [library-draft](library-draft-acceptance.md) | 成果存入资料、资料草稿（R2-09） |
| 10-22 | [result-actions](result-actions-acceptance.md) | 成果卡动作收敛 |
| 10-23 | [issue7-saved-results](issue7-saved-results-acceptance.md) | 已保存计数与手机首屏 |
| 10-28 | [persistent-chain](2026-10-28-persistent-chain-acceptance.md) | P1 一次交付、技能、计划、目标的已有路径文案与边界（已集成验证） |

- [连续失败状态E2E](2026-11-14-e2e-routine-failure-state.md)：API与UI暂停/等待一致、真实归属、临时路径守卫与负例；预算等待为合成状态。

### 计划与通知

| 日期 | 记录 | 范围 |
|---|---|---|
| 10-15 | [routine-budget](routine-budget-acceptance.md) · [routine-execution](routine-execution-acceptance.md) · [routine-reply](routine-reply-acceptance.md) | 自然语言计划与预算、到点执行与恢复、回复恢复 |
| 10-18 | [issue6-routine-source](issue6-routine-source-acceptance.md) | 从成果创建的计划绑定来源 |
| 10-20 | [routine-inbox](routine-inbox-acceptance.md) · [routine-notifications](routine-notifications-acceptance.md) | 计划结果收件箱（R2-10）、系统通知（issue #11） |
| 10-23 | [mail-trigger](2026-10-23-mail-trigger-acceptance.md) | 新邮件触发计划（R2-19） |
| 10-27 | [goals-a-branch](2026-10-27-goals-a-branch-acceptance.md) | 目标（R7-01 方向 A）：左栏“目标”、目标页、计划随目标暂停与恢复（10-27 分支阶段验收） |
| 10-27 | [feed-c-branch](2026-10-27-feed-c-branch-acceptance.md) | 动态卡（R7-02 方向 C）：来源标注、两个按钮、按哪一版偏好生成 |
| 10-28 | [bot-responsibility](2026-10-28-bot-responsibility-acceptance.md) | P1 BotDetails 只读责任摘要，现有 details 聚合、真实 HTTP 与隔离浏览器证据（已集成验证） |
| 10-28 | [goals-pr-review](2026-10-28-goals-pr-review.md) | PR #84：暂停归属、完整请求守卫、跨客户端刷新、SIGKILL、主干集成及只读重答兼容 |
| 10-28 | [pr85-digest-integration](2026-10-28-pr85-digest-integration-acceptance.md) | PR85 四项 P2：发布指纹、选中条目引用、成果正文统一、失败卡与 SIGKILL 恢复 |
| 10-28 | [github-issue-triage](2026-10-28-github-issue-triage.md) | GitHub 开放 issue 分流：已解决项、转入路线图的 feature 与保留验收边界 |

- [丢回执E2E加固](2026-11-14-e2e-lost-receipts.md)：真实HTTP准入、requestId/taskId幂等、附件快照与未达改写，移除固定等待。

- [未开始交办队列E2E](2026-11-14-e2e-delegation-queue-state.md)：精确父子任务/计划顺序与页面投影、浏览无写副作用、合成边界。

### 助手协作与群聊

| 日期 | 记录 | 范围 |
|---|---|---|
| 10-21 | [multi-delegation](multi-delegation-acceptance.md) | 一次交给多个助手（G10 B1），含 10-25 更新 |
| 10-22 | [group-chat](2026-10-22-group-chat-acceptance.md) | 助手群聊（方向 A），含已确认的选择 |
| 10-23 | [group-main-integration](2026-10-23-group-main-integration.md) · [issue23-group-reliability](issue23-group-reliability-acceptance.md) | 群聊合入主线、G1–G4 可靠性修复 |
| 10-23 | [group-attachments](2026-10-23-group-attachments-acceptance.md) · [group-results](2026-10-23-group-results-acceptance.md) · [group-questions](2026-10-23-group-questions-acceptance.md) · [group-mention-echo](2026-10-23-group-mention-echo-acceptance.md) | issue #28 四项（分支方案） |
| 10-24 | [group-rework](2026-10-24-group-rework-acceptance.md) · [group-command-cards](2026-10-24-group-command-cards-acceptance.md) · [group-drafts-integration](2026-10-24-group-drafts-integration.md) | 群里继续修改、成员的命令卡、四项草稿集成 |
| 11-14 | [chat-pagination-dedup](2026-11-14-chat-pagination-dedup.md) | 群聊复用共享分页常量，HTTP逻辑不变，全量检查及独审 |
| 10-24 | [pending-summary](2026-10-24-pending-summary-acceptance.md) | 待处理汇总（R4-07 方向 B） |

- [首屏与技能E2E维护](2026-11-14-e2e-entry-skills.md)：按现行连接旅程核对唯一入口，技能409/草稿/导入状态硬断言。

### 记忆、职责与技能

| 日期 | 记录 | 范围 |
|---|---|---|
| 10-18 | [g10-memory](g10-memory-acceptance.md) | 可控记忆（单个助手） |
| 10-19 | [propose-memory](propose-memory-acceptance.md) | 模型提议记忆，含 10-24 更新 |
| 10-21 | [skills](skills-acceptance.md) | 技能（R2-05） |
| 11-14 | [summary-cleanup](2026-11-14-summary-cleanup.md) | 未调用摘要包装器删除，真实事务写入保留，全量检查及独审 |
| 10-26 | [profile-proposal](2026-10-26-profile-proposal-acceptance.md) · [shared-memory](2026-10-26-shared-memory-acceptance.md) | 助手提议修改职责（R4-06）、共用记忆（R4-01） |

### 模型、工具与联网

| 日期 | 记录 | 范围 |
|---|---|---|
| 11-14 | [budget-clock-tests](2026-11-14-budget-clock-tests.md) | 预算测试日期冻结，新增上海跨日真实预留验收，不改生产代码 |
| 10-16 | [model-routing](model-routing-acceptance.md) | 模型自动选型，含 10-24 真实模型更新 |
| 10-18 | [g5-capabilities](g5-capabilities-acceptance.md) | 能力说明 |
| 10-19 | [weather-tool](weather-tool-acceptance.md) · [connect-model-prompt](connect-model-prompt-acceptance.md) | 天气工具、首次打开提示连接模型 |
| 10-20 | [free-model](free-model-acceptance.md) · [tool-registry](tool-registry-acceptance.md) | 内置免费模型、工具注册表与离线回归集 |
| 10-21 | [web-search](web-search-acceptance.md) · [web-research](web-research-acceptance.md) | 联网搜索、联网研究 |
| 10-28 | [connect-model-dialog](2026-10-28-connect-model-dialog-acceptance.md) | 首次连接弹窗、先验证后保存、模拟消息持久重答与六项审阅修复 |

### 连接工作应用与权限

| 日期 | 记录 | 范围 |
|---|---|---|
| 10-20 | [connector-plugins](connector-plugins-acceptance.md) | 连接器插件框架与 GitHub / Gitee |
| 10-22 | [feishu](feishu-connector-acceptance.md) · [wecom](wecom-connector-acceptance.md) · [notion](notion-connector-acceptance.md) · [imap](imap-connector-acceptance.md) | 四个连接器（C1–C4） |
| 10-22 | [grant-by-link](2026-10-22-grant-by-link-acceptance.md) · [permissions](2026-10-22-permissions-acceptance.md) · [qr-login](2026-10-22-qr-login-acceptance.md) | 按链接授权、权限总览（R2-16）、扫码登录（R2-18） |
| 10-23 | [grant-titles](2026-10-23-grant-titles-acceptance.md) · [connector-onboarding](2026-10-23-connector-onboarding-acceptance.md) | 授权列表写名称、企微真实连接与飞书用户连接 |

### 电脑、服务与客户端

| 日期 | 记录 | 范围 |
|---|---|---|
| 10-17 | [host-service](host-service-acceptance.md) | 本机后台服务（R5-01） |
| 10-19 | [local-computer](local-computer-acceptance.md) | 本机执行 shell 命令，含 10-25 更新 |
| 10-19 | [desktop-client](desktop-client-acceptance.md) | 桌面客户端与每日发布（Tauri 版，后换 Electron） |
| 10-19 | [issue2-environment-prep](issue2-environment-prep-acceptance.md) | 切换数据目录与环境名（issue #2 A 阶段） |
| 10-21 | [electron-shell](electron-shell-acceptance.md) · [update-prompt](update-prompt-acceptance.md) | Electron 外壳、更新提示 |
| 10-27 | [card-expiry-24h](2026-10-27-card-expiry-24h-acceptance.md) | 无人在场的命令确认时限：默认 24 小时，可调 10 分钟到 7 天（R4-08） |

### 界面与设计

| 日期 | 记录 | 范围 |
|---|---|---|
| 10-18 | [g6-sidebar](g6-sidebar-acceptance.md) | Bot 列表状态与同名区分 |
| 10-19 | [ui-redesign](ui-redesign-acceptance.md) · [side-panel-settings](side-panel-settings-acceptance.md) | 对话优先改版、设置窗口与侧栏 |
| 10-21 | [one-panel](one-panel-acceptance.md) · [direction-c](direction-c-acceptance.md) · [presence](presence-acceptance.md) · [design-tokens](design-tokens-acceptance.md) | 单一右栏与入口清单、顶栏只留助手身份、在场感、设计 token |
| 10-22 | [avatar-menu-20261022](avatar-menu-acceptance-20261022.md) · [ui-night](2026-10-22-ui-night-acceptance.md) | 头像右键菜单（分支，未合入）、界面小项 |
| 10-28 | [p0-roster](2026-10-28-p0-roster-acceptance.md) | P0 列表责任状态、当前动作/失败/待处理/未读、完整读屏身份与 1/10/30 规模验收（分支交付） |

### 审阅、issue 复核与夜间修复

| 日期 | 记录 | 范围 |
|---|---|---|
| 10-18 | [issue1-review-fixes](issue1-review-fixes-acceptance.md) | 独立复核 F1–F5 修复 |
| 10-20 | [issues-20261020](issues-20261020-acceptance.md) | GitHub issue 修复 |
| 10-21 | [nightly-fixes-20261021](nightly-fixes-20261021-acceptance.md) | 夜间修复 |
| 10-23 | [pr22-review](2026-10-23-pr22-review.md) · [maintenance-review](2026-10-23-maintenance-review.md) · [issue-closeout](2026-10-23-issue-closeout.md) | PR #22 审阅、GitHub 维护评估、未结 issue 复核 |
| 10-27 | [review-79-backend](2026-10-27-review-79-backend-acceptance.md) | PR #79 待决 4–8：连接器断开恢复、交办名字、联网关闭时的命令规则、循环守卫、共用记忆 |
| 10-28 | [pr86-integration](2026-10-28-pr86-integration-acceptance.md) | PR #86 集成：断开重试保留意图、pip 远端来源、回环代理与裸通配符修复，独立复审与 SIGKILL |

每日代码审阅的结论在 [lessons-learned.md](lessons-learned.md) 的“每日审阅记录”一节，PR 见 GitHub。

## 历史记录（2026-10-13 至 10-15，MVP 与第一阶段）

这些记录的状态以 ROADMAP 为准，只保留当时的上下文。

| 记录 | 内容 |
|---|---|
| [progress.md](progress.md) | MVP 第一阶段执行记录（10-13） |
| [parallel-work.md](parallel-work.md) | 后端并行实现分工（10-13） |
| [foundation-acceptance](foundation-acceptance.md) | 第一阶段验收：恢复底座与用户 Bot |
| [m1-foundation-acceptance](m1-foundation-acceptance.md) | M1 真实工作底座验收 |
| [ui-device-acceptance](ui-device-acceptance.md) | Grok Bot 风格工作台与跨设备验收 |
| [grokbot-iteration-acceptance](grokbot-iteration-acceptance.md) | 资料、专业 Bot 协作与成果验收（10-15） |

- [聊天阅读布局修订](2026-11-06-chat-reading-layout-acceptance.md)：Grokbot截图对照、全高阅读和三宽密度测量。
