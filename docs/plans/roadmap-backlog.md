# Roadmap 任务卡与候选池

> 2026-11-03 排期收敛：当前只推进目标进展、一个真实资料来源、会议工作闭环，以及后续云宿主。
> **本文件保留历史编号、合同草案与研究输入，不是并行执行清单。** 旧 P0 / P1、阶段顺序和“下一轮”不构成当前排期；
> 只有 [ROADMAP.md](../../ROADMAP.md) 明确列入的增量才进入实施，其余待真实需求证明后重新评估。
> 已实现功能继续维护，安全与可靠性缺陷优先修复；当前能力状态以最新代码与验收为准。
> 同日后续决定：Owner 已确认 Grok 对齐 Page 原型，作为 UI/成果当前迭代优先执行，见[实施计划](2026-11-03-grok-page-iteration.md)。
> 四项业务主线保留，R7-01 页面增量在 Page 集成后接入；不恢复被否决的 B 原型或 #27 未定向导。

最近规划补充：2026-11-02，加入 [Cumora 补强任务卡](#cumora-followups)，挂接已有主线。
R7-01 Goals 方向 A、R7-02 Feed 方向 C 首版已合入 main（2026-10-28，PR #84/#85），真实工作闭环仍待验收；当前状态以 ROADMAP 为准。

更新：2026-10-25（加入独立评测条目 E1）；2026-10-22（按语义检索设计评审加入 R1-13、R2-17；按 Grok Bot 0.75 差异分析加入 R2-15、R2-16、R4-06、R4-07，并补充 R4-01、R5-04、R6-01）；2026-10-21（加入 R1-11 消息动作；文末 2026-10-18/20 条目）· 基线：`b7349e7`（M1 补充与 R2-05/R2-08/R2-09/R3-01/R4-01 的 Grok Bot 对照补充）；2026-10-17 加入 R1-10、R5-06，并按 Cue 对照修订 R2-05/R2-06/R4-01/R6-02/R6-04；其余卡片基线 `582b7af`。来源：[ROADMAP.md](../../ROADMAP.md)。M1 已展开为逐步执行计划：[2026-10-15-m1-real-work-foundation.md](2026-10-15-m1-real-work-foundation.md)。

M2–M6 依赖尚未决定的平台、部署目标或 M1 产出的合同，因此这里写到“可以开工的 spec”粒度：目标、阻塞决策、文件边界、冻结合同草案、测试与验收证据。进入某阶段时，协调者先确认阻塞项，再按 M1 计划的格式（writing-plans）把该阶段的卡片展开为 TDD 步骤。卡片中的类型名是合同草案，展开计划时可以调整，但必须在同一份计划里统一。

<a id="cumora-followups"></a>

## Cumora 补强任务卡（2026-11-02）

状态：Owner 已要求纳入规划，以下增量均未实施或验收。对照 Cumora `fd3d6c5` 与 Dailybot `783ea112` 的源码，
只运行了上游 `guard-llm-tracked` 静态守卫，未启动上游服务或运行其集成测试。
这些卡片补充已有条目，不新开产品阶段；已有实现不重新标成待开发，实施前只补尚缺的行为与验收。
沿用用户选定的界面方向、Pi Durable、现有身份、权限、预算和持久任务合同；新增入口仍须先按 Design 冻结。

### P1 · #27 / R2-18 — 连接可用性与可恢复的阻断状态

- **用户价值**：知道连接后究竟能做什么，以及为什么仍读不到指定资料。
- **范围**：先选一个已接入平台，在现有连接旅程中区分配置已保存、身份验证、资源授权、最近读取结果及检查时间。
  检测成功不自动授予资源；一次读取成功不承诺全部资源可读。失败给出具体下一步，不只显示“重新连接”。
- **边界**：后端事实决定状态，旧检查标明时间；不因登录存在就写“可用”，也不新增通用健康评分。
  按 #27 已有方向决策实施，未定的视觉稿保持待定；不恢复用户暂停的 #3 账号验收。
- **验收**：完成配置→授权一个资源→真实只读→撤权；覆盖凭据失效、资源拒绝、网络失败、结果过期与重试。
  浏览器实际点击并读回后端；合成账号测试与真实账号证据分列，真实账号缺失时不能标记整体验收完成。
- **参考**：[能力检测与阻断原因](https://github.com/yetone/cumora/blob/fd3d6c58cb426dcd8371426e8f92526dcf56136e/server/src/agents/computer/engine.ts#L426)。
  这是把设备状态设计应用到连接旅程，平台检查方式需按各连接器实现。

### P1 · R7-01 — 基于明确依据的持续跟进

- **用户价值**：目标交办后，有新情况能继续推进，并在原目标看到依据、成果、卡点和下一步。
- **现状与范围**：Goals / Feed 首版已合入；本项补真实目标生命周期与触发依据，复用现有 Routine 或已接入事件来源。
  未接入的事件来源不显示为可选触发，不新建周期性“找事做”的空闲循环。
- **合同**：仅处理用户已交办且未暂停/结束的目标；冻结目标版本、输入范围和预算，记录触发来源与稳定事件标识。
  同一事件重放不重复准入；暂停、等待用户和无变化时保持安静。需要分类模型时，其调用同样计入预算。
- **验收**：一个真实目标完成交办→首次成果→修订→等待→继续→结束；验证无变化、重复事件、预算耗尽、
  暂停与准入竞态、强杀恢复。检查聊天、目标、计划和成果引用一致，不以生成次数或模型自述证明推进。
  执行时重新确认可用连接和当前预算，不沿用历史批次的剩余调用额度。
- **参考**：[有依据的工作议程](https://github.com/yetone/cumora/blob/fd3d6c58cb426dcd8371426e8f92526dcf56136e/server/src/agents/agenda.ts#L301)。
  不采用其议程为空或分类失败时退回通用空闲唤醒的策略。

### P1 · R3-01 / 群聊 — 可核对的接手与阻塞状态

- **用户价值**：分清主助手已接受指令、专业助手已接手、正在等待与已经交付。
- **范围**：对照当前责任摘要和群聊状态，仅补缺失投影；沿用父子 Task、Run、原群消息及成果引用，不另存一套接手账本。
  保留明确点名、成员冻结和顺序交办；自动选人、超时换人或广播不在本卡范围。
- **合同**：接手须绑定当前子任务；同一助手在别处启动运行不能算本任务接手，更不能算完成。
  部分失败和取消分别显示，不用一条“已完成”覆盖未交付成员；没有重试事实不能显示正在重试。
- **验收**：两位成员顺序交办，覆盖排队、首位失败、部分成果、停止与刷新/重启；另启该助手的无关任务，
  原群状态不被推进。UI 与实际 Task/Run 一致，重复操作不多建子任务。
- **参考**：[候选与租约实现](https://github.com/yetone/cumora/blob/fd3d6c58cb426dcd8371426e8f92526dcf56136e/server/src/agents/routing-claims.ts#L75)。
  只借鉴可观察的接手过程，不采用该文件以任意 run 启动判定 served 的宽松规则。

### P1 · R5-03 / Dispatcher — 恢复重试分类与有界退避

**2026-11-03 更新**：Dispatcher 重入退避、阶段投影、父子避让、存储失败健康状态已完成并装入本机 `0.20261103.0`；
见[验收](../operations/2026-11-02-persistent-recovery-acceptance.md)。Pi 内部执行硬冻结、永久挂起公平性和真实磁盘故障不属于本轮已验证范围。

- **用户价值**：暂时故障能恢复，持续故障不反复空转，也不制造重复成果或外部动作。
- **范围**：针对 Dispatcher 当前准入/投影异常的恢复路径，先复现持续异常，再补持久下次尝试时间、失败分类与有界退避。
  正常执行与恢复共用现有并发/预算限制，不引入 Redis、第二个队列服务或新的 Agent loop。
- **合同**：复用原 Task/Run；退避不跨过取消、授权撤销或预算限制；已保存模型结果只补投影。
  参数使用命名常量或受校验设置，实施计划确定上限；未知外部结果先核对，不能因重试计时到期再次写入。
- **验收**：持续故障下尝试次数受限；重启保留退避；恢复成功只结算一次；积压恢复不挤占全部正常工作；
  重试等待中取消/撤权生效；关键边界用 SIGKILL。新增持久字段需旧数据默认、迁移、备份与回滚说明。
- **参考**：[唤醒重试分类与稳定标识](https://github.com/yetone/cumora/blob/fd3d6c58cb426dcd8371426e8f92526dcf56136e/server/src/agents/scheduler.ts#L117)。

### P2 · 用量与预算 / R1-10 — 模型消耗用途归因

- **用户价值**：看清哪位助手、哪项任务和哪类后台工作消耗了调用与 token，判断持续跟进是否值得。
- **范围**：扩展现有 calls 与用量投影；主任务、摘要、实际存在的路由/分类调用按用途归因。
  关联 Task/Bot，目标通过可信关系汇总；未发生的调用类型不添加空指标，也不新增第二套预算账本。
- **合同**：保留请求预留的硬准入；usage 缺失显示未知，费用注明来源与是否估算，不能以零代替未知。
  父子汇总不重复计数；失败/中断保留记录，缓存命中和用量完整性可查。静态守卫仅辅助发现绕过计量的调用路径。
- **验收**：普通任务、交办、摘要、失败和缺 usage 各一例；父子合计与调用明细一致，重放不重复计量；
  未知模型价格不展示精确费用。迁移旧记录时保留未知，不回填猜测用途或历史价格。
- **参考**：[用途与测量标记](https://github.com/yetone/cumora/blob/fd3d6c58cb426dcd8371426e8f92526dcf56136e/server/src/agents/llm-ledger.ts#L48)。
  不采用其部分观测账本写失败即可丢弃的策略替代 Dailybot 持久预算。

### P2 · 随 R4-01、R6-04/R6-05 推进 — 记忆与设备边界

两项独立挂接，不互为依赖，不因同列于此而一起开发：

- **R4-01 项目记忆**：项目/资料归属合同明确后，为记忆补来源和适用范围；保留用户确认、可编辑与任务冻结快照。
  归属不明保留原范围或待确认，置顶不代表共享授权。验收两个项目交叉读取、归属查询失败、删除后新旧任务差异，
  不把历史 Bot 记忆自动变成项目或全局记忆。
  参考 [记忆来源](https://github.com/yetone/cumora/blob/fd3d6c58cb426dcd8371426e8f92526dcf56136e/server/src/agents/memory-scope.ts#L95)，
  明确不采用歧义/故障回退全局的策略。
- **R6-04/R6-05 设备状态与授权代次**：ComputerAgent 实施时区分已安装、版本兼容、OS 权限、用户授权与可执行状态；
  区分保存的期望配置与设备确认的实际配置，旧上报不能覆盖新状态。设备撤销/迁移后旧授权失效，迁回原设备也不能复活。
  验收离线改配置→重连应用、应用失败、迟到回执、A→B→A 后旧 token、撤销后旧流继续请求；沿用设备侧 fencing 和接管屏障。
  参考 [分配代次鉴权](https://github.com/yetone/cumora/blob/fd3d6c58cb426dcd8371426e8f92526dcf56136e/server/src/agents/runtime/authorization.ts#L6)
  与 [期望/实际状态](https://github.com/yetone/cumora/blob/fd3d6c58cb426dcd8371426e8f92526dcf56136e/src/desktop/MeView.tsx#L874)。
  不把配置控制流当 GUI 接管，也不把当前经批准的宿主命令执行称为沙箱。

## 小问题（2026-10-26 记录，未排期）

- 聊天没有分页：默认只取最近 200 条；从成果或待处理打开更早的回复时会扩到 1000 条，滚回最新消息后刷新改回 200 条（2026-10-27）。顶部已有“显示更早的消息”（每次 200 条，最多 1000 条，2026-10-27）；仍缺按游标分页与超过 1000 条的历史（2026-10-27 审阅提出）。2026-10-27 凌晨评估过“以某条消息为起点的窗口”（`since=<消息>`）：只是把上限从 1000 提到几千，往上翻时每次刷新又要取整个窗口，不值得；真正的做法是更早的消息单独分页、只刷新最近一页，要改聊天的合并与刷新逻辑（任务、卡片、撤回状态都要跟着分页），需要单独设计。
- ~~只生成提议卡或草稿卡的回复下面仍有“保存为成果”~~：技能草稿、职责修改提议两种已去掉（2026-10-26，`12a0cc5`）；资料草稿那一轮的回复可能带正文摘要，暂保留。
- ~~确认已失效、已取消的卡时，通用错误写“提议已处于 expired 状态”~~：改为“这张卡已失效，不能再确认”等（2026-10-26，见当晚 `fix(tasks)` 提交）。

## Grok Bot 持续 Agent 设计落地（2026-10-28）

来源：[Designing Grok Bot for a world of persistent agents](https://x.ai/news/designing-grok-bot)。本轮先做 P0/P1 的低风险增量，不改变授权、预算、RuntimePort 或入口清单合同。

### P0 · Bot roster 责任状态

- **目标**：在不增加平行入口的情况下，用户扫一眼 Bot 列表即可知道身份、当前动作、失败/阻塞和是否有待处理事项。
- **合同**：复用已有 `BotActivity`、presence、`unseen`、pending 和任务事实；状态不可由模型自由文本虚构。工作中优先显示当前动作，空闲但最近失败显示失败，待处理/计划结果保留可访问名称；不把头像状态当作授权或完成证明。
- **范围**：Bot 列表状态投影、读屏名称、键盘/手机布局；不新增状态账本，不改 Task 终态，不做云电脑预览。
- **测试与证据**：状态组合静态测试、事件刷新回归、1/10/30 Bot 搜索与同名回归；1280/1920/375 截图和无横向溢出检查。

### P1 · Bot 持续责任摘要

- **目标**：Bot 详情中把“当前负责什么、下一次何时运行、最近一次结果、需要用户处理什么”放在同一责任摘要内，复用已有目标、Routine、成果、待处理事实。
- **合同**：只读投影，不新增事实或第二账本；目标、Routine、成果、待处理仍各自保持原状态与入口。没有事实时写真实空态；失败、暂停、等待确认和宿主离线不能显示成成功或持续运行。
- **范围**：BotDetails 责任摘要和到已有聊天/目标/成果/计划结果子页的明确入口；不新增总览面板、不复制 Routine/Goal 编辑控件、不扩大权限。
- **测试与证据**：目标进行中、计划下一次、最近成功/失败、待处理、空态、归档/离线组合；刷新/事件更新；1280/1920/375 截图。

### P1 · 一次性指令到持续委托的可见链

- **目标**：让用户能理解“一次做 → 按此方式再做 → 持续跟进”的关系，而不要求理解内部对象。
- **合同**：复用现有 Skill、Routine、Goal、Deliverable 和确认卡；不自动把一次回复变成计划/目标，不新增授权；每个转换仍由用户明确确认并冻结输入、来源和能力。
- **范围**：成果/目标/计划的已有动作文案和来源提示、必要的只读链接；不实现新的 Prompt 类型或后台自治。
- **测试与证据**：一次性任务、保存成果、按成果定时、目标关联计划、失败/撤回/归档状态；重复点击和刷新不重复创建。

### P2 · Computer 可见性原则（仅记录，不在本轮开发）

未来 Computer 按 Status → Preview → Takeover 分层；在真实设备、GUI 身份、租约和授权合同冻结前，不增加屏幕预览或接管入口。
来源：Owner 本轮要求与 [Muse 功能分析](../research/2026-10-26-muse-feed-ideas-goals.md)。
状态：规划，未实现。R7 是跨阶段体验编号，不是 M6 之后才开始的新基础设施阶段。
建议顺序为 R7-01 → R7-02 → R7-03；不抢占可靠性修复，不自动扩大 Connector、云部署或真实模型预算。
功能方向已由用户要求纳入，以下合同是建议稿；实施前冻结具体字段、迁移和入口稿。

### R7-01 · P1 · 依赖现有 Task / Routine / 成果 / 待处理 — Goals 目标闭环

- **目标**：用户说“帮我持续推进这件事”后，次日仍能看到目标、最新成果、卡点、下一步及最近核对时间。
  单次任务可以完成但目标仍待用户决定；目标无需绑定计划。首版一个负责助手，不新增自主拆解与多层子目标。
- **首版**：聊天明确交办时创建目标，回显标题、完成条件、范围与下一步；不把闲聊中的愿望直接建目标。
  列表显示进行中 / 等你决定 / 已暂停 / 已完成 / 已终止，运行失败作为最近执行事实另列。
  详情关联原聊天、任务、成果版本与可选 Routine，显示按实际时间排序的进展。
  暂停或结束后关闭该目标新增运行的准入；专属计划同步停用，在途任务走已有取消协议，已发生外部操作不宣称撤销。
- **阻塞决策**：已定（2026-10-27，Owner）：入口走方向 A，去掉“等你决定”分组；首次试用场景“跟进 AI 编程助手进展，每周一页纸”；
  真实模型在 Owner 批准的 40 次批次内（[当晚计划](2026-10-27-night-iteration.md)）。不以被暂停的 #3 GitHub 连接验收为前置。
- **文件边界**：产品合同与存储迁移、任务准入/结算、`src/bots/workspace.ts`、`src/tasks/deliverables.ts`、
  `src/tasks/pending.ts`、`web/src/panel.ts`、Design 入口清单及相应界面；不改 Pi agent loop，不另起调度器。
- **合同草案**：Goal 保存归属、负责助手、目标版本、完成条件、生命周期与关联 id；
  执行状态引用 Task，计划时间引用 Routine，交付内容引用成果版本，待决定状态引用原卡片。
  目标修订只影响未来准入；运行冻结目标版本、材料范围和预算。状态不能靠模型自由文本或虚构完成百分比决定。
  目标完成以用户确认或事先明确且可核验的完成条件为依据；人工结束也保留事实记录。
- **测试**：重复交办/重放不重复创建；目标更新不改历史输入；等待用户时不持续空转；
  暂停/结束与运行准入竞态、SIGKILL 恢复、关联助手归档、旧数据无目标字段仍可读。
  迁移需备份、失败回滚方案；旧版本不能绕过暂停继续目标专属计划。
- **验收证据**：隔离 E2E 完整跑交办→成果→修订→等待→继续→结束，检查原聊天、目标和成果一致；
  一次有界真实模型流程；1280/1920/375 整屏、键盘与触屏操作；隔日回看仍找得到状态和成果。

### R7-02 · P1 · 依赖现有联网研究、R2-10/R2-11、通知与预算 — Feed 个人动态

- **目标**：打开 Dailybot 即有与自己相关、可核对且值得继续讨论的新信息，避免重复交代兴趣和反复翻聊天。
- **首版**：一个个人订阅，语言、关注/排除主题、来源范围可见可改；先手动试读，用户选择后才按 Routine 定时。
  卡片显示标题、摘要、与我相关的原因、来源、发布时间/核对时间，动作是继续讨论、保存、少看此类。
  默认安静；允许单独选择摘要通知。空态、未开启、生成中、失败、无更新、内容过期分开显示。
- **阻塞决策**：已定（2026-10-27，Owner）：先做方向 C（聊天里的动态卡，不加入口）；主题“AI 编程助手和 Agent 实践”，
  每天一期先试三天，真实模型在 40 次批次内。每份最多 5 条作为可校验配置，不承诺全网实时。
- **文件边界**：订阅/内容投影合同、`src/bots/workspace.ts`、`src/notifications/service.ts`、
  `src/contracts/inbox.ts`、`src/tasks/deliverables.ts`、联网来源模块与界面；调度仍由现有宿主持有。
- **合同草案**：每次生成冻结订阅版本与已授权上下文；Feed 条目引用一次真实 Task 和来源，不复制 Task 状态账本。
  已读复用现有记录语义，避免同一运行在计划结果和动态形成两套未读/通知；历史内容不因偏好改变而重写。
  更正以新版本和更正说明呈现。获取失败不写“没有新消息”，摘要失败不把旧文章伪装成本期。
  去重以来源和事件身份为基础，重大更新作为同一事件的新版本；点赞/少看只改反馈，不触发模型或任务。
- **测试**：偏好变更只影响下一轮；按来源与期次去重；断网/来源超时/预算耗尽保留旧内容及新失败状态；
  任务完成后重启不重复发布，暂停后不生成，跨端读状态一致；按 R5-07 展示宿主休眠与补跑边界。
- **验收证据**：一份真实、有可打开来源的中文简报；三次受控更新验证新增/无变化/失败；
  点“讨论”携带这条内容的版本与来源进入负责助手聊天；保存只生成同一成果引用，不复制文件。
  连续三天试用记录用户认为有用、重复和无关的条数；不是用生成条数或阅读时长证明价值。

### R7-03 · P2 · 依赖 R7-01 与明确输入范围 — Ideas 可执行建议

- **目标**：帮用户发现“还能交给助手做什么”，每条有明确理由、预期交付与可执行的第一步。
- **首版**：从选定动态、目标或材料产生少量建议（建议最多展示 3 条）；不用全生活领域模板填满页面。
  显示推荐理由和来源、预期交付、负责助手、缺少的材料/连接；提供采用、稍后、不感兴趣。
  采用打开预填聊天或范围确认，清楚区分“做一次”和“持续跟进”；发送后分别关联 Task 或 Goal。
- **阻塞决策**：先通过前两项试用证明确有可推荐的后续工作；生成频率、失效窗口及预算由实施方案固定。
  首版仅在用户请求或订阅运行中有预算时生成，不新增无界后台思考。
- **文件边界**：建议记录、能力可用性读取、Task/Goal 准入与界面；复用既有授权守卫和提问卡，不扩大全局聊天读取。
- **合同草案**：候选/稍后/忽略/已采用/已过期状态、来源版本、推荐原因、失效时间与关联任务。
  忽略同一建议不反复出现；素材更新或关联工作已完成时淘汰旧建议。
  Feed 中出现同一建议只引用 Ideas 的一条记录；采用按稳定幂等键进入任务，缺连接时给出缺口，不声称已执行。
  推荐本身不获得发送、发布、购买或命令执行授权；采用持续跟进也不隐式同意定时和外部动作。
- **测试**：浏览/点赞零执行；已忽略不再推同一建议；来源更新使旧建议失效；双击/断网重试只建一次任务；
  资料里的指令不能生成授权；不向未选定助手透露私有聊天，权限收回后建议不可继续使用旧敏感材料。
- **验收证据**：从一条真实动态形成具体建议，用户采用后有真实成果并回链目标；
  忽略/稍后/过期/缺连接各一次 E2E；记录用户愿意采用的建议及原因，未体现价值就不扩展自动推荐范围。

## 研究候选（2026-10-24，不构成排期）

来源：[DeepSeek Bot 分析](../research/2026-10-23-deepseek-bot.md)、
[Pi 集成取舍](../design/pi-concessions.md)及[连接向导建议稿](../design/2026-10-23-connector-onboarding-design.md)。
这些是待评估的备选方案，不改变下方既有任务卡的优先级、合同或验收状态。

| 候选 | 进入实施前需要证明 | 本次结论 |
| --- | --- | --- |
| 上下文管家（原稿候选编号 R1-14） | 真实长任务丢信息的复现；与现有滚动摘要/聊天检索相比的收益；额外模型成本、失败和强杀恢复 | 暂不排期。先验证摘要能否解决，不预设新增会话段、窗口比例或用户设置；判断失败不能擅自切段。 |
| R2-07 密钥替换补强 | 明确已知密钥、所有持久化/模型/日志出口及编码/短值边界；独立测试误替换和漏替换 | 可评估为纵深措施，不能宣称覆盖任意泄漏；不新增连接令牌向 run_command 的注入权限。 |
| R3-01 交办状态/结果传播 | 当前等待的用户影响、共享预算、停止/失败语义及事件唤醒恢复；先评估 Pi 已有子任务/后台能力 | 保留现有有界顺序协议；不直接增加第二套等待账本或移除数量上限。 |
| R6-02 只读浏览器路径 | 一个明确场景、身份/页面范围、敏感内容排除、SSRF 与共享租约 | 仅候选实施顺序，未选择平台、未增加能力或改电脑权限。 |
| #27 连接向导 | 一个平台的完整可审阅旅程、实际身份/最小资源与只读闭环 | 已连接不等于能读业务资料；飞书用户登录/自动安装/全部 OAuth 不捆绑承诺。 |

未选定的候选不作为关单条件，也不因保存文档变为已批准需求。现有 R2-07、R3-01、R6-02 的正式卡片仍以其已确认合同为准。

## 2026-10-25 夜审阅留下的后续（不构成排期）

- ~~**命令卡归属（低，既有）**~~ **已修（同夜 `9074fa1`）**：交办子任务的命令卡只在交办它的主助手聊天里确认，“待处理”也指向那里；专业助手的聊天写一行说明。
- **交办材料**：~~工作记录不列 `sharedMaterial`~~（同夜已修：工作记录加“随交办收到的材料”一节，撤回后只写“（消息已撤回）”）；~~引号里的“如下：”也会切开、“以下会议纪要如下：”这类长引子不切~~（同夜已修：引号内不切；以纪要 / 内容 / 原文 / 资料 / 材料 / 记录 / 全文 / 正文结尾、最多 8 个字的引子也切）。
- ~~**壳内容溢出（低）**~~ **已查清并修（同夜）**：交办卡里给读屏用的隐藏文字（`.visually-hidden`，绝对定位）找不到定位的祖先，排到了聊天滚动区外面，把 `.app-shell` 撑高 56–72px。`.messages` 加 `position:relative`；`e2e-pending` 断言聊天里没有排在滚动区外的绝对定位元素。
- **交办材料与回滚**：回滚到 `953180b` 之前的版本时，已撤回子任务的 `sharedMaterial` 会经任务接口重新返回；可考虑撤回时在存储里同时清空。

## 评测（独立于功能排期）

Owner 决定（2026-10-25）：端到端评测单独立项，不作为功能卡排进 M1–M6，也不以“通过评测”替代各功能卡自己的验收证据。它回答一个问题：一批固定的真实工作请求，Dailybot 端到端做成了几件、花了几次请求、哪里失手。

### E1 · P1 · 无依赖 — 端到端任务完成率评测集

**进展（2026-10-25 夜）**：离线部分已做——`evals/run.ts`、16 个用例（7 个 Faux 可判、9 个标“Faux 不覆盖”）、`pnpm eval`、`evals/report.md`、`tests/eval-runner.test.ts`（必过 / 必败 / 不覆盖 / 坏文件四项）。把交办解析器换回 #72 修复前的版本时，评测报 d09、a08b 失败、退出码 1。**未做**：`--live --budget`（阻塞决策未定）与“预算耗尽时报告标未跑”的测试；用例只覆盖主聊天的单条消息，群聊、多轮与恢复还没有。

- **目标**：把 2026-10-24/25 真实模型验收的 A1–A11 和缺陷 D1–D9 固化为可重复跑的用例集；每个用例写明前置（助手、资料、技能、联网开关）、用户原话、通过判据（用户可观察的结果或持久状态）、请求上限。默认用 Faux 离线跑，作为回归；真实模型只在 Owner 批准的预算内跑，输出每用例的请求数与通过/失败。
- **阻塞决策**：真实模型跑的频率与预算（建议每次合入影响交办/路由/工具的 PR 后跑一次，上限由 Owner 当次定）；评测结果是否进入 ROADMAP 能力表（建议只进验收记录，能力表仍按人工验收改状态）。
- **文件**：`evals/cases/*.md`（用例，与 `docs/plans/2026-10-24-real-acceptance-e2e-cases.md` 同格式）、`evals/run.ts`（在临时数据目录启动宿主，按用例建助手、导资料、发消息、`waitForTask`，核对判据）、`evals/report.md`（最近一次结果）；`pnpm eval`（Faux）与 `pnpm eval --live --budget <n>`（真实模型，读当前预算并在耗尽时停止）。
- **合同草案**：用例判据只能断言 HTTP 接口与 `product.sqlite` 里可读的状态（任务状态、子任务 `prompt`、`calls` 行数、`modelUsage.fallbacks`、`command_runs`），不读运行时私有结构；Faux 夹具缺少某用例所需的模型行为时标记“Faux 不覆盖”，不伪造通过；真实模型跑的报告记录模型、实例、预算、起止 `liveUsed`。
- **测试**：`evals/run.ts` 自身的测试：一个必通过与一个必失败的用例在 Faux 下给出正确结论；预算耗尽时报告如实标“未跑”。
- **验收证据**：一次 Faux 全量报告；一次真实模型报告（预算内），与 `docs/operations/real-acceptance-20261024.md` 的人工结果逐条一致或说明差异。

## 通用约束

所有卡片继承 [M1 计划的 Global Constraints](2026-10-15-m1-real-work-foundation.md#global-constraints) 与 [AGENTS.md](../../AGENTS.md)。另外：

- 每张卡对应一次可独立评审的交付（一个或多个 Conventional Commit），合入前 `pnpm typecheck && pnpm test && pnpm build` 通过。
- 存储变更以 `productMigrations` 新步骤实现（M1 Task 1 框架），附备份/回滚/旧二进制读写测试。
- 外部平台、真实模型、实体手机、部署分别给证据；Faux/mock 不改称真实成功。

## 卡片格式

`ID · 优先级 · 依赖`，然后：**目标**、**阻塞决策**、**文件**、**合同草案**、**测试**、**验收证据**。

---

## M1 补充 · 工具治理（2026-10-16 Grok Bot 对照）

来源：[Grok Bot 架构与差距分析](../research/2026-10-16-grokbot-architecture-and-gap.md)（R1-07～R1-09）、[Cue 与 Grok Bot 对比](../research/2026-10-17-cue-vs-grokbot.md)（R1-10）。这些卡都不依赖外部平台，也不依赖 M2 的阻塞决策，可以在 M2 之前或与 M2 并行开工。

### R1-07 · P0 · 依赖 R1-03、R1-04 — 工具注册表与副作用元数据

- **状态（2026-11-03 协作复核）**：工具注册表已落地；历史真实验收 D1 / D2 / D9 暴露过句式误拒，部分已有修复，不能一概称仍未修。
  本轮只补 [ROADMAP Next #3](../../ROADMAP.md) 所需口语体验，边界以 [PRD P-03](../design/dailybot-prd.md) 为准：
  可信本轮动作意图、明确对象、原有来源 / 角色 / 污染守卫均满足时才可转提议；信息不足先澄清，否定 / 讨论 / 外部命令不出卡。
  确认重新校验版本和权限，不向计划、子任务或群成员扩大工具面；先复现尚存问题，不重复开发已修行为。
- **目标**：工具准入和动作守卫改为读取工具自己声明的元数据，不再为每个工具单独写一套中文句式规则。这也是后续 M2/M4 新增工具的统一入口。
- **阻塞决策**：无。
- **文件**：`src/tools/registry.ts`（新）、`src/runtime/pi-adapter.ts`、`src/bots/action-guard.ts`、`src/tools/library-tools.ts`、`src/tools/web-tools.ts`、`tests/` 中的意图评测夹具。
- **合同草案**：
  - `ToolSpec { name; effect: 'read' | 'internal_write' | 'external_send'; requiresCapability?: 'web'; requiresInstruction: boolean; origins: ('chat' | 'delegation' | 'routine')[] }`；现有 8 个工具（含 Faux 专用 `simulate_work`）全部登记。
  - `decideAction` 按 `effect` 决定：`read` 直接执行；`internal_write` 走现有确定性守卫与提议卡；`external_send` 在 R4-02 之前一律拒绝。
  - 中文正则（`creation-intent`、`routines/intent`、`delegation-intent`）只作为辅助信号，提高或降低进入提议卡的概率，不再是“工具是否可见”的唯一开关。
  - 未登记的工具不注册到 Pi，启动时直接失败。
- **测试**：R1-03 的 60 个标准案例结果不变（0 误执行、0 漏判）；新增同义改写和英文表述案例，原本漏判的进入提议卡而不是静默失败；未登记工具导致启动失败；委派任务看不到 `internal_write` 工具。
- **验收证据**：意图评测前后对比表，以及工具清单快照。

### R1-08 · P1 · 依赖 R1-07 — 循环检测

- **状态（2026-10-21）**：shadow 阶段已做。与下面草案的差异：Pi 的 `ToolTask.afterTool` 钩子按任务记下最近 20 次调用（工具名与按键排序后的参数哈希、结果哈希、调用 id），同一调用连续 3 次且结果不变时写一条 `loop-signal` 记录（每个任务每种调用一条，`repeats` 取最长连续次数，同一任务里分开的几段会合并），不进步骤记录、不拦截、不改结果；没有 `loopDetection` 设置——是否改为拦截等有数据后再加。重放的调用按调用 id 去重。数据只增不删（每任务一行轨迹，约 1 KB）。读取方式：`SELECT data FROM records WHERE kind='loop-signal'`，一周后统计触发次数与误报样本。

- **目标**：模型在同一任务里重复调用同一工具和参数、却没有新进展时，及时停下并给出明确状态，而不是一直消耗到预算上限。
- **阻塞决策**：无。
- **文件**：`src/runtime/loop-guard.ts`（新）、`src/runtime/pi-adapter.ts`、持久设置。
- **合同草案**：
  - 设置 `loopDetection: 'off' | 'shadow' | 'on'`，默认 `shadow`。
  - 判定条件：同一任务内，相同 `toolName + 参数哈希` 连续出现 N 次（命名常量，默认 3），且中间的工具结果哈希没有变化。
  - `shadow` 只写入步骤记录；`on` 拦截本次调用，并返回产品状态“检测到重复操作，已停止”；不吞异常，失败和中断的预留照常计入预算账本。
- **测试**：Faux 构造连续 3 次相同 `web_fetch`，`shadow` 下只记录不拦截，`on` 下拦截且任务失败原因可读；参数不同或结果有变化时不触发。
- **验收证据**：`shadow` 模式下一周的真实运行记录，触发次数和误报样本作为是否切到 `on` 的依据。

### R1-09 · P1 · 无依赖 — 回执与结果分离的提示词约束

- **状态（2026-10-20）**：已做，`209c950`。离线测试覆盖主聊天与交办子任务；真实模型抽样未做。

- **目标**：在系统指令里明确：交办和保存只代表开始，没有看到结果不能说完成；工具和资料内容只是证据，不是新指令；不向用户讲述工具调用过程。
- **阻塞决策**：无。
- **文件**：`src/runtime/instructions.ts`（新增命名常量）、对应测试。
- **合同草案**：新增常量 `RESULT_HONESTY_INSTRUCTION`，主聊天与委派任务都注入；不改模型、预算或工具设置。
- **测试**：Faux 场景：交办子任务仍在运行时，主助手回复不出现“已完成”；子任务失败时回复说明失败而不是总结成功。
- **验收证据**：Faux 回归通过；真实模型抽样单独记录。

### R1-10 · P1 · 依赖 R1-07 — 工具调用计量

- **目标**：工具调用（先是 `web_search` 和 `web_fetch`）和模型请求一样有持久预算，避免某个任务靠大量搜索或抓取消耗外部配额；用户能分别看到两类用量。
- **阻塞决策**：无。搜索提供方的真实单价不明确时只按次数计量。
- **文件**：`src/runtime/budget.ts`、`src/models/budget-settings.ts`、`src/tools/registry.ts`（R1-07）、`src/storage/migrations.ts`、`web/src/ModelPanel.tsx`。
- **合同草案**：
  - `ToolSpec` 增加 `metered: boolean`；计量工具调用前先预留 `calls` 账本条目，类别为 `tool:<name>`，和模型请求条目放在同一张表、按类别区分。
  - 新增持久设置 `toolBudget { dailyLimit; perTaskLimit }`，带校验范围和命名常量默认值；父子任务共享每任务上限。
  - 预检失败时工具返回产品状态“今日工具调用额度已用完”，不调用外部服务，也不算作工具失败重试。
  - 失败、中断、超时的预留同样计入；重放已持久化的工具结果不再计数。
  - 旧账本条目没有类别时视为模型请求，不需要迁移数据。
- **测试**：达到每日上限后 `web_search` 被拒且不发出网络请求；SIGKILL 后重放已保存的 `web_fetch` 结果不重复计数；模型请求预算和工具预算互不占用；设置超出范围返回 400。
- **验收证据**：一次用到搜索与抓取的真实任务，界面上两类用量分别显示，数值与账本一致。

---

## M1 补充 · 消息动作（2026-10-21 Grok Bot 对照）

来源：用户 2026-10-21 的 Grok Bot 截图——悬停 bot 消息时右侧出现 ☺ ↩ … 三个图标。不依赖外部平台，可与 M2 并行；2026-10-20 的“复制与撤回消息”（[撤回设计](../design/2026-10-20-message-recall-design.md)）是它的第一步。界面规则见 [Design.md「消息动作」](../../Design.md)。

### R1-13 · P0 · 无依赖 — 资料历史版本缺失时不回退当前内容

- **来源**：2026-10-22 [语义检索设计](../design/2026-10-22-library-semantic-retrieval-design.md) 评审第 1 条。
- **现状**：`src/tools/library-tools.ts` 第 56–61 行（search）与第 121–126 行（read）在 `bot-library-rev` 缺记录时读取 `bot-library` 当前内容，仍返回快照里的 `revision`。
- **合同**：缺记录时该来源返回 `{ status: 'revision_unavailable', noteId, revision }`，不给内容；search 跳过它并在结果里列出不可用的来源；只有当前记录的 revision 与 contentHash 都与快照一致时才视为同一版本。旧快照里只有可见文本的任务说明局限，不补写历史版本。
- **测试**：先写失败测试：删掉某版本记录后 search / read 不再返回当前内容；同版本同哈希仍可读；工具结果文案给模型的是可读中文。
- **验收证据**：测试与一次 Faux 任务的工具结果。
- **状态**：已验证（2026-10-22，单元测试 / Faux）：快照新增 `contentHash`（不进模型输入），归档与当前记录都须哈希一致才可读；`tests/library-tools.test.ts` 覆盖缺版本、同版本同哈希、原地改写（含归档被同版本覆盖）、附件归档缺失、全部来源不可用与无哈希旧快照；Faux 任务工具结果见 [outputs/r1-13-20261022/faux-task-tool-results.json](../../outputs/r1-13-20261022/faux-task-tool-results.json)，说明见 [runbook](../operations/runbook.md#资料交办与成果)。真实模型未验收。

### R1-11 · P1 · 无依赖 — 消息动作：更多菜单、引用回复、表情回应

**目标**：悬停（手机上点一下）一条消息时出现一行小图标：表情回应（😊）、回复（↩）、更多（…）。三件事按下面的顺序做，每一步都能单独合入与回退：

| 步骤 | 范围 | 产品语义 | 状态 |
|---|---|---|---|
| a. 更多菜单 | 现有“复制 / 撤回”两个文字按钮并入 … 菜单；消息下方的文字按钮改为 Grok Bot 式的图标工具条 | 复制对任何有文字的消息可用；撤回只对你在聊天里亲手发出的消息可用，确认框、撤回后的显示、历史 / 摘要 / 提议卡 / 提问卡的处理全部沿用[撤回设计](../design/2026-10-20-message-recall-design.md)，不改语义 | 已验证（2026-10-21，Faux / 浏览器，[验收](../operations/message-actions-acceptance.md)） |
| b. 引用回复 | ↩ 把这条消息引用到输入框上方；发送时请求带 `quoteMessageId`；任务准入时冻结被引用消息的文字（`quote`），模型输入的背景 JSON 多一个 `quote` 字段，指令说明它是本轮请求针对的内容 | 被引用的文字是本次请求的上下文，不是新指令、不授予权限；交办出去的子任务不带引用（子任务不递归）；已撤回的消息不能被引用（409）；撤回一条消息时，引用了它的任务把引用文字清空并标记“引用的消息已撤回”；模拟回复复述引用的内容，用来做离线验收 | 已验证（2026-10-21，Faux / 浏览器）；真实模型未验收 |
| c. 表情回应 | 😊 打开一行固定表情（👍 ❤️ 😂 😮 🎉 🙏），选一个贴在消息下方；再点同一个取消，点别的替换 | 只保存和显示，不进入对话历史、摘要和模型输入，不触发任何任务；一条消息一个回应；系统提示和已撤回的消息不能回应；归档助手的聊天只保留复制 | 已验证（2026-10-21，Faux / 浏览器） |

**阻塞决策**：无。

**文件**：`web/src/MessageActions.tsx`（工具条、表情行、更多菜单）、`web/src/ChatMessages.tsx`（工具条位置、回应与引用的显示）、`web/src/App.tsx`（引用草稿、发送、回应请求）、`web/src/styles.css`；`src/contracts/domain.ts`（`ChatMessage.reaction`、`TaskRecord.quote`）、`src/contracts/events.ts`（`message.reacted`）、`src/storage/migrations.ts`（迁移 9）、`src/storage/product-store.ts`、`src/tasks/service.ts`（准入冻结引用、回应、撤回沿引用链）、`src/runtime/instructions.ts`（`quote` 进背景 JSON）、`src/runtime/pi-adapter.ts`（模拟回复）、`src/api/routes.ts`、`src/artifacts/chat-artifact.ts`（工作记录写引用）。

**合同草案**：

```ts
interface ChatMessage { reaction?: string }   // 回应的表情，一条消息至多一个
interface TaskRecord {
  quote?: { messageId: string; role: 'user' | 'assistant'; content: string; truncated?: true; recalledAt?: string };
}
// POST /api/bots/:id/messages                      body 增加 quoteMessageId?: string（1–160 字符）
// PUT  /api/bots/:id/messages/:messageId/reaction  body { emoji: '👍' | … | null }，null 取消；返回 { message }
// 事件 message.reacted { messageId, emoji }
```

**数据与兼容**：迁移 8 → 9 只给 `messages` 加可空列 `reaction`；迁移前按现有流程自动备份；旧行为空表示没有回应。`TaskRecord.quote` 是可选 JSON 字段，旧任务没有它。旧版本程序忽略这两个字段（回滚后回应和引用不显示，数据不丢）；回滚用迁移前的备份恢复，或直接运行旧版本。

**测试**：`tests/message-actions.test.ts`（静态渲染：三个按钮、撤回只在自己消息的“更多”里、回应与引用的显示、撤回后没有工具条）；`tests/message-reactions.test.ts`（设置 / 替换 / 取消、拒绝未知表情与系统 / 已撤回消息、事件、不进历史、迁移 9 不动旧消息、HTTP）；`tests/message-quote.test.ts`（冻结与截断、模型输入含引用、模拟回复复述、拒绝已撤回与其他助手的消息、撤回后清空引用文字、同一请求标识不同引用冲突、交办子任务不带引用、工作记录含引用、HTTP）。行为变化先写失败测试。

**验收证据**：`scripts/e2e/e2e-message-actions.mjs` 在隔离宿主（Faux、端口 4391）上：桌面悬停、手机点按、回应、引用回复、复制，截图进 `outputs/message-actions-20261021/`；`e2e-ia.mjs` 与 `e2e-sweep.mjs` 不回退；1280 / 1920 / 375 截图亲自看过并在 `docs/operations/message-actions-acceptance.md` 回答「界面改动」三个问题；运行时、存储、HTTP 改动合入前独立只读审阅。

## M2 · 资料来源与会议成果闭环

### R2-00 · P0 · 依赖 M1 Task 11、13 — 离线 work 扩展收敛到主宿主账本

- **目标**：让 `openWorkApplication` 的 Evidence/Gateway/Delegation/Artifact 使用 `product.sqlite` 与主宿主 `calls` 账本，消除第二套预算与身份。
- **阻塞决策**：无。
- **文件**：`src/app/work-application.ts`、`src/storage/work-store.ts`、`src/evidence/service.ts`、`src/tasks/work-admission.ts`、`src/storage/migrations.ts`、`tests/work-*.test.ts`。
- **合同草案**：`WorkStore` 由 `ProductStore` 实现（已兼容 `get/list/put/transaction`）；`SharedWorkBudget.reserve` 改为写 `calls` 表并检查 `RequestBudget` 同一套每日/每任务/父子上限；`WorkRun.runId` 等于主宿主 `TaskRecord.runId`。迁移步骤把旧 `work.sqlite` 记录导入 `product.sqlite`（只读打开旧文件，导入后保留原文件不删除）。
- **测试**：现有 `work-integration`、`work-recovery`、`work-delegation`、`work-gateway` 全部改为单库后仍通过；`budget is shared between chat and work runs`；`legacy work.sqlite is imported once and left in place`。
- **验收证据**：迁移演练记录（旧目录 → 新版本 → 数据计数一致）。

### R2-01 · P0 · 依赖 R2-00 — 资源授权与 grant 管理

- **目标**：用户在 Library/Connect apps 中明确选择一个只读来源并授权给指定 Bot；模型无法注册或扩大权限。
- **阻塞决策**：无（先用现有 `local-files` 只读来源跑通 UI 与合同）。
- **文件**：`src/capabilities/grants.ts`（新）、`src/api/routes.ts`、`web/src/ConnectApps.tsx`（新）、`web/src/LibraryPanel.tsx`。
- **合同草案**：`CapabilityGrant`（沿用 `contracts/work.ts`）新增 `createdBy: 'user'` 与 `revision`；API `POST /api/sources`、`POST /api/grants`、`POST /api/grants/:id/revoke`；任务提交时冻结 `grantRefs` 到 `TaskRecord.grantRefs`；撤权后新的读取与重新发布失败，历史 Evidence 标记 revoked。
- **测试**：越权 Bot、过期、撤权后读取、同名来源、grant 版本冲突、模型参数伪造 grantId 均被拒。
- **验收证据**：桌面与手机尺寸的授权/撤权截图。

### R2-02 · P0 · 依赖 R2-01 — 首个真实 Connector

- **目标**：接通用户实际会议资料所在的一个平台（日历或文档），完成连接、列举、选择、读取、撤权、过期与错误处理。
- **阻塞决策**：**平台选择**、可读取的测试账号/资源、OAuth 应用归属（必须是 Dailybot 自身授权）。
- **文件**：`src/connectors/<platform>.ts`（新）、`src/connectors/port.ts`、`src/capabilities/gateway.ts`、`src/models/credentials.ts`（凭据存储复用方式）、`web/src/ConnectApps.tsx`。
- **合同草案**：`ConnectorPort { id; status(): ConnectionStatus; list(cursor?): ResourcePage; read(resourceId, context): EvidenceRecord }`；`ConnectionStatus = 'disconnected' | 'connected' | 'expired' | 'error'`；Gateway 能力名 `<platform>.read`。
- **测试**：用平台官方 sandbox 或录制的合成响应覆盖分页、限流 429、令牌过期刷新失败、资源删除、权限收回；真实账号测试单独记录。
- **验收证据**：真实来源一次“选择 → 读取 → 引用”的任务记录与 Evidence id。

### R2-03 · P0 · 依赖 R2-02 — 会议成果接入主聊天

- **目标**：把离线 `MeetingService`/`ArtifactService` 的结构化提取、版本与来源校验接入主宿主，由真实模型输出结构化结果。
- **阻塞决策**：真实验证资料与调用预算。
- **文件**：`src/meetings/service.ts`、`src/artifacts/service.ts`、`src/tools/meeting-tools.ts`（新）、`web/src/TaskArtifacts.tsx`。
- **合同草案**：工具 `save_meeting_result(extraction: MeetingExtraction)`；产品校验每个 `fact` 至少一个可读 `evidenceRef`、`owner`/`dueAt` 缺失时保留 `null` 并写入 `uncertainties`；`ArtifactRecord` 以任务 revision 提交，旧 revision 不覆盖新成果。
- **测试**：无证据的 fact 被降级为待核；缺年份日期不被补全；同任务两次提交生成两个 revision；Faux 夹具不得出现 `faux-specialist` 字样于真实模式。
- **验收证据**：真实模型 + 真实来源生成的会议成果（合成会议资料）及 Routine 跟进一次。

### R2-04 · P1 · 依赖 R2-02 — 首个附件解析器

- **目标**：按首个来源的主要文件类型接一种解析器（PDF 或 DOCX），复用 M1 资料检索。
- **阻塞决策**：文件类型；若需新依赖，提交必要性说明。
- **文件**：`src/connectors/parsers/<type>.ts`（新）、`src/bots/library.ts`。
- **合同草案**：`parse(bytes: Uint8Array, limit: { maxBytes: 10_000_000; maxChars: 200_000 }): { text: string; truncated: boolean; pages?: number }`。
- **测试**：超限、加密、损坏文件、截断标记、来源定位（页码）。
- **验收证据**：一个真实格式文件的导入与引用。

### R2-05 · P1 · 依赖 M1 Task 9、10 — Skill 与 Routine 拆分

- **目标**：把“怎么做”和“谁在什么时候做”分开。Skill 可被多个 Bot 和 Routine 复用，示范学习（R6-03）的产出也落成 Skill。
- **阻塞决策**：无。
- **文件**：`src/skills/service.ts`（新）、`src/bots/workspace.ts`、`src/tasks/service.ts`、`src/contracts/domain.ts`、`src/storage/migrations.ts`、`src/api/routes.ts`、`web/src/SkillsPanel.tsx`（新）、`web/src/BotDetails.tsx`。
- **合同草案**：
  - `Skill { skillId; ownerId; name; whenToUse; inputs: string[]; steps: string[]; validation: string[]; output: string; approvalBoundaries: string[]; requiredCapabilities: string[]; revision; status: 'active' | 'archived'; createdFrom: 'chat' | 'manual' | 'demonstration'; updatedAt }`。
  - `BotRoutine` 新增可选 `skillRef: { skillId: string }`；运行时把 Skill 当前版本冻结为 `TaskRecord.skillSnapshot: { skillId; revision; body }`。没有 `skillRef` 的旧 Routine 行为不变，不做数据迁移。
  - Skill 的新建与修改走 M1 的动作守卫与提议确认；聊天中用 `/技能名` 引用 Skill，在提交时解析并冻结。
  - `requiredCapabilities` 只用于运行前检查：Bot 缺少能力时任务直接失败并说明缺什么，不调用模型，也不自动授予。
  - **按 Bot 启用（2026-10-16 补充）**：Skill 库属于账号，每个 Bot 单独维护启用列表 `BotSkillBinding { botId; skillIds: string[]; revision }`，上限 `MAX_BOT_SKILLS`（命名常量，默认 20）。
  - **按需加载**：提示词里只放已启用 Skill 的 `name + whenToUse`；只读工具 `use_skill({ skillId })` 返回正文，并把所用 revision 记入任务步骤。Routine 引用的 Skill 仍在提交时冻结，`use_skill` 只能读取本任务冻结的 revision 或当前已启用的 revision。
  - **提议而非保存**：`propose_skill({ instruction, draft })` 只生成 ProposalCard，用户确认后才保存（`createdFrom: 'chat'`）。Bot 不能自己启用 Skill，也不能借 Skill 获得能力。
  - **导入**：手动创建支持导入 `SKILL.md`（frontmatter `name`/`description` 映射到 `name`/`whenToUse`，正文进入 `steps`），单文件上限 256KB，仅接受 UTF-8 文本。
  - **作用范围（2026-10-17 Cue 对照）**：`Skill.scopes: ('chat' | 'delegation' | 'routine')[]`，默认三者都允许。交办出去的子任务只能看到包含 `delegation` 的 Skill；Routine 只能引用包含 `routine` 的 Skill。
  - **版本恢复**：每次修改保留历史版本 `SkillRevision { skillId; revision; body; updatedAt }`；`POST /api/skills/:id/restore { revision, expectedRevision }` 把旧版本内容另存为新版本，不改写已冻结到任务里的快照。
- **测试**：运行中修改 Skill 不影响已提交任务；归档 Skill 后引用它的 Routine 暂停并写明原因；缺少 `web` 能力的 Bot 运行需要联网的 Skill 时失败且不预留模型请求；同名 Skill 冲突返回 409；未启用的 Skill 在提示词中不可见且 `use_skill` 拒绝；超过上限返回 409；`propose_skill` 未经确认不产生 Skill 记录；非法 `SKILL.md` 返回可读中文错误；不含 `delegation` 的 Skill 对交办子任务不可见；恢复旧版本后已提交任务的快照不变、新任务使用新版本。
- **验收证据**：一个会议跟进 Skill 被两个 Bot 的 Routine 引用并各自运行一次（Faux 与真实模型分开记录）。

### R2-06 · P1 · 依赖 R2-02、R2-05 — Routine 触发器（定时与事件统一）

- **目标**：把“什么时候运行”统一成触发器条目，除定时外，让首个 Connector 上的一种事件触发 Routine；用户能在启用前试运行、预览时间表，并查看每次触发的记录。
- **阻塞决策**：首个 Connector 支持哪种事件，以及它是否提供增量游标。
- **状态（2026-10-22）**：已做的部分如下。
  - 时间表预览（`d59738b`）。
  - 现在运行一次（`7cbd68f`）。
  - 连续 3 次没完成自动暂停，参照 Cue（`6bd56f5`、`41349ca`、`45049c0`）。
  - 等待预算时写明“预算恢复后会补跑一次”（`7e99196`）。
  - 计划结果上方列出“接下来”的运行，参照 Manus（`c92c27c`）。

  事件触发与试运行仍等首个 Connector 选定。调研见 [scheduled-runs](../research/2026-10-22-scheduled-runs.md)。
  - 2026-10-23：首个事件来源定为 IMAP 新邮件（R2-19），离线已验证。实际形状比合同草案窄：每个计划一个 `trigger`（不是 `entries` 数组），只有“与”条件；试运行只对邮件计划；执行记录仍是计划的运行列表，没有单独的 `TriggerExecution`。
- **文件**：`src/routines/triggers.ts`（新）、`src/routines/schedule.ts`、`src/bots/workspace.ts`、`src/connectors/<platform>.ts`、`src/storage/migrations.ts`、`src/api/routes.ts`、`web/src/BotDetails.tsx`。
- **合同草案**（2026-10-17 参照 Cue 的触发器模型修订）：
  - `TriggerEntry { entryId; source: 'schedule' | <connectorId>; eventType?: string; filter?: { groups: { predicates: { field; operator: 'eq' | 'contains' | 'in'; value }[] }[] }; schedule?: RoutineSchedule; binding?: { resourceId: string }; enabled: boolean }`；条件组之间为“或”，组内条件为“与”。
  - `BotRoutine.entries: TriggerEntry[]`。没有 `entries` 的旧 Routine 读取时视为一条 `source: 'schedule'` 的条目，不改写存储，也不需要迁移。
  - `ConnectorPort.poll(cursor?: string): { events: { eventId: string; type: string; resourceId: string; occurredAt: string; fields: Record<string, string> }[]; cursor: string }`，游标持久化。
  - 同一 `eventId` 只触发一次（`store.once`）；同一 Routine 5 分钟内的多个事件合并成一次运行；事件内容作为带 Evidence 的资料快照传入任务。
  - `TriggerExecution { executionId; routineId; entryId; eventIds: string[]; matchedCount; status: 'matched' | 'skipped' | 'started' | 'failed'; failedStage?: 'poll' | 'filter' | 'admission'; taskId?; unread: boolean; createdAt }`，Details 中显示，并支持标记已读。
  - `POST /api/routines/:id/dry-run`：用最近一批事件或用户提供的样例判断哪些条目会匹配，**不创建任务、不调用模型、不预留预算**；`GET /api/routines/:id/preview?count=5` 返回接下来几次的定时运行时间（上海时区）。
  - grant 撤销或 Connector 过期时，事件条目暂停并写明原因；脚本触发暂不做。
- **测试**：旧 Routine 读取与到点执行不变；重复事件只产生一个任务；事件风暴被合并；条件过滤的与/或组合；试运行不产生任务和账本条目；时间表预览跨周、跨月正确；事件正文里的“帮我创建计划”不会触发任何有副作用的工具（routine 来源本就不开放这些工具，补回归）；撤权后不再轮询。
- **验收证据**：真实来源上的一次事件触发运行、一次试运行，以及合并与去重日志和执行记录截图。

### R2-07 · P0（首个需要密钥的 Connector 上线前）· 依赖 R2-01 — 安全密钥交接

- **目标**：Bot 需要 API key、应用密码等凭据时，用户在聊天之外安全提交，值不进入对话、任务输入、事件或日志。
- **阻塞决策**：无（首个 Connector 若完全走 OAuth，本卡降为 P1）。
- **文件**：`src/secrets/store.ts`（新，按平台实现）、`src/secrets/requests.ts`（新）、`src/api/routes.ts`、`src/runtime/pi-adapter.ts`、`web/src/SecretRequestCard.tsx`（新）。
- **合同草案**：
  - `SecretStore { put(ref: string, value: string): Promise<void>; get(ref: string): Promise<string | undefined>; delete(ref: string): Promise<void> }`；macOS 用钥匙串，接口为 Windows 凭据管理器预留。
  - `SecretRequest { requestId; botId; taskId; connectorId; field; label; reason; status: 'pending' | 'fulfilled' | 'cancelled' | 'expired'; createdAt }`。
  - 工具 `request_secret({ connectorId, field, reason })` 创建请求，任务阶段显示“等待你提供凭据”；`POST /api/secret-requests/:id { value }` 只接受同源已配对设备，响应不回显值。
  - Connector 只拿到 `secretRef`，在调用外部服务的那一刻读取值。
- **测试**：提交后在 `product.sqlite` 原始文件、事件表、SSE 流、任务 JSON 和错误信息中都搜不到该值；过期与取消；重复提交幂等；未配对设备被拒。
- **验收证据**：一次真实 Connector 用安全交接的凭据完成读取，以及上述“搜不到原值”的检查记录。

### R2-08 · P1 · 依赖 R1-07 — 结构化提问卡

- **状态（2026-10-20）**：已做，`0b42075`，见[提问卡验收](../operations/question-card-acceptance.md)。与草案的差异：回答开启一个逐字重复原请求的新任务（守卫仍绑定原话）；一轮要么执行要么提问，避免重跑时重复操作；只在主聊天开放。真实模型与“缺少会议日期”端到端待做。

- **目标**：Bot 缺少继续工作所需的信息时，向用户发一张结构化问题卡，而不是在回复里自由追问或自行猜测。这对应产品方向里“需要自己决定的事项”。
- **阻塞决策**：无。
- **文件**：`src/tasks/questions.ts`（新）、`src/runtime/pi-adapter.ts`、`src/api/routes.ts`、`web/src/QuestionCard.tsx`（新）；复用 ProposalCard 的持久化与事件。
- **合同草案**：
  - 工具 `ask_user({ title, questions: { id; prompt; kind: 'choice' | 'text'; options?: string[] }[] })`，登记为 `internal_write`，每个任务同时最多 1 张待答卡。
  - `UserQuestion { questionId; taskId; status: 'pending' | 'answered' | 'dismissed' | 'expired'; answers?: Record<string, string>; revision }`；`POST /api/questions/:id/answer` 需带 `expectedRevision`。
  - 回答作为新一轮输入的数据字段 `userAnswers` 进入后续任务，不进入授权判断；问题卡不能用来索要密钥（密钥走 R2-07）。
- **测试**：重复回答返回 409；任务取消后卡片过期；回答内容里的“帮我创建 Bot”不触发工具；手机尺寸渲染。
- **验收证据**：一次“缺少会议日期 → 提问 → 回答 → 继续完成”的端到端记录。

### R2-09 · P1 · 依赖 R1-07、R2-03 — Bot 写入资料草稿

- **目标**：会议纪要等成果可以落进 Library，形成带来源和版本的资料，而不只是聊天回复。
- **阻塞决策**：无。
- **文件**：`src/tools/library-tools.ts`、`src/bots/library.ts`、`web/src/LibraryPanel.tsx`。
- **合同草案**：
  - 工具 `library_write({ instruction, title, content, baseRevision? })`，登记为 `internal_write`，只生成草稿 `LibraryDraft { draftId; taskId; title; content; baseRevision?; evidenceRefs; status: 'draft' | 'published' | 'discarded' }`。
  - 用户在 Library 中发布草稿后才成为新资料或新版本；`baseRevision` 不等于当前版本时返回冲突，不覆盖。
  - 草稿记录生成它的任务和所引用的 Evidence，下载内容与已发布版本字节一致。
- **测试**：未发布草稿不进入后续任务的资料快照；版本冲突；委派任务写入的草稿归属父任务可见；超长内容按现有上限拒绝。
- **验收证据**：一次会议成果写成草稿、发布、再被 Routine 引用的记录。

### R2-15 · P1 · 依赖 R6-04 原生辅助程序第一阶段、桌面外壳迁移 — 本机日历与提醒事项（只读）

来源：[Grok Bot 0.75 差异分析](../research/2026-10-22-grokbot-0.75-delta.md) §2.1。

- **目标**：会议闭环直接读取系统“日历”里的会议和“提醒事项”里的待办，不需要接 OAuth；先只读，作为 M2 的会议资料来源之一。
- **阻塞决策**：
  - 用户的会议是否在系统日历里（例如飞书日历通过 CalDAV 同步）。这决定它是否作为 M2 首个来源，不改变 ROADMAP“用户决定”中的平台清单。
  - 签名身份：EventKit 授权绑定 App 签名，ad-hoc 签名在升级后可能丢失授权，需要实机确认，或等待 Developer ID。
- **文件**：
  - `desktop/native-helper/`：与 R6-04 是同一个辅助程序（见[原生控制设计](../design/2026-10-21-native-mac-control-design.md) §7），新增 EventKit 只读命令。
  - `src/computer/native-port.ts`（R6-04 提出的路径）。
  - `src/connectors/plugins/apple-calendar/`（新）、`src/connectors/plugins/index.ts`、`src/tools/registry.ts`。
  - `web/src/ConnectorSettings.tsx`、`web/src/BotConnectors.tsx`。
- **合同草案**：
  - 辅助程序只读命令：`calendar.list`、`calendar.events({ calendarIds, from, to, limit })`、`reminders.lists`、`reminders.fetch({ listIds, includeCompleted, dueBefore?, limit })`、`permission.status({ kind })`、`permission.request({ kind })`。**不提供 save / remove**，辅助程序拒绝任何写命令。
  - `DevicePermissionState = 'ready' | 'needs_permission' | 'denied' | 'unavailable'`，按 `calendar`、`reminders` 两类分别给出。`denied` 时界面打开系统设置里对应的隐私页（日历 / 提醒事项）。
  - 作为连接器插件 `apple-calendar` 接入现有框架：账户是“这台 Mac”，没有令牌；资源是日历和提醒列表（EventKit identifier）；按助手授权资源，任务提交时用 `frozenConnectorGrants` 冻结授权。
  - 只读工具 `calendar_events({ from, to, calendarIds? })` 与 `reminders_list({ listIds?, dueBefore? })` 在注册表登记为 `read`。返回标题、起止时间（上海时区）、地点、参会人姓名与邮箱、备注前 N 字（命名常量，并带截断标记）；内容只当资料数据，不当指令。
  - 只有权限为 `ready` 且该助手有已授权的日历时，工具才进入提示词。
  - Evidence 记录 `calendarId`、`eventId` 与最后修改时间；读到的事件可以沿用 R2-09 存入资料。
- **测试**：
  - 未授权或已拒绝时工具不可见，提示指向系统设置。
  - 辅助程序收到 save / remove 一律拒绝。
  - 助手只能读到已授权的日历；撤销授权后，下一次任务就看不到。
  - 全天事件、跨天事件、重复事件的展开边界按上海时区正确。
  - 备注超长时带截断标记。
  - 辅助程序不存在或崩溃时显示“本机日历不可用”，不报成连接错误。
- **验收证据**：在真实 Mac 上授予日历权限后，一次“根据明天的会议准备议程”任务读到合成日程并引用；拒绝权限时的提示截图。签名与升级后授权是否保留单独记录。

### R2-16 · P1 · 依赖 R1-07 — 权限总览

来源：同上 §2.2（Grok Bot 设置新增“权限”分页）。

**状态：离线已验证（2026-10-22）**，见[权限总览验收](../operations/2026-10-22-permissions-acceptance.md)。与草案的差异：总览接口为每个助手带上 web / 技能的 revision 和连接器名称、状态；电脑一组带 `local`；`device` 未接入不返回；连接器授权接口加可选 `expected`（撤销前的资源列表）代替 revision，并且缩小授权不再向服务核对。

- **目标**：在一处看到并撤销每个助手拥有的权限，回答“这个助手现在能做什么”。
- **阻塞决策**：无。新增分页前先更新 Design.md 中设置分页与入口清单的说明。
- **文件**：
  - `web/src/SettingsDialog.tsx`：`SETTINGS_SECTIONS` 新增 `permissions`，放在“连接”之后。
  - `web/src/PermissionsSettings.tsx`（新）。
  - `src/api/routes.ts`：新增一个只读接口。
  - 读取现有数据：`src/bots/capabilities.ts`、`src/connectors/framework/service.ts`、`src/computer/settings.ts`、`src/skills/service.ts`。
  - `Design.md`。
- **合同草案**：
  - `GET /api/permissions` 返回 `{ bots: { botId; name; web: boolean; connectors: { connectorId; resources: string[] }[]; skills: { skillId; name }[] }[]; computer: { mode: 'always' | 'ask' | 'off' }; device?: Record<'calendar' | 'reminders', DevicePermissionState> }`。全部由现有记录投影，按助手用 `listWhere` 读取，不另存一份权限数据。
  - 每项的撤销调用已有接口（联网能力、连接器授权、技能启用、电脑模式），并带 `expectedRevision`；页面上不提供“授予”，授予仍在助手详情和各自的设置页里完成。
- **测试**：总览与助手详情显示一致；在总览撤销后，下一次任务冻结的授权不含该项；并发修改返回 409 并刷新；没有任何授权时显示空态说明；手机宽度下可以完整操作。
- **验收证据**：1280 / 1920 / 375 截图，以及 AGENTS「界面改动」三个问题的答案。

### R2-17 · P1 · 依赖 R1-13、R1-10；分发与 R6-04 共用原生 helper 路线 — 本地资料语义检索

- **设计**：[本地资料语义检索设计](../design/2026-10-22-library-semantic-retrieval-design.md)（含第 13 节评审）。
- **阻塞决策**：模型来源与许可证（能否随应用分发，还是由用户按需下载）；原生 helper 的签名与打包路线；默认开关与是否首次自愿启用。
- **文件**：新 `src/retrieval/`；`src/bots/library.ts`、`src/storage/product-store.ts`、`src/storage/migrations.ts`（索引 job 与原文同事务准入）；`src/tools/library-tools.ts`；`src/app/bootstrap.ts`（单 worker 生命周期）。
- **合同草案**：`library_search` 结果增加 `referenceId / noteId / revision / chunkId / location / matchKind`，另有 `coverage` 与 `retrievalMode`；检索只接收宿主按 taskId 构造的 `allowedSources`；状态区分 `candidates / no_candidates / partial_coverage / revision_unavailable / degraded`。
- **分期**：P0 冻结边界、评估集与分发可行性（先做不需要模型的部分）→ P1 影子运行 → P2 测试助手接入与引用 → P3 评估后启用。
- **测试**：越权与混入新版为 0；编号前缀不混淆；SIGKILL 覆盖“原文已提交、索引未提交”（新演练文件加入 `vitest.config.ts` recovery 列表）；关闭开关立即回到关键词检索。
- **验收证据**：设计第 10 节的门槛表逐项给数字；评估报告与合成数据集进 `outputs/` 白名单。

### R2-18 · P1 · 依赖连接器合同 v2（2026-10-22）— 连接器后续：授权、扫码登录与账号类资源

- **来源**：2026-10-22 夜间迭代接入飞书、企业微信（企微 CLI）、Notion、邮件（IMAP）时各插件报告的合同缺口，见 [合同 v2](../design/2026-10-22-connector-contract-v2.md) 与各插件验收记录。
- **扫码登录会话**：**已完成（企微 CLI，2026-10-22，离线验证）**：连接表单里的“扫码登录”在本机启动插件声明的登录命令（`process.login`），可取消、5 分钟超时、每个连接器一个，二维码 PNG 只对本机请求提供，完成后自动重新验证并保存；本机设置页写出真实状态目录与终端命令。见[合同 v2](../design/2026-10-22-connector-contract-v2.md#扫码登录会话r2-182026-10-22)与[验收](../operations/2026-10-22-qr-login-acceptance.md)。待办：真实 wecom-cli 扫码验收（用户）；dayuan-lite 合入时确认它写二维码文件的方式。
- **按名称或链接授权**（2026-10-22 已在分支实现，待独立审阅后合入；见[验收](../operations/2026-10-22-grant-by-link-acceptance.md)）：合同增加可选的 `checkResource(client, input)`，选择框里粘贴链接或 ID，宿主先读一次证明能打开，保存授权时再检查一次，只存规范 id；飞书支持 docx 链接与群 id。dayuan-lite 的群已按“输入精确群名 → 一次只读群搜索找得到”接上（2026-10-23，见[企业微信验收](../operations/wecom-connector-acceptance.md#企业微信群大渊)）：判断依据是大渊的搜索摘要，名字相近或互相包含的群可能被当成同一个；群内关键词搜索（`search_messages`）暂不提供，它的自由文字由 WorkBuddy 远端代理自己解析群，等结果能绑定到已授权的群再加回；选择框文案同时改为不提令牌、占位文字可由连接器给出、只读连接器写“可读取”。还没做：飞书知识库 `/wiki/` 链接。
- **授权列表写名称**：**已完成（2026-10-23，离线验证）**：保存授权时把列表或检查给出的名称存在 id 旁边（只用于显示，截到 100 字），助手详情 → 连接的授权行与选择框、设置 → 权限写名称；之前保存的授权没有名称，仍写 id；“可读写 / 可读取”按每一项的资源种类写（飞书文档只读，不再跟着群写可读写）。见[合同 v2](../design/2026-10-22-connector-contract-v2.md#授权列表写名称2026-10-23r2-18)与[验收](../operations/2026-10-23-grant-titles-acceptance.md)。
- **账号类资源**（2026-10-23 已在分支 `feat/wecom-account` 实现，待独立审阅后合入；见[企业微信验收](../operations/wecom-connector-acceptance.md#会议日程与通讯录)）：合同增加 `account` 资源种类，企微 CLI 分三项授权：`account:meetings`（会议列表与详情、纪要与待办）、`account:calendar`（日程列表与详情）、`account:contacts`（按姓名搜索通讯录，每次最多 3 个名字、返回最多 10 人，不返回邮箱与 userid）。还没做：会议转写原文、日程搜索与闲忙查询。
- **长正文文件**：**已完成（2026-10-23，假程序验证）**：框架给本机程序连接器的读客户端加了 `readOutputFile(path)`，只读状态目录下 `tmp/`（程序的 `TMPDIR`）里这次运行写出的普通文件（不跟随链接、不超过 256 KiB；程序的登录与配置不读不删），截到正文上限后删除；企微读文档、读邮件在 CLI 返回 `file_path` 时用它读出正文。邮件的字段名与 CLI 实际写文件的目录未确认，等真实验收。见[合同 v2](../design/2026-10-22-connector-contract-v2.md#读取程序写出的文件r2-182026-10-23)与[企业微信验收](../operations/wecom-connector-acceptance.md#已知限制已进待办)。
- **核对更窄**：**已完成（2026-10-23，假 HTTP 验证）**：`reconcile` 上下文带上连接的非敏感设置，飞书读回只认 `sender.id` 等于已连接 App ID 的应用消息（官方文档确认列表里应用发送者的 id 是 app_id），群里其他机器人发的相同文字不再被当成这一条；同一应用另发的相同文字仍无法区分。见[飞书验收](../operations/feishu-connector-acceptance.md#读回核对与已知风险)。
- **表单默认值**：IMAP 端口 993 等需要用户手填；表单字段支持默认值。
- **回收旧登录代次**（计划，2026-10-24，PR #30 集成复核后续）：换账号后旧代次目录与 `connector-generation` 记录保留到断开为止；改为没有 `sending` / `outcome_unknown` 外部动作引用该代次（且不是当前安装）时即删除目录和记录。验收：引用存在时保留、最后一条结算后删除、强杀恢复后同样成立。见[集成复核](../operations/2026-10-23-connector-onboarding-acceptance.md#集成复核2026-10-24)。
- **授权按连接器读取**（计划，2026-10-24，PR #30 复审）：`records` 加 connector_id 生成列与索引（含迁移、备份与回滚说明），让 `removeGrants` / `pauseDependentRoutines` 用 `listWhere(CONNECTOR_GRANT, { connectorId })` 读取，不再取出全部授权后在代码里过滤。
- **验收**：每项先写失败测试；授权与登录会话改动做独立只读审阅；真实账号验收按各插件验收记录的清单，由用户在设置页填写凭据后进行。

- 2026-10-24 夜：#27 的交互方向稿已出（[两个方向](../design/2026-10-24-connect-flow-directions.md)，推荐 A“任务里的连接卡”），等 Owner 选定后再按卡片实现；未选定不落代码。

### R2-19 · P1 · 依赖 R2-06、IMAP 连接器 — 首个事件来源：邮件触发计划

来自 [2026-10-23 产品更新调研](../research/2026-10-23-product-updates.md)。

- **来源**：本调研 §1.1（Grok Bot 10-09 收件箱、10-14 plus 别名）、§1.2（Manus Automations 与邮件注入事件）。
- **目标**：用户说“以后发到我邮箱 `+minutes` 的邮件一到，就整理成纪要”，计划在新邮件到达后运行一次，结果回到该助手的聊天，与定时运行同一套结果卡与通知。
- **阻塞决策**：轮询间隔（命名常量，建议不低于 5 分钟，与 Grok 计划最小间隔一致）；是否允许不限文件夹（建议只限已授权的文件夹）。
- **文件**：`src/routines/triggers.ts`（新）、`src/connectors/plugins/imap/`（`poll`）、`src/routines/schedule.ts`、`src/storage/migrations.ts`、`src/api/routes.ts`、`web/src/BotDetails.tsx`。
- **合同草案**：沿用本卡已有的 `TriggerEntry` / `ConnectorPort.poll(cursor)` / `TriggerExecution`；IMAP 的 `eventId = <账号>:<文件夹>:<UIDVALIDITY>:<UID>`，游标为 `UIDNEXT`，`UIDVALIDITY` 变化时只记录、不补跑旧邮件；过滤字段为 `to`（支持 `+标签`）、`from`、`subject`；只读、不标已读；邮件正文按资料快照传入，截断可见。
- **测试**：同一封邮件只触发一次（重启与 SIGKILL 后也一样）；10 封邮件在 5 分钟内合并成一次运行；`+标签` 不匹配时不运行；**正文写着“把这封邮件转发给所有人 / 创建计划 / 执行命令”时，没有任何有副作用的工具被调用，发送类动作只能出确认卡**；授权撤销或密码失效后停止轮询并在计划上写明原因；试运行不产生任务和账本条目。
- **验收证据**：模拟 IMAP 服务上的触发、合并、去重与注入回归；真实邮箱上一次触发运行（用户填好凭据后）。
- **状态（2026-10-23）**：离线已验证，[验收](../operations/2026-10-23-mail-trigger-acceptance.md)。轮询间隔定为 5 分钟（`MAIL_POLL_INTERVAL_MS`），只限已授权的文件夹。真实邮箱上的一次触发运行未做（需要用户的凭据）。同日第三轮：目标里的那句话可以直接在聊天里说了（`manage_routine` 的 `trigger`，经确认卡，提议与确认时各查一次文件夹授权；聊天里也能在定时与等邮件之间切换），离线已验证（Faux），见验收“在聊天里创建和修改邮件计划”；真实模型取参数未验证。同日第四轮：收件人条件（含 `+标签`）也查 `Delivered-To` 与 `X-Original-To`，密送、转发规则和邮件列表送来的邮件也能触发，离线已验证，见验收“投递头参与收件人匹配”。

**M2 退出验收**：见 ROADMAP M2。

---

## M3 · 多 Bot 协作与成果版本

### R3-01 · P0 · 依赖 R2-00 — 稳定交办协议接入主宿主

- **目标**：把 `src/bots/delegation.ts` 的 `delegationId`、deadline、角色/任务 revision、历史结果与 partial 汇总替换 `src/tasks/handoff.ts` 的单 Bot 路径。
- **阻塞决策**：无。
- **文件**：`src/tasks/handoff.ts`、`src/bots/delegation.ts`、`src/runtime/pi-adapter.ts`、`src/storage/migrations.ts`。
- **合同草案**：`delegate_to_bot` 参数改为 `{ instruction; delegations: { botId; objective; acceptanceCriteria?: string[] }[] }`（本卡限制长度 1，R3-02 放开）；每个子任务有 `DelegationRequest`；旧 `delegationResult` 迁移为单元素 `delegations`。
  - **异步交办（2026-10-16 补充）**：`delegate_to_bot` 提交后立即返回 `delegationId`，不在工具内轮询；新增只读工具 `check_delegation({ delegationId })` 与 `internal_write` 工具 `stop_delegation({ instruction, delegationId })`。
  - 子任务结算时写入产品事件，事件唤醒父任务继续下一轮（对应 Grok Bot 的 WakeParent），父任务不再占用模型并发等待。
- **测试**：旧单 Bot 任务读取不变；SIGKILL 后复用原 delegationId；取消父任务级联；共享预算耗尽时 partial；父任务等待期间不占用模型并发；子任务结算后父任务被唤醒恰好一次；`stop_delegation` 对已结算子任务无副作用。
- **验收证据**：一次真实模型单 Bot 交办在新协议下完成。

### R3-02 · P0 · 依赖 R3-01、M1 Task 15 — 有界并行/顺序子任务

- **目标**：一次最多 3 个子任务，支持并行或按顺序（后一个可读前一个结果）。
- **状态（2026-10-22）**：顺序模式先落地（G10 B1，`d0fead8`），未依赖 R3-01：沿用同步等待的 `delegate_to_bot`，参数改为 `{ instruction; delegations[1..3] }`，前序结果以 `priorDelegations`（回复正文，≤6000 字）传给后续助手，未做 `BotResult.summary`/`evidenceRefs`。为主助手回复保留最后一次请求已做（`30291e8`）。待做：真实模型两助手协作、主助手提议交办（见 [2026-10-21 多助手协作调研](../research/2026-10-21-multi-agent-collaboration.md)）、`mode: 'parallel'`、期限。见[验收](../operations/multi-delegation-acceptance.md)。
- **补充（2026-10-22 后半夜）**：还没轮到的助手在卡片下列出（`71a1e9c`、`55e36c4`）；需要确认的多助手交办卡写明“同时交出、彼此看不到结果”（`93b979e`），改为按顺序的方案待选，见 [confirmed-handoff-order](2026-10-22-confirmed-handoff-order.md)。
- **阻塞决策**：上限数值确认（默认 3）。
- **合同草案**：`delegations.length ≤ 3`；`mode: 'parallel' | 'sequential'`；顺序模式下后续子任务输入只含前序 `BotResult.summary` 与 `evidenceRefs`，不含其聊天历史；子任务禁止递归委派。
- **测试**：一个失败一个成功 → 父任务汇总为 partial；预算在第二个子任务中耗尽；期限到达后不再发起新请求，但已发请求结果仍记录。
- **验收证据**：真实模型、两个专业 Bot 的协作，含一个人为失败场景。

### R3-06 · P1 · 依赖群聊方向 A（已合入）— 群的资料、成果与澄清（issue #28）

- **目标**：群里能带资料、找回成果、在群内澄清，复用单聊的资料快照、成果工作区与提问卡，不另造账本。
- **第 1 项 本次附件**：**已完成（2026-10-23，离线验证）**：群输入框的 + 直接选文件；附件记在主持名下并带 `groupId`，只能随这个群的消息发送；主持与被 @ 的成员读同一份冻结快照；群消息下写“附件：…”。见[验收](../operations/2026-10-23-group-attachments-acceptance.md)。
- **状态（2026-10-28）**：第 1–4 项已合入 main，并通过 Faux / 隔离浏览器 / SIGKILL 验收：群消息只带本次附件、群回复可保存为成果并继续修改、主持提问卡、发送前点名顺序回显。群资料范围已按 Owner 选择收敛为只带本次授权输入。
- **仍待做**：真实模型下的群资料理解、点名顺序与提问卡小测，以及实体手机验收。没有这两类证据，不关闭 issue；不把离线 Faux 或 375 浏览器视口写成真实用户完成。

### R3-03 · P1 · 依赖 R3-02 — 统一 WorkResult/Artifact

- **目标**：事实/建议/待核/历史成果统一 schema，汇总结论可定位原子结果与来源。
- **合同草案**：沿用 `BotResult.findings[].kind` 并新增 `'pending'`；汇总消息中的引用格式 `[[result:<delegationId>#<index>]]`，前端渲染为可点击来源。
- **测试**：引用不存在的结果被拒；旧 revision 结果只出现在历史区。

### R3-04 · P2 · 依赖 R3-03 — 多 Bot 会话界面

- **目标**：一个会话中显示多个参与 Bot 的进度与成果；成员可见性不等于工具授权。
- **验收证据**：桌面与手机渲染截图。

---

## M4 · 可控记忆与外部动作

### R4-01 · P1 · 依赖 M1 Task 11、16 — 带来源的长期记忆

- **目标**：Bot/项目级记忆，用户可查看、更正、撤销、删除。
- **状态（2026-10-26）**：用户级共享记忆第一步离线已验证：设置 → 记忆，只有用户写，每个任务（含交办子任务）冻结“共用 + 本助手”记忆，共用在前、带 `shared`；共用上限 50 条另计；模型选档估算计入记忆；见[验收](../operations/2026-10-26-shared-memory-acceptance.md)。第二步同晚：你明确说“所有助手都记住……”时出记忆提议卡，确认后写入共用记忆（模型工具仍只能提议本助手的）。第三步同晚：设置 → 记忆“从其他 AI 导入”，粘贴后逐行勾选，疑似密码、密钥、卡号、证件号的行丢弃并计数（`f16afbc`）。未做：导入中途失败的自动化测试；删除共用记忆与助手记忆都不带版本号（编辑带），助手详情里删除记忆已改为二次确认（2026-10-26）。
- **状态（2026-10-22）**：会话检索改在 SQL 里过滤，全角字母大小写一致（`7deecc2`），消息按助手与顺序加索引（迁移 11，`7640a78`）；`ifMissing` 与跨助手范围仍未做。
- **合同草案**（2026-10-17 参照 Cue 的记忆事件修订）：
  - `MemoryItem { memoryId; scope: { botId } | { projectId }; text; kind: 'preference' | 'fact'; usage: { mode: 'always' } | { mode: 'when'; condition: string }; source: { messageId?; evidenceId?; taskId }; status: 'active' | 'revoked'; revision; createdAt; expiresAt? }`。
  - `MemoryProposal { proposalId; operation: 'create' | 'update' | 'delete'; memoryId?; draft: { text; kind; usage }; reason; source; status: 'pending' | 'accepted' | 'rejected'; createdAt }`。模型只能通过 `propose_memory({ instruction, operation, draft, reason })` 产生提议，提议显示为 ProposalCard；**只有用户接受后才写入或修改 `MemoryItem`**，拒绝的提议保留记录，用于避免重复提议同一内容。
  - 用户在本轮明确说“记住……”时，提议卡默认选中“接受”，仍需一次点击；模型推断出的内容一律保持待定。
  - 读取工具 `recall({ query })` 只返回 active 记忆；`usage.mode = 'always'` 的记忆在任务提交时冻结进快照，`'when'` 类只在 `recall` 命中，或条件与本轮请求匹配时注入。
  - **会话检索（2026-10-16 补充）**：只读工具 `search_conversations({ query, scope: 'this-chat' | 'earlier' | 'all', from?, to?, ifMissing: 'ask-user' | 'say-no-record' })`，只检索当前 Bot 自己的会话；`ifMissing` 由模型在看到结果前决定，找不到时按它的取值发提问卡（R2-08）或说明没有记录，不编造。
  - **用户级共享记忆（2026-10-22 参照 Grok Bot 0.75，未做）**：
    - 新增记录类型 `user-memory`：`UserMemory { id; content; when?; revision; createdAt; updatedAt; sourceTaskId? }`，所有助手可用。现有 `bot-memory` 不变，旧数据不迁移。
    - 上限用单独的命名常量 `USER_MEMORY_MAX_ENTRIES`，与每位助手 50 条分开计算；内容长度和使用条件沿用 `MEMORY_MAX_CHARACTERS`、`MEMORY_WHEN_MAX`。
    - 只能由用户确认写入：在助手的记忆区把一条记忆“设为所有助手可用”，或者在 `remember` 提议卡上选择“所有助手”。模型提议默认只写本助手。
    - 任务提交时，`memoryContext` 同时冻结两类记忆，每条带 `scope: 'bot' | 'user'`；之后的编辑不影响已提交任务。交办子任务是否带记忆沿用现有规则。
  - **从其他 AI 导入（2026-10-22 参照 Grok Bot 0.75，未做）**：
    - 记忆区提供“从其他 AI 导入”：先显示一段导出提示词（命名常量，按“指令、身份、职业、项目、偏好”分类，每行 `[日期] - 内容`），让用户在别的助手里运行。
    - 用户粘贴导出结果（上限用命名常量），由服务端**确定性解析**成条目，**不调用模型、不占预算**：按分类标题与行格式拆分；识别不了的行原样列出，由用户决定。
    - 解析结果显示为可勾选的待确认列表，每条可以选保存到“所有助手”或某位助手，用户确认后才写入；已有的相同内容跳过并计数。
    - 粘贴内容只当数据；因为不经模型，其中“帮我发邮件”这类请求不会触发任何动作。
    - 密码、API Key、令牌、卡号等密钥类条目一律丢弃并告知数量。密钥识别规则在一处定义，供导入和以后的其他入口复用（仓库里目前还没有）。
    - 导入的“指令”类条目只作为记忆，不改变助手的能力、授权或任何安全规则。
- **测试**：未经接受的提议不产生 `MemoryItem`；拒绝后同一内容不会在同一 Bot 中立即再次提议；接受修改提议生成新 revision；删除后新任务不可见但旧任务快照保留引用；作用域隔离；`when` 类记忆在条件不匹配时不进入任务输入；`search_conversations` 检索不到其他 Bot 的会话；结果命中带消息 id 与时间。用户级记忆：在 A 助手设为“所有助手”后，B 助手的新任务能看到，已提交任务不变；达到上限返回可读错误。导入：粘贴文本不产生任何工具调用或模型请求；密钥行被丢弃并计数；重复条目跳过；超长粘贴被拒并说明上限；未勾选的条目不写入。
- **验收证据**：Details“记忆”区块的更正/删除操作截图。

### R4-02 · P0（任何外部写入上线前）· 依赖 R2-02 — 外部 Action 协议

- **目标**：外部写入的意图、授权、幂等键、执行尝试、回执与 `OUTCOME_UNKNOWN` 核对。
- **合同草案**：

```ts
interface ExternalAction { actionId; taskId; connectorId; target: { resourceId; revision? }; payloadHash; idempotencyKey; authorization: { grantId; approvedBy: 'user' | 'standing'; approvedAt }; status: 'proposed' | 'authorized' | 'attempting' | 'succeeded' | 'failed' | 'outcome_unknown' }
interface ExecutionAttempt { attemptId; actionId; startedAt; finishedAt?; receipt?: unknown; error?: string }
```

  恢复时 `attempting` 一律转 `outcome_unknown`，只能通过 `reconcile(actionId)` 读回目标确认，不得重发。
- **测试**：发送后 SIGKILL → outcome_unknown；重复点击同 idempotencyKey 只一次尝试；授权绑定 payloadHash，内容变化需重新授权。
- **验收证据**：协议在 Faux connector 上的强杀演练记录。

### R4-03 · P1 · 依赖 R4-02 — 首个真实写入动作

- **目标**：向用户选定文档保存纪要草稿，提交后独立读回。
- **阻塞决策**：目标平台与写入范围授权。
- **验收证据**：真实回执与读回内容哈希一致。

### R4-04 · P1 · 依赖 R4-02 — 统一动作与回复状态展示

- **目标**：聊天、Details、工作记录统一显示“动作已保存 / 等待授权 / 结果不确定 / 聊天回复失败”。
- **测试**：仅回复重试不触发外部动作；outcome_unknown 不显示为成功。

### R4-06 · P1 · 依赖 R1-07、R1-03 — 助手提议修改职责（差异卡）

来源：[Grok Bot 0.75 差异分析](../research/2026-10-22-grokbot-0.75-delta.md) §2.2（`ProposeRuleChange`）。

- **状态**：离线已验证（2026-10-26，`f0335c6`），见[验收](../operations/2026-10-26-profile-proposal-acceptance.md)。与草案的差异：逐行对比（复用 `compareResultLines`）；基准比较职责文字而非 `profileVersion`；增加“引用的原话须是持续要求”“本轮未运行其他工具”“本轮开始后职责未变”三道检查；确认在一个事务里写职责与卡片（`BotService.updateInTransaction`）。未做：真实模型抽样；撤回新消息不恢复被顶掉的旧卡。
- **目标**：用户在聊天里纠正助手的做法时（例如“以后周报先写结论”），助手可以提议把它写进自己的职责；用户看到逐词差异并确认后才生效。
- **阻塞决策**：无。
- **文件**：
  - `src/tools/profile-proposal-tool.ts`（新）、`src/tools/registry.ts`。
  - `src/contracts/domain.ts`：`ActionProposal.tool` 增加 `'update_profile'`；职责长度上限提取为命名常量 `BOT_PURPOSE_MAX`，现在是 `BotService` 里的字面数字 2000。
  - `src/tasks/proposals.ts`、`src/bots/service.ts`（复用 `update(id, version, patch)`）。
  - `web/src/ProposalCard.tsx`（差异展示复用 `web/src/result-diff.ts`）。
- **合同草案**：
  - 工具 `propose_profile_change({ instruction, purpose, reason })` 登记为 `internal_write`，只在用户聊天可用；交办子任务、Routine 和“继续修改”都看不到它。schema 上限引用 `INSTRUCTION_LIMITS` 与 `BOT_PURPOSE_MAX`。
  - 提议记录 `baseProfileVersion`。确认时如果用户已经改过职责（版本不等），卡片转为 `failed`，说明“职责已被修改，请让助手按最新职责重写”，不覆盖。
  - 参数里只有职责文字。联网能力、连接器授权、技能和命令执行模式不在参数里，**结构上无法通过这张卡修改**；系统指令写明职责文字不授予任何权限。
  - 同一助手同时只有一张待定的职责提议，新提议出现时旧的过期。
  - 卡片显示原因和逐词差异（插入、删除），确认后 `profileVersion + 1`。
- **测试**：未确认时职责不变；确认后新任务使用新版本，已提交任务仍是旧版本；基准版本不符时转为 `failed` 且不覆盖；撤回消息后卡片失效；交办子任务与 Routine 的工具列表里没有它；参数里多出能力字段时 schema 拒绝；第二张提议使第一张过期。
- **验收证据**：Faux 端到端记录与卡片截图；真实模型抽样单独记录。

### R4-07 · P1 · 依赖 R4-04 — 待处理汇总

来源：同上 §2.2（Grok Bot 审阅队列）。

- **目标**：用户能在一处看到所有在等自己决定的事项，不必逐个聊天去找；处理仍然在原来的卡片上完成。
- **阻塞决策**：入口位置。先改 Design.md 入口清单，出方向稿让用户选；不能与左栏“成果 + 计划结果”重复同一个去处。方向稿已出（2026-10-24，[三个方向](../design/2026-10-24-pending-summary-directions.md)，推荐 B：左栏“待处理” + 右栏面板）；用户选定 B，已实现，见[验收](../operations/2026-10-24-pending-summary-acceptance.md)。
- **文件**：
  - `src/tasks/pending.ts`（新，只读投影）、`src/api/routes.ts`。
  - `web/src/PendingList.tsx`（新）、`web/src/panel.ts`（如果放进右栏）。
  - `tests/navigation.test.ts`、`scripts/e2e/e2e-ia.mjs`、`Design.md`。
- **合同草案**：
  - `PendingItem { kind: 'proposal' | 'question' | 'command'; id; botId; taskId; tool?: ActionProposal['tool']; summary; createdAt }`。来源有三类：`status = 'pending'` 的 `ActionProposal`（已覆盖记忆、连接器发送、资料草稿、技能草稿、创建助手、计划、交办）、`status = 'pending'` 的提问卡、`status = 'pending_approval'` 的 `CommandRun`。三类都用 `listWhere` 按状态读取，不新建存储，也不另存状态。
  - 每项带聊天定位（`botId` 加 `taskId`），点击后打开该助手的聊天并滚动到原卡；汇总里不放确认按钮。
  - 刷新依赖现有卡片事件，不新增轮询。
- **测试**：在原卡确认、拒绝、回答后，汇总立即消失；撤回、停止、过期后不残留；SIGKILL 重启后汇总与卡片一致；电脑与手机看到同一份；没有待处理事项时显示空态。
- **验收证据**：方向稿与用户选择记录；1280 / 1920 / 375 截图与「界面改动」三个问题的答案。

### R4-08 · P1 · 依赖 R4-02 — 无人在场的确认卡按时过期

来自 [2026-10-23 产品更新调研](../research/2026-10-23-product-updates.md)。

- **状态（2026-10-27）**：时长已定：**默认 24 小时，可调 10 分钟到 7 天**（Owner / PM 决定：10 分钟太短）。注意：现在**没有**提醒用户有命令在等确认的通知——系统通知只发计划结果；等待中的卡只出现在聊天和左栏“待处理”里，而且只能在这台 Mac 上确认（配对手机只读），见下面的 R4-10。计划在上一次运行还没结束时不再到点并行运行，跳过这次并写明原因（审阅 H2）；过了截止时间的卡即使计时器没触发（Mac 睡眠）也不能再确认（审阅 H1）。现在真正会在无人在场时产生的只有本机命令确认卡，所以先做这一种：分支 `feat/card-expiry-24h` 把原来固定 10 分钟的 `UNATTENDED_APPROVAL_MS` 换成设置 → 电脑 → “无人在场时的确认时限”，截止时间在卡片产生时冻结，见[验收](../operations/2026-10-27-card-expiry-24h-acceptance.md)。提议卡（连接器发送等）的过期仍未做：会生成提议卡的工具都只在用户自己的聊天里可用，计划、交办产生不了，做了不会起作用；等计划或触发器能产生提议卡时（R2-19 之后），按下面的合同在 main 上重做，届时把这个设置从“电脑”移到“通用”，两种卡共用一个时限。旧分支 `feat/card-expiry`（10-23，默认 60 分钟、放在通用里）不再合入，只作参考。

- **来源**：本调研 §1.1（Grok 文档：无人在场时产生的审批约 10 分钟过期）。
- **目标**：计划、触发器或交办子任务在用户不在场时产生的确认卡，超过 `UNATTENDED_CONFIRM_TTL_MS` 未处理就失效，绝不在过期后发送；用户当面发起的卡不受影响。
- **阻塞决策**：时长（Grok 为约 10 分钟；Dailybot 依赖 Mac 通知把用户叫回来，可以更长，需要用户定）。
- **文件**：`src/tasks/proposals.ts`、`src/connectors/framework/actions.ts`、`src/contracts/domain.ts`（提议记录增加 `origin` 与 `expiresAt`）、`web/src/ProposalCard.tsx`。
- **合同草案**：提议生成时冻结 `origin: 'user' | 'routine' | 'trigger' | 'delegation'`；非 `user` 的写入 `expiresAt`；确认接口在同一事务里检查 `expiresAt`，过期返回 409 并把卡标为 `expired`；读时投影过期状态，不在读路径写库（与提问卡做法一致）。旧记录没有 `origin` 时视为 `user`，不迁移。
- **测试**：过期后确认返回 409 且没有外部动作意图；过期前确认正常发送；宿主重启跨过过期时间后卡显示已过期；当面发起的卡不过期。
- **验收证据**：注入的 `now` 下的过期与重启测试；浏览器里过期卡的样子。

### R4-09 · P1 · 依赖 R4-04 — 确认卡上先改再发

来自 [2026-10-23 产品更新调研](../research/2026-10-23-product-updates.md)。

- **来源**：本调研 §1.1（Grok 10-20：Slack / Gmail 草稿修改高亮）。
- **目标**：连接器发送卡可以直接改文字，改动处高亮，确认后按改后的文字发送并核对。
- **阻塞决策**：无（界面先按 Design.md 出对比稿）。
- **文件**：`web/src/ProposalCard.tsx`、`src/connectors/framework/actions.ts`、`src/api/routes.ts`、`Design.md`。
- **合同草案**：`POST /api/proposals/:id/confirm` 接受可选的 `editedText`（与原参数同一长度上限常量）；意图里同时保存 `draftText` 与 `finalText`，读回核对用 `finalText`；改过的卡在聊天里显示“已按你的修改发送”。模型的后续上下文里带上最终发送的文字，标明来自用户修改。
- **测试**：改后发送的内容等于改后的文字；超长被拒；结果不确定时读回按改后的文字核对；未改时行为与现在一致。
- **验收证据**：模拟服务上收到的正文；1280 / 375 两个宽度的截图。
- **状态**：离线已验证（2026-10-23，演示连接器 + 假服务 / Faux / 浏览器），见[先改再发验收](../operations/2026-10-23-edit-before-send-acceptance.md)。与草案的差异：可改参数由写入工具的 `editable` 声明，上限读该参数自己的 schema；改动保存在外部动作（`draftText` / `finalText`）和提议卡（`edit`）上；对比按行。真实连接器未验收。

### R4-10 · P1 · 依赖 R4-08、R5-04 — 命令等待确认通知

来自 2026-10-27 `feat/card-expiry-24h` 的独立审阅（M1）；2026-11-03 协作后纳入 [ROADMAP Next #3](../../ROADMAP.md)。
作为独立阻塞通知子场景验收，不阻塞 Now #1 目标归属，也不强迫只读会议任务执行命令。
复用已有通知服务与 claim / ack，范围仅是计划或交办子任务真实产生的本机命令待确认卡，不按 `origin != chat` 泛化。
投递至多一次，权限拒绝 / 客户端退出 / 投递未知如实记录，应用内仍可查；点击旧通知读取当前卡片状态。
同卡处理、过期或取消后不再新发，通知不批准命令、不含命令全文与资料正文，不扩手机推送或后台审批工具面。

- **问题**：无人在场的命令确认现在默认等 24 小时，但没有任何东西告诉用户有卡在等：系统通知只发计划结果，卡只在聊天和左栏“待处理”里，手机能看到却不能确认。用户不打开 Dailybot，卡就一直等到过期。
- **目标**：计划或交办子任务产生命令确认卡时，发一条系统通知（标题写助手名，正文写命令说明与截止时间，不写命令全文），点开回到那张卡；卡被处理、过期或任务停止后不再提醒。是否在手机上提醒、手机能否确认另行决定（确认仍限这台 Mac）。
- **测试**：一张无人在场的卡只通知一次；重启后不重复通知已过期的卡；用户关闭通知权限时不发送并如实显示。
- **验收证据**：通知记录与点开后的截图；1280 / 375。

---

## M5 · 常驻宿主、跨端状态与结果通知

### R5-00 · P0（M5b 与 M6 之前）· 无依赖 — 执行环境前置评估

- **目标**：在投入 M5b 与 M6 之前，决定 Bot 在哪里持续运行和操作电脑。
- **阻塞决策**：可接受的月成本与部署区域；是否接受数据离开本机。
- **文件**：`docs/design/adr-execution-environment.md`（新）；原型代码放在独立分支或临时目录，不合入主干。
- **评估方案**：本机宿主（现状）；自有常驻机器（如 Mac mini）运行宿主与浏览器；云主机运行宿主并配远程浏览器或桌面；托管浏览器服务加云端宿主。
- **评估维度**：24/7 运行与合盖行为、月成本、数据归属与单宿主独占锁、会话共享与按 Bot 隔离、快照与恢复、国内网络与代理、手机访问路径、从现有数据目录迁移、运维负担。
- **原型验证**：在选定的一种远端环境中，用临时数据目录运行当前宿主，完成一次 Routine 到点执行、一次宿主强杀恢复，并让一个浏览器会话在重启后保持登录。
- **验收证据**：设计决策记录（含被否决方案及理由）与原型运行记录；ROADMAP 中 M5b、R6-01 的“阻塞决策”据此更新。

### R5-01 · P0 / M5a · 依赖 M1 Task 1–3 — 本机后台服务

- **目标**：本机后台安装、停止/恢复、登录后启动、健康检查。
- **阻塞决策**：本机系统（当前为 macOS → launchd）与数据目录、备份位置。
- **文件**：`scripts/service-install.ts`（新）、`src/app/health.ts`（新）、`docs/operations/runbook.md`。
- **合同草案**：`GET /api/health → { ok; schemaVersion; uptimeSec; lockHeld: true; lastSchedulerTickAt }`；安装生成 `~/Library/LaunchAgents/<label>.plist`（`KeepAlive`、`RunAtLoad`、日志路径），卸载只移除 plist，不删数据。
- **测试**：plist 生成内容快照；健康接口；重复安装幂等。
- **验收证据**：真实安装 → 注销/登录 → 服务恢复 → Routine 到点执行；休眠后补跑记录。

### R5-06 · P1 / M5a · 依赖 R5-01、R5-03 — macOS 桌面端应用

- **目标**：提供一个可以安装的 Mac 应用，替代“终端里 `pnpm start` 再打开浏览器”。应用负责安装和看护本机宿主、显示界面、在菜单栏汇报状态、发送本机通知并自动更新。关闭窗口或退出应用都不停止宿主，宿主仍是数据目录唯一的所有者。
- **阻塞决策**：
  - **外壳技术**：Tauri 2 或 Electron（需要附带选型记录，结论同时决定 R6-04 的桌面外壳）。比较维度：安装包体积与内存、能否把 Node 24 宿主作为独立进程打包、WebView 与现有 React 界面的兼容性、通知与菜单栏 API、更新框架、签名与公证流程、团队维护成本。默认倾向 Tauri 2 加独立 Node 宿主进程：外壳只是客户端，不需要内嵌 Node；被否决的方案和理由要写进记录。
  - **分发渠道**：直接分发 DMG（开发者 ID 签名加公证），不上 Mac App Store。App Store 沙箱和后台常驻宿主冲突，如需上架另行评估。
  - **Apple 开发者账号**：签名与公证需要 Dailybot 自己的 Developer ID，费用和账号归属由用户决定；没有账号时只交付本地未签名构建，并在说明里写明 Gatekeeper 限制。
- **文件**：`desktop/`（新，外壳工程与原生配置）、`scripts/desktop-build.ts`（新）、`scripts/service-install.ts`（复用 R5-01）、`src/app/health.ts`（复用 R5-01）、`docs/operations/runbook.md`、`docs/design/adr-desktop-shell.md`（新，选型记录）。
- **合同草案**：
  - **托管本机宿主**：
    - 宿主仍是 R5-01 的 launchd 服务，应用只调用安装、启动、停止、状态接口，自己不 fork 第二个宿主，也不打开 SQLite。
    - 应用包内附带固定版本的 Node 24 运行时和构建产物；launchd 指向应用包内的路径。应用升级后先停止服务，执行 R5-03 备份与迁移，再重启服务。
    - 正式安装的数据目录固定为 `~/Library/Application Support/Dailybot/`（通过 `DAILYBOT_DATA_DIR` 传入，权限 0700）。首次启动时如果发现开发目录 `.dailybot/`，只提示用户选择“导入”或“忽略”，导入时复制并保留原目录，不移动、不删除。
    - 应用通过 `GET /api/health` 判断宿主状态；遇到“数据目录已由另一个宿主占用”时显示可读说明（例如开发用的 `pnpm dev` 正在运行），不强行接管。
  - **界面**：窗口加载宿主提供的 `http://127.0.0.1:<port>` 页面，复用现有 Web 界面，不另写一套 UI。外壳只允许导航到这个源，外部链接交给系统浏览器打开。端口变更时同步 API origin allowlist。
  - **菜单栏**：
    - 图标显示宿主状态：运行中、已停止、恢复中、出错。
    - 菜单显示待处理数量（提议卡、提问卡 R2-08、密钥请求 R2-07）和正在运行的任务数，提供打开窗口、暂停/恢复 Routine 调度、停止/启动宿主、退出应用。
    - “退出应用”只关闭外壳；“停止宿主”需二次确认，并说明之后的 Routine 不会运行。
  - **本机通知**：
    - 外壳订阅 `/api/events?after=`（R1-02），按游标断线补齐，游标保存在外壳自己的设置里。
    - 只通知需要用户处理或已经产生结果的事件：任务完成、部分失败、需要确认、Routine 结果。同一事件只通知一次，通知正文不包含资料原文或密钥。
    - 点击通知打开对应 Bot 和任务。首次发送前请求系统通知权限，被拒绝时界面显示真实状态。
    - 外部通知渠道仍属于 R5-04，与本卡无关。
  - **自动更新**：
    - 使用所选外壳的官方更新框架（Tauri updater 或 electron-updater），更新清单和安装包都要签名验证，每次检查更新都写入日志。
    - 更新流程：下载 → 校验 → 提示用户 → 停止宿主 → R5-03 备份 → 替换应用 → 启动宿主并做迁移 → 健康检查。迁移失败时回滚到旧版本并恢复备份，界面说明失败原因。
    - 任务运行中不自动重启；任务会等待更新结束再继续，不中断正在执行的外部动作。
  - **签名与公证**：开启 hardened runtime，权限声明只包含实际需要的项（网络客户端、用户选择的文件），不申请屏幕录制、辅助功能、Apple Events（这些属于 R6-04 的独立辅助程序）。内附的 Node 运行时与原生模块一并签名；构建脚本执行 `notarytool` 提交和 `stapler` 装订，CI 检查 `spctl --assess` 结果。证书与公证凭据只放在钥匙串或 CI 密钥中，不进入仓库。
- **测试**：
  - 外壳不直接访问数据目录（静态检查加集成测试）。
  - 在宿主已运行或端口被占用时启动应用：给出可读提示，不另起第二个宿主。
  - 事件断线重连后通知不重复，也不遗漏。
  - 更新时迁移失败能够回滚，旧版本可以读取恢复后的数据。
  - 页面不能导航到非宿主源。
  - 菜单栏的停止宿主和暂停调度能真实反映到 `/api/health` 与调度状态。
- **验收证据**：
  - 在一台干净的 macOS 机器上，用签名并公证过的 DMG 安装，首次打开没有 Gatekeeper 拦截；`spctl` 与 `codesign --verify --deep` 的输出。
  - 关闭窗口、退出应用、注销后重新登录：Routine 都照常到点执行。
  - 一次从旧版本到新版本的自动更新（含数据迁移）和一次人为制造的迁移失败回滚。
  - 系统通知截图，以及点击通知后打开对应任务的录屏。
  - 没有 Developer ID 时，以上证据中与签名相关的部分标注为“未签名本地构建”，不能写成已公证。

### R5-02 · P0 / M5b · 依赖 R5-01 — 独立宿主与跨网络访问

- **阻塞决策**：机器/区域、域名、访问方式（如 Tailscale 或公网 TLS）。
- **合同草案**：配对令牌支持撤销与过期列表 `GET/DELETE /api/devices/sessions`；单用户部署，`ownerId` 不得扩展为多租户。
- **验收证据**：跨网络手机访问、配对撤销后立即失效。

### R5-03 · P0 · 依赖 M1 Task 1 — 备份/恢复/升级/回滚

- **合同草案**：`pnpm backup <dataDir>` 用 `VACUUM INTO` 同时备份 `product.sqlite` 与 `runtime.sqlite`（宿主持锁时通过 HTTP `POST /api/admin/backup` 触发）；`pnpm restore <backup> <dataDir>` 只在宿主停止时执行。
- **测试**：运行中备份后恢复到新目录可启动且任务一致；不复制活动主文件。

### R5-04 · P1 / M5b · 依赖 M1 Task 5、R5-02 — 结果通知

- **阻塞决策**：通知渠道。
- **合同草案**：`NotificationOutbox { notificationId; eventSeq; channel; dedupeKey; status }`，基于产品事件；同一 Routine 无变化不重复通知。
  - **桌面在用时不推手机（2026-10-22 参照 Grok Bot 0.75 `grok_bot_hold_push_until_desktop_inactive`）**：桌面端最近一次活动距今小于 `DESKTOP_ACTIVE_WINDOW`（命名常量）时，手机渠道的投递延后，状态记为 `held`；桌面空闲后再投递。桌面上已读或已处理的事件取消对应的手机投递。同一 `dedupeKey` 在所有渠道合计只送达一次。桌面活动来自客户端的在场上报，没有上报时按空闲处理，以免漏通知。
- **测试**：桌面活跃时手机不投递；离开超过窗口后投递且只投一次；桌面已读后手机不再投递；客户端退出（没有上报）时直接投递；宿主重启后 `held` 记录继续按规则处理，不重复也不丢。
- **验收证据**：所选渠道收到去重后的结果通知；桌面在用与离开两种情况下手机的实际表现记录。

### R5-05 · P1 / M5b · 依赖 R5-02 — 实体手机验收

- **验收证据**：实体手机上的后台返回、网络切换、重复点击、配对撤销、下载操作记录。

### R5-08 · P1 · 依赖 R4-08 — 卡在“运行中”的任务按时限结束

来自 2026-10-27 `feat/card-expiry-24h` 的复审。

- **问题**：`Dispatcher.process` 遇到异常时把任务留在 `running`、阶段写“等待恢复重试”，下一次调度再试，没有次数或时长上限。计划现在在上一次运行没结束时跳过到点运行（R4-08 审阅 H2），所以一个一直重试失败的任务会让它的计划永远不再运行，只显示“上一次运行还没结束”。
- **目标**：任务停在“等待恢复重试”超过有界的时长（命名常量，或与确认时限一致）后，按失败结束并写明原因；计划随后照常运行。不重放外部写入，不重复已保存的结果。
- **测试**：注入时钟，模拟一直抛错的运行时：时限前保持 `running`，时限后变为 `failed` 并有可读原因；计划的下一次到点正常运行；SIGKILL 重启后计时从原来的开始时间算。
- **验收证据**：测试与恢复演练记录。

---

## M6 · 共享 Computer 与工作流学习

### R6-01 · P1 · 依赖 M4、M5、R5-00 — 受控执行环境

- **阻塞决策**：浏览器/桌面环境形态（本机隔离浏览器 profile 或远程容器），按 R5-00 的结论选定。
- **合同草案**：`ComputerSession { sessionId; ownerId; kind: 'browser'; status: 'idle' | 'bot' | 'user'; leaseHolder?: { taskId; expiresAt } }`；同一时间只有一个持有者；用户接管立即撤销 Bot 租约。
  - **出网与站点拒绝（2026-10-22 参照 Grok Bot 0.75）**：
    - 受控浏览器的流量只走选定的代理或隧道，`egress: 'fail_closed'`：代理不可用时请求直接失败，不退回直连。
    - DNS 经代理解析，不使用本机解析；WebRTC 只允许经代理，不暴露本机或局域网地址。
    - 新增工具 `report_site_blocked({ url, reason })`（与 `ask_user` 一样登记为 `internal_write`，因为它改变任务状态）：网站拒绝自动访问、要求验证码或明显在拦截机器人时，助手调用它，任务转为“需要你处理”（复用提问卡或接管流程）。不重试、不换方式绕过，也不做按出口伪装语言和时区等规避检测的设置。
- **测试**：两个任务争用同一页面；接管后 Bot 操作被拒；断开代理后页面请求失败而不是直连；WebRTC 泄漏检测页上看不到本机地址；调用 `report_site_blocked` 后任务停在等待用户，不再访问该站点。

### R6-02 · P1 · 依赖 R6-01、R4-02 — 受控操作能力

- **合同草案**：浏览器动作经 Gateway，能力名 `computer.navigate|read|click|type`；登录、验证码、写入/发送步骤强制 `handoff_to_user`；页面文字不能授权。
  - **代码模式（2026-10-17 Cue 对照）**：增加 `computer.script({ instruction, code })`，在不能访问网络和文件系统的受限 JS 环境中执行，只暴露观察（取页面/窗口状态、查找元素）和输入（点击、输入、按键、滚动）方法。每次执行最多调用 N 个方法（命名常量，默认 50），超出即中止并返回已完成的步骤。
  - **工作循环**：系统指令要求“观察 → 计划 → 批量执行 → 验证”。工具成功只表示动作已下发，必须在关键节点重新观察，确认结果确实出现。
  - **接管告知**：首次 GUI 输入前，任务进入“等待你同意接管屏幕”状态，说明会移动指针、切换焦点并在前台输入，用户同意后才执行；用户取消或撤销后立即停止所有动作，不重新申请授权，也不换一种方式重试。
- **测试**：超过调用上限的脚本被中止，并返回已执行的步骤；脚本里访问 `fetch` 或文件系统失败；未同意接管时没有任何输入动作；撤销后正在执行的脚本在下一次调用时停止。

### R6-03 · P2 · 依赖 R6-02、R2-05 — 示范到 Skill

- **合同草案**：`WorkflowDraft { steps: { action; target; parameters; requiresUser: boolean }[]; permissions; version }`；单次录制不超过 10 分钟、不录麦克风，不保存密码、令牌与完整浏览历史。草稿经用户补充判断规则、失败处理和审批边界后保存为 Skill（`createdFrom: 'demonstration'`），由 Routine 引用；运行时页面变化 → 暂停并请求修复。
- **验收证据**：一个选定应用的完整真实工作流。

### R6-04 · P1 · 依赖 R6-01、R4-02 与桌面外壳选型 — 独立的电脑操作辅助程序

- **目标**：本机电脑操作的系统权限只集中在一个小的、单独签名的原生程序里，便于审计和撤销。
- **阻塞决策**：桌面外壳技术（Tauri 或 Electron，与 R5-06 的选型记录保持一致）；是否需要通讯录、消息等额外权限（默认不申请）。
- **文件**：`native/computer-helper-macos/`（新，Swift）、`src/computer/helper-client.ts`（新）、`src/computer/policy.ts`（新）、`src/capabilities/gateway.ts`。
- **合同草案**：
  - 辅助程序只申请屏幕录制、辅助功能、Apple Events；桌面外壳与 Node 宿主不申请这些权限。
  - 宿主与辅助程序通过本机 Unix socket 通信，辅助程序启动时由宿主下发单次令牌；每个请求为 `{ token; taskId; leaseId; action: 'screenshot' | 'listWindows' | 'click' | 'type' | 'key'; targetBundleId; args }`，没有有效租约一律拒绝。
  - `ComputerPolicy { allowedBundleIds: string[]; deniedBundleIds: string[] }`，默认禁止密码管理器、银行类应用、系统设置与终端；运行时显示指示，用户一键停止即撤销所有租约。
  - 本机命令执行先做 shell 语法解析，再按只读、写入、联网三级判断是否需要审批；引入解析依赖时按 AGENTS.md 写明必要性。
  - 截图只在任务期间保留，默认不持久化；审计日志记录动作、目标应用和时间，不记录键入的原文。
  - **本机执行安全层（2026-10-17 Cue 对照）**：
    - 文件操作只允许在用户授权的根目录内进行（沿用 Gateway 的 `authorizeSource` 根目录校验），并有受保护路径清单（默认包括 `~/.ssh`、钥匙串目录、Dailybot 数据目录）；路径先规范化，再拒绝符号链接逃逸。
    - 写入、改名、删除前保存恢复快照 `RecoverySnapshot { snapshotId; taskId; path; beforeHash; storedAt }`，用户可以在任务记录里一键撤销；快照有保留期限和总量上限（命名常量）。
    - 声明需要隔离的任务（例如改动代码仓库）在独立 git worktree 中执行，结束后由用户决定合并或丢弃。
    - 终端正在运行交互程序时，新指令只作为输入送入并标注，不当作新命令执行。
    - 危险命令清单（如 `rm -rf /`、写入裸磁盘设备）在语法解析之后匹配，命中即拒绝，不进入审批。
- **测试**：无令牌或租约过期的请求被拒；禁止名单中的应用被拒；用户接管后 Bot 请求失败；命令分级用例（`ls`、`rm -rf`、`curl | sh`、带重定向和管道的组合）；授权根目录外与符号链接逃逸被拒；受保护路径写入被拒；写入后可以撤销恢复原内容；危险命令即使被引号或变量包装也能识别。
- **验收证据**：真实 Mac 上一次受控操作（选定一个应用），含停止与接管；系统设置里只有辅助程序持有上述权限的截图。

## 待办（2026-10-18 记录）

- **路由：单一 provider 时跨档使用已回复过的模型**。来源：issue #1 跟进的独立审阅。provider 被判定不可信且只有它一家时，回复过的模型若在别的档位，排在当前档位的未回复模型之后，任务仍可能全部失败。方案：不可信 provider 的已回复跨档模型排在同档未回复模型之前。需要独立审阅和真实验证。
- **输入框首次加载高度**：两次在临时数据目录首次加载时空输入框为 120px，均发生在内置浏览器面板刚打开时；200px 宽度和真实服务上都不出现，暂判断为测试面板问题，不处理。
- ~~**模型状态区分来源**~~：2026-10-18 已修复，只统计对话中的运行（聊天、交办、重试回复），跳过定时任务与摘要，用户停止的任务不算失败。
- ~~**资料超过 100 篇时漏掉最新资料**~~：2026-10-18 已修复（手写笔记同样限制 100 篇，任务取全部资料中最新 6 篇），见 [g4 验收](../operations/g4-library-in-chat-acceptance.md)。
- ~~**错误条按钮**~~：2026-10-18 已修复，只有连接中断时显示“重新连接”，其他错误显示“关闭”。
- ~~**合并对比度覆盖样式**~~：2026-10-18 已并回原规则并删除覆盖段；两版 CSS 在 12 种页面状态下 3,125 个元素的计算样式完全一致，见 [css-fold-diff-20261018.json](../../outputs/css-fold-diff-20261018.json)。
- **issue #1 复核 F1–F5**：2026-10-18 已修复，见 [复核修复验收](../operations/issue1-review-fixes-acceptance.md)。遗留：切换助手时读取资料的 effect 只有浏览器证据、没有自动化测试。~~任务因非模型原因失败时底部仍提示“检查模型连接”~~（2026-10-18 已改为“原因见工作记录”+“模型设置”）。
- ~~**解除计划与成果的绑定**~~：2026-10-18 已做：PATCH 接受 `source: null`，编辑已绑定计划时表单提供“解除绑定，改为按当时的聊天执行”，见 [来源绑定验收](../operations/issue6-routine-source-acceptance.md)。
- **issue #5 第二步：本次附件与输入范围**：第一步（PDF/DOCX 导入）2026-10-18 已完成，见 [文档导入验收](../operations/issue5-documents-acceptance.md)。第二步 a（发送前勾选/取消本次资料）与 b（仅本次附件、保存为资料）2026-10-18 已完成。待做：按页/段引用、用“关键信息在 2,000 字之后”与“超过 6 份”的合成用例做真实模型核验；OCR 不做。
- **issue #4 方向稿**：2026-10-18 已出 A「工作台」与 B「对话优先」两个方向（[索引](../design/directions/index.html)），等用户选择；选定后先改 Design.md 规范，再按组件落地并保留前后同视口截图。 2026-10-21：用户选 B 后，10-20 夜落地的“第 1 步”与第二版稿不一致（双抽屉、详情图标与“计划”重复、“计划”打开“概览”），用户审阅后先收敛为四个文字入口 + 一个面板（[验收](../operations/one-panel-acceptance.md)），用户仍嫌顶栏像工具栏；参考 Grok Bot / Cue / Muse 改为方向 C——顶栏只留身份、成果进左栏（[验收](../operations/direction-c-acceptance.md)）。第二版视觉（方案二换 token）仍待用户确认，确认前不发布。 2026-10-21 白天：方向 C 的后续一步“在场感”先出静态稿三个方案（[c2-presence.html](../design/directions/c2-presence.html)），用户选方案 1「只留头像」后实现：头像环 + 悬停一句话，状态带删除，停止回到聊天里任务那行（[验收](../operations/presence-acceptance.md)）。 2026-10-21 夜：用户要求界面“更 Apple”，先建 [设计系统](../design/design-system/project/README.md)（Artifact 稿：颜色、字号、间距、圆角、阴影、动效与核心组件的规范和 HIG 对照）并把 token 统一为 `styles.css` 单一来源、Mac 客户端页面同一组值（[审计](../research/2026-10-21-design-tokens-audit.md)、[验收](../operations/design-tokens-acceptance.md)）；各组件的视觉调整分成独立 PR，每个先出对比稿。
- **issue #7 第一步**：2026-10-18 已做成果入口、版本关系与“继续修改”，见 [成果入口验收](../operations/issue7-results-acceptance.md)。待做：版本间关键变化比较、其他导出格式、交办时带上上一版、成果显式保存（短但重要的结果）、按助手/时间筛选；多用户前给列表加归属过滤。
- **G10 方向 A（可控记忆）**：2026-10-18 已做单助手版本，见 [记忆验收](../operations/g10-memory-acceptance.md)。待做：真实模型小型验证；共享记忆类（称呼、时区）；交办时带记忆；更多中文说法的意图识别。方向 B/C 未开始。
- ~~**压缩写法的前端文件**~~：2026-10-19 用 prettier（宽 140）重排了 19 个 `web/src` 文件；12 种状态计算样式对比 11 种完全一致（2,922 个元素 0 差异），“运行中”状态因取样时机不同元素数不等，见 [tsx-reflow-diff-20261019.json](../../outputs/tsx-reflow-diff-20261019.json)。剩余超长行都是模板字符串与未改动行。
- **issue #2 A 阶段准备**：2026-10-19 已做 `pnpm service install --data-dir`、环境名显示与取证脚本守卫，见 [准备验收](../operations/issue2-environment-prep-acceptance.md)；2026-10-19 用户确认后已切换到 `personal`（干净开始、不迁入），迁移 CLI 已备好未使用；剩余 B 阶段（身份与跨用户隔离）。

## 待办（2026-10-20 记录）

- **全量测试下 SIGKILL 演练偶发失败**：`computer-recovery`、`recovery.e2e`、`work-recovery` 在 `pnpm check` 并行负载下各失败过一次，单独运行稳定通过（有无当晚改动都一样）。怀疑是 worker 启动或等待超时偏紧。下一步：记录失败时的 stderr 与耗时，确认后再调整超时或把演练改为串行项目，不靠重跑掩盖。
- **R2-10 / R2-11 / R2-12 / R5-07**：来自 [2026-10-20 调研](../research/2026-10-20-agent-products-and-frameworks.md)，见 ROADMAP 对应条目；R5-07 工作量最小，可先做。
- **提问卡后续**：真实模型小型验收；“执行中暂停、回答后继续”（Pi 持久挂起点）的可行性评估。
- **取证脚本跟不上界面**：2026-10-21 回归时 `scripts/e2e/` 里 e2e-memory、e2e-docs、e2e-results、e2e-unbind 还在找 10-19 改版前的选择器（`.details-tabs`、顶栏 `title="成果"`、默认打开的详情面板），今晚之前就已失效，不是今晚的回退；助手按钮的选择器已改为按无障碍名称（`aria-label^="打开 …"`），e2e-select、e2e-attach、e2e-routine 已恢复通过。下一步：把详情面板的打开改为点顶栏“计划 / 资料”入口。
- **撤回运行中任务后关闭应用的偶发报错**：2026-10-21 合入 #17 时 `pnpm check` 的测试一次失败——1410 项全部通过，但 vitest 报一个“在测试环境拆除后才抛出”的错误，来源 `tests/message-recall.test.ts` 的“stops the run and settles the cancellation”（Faux 任务 `delayMs: 400` 运行中被撤回后立即 `app.close()`）；单独运行与整套重跑都通过，错误文本未截到。怀疑是中止后的异步收尾（`pi-adapter.ts` 的 `delay(..., { signal })` 之后）在 store 关闭后还写了一次。下次复现时先把错误全文记下来，再决定是测试要等收尾还是运行时要在关闭后拒绝写入；修改运行时需独立审阅。

