# 在场感「头像环 + 悬停」验收 · 2026-10-21

状态：分支 `claude/heuristic-sutherland-0c63a9` 提交，待用户看截图后合入 `main`；未发布。

## 起因与决定

[方向 C 验收](direction-c-acceptance.md) 留下的后续一步：参考 Grok Bot（[调研](../research/2026-10-21-navigation-references.md)：头像在工作时有动态，悬停显示当前动作；他们试过三个点、一句当前动作、完整日志，最后只留头像动态 + 悬停），用头像的在场感取代输入框上方的常驻状态带（[Design.md「方向 B 第二版落地」第 3 步](../../Design.md)）。先出静态稿 [c2-presence.html](../design/directions/c2-presence.html)（三个方案、对照板、1280 / 375 截图在 `outputs/presence-20261021/`），用户选定方案 1「只留头像」。

## 改动

- `src/contracts/domain.ts`、`src/storage/product-store.ts`：`/api/bots` 的 `activity[botId]` 多带 `current`——这个助手最早的进行中任务（没有则最早的排队任务）的 id、状态、请求、开始时间和当前步骤（仍在运行的步骤，否则最后完成的步骤）。请求数 `running` 的语义不变。
- `web/src/presence.ts`：`presenceOf`（环的状态）、`presenceText`（悬停句子：“{助手} 正在{步骤} / 正在处理 / 排队中”，“「请求前 28 字」· 已用时间 · 另有 N 项任务 · 关掉页面也会继续”）、`useNow`（工作时每秒走一次）。
- `web/src/PresenceTip.tsx`：固定定位的悬停提示（鼠标悬停或键盘聚焦显示；`aria-hidden`，内容另有无障碍出口）。
- `web/src/ChatMessages.tsx`：`Avatar` 加 `presence`（`avatar running` / `avatar queued`）；聊天里每个排队或进行中的任务一行“正在处理 / 排队中 · 等前面的任务完成”+ 这项任务自己的“停止”（请求中“正在停止…”并禁用）。
- `web/src/Header.tsx`：头像带环；悬停提示；`role="status"` 只读第一行，第二行是身份按钮的 `aria-describedby`。
- `web/src/Sidebar.tsx`：每个助手一个 `RailBot`：头像带环，无障碍名称含“正在{步骤}”或“排队中”，悬停提示显示名字 + 当前动作（空闲时名字 + 职责）；左栏不再用原生 `title`。
- `web/src/bot-list.ts`：`botStatus` 只剩“上次任务失败”，且工作中不显示（环代表工作中）。
- `web/src/App.tsx`：删除状态带；头像的 activity 与聊天的停止回调接线。
- `web/src/styles.css`：`.avatar::after` 环、`breathe` 动画、减少动态效果时 `animation:none`（全局 `*` 规则不作用于伪元素）、`.presence-tip`、`.running-task-head`；删除 `.status-band*` 与 `.bot-status.running`。
- 删除 `web/src/StatusBand.tsx`。
- 测试：`tests/presence.test.ts`（顶栏、左栏、提示位置、样式表守卫：环只在执行中动、减少动态效果关、样式表与组件里没有状态带）、`tests/bot-activity.test.ts`（current 的取法、悬停句子）、`tests/chat-timeline.test.ts`（任务行的状态与停止）。
- E2E：`scripts/e2e/e2e-status-band.mjs` 改为 `e2e-presence.mjs`；`e2e.mjs` 的选择器跟着改。

## 可复现验证

```sh
pnpm check
pnpm build
S=$(mktemp -d); mkdir -p "$S/data"
node --import tsx scripts/e2e/seed.mts "$S/data" > "$S/seed.json"
DAILYBOT_DATA_DIR="$S/data" DAILYBOT_PORT=4391 node dist/server/app/server.js &
node scripts/e2e/e2e-ia.mjs outputs/presence-app-20261021
node scripts/e2e/e2e-sweep.mjs "$(cat "$S/seed.json")" outputs/presence-app-20261021
S2=$(mktemp -d)
DAILYBOT_PORT=4392 node --import tsx scripts/e2e/slow-host.mts "$S2" 20000 &
DAILYBOT_E2E_BASE=http://127.0.0.1:4392 node scripts/e2e/e2e-presence.mjs outputs/presence-app-20261021
```

环境变量见 [scripts/e2e/README.md](../../scripts/e2e/README.md)（本次用 `pw-local --project <仓库> module-path / browser-path` 提供 Playwright 1.62 与 Chrome for Testing）。

## 结果（隔离数据目录、模拟模型）

- `pnpm check`：通过（代码规则、typecheck、Test Files  154 passed (154)、Tests  1382 passed (1382)、构建）。
- `e2e-ia.mjs`：3 个宽度全部通过，[ia-e2e.json](../../outputs/presence-app-20261021/ia-e2e.json)——顶栏仍只有菜单与身份，入口清单不变。
- `e2e-sweep.mjs`：24 个状态无横向滚动、无小于 11px 文字、无露出的文件框、无控制台错误，[sweep-20261021.json](../../outputs/presence-app-20261021/sweep-20261021.json)。
- `e2e-presence.mjs`（慢宿主，两条请求同时跑），[presence-e2e-20261021.json](../../outputs/presence-app-20261021/presence-e2e-20261021.json)：1280 / 1920 / 375 三个宽度下，顶栏与左栏头像的 `::after` 动画名为 `breathe`、边框为强调色实线；`role="status"` 读“Daily 正在模拟处理”；左栏按钮名称“打开 Daily 正在模拟处理”；聊天里两行“正在处理 · 停止”；悬停顶栏出现提示“Daily 正在模拟处理 / 「根据今天的项目更新生成晨报…」· 已用 0 秒 · 另有 1 项任务 · 关掉页面也会继续”；停止第二项后只剩一行、环仍在；页面上没有 `.status-band`；无横向滚动、无页面错误。`reducedMotion: 'reduce'` 下动画名为 `none`、环仍是强调色实线。

## 三个问题（AGENTS.md「界面改动」）

看过 [1280](../../outputs/presence-app-20261021/presence-desktop-20261021.png)、[1920](../../outputs/presence-app-20261021/presence-wide-20261021.png)、[375](../../outputs/presence-app-20261021/presence-phone-20261021.png)、[悬停 1280](../../outputs/presence-app-20261021/presence-hover-desktop-20261021.png)、[减少动态效果](../../outputs/presence-app-20261021/presence-reduced-motion-20261021.png)，以及 ia 的三张顶栏图：

1. 有没有两个控件去同一个地方：没有。每项任务只有它自己那行的一个“停止”；顶栏仍只有名字一个入口；悬停提示不可点。
2. 控件名字和它打开的东西是否一致：一致。“停止”停止这项任务（E2E 里停第二项只去掉第二行）；提示说的是“正在做哪一步”，和聊天里那项任务的步骤标签一致。
3. 同一屏有没有两套样式的面板或按钮：没有。停止沿用原有的内联取消按钮样式；步骤标签未动；提示是唯一的深色小块，用的是用户气泡同一个 `--ink`。看图发现的一处：聊天里“正在处理”一行和模拟模型的步骤标签“模拟处理 · 进行中”读起来相近，真实工具的标签（读取资料、读取网页）不会这样，先不改。

## 限制

- 未合入、未发布：等用户看截图后合入 `main`，再决定是否 `pnpm release`。
- 截图来自隔离数据目录与 Faux 模型（步骤标签是“模拟处理”），不是真实对话；Mac 客户端与实体手机未操作；深色模式只有 token 覆盖，未截图。
- 悬停提示的键盘聚焦（`onFocus`）只有单元测试与代码路径，E2E 只验证了鼠标悬停。
- 助手详情身份卡的头像用同一个组件，但本次没有在打开详情时截图。
