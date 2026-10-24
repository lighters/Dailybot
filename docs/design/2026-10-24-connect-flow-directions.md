# 连接工作应用（#27）· 两个方向，等你选

日期：2026-10-24 夜 · 状态：**方向稿，等 Owner 确认**，没有改代码 · 方向稿：[connect.html](directions/connect.html)（`?dir=a&state=start|identity|scope|verify|done|expired|missing|changed`，`?dir=b`）· 截图：`outputs/connect-directions-20261024/`

**要解决的事**（issue #27，用户原话“链接的体验都不太好，都需要重新设计”）：现在用户的任务是“读这个项目出晨报”，产品却要他先去设置里理解令牌、再去助手详情里理解授权，两边都做完才能回到任务。方案文档 [2026-10-23-connector-onboarding-design.md](2026-10-23-connector-onboarding-design.md) 定了后端边界（复用 ConnectorService、账号隔离、状态文案），缺的是一份能看的交互稿。本稿只回答“用户在哪里、看见什么、点什么”，两个方向都沿用 Design.md 入口清单：连接账号在 设置 → 连接，给助手授权在 助手详情 → 连接，设置 → 权限 只看和撤销。

两个方向用同一个合成场景：用户对 Daily 说“每天早上 9 点按 Dailybot 这个 GitHub 项目出一份晨报……”，GitHub 还没连。

| | A · 任务里的连接卡（推荐） | B · 设置 → 连接 里的向导，聊天只指路 |
|---|---|---|
| 截图 | ![](../../outputs/connect-directions-20261024/a-start-desktop.png) | ![](../../outputs/connect-directions-20261024/b-wizard-desktop.png) |
| 用户在哪里 | 不离开任务。Daily 的回复下面是一张“连接 GitHub · 为了这项任务”卡，四步：账号 → 这项任务要读什么 → 读一次试试 → 回到任务；每步一个状态（等你操作 / 已完成 / 还没到）和一个按钮 | 回复只写一句“到 设置 → 连接 → GitHub 按向导连好，再回来告诉我”；向导是设置里的四步页（账号 → 选仓库 → 读一次试试 → 完成） |
| 按钮打开什么 | 第 1 步打开 **设置 → 连接 → GitHub** 的同一个表单（顶部写明路径）；第 2 步打开 **助手详情 → 连接 → GitHub** 的同一个选择框；第 3 步由宿主用已授权的仓库只读一次，结果写回卡上；第 4 步“继续”把原请求再发一次 | 向导内完成；连好后用户自己回到聊天重说一遍 |
| 入口清单 | 不新增入口：卡上的按钮是“跳到同一个去处”（与成果卡的“定时做”、聊天里的“去开启”同类），面板与设置都还是各自唯一的入口 | 不新增入口；设置 → 连接 → GitHub 从“一个表单”变成“四步向导” |
| 账号已连、助手没授权 | 第 1 步直接显示“已连接 · lighters”，卡从第 2 步开始；用户清楚“连了账号 ≠ Daily 能读这个项目” | 向导从第 2 步开始；但用户要先知道去设置 |
| 失败与恢复 | 都在同一张卡上：授权失效 → 第 1 步“重新连接”，第 4 步的计划写“已暂停”；缺权限 → 第 3 步写缺哪一项、去 GitHub 补、“再试一次”，不用重连；换了账号 → 第 1 步写换成了谁、旧授权已清空，第 2 步重新选；取消 → 卡停在当前步，原连接不变 | 在向导里显示同样的文案；但用户已离开任务，恢复后要自己找回那条消息 |
| 手机 | 卡照常显示，第 1 步写“请在运行 Dailybot 的电脑上连接；连好后这里会更新”；连好后在手机上能看到第 2–4 步的结果 | 手机上同样不能连接，只能看状态 |
| 风险 | 聊天里又多一种卡；卡与设置、详情三处显示同一个连接状态，要由同一后端事实驱动（卡只读投影，不自己存状态） | 和现在差别小，用户反馈的“先理解平台再回任务”没有解决 |

**推荐 A**：把 issue 里要求的“从具体任务识别应用和所需资源、区分账号已连接与助手能读这个项目、串起身份确认 → 资源范围 → 一次只读验证 → 回到原任务”放在用户已经在的地方；每一步仍然打开现有的唯一去处，没有第二套连接界面。Grok Bot 的做法也是在对话里给出连接卡（10-23 调研：`grok_bot_scm_connect_card`、`plugin_add_opens_sign_in` 开关，官方未说明细节，属推断）。

**各状态截图**（方向 A，1280）：[start](../../outputs/connect-directions-20261024/a-start-desktop.png) · [identity](../../outputs/connect-directions-20261024/a-identity-desktop.png)（打开设置 → 连接 → GitHub 的表单）· [scope](../../outputs/connect-directions-20261024/a-scope-desktop.png)（打开助手详情 → 连接 的选择框）· [verify](../../outputs/connect-directions-20261024/a-verify-desktop.png) · [done](../../outputs/connect-directions-20261024/a-done-desktop.png)（回到任务，晨报与计划卡）· [expired](../../outputs/connect-directions-20261024/a-expired-desktop.png) · [missing](../../outputs/connect-directions-20261024/a-missing-desktop.png) · [changed](../../outputs/connect-directions-20261024/a-changed-desktop.png)；手机 375：[start](../../outputs/connect-directions-20261024/a-start-phone.png) · [identity](../../outputs/connect-directions-20261024/a-identity-phone.png) · [done](../../outputs/connect-directions-20261024/a-done-phone.png)；1920：[start](../../outputs/connect-directions-20261024/a-start-wide.png)。方向 B：[桌面](../../outputs/connect-directions-20261024/b-wizard-desktop.png) · [手机](../../outputs/connect-directions-20261024/b-wizard-phone.png)。

## 选定 A 之后要做的（按卡片拆，不在本稿内实现）

1. **卡的来源**：主助手在准入时识别“这条请求需要某个工作应用”（先只做 GitHub：请求里出现仓库链接、`owner/name` 或“GitHub 项目”），而该应用未连接或当前助手没有这项任务要的仓库授权 → 产生一张 `connect` 类型的卡（与提议卡同一机制，`src/tasks/proposals.ts`），不调用模型。卡是只读投影：每步状态来自 `ConnectorService`（安装记录、授权、最近一次只读检查），不另存状态。
2. **按钮**：第 1 步 `openSettings('connections', 'github')`，第 2 步 `openPanel('details')` 的连接子页并预选这项任务的仓库（粘贴链接已有 R2-18），第 3 步调用现有的资源检查（`assertOpenable` / `GET /api/connectors/:id/resources`）只读一次并把摘要写回卡，第 4 步用原消息的冻结输入重发（沿用 #37 的重发路径），计划卡照常由模型提出。
3. **状态映射**：`needs_reauth` → expired；检查返回 `forbidden`/缺权限 → missing（文案按连接器的权限提示，GitHub 已有“令牌缺少这类数据的权限”）；换账号（`changedIdentity`）→ changed（授权已清空、计划已暂停都是现有行为）。
4. **手机**：卡照常渲染；第 1 步按钮在非本机访问时替换为说明（现有 loopback 规则）。
5. **验收**：Design.md 入口清单加一句“连接卡的按钮跳到同一去处”；`tests/navigation.test.ts` 不变；新增 e2e：未连接 → 卡 → 连接（假连接器宿主 `connector-edit-host.mts`）→ 选仓库 → 读一次 → 继续；expired / missing / changed 三个状态各一张截图；1280 / 1920 / 375。真实 GitHub 走一次由你在产品里完成（不借用其他应用凭据），之后才恢复 #3 的晨报闭环。

## 需要你决定

1. 方向 A 还是 B（或 A 但不要第 3 步“读一次试试”）。
2. 第 4 步“继续”是自动重发原请求，还是只提示你再说一遍。
3. 首个平台按 #3 仍是 GitHub（lighters/Dailybot）；企业微信 / 飞书的卡复用同一结构，只是第 1 步换成扫码。
4. 这张卡要不要出现在“待处理”面板里（它等你操作，但不是确认/回答）。
