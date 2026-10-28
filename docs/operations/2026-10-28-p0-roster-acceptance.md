# P0 Bot roster 责任状态验收

日期：2026-10-28。分支：`feat/persistent-agent-p0`。基线：`origin/main` / `4bb5bd2a`。
范围仅限 roster/sidebar/presence、相关静态测试与规模 E2E；不包含 BotDetails 的持续责任摘要。

## 合同与投影

复用 `/api/bots` 的 `activity.running/current/lastFailed`、`unseen`，以及 App 已加载的 `/api/pending`。
App 只向 Sidebar 传入已有 pending 数组，不增加请求、持久字段、状态源、刷新循环或后端任务账本。
现有 SSE 的 task/step/proposal/question/command/notification 事件继续刷新同一组事实。

- 收起列表保留头像环和状态点；展开列表与手机抽屉在原 Bot 按钮内显示名字、短状态、待处理和未读结果计数。
- 进行中显示“正在{当前动作}”，没有步骤时“正在处理”；排队显示“排队中”。工作优先于历史失败。
- 空闲最近失败显示“上次任务失败”；有待处理但没有当前工作/失败时显示“等你处理”；其他空闲显示主助手/专业助手身份，不将空闲解释为成功。
- 待处理与未读结果分别计数，可与当前工作或失败同时呈现。没有通用阻塞事实时不推断“已阻塞”。
- Bot 的待处理只统计没有 groupId 的原聊天卡片。群卡保留在原群聊；交办命令依照后端 PendingItem 的聊天归属计数，不再算给专业 Bot。
- 原 Bot 按钮仍打开原聊天，状态文字没有按钮、链接或额外面板；处理卡片仍用现有“待处理”入口和原聊天。
- 读屏名称包含消歧后的完整名称、当前动作/失败/等待处理、主/专业身份、完整职责、任务数、待处理数和未查看计划结果数。状态文字 aria-hidden，避免重复朗读；不在按钮名中增加每秒变化的耗时。
- 同名编号、搜索规则、排序与隐藏/归档规则复用原实现；长动作省略，完整动作仍在可访问名称与悬停中。

## 测试与浏览器证据

先增加失败测试，再修改实现：`tests/presence.test.ts` 初次为 6 失败 / 7 通过。
失败复现了展开列表缺少动作/失败/待处理文字、读屏缺少职责与计数；实现后定向 50 项通过。

最终验证：

| 检查 | 结果 |
| --- | --- |
| `pnpm exec vitest run tests/presence.test.ts tests/bot-activity.test.ts tests/navigation.test.ts` | 3 文件 / 50 项通过 |
| `pnpm exec vitest run tests/notification-ui.test.ts tests/presence.test.ts` | 2 文件 / 28 项通过；通知测试同步要求完整身份与职责 |
| `pnpm check --base origin/main` | 全部通过：代码规则、typecheck、262 文件 / 2,973 项测试、Web 与桌面构建 |
| `pnpm e2e e2e-assistant-scale.mjs --keep` | 1/10/30 × 1280/1920/375 × 浅深色，18 组全部通过，0 模型请求 |
| `pnpm e2e e2e-presence.mjs --keep` | 1280/1920/375 工作动作、头像环、读屏一致性、停止、减少动态效果通过；Faux 隔离宿主 |
| `pnpm e2e e2e-ia.mjs --keep` | 三宽度入口清单核对通过，failures 为空 |
| `pnpm e2e e2e-sweep.mjs --keep` | 桌面/375 主要界面、溢出、字号、控制台检查通过 |
| `pnpm check --style-only --base origin/main`、`git diff --check` | 最后脚本修正后通过 |

四项 E2E 通过统一 runner 运行，环境使用现有 pw-local Chromium 与独立端口 4493/4494。
第一轮四脚本联合命令中，规模、IA、sweep 已通过，presence 因手机遮罩中心被抽屉挡住而超时。
脚本随后改用已有 Escape 关闭抽屉，并在截图前等待抽屉左边缘到位；presence 单独重跑退出码 0。
没有放宽产品断言或拦截产品 HTTP 成功响应。

浏览器仅使用合成数据、隔离数据目录与临时端口，不读取正式数据或真实模型连接。
规模脚本通过真实产品服务同步种下失败任务/待确认卡片，确认 0 模型请求；卡片撤销后通过现有 SSE 清除计数。
工作中状态由现有慢速 Faux 宿主驱动，不作为真实模型成功证据。

截图、JSON 和完整检查日志保存在本机 `/tmp/dailybot-p0-roster-20261028/`，分为 `scale/`、`presence/`、`ia/`、`sweep/`。
它们未加入 Git，遵守本轮文件分工，不改 `.gitignore` 或提交运行数据。临时证据目录清理后可按上述脚本重建。

## 整屏查看与入口核对

本人已读取并查看 `scale/10-{desktop,wide,phone}-light-navigation.png`、
`scale/30-phone-dark-list-end.png`，以及三个宽度的 `presence/presence-roster-*-20261021.png`。
手机的最终工作中截图确认抽屉完整展开，不使用第一轮动画中途截图作视觉验收。

1. 有没有两个控件去同一个地方：没有增加重复入口。每个 Bot 仍只有原聊天按钮，短状态与计数都是文字；“待处理”仍只在原面板索引卡片。
2. 控件名字和打开的东西是否一致：一致。消歧后的 Bot 名对应 botId 的原聊天；键盘选择同名助手和末位助手均核对正确聊天。
3. 同一屏有没有两套样式的面板或按钮：没有。沿用原助手行、头像、面板及按钮，只补充同一行内的辅助文字和已有 token 颜色。

1280/1920 的当前动作与失败清晰可见；375 长名完整换行、状态/计数没有横溢出，30 Bot 可独立滚动到末位，底部原入口仍可用。
收起栏沿用原头像与点；展开行辅助字使用现有 `--font-footnote`，不引入新字体或样式体系。

本工作树只交付 P0 分支提交。遵照文件分工，不修改共享 ROADMAP、Design、runbook 或 BotDetails；本记录承载 P0 的实现说明和验收范围，交给协调者统一更新共享说明。
独立界面只读审阅须由协调者在合入前安排；本轮不合入、不推送、不发布客户端。

## 限制

这轮是现有事实的前端投影与合成浏览器验收，不证明真实业务执行、真实模型质量、实体手机、跨网络访问或宿主离线持续运行。
没有新增通用阻塞原因字段，无法从 activity 推断权限缺失或预算等待的具体原因；详情仍回原聊天查看。
