# Issue #7 第一步 · 成果入口与版本关系（2026-10-18）

来源：[issue #7](https://github.com/lighters/Dailybot/issues/7)。本步只做“成果可找回、有版本关系、能在指定版本上继续修改”；导出格式与跨用户访问控制留到后续。

## 改动

| 部分 | 内容 |
|---|---|
| 合同（`src/contracts/deliverable.ts`） | 成果判定与标题启发式从前端移到共享合同（前端复用）；`Deliverable { id, botId, taskId, title, version, rootId, previousId?, createdAt }`，`id = dlv:<taskId>`（由任务推导，可重建）。 |
| 服务（`src/tasks/deliverables.ts`） | 任务成功结束且回复像成果时写入记录（跳过计划确认、摘要、交办子任务）；带 `revisionOf` 的任务生成下一版（`previousId`、同一 `rootId`）；`versions()` 按版本与时间排序；`forBot()`、`list(q)`（最新 50 条、按标题搜索）；宿主启动时 `backfill()` 为历史任务补记录（id 固定，幂等）。 |
| 准入（`src/tasks/service.ts`） | `options.revisionOf`：成果必须存在且属于本助手，否则 404；任务记录 `revisionOf`，并把上一版的请求与回复作为 `sourceContext`（`materials: 'latest'`）交给模型；与绑定计划不同，聊天历史保留。 |
| HTTP | `GET /api/deliverables?q=`（跨助手，含助手名）、`GET /api/deliverables/:id`（含版本链）；`/details` 返回该助手全部成果；`messages` 接受 `revisionOf`。 |
| 界面 | 顶栏新增“成果”：右侧面板列出全部成果（标题、助手、版本、时间），可搜索（服务端 + 本地过滤），点击切到对应助手并定位到那条消息。成果卡显示“第 N 版”和“继续修改”；点击后输入框上方出现“继续修改成果《…》第 N 版：回复会成为第 N+1 版 [取消]”，发送后清除。Faux 模式下重做的回复会带上上一版正文。 |

兼容：新增记录 kind `deliverable`，由任务推导、可重建；无数据库结构变化；旧任务在启动时补记录。回滚：检出上一提交即可，记录无害。

## 验证

| 检查 | 结果 |
|---|---|
| 单元（先写失败测试，`tests/deliverables.test.ts`） | 结构化回复 → 第 1 版、短回复与计划确认不生成；继续修改 → `revisionOf`、`sourceContext` 带上一版正文、结束后第 2 版（`previousId`/`rootId`）、版本链 [1,2]；别的助手或不存在的成果 → 报错；启动补记录 + HTTP 列表/搜索/单条/带 `revisionOf` 发送；成果卡“第 2 版”“继续修改”、面板搜索。 |
| 全量 | `pnpm check --base 822a843` 通过（718 项测试） |
| 独立审阅 | 另一个代理只读审阅：要求修改 → 已处理：失败断言、`/details` 改用不设上限的按助手列表（原来被 50 条上限截断）、面板搜索透传到服务端、版本并列时按时间排序、`revisionOf` 用 `text()` 校验、注释说明“继续修改保留聊天历史”的差异。接受并记录：交办子任务不带 `sourceContext`、专业助手的结果只记在主助手名下；列表未按用户过滤（单用户阶段）；启动补记录为同步遍历。 |
| 端到端（Faux，临时数据目录，真实 Chromium） | 见 [results-e2e-20261018.json](../../outputs/results-e2e-20261018.json)：面板列出两个助手的成果；点击切换助手并聚焦那条消息；“继续修改”出现芯片；发送后任务 `revisionOf` 与 `sourceContext` 指向第 1 版，回复成为第 2 版（`previousId` 存在），成果卡显示“第 2 版”；芯片清除；搜索无结果提示；375px 无横向滚动。截图：[面板](../../outputs/results-panel-desktop-20261018.png)、[第 2 版](../../outputs/results-revision-desktop-20261018.png)、[手机](../../outputs/results-panel-mobile-20261018.png)。 |

## 限制

- 成果仍以回复文本为准，没有独立编辑与“关键变化比较”；只有 Markdown 下载，没有其他导出格式。
- 交办给专业助手的工作不会带上“继续修改”的上一版；专业助手回复不单独建档。
- 全程 Faux；真实模型下“以上一版为基准重做”的质量未验收。
- 列表最多返回最新 50 条，更早的靠搜索；没有按助手/时间筛选器。

## 真实模型小型验证（2026-10-19 00:16，本机正式服务，`体验审计助手 1017`）

记录：[results-live-20261019.json](../../outputs/results-live-20261019.json)。对该助手已有的成果《项目晨报》（10 月 18 日的第 1 版，由启动补记录建档）发送“继续修改”消息（期限改为 10 月 24 日、年份仍待核、其余保持上一版）：MiniMax-M2.7-highspeed 1 次成功、无降级；任务 `revisionOf` 与 `sourceContext` 指向第 1 版；回复是完整晨报，期限改为“10月24日”，仍保留“待核”；版本链为 [1, 2]，第 2 版指向新任务。共用 1 次真实请求（4/100）。未验证：删除/比较版本。

