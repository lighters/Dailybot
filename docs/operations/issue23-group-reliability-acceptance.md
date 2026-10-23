# Issue #23 群聊 G1–G4 修复验收

日期：2026-10-23。实现基线：`feat/group-chat` 的 `46cbd567d0d0d986f8b427c969a8bc8bdbeb11ed`。
修复分支：`codex/issue23-group-reliability`，PR 目标为 `feat/group-chat`，不改正式环境、不合入 main、不发布客户端。

## 修复与证据

| 问题 | 修复后的行为 | 验收 |
|---|---|---|
| G1 刷新/切群丢失点名 | 本机草稿保存结构化成员 id、范围与引用；失效点名提示重选 | 桌面/375，切群与 reload 后仅 Milo 执行 |
| G2 响应丢失导致重复交办 | 发送前持久保存 requestId 和完整 payload，成功确认才清除；已有未知请求遇到 401 不丢键，成员移出仍可核对 | 原请求/重试的 payload、taskId 相同，聊天消息、任务、调用数不增加 |
| G3 前缀/同名误交办 | 追踪实际编辑范围；删除 token 删除其身份，不按名字子串匹配 | 短名删除仅长名执行；同名甲乙删除甲后仅乙执行；空格/标点前缀单测 |
| G4 部分失败被免收尾吞掉 | 依据冻结成员与真实子任务判定结果；部分失败父任务为 failed，显示可靠状态与原因 | 单测防模型误标记；真实模型低预算时 Cue 未开始且失败说明可见 |

旧版浏览器 8/8 用例失败，修复后桌面 1280 / 手机尺寸 375 的 8/8 通过。
G2 加验：已提交丢响应 → 重试 401 → 移出原成员 → reload → 原请求成功回放。
成员变更会产生独立系统通知，因此幂等断言统计聊天消息，不把测试主动产生的成员通知算成重复发送。

## 自动验证

- `pnpm exec vitest run tests/group-composer-state.test.ts tests/group-chat-outcome.test.ts`：28 项通过；新增用例先确认失败再修复。
- `group-chat-recovery` K1–K5：5 项 SIGKILL 演练通过。
- `pnpm check --base 46cbd56`：220 个文件 / 2213 项全部通过，含 typecheck、Web 与 Electron 构建。
  首次在禁止监听端口的沙箱里出现 EPERM；停止该次测试后，以允许本机临时端口的环境运行同一命令通过，没有跳过或放宽断言。
- `e2e-group-reliability.mjs`：8/8，通过真实 UI、实际 HTTP 提交后丢响应、只读 SQLite 调用账本取证。
- `e2e-ia.mjs`：1280 / 1920 / 375 通过。
- `e2e-sweep.mjs`：桌面/375，42 个记录；无横向滚动、小于 11px 文字、裸露文件框、console/page errors。
- 停止第一位后第二位继续，现有回复保留；部分完成明确标为未完成。

复跑方式见 [E2E README](../../scripts/e2e/README.md#23-群聊可靠性回归)。
使用 `pw-local --project /absolute/repo/path info/module-path/node` 解析既有 Playwright，不连接日用 Chrome。

## 真实模型小型验收

复用 Dailybot 自有已连接 MiniMax，仅在内存读取授权；没有复制凭据，也没有修改正式模型/预算。
隔离环境当日上限 8，本轮实际调用 7，达到两题停止条件后不再发送。

1. 正常共享预算 12：主助手交办，Milo 整理待办，Cue 核对缺失日期，主持汇总。父任务 succeeded、两个子任务 succeeded，4 次调用。
2. 共享预算 3：Milo 成功，Cue 没有开始；父任务 failed，聊天显示共享预算已用完、已完成结果保留、仅 @ 未完成成员的后续说明。3 次调用。

主助手：MiniMax-M2.7-highspeed；专业助手：MiniMax-M3。这里只验证本次小型场景，不宣称模型输出普遍准确或所有连接器已验证。
375 截图是桌面浏览器尺寸，不是实体手机；没有安装或更新 Electron 客户端。

## 整屏人工检查

本人已查看 1280、1920、375 三张低预算失败整屏截图，并确认：

- 没有两个新增控件去同一个地方；本轮未新增入口。
- 群名仍打开群聊详情，入口名称与内容一致。
- 同屏沿用一套对话/面板样式，没有叠加第二套面板或按钮；375 上失败说明可读、无横向滚动。

独立只读审阅发现并完成修复：未知请求遇到 401 丢幂等键、空格/标点前缀误判、当前草稿失效阻断旧请求核对。
复核无新阻塞问题，独立窄测试 39/39 通过。入口/面板只读审阅无新增或重复；截图由协调者本人检查。

## 兼容、恢复与边界

- 无 SQLite schema 变更，无后端数据迁移；历史已结束任务不重写。运行前仍按既有宿主锁与备份机制操作。
- 前端草稿从纯文字升级为本机 JSON，旧文字可读取；旧可见点名不猜 id，要求从列表重选。新格式保存 quote 与 token。
- 待发送请求按群持久保存，不改变服务端已有 `store.once` 账本。当前草稿改变时先回放旧请求，保留新草稿供用户确认，不静默提交新工作。
- 回退代码前应先核对所有结果未知的发送；旧版本无法恢复新草稿/待发送格式，不能依靠旧版重试防重复。服务器已保存任务和结果保留，继续使用既有备份恢复策略。
- 群附件、成果卡、提问卡、手机触控引用命中范围、实体设备和跨网测试不在本轮四项修复范围；手机引用使用键盘 focus + Enter。

## 已检查的合成证据

[输出目录](../../outputs/issue23-group-reliability-20261023) 只收录白名单合成资料，未包含凭据、真实业务聊天或完整运行导出。

- [旧版失败](../../outputs/issue23-group-reliability-20261023/red-summary.json)
- [修复后的浏览器回归](../../outputs/issue23-group-reliability-20261023/e2e-summary.json)
- [真实模型结果](../../outputs/issue23-group-reliability-20261023/live-summary.json)
- [1280 失败说明](../../outputs/issue23-group-reliability-20261023/limited-1280.png)
- [1920 失败说明](../../outputs/issue23-group-reliability-20261023/limited-1920.png)
- [375 失败说明](../../outputs/issue23-group-reliability-20261023/limited-375.png)

## PR #24 补充审阅：离线请求的准入拒绝

首次发送在浏览器中断网、根本未到服务器，随后成员被移出：旧 pending 重试收到明确的“只能 @ 本群的成员”403。
旧实现保留该请求，导致后续所有发送被它阻塞。补充回归在 1280 / 375 均先复现失败，原有 8 项仍通过。
现在仅对该首次准入错误清除旧 pending；已提交请求由 store.once 先回放，不走该检查。
其他结果未知的 401 / 403 / 409 继续保留原幂等键，当前草稿也保留供编辑后发送。
独立只读审阅确认事务边界，窄测试 20/20 通过；未增加迁移或改变模型设置。

补充修复后：完整 `pnpm check --base origin/feat/group-chat` 通过（220 文件 / 2213 项），浏览器 10/10 通过。
红测试见 [准入拒绝回归](../../outputs/issue23-group-reliability-20261023/review-admission-red.json)，绿测试见 [补充回归](../../outputs/issue23-group-reliability-20261023/review-admission-green.json)。
