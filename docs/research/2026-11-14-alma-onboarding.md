# Alma 首次使用研究：欢迎体验不等于模型就绪

日期：2026-11-14。Dailybot 基线 `0691d464`。
用户目标：去掉产品中的“模拟模式 · 回复不是真实模型”，参考 [Alma](https://alma.now/) 的 onboarding。

**本轮是研究与落地设计，不是已实现或生产发布。** 官网/文档已读取并用隔离Chromium打开查看，
公开安装包已核验后静态分析；
未安装或运行 Alma，未读取其用户目录、凭据、聊天或登录态，未发起真实模型请求。

## 1. 结论

不要只隐藏提示而保留假回复。Dailybot 应把首次使用从“先模拟聊、再解释不是真的”改为：

**简洁欢迎 → 连接一种模型服务 → 回到原工作。**

未连接是一种正常、可恢复的准备状态，不是模拟聊天模式。浏览旧聊天、创建助手、准备草稿可以继续；
需要模型的新任务必须由宿主明确阻止准入，不能静默生成 Faux 回复。

借鉴 Alma 的单步聚焦、状态可恢复和可选权限，但不复制长动画、音乐、手选工具模型或过早申请系统权限。
Dailybot 自动选档、Pi Durable、预算、工具授权和现有 Grok 风格聊天/Page 方向保持。

## 2. 来源与可信级别

| 来源 | 本轮实际看到的内容 | 不能据此声称 |
|---|---|---|
| [官网](https://alma.now/) | 全模型、skills/MCP、browser、memory、artifacts、herdr GUI 及手机配对的公开说明 | Dailybot 已支持这些功能；Alma 真实执行成功 |
| [英文快速开始](https://alma.now/docs/guide/quick-start) | 聊天前配置服务商；接着配置 Tool Model、选择聊天模型、开始聊天，其他能力可选 | 这就是当前安装包逐屏的首启向导 |
| [中文快速开始](https://alma.now/docs/zh/guide/quick-start) | 相同配置先后关系；把后台模型与聊天模型分开 | 模型示例及术语均为最新产品策略 |
| [服务商文档](https://alma.now/docs/providers/) | 添加服务商、获取模型目录、显式 Test；连接与测试分开 | 保存或目录读取即已成功生成回复 |
| [公开发行 0.4.607](https://github.com/yetone/alma-releases/releases/tag/v0.4.607) | 本轮下载的 arm64 ZIP，核对 GitHub size/digest 后只读分析 renderer | 当前用户机器已安装/操作此版；源码开源 |

文档中的模型示例可能落后于产品；本报告只借其流程，不采用示例模型作为 Dailybot 默认模型。
官网链接的是发行仓库，不能因此称 Alma 完整产品源码开源。

## 3. 当前安装包的实际首启结构（静态确认）

`renderer/assets/mermaid-NA5CF7SZ-BlJdeCLw.js` 中的入口组件 `dLi` 读取持久设置：

1. 首次未完成欢迎：显示 `gIi`。
2. `gIi` 先问能否播放声音：**播放声音 / 静音继续**。
3. 接着显示背景视频、Alma 品牌与短标语，再出现 **Start Now**。空格可以推进展示阶段。
4. 完成后保存 `onboarding.dismissed`。
5. macOS 未完成权限介绍时显示 `bIi`，可在这里授予权限，也可继续、以后在设置处理。
6. 保存 `permissionsDismissed` 后进入主界面；回访不应重复完整介绍。

`generative-ui-block-HqFZ7EwF.js` 的中英文语言资源与上面组件调用相互印证。
欢迎页和权限页没有组成“欢迎→服务商→模型”的统一首启向导；模型配置由其他流程承担。
因此本次 **Dailybot 的三段流程是适配建议，不是 Alma 逐屏复刻**。

### 可借鉴

- 开始前尊重用户环境与选择；不擅自播放声音或自动授权。
- 一屏一个主要目标，不把设置清单、能力宣传、错误恢复都压到输入框附近。
- 介绍完成与实际能力就绪分开持久化，回访不重复介绍。
- 可选权限可跳过，之后再从统一设置管理。
- 文档明确先连接服务商，再开始真实聊天。

### 不照搬

- 长时间品牌过场、外部视频/音乐加载：Dailybot 首次目标是尽快开始一项工作。
- 单独选择 Tool Model 与每次手选聊天模型：保留 Dailybot 自动档位路由。
- 首启申请辅助功能、录屏或文件范围：Dailybot 尚未接入的能力不展示授权假按钮，现有工具按实际使用再授权。
- 把“Everything stays on your machine”直接套为隐私承诺：Dailybot 模型/搜索会发送必要内容给对应服务，须如实说明。
- herdr、CLI、MCP 或跨设备平台：与这次首次模型连接无关，不扩大范围。

## 4. Dailybot 当前为什么会出现这条提示

| 当前实现 | 含义 |
|---|---|
| `web/src/ModelStatusNote.tsx` 的 `SimulationStrip` | 单聊/群聊在 `mode === simulation` 时显示底部提示 |
| `src/api/routes.ts` 的 `/api/status` | 未连接路由时直接投影为 simulation |
| `src/models/service.ts` 的 `selection()` | 没有旧选择时默认返回 Faux |
| `src/tasks/service.ts` 的 `freezeModel()` | 无真实路由仍冻结旧选择/Faux，任务不是只在前端被模拟 |
| `web/src/ChatMessages.tsx` 的 Welcome | 首屏一边邀请开始工作，一边要求连接；未连接仍可提交消息 |

所以仅删除 `SimulationStrip` 会让未连接任务继续产出模拟回复、又失去真实性说明，不可作为完成。

## 5. 旧未完成分支的教训

原 `hold/combined-onboarding-20261114` 的混合改动保留在本机归档，不直接合并：

- 企业授权失败后不应清空输入。
- 不保存待连接时的旧 `sendContent` 闭包；连接完成不能悄悄发送到已离开的会话。
- 本轮优先 **连接后返回草稿，用户再次发送**，避免在授权回调中引入隐式成本/执行。
- 旧模拟任务的恢复不能清空 `conversationId`，也不能升级后被改成真实请求。
- 不顺带把 `dailybot.simulation` 改名；扩展标识与历史冻结模型属于兼容合同。
- 目标、待处理、成果导航与本轮无关，不带入旧导航删除方案。

设计和验收合同见[真实工作入门设计](../design/2026-11-14-real-work-onboarding-design.md)。

## 6. 复查锚点

- 公开包：`alma-0.4.607-mac-arm64.zip`，227166453 bytes。
- SHA-256：`ed1c190f45268e7c5b2aa9d6b929409fa3997f0792bef48ee249ef0906bfb5dd`，与 GitHub digest 一致。
- renderer 流程 chunk SHA-256：`a878841bf5f0f35ee1224be57cd471f422bf0216968b3a2e3b518d6df15217d6`。
- 语言资源 chunk SHA-256：`701eeb5d56ed9387016bae470c21e71d69afe692fa805e6e97889fb7abac6bcf`。
- 英文快速开始 HTML SHA-256：`cff1c1f46bbae2c64922e0115cfe70ae4c0f1285651fddb0aad5b40809309e13`。
- 中文快速开始 HTML SHA-256：`5960e1ff3d85ea443716d2cf7f1c28c98b13db12ca93f32f215895e7c1858846`。

临时下载/选择性格式化副本：`/tmp/dailybot-alma-research-20261114/`；不提交目标产品完整包或源码。
未做 Alma 首启动态演练、真实账号连接、权限授予或真实回复验证；上述静态结论不能替代它们。
