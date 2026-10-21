# Dailybot 每日助理 UI/UX 审阅与改进设计

日期：2026-10-16 · 状态：部分实施（2026-10-17 完成 P0-1、P0-2、P0-3，见 [聊天体验验收](../operations/chat-ergonomics-acceptance.md) 与 [步骤时间线验收](../operations/steps-timeline-acceptance.md)；P0-2 的入参与证据摘要需要后端合同，未做）· 基线：`b7349e7` · 关联：[Design.md](../../Design.md)、[ROADMAP.md](../../ROADMAP.md)

## 1. 背景与审阅目标

Dailybot 的产品定位是**“基于 Pi Durable 的个人每日工作助手”**，以 Grok Bot 的按需创建、持续交办和成果回传体验为参考。完成 M1（真实工作底座）后，前端已具备三栏布局、SSE 事件驱动刷新、流式文本推送（`event: delta`）、提案确认卡片（`ProposalCard`）与工具步骤列表（`TaskSteps`）。

本次审阅对照 [Design.md](../../Design.md) 规范与 `web/src/` 现有实现，从**用户每日高频办公与助理协作**的视角梳理当前 UI/UX 的不足，并给出分阶段（P0 纯前端速赢、P1 结合 M2/M3 协议升级）的改进方案，供后续迭代直接按项实施。

---

## 2. 现状问题诊断

### 2.1 每日工作流与全局感知缺失（“被动聊天框” vs. “每日助理工作台”）

| 编号 | 问题点 | 代码位置 | 对每日助理体验的影响 |
|---|---|---|---|
| UX-01 | **左栏缺乏跨 Bot 状态与待办角标** | `web/src/App.tsx` (`.bot-list`) | 左栏仅展示头像、9px 名称与置顶黑点（`.pin`）。当后台专业 Bot 完成了定时 Routine、产生 `pending` 提议（`ProposalCard`）或任务失败时，左栏无任何视觉指示，用户必须逐个点击 Bot 才能发现。 |
| UX-02 | **缺少“今日概览 / 晨间简报”聚合提示** | `web/src/App.tsx` (`.welcome`) | 欢迎态仅在当前 Bot 零消息时出现；一旦有过对话即变成纯历史流。用户每天早上打开主助手时，无法一眼看到“昨日至今已完成的 Routine、待确认提议数、今日剩余预算”。 |
| UX-03 | **跨日消息缺乏日期分隔线（Date Divider）** | `web/src/App.tsx` (`messageTime`) | 消息仅显示 `HH:mm`（如 `09:00`），流内没有“今天 / 昨天 / 10月15日”分隔线。对于每日定时触发的 Routine 消息，用户在连续多天的记录中无法分辨某条晨报属于哪一天。 |

### 2.2 `Design.md` 规范承诺与实际代码落差

| 编号 | 问题点 | 规范位置 vs. 实际代码 | 具体落差 |
|---|---|---|---|
| UX-04 | **工具步骤时间线过于单薄，未达规范要求** | `Design.md` §工具步骤时间线 vs. `web/src/TaskSteps.tsx` | 规范要求*“默认展示步骤总数、最新步骤与展开/收起按钮；展开后显示耗时、结构化入参与返回证据摘要”*。实际 `TaskSteps.tsx` 仅 25 行，平铺 `step.label`，无折叠控制、无耗时、无入参/证据摘要与来源链接。 |
| UX-05 | **头像视觉识别度低，未实现斜笔画特征** | `Design.md` §布局与视觉规则 vs. `web/src/App.tsx` (`Avatar`) | 规范定义*“头像使用两个白色斜笔画形成统一识别”*；实际代码所有 Bot 均渲染同一个 `<Icon name="spark"/>` 四角星，仅靠背景色区分，左栏多 Bot 排列时辨识度弱。 |
| UX-06 | **字号低于规范下限，辅助文字对比度不足** | `Design.md` §布局与视觉规则 vs. `web/src/styles.css`、`details.css` | 规范要求*“聊天正文 14px；控制文字 11–13px”*。实际样式大量使用 `8px`、`9px`、`10px`（如 `.bot-item-text`、`.composer-note`、`.details-bot-label`），且 `#aaa` / `#b0b2b5` 在浅底上对比度低于 `2.2:1`，不满足 WCAG AA 标准。 |

### 2.3 信息架构与面板冗余

| 编号 | 问题点 | 代码位置 | 具体表现 |
|---|---|---|---|
| UX-07 | **“工作记录抽屉”与“右栏 Details -> Tasks”高度重复** | `web/src/TaskPanel.tsx` vs. `web/src/BotDetails.tsx` | 顶栏同时提供 `[历史: 工作记录]` 与 `[面板: Bot 详情]` 两个按钮，互斥打开两个右侧抽屉；而 `BotDetails` 内部本身就包含完整的 `Tasks` 区块，两处内容 90% 重叠，增加用户认知负担。 |
| UX-08 | **“编辑 Bot”存在弹窗与右栏内联两套重复表单** | `web/src/BotProfile.tsx` vs. `web/src/BotDetails.tsx` | 顶栏齿轮图标打开模态框 `BotProfile`，右栏点击 Bot 名称或“助手设置 -> 编辑”展开内联表单，同一操作有两套不同 UI。 |
| UX-09 | **运行中任务无法在聊天流直接点击“停止/取消”** | `web/src/App.tsx` (`.running-task-card`) | 聊天流底部显示 `正在处理 · 任务会持续保存`，但没有内联取消按钮；用户若想中止错误指令，必须打开右栏在任务列表中寻找“取消任务”。 |

### 2.4 交办（Handoff）、资料（Library）与成果（Artifact）交互摩擦

| 编号 | 问题点 | 代码位置 | 具体表现 |
|---|---|---|---|
| UX-10 | **交办选择器（`DelegationPicker`）与主输入框双框割裂** | `web/src/Delegation.tsx`、`web/src/App.tsx` | 点击“交给 Bot”会弹出一个带独立 `<textarea>` 和独立提交按钮的表单，而下方主输入框依然存在，造成“该在哪个输入框打字”的困惑。 |
| UX-11 | **聊天输入框旁缺乏当前 Library 资料快照感知与快捷导入** | `web/src/LibraryPanel.tsx`、`web/src/App.tsx` | 资料管理深藏在右栏 `Library` Tab。用户在主聊天框交代任务时，看不到当前 Bot 挂载了哪几条资料，也无法在输入框旁直接上传或拖拽 `.md/.txt/.csv` 文件。 |
| UX-12 | **成果（Artifact）仅支持文件下载，缺少“一键复制”** | `web/src/TaskArtifacts.tsx` | `TaskArtifactLink` 仅提供 `<a download>下载成果 Markdown ↓</a>`。日常办公高频场景是将纪要/待办直接粘贴到飞书、企微或邮件，每次下载文件再打开复制链路过长。 |

### 2.5 细节体验与文案一致性

| 编号 | 问题点 | 代码位置 | 具体表现 |
|---|---|---|---|
| UX-13 | **中英文混排风格割裂** | `web/src/BotDetails.tsx` | 右栏混用英文 `Assistant workspace`、`MAIN ASSISTANT`、`Details / Library / Computer`、`Routines`、`Tasks` 与中文 `能力`、`助手设置`，术语体系不统一。 |
| UX-14 | **消息流滚动未区分“用户正在翻阅历史”与“流式吸底”** | `web/src/App.tsx` (`bottom.current?.scrollIntoView`) | 仅监听 `chat?.messages.length` 触发平滑滚动：流式输出长文本（`deltas` 增长）时不会跟随吸底；而用户上滚翻阅旧消息时若后台新增消息，会被强制拉回底部打断阅读。 |

---

## 3. 分阶段改进方案

### 阶段一（P0）：纯前端体验速赢（不改后端数据库与 API 合同）

本阶段仅修改 `web/src/` 与 `Design.md`，可在不改动后端存储与运行时协议的前提下直接落地。

#### P0-1. 消息流日期分隔线与智能滚动（解决 UX-03、UX-14）
- **日期分隔线**：在 `App.tsx` 渲染 `chat.messages` 时，按 `Asia/Shanghai` 自然日（`YYYY-MM-DD`）对比相邻消息；跨日时插入 `<div className="date-divider" role="separator"><span>今天 / 昨天 / M月D日</span></div>`。
- **智能滚动守卫**：
  - 记录 `.messages` 容器的 `isNearBottom` 状态（`scrollHeight - scrollTop - clientHeight < 80`）。
  - 仅当 `isNearBottom === true` 或用户主动发送新消息时，新消息与 `deltas` 更新才自动吸底；若用户已向上滚动翻阅历史，底部浮现轻量的“↓ 回到最新消息”按钮，不强制抢夺焦点。

#### P0-2. 运行中任务内联“停止”与可折叠步骤时间线（解决 UX-04、UX-09）
- **内联取消**：在 `.running-task-card .working` 右侧直接提供 `<button className="inline-cancel-button" onClick={() => cancelTask(t.taskId)}>停止</button>`，复用已有的 `POST /api/tasks/:id/cancel` 接口。
- **完善 `TaskSteps.tsx`**：
  - 当步骤数 `> 1` 且任务已完成时，默认折叠为摘要行：`已完成 N 个步骤（最后一步：{lastStep.label}） [展开]`；运行中任务默认展开或高亮当前运行步骤。
  - 展开态显示每一步的耗时（`endedAt - startedAt`）、结构化参数摘要（`step.detail`）及网页来源链接。

#### P0-3. 成果“一键复制”与操作栏（解决 UX-12）
- 在 `TaskArtifacts.tsx` 的 `TaskArtifactLink` 旁增加 `<button className="task-artifact-copy">复制全文</button>`，直接将 `task.response` 写入剪贴板并反馈“已复制”，保留原 Markdown 下载链接。

#### P0-4. 左栏状态角标、字号与术语规范化（解决 UX-01、UX-05、UX-06、UX-13）
- **左栏状态点**：结合 `/api/bots` 或当前状态，在 `.bot-item` 上渲染状态指示（运行中脉冲绿点、待处理/异常琥珀色点）。
- **字号与对比度**：将 `styles.css` 和 `details.css` 中所有 `8px`、`9px`、`10px` 提升至最小 `11px`（次要辅助文字）与 `12px`（表单/卡片说明）；将 `#aaa` / `#b0b2b5` 调整为至少 `#6e7175` 以满足对比度要求；增大底部“模型设置”按钮点击热区。
- **中英文统一**：将右栏 `Assistant workspace`、`Details / Library / Computer`、`Routines`、`Tasks` 统一为清晰的中文标签（`助手工作台`、`概览 / 资料库 / 运行环境`、`例行任务`、`工作记录`），保持全站中文语境一致。

#### P0-5. 收敛冗余抽屉与编辑入口（解决 UX-07、UX-08）
- 移除顶栏独立的 `TaskPanel` 抽屉与独立齿轮弹窗 `BotProfile`，统一收敛到右栏 `BotDetails`（支持通过顶栏快捷定位到右栏对应区块），消除双抽屉切换与双套编辑表单。
- 2026-10-21：UX-07 关闭。顶栏四个入口（成果 / 计划 / 资料 / 详情）对应右栏唯一的 `SidePanel`，独立工作抽屉与详情页签删除，工作记录并入详情底部；见 [验收](../operations/one-panel-acceptance.md)。

---

### 阶段二（P1）：结合 M2/M3 的每日工作台交互升级

本阶段随 M2（资料来源与会议成果闭环）及后续迭代推进，必要时补充轻量后端聚合字段。

#### P1-1. 输入框上下文胶囊与文件拖拽导入（解决 UX-10、UX-11）
- **合并交办选择器**：取消独立的 `DelegationPicker` 文本域，点击“交给 Bot”或在输入框输入 `@` 时，在主输入框顶部挂载 `交给：[会议助手 ×]` 目标胶囊，直接复用主输入框编辑目标并发送。
- **资料库快照胶囊（Context Pills）**：在输入框上方展示 `参考资料：N 篇（点击查看/添加）`，并支持在聊天区直接拖拽 `.txt / .md / .csv` 文件唤起 `Library` 导入预览。

#### P1-2. 主助手“今日简报条（Daily Briefing Bar）”（解决 UX-01、UX-02）
- `/api/status` 或 `/api/bots` 补充各 Bot 的轻量摘要计数（`runningTasks`、`pendingProposals`、`todayRoutineRuns`、`failedTasks`）。
- 在主助手聊天流顶部提供可折叠的“今日工作简报”卡片，汇总今日已执行的 Routine 结果跳转、待确认提议与剩余模型预算，让用户每天打开即可一站式批阅。

---

## 4. 验收标准

1. **视觉与响应式验收**：在桌面端（1280×800）与手机端（390×844）下验证日期分隔线、折叠步骤时间线、内联取消按钮、复制成果按钮与右栏中文标签；无水平滚动条，点击热区不小于 32×32px。
2. **可访问性（A11y）验收**：最小字号 ≥ 11px；正文与辅助文字对比度通过检查；键盘 `Tab` 与 `Escape` 焦点流转正常。
3. **测试与规则检查**：补充或更新 `tests/grokbot-ui.test.ts` 中的组件与文案断言，确保 `pnpm check`（代码规则、类型检查、全量测试与生产构建）全部通过。
