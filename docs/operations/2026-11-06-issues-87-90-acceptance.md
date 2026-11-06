# Issue #87–#90 修复验收

日期：2026-11-06；基线 `b41c887c`。本轮只处理四个现存缺陷，无新增能力或存储迁移。
[截图与报告](../design/assets/2026-11-06-issue-triage/index.html)。无真实模型调用、无真实聊天资料。

## 处理结论

| Issue | 原因与修订 | 验证 |
| --- | --- | --- |
| #87 | 摘要未过滤已读，通知清零早于快照；先捕获当前 Bot 未读目标再清零。同一 Bot 新批次到达时失效旧就绪标记，过期跨 Bot 响应丢弃；无目标明确不可读取 | 真实持久计划通知/Inbox/seen；旧已读排首、多未读、单未读、跨 Bot、失败结果、清零后保留；合成入口控制验证第二批延迟与仅已读回包 |
| #88 | 关闭按钮 autofocus 覆盖当前标题；移除并统一首次/分区标题聚焦，目录仍聚焦搜索 | 桌面/375：链接、账户菜单、⌘逗号；切分区、返回目录、Tab、Escape返回和组字Escape |
| #89 | 内容序列化 key 卸载整块；改为稳定 Bot id | 摘要延迟回包前收起并聚焦展开按钮，回包后仍收起且同按钮有焦点；切 Bot 初始化 |
| #90 | 差异及问答继承2–3px彩色侧条；去侧条，保留背景、删除线、文字标签 | 实际提案卡产品 E2E；浅/深主题三宽共享CSS片段测量，五规则边框为0，无横向溢出；Impeccable结果[] |

## 命令与证据

- `pnpm check --base b41c887cadae72b39b3e5f9916cf5e6f5cd31d26`：290 文件、3246 测试全部通过；规则、类型、前后端和客户端构建通过。
- `pnpm e2e e2e-workspace-return.mjs e2e-dialog-focus.mjs --keep`：先在旧代码复现折叠及四个设置初始焦点失败，修复后通过；新增第二批通知测试以真正收到清零刷新为前置。
- `pnpm e2e e2e-return-inbox.mjs e2e-profile-proposal.mjs e2e-ia.mjs e2e-sweep.mjs --keep`：全部通过。
- 初次默认沙箱完整测试不能监听HTTP端口（EPERM），原样重跑获授权的回环权限后通过；未改测试来绕过。
- 复现原始记录 `/tmp/dailybot-issues-red.log`；最终完整检查 `/tmp/dailybot-issues-check-full.log`。
- 真实通知 E2E `dailybot-e2e-VCzwyG`；最终刷新 `dailybot-e2e-Voewmr`；完整焦点 `dailybot-e2e-tszhR6`；IA `dailybot-e2e-CAGQLQ`；sweep `dailybot-e2e-f5U3on`。这些临时宿主均由runner负责清理自己的进程，未使用用户数据目录。
- 检查过1280/1920/375实际提案卡截图及共享CSS浅/深截图。共享CSS成果差异/问答片段是合成渲染，不能冒称完整业务端到端。

## 独立只读审阅

`issues_review` 检查 App / SettingsDialog / CSS / 测试，发现并推动修复同 Bot 第二批通知仍可复用旧就绪标记的竞态；复核修正后无剩余阻塞，新增运行测试通过。
入口清单三问：没有两个控件去同一新增去处；名称与目标保持一致；没有新增第二套面板或按钮语言。

## 交付边界

本记录首先证明隔离运行与视觉验收。合入、推送及本机安装以GitHub PR/issue回复和实际宿主 `/api/health` 读回为准；本轮遵循单机开发期 `pnpm release --local`，不上传GitHub Release。
