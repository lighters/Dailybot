# 2026-11-13 夜间长时验收

这是合成隔离环境的验收记录，未发布客户端。四小时记录与当前主干 UI 回访分别验收，不把旧版本长稳结果改称最新版本通过。

## 四小时：原报告与独立核验均通过

固定源码引用为 `76d0077b3475052e8a55d26897368ac3609492a2`，实际载荷为启动清单冻结的 183 个文件。
北京时间 2026-11-13 00:44:40–04:44:40，单调时钟实际经过 `14,400,030 ms`，壁钟经过 `14,400,163 ms`。
原报告为 `formal_passed`，独立 sidecar 在宿主停止后以 SQLite readOnly 核验，结果为 `formal_audit_passed`、`final_accept: true`；两项一起构成本次接受门槛。

| 事实 | 最终读回 |
|---|---|
| 计划与时间 | 两个真实 10 分钟计划，509 次观测，最大观测间隔 30.607 秒 |
| 运行 | 45 次自然计划准入（23＋22）＋5 次不同意图的手动准入，共 50 个成功 Task |
| 消息与回执 | 100 条持久消息；每个 Task 恰一条 user、一条 assistant；50 条 settled Outbox |
| 模型账本 | 100 条预算预留记录，100 条持久 done 结果、error 0、reserved 0；全部 provider=faux、live 0 |
| 重启 | 约 60 / 90 / 180 分钟，SIGTERM / SIGKILL / SIGTERM，共 3 次；仅管理自己的宿主 |
| 目标 | 初始 A v2、恢复后 A v4、改挂 B v2；暂停约 15 分钟无新目标 Task，暂停手动请求拒绝；旧归属不回填 |

原 runner 的 `actualFauxAttempts` 字段在此按其实际 SQL 含义写作“预算预留记录”，不把它解释为 100 次真实或付费模型请求。
独立核验另外检查真实 nextRunAt 游标、逐次计划准入、有限重启窗口与停止前覆盖，不能只靠累计数量通过。
SIGKILL 发生在已准入之后；原记录没有保存“kill 当刻请求仍在执行”的显式屏障，因此本记录不宣称命中真实 in-flight 中断边界。

## 冻结载荷与后续主干的关系

启动清单标记上述 `76d0077` 源码引用；构建内嵌元数据仍原样为 `a5dfc40c51a074c5b04f17376ec472050db3fb48`、`dirty: true`，构建时间 `2026-11-12T16:16:02.751Z`。
不重写这些历史元数据。独立新目录以精确 `76d0077` 重建，再逐文件比较的结果见[源码与载荷绑定](../../outputs/nightly-20261113/source-binding.json)。

在另一隔离目录按精确 `76d0077` 执行 `pnpm build` 成功：两侧均为 183 个文件，无缺失或额外文件；其中 **182 个逐字相同**，唯一差异为 `build-info.json` 的构建元数据。
这补足旧 dirty 构建与已提交源码的载荷绑定，不改旧载荷，也不新增或重算四小时证据。

后端 `src` 从 `76d0077` 到 main109 `ea85aadf228291b74f3992cb17d3583c3226dbd6` 只改变三个文件：
`src/contracts/goals.ts`、`src/goals/service.ts`、`src/tasks/questions.ts`，分别增加原提问卡的只读投影并提取等价有效性 helper。
`runtime`、workspace 调度、Task 准入/执行、models、storage、bootstrap 与 API 路由没有差异。
这项静态比较只说明这些核心文件保持，不会把旧载荷的四小时结果重新标为 main109 或最新 UI 的四小时验收。

## 当前主干 UI 30 分钟：正式通过

北京时间2026-11-13 04:46:08–05:16:10，main109 `ea85aadf…` 冻结183文件载荷完成真实30分钟回访，runner `d7ddfb6d…` / host `b15d12d9…` 未变。
原报告 `formal_passed`、`formalEvidence:true`，另代理在自然收尾、端口释放后完成只读SQLite与源/载荷/计时/截图复核并通过。

- 单调计时1,800,000.601ms，总wall1,804,701ms；140条观测墙/单调偏差最大41.33ms，观测间隔最大15.024s。
- 原UI手动准入202仅1次，另3次自然10min：相邻createdAt间隔600,238/600,975ms，准入距真实due迟951/241/978ms，不靠前置任务数通过。
- 4Task、8消息（每Task恰1user+1assistant）、8Faux done、error/reserved/live均0、4settled Outbox；Goal版本与资料v1逐Task冻结一致。
- 900,006.79ms时同dataDir正常重启，离线3,008ms、旧2Task ID保留；自动恢复，无需手动重新连接；未发draft、非底部scroll与anchor偏差0px。
- 停止后readOnly核验前后数据库hash不变；274生产源/183载荷逐字等于原main109 manifest，实际8图（含三宽）已由独审逐张看过。

[精简UI凭证](../../outputs/nightly-20261113/ui-return-summary.json)与旧76d四小时凭证分开。
Goal截图显示标题/计划顶区，below-fold最近4条按真实DOM/HTTP核对，不冒充均已入图。
原页headless状态仍是hidden=false/focus=true，本条证明另一页等待后返回存活原页，不证明真实后台节流、桌面离开、睡眠/合盖、实体手机或24×7。
全为本地合成Faux，不宣称真实模型/付费/外部业务通过；只正常重启，不新增in-flight强杀证明。

此前完整330秒smoke使用旧5ef候选，d7dd仅修Playwright信号归属的四组重复INT/TERM证据桥已单列；本次才是d7dd实际30分钟正式结果。

## 最终组合门槛：独立记录通过

PR110已合入main `6cd2f3617b4d6dcc94f65826b595b31f21772b50`，仅测试/文档维护，不改变生产运行时代码。
协调者的第二次显式50脚本清单全部退出0，失败0；完整 `pnpm check` 302文件/3364测试通过。
首次批跑39通过/11失败不被改写为绿；修复测试漂移和等待门槛后才接受第二次结果。
清单、逐项目录、13个冻结脚本hash与日志hash见[已提交组合凭证](../../outputs/e2e-maintenance-20261113/verification.json)。
此处只接受这份显式清单，不写 `pnpm e2e --all` 或真实账号、已安装客户端、发布通过。

## 可归档证据与运行限制

- [精简结果](../../outputs/nightly-20261113/soak-summary.json)：分别记录四小时与30分钟UI的计时、统计和边界。
- [原 runner 源码](../../outputs/nightly-20261113/maintainer-soak-v2.mjs)：SHA-256 `c34922ff6b455e093866add3de4fa2dded23a02f88a2a6865dbb4e5db85cbc69`。
- [独立 sidecar 源码](../../outputs/nightly-20261113/soak-independent-audit.mjs)：SHA-256 `3c89fdd68ea16cfdbe47ec7ab32432ee1d08f45a605a4a18c6200954a8938270`。

- [正式UI runner](../../outputs/nightly-20261113/ui-return-soak-final.mjs)：`d7ddfb6d6d22c8ba0f773cf12e80d8d92f253cc241f1216131e762c431c303de`。
- [正式UI host](../../outputs/nightly-20261113/ui-return-host.mjs)：`b15d12d9d280059824c3d791fad2e80ab0af2c7cc1ab0c33b17fba5e3cd57098`。
- 实际结果截图：成果 [1280](../../outputs/nightly-20261113/ui-return-inbox-1280.png) / [1920](../../outputs/nightly-20261113/ui-return-inbox-1920.png) / [375](../../outputs/nightly-20261113/ui-return-inbox-375.png)，目标顶区 [1280](../../outputs/nightly-20261113/ui-return-goal-1280.png) / [1920](../../outputs/nightly-20261113/ui-return-goal-1920.png) / [375](../../outputs/nightly-20261113/ui-return-goal-375.png)。

四份源文件逐字归档，人工检查仅含合成内容、通用验证代码和临时路径，不含凭据、用户资料或完整私有聊天；不收录数据库、完整运行导出或原始事件日志。
它们是本次审计的冻结来源，包含当时固定路径/端口，**不是新运行入口、pnpm recipe、常驻服务或永久自动化**，不要直接对当前宿主、用户目录或占用端口运行。

本次不代表真实模型、真实第三方、真实业务交付、实体手机、跨网络、合盖/睡眠或 24×7 服务通过。
本包只整理源归档与已存在的读回结果，不是新的四小时重跑；不改变 API、Task 状态、调度、预算或权限，无数据迁移，回退只移除文档与合成凭证。
