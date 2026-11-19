# 模型服务设置页 · 第三阶段首批验收

2026-11-19，基于 `26e797b9` 的工作副本。以[已确认的设置稿](../design/2026-11-04-visual-quality-baseline-design.md)为参照，使用现有设置行、设置分组、SettingsButton 和 SDK Select。实际可选模型、保存的默认值、账户授权、请求预算及重试处理沿用原流程。

## 用户实际操作

使用隔离数据目录和 Chromium，从设置进入模型服务。样例提供方为本机测试网关，故障及延迟由夹具控制。截图对应同一组已连接、连接失败与键盘选择状态，未用生产账户。专项验收的网关目录读取 3 次，模型推理和真实请求账本用量均为 0。

| 流程 | 实际结果 |
|---|---|
| 查看服务、进入目录 | 未连接时默认模型控件禁用；查找无结果有文字提示。键盘可聚焦服务行并打开详情，浏览和搜索不请求上游。返回总览后“管理”指向对应服务。 |
| 连接失败后重试 | 给首个请求加延迟并连续激活主按钮，仅发出一次 POST。HTTP 503 后地址和遮蔽的密钥均保留，连接未保存。重试返回 200，总览及 API 均读回已连接。 |
| 默认模型 | 键盘展开选择器，Escape 只收起列表并返回选择器。选择长模型名后 PUT 返回 200，刷新后仍选中同一模型。切回自动选择成功。 |
| 刷新、断开、读失败 | 手动刷新目录 200，断开 200，读回对应状态。首屏读取故障后可用“重新读取”恢复总览。 |
| 免费模型 | 在 375px 宽度用隔离网关实际兑换。空码不能提交，隐私说明在输入前；延迟时重复操作只发出一次请求。无效码 400 后输入保留；换有效码 200，重载后可见已连接与当日额度。断开后读回未连接。 |
| 通用 API Key 与企业授权 | 仓库专项脚本通过实际产品 HTTP 和合成供应方覆盖验证失败保留输入、验证成功返回聊天、企业码无效、激活及停用。 |

[改前交互记录](../../outputs/models-phase3-20261119/before-evidence.json) · [最终 19 项交互、回执和控件尺寸](../../outputs/models-phase3-20261119/after-evidence.json) · [免费模型 7 项交互](../../outputs/models-phase3-20261119/free-evidence.json)

## 三宽截图

| 视口 | 已连接服务总览 | 连接失败详情 |
|---|---|---|
| 1280 × 900 | [改前](../../outputs/models-phase3-20261119/before-overview-1280.png) · [改后](../../outputs/models-phase3-20261119/after-overview-1280.png) | [改前](../../outputs/models-phase3-20261119/before-failure-1280.png) · [改后](../../outputs/models-phase3-20261119/after-failure-1280.png) |
| 1920 × 1080 | [改前](../../outputs/models-phase3-20261119/before-overview-1920.png) · [改后](../../outputs/models-phase3-20261119/after-overview-1920.png) | [改前](../../outputs/models-phase3-20261119/before-failure-1920.png) · [改后](../../outputs/models-phase3-20261119/after-failure-1920.png) |
| 375 × 900 | [改前](../../outputs/models-phase3-20261119/before-overview-375.png) · [改后](../../outputs/models-phase3-20261119/after-overview-375.png) | [改前](../../outputs/models-phase3-20261119/before-failure-375.png) · [改后](../../outputs/models-phase3-20261119/after-failure-375.png) |

- **是否有两个控件通往同一处？** 总览只有一个“添加服务”入口和一个默认模型选择器。每条已添加的服务仅有一个对应的“管理”动作。
- **名称和去处是否匹配？** “添加服务”打开可搜索目录，“管理”打开该服务的现有连接详情，“模型服务”返回总览。单服务详情直接显示提供方名称。
- **同屏是否有两套面板或按钮？** 保留单设置窗口。提交和取消沿用两种既有按钮样式，返回保持导航形态。提示贴近失败操作，标题和说明左沿对齐。三宽页面横向溢出均为 0；“检查并连接”和“取消”的点击高度从 36px 增至 44px。
- 最终六张整屏已由实施者和独立代理复看。在 375px 视口，失败后的两个输入、操作与错误提示能同屏阅读；选择器中的长模型名能换行完整展示。另验了深色、自定义配色和焦点显示。[手机选择器](../../outputs/models-phase3-20261119/after-selection-375.png) · [深色](../../outputs/models-phase3-20261119/after-dark-1280.png) · [自定义配色](../../outputs/models-phase3-20261119/after-custom-1280.png)

## 工程验证

类型检查、服务端与 Web 构建通过。Vitest 全量 311 个文件、3486 项通过。隔离浏览器回归覆盖 workspace-models、magpie、enterprise、connect-model、first-run、connect-dialog-state、IA 及 sweep。手机按 Chromium 视口验证。独立审阅核对了默认模型、连接提交、取消、错误恢复和重试处理，并复验了修正后的缩进及三宽截图。交付止于工作副本；仓库增量样式检查仍有既有原型脚本 `docs/design/directions/workbench-next.build.mjs:66` 的超长行。
