# Rex / agy 深度审计与架构迭代报告

本文保留首批冻结基线的历史事实；旧PR与当前ui-sdk主干组合、新token/E2E工作及实际状态见[后续集成验收](2026-11-14-debt-integration.md)。

批次启动2026-11-13 23:54，报告2026-11-14。主控Astra，Rex编排，本机agy执行。
冻结主干 `5ed4ded9cd5a5d824c72580c92e26b9c4ea4b9fb`；并行工作副本文本快照单独记录，不作已验收主干。

## 结论与边界

不是“全仓已无死代码”证明。四路实际扫描、引用链、Git/PR/测试证据均已交付，覆盖率数据明确缺失。
未查询用户真实业务日志、未调真实模型或外部账号。二进制资源未进入文本快照，不能误判为被删。
保护性fallback、killswitch、预算、权限、锁、恢复、运维CLI、旧数据兼容与独立offline work扩展全部保留。
共享checkout原有大量迁移改动和ROADMAP冲突未被清理任务覆盖。

Rex使用四个独立worktree与对应agy pane；初批plan+sandbox，各15分钟上限。
B/D首次503/流中断，失败日志保留，各一次有界continue后得到报告，没有更换开发模型或无限重试。
实现逐卡独立分支；主控串行完整检查，另一个agy只读审阅。已授权提交与PR，但不合并main、不发布。

## 扫描归属与证据

| 流 | 归属 | 实际收证范围 / 未覆盖 |
| --- | --- | --- |
| A 内核 | runtime/tasks/storage/models/routines、主app | 48个TS文件，静态+动态工具/注册/持久链核对；无生产遥测 |
| B 产品 | API/contracts/tools/connectors、业务服务和offline work | 121个TS声明/源码，跨HTTP/schema/工具及Git核对；外部脚本使用情况未知 |
| C 客户端 | web/desktop/service、release/payload | 懒加载/CSS模板/IPC/custom protocol/打包与运维链；未解包真实asar |
| D 工程 | tests/evals/其余scripts/CI/配置/文档 | 测试与E2E目录入口、近期工程日志、慢套件、Agent规范；未逐一实跑全部E2E |

全量检查基线为303文件/3378测试，Node26.13.1、TMPDIR=/tmp，退出0。
来源：独立 `pnpm check --base 5ed4ded9`，包含typecheck、server/Web/desktop构建及SIGKILL恢复套件。
工程旧日志包含ui-sdk增量的3379/3382测试，不混称主干基线。
原始审计与派发记录位于本机 `Dailybot-audit-20261113-2352/{prompts,reports,evidence}`，不提交完整运行导出。

## 证据充分的首批原子交付

| ID / Ownership | 删除或重构依据 | 收益与结果 | PR |
| --- | --- | --- | --- |
| A-02 runtime | `projectSteps`唯一产品调用与三个测试调用均taskId-first；无动态别名/再导出；历史f5e69087/447abebc遗留旧重载 | 删除20行、4处断言；事件处理体逐字不变；check303/3378及独审通过 | [#117](https://github.com/lighters/Dailybot/pull/117) |
| B-01 bots | `saveSummary`自d4a8ee31无调用；真实摘要写入位于TaskService事务 | 删除9行未调用包装器；表名/数据保留；check303/3378及独审通过 | [#118](https://github.com/lighters/Dailybot/pull/118) |
| B-06 api | 群聊本地200/1000与domain合同相同，单聊已复用合同 | 两条重复定义消除；HTTP函数体不变；check303/3378及独审通过 | [#119](https://github.com/lighters/Dailybot/pull/119) |
| D-06 tests | 日期写入与await状态间跨午夜风险，未声称复现历史偶发失败 | 仅冻结测试Date，保留真实timer；新增真实账本切日用例；3次定向8/8；check303/3379 | [#120](https://github.com/lighters/Dailybot/pull/120) |
| D-05 guidance | 规范漏desktop:build、desktop类型规则及授权公开资产例外 | 对照真实checker纠偏，新增审计边界；不弱化门禁；独审/链接/diff通过 | [#121](https://github.com/lighters/Dailybot/pull/121) |
| C-02 web | 0de652c3已移除账号状态DOM，动态前缀无消费者 | 删除3行CSS；check/IA/sweep与三宽同DOM像素一致；独审通过 | [#123](https://github.com/lighters/Dailybot/pull/123) |
| C-04 web | 8ebbeeff用byline替代notice，旧选择器无消费者 | 删除11行CSS；check/IA/sweep/Page专项与三宽像素一致；独审通过 | [#124](https://github.com/lighters/Dailybot/pull/124) |

各PR附调用点、范围、验证、回滚说明；无schema修改，revert相应提交即可回滚，不需要数据迁移。
子代理最初沙盒测试的EPERM不当成产品失败或成功；以主控独立完整日志为准。

## 技术债与保留队列（按收益/风险排序）

| 优先级 / Owner | 项目 | 依据 / 处理 |
| --- | --- | --- |
| P1 web | 孤儿账号状态CSS C-02、旧Page notice C-04 | 自动领取并完成验证，已交付#123/#124；生产未改 |
| P1 engineering | E2E登记/实际场景漂移 | 报告指向39/116脚本未入RECIPES，部分是手工或特殊夹具；必须逐项核合同，不直接全登记或删掉 |
| P1 runtime | 工作副本默认关闭Faux与扩展名变化 | 属另一路功能迁移，不是死代码；要有旧运行恢复/显式测试准入证据，不替其改默认或弱化测试 |
| P1 models | ModelService未读provider字段连启动检查 A-01 | 子代理建议删除被主控降级：缺openai时的启动行为会变，需人工确认后另案 |
| P1 runtime | 预算错误投影 A-03 | 可能未透传“保留主助手一次请求”消息，需先复现；涉及可见行为，未混入清理 |
| P2 tests | runner/长流/连接超时慢套件 | 日志显示约41.5s/13.2s/10.5s；真实截止保护测试不可缩短成无效测试；只记录候选，无已提速承诺 |
| P2 web | panel/phone图标、旧result-review CSS C-01/C-03 | 高置信候选但当前并行导航改动集中，先核目标集成基线与UI证据再单项交付 |
| P2 modules | 单文件私有export收窄 | B-02/B-03及C-06不删实现，收益较小，排在功能边界与有效测试之后 |
| P2 frontend/runtime | App/BotDetails/pi-adapter/tasks.service大文件 | 先冻结职责合同再拆，不以文件行数直接泛化重构；不创建第二套agent loop |
| 人工运维 | Tauri bridge、更新pending兼容、legacy选型/摘要回填 | 历史日期过期不等于能删除；有CLI/持久回退用途，保留至明确退役授权 |
| 保留 | offline work、gateway admin、动态工具表、全局类型声明 | package/worker/测试/运维或编译隐式入口可达，明确不是死代码 |
| 需外部证据 | `/api/templates`、旧task SSE | 仓外脚本/旧客户端未知，不因前端零引用删除HTTP接口 |

## 主控纠正的子代理误判

- 文本快照不含icns/png是采集规则，非工作副本删除；不能据此断言打包资源缺失。
- 新token只需运行现有通用sync-tokens，生成器代码不变并不表示生成副本错误。
- `collect`时间可能跨worker累计，不能用其除wall time宣称43%性能瓶颈。
- 时延10倍变化是抖动线索，不是已复现flaky；`setTimeout`数量不是删除依据。
- sandbox loopback拒绝不授权代理绕过隔离；由主控在已授权临时目录验证，生产端口与数据不动。

## 首轮组合验证与实际状态

七项代码/规范增量在独立 `combined` worktree叠加验证（不是main合并），
`TMPDIR=/tmp pnpm check --base 5ed4ded9` 退出0：303文件/3379测试、类型与全部构建通过。
Rex托管的组合IA/sweep/Page-parity三场景退出0，自有宿主已停止、独立端口4487已释放，合成数据按`--keep`留档。
第一次把完整check和三场景放在一个240秒外层调用中导致宿主进程残留；主控核对精确PID/PGID/临时目录后
只停止自有临时宿主，改由Rex托管重新完整执行三场景，最终退出0，不把超时尝试算通过。

#117–#124为七项原子实现/指导PR加一项审计路线图PR，均已推送，尚未合入或部署。
本机正式宿主仍健康于 `0.20261113.0 / 5ed4ded9`。共享checkout的迁移改动与ROADMAP原有冲突保持原状。
所有本批派生的agy已结束；这是首轮闭环和Phase4a完成，不是全仓技术债/后续路线图全部清零。
Phase4b/4c仍需各自明确合同及共享迁移集成基线，禁止把它们默认为已完成。

## 自动化迭代门禁

下一卡仅从“证据充分、生产行为不变、独立验证可用”的队列领取。
每卡：Rex派agy -> 最小diff -> 定向测试 -> 主控串行check -> 独审 -> 单提交/PR -> ROADMAP状态更新。
UI增加IA/sweep、三宽同状态截图及独审；接口/运行内核增加独立边界审阅。
所有未知/保护性路径退出删除队列并显式保留，不为宣布“全部清零”牺牲安全。
