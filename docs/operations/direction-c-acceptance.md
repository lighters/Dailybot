# 方向 C「顶栏只留助手身份」验收 · 2026-10-21

状态：分支 `design/direction-c` 提交，待用户看截图后合入 `main`；未发布（已安装客户端仍是 v0.20261021.0）。

## 起因与决定

同一天内顶栏改了三次：10-20 夜的“四入口 + 详情图标 + 两个抽屉”被用户指出重复不协调；白天收敛成“四个文字入口 + 一个面板”（[验收](one-panel-acceptance.md)）后用户仍认为像工具栏、不够简洁优雅，又否定了“单图标 + 面板内胶囊”的草稿；随后按 Grok Bot、Cue、Muse 的做法（[调研](../research/2026-10-21-navigation-references.md)）出了方向 C 静态稿（[c-profile.html](../design/directions/c-profile.html)），用户选定：顶栏只留助手身份，点名字进资料页，成果放左栏。

## 改动

- `web/src/panel.ts`：入口清单只剩两项——助手详情（入口 `.bot-heading`，无标题，身份卡即标题）、成果（入口 `.rail-results`，有标题）。
- `web/src/Header.tsx`：顶栏只有菜单（手机）和助手身份按钮（头像、名字、职责、下拉箭头），没有其他控件。
- `web/src/Sidebar.tsx`：左栏“新建助手”下新增“成果”（`archive` 图标，展开时带文字；打开时按下态；有未看的计划结果时圆点，无障碍名称“成果，N 条未查看的计划结果”）。
- `web/src/BotDetails.tsx`：一页式助手详情——身份 → 计划 → 资料（最近 3 条 + 全部）→ 能力（读网页开关；可用能力、技能、连接、记忆、电脑各一行）→ 最近运行（最近 3 条 + 全部）；子页带“返回详情”，只有内容没有自己标题的子页（资料、可用能力、电脑）才在返回旁写标题；例行任务编辑仍是子页。
- `web/src/SidePanel.tsx`：只在有标题的内容（成果）显示 `h2`。
- `web/src/App.tsx`：面板只有 `assistant` / `results` 两种；成果面板 = 计划结果收件箱 + 已保存成果；打开成果同时刷新收件箱；“定时做”“去开启”都打开助手详情。
- `ResultsPanel`：列表标题改为“已保存 N”，与同一面板里的“计划结果”区分。
- 样式：删除 `.header-entries*`；顶栏名字旁显示箭头；`.rail-results` 按下态与圆点；子页“全部 ›”链接样式。
- E2E：`e2e-ia.mjs` 按新入口清单重写（13 条规则 + 子页命名一次）；e2e-sweep、memory、skills、docs、results、result-library、inbox、results-workspace 改为点名字 / 左栏。

## 可复现验证

```sh
pnpm check
pnpm build
S=$(mktemp -d); mkdir -p "$S/data"
node --import tsx scripts/e2e/seed.mts "$S/data" > "$S/seed.json"
DAILYBOT_DATA_DIR="$S/data" DAILYBOT_PORT=4391 node dist/server/app/server.js &
node scripts/e2e/e2e-ia.mjs outputs/direction-c-20261021
node scripts/e2e/e2e-sweep.mjs "$(cat "$S/seed.json")" outputs/direction-c-20261021
```

环境变量见 [scripts/e2e/README.md](../../scripts/e2e/README.md)。计划结果收件箱的验证先用 `POST /api/bots/:id/routines`（`kind: once`，40 秒后）建两个一次性计划，等真实调度器跑完再运行 `e2e-inbox.mjs`。

## 结果（隔离数据目录、模拟模型）

- `pnpm check`：通过（代码规则、typecheck、1368 项测试、构建）。
- `e2e-ia.mjs`：3 个宽度全部通过，[ia-e2e-20261021.json](../../outputs/direction-c-20261021/ia-e2e-20261021.json)。规则：顶栏只有菜单与身份、无 nav；每个入口恰好一个控件；打开后只有一个 aside，`aria-label` 等于面板名；有标题的只显示一次，无标题的以身份卡的名字为准；只有打开的入口是按下态；面板内无 nav / tablist；一个关闭；面板内标题不重复面板名；再点关闭；页面顺序 计划 → 资料 → 能力 → 最近运行；子页有返回且名字只写一次；无横向滚动、顶栏字号 ≥ 12px、无页面错误。第一次运行在 375px 失败：左栏在抽屉里被 Playwright 判为“可见但在视口外”，脚本改为先开菜单。
- `e2e-sweep.mjs`：24 个状态无横向滚动、无小于 11px 文字、无露出的文件框、无控制台错误，[sweep-20261021.json](../../outputs/direction-c-20261021/sweep-20261021.json)。
- e2e-memory（点名字 → 记忆子页）、e2e-skills（技能子页启用 → 返回 → 计划卡添加）、e2e-docs（资料“全部”子页导入 PDF / DOCX，桌面与手机）、e2e-results、e2e-result-library、e2e-unbind：通过。
- e2e-inbox：左栏“成果”（手机在菜单里）→ 计划结果两条未读，点开切到对应助手、未读清零，[inbox-e2e-20261021.json](../../outputs/direction-c-20261021/inbox-e2e-20261021.json)。
- e2e-results-workspace（pw-local 自建宿主）：通过。

## 三个问题（AGENTS.md「界面改动」）

看过 [ia-header-desktop](../../outputs/direction-c-20261021/ia-header-desktop.png)、[ia-header-wide](../../outputs/direction-c-20261021/ia-header-wide.png)、[ia-header-phone](../../outputs/direction-c-20261021/ia-header-phone.png)，以及 [助手详情 1280](../../outputs/direction-c-20261021/ia-助手详情-desktop.png)、[助手详情 1920](../../outputs/direction-c-20261021/ia-助手详情-wide.png)、[助手详情 375](../../outputs/direction-c-20261021/ia-助手详情-phone.png)、[成果 1280](../../outputs/direction-c-20261021/ia-成果-desktop.png)、[成果 375](../../outputs/direction-c-20261021/ia-成果-phone.png)、[记忆子页](../../outputs/direction-c-20261021/ia-记忆-desktop.png)：

1. 有没有两个控件去同一个地方：没有。助手详情只从名字进，成果只从左栏进；成果卡的“定时做”和聊天里的“去开启”复用同一个 `openPanel`。
2. 控件名字和它打开的东西是否一致：一致。名字打开的面板以这个助手的身份卡开头；“成果”面板标题就是“成果”。看图时发现“记忆”子页在返回旁和内容里各写了一次“记忆”，已改为只由内容自己的标题命名，并加进 e2e-ia 规则。
3. 同一屏有没有两套样式的面板或按钮：没有。一个 `.side-panel`；圆按钮统一 `.panel-round`；卡片统一 `.panel-card`。“已保存”列表仍沿用成果工作区原有的搜索与筛选表单样式，比详情页的卡片密一些，记入待整理。

## 限制

- 未合入、未发布：等用户看截图后合入 `main`，再决定是否 `pnpm release`。
- 第二版视觉 token（方案二）仍待用户确认；本次只改结构。
- 在场感（头像动态表示工作中）和成果卡动作收敛是后续两步，本次未动。
- 截图来自隔离数据目录与 Faux 模型，不是真实对话；Mac 客户端与实体手机未操作。
