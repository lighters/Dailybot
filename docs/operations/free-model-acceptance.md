# 内置免费模型验收记录

日期：2026-10-20 · 分支：`worktree-free-model-gateway-design` · 设计：`docs/design/2026-10-19-built-in-free-model-design.md` · 计划：`docs/plans/2026-10-20-built-in-free-model.md`

状态：**代码完成，未部署**。网关没有部署到任何服务器，没有向 MiniMax 发出过真实请求，也没有在实体手机上操作。下面所有结果来自假上游（`tests/fixtures/fake-anthropic.ts`）、假密钥 `sk-upstream-TEST` 和本机临时目录；它们不是真实模型成功的证据。

## 自动化检查

- `pnpm check --base main`（代码规则、类型检查、测试、构建）通过：113 个测试文件 / 1041 项测试，构建成功。

| 任务 | 范围 | 主要测试文件 |
|---|---|---|
| 1 | 网关存储：邀请码、设备、额度、上海自然日 | `tests/gateway-store.test.ts` |
| 2 | 网关 HTTP：Anthropic messages 转发、扣减与并发 | `tests/gateway-http.test.ts` |
| 3 | 网关入口与管理 CLI | `tests/gateway-admin.test.ts` |
| 4 | 宿主 provider、兑换/用量/断开接口、launchd 环境 | `tests/free-model.test.ts`、`tests/service-plist.test.ts` |
| 5 | 最后兜底路由与预算 | `tests/model-fallback.test.ts`、`tests/model-routing-policy.test.ts` |
| 6 | 免费模型卡片与用量行 | `tests/grokbot-ui.test.ts` |

## 关注点对照

| 关注点 | 证据 |
|---|---|
| 同一邀请码并发兑换只有一个成功 | `redeem is single-use under concurrent calls` |
| 客户端中途断开：释放并发名额，仍计入次数 | `client abort releases the concurrency slot and still counts` |
| 上海零点重置，UTC 零点不重置 | `quota resets at Shanghai midnight, not UTC midnight` |
| 网关不可达：用量显示不可用，路由按 `network` 降级，不要求重新授权 | `usage reports unavailable when the gateway is down`、`unreachable gateway falls back as network, not auth` |
| 令牌不出现在宿主响应中 | `device token never appears in host responses` |

## 浏览器验收（控制器执行）

构建产物 `node dist/server/app/server.js` 监听 127.0.0.1:4319，使用临时 `DAILYBOT_DATA_DIR` 和 `DAILYBOT_FREE_GATEWAY_URL=http://127.0.0.1:8788`；网关 `node dist/server/gateway/main.js` 监听 8788，使用临时 `GATEWAY_DATA_DIR` 和占位 `MINIMAX_API_KEY`；邀请码由 `gateway/admin.js invite Owner` 创建。**没有发送任何聊天消息，因此没有请求到达 MiniMax。** 构建对应提交 `3b6d200`，内置浏览器 800×600 与 375×812 手机预设。

- 欢迎卡与输入区提示在“可用且未连接”时显示“输入邀请码”，点击进入设置 → 用量与预算。
- 免费模型卡片排在首位，隐私说明显示在邀请码输入框上方；输入为空时“兑换”不可点。
- 错误邀请码返回 400，`role="alert"` 显示“邀请码无效或已使用”。
- 有效邀请码：卡片变为“已连接”，出现“断开”按钮；用量行为“免费模型今日已用 0 / 100 次 · 服务正常”；路由预览中强力 / 快速 / 经济三档都是 `dailybot-free`。
- 设备令牌（`dbf_` 前缀）不在 DOM 中，也不在 `GET /api/models` 响应中。
- `admin pause` 后刷新：用量行显示“… · 服务暂停”；375×812 布局正常，未见横向溢出。
- 停止网关：卡片仍为“已连接”，用量行显示“暂时无法读取免费额度”，没有旧数字。
- 网关停止时点“断开”：卡片回到“未连接”并显示邀请码输入框；`credentials.json` 不再含 `dailybot-free`。

浏览器没有覆盖（仅有测试）：聊天里的额度用完 / 服务暂停失败提示（需要真实经网关聊天）、“免费模型暂未开放”状态、需要重新授权状态。已知小问题：路由预览显示原始 id “dailybot-free · dailybot-free”，不是可读名称。

## 实现决定

- 网关放在本仓库 `src/gateway/`，作为独立进程使用独立数据目录，不与宿主共享数据库或锁。
- 网关把错误类型放在响应头 `x-dailybot-free-error`；宿主只在 `dailybot-free` provider 的响应上采信它。
- 只有 `user_quota_exhausted` 让路由在当前上海自然日跳过免费模型；`service_paused` 与 `global_quota_exhausted` 只跳过 15 分钟，运维暂停不会让用户一整天用不了。
- 宿主兑换请求体只有 `{code}`，设备名取本机 hostname。
- `routes.ts` 的错误处理现在在任意状态码下都显示 `AppError` 的文字；目前所有 5xx 的 `AppError` 都是静态中文文案，不含上游内容。

## 尚未完成

- 网关没有部署：服务器、域名、TLS、环境文件和 Owner 的 MiniMax 密钥均未配置；上线时间待 Owner 确认。
- 没有真实 MiniMax 请求，因此上游模型改写（`MiniMax-M3`）、`max_tokens` 上限、真实流式格式和 token 用量字段在真实上游下都未验证。
- 真实链路（宿主 → 公网网关 → MiniMax → 聊天回复）的聊天端到端验收未做；额度用完与暂停提示在聊天中的渲染未做。
- 没有在实体手机上操作；手机尺寸只有 375×812 的浏览器渲染。
- 通过 `pnpm service install` 把网关地址写入 launchd 只有 plist 单元测试，未在真实 launchd 下执行。

## 独立审阅

状态：**已完成**（2026-10-20，独立只读代理审阅 `89465bf..8b4ba63` 全分支，另对修复提交 `8b4ba63..8157408` 做了范围审阅）。

- 结论：密钥与设备令牌的去向、网关与宿主的错误约定、本机预算与网关计量、第三方响应不能改变免费模型状态、文档真实性均无问题；结论为“修复后可合入”。
- 必须修复的两项已修复并经复审确认：管理命令在数据目录不存在或 id 未知时不再报告成功（`88482c9`）；网关请求上游不再跟随重定向，避免把 MiniMax 密钥带到其他主机（`2306f54`）。
- 同批修复的次要项：等待上游响应头最多 60 秒；`max_tokens` 非正整数时在扣额度前返回 400；邀请码不区分大小写（`57ea4d2`）；更新记录措辞（`8157408`）。
- 留待以后：中途断开的流不记录已读到的 token 数；重复兑换不会撤销旧设备；网关地址无效时没有给运维的提示；设置页打开期间不刷新用量；路由预览显示原始 id `dailybot-free`。
- 尚未验证：MiniMax 实际接口对 `x-api-key`、`MiniMax-M3` 和转发的 `anthropic-beta` 的处理，需要在部署后的真实验收（计划 Task 8）中确认。
