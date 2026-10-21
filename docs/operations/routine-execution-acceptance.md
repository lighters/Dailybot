# Routine 到点执行、恢复与双端验收

日期：2026-10-13。Dailybot 本地单宿主、Pi Durable 1.1.0、GPT-6.1 Sol、既有 ChatGPT 订阅授权。执行材料为明确标注的合成会议记录，结果只回到站内聊天，没有外部工具或消息发送。

## 保存与执行边界

到点触发在同一产品事务内提交：发生时间去重请求、固定 Task ID、聊天任务记录、Outbox、计划 lastTaskId 与下一次时间。键为 `routine:<id>:v<revision>:<scheduledAt>`。推进游标失败时整笔回滚，不留下半入队任务。兼容旧版本“入队成功但未推进游标”的状态：复用原去重请求和 Task ID 修复游标，不另建任务。

宿主只运行一个实例。重启继续已有 queued/running Task，并标记 recoveredAt；Pi 继续原 conversation。任务完成及聊天结果投影在产品事务内保存，一项任务最多一条 assistant 结果。长期停机错过的重复计划合并补跑一次，再推进到将来，避免把积压全部补跑。一次性计划执行后显示“已完成”，不会重新触发。

持久任务与最终结果不会重复，不代表远端 LLM 请求 exactly-once。请求已发送但本地未持久化结果时重启，可能重新请求模型；原 reservation 标记 interrupted，保留并计入预算。本轮对此做了真实强杀验证。

## 五项真实模型验证

测试 Bot：定时执行实测（c24d4f30-0755-40eb-b2ab-cca82dbdaa88）。计划通过正常 Routine API 创建为真实墙钟未来到期时间；没有手动发聊天替代自动触发，没有把模拟 Provider 当作真实验收。

| 场景 | 实际动作与恢复结果 | 真实请求 | 最终任务/回复 |
|---|---|---:|---:|
| 正常到点 | 宿主定时器自动入队、执行并回传纪要 | 1 done | 1 / 1 |
| 停机错过时间 | 到点时宿主关闭，重启补跑原计划 | 1 done | 1 / 1 |
| 原子入队后强杀 | Task和游标提交、模型请求尚为0，SIGKILL后继续原Task | 1 done | 1 / 1 |
| 模型结果保存后、聊天回传前强杀 | SIGKILL前1请求、0聊天结果，重启复用原conversation结果，不增加请求 | 1 done | 1 / 1 |
| 请求已到模型、结果未持久化时强杀 | 收到响应头后SIGKILL，保留原Task/conversation；interrupted预留保留，恢复请求返回结果 | 1 interrupted + 1 done | 1 / 1 |

总计新增6次真实模型请求，累计24→30。五项回复包含各自验收标记，所有原任务和会话ID保持。测试一次性计划均已消费、paused=true且nextRunAt为空，不会继续发起定时请求。没有调整用户已有预算。

## 电脑与手机

聊天任务标签区分“定时任务 · 计划名”和用户手动消息，显示上海计划时间、等待/执行中/恢复执行中/完成/失败。Details展示最近执行状态，“查看运行结果”定位原Bot聊天结果；手机侧栏关闭后定位同一结果。重启后恢复的任务显示明确标记，完成一次性计划不误显示为手动暂停。

两个独立配对局域网客户端核对同一批Task ID、状态和结果，原两条配对会话跨最终正常重启仍读取完全相同的5个任务和5条结果。局域网 HTTP 实际渲染暴露crypto.randomUUID不可用白屏，已改为使用getRandomValues安全随机UUID；没有降低随机强度或添加依赖。剪贴板不可用时显示手动复制提示。

手机验证使用390×844真实浏览器局域网页面，已实际完成配对、重启保留、Bot切换、详情最近执行和“查看运行结果”定位；不是实体手机硬件验收。手机接入相同可信Wi-Fi后使用Computer面板的当前地址和配对码。Wi-Fi地址变化需更新DAILYBOT_ALLOWED_HOSTS并重新打开相应地址；不同主机地址的浏览器Cookie不通用。宿主休眠/关闭期间无法准点执行，重新启动后补跑；本轮未实现系统级自动启动或移动推送。

## 验证与证据

- 全量208项回归通过，包含实际SIGKILL、事务回滚、旧游标修复、长时间错过触发的合并补跑。
- 手机UUID新增3项回归通过；最终全量27个文件211项测试、TypeScript检查与生产构建全部通过。
- `outputs/routine-due-live-20261013.json`：五项真实任务、结果、每次请求状态和最终计数。
- `outputs/routine-due-checkpoints-20261013.json`：三处真实强杀前的入队/游标/模型/聊天结果状态。
- `outputs/routine-device-sync-20261013.json`：独立配对客户端结果一致性。
- `outputs/routine-device-restart-20261013.json`：原两条配对会话跨正常宿主重启读取相同任务和结果。
- `outputs/routine-recovering-desktop-20261013.png`：恢复执行中。
- `outputs/routine-execution-desktop-20261013.png`、`outputs/routine-execution-mobile-20261013.png`：最终双端结果。

复现真实恢复演练使用 `scripts/routine-live-host.ts --live <stage> <专用测试BotID>`。允许阶段afterRoutineAdmission、afterConversation、beforeProjection、afterModelResponseHeaders；这是专用演练入口，正常启动不安装停止屏障。先停原宿主，始终复用同一个数据目录；停在边界后SIGKILL，再正常启动。禁止把演练停机当成常规用户操作。

## 连续失败自动暂停（2026-10-22）

同一版本的计划连续 3 次没有完成（失败，或成功但回复为空），下一次到点时不再运行，计划暂停并写明“连续 3 次没有完成，计划已暂停；打开最近一次运行查看原因，处理后再恢复”。恢复或修改计划会让版本号加一，计数重新开始；被取消的运行不计入。做法参照 Cue 的定时任务（连续 3 次失败自动暂停），见[调研](../research/2026-10-22-scheduled-runs.md)。

- 测试：`tests/routine-failures.test.ts`。两次失败后定时运行照常开始；第三次失败后下一次到点暂停、不开始新运行；恢复后再次运行。中间有一次成功或取消时不暂停。成功但回复为空也算没完成；修改计划后重新计数。独立只读审阅无阻断问题，按意见改为用规范化后的计划（旧计划没有版本号也能计数），并补了这两个测试。另有 `tests/notification-ui.test.ts`：暂停的计划显示它自己的原因，不再显示笼统的“上次运行未完成”。
- 隔离宿主：`scripts/e2e/seed-routine-failures.mts` 预置一个连续失败 3 次的计划。`e2e-routine-failures.mjs` 在 1280、1920、375 三个宽度下，都在助手详情的计划行读到暂停原因，无横向滚动、无页面错误；证据在 `outputs/routine-failures-20261022/`。
- 三个问题：没有新增控件，不会有两个控件去同一处。原因文字与计划状态（已暂停）一致。用的是同一套 `panel-row-warning` 样式，与截止日期、技能已归档的提示一致。
- 限制：
  - 夜里连续 3 次网络中断也会让计划暂停，与 Cue 一致；恢复只需打开开关。
  - 暂停本身不另发通知，第三次“未完成”的通知已经发出。
