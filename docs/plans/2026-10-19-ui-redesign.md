# 对话优先界面改版 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按已确认设计稿把 Web 界面改成对话优先：去掉入门弹窗，把模型状态收敛到三处，左栏改账户菜单，输入区收成一个框，并支持深色。

**Architecture:** 只改 `web/src` 的 React 组件与 CSS，不动后端。新增 `AccountMenu.tsx`（账户按钮、圆点、菜单）与 `theme.ts`（外观偏好）；`ModelStatusNote.tsx` 改为导出状态描述与输入框状态行；欢迎区在 `ChatMessages.tsx` 内重写。颜色先收敛为 CSS 变量，再加深色值。

**Tech Stack:** React 18 + Vite，普通 CSS，Vitest + `renderToStaticMarkup`。

**Spec:** [docs/design/2026-10-19-ui-redesign-design.md](../design/2026-10-19-ui-redesign-design.md)

## Global Constraints

- 文案：连接卡标题“先连接一个模型”，按钮“连接模型”“先用模拟模式看看”；输入框状态行“模拟模式 · 回复不是真实模型”，按钮“连接模型”；交办标记“已交给 {名称}”。
- `mode === ''`（状态未返回）时三处模型提示都不显示。
- 左栏 72px；聊天与输入框最大 760px；宽屏详情默认收起。
- 外观偏好键 `dailybot.theme`，值 `system | light | dark`；读写异常按 `system`。
- 新代码一行一句、不超过 140 字符；不用 `any` / `as unknown as`。
- 每个任务一个提交，Conventional Commits，scope `web`。

## Review Focus

1. 已连接用户刷新页面：状态返回前不能闪出模拟提示 → Task 2、3 测试 `mode: ''` 时不渲染。
2. 归档助手：没有输入框时，模拟状态行也不该单独悬空 → Task 3 中状态行属于输入框，归档时随输入框一起不渲染（App 结构保证，截图核对）。
3. 专业助手的欢迎区不显示连接卡（只在主助手显示）→ Task 2 测试。
4. 模型最近失败但原因不是模型：账户圆点不变红 → Task 3 测试 `outcome.reason` 缺失时无红点。
5. 浏览器禁用本地存储：外观偏好读写抛错时页面照常 → Task 5 测试 `readTheme` 在 `localStorage` 抛错时返回 `system`。

---

### Task 1: 规格、Design.md 与计划（文档）

**Files:** Create `docs/design/2026-10-19-ui-redesign-design.md`、本计划；Modify `Design.md`（“参考与目标”“布局与视觉规则”“入门体验”“模型状态（2026-10-18）”按新规则改写，并链接规格）。

- [ ] 写入并核对链接；提交 `docs: plan the conversation-first UI redesign`。

### Task 2: 首次打开改为聊天内欢迎区

**Files:** Modify `web/src/ChatMessages.tsx`（`Welcome`）、`web/src/App.tsx`；Delete `web/src/Onboarding.tsx`；Modify `web/src/details.css`（删 onboarding 样式）、`web/src/styles.css`；Test `tests/grokbot-ui.test.ts`、`tests/zh-labels.test.ts`、`tests/starters.test.ts`。

**Interfaces:**
- Produces: `ChatMessagesProps` 新增 `mode: string`、`connectCardHidden: boolean`、`onHideConnectCard: () => void`；`onOpenModels` 复用。

- [ ] 测试 `welcome shows the connect card only for the main assistant in simulation`：主助手 + `mode: 'simulation'` 含“先连接一个模型”“连接模型”“先用模拟模式看看”；`mode: 'live'`、`mode: ''`、专业助手、`connectCardHidden: true` 均不含“先连接一个模型”。欢迎标题为“我是 {名称}”。
- [ ] 删除入门弹窗相关测试（`first-launch prompt` 中 onboarding 两条、`describes multi-provider auto-routing in onboarding step 2`、`welcomes in Chinese`），改为上面的测试；运行确认失败。
- [ ] 实现：删 `Onboarding.tsx`、`onboarding` 状态与 `dailybot.onboarding.completed`；`Sidebar` 的 `onOpenGuide` 一并去掉（品牌按钮与“?”在 Task 4 删）。`connectCardHidden` 复用 App 现有 `connectPromptHidden`。
- [ ] `pnpm vitest run tests/grokbot-ui.test.ts tests/zh-labels.test.ts tests/starters.test.ts` 通过；提交 `feat(web): replace the onboarding modal with an in-chat welcome`。

### Task 3: 模型状态收敛（输入框状态行 + 账户状态描述）

**Files:** Modify `web/src/ModelStatusNote.tsx`、`web/src/App.tsx`、`web/src/styles.css`；Test `tests/grokbot-ui.test.ts`、`tests/live-outcome.test.ts`。

**Interfaces:**
- Produces: `export function modelStatus(mode: string, now: Date, outcome?: LiveOutcome): { text: string; tone: 'unknown' | 'simulation' | 'idle' | 'ok' | 'failed' }`（`mode === ''` → `unknown`，文字为空；失败只有带 `reason` 时 tone 为 `failed`，否则 `idle` 且文字“最近一次回复失败（原因见工作记录）· 时间”）；`export function SimulationStrip({ mode, onConnect }: { mode: string; onConnect: () => void })`。
- 删除 `ModelConnectBanner`、`ModelStatusNote` 组件与“Enter 发送 · Shift + Enter 换行”提示。

- [ ] 测试 `simulation strip sits in the composer and cannot be dismissed`：`simulation` 含“模拟模式 · 回复不是真实模型”和“连接模型”，不含“暂时隐藏”；`live` 与 `''` 渲染为空字符串。
- [ ] 改写 `live-outcome.test.ts` 的 composer note 测试为 `modelStatus` 断言：保留原有文案与时间（`23:16`、`10月15日 09:00`），新增 `''` → `unknown`、无 reason 的失败 tone 不是 `failed`。
- [ ] 实现并放置：`SimulationStrip` 渲染在 `form.composer` 内顶部（所以归档时随输入框消失）。
- [ ] 相关测试通过；提交 `feat(web): show model status in the composer strip only`。

### Task 4: 左栏与账户菜单

**Files:** Create `web/src/AccountMenu.tsx`；Modify `web/src/Sidebar.tsx`、`web/src/App.tsx`、`web/src/BotDetails.tsx`（新增 `initialTab?: 'Details' | 'Library' | 'Computer'`）、`web/src/styles.css`；Test `tests/grokbot-ui.test.ts`。

**Interfaces:**
- Consumes: Task 3 `modelStatus`；Task 5 的 `Theme` 类型在本任务先以 `'system' | 'light' | 'dark'` 字面量定义于 `theme.ts`（Task 5 补读写）。
- Produces: `AccountMenu({ status, open, showAll, theme, onToggle, onOpenModels, onOpenDevices, onToggleShowAll, onCycleTheme })`；`Sidebar` 去掉 `liveMode`、`calls`、`onOpenGuide`，改收 `status: ReturnType<typeof modelStatus>` 与上面的菜单回调。

- [ ] 测试 `account button flags simulation and model failures`：`simulation` → 圆点 class `account-dot simulation` 且 aria-label 含“模型未连接”；`failed` → `account-dot failed`；`ok`/`idle`/`unknown` 无圆点。
- [ ] 测试 `account menu lists model status and settings`：`open: true` 含 `role="menu"`、“模型”、状态文字、“在手机上使用”、“显示隐藏与归档的助手”、“外观”；`open: false` 不含 `role="menu"`。
- [ ] 实现：左栏主助手后加分隔线；删除品牌按钮、归档按钮、齿轮、“?”。菜单 Esc 与点外部关闭。“在手机上使用”打开主助手详情并定位“运行设备”。
- [ ] 测试通过；提交 `feat(web): move model and settings into an account menu`。

### Task 5: 顶栏、输入框“+”菜单、工作抽屉、外观与深色

拆两个提交：

**5a 顶栏与输入框** — Modify `web/src/App.tsx`、`web/src/styles.css`；Test `tests/grokbot-ui.test.ts`。
- [ ] 抽出 `export function ComposerMenu({ isMain, onAddFile, onStarters, onDelegate })`（`web/src/ComposerMenu.tsx`）；测试主助手有“添加资料”“常用任务”“交给助手”，专业助手无“交给助手”。
- [ ] 顶栏右侧只留“工作”（打开抽屉，抽屉内 `成果 | 工作记录` 两个页签，复用 `ResultsPanel` 与 `TaskPanel`）与“详情”；删除顶栏编辑按钮；`detailsOpen` 初值 `false`。交办标记改为居中一行“已交给 ● 名称”（`DelegationCard` 头部），测试断言“已交给 资料助手”。
- [ ] 提交 `feat(web): simplify the header and composer`。

**5b 颜色变量与深色** — Create `web/src/theme.ts`；Modify 三个 CSS 文件、`web/src/main.tsx`；Test `tests/theme.test.ts`。
- [ ] `readTheme(): Theme`、`saveTheme(theme: Theme): void`、`applyTheme(theme: Theme): void`（设置 `document.documentElement.dataset.theme`，`system` 时删除该属性）；测试读写往返、非法值与抛错返回 `system`。
- [ ] CSS：在 `:root` 定义 `--bg --surface --surface-2 --surface-3 --line --text --text-2 --text-3 --accent --accent-strong --accent-soft --warn --warn-soft --danger --danger-soft --bubble --bubble-user --bubble-user-text --shadow`，把硬编码颜色映射到变量（Bot 颜色与白色头像笔画除外）；`@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {…} }` 与 `:root[data-theme="dark"] {…}` 给出深色值（取设计稿 ChatDark 的色值）。
- [ ] 提交 `feat(web): add dark appearance`。

### Task 6: 验收

- [ ] 临时数据目录启动 `pnpm dev`（4318）与 Vite，截 1280×800 / 390×844 浅色与深色、首次打开、账户菜单，存 `outputs/ui-redesign/`，加入 `.gitignore` 白名单。
- [ ] 写 `docs/operations/ui-redesign-acceptance.md`，更新 ROADMAP 状态与 `changes/` 当日页、`docs/operations/lessons-learned.md`。
- [ ] `pnpm check` 通过；独立只读审阅；提交 `docs: record the UI redesign acceptance`。
