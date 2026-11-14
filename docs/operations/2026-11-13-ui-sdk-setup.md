# ui-sdk 安装验收

本文保留初次安装阶段证据；后续控件实现和独立合入判定见[工作区整理记录](2026-11-14-worktree-reconciliation.md)。

日期：2026-11-13。范围仅为依赖、默认样式、开发代理文档及技能安装；没有新增页面或组件。
当前目录已有 React 19.1.1 / Vite 应用，不是空目录，也不是 Next.js；保持既有宿主和构建框架，未运行 create-next-app。

## 本地改动

- pnpm 精确锁定 `@ui-sdk/react` 和 `@ui-sdk/core` 为 `0.1.0-beta.1`。
- React / React DOM 保持 19.1.1；`@types/react` 升至 19.2.10，满足 ui-sdk 的类型 peer dependency。
- `web/src/main.tsx` 第一条导入为 `@ui-sdk/core/web.css`，早于 App 的传递样式和自己的 CSS；全局声明 `@layer ui-sdk;`。
  `pnpm tokens` 同步桌面 token 副本，没有更改设计 token 值。
- `AGENTS.md` 增加先读 ui-sdk skill / 已安装 llms.txt、新组件按标题检索 core.md 并读 rendering.md 的约定。
- `npx --yes skills add vercel-labs/ui --skill ui-sdk --agent pi --yes` 退出 0；技能安装在 `.agents/skills/ui-sdk`。
  该目录沿用已有 ignore 规则，`skills-lock.json` 记录来源；`npx skills list --agent pi --json` 确认项目级 Pi 技能。
- 新增 eager styles 断言先在未接线入口失败（退出 1），接线后通过。

## 验证范围

共享工作区存在原有 ROADMAP 冲突，并在本轮期间出现其他代理的导航及运行时改动；未还原、暂存或修改它们。
共享工作区构建退出 0，但当时全量 typecheck 退出 2、navigation 测试有 4 项失败，均指向并行改动删除的面板 / Sidebar 参数。
因此将本轮明确路径的补丁单独应用到提交 `5ed4ded9` 的临时 clone，验证本轮增量而非并行工作最终集成：

| 命令 | 退出码 / 结果 |
| --- | --- |
| `pnpm install --frozen-lockfile` | 0 |
| `pnpm typecheck` | 0 |
| `pnpm exec vitest run tests/eager-styles.test.ts tests/design-tokens.test.ts tests/navigation.test.ts` | 0，36 项 |
| `pnpm build` | 0 |
| `TMPDIR=/tmp pnpm check` | 0，303 文件、3379 项测试及 Web / 桌面构建 |
| `pnpm e2e e2e-ia.mjs e2e-sweep.mjs --keep` | 0，两个场景均退出 0；独立 Faux 数据与端口 4473 |

本机临时凭证（未提交完整运行数据）：

- `/tmp/dailybot-ui-sdk-isolated-check.log`
- `/tmp/dailybot-ui-sdk-e2e.log`
- IA：`/tmp/dailybot-e2e-MIcUZ6/out/`
- sweep：`/tmp/dailybot-e2e-s2WZJX/out/`

本人查看 `sweep-chat-{desktop,wide,phone}.png` 的 1280 / 1920 / 375 整屏。
三问：未新增重复入口；既有控件名称与打开内容由 IA 验证一致；未见新增第二套面板或按钮风格。
本次未构建 ui-sdk 业务组件，截图仅证明既有聊天在引入默认样式后的渲染，不替代后续新组件交互验收。
未做同状态前后像素对照或独立只读审阅，不标记为合入前完整视觉验收。

安装时首次 `pnpm add` 因旧 node_modules 指向另一用户的 store 而失败；以当前用户运行冻结安装重建依赖后成功。
没有更改全局 pnpm 配置、模型设置、用户数据或运行中的正式应用。改动仅本地保存，未提交、推送或发布。
