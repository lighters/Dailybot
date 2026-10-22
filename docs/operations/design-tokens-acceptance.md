# 设计系统与 token 单一来源 验收 · 2026-10-21

状态：分支 `claude/optimistic-mendel-5f43a9`，PR 待用户审阅后合入 `main`；未发布，不改模型与预算设置。

## 起因与决定

用户在方向 C 落地后要求界面“更 Apple”（对照 Apple Human Interface Guidelines for macOS / iOS），并要求先出设计稿和 token、再逐步落到代码。按 AGENTS.md「界面改动」的顺序：先[审计现状](../research/2026-10-21-design-tokens-audit.md)（三套漂移的 token 值、19 种字号、27 种圆角、13 种阴影、7 种主按钮……），再用 Artifact 的 Design System 类型做 [Dailybot 设计系统](https://claude.ai/artifact/FaErZsofzc6EPbvd8nXGeT)（源文件 [docs/design/design-system/project/](../design/design-system/project/README.md)：颜色浅 / 深、字号 12 / 13 / 14 / 16 / 20 / 28、4 的倍数间距、圆角、阴影三级、动效时长，按钮三级、圆按钮、开关、分段、卡片与行、面板、弹窗与表单、提示条、空态、图标的规范与 HIG 对照，合成内容），链接写进 Design.md「参考与目标」。本次只交设计系统与 token 统一；各组件的视觉调整分成独立 PR，每个先出对比稿。

## 改动

- `web/src/styles.css`：顶部 token 块成为唯一来源——原有 23 个颜色 token 不变，新增 `--on-accent`、字号 `--font-caption … --font-display` 与行高 `--leading-*`、间距 `--space-1 … --space-8`、圆角 `--radius-xs … --radius-circle`、阴影 `--shadow-card / pop / modal`、时长 `--duration-fast / base / slow / breathe`、控件尺寸 `--control-s / m / l`；文件中段的第二个 `:root`（`--ease-out`、`--shadow-pop`）并入顶部；块尾加 `tokens:end` 标记。顶栏、左栏、消息气泡、输入框、账户与输入框菜单、弹窗、设置（卡片、行、按钮、关闭）、开关、分段、消息工具条、聊天里的卡（提议、提问、成果）引用这些 token；值与原字面值相同。
- `web/src/details.css`、`web/src/pairing.css`：面板顶栏、圆按钮、身份卡、分组、卡片与行、资料操作、命令卡、配对卡引用 token；`color:white` 改为 `var(--on-accent)`。
- `desktop/ui/`：`tokens.css` 由 `pnpm tokens`（`scripts/sync-tokens.ts`）从 `styles.css` 的 token 块原样生成；`index.html`、`settings.html`、`update.html` 改为 `<link>` 它，页面自己不再声明颜色、字号与 `color-scheme`，深色跟随系统；焦点圈与网页一致（`accent`，offset 3）。
- `tests/design-tokens.test.ts`（9 项）：系统深色与固定深色的值相等；每个深色 token 都有浅色值；三份网页样式表只在 token 块里声明自定义属性，用到的每个 `var(--…)` 都有定义；`desktop/ui/tokens.css` 等于生成结果；三个本地页面链接它且没有十六进制颜色、自定义属性或 `color-scheme`；设计系统 `tokens.json` 的颜色（两种主题）、间距、圆角、阴影、时长、控件、布局与字号样式都与样式表相等。
- `scripts/e2e/shots-tokens.mjs`：隔离宿主上的聊天 / 助手详情 / 设置在 1280 / 1920 / 375 的浅色与深色截图，以及三个本地页面的浅色与深色截图，用于改前改后比对。
- 文档：Design.md「参考与目标」与视觉规则表（旧的 `#ededed` / `#292b2e` / `#168a83` 改为 token）、ROADMAP 与 backlog、runbook「设计 token」、`scripts/e2e/README.md`、lessons-learned、本记录。

## 可复现验证

```sh
pnpm tokens && git diff --exit-code desktop/ui/tokens.css   # 副本已是最新
pnpm check
pnpm build
S=$(mktemp -d); mkdir -p "$S/data"
node --import tsx scripts/e2e/seed.mts "$S/data" > "$S/seed.json"
DAILYBOT_DATA_DIR="$S/data" DAILYBOT_PORT=4391 node dist/server/app/server.js &
node scripts/e2e/e2e-ia.mjs outputs/design-tokens-20261021
node scripts/e2e/e2e-sweep.mjs "$(cat "$S/seed.json")" outputs/design-tokens-20261021
node scripts/e2e/shots-tokens.mjs outputs/design-tokens-20261021
```

环境变量见 [scripts/e2e/README.md](../../scripts/e2e/README.md)（本次用 `pw-local --project <仓库> module-path / browser-path` 提供 Playwright 1.62 与 Chrome for Testing）。改前的截图在改动前的构建上用同一脚本生成，`compare -metric AE 前 后 diff.png` 比对。

## 结果（隔离数据目录、模拟模型）

- `pnpm check`：通过（代码规则、typecheck、Test Files 157 passed (157)、Tests 1419 passed (1419)、构建）。
- `e2e-ia.mjs`：1280 / 1920 / 375 全部通过，[ia-e2e.json](../../outputs/design-tokens-20261021/ia-e2e.json) 的 `failures` 为空；顶栏仍只有菜单与身份。
- `e2e-sweep.mjs`：24 个状态无横向滚动、无小于 11px 的文字、无露出的文件框、无控制台错误，[sweep-20261021.json](../../outputs/design-tokens-20261021/sweep-20261021.json)。
- 改前改后逐像素比对（[tokens-shots.json](../../outputs/design-tokens-20261021/tokens-shots.json)）：设置（1280 / 375，浅 / 深）与手机的助手详情 0 像素差；聊天与 1280 助手详情 71 – 108 像素差，diff 图只亮在“你 13:24”的时间标签上（两次种子的时间不同）；三个本地页面浅色差 1.2k – 4k 像素（主文字、分割线、强调色、底色换成网页的值，标题统一为 20px），深色差 16 万像素（原来没有深色模式）。
- 设计系统页面：封面、手册、Colors / Typography / Spacing / Corner radius / Shadows / Timing / Control / Layout 分区与 Components 预览都能打开（第 3 版，加了只声明命名空间的 `bundle.js` 后静态预览才运行）。

## 三个问题（AGENTS.md「界面改动」）

看过 [1280 聊天](../../outputs/design-tokens-20261021/app-chat-desktop-light.png)、[1920 聊天](../../outputs/design-tokens-20261021/app-chat-wide-light.png)、[375 聊天](../../outputs/design-tokens-20261021/app-chat-phone-light.png)、[1280 深色助手详情](../../outputs/design-tokens-20261021/app-assistant-desktop-dark.png)、[1280 设置](../../outputs/design-tokens-20261021/app-settings-desktop-light.png)，以及本地页面 [启动](../../outputs/design-tokens-20261021/shell-index-light.png)、[更新设置（深色）](../../outputs/design-tokens-20261021/shell-settings-dark.png)、[更新](../../outputs/design-tokens-20261021/shell-update-light.png)：

1. 有没有两个控件去同一个地方：没有。本次不增减任何控件，顶栏只有身份，左栏只有一个“成果”；`e2e-ia` 在三个宽度核对了入口清单。
2. 控件名字和它打开的东西是否一致：一致，未动；`e2e-ia` 同上。
3. 同一屏有没有两套样式的面板或按钮：网页端与改前逐像素相同，没有新增的不一致；看图确认了审计里已有的几处（失败卡的“重新发送”是琥珀填充 + 白字，和旁边的次按钮是两套；助手详情顶部的圆按钮带边框而设置的关闭不带；聊天里的卡 12px 圆角而面板卡片 16px），都写进了设计系统各组件的「现状 → 目标」，按组件开 PR 处理。本地三个页面原来标题 18 / 20px、底色 `#fbfbfb` / `#ffffff` 两套，现在用同一组 token，标题统一为 20px，按钮仍是胶囊。

## 限制

- 网页端只给入口清单上的核心组件接了 token（值不变）；89 处 11px、14 处 15px、方角按钮、弹窗圆角与内边距、`.error-banner` 的颜色组等仍是字面值，清单在设计系统 README「落地状态」里，逐组件 PR 处理。
- 本地页面的截图来自 Chromium 直接打开文件，不是 Tauri 的 WKWebView；深色依赖 WKWebView 跟随系统外观，本次没有构建 Mac 客户端验证。
- 设计系统的组件预览是按目标规范手写的静态示例，不是从应用代码渲染；Artifact 默认私有，分享前别人打不开链接。
- 没有另一个代理或人工的只读审阅（AGENTS.md「界面改动」合入前要求）；合入前请按入口清单与上面三个问题审一遍。
- 未合入 `main`、未发布。

## 第二步：配色 B「薄荷」与头像色（2026-10-21 夜）

### 起因与决定

用户看过设计系统后反馈“整体配色有些暗，系统显得暗沉，明度更高一些，更有活力更活泼，色彩饱和度更高一些”，随后补充“Bot 的头像也更活力一些”。配色是用户保留的决定，所以先做一页对比稿 [palette.html](../design/directions/palette.html)：现状与 A 清透（同色相提亮）、B 薄荷（亮薄荷配深色字）、C 活力蓝（换色相），浅色与深色，页面自己算 WCAG 对比度；截成对照板（[聊天](../../outputs/palette-20261021/board-chat.png)、[色板与控件](../../outputs/palette-20261021/board-controls.png)）发给用户，用户选定 B。

### 改动

- `web/src/styles.css` token 块换成 B 的值（两种主题）；新增 `--on-ink`（深色提示与头像上的白字）和 `--accent-strong`（白底上 3:1 的深一度薄荷）；`--on-accent` 改为深绿，`--ink` 只剩悬停提示的填充。规则改指向：用户气泡、发送按钮、`.primary`、`.settings-button.primary`、`.auth-link` 用 `accent` + `on-accent`；头像环、开关轨道、未读点与运行点、焦点圈、选中描边、版本对比的新增标记用 `accent-strong`；链接、文字按钮、流式指示用 `accent-text`；失败卡的“重新发送”改为 `warn-soft` + `warn-text`（亮琥珀上放白字只有 2:1）；两处旧强调色 `#168a83` 的焦点圈改为 token。
- 助手头像：`src/bots/colors.ts` 给新助手六种饱和色（橙 `#ee6a1f`、绿 `#18a35a`、紫 `#8b5cf6`、蓝 `#2f7df6`、玫红 `#e8457f`、青蓝 `#0e9fb5`，白色 spark 在上面 ≥ 3:1），模板取其中两种；已有助手的记录不动，`web/src/avatar-color.ts` 把旧的四种色画成同类新色（`tests/avatar-color.test.ts`）。
- `desktop/ui/tokens.css` 重新生成；三个页面的焦点圈用 `accent-strong`，更新步骤的 ✓ 用 `accent-text`。
- 设计系统（第 4 版）：tokens.json、README 的颜色规则与对比度表、头像色说明、RoundButton 与 Switch 的说明、各预览里的环 / 开关 / 焦点圈 / 发送按钮。Design.md 的视觉规则表与头像规则、方向稿索引同步。

### 可复现验证

同上一节的命令，输出目录换成 `outputs/palette-app-20261021`。

### 结果

- `pnpm check`：通过（代码规则、typecheck、Test Files 158、Tests 1422 passed、构建）。第一轮里 5 个 SIGKILL 恢复演练（`computer-recovery`、`recovery.e2e`、`work-recovery`）超时，是因为同时在跑浏览器取证争抢 CPU；三个文件单独重跑、以及空闲机器上的整轮都通过，与本次改动无关。
- `e2e-ia.mjs`：1280 / 1920 / 375 全部通过，[ia-e2e.json](../../outputs/palette-app-20261021/ia-e2e.json) 的 `failures` 为空。
- `e2e-sweep.mjs`：24 个状态无横向滚动、无小于 11px 的文字、无露出的文件框、无控制台错误，[sweep-20261021.json](../../outputs/palette-app-20261021/sweep-20261021.json)。
- `shots-tokens.mjs`：19 张截图，[tokens-shots.json](../../outputs/palette-app-20261021/tokens-shots.json)；三个本地页面的 `pageerror` 仍是浏览器里没有 `window.__TAURI__`。
- 设计系统第 4 版在页面上看过：封面换成薄荷与深绿的色块，Colors 分区与各预览随 token 更新。

### 三个问题

看过 [1280 聊天](../../outputs/palette-app-20261021/app-chat-desktop-light.png)、[1920 聊天](../../outputs/palette-app-20261021/app-chat-wide-light.png)、[375 聊天](../../outputs/palette-app-20261021/app-chat-phone-light.png)、[1280 深色助手详情](../../outputs/palette-app-20261021/app-assistant-desktop-dark.png)、[1280 设置](../../outputs/palette-app-20261021/app-settings-desktop-light.png)，以及本地页面 [更新设置](../../outputs/palette-app-20261021/shell-settings-light.png)、[启动（深色）](../../outputs/palette-app-20261021/shell-index-dark.png)：

1. 有没有两个控件去同一个地方：没有。配色不增减控件；`e2e-ia` 三个宽度核对了入口清单。
2. 控件名字和它打开的东西是否一致：一致，未动。
3. 同一屏有没有两套样式的面板或按钮：新配色没有带来新的不一致——薄荷气泡与薄荷发送按钮是同一组 token；发送按钮在输入框为空时是灰色、有内容时是薄荷，这是状态不是两套样式；四个助手头像（橙、绿、紫、蓝）和薄荷的工作环、未读点能分开。看图仍能看到上一节记过的那处：失败卡里的“重新发送”（琥珀边框 + 琥珀字）和旁边两个灰边次按钮是两种边框，留给按钮 PR 统一成小号主 / 次按钮。深色里面板卡片与页面底色的层次比改前清楚（`surface` 比 `bg` 深一级）。

### 限制

- 对比稿里的“现状”列保留改前的值，是历史记录；`docs/design/directions/c-profile.html`、`c2-presence.html` 等更早的方向稿仍用旧颜色，不回头改。
- 桌面壳截图仍来自 Chromium 打开文件，未构建 Tauri 客户端。
- 已有助手的头像色是读取时映射，不是迁移；改回只需删掉对照表。

## 2026-10-22 · 聊天与共用文字统一到 12px

### 改动

- `web/src/styles.css` 里聊天元信息、任务结果、回执、提议与提问卡、快照、附件、成果等 57 条规则从 11px 改为 `--font-caption`（12px）；合入 main 后补上新加的步骤耗时 `.step-duration`。配对页 `pairing.css` 是独立组件，按 Design.md 逐组件迁移，本次不动。

### 结果

- `pnpm check`：通过（Tests 1728 passed）。
- `e2e-ia.mjs`：1280 / 1920 / 375 通过，[ia-e2e.json](../../outputs/chat-12px-20261022/ia-e2e.json) 的 `failures` 为空。
- `e2e-sweep.mjs`：无横向滚动、`smallText` 为空、无露出的文件框、无控制台错误，[sweep-20261021.json](../../outputs/chat-12px-20261022/sweep-20261021.json)。
- 改前改后对照：[1280 聊天](../../outputs/chat-12px-20261022/chat-12px-sweep-chat-desktop-before-after.png)、[375 聊天](../../outputs/chat-12px-20261022/chat-12px-sweep-chat-phone-before-after.png)。

### 三个问题

看过合入 main 后的 [1280 聊天](../../outputs/chat-12px-20261022/merged-chat-1280.png)、[375 聊天](../../outputs/chat-12px-20261022/merged-chat-375.png)、[1920 聊天与成果面板](../../outputs/chat-12px-20261022/merged-results-1920.png)：

1. 有没有两个控件去同一个地方：没有。只改字号，不增减控件。
2. 控件名字和它打开的东西是否一致：一致，未动。
3. 同一屏有没有两套样式的面板或按钮：没有新增。时间、交办行、失败卡说明和按钮文字都是 12px，375 宽度下失败卡的三个按钮仍在一行。
