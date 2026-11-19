# 应用连接列表与行内详情 · 第三阶段验收

2026-11-19，基线 `26e797b9` 的工作副本。按[已确认的设置稿](../design/2026-11-04-visual-quality-baseline-design.md)复用设置分组、设置行、SDK 按钮、状态标签和提示。令牌和扫码表单继续在所属应用行内展开。请求、宿主登录会话、轮询退避和助手资源授权沿用原实现。

## 从设置入口实际操作

通过账户菜单 → 设置 → 应用连接，在隔离数据目录中运行 Dailybot 产品宿主和 Chromium。GitHub 上游返回合成鉴权结果，企业微信使用仓库的测试 CLI。手机验证使用浏览器视口。

| 操作 | 结果 |
|---|---|
| GitHub 输入无效令牌 | 安装接口返回 401，表单和遮蔽输入保留，焦点仍在“验证并连接”。原来位于列表末尾的原因已移到 GitHub 行内，提示“令牌无效或已过期，请重新填写后验证”。 |
| 更正后重试 | 延迟验证期间连续激活按钮，只发起一次验证。返回 200 后显示账号，焦点回到本行“重新填写”。刷新后仍已连接。进入表单再取消，焦点同样回到本行。 |
| 核对授权 | 连接目录响应没有回传合成令牌。逐个读取隔离宿主上的 Bot，GitHub 读取和写入资源授权均为空。资源选择仍位于助手详情。 |
| 断开与读回 | 点击“断开”，DELETE 返回 200，刷新后该应用显示“未连接”和“连接”。 |
| 扫码和取消 | 在企业微信展开高级设置后启动测试 CLI，实际宿主进入等待扫码，取消按钮获得焦点。点击取消返回 200，重新读取登录状态为已取消。 |

[改前交互记录](../../outputs/connections-phase3-20261119/before/results.json) · [改后 HTTP、焦点、授权与布局记录](../../outputs/connections-phase3-20261119/after/results.json)

## 同一账号和失败状态的三宽整屏

| 视口 | 已连接列表 | 验证失败详情 |
|---|---|---|
| 1280 × 900 | [改前](../../outputs/connections-phase3-20261119/before/connected-light-1280.png) · [改后](../../outputs/connections-phase3-20261119/after/connected-light-1280.png) | [改前](../../outputs/connections-phase3-20261119/before/failed-light-1280.png) · [改后](../../outputs/connections-phase3-20261119/after/failed-light-1280.png) |
| 1920 × 1080 | [改前](../../outputs/connections-phase3-20261119/before/connected-light-1920.png) · [改后](../../outputs/connections-phase3-20261119/after/connected-light-1920.png) | [改前](../../outputs/connections-phase3-20261119/before/failed-light-1920.png) · [改后](../../outputs/connections-phase3-20261119/after/failed-light-1920.png) |
| 375 × 900 | [改前](../../outputs/connections-phase3-20261119/before/connected-light-375.png) · [改后](../../outputs/connections-phase3-20261119/after/connected-light-375.png) | [改前](../../outputs/connections-phase3-20261119/before/failed-light-375.png) · [改后](../../outputs/connections-phase3-20261119/after/failed-light-375.png) |

- **入口是否重复？** 每行一个入口打开本应用的连接表单。同一时间展开一个表单。已连接行另有“断开”，直接执行断开。
- **名称和操作是否一致？** 令牌应用用“重新填写”，扫码账号用“更换账号”或“重新连接”。失败文案直接指向当前表单。资源授权保留在助手详情。
- **同屏是否有两套面板或按钮？** 三宽均为一个设置窗口，列表动作、表单提交和取消共用设置按钮。375px 下长账号完整换成两行，双按钮在账号下方靠右，单按钮仍与应用名同排。失败原因与重试按钮同屏。三宽及两种补充主题的页面横向溢出均为 0。[深色失败详情](../../outputs/connections-phase3-20261119/after/failed-dark-1280.png) · [自定义配色失败详情](../../outputs/connections-phase3-20261119/after/failed-custom-1280.png)

实施者和独立审阅代理均逐张复看最终六张整屏。首审提出的移动端账号过窄、失败说明仍指向旧设置名称两项均已修正并复验。

## 工程与浏览器回归

- 扫码专项覆盖启动、恢复同一宿主会话、切换连接器后的迟到响应、扫码与验证阶段取消，以及合成扫码成功后焦点回到“更换账号”。首次出码时曾测到取消按钮底边超出设置面板约 0.45px。给扫码表单预留滚动边距后，原有完整可见断言通过。
- 断开未完成的合成记录在设置中显示“断开未完成，请重试断开”，助手详情显示同一状态。三宽回归通过。按链接授权与撤销权限的现有专项回归通过。
- 类型检查、服务端、Web 和桌面构建通过。全量 Vitest 共 311 个文件、3487 项通过。隔离宿主的 IA 和 sweep 均通过。
- 交付范围为工作副本。验收使用本机隔离宿主和测试上游，未使用生产账号。仓库样式检查仍报告此前已有的 `docs/design/directions/workbench-next.build.mjs:66` 原型脚本行长超限。
