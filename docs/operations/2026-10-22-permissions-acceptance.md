# R2-16 权限总览验收（2026-10-22 夜间）

范围：[ROADMAP R2-16](../../ROADMAP.md)、[backlog 卡片](../plans/roadmap-backlog.md#r2-16--p1--依赖-r1-07--权限总览)、[Design.md 入口清单与设置](../../Design.md#入口清单)。状态：**离线已验证**（Faux / 隔离宿主 / 合成数据），未在真实连接器账号上撤销。

## 做了什么

- 设置新增分区“权限”（在“连接”之后，`#settings/permissions`）。每个未归档的助手一组（主助手在前，隐藏的助手也列出），列出：读取公开网页与联网搜索（开启时）、每个连接器的每个已授权资源、每个已启用的技能；每项一个“撤销”。没有任何授权的助手写“没有授予任何权限”。最后一组“这台电脑”写执行模式（对所有助手生效），不是“关闭”时有一个“关闭”，只在这台 Mac 上可操作。
- 本机应用权限（日历、提醒事项）还没有接入（R2-15 / R6-04），不显示这一组，不放假开关。
- 只读接口 `GET /api/permissions`（`src/bots/permissions.ts`）：助手用 `listWhere('bot', { status: ['active'] })`，连接器授权用新的 `ConnectorService.grantsFor`（`listWhere('connector-grant', { botId })`），网页能力与技能读各自已有的服务。不另存任何权限数据。
- 撤销调用已有接口：网页 `PATCH /api/bots/:id/capabilities`（`expectedRevision`）、技能 `PUT /api/bots/:id/skills`（`expectedRevision`）、电脑 `PUT /api/computer/settings`（`execution: 'off'`，仅本机）、连接器 `PUT /api/bots/:id/connectors/:connectorId`。
- 连接器授权接口的两处兼容扩展（无存储变化）：
  1. 可选的 `expected`（撤销前看到的资源列表）：当前授权与它不同（集合比较）时返回 409“授权已在别处修改，请刷新后再改”，不会把别处刚加上的授权一并删掉。助手详情的选择器不发这个字段，行为不变。
  2. 已授权的资源不再重新向服务核对，只核对新增的资源。这样令牌失效或服务不可用时也能撤销（缩小授权）；新增资源仍然逐个核对。
- 授予仍只在助手详情 → 能力（读网页、技能、连接）和设置 → 电脑；权限页没有开关、选择器、复选框，也没有去助手详情的按钮或链接（Design.md 设置分区表写明）。

## 验证

| 证据 | 结果 |
|---|---|
| `tests/permissions.test.ts`：总览只投影现有记录、主助手在前、归档的不列；在总览撤销网页 / 仓库 / 技能后，助手详情读的同一组接口立即一致，下一次任务冻结的 `capabilities`、`connectorGrants`、`skillSnapshot` 不再包含该项，撤销前已提交的任务保持原样；从过期总览撤销三类都返回 409，别处的新授权保留 | 3 通过 |
| `tests/connector-service.test.ts`：服务返回 502 时仍能缩小授权、新增仍被拒；`expected` 过期返回 409；`grantsFor` 带名称与状态、略过空授权 | 新增 3，全部 11 通过 |
| `tests/navigation.test.ts`：`SETTINGS_SECTIONS` 与 Design.md 设置分区表的顺序、名称一致；权限页只有“撤销 / 关闭”按钮，没有 `role="switch"`、链接或 `.bot-heading` | 通过 |
| `tests/settings.test.ts`：分区列表含“权限” | 通过 |
| `scripts/e2e/e2e-ia.mjs`（新增 Rule 5：分区名唯一、权限只命名一次、无授予控件、按钮只有撤销 / 关闭），隔离宿主 4406、`seed.mts` | 退出码 0，1280 / 1920 / 375 |
| `scripts/e2e/e2e-sweep.mjs`（分区列表加 `permissions`），同一宿主 | 退出码 0；无横向滚动、无小于 11px 的文字、无控制台错误 |
| `scripts/e2e/e2e-permissions.mjs`（新），隔离宿主 4406、`seed-permissions.mts` 合成授权（GitHub 两个仓库、飞书一个群、IMAP 令牌失效的 INBOX、两个技能、一个关掉网页的助手） | 退出码 0：1280 / 1920 / 375 浅色与 1280 深色；撤销 `acme/handbook` 后该行消失、无错误，接口读回 `['acme/widgets']`，助手详情 → 连接写“可读写 1 个仓库：acme/widgets” |

截图与 JSON：[`outputs/permissions-20261022/`](../../outputs/permissions-20261022/)（`permissions-{desktop,wide,phone,desktop-dark}[-end].png`、`permissions-revoked-*.png`、`ia-权限-*.png`、`sweep-settings-permissions-*.png`）。

Chromium：playwright-core 1.58.2 + 本机已有的 chrome-headless-shell（remotion 缓存），未使用日常 Chrome。

## 界面改动的三个问题（本人看过 1280、1920、375 浅色与 1280 深色截图）

1. **有没有两个控件去同一个地方？** 没有。“权限”在设置左栏只出现一次；页内没有去助手详情、设置 → 电脑或连接的按钮或链接，只有文字说明“在助手详情 → 能力里打开”。每个授权项只有一个“撤销”。
2. **控件名字和它打开的东西是否一致？** 一致。分区按钮“权限”打开标题为“权限”的分区；“撤销”只撤销这一行（读屏名写明助手与项目，如“撤销Daily的GitHub仓库“acme/handbook””）；“这台电脑”里的“关闭”把执行模式改为关闭。
3. **同一屏上有没有两套样式的面板或按钮？** 没有。全部沿用设置的 `settings-group` / `settings-card` / `settings-row` 与 `settings-button`，与通知、电脑分区同一套；深色下边框与文字取同一组 token。

观察（未在本次修改）：手机宽度下设置顶部的分区胶囊行可以横向滚动，打开 `#settings/permissions` 时当前的“权限”胶囊只露出一半，没有自动滚到可见处；“通知”“用量与预算”“更新”也有同样情况，属于设置对话框已有行为，记为后续小修。

## 限制

- 连接器资源显示的是授权里保存的 id（如 `chat:oc_…`），与助手详情的“可读写 N 个…”一致；显示群名、页面名需要联网读取，没有做。
- 连接器授权本身没有 revision；并发保护靠 `expected` 资源列表比较。助手详情的选择器仍不发 `expected`（后写覆盖，行为不变）。
- 连接器撤销对正在运行的任务也立即生效（`grantedNow` 按当前授权检查）；网页与技能是提交时冻结，正在运行的任务保持原样。
- 真实连接器账号、真实 Mac 客户端里的撤销未验证。
