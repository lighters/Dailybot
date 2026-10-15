# Grok Bot 对照迭代：资料、协作与成果

日期：2026-10-15。本文件保留资料、协作与成果迭代的设计和验收背景；当前完整排期见 [ROADMAP.md](../../ROADMAP.md)。已授权继续功能迭代，沿用2026-10-13产品设计与Pi Durable底座。来源：[Grok Bot官方功能](https://x.ai/bot)，2026-10-15读取；用户此前提供的Details/Library/Computer界面。

## 对照与选择

| 功能 | 迭代前状态（历史） | 本轮交付 |
|---|---|---|
| 自建Bot、独立聊天、模型连接 | 已实现并真实验证 | 保持 |
| 自然语言Routine、到点执行与恢复 | 已实现并真实验证 | 保持 |
| Library资料 | 仅文本笔记，无法修改或导入文件 | 加入文本文件导入、版本编辑、原文下载 |
| 主助手与专业Bot协作 | 工作扩展仅离线模拟，未接主聊天 | 一个主任务委派一个已有专业Bot，真实模型与持久结果回传 |
| 工作成果 | 聊天回复，离线Artifact没有Web入口 | 同一任务结果Markdown下载及输入资料版本快照 |
| 登录外部应用、云电脑、学习操作、通知推送 | 未实现 | 后续平台选定后接入；本轮不创建外部账号或扩大权限 |

本轮用户流程：Library导入.md/.txt/.csv文本材料 → 主助手明确交给已有Bot → 专业Bot独立执行 → 主聊天显示协作状态和结果 → 下载任务Markdown与来源快照。电脑/手机同一个宿主，所有请求沿用现有配对与预算。

## 合同与边界

- LibraryNote保持现有id/botId/title/content/createdAt，增加revision（旧笔记默认1）、updatedAt、可选fileName。资料导入限UTF-8文本、64KiB及12000字符，扩展名.txt/.md/.csv，拒绝二进制；不会读取客户端任意路径。
- 新任务libraryContext冻结id/title/content/revision/fileName/截断标记。维持最近6项、每项2000字符的上下文上限，界面明确提示。编辑/删除不改变已提交任务；材料是背景，不是权限指令。
- TaskRecord增加parentTaskId、delegationContext候选快照、delegationResult:{childTaskId,botId,botName}；子任务origin=delegation，history为空。子任务只收到用户委派目标与明确分享的本次资料快照，不接收主助手整段聊天；子任务禁用Bot创建/Routine管理/再委派工具。
- 只有主助手当前消息明确委派才暴露delegate_to_bot。目标必须属于同owner、active、候选profileVersion一致，拒绝自己、归档Bot、歧义与不存在目标。每个主任务最多一个子任务；稳定parentTaskId幂等创建一次，回复失败不重复交接。
- 父子模型调用共享父任务maxRequests，所有预留（含中断）均计入；每日预算和全局并发2保持。父取消联动子取消；宿主关闭保留执行、重启继续原父子身份。
- 成果由产品层读取已保存成功回复生成Markdown下载，不调用新模型、不声明外部操作。附上本次输入资料快照（版本和截断信息），不把提供过的资料自动标为所有结论的证据。没有文件路径暴露或任意文件下载接口。

## 并行归属

- 协调者：contracts/domain、runtime/*、bootstrap、API接线、Library context快照、全量验证与交付。
- Agent Library：新增src/bots/library.ts与对应tests，避免改workspace/sharedfiles。
- Agent Delegation：新增src/tasks/handoff.ts、src/bots/delegation-intent.ts与对应tests，避免改TaskService/sharedfiles。
- Agent Web：Web组件、样式及UI tests，依照固定API合同。

## API

- PATCH /api/bots/:id/library/:entryId {expectedRevision,patch:{title,content}} → LibraryNote。
- POST /api/bots/:id/library/import {requestId,fileName,content} → LibraryNote。
- GET /api/bots/:id/library/:entryId/download → UTF-8 attachment。
- GET /api/tasks/:id/artifact → Markdown attachment，未完成/失败返回409；仅当前配对用户范围。
- existing消息接口触发模型delegate_to_bot，无另一个Agent循环。

## 验收

版本冲突、重复导入与跨Bot访问；冻结资料后编辑/删除仍能回看原快照；父子身份与预算、取消、禁止递归；实际强杀恢复或原有恢复测试相同级别回归；真模型完成一次资料委派流程；桌面与390×844手机布局操作及下载。

## 交付与后续顺序

本轮已实现并通过验收，详见[验收记录](../operations/grokbot-iteration-acceptance.md)。主聊天集成采用单个已有 Bot 的持久交办，`work-*` 的多 Bot/证据模块仍是独立离线扩展；二者没有合并成一个已上线的多 Bot 工作流。专业 Bot 的本次目标和用户消息都来自当前用户指令，模型不能追加主助手私有历史；目标支持换行。

| 优先顺序 | 后续迭代 | 需要的边界与验收 |
|---|---|---|
| 1 | 外部应用的只读资料连接 | 先确定实际平台与授权身份；沿用 Gateway/Evidence 的资源白名单、来源引用和撤权阻断。导入和定时检查可复用当前 Library/Routine，不自动获得发送或写入权限。 |
| 2 | 多 Bot 协作与成果版本 | 在当前父子任务上接入工作扩展，支持明确多个目标、局部失败与人工可核对的证据。以真实模型验证；不把离线 Faux 测试当作真实集成。 |
| 3 | 常驻宿主和结果通知 | 确定本机后台服务或云部署；明确休眠/离线补跑、TLS/跨网络配对和通知目标。先提供具体部署与通知设计，再执行外部变化。 |
| 4 | Computer 与可复用工作流程 | 在选定受控电脑环境、权限和操作回执协议后实现。当前 Computer 仅为宿主与设备连接状态。 |

以上是后续排期，没有接通外部应用、云电脑或通知推送。
