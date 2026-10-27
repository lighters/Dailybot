# 2026-10-27 夜间迭代计划（22:00–06:00）

来源：Owner 2026-10-27 上午对 PM 建议的六项确认（提交 Muse 规划并快进 main；目标选 A 并去掉“等你决定”分组；动态选 C；真实模型预算 40 次；关 #78、审 #79；删 `claude/peaceful-tu-12ba6d`），以及 PM 对 #79 审阅待决项的产品决定。前四项中的文档与分支清理已在白天做完；本计划是当晚要做的部分。

## 现状（开工前核对）

| # | 事项 | 现状 |
|---|---|---|
| 1 | 发布 | 正式客户端 v0.20261026.0（`006ab1e`），落后 main 50 多个提交；10-26 夜未发布的原因（主工作区未提交文件）已在白天解除。全量 `pnpm e2e --all` 28 个脚本在 `65b7f79` 的构建上通过 |
| 2 | #79 每日审阅 | PM 已独立只读审阅，结论“可以合入”；是否已合入看 GitHub。它改了 `src/runtime/pi-adapter.ts`（Faux 群交办补齐到 `minLength`）、`loop-guard.ts`（去掉 export）、`computer/risk.ts`、`scripts/e2e/run.mts` |
| 3 | 目标 R7-01 | 方向 A 已选；分支 `feat/goals-r7-01` 有后端、方向 A 入口与面板、计划挂到目标；领先 main 14 个提交，落后 5 个。见[方向稿](../design/2026-10-26-goals-directions.md)与分支上的验收记录 |
| 4 | 动态 R7-02 | 方向 C 已选；分支 `feat/feed-r7-02-c` 做了结构化动态卡与两个按钮；第 3 项（按哪一版偏好生成）未做。见[方向稿](../design/2026-10-27-feed-directions.md) |
| 5 | 真实模型 | Owner 批准本批 40 次。10-24 的验收实例（端口 4319，模型由 Owner 连接）若仍在则沿用；不在正式数据目录跑 |
| 6 | 旧分支 | `feat/avatar-menu`（右键菜单，落后 588）、`feat/card-expiry`（卡片过期，落后 420）、`feat/suggest-handoff`（主助手建议一次交办，落后 640） |

## 产品决定（PM，2026-10-27）

- **本机回环不算联网**：助手关闭联网时，`127.0.0.1` / `localhost` / `::1` 放行，只拦真正出网的命令；`WEB_OFF_INSTRUCTION` 文案同步。
- **循环守卫只数产品层拒绝**：`isError` 不再计为拒绝；抓网页连续超时或 5xx 不触发“已被拒绝两次”，预算已经约束重试。
- **“大家”不触发共用记忆**：`SHARED_ASK` 去掉“大家”，只认“所有助手”类说法。
- **目标面板不设“等你决定”分组**：只按进行中 / 已暂停 / 已完成分组，等你决定的事在“待处理”。
- **卡片过期时限默认 24 小时**（R4 卡片过期那张卡的阻塞决策）：Dailybot 靠通知把用户叫回来，10 分钟太短；写成可调设置，范围 10 分钟到 7 天。

## 安排（按顺序；每项合入前按 AGENTS.md 审阅与检查）

| 序 | 范围（今晚完成的标准） | 文件归属 | 验收 |
|---|---|---|---|
| **0 · 同步与首次发布** | `git fetch`；主工作区 `main` 快进到 origin/main 且干净后，开工先 `pnpm release --local` 装一版到本机（昨夜 50 个提交已全量回归）。前置条件不满足就如实记录，不绕过 | 无代码改动 | `pnpm service status` 健康、版本为最新提交 |
| **1 · 修复批（#79 审阅待决）** | ① 切换助手时清掉 `keepPlace`、不属于当前助手的 `pendingOpen`；首读与“显示更早”带请求序号，旧快照不覆盖新状态；② 设置 → 记忆与助手详情的记忆添加、导入：重试复用固定请求 id；③ 卸载连接器启动恢复失败时保留卸载意图，不标成待重连；④ `quotedHead` 单字动词不截断助手名（“让小说家写诗”）；⑤ `reachesNetwork` 补 `git clone` / `pip install` / `npx`，去掉对 `python3 -c "print(...)"` 的误判，并按上面的决定放行回环；⑥ 循环守卫与 `SHARED_ASK` 按产品决定改；⑦ `OLDER_THAN_PAGE` 引用 `CHAT_PAGE`。每项先写失败测试 | `web/src/App.tsx`、`MemorySettings.tsx`、`BotDetails.tsx`、`GroupConversation.tsx`；`src/connectors/framework/service.ts`、`src/bots/delegation-intent.ts`、`src/computer/risk.ts`、`src/runtime/loop-guard.ts`、`src/contracts/memory.ts` | 运行时/权限改动独立只读审阅；①的界面改动跑 `pnpm e2e` 并截 1280 / 1920 / 375 |
| **2 · 目标 A 收尾并合入** | 在 `feat/goals-r7-01` 上合入 origin/main；去掉“等你决定”分组；Design.md 入口清单加“目标”，`web/src/panel.ts`、`tests/navigation.test.ts` 同步；`e2e-goals`、`e2e-ia`、`e2e-sweep` 通过；三宽度截图并回答三个问题；存储迁移写明备份与回滚；运行时与界面各一轮审阅后开 PR 合入 main；changes/ 写一页 | 分支上的目标模块、`web/src/panel.ts`、Design.md、`tests/navigation.test.ts` | 验收记录更新到 `docs/operations/2026-10-27-goals-a-branch-acceptance.md`，合入后改名去掉 branch |
| **3 · 动态 C 补第 3 项并合入** | 在 `feat/feed-r7-02-c` 上合入 origin/main；每期记下计划的版本号并显示“按 10/24 的偏好生成”；离线评测加用例；审阅后开 PR 合入 main；changes/ 写一页 | 分支上的动态卡模块、`evals/` | `pnpm eval` 通过；三宽度截图 |
| **4 · 真实模型批次（40 次，Owner 批准）** | 沿用 4319 验收实例，预算设为 40，每任务上限保持默认；按下表逐项跑，**每项失败即停，不重试**；结束后预算设为 0。记录到 `docs/operations/real-acceptance-20261027.md`：实际请求数、结果、缺陷 | 只读正式数据目录；不改模型设置 | 每项有任务 id、请求数、结论 |
| **5 · 旧分支处置** | `feat/suggest-handoff`：核对主线“文字点名只生成提议卡”是否已覆盖它，覆盖则删远端分支，否则记入 backlog；`feat/avatar-menu`、`feat/card-expiry`：不 rebase，在 main 上按各自验收记录重做为小提交（卡片过期按上面的 24 小时决定），做不完就删旧分支、留 backlog 条目 | 分别独立 | 同上 |
| **6 · 收尾（05:30 后）** | 全部合入后再 `pnpm release --local` 一次；写 `docs/iterations/2026-10-27.md`、lessons-learned、ROADMAP / backlog 状态；R7 两行改“已合入（真实模型待验 / 已验）” | 文档 | GitHub 与本地一致，服务健康 |

### 真实模型批次（合计 40 次，不够不自行提高）

| 场景 | 上限 | 看什么 |
|---|---|---|
| 职责修改提议（R4-06）：“以后周报先写结论” | 4 | 出卡、逐行标出改动、确认后生效；同一轮读过网页时不出卡 |
| 共用记忆：“所有助手都记住……” | 3 | 出卡时机；“大家”不出卡（修复批之后跑） |
| #28 群里两位成员的流程 | 8 | 依次回复、后者拿到前者结果、主持收尾 |
| #74 A5：日常动词交办 + 玩笑式交办不触发 | 4 | 交办解析与拒绝文案 |
| #75：关闭联网时 `curl` 被拒、`curl localhost` 放行 | 3 | 拒绝原因显示在命令卡 |
| #76 A9：部分失败场景的汇总与截断标记 | 8 | 汇总如实、截断有标记、主助手不自行联网补核 |
| 目标 A：一次目标经过交办 → 首次成果 → 暂停 → 继续 → 结束 | 6 | 状态只来自事实；计划随目标暂停 |
| 动态 C：一期“AI 编程助手和 Agent 实践” | 4 | 来源可点、未核实有标记、“讨论这一条”带引用 |

## 合入与发布

- 顺序：0 → 1 → 2 → 3 → 4 → 5 → 6。2 与 3 在各自分支上并行准备，合入顺序 2 先 3 后。
- 每项合入前：`pnpm check`；界面项 `pnpm e2e`（相关脚本）与三宽度截图并回答三个问题；运行时 / 权限 / 存储 / HTTP 改动独立只读审阅，结论写进提交正文或 PR 说明。
- 真实模型只在第 4 项里用；其余全部 Faux + 隔离宿主。停测试宿主只按 PID。
- 不动 `.claude/worktrees/` 下别的会话的工作树，不删别人的未提交文件。
