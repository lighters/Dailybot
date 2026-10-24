# 模型自动选型验收记录

日期：2026-10-16 · 分支：`worktree-model-auto-routing`（基线 `b7349e7`） · 设计：`docs/design/2026-10-16-model-auto-routing-design.md`

状态：**已实现，待真实验收**。本记录里的所有结果来自 Faux 或假 provider，不是真实模型成功；真实模型三个场景尚未执行，见末节。

## 已验证（Faux / 假 provider）

### 自动化检查

- `pnpm check`（代码规则、类型检查、测试、构建）通过：58 个测试文件 / 549 项测试，构建成功（含审阅修复后的策略 v2）。
- 覆盖任务归类、候选排序、失败分类、健康记录与迁移 v6、`ModelRouter`、提交时冻结 `modelRoute`、虚拟 `dailybot` provider 的流开始前降级（最多 3 个冻结候选，每个一次并计入预算）、连接管理接口与界面渲染。

### 真实 Pi 目录的离线路由（策略 v2）

`tests/model-routing-catalog.test.ts` 使用 Pi 1.1.0 内置 provider 与临时 `credentials.json`（假令牌、假 key），只运行 `refresh()` 与 `route()`，不发出任何模型请求。这是离线目录证据，不是真实调用。

| 配置 | strong | fast | economy |
| --- | --- | --- | --- |
| 仅 OpenAI 订阅授权 | gpt-daybreak-red-latest、o1、gpt-6-astra | o3-mini、o4-mini、gpt-5.4-mini | gpt-4.1-nano、gpt-5-nano、gpt-6-luna |
| 仅 Anthropic API key | claude-fable-5、claude-fable-5-1、claude-opus-4-5 | claude-haiku-4-5、claude-sonnet-5、claude-sonnet-5-5 | claude-haiku-5-5、claude-haiku-4-5（跨档）、claude-sonnet-5（跨档） |

用损坏的 `credentials.json` 启动正式构建（临时目录、端口 4391）：宿主正常启动，`/api/status` 为 simulation，`/api/models` 返回 `catalogError`，模型连接面板以 alert 显示“模型授权存储无法读取，请检查后重试”。

修复前同一配置会选中 o3-pro（strong 首位），Anthropic 的 fast 档包含同一模型的两个别名。

待核：Pi 的 `openai` provider 没有按订阅过滤聊天模型，订阅授权下 `getAvailable()` 返回全部 44 个 OpenAI 聊天模型；上表 OpenAI 候选中只有 gpt-6-astra、gpt-6-luna 在 Pi `openai-codex`（ChatGPT 订阅）模型列表内，fast 档三个候选都不在。订阅拒绝模型时的 HTTP 400 现在会降级到下一个候选，但如果三个候选都被拒绝，任务仍会失败。需要真实验收确认。

### SIGKILL 恢复演练

- 提交 `c2e3615`：worker 进程在第一次降级尝试已预留后被 SIGKILL，重启后沿用同一 `modelRoute`，中断的预留计入，任务完成。属于真实进程强杀，使用假 provider。
- 已知限制：该测试只检查第二个假 provider 的首行调用，没有断言完整调用形态。

### 真实浏览器渲染（假 provider 临时宿主）

在临时数据目录启动使用假 provider 的宿主，用应用内浏览器检查：

- 任务 `demo-fast-a` 返回 `rate_limit`，流开始前降级到 `demo-fast-b` 并完成。
- 聊天回复和 Details 都显示实际模型与降级标记。
- 模型连接面板的加载状态与空态跟随实际路由状态，不显示占位数字。
- 390×844 下 `scrollWidth == clientWidth == 390`，无横向滚动。

截图：

- 聊天（桌面）：[model-routing-chat-desktop-20261016.jpg](../../outputs/model-routing-chat-desktop-20261016.jpg)
- 模型连接（桌面）：[model-routing-panel-desktop-20261016.jpg](../../outputs/model-routing-panel-desktop-20261016.jpg)
- 聊天（手机）：[model-routing-chat-mobile-20261016.jpg](../../outputs/model-routing-chat-mobile-20261016.jpg)
- 模型连接（手机）：[model-routing-panel-mobile-20261016.jpg](../../outputs/model-routing-panel-mobile-20261016.jpg)

这是尺寸模拟渲染，不是实体手机证据。

### 已知遗留（不阻塞本次记录）

- 路由预览未对跨档候选标记“跨档”。

## 待你执行的真实验收

需要你授权账号与预算。每个场景最多 3 个已计数预留，失败不重试，达到上限或出现一次失败即停止，不要手动重发。开始前确认每日预算足够，用后可设为 0 暂停。

1. **普通聊天走 `fast`**：连接至少一个真实账号；用普通聊天 Bot 发送一条短消息，不开启联网。
2. **联网 Bot 走 `strong`**：对一个开启“允许联网研究”的 Bot 发送一条需要查资料的短指令。
3. **真实降级**：同时连接一个已失效的 API key（由你自行填写）和一个正常账号；发送一条短消息，确认失效候选被跳过并标记，由下一个候选完成。

每个场景记录：任务 id、`modelRoute` 冻结的候选与档位、`modelUsage`（实际 provider / 模型 / 档位）、`calls` 表中该任务的行（预留次数、`fallback_reason`）、降级原因、界面标记截图。Faux 与真实结果分开写入本文件的新小节，并在完成后把 ROADMAP 对应行改为“已验证”。

## 真实模型验收（2026-10-24，MiniMax）

场景 1（普通聊天 `fast`）与场景 2（联网研究）通过，共 4 次请求；联网场景按策略版本 7 走 `fast`，不再是 `strong`。场景 3（真实降级）待用户填入失效 key。详见[真实验收记录](real-acceptance-20261024.md)。
