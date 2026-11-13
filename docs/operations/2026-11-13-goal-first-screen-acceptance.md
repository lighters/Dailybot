# Issue #112 · 目标详情首屏进展

日期：2026-11-13。基线：`origin/main` 的 `2427a417`。范围为既有目标详情的信息顺序，分支 `fix/goal-progress-first`。

返回目标时，原页面先显示创建时的完成条件、交付、第一步、负责人及计划，最近运行落在首屏之外。
现改为标题 → 状态 → 最近运行 → 创建内容 → 计划 → 目标操作。沿用原组件与样式，创建内容完整保留。
运行仍跳回确切 Task，任务成功仍不代表目标完成；没有新增 API、权限、模型、调度或持久结构。

## 同状态前后对照

使用既有 `seed-goal-progress.mts` 生成四条冻结归属的合成记录，含手动成功、计划失败、取消、文档修订与显式成果。
它们经过真实产品准入/存储，但种子直接设置终态；不称为四次真实模型执行。
旧页面先运行增强后的 `e2e-goal-progress.mjs`，有记录及未知归属空态在三宽共六项首屏断言失败。
随后停止隔离宿主、构建新页面，重新打开同一临时数据目录，以相同四个 Task id、内容和状态取图；三宽均通过。
截图之后才追加三次实际 Faux 运行，验证事件刷新不会把目标自动标为完成。

这是重新生成的合成场景，不是 Issue 原有的“一次手动＋三次天然十分钟”四条历史任务，未重跑那次三十分钟长时验收。
[历史凭证](2026-11-13-nightly-endurance-acceptance.md)仍独立保留；本记录只证明界面顺序与现有交互。

| 尺寸 | 修改前 | 修改后 | 首条摘要下沿 / 首屏下沿 |
|---|---|---|---|
| 1280×900 | [整屏](../../outputs/goal-first-screen-20261113/before-1280.png) | [整屏](../../outputs/goal-first-screen-20261113/after-1280.png) | 475.2 / 900 px |
| 1920×900 | [整屏](../../outputs/goal-first-screen-20261113/before-1920.png) | [整屏](../../outputs/goal-first-screen-20261113/after-1920.png) | 475.2 / 900 px |
| 375×812 | [整屏](../../outputs/goal-first-screen-20261113/before-375.png) | [整屏](../../outputs/goal-first-screen-20261113/after-375.png) | 467.2 / 812 px |

断言读取实际 DOM 几何与滚动位置：标题、完整第一行摘要及查看按钮位于 `.panel-scroll` 和窗口的交集中，`scrollTop=0`。
[旧版失败](../../outputs/goal-first-screen-20261113/baseline.json)、[同批记录通过](../../outputs/goal-first-screen-20261113/same-records.json)、
[最终脚本复验](../../outputs/goal-first-screen-20261113/progress.json)分别存档。
最终脚本还断言四条记录在三宽的 DTO 完全一致、所有创建字段保留，以及标题之后按 Tab 先到第一条“查看记录”。

## 状态、键盘与观感

本人已逐张查看三宽修改前后、无归属记录及待回答长文本的十二张整屏截图。
无归属记录仍写“尚无记录归属的运行；旧记录不推断”，不会从关联计划反推旧任务。
待回答截图使用真实 StrictMode 组件与合成读取 DTO；[检查](../../outputs/goal-first-screen-20261113/pending.json)覆盖
运行中/失败与待回答并存、处理提问后的事件刷新、焦点保留、读取失败撤下旧数据及断线轮询恢复。
它不是后端提问执行或真实模型证据。

| 三个问题 | 本人核验 |
|---|---|
| 有没有两个控件去同一个地方？ | 没有新增入口；每条运行只有原“查看记录”，负责人只有原“打开聊天”。四条运行各指向不同 Task。 |
| 控件名字和打开的东西是否一致？ | “查看记录”回到对应原消息，失败运行回原用户消息；“打开聊天”回负责助手。目标返回与关闭仍使用原入口。 |
| 同一屏有没有两套面板或按钮样式？ | 没有。保留单一目标面板，状态与创建内容使用原 panel-card/panel-row，运行继续用原 settings-button；无新增 CSS。 |

原 `e2e-goals.mjs` 继续验证键盘空格关联计划、开关保留焦点、暂停/继续联动、操作后标题焦点、结束的二次确认及危险色。
它的字段断言改为按原目标字段行查找，仍要求“状态、完成条件、每次交付、第一步、负责”完整且顺序一致。
负责人长名称、44px按钮、Enter/Space 跳聊天另由 `e2e-goal-owner-layout.mjs` 检查。

## 验证与独立审阅

环境使用 pnpm 10.32.1 和隔离 Playwright managed Chromium；浏览器专项使用 Node 24.19.0，完整检查使用 Node 26.13.0。
未使用用户数据、浏览器登录资料或真实模型。
已通过 build、代码规则和七项浏览器专项：`e2e-goal-progress.mjs`、`e2e-goals.mjs`、`e2e-goal-progress-ui.mjs`、
`e2e-goal-pending-ui.mjs`、`e2e-goal-owner-layout.mjs`、`e2e-ia.mjs`、`e2e-sweep.mjs`。
完整 `TMPDIR=/tmp pnpm check --base origin/main` 在 Node 26.13.0 上通过：302 个测试文件、3364 项测试、
类型检查、Web 与桌面构建全部通过。[精简凭证](../../outputs/goal-first-screen-20261113/verification.json)保存命令与结果。

首次 Node 24.19.0/default TMPDIR 检查为 301 文件通过、1 文件失败，3363 项通过、1 项失败，并有 10 个未处理异常。
默认 macOS 长临时路径导致既有桌面更新测试的 Unix socket `listen EINVAL`，未修改主干上同样复现；
改用 `TMPDIR=/tmp` 后该文件 31 项全部通过。第二次 Node 24.19.0/短临时路径检查的 302 文件、3364 项虽通过，
仍有 Magpie 的 9 个 `ERR_INVALID_STATE` 流关闭异常，因此整次检查仍失败。
未修改主干的两项 Magpie 文件在 Node 24.19.0 同样复现 9 个异常，Node 26.13.0 则 27 项全部通过且无异常。
据此切换本次检查命令的 Node 与临时根目录，没有修改测试、产品运行设置或绕过检查。

另一个 Pi 代理仅开放 read/grep/find/ls 工具，已独立只读审阅代码、入口清单与十张指定整屏图，结论为“未发现实际回归，无阻塞项”；
其[完整审阅](../../outputs/goal-first-screen-20261113/review.md)明确回答三问，并保留上述合成证据与历史长时验收的边界。

本轮无数据迁移；旧记录按原协议读取，回滚 Web 提交即可恢复旧排列。交付为分支修复，尚未合入、发布或更新本机客户端。
