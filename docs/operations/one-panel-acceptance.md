# 单一右栏与入口清单验收 · 2026-10-21

状态：本地提交，待推送；未发布（第二版视觉仍待用户确认，见“限制”）。

## 起因

用户审阅 10-20 夜间交付（v0.20261021.0）时指出顶栏右侧“成果 / 计划 / 资料 / 记录”旁还有一个详情图标：“很丑，很不协调，功能重复”。

核对 `1360dd2`（issue #4 方向 B 第 1 步）后的实际结构：

- 详情图标和“计划”打开同一个面板；
- “成果”“记录”打开工作抽屉的两个页签，抽屉里又有“成果 / 计划结果 / 工作记录”三个页签；
- “资料”“计划”打开详情面板的页签，“计划”进去的页签叫“概览”，详情里还有“资料 / 电脑”两个页签；
- 两个面板宽度、样式、关闭按钮位置都不同，互斥打开。

这与用户选定的第二版稿（[b2-conversation.html](../design/directions/b2-conversation.html)：四个入口、一个面板）不一致。

## 为什么自测没有发现

1. 取证脚本只测机械行为：入口点了有没有打开、`aria-pressed`、横向滚动、字号；没有一条规则说“一个去处只能有一个入口”。
2. 改动按“最小 diff”做：加新入口、保留旧图标（提交信息写着 “The details icon stays”），没有人对照稿子看最终形态。
3. 截图产出了但没有人看；验收记录只抄了脚本结果。
4. AGENTS.md 只要求运行时、存储、预算、权限、HTTP 的改动做独立审阅，界面没有门槛。
5. 用户只选了方向、没确认视觉；夜间把“不停等确认”用到了用户保留的决定上，中间形态直接发布。

详见 [经验教训](lessons-learned.md#2026-10-21--顶栏入口重复用户审阅)。

## 改动

- `web/src/panel.ts`：入口清单 `PANEL_SECTIONS`（成果 / 计划 / 资料 / 详情）与唯一的第二入口（助手名称 → 详情）。
- `web/src/Header.tsx`：顶栏入口从清单生成，没有图标按钮。
- `web/src/SidePanel.tsx`：右栏唯一的面板，标题 = 入口名，右上是该区块的动作与关闭。
- `web/src/BotDetails.tsx`：按 `section` 渲染计划 / 资料 / 详情，不再有页签；例行任务编辑视图顶部是“返回计划”；电脑并入详情；工作记录（`TaskPanel`）成为详情最后一张卡。
- `web/src/App.tsx`：一个 `panel` 状态替代 `work` + `detailsOpen` + `detailsTab`；计划结果收件箱在“计划”下方；成果卡“定时做”和聊天里的“去开启”都走 `openPanel`。
- `ResultsPanel`：面板已经叫“成果”，列表不再重复标题，只显示数量。
- 样式：`.task-drawer`、`.drawer-*`、`.bot-details`、`.panel-tabs`、`.details-toggle` 删除；`.side-panel` 桌面 380px（≤1100px 340px），手机在顶栏之下全宽覆盖。
- 删除 `scripts/e2e/e2e-header.mjs`；e2e-inbox、e2e-memory、e2e-skills、e2e-results-workspace、e2e-sweep 改用入口清单的选择器。

## 新增的约束与检查

- Design.md「入口清单」：一个去处一个入口；入口名与面板标题一致；右栏只有一个面板且无页签。
- AGENTS.md「界面改动」与提交前检查第 6 条；runbook 发布前置条件；夜间任务提示词同步。
- `tests/navigation.test.ts`：清单 id 与名称唯一、标题含入口名、Design.md 表与代码一致、顶栏恰好是清单里的入口（另加菜单与助手名称）、只有打开的入口是 pressed、面板是单个 `aside` 且无 `nav`、各区块只渲染自己的内容。
- `scripts/e2e/e2e-ia.mjs`：在真实页面上按 1280 / 1920 / 375 核对——顶栏没有图标入口、入口名唯一、每个入口只开一个面板且标题含入口名、只有它是 pressed、面板内无 nav / tablist、一个关闭按钮、编辑助手只在详情、面板内标题不重复面板标题、再点一次关闭、助手名称打开“助手详情”、无横向滚动、顶栏字号 ≥ 12px、无页面错误。任一失败退出码 1。

## 可复现验证

```sh
pnpm check
pnpm build
S=$(mktemp -d); mkdir -p "$S/data"
node --import tsx scripts/e2e/seed.mts "$S/data" > "$S/seed.json"
DAILYBOT_DATA_DIR="$S/data" DAILYBOT_PORT=4391 node dist/server/app/server.js &
node scripts/e2e/e2e-ia.mjs outputs/one-panel-20261021
node scripts/e2e/e2e-sweep.mjs "$(cat "$S/seed.json")" outputs/one-panel-20261021
```

环境变量 `DAILYBOT_E2E_PLAYWRIGHT`、`DAILYBOT_E2E_CHROME` 见 [scripts/e2e/README.md](../../scripts/e2e/README.md)。

## 结果（隔离数据目录、模拟模型）

- `pnpm check`：通过（代码规则、typecheck、1366 项测试、构建）。
- `e2e-ia.mjs`：3 个宽度 × 4 个入口全部通过，[ia-e2e-20261021.json](../../outputs/one-panel-20261021/ia-e2e-20261021.json)。第一次运行在 375px 失败：面板盖住了顶栏入口，再点入口被面板标题拦截；改为面板在顶栏之下后通过。
- `e2e-sweep.mjs`：28 个状态无横向滚动、无小于 11px 文字、无露出的文件框、无控制台错误，[sweep-20261021.json](../../outputs/one-panel-20261021/sweep-20261021.json)。
- e2e-memory、e2e-skills、e2e-docs、e2e-results、e2e-unbind：通过（详情里的记忆与技能开关、计划里添加例行任务、资料导入、成果面板、解除绑定）。
- e2e-inbox：通过。宿主上用 `POST /api/bots/:id/routines` 建两个一次性计划（`kind: once`），真实调度器到点执行后，“计划”面板下方的计划结果列出两条未读；1280×720 点开未读的一条切到研究助手、未读 2→1，375×812 切到会议助手、未读 1→0，无横向滚动、无页面错误，[inbox-e2e-20261021.json](../../outputs/one-panel-20261021/inbox-e2e-20261021.json)。

## 三个问题（AGENTS.md「界面改动」）

看过 [header-after-desktop](../../outputs/one-panel-20261021/header-after-desktop.png)、[header-after-wide](../../outputs/one-panel-20261021/header-after-wide.png)、[header-after-phone](../../outputs/one-panel-20261021/header-after-phone.png) 与四个面板的截图：

1. 有没有两个控件去同一个地方：没有。顶栏四个入口各开一个区块；助手名称是声明过的第二入口（详情）。
2. 控件名字和它打开的东西是否一致：一致，面板标题分别是 成果 / 计划 / 资料 / 助手详情。看图时发现“成果”面板里又写了一遍“成果 2”，已改为只显示数量，并把“面板内标题不重复面板标题”加进 e2e-ia。
3. 同一屏有没有两套样式的面板或按钮：没有。只有一个 `.side-panel`，圆形按钮统一用 `.panel-round`。

截图：[改动前顶栏](../../outputs/one-panel-20261021/header-before-desktop.png) · [改动前“计划”](../../outputs/one-panel-20261021/panel-before-计划-desktop.png) · [改动后“计划”](../../outputs/one-panel-20261021/ia-计划-desktop.png) · [改动后“成果”](../../outputs/one-panel-20261021/ia-成果-desktop.png) · [改动后“详情”1920px](../../outputs/one-panel-20261021/ia-详情-wide.png) · [改动后“计划”375px](../../outputs/one-panel-20261021/ia-计划-phone.png) · [计划结果有两条未读](../../outputs/one-panel-20261021/inbox-desktop-20261021.png)。

## 限制

- 未发布：第二版视觉（方案二换 token）仍待用户确认，本次只收敛信息架构。已安装客户端仍是 v0.20261021.0，直到下一次 `pnpm release`。
- 独立审阅：界面改动的只读审阅由用户本人按上面三个问题核对截图（本次就是用户审阅引出的修正）。
- `scripts/e2e/style-dump.mjs` 仍是 10-19 前的选择器，下次样式整理时一并改。
- 截图来自隔离数据目录与 Faux 模型，不是真实对话；Mac 客户端与实体手机未操作。
