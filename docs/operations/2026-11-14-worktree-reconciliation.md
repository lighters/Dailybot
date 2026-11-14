# 共享工作区改动整理与合入判定

日期2026-11-14，Owner授权主控判断合并或清理。原主工作区HEAD为 `5ed4ded9`，
分支 `feat/remove-simulation-onboarding`，185项Git状态、198个变更/未跟踪文件，ROADMAP索引冲突。

## 保留与拆分

- 原有PRD/路线图：保留当前文件内容（本身已无冲突标记），单独提交 `584c0c9c`，PR #125 已合入。
  六条业务主线及权限门槛不丢失；PR #116首个签名发行的既有验收说明也已合入，避免旧“待发布”状态。
- ui-sdk安装和设置统一：从先前已验证的干净基线快照提取，而非整包搬运共享diff；
  不含删除左栏、取消默认模拟、自动发送和企业授权改动。本分支保留当前导航与生产模型策略。
- 导航删除：完整本地提交 `6d6fb29d` 保留于 `feat/remove-rail-panels`，不混入本次合入。
  主工作区搬运不完整，遗留goal-refresh测试及旧入口文案，不能为清空工作区直接删测试求绿。
- 默认关闭模拟与连接后自动发送：冻结副本隔离保留。独立只读agy发现授权失败清空输入、
  陈旧自动发送闭包/会话身份、旧模拟任务恢复清空conversationId和恢复验证缺口，禁止整包合入。

## 验证

原冻结副本 `pnpm typecheck` 通过；完整 `pnpm test` 为299文件，298通过/1失败，
3343用例通过/5失败，失败集中于 `tests/goal-refresh.test.ts`。没有删断言或放宽门禁。

提取的ui-sdk分支重新执行 `TMPDIR=/tmp pnpm check --base 5ed4ded9`：
304文件/3382测试、类型检查和server/Web/desktop构建全部通过。
`pnpm e2e e2e-ui-sdk-settings.mjs e2e-ia.mjs e2e-sweep.mjs --keep` 全部退出0，独立端口4491。
本人再看通用页1280/1920/375整屏：无新增重复入口、名称与去处一致、无同屏两套面板或按钮。
既有[独立代码/视觉审阅](../../outputs/ui-sdk-settings-20261113/review.md)无阻断；本次未变更其已审控件逻辑。
本次验证路径：`/tmp/dailybot-e2e-twoaOv`、`/tmp/dailybot-e2e-bKwb7z`、`/tmp/dailybot-e2e-Giu7jH`。

## 恢复位置与隐私

全部原文件、二进制补丁、原索引、ROADMAP三个冲突stage和逐文件SHA-256保存在
`/Users/example/Projects/Dailybot-reconcile-20261114/backup/`（本机私有，不提交）。
完整未通过副本保存在同目录的 `pending/`，分支 `hold/combined-onboarding-20261114`；
修复工作可在那里继续，不影响主工作区。
未读取/提交 `.claude/settings.local.json`，本地Agent配置与历史工作树保留并仅在Git本地排除。
没有清空已有stash、删除分支、覆盖运行数据或更改模型账号/预算；没有生产发布或本机安装。
