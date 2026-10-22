# 成果卡动作收敛验收（2026-10-22）

方向稿：[c3-result-actions.html](../design/directions/c3-result-actions.html)，用户 2026-10-22 选定“方案 1 · 两个主动作 + 更多”。对照板：[result-actions-board.png](../../outputs/result-actions-20261022/result-actions-board.png)。

## 改动

- `web/src/Deliverable.tsx`：成果卡页脚一行。左侧“成果候选 · N 字”（保存后“成果 · …”，第 2 版起加“第 N 版”），候选旁是文字按钮“保存为成果”；右侧“复制”“继续修改”（主按钮）“更多 ⋯”。
- “更多”菜单按稿排列：下载 Markdown、下载文档（HTML，可打印成 PDF）、存入资料、按此方式定时做｜预览与版本、导出工作记录｜不算成果（红字）。菜单一直在 DOM 里、关闭时 `hidden`，与消息工具条的“更多”相同；打开时焦点进入第一项，Esc 或点外面关闭并把焦点还给“更多”（复用 `useDismiss`）。
- 原来的“取消成果”改名“不算成果”并移入菜单；原来卡上平铺的“保存为成果”与“取消成果”两个按钮不再同时出现。已存入资料时菜单里是不可点的“已存入资料”。
- 删除不再使用的 `.deliverable-heading`、`.deliverable-kind`、`.deliverable-size`、`.deliverable-version`、`.deliverable-saved`、`.task-artifact-record` 样式；`CopyResultButton` 加 `idleLabel`，卡上显示“复制”，其他地方仍是“复制全文”。
- Design.md 成果卡与成果条的描述改为方案 1；用到旧按钮名或旧类名的 e2e 脚本（`e2e-results-workspace`、`e2e-result-library`、`e2e-results`、`e2e-routine`、`e2e-unbind`、`e2e.mjs`）改为先开“更多”。

不涉及接口、存储或权限；保存与“不算成果”仍走原来的 `PUT /api/tasks/:id/deliverable`。

## 验证

- `pnpm check`：通过（Tests 1757 passed）。新增 3 个静态渲染测试：页脚只有复制、继续修改、更多，其余 6 个动作只在菜单里；候选有“保存为成果”、“不算成果”只在菜单；每个动作名只出现一次。
- `e2e-ia.mjs`：1280 / 1920 / 375 通过，[ia-e2e.json](../../outputs/result-actions-20261022/ia-e2e.json) 的 `failures` 为空。
- `e2e-sweep.mjs`：无横向滚动、无小字、无控制台错误，[sweep.json](../../outputs/result-actions-20261022/sweep.json)。
- 场景脚本：`e2e-results-workspace`（保存、不算成果、预览与版本、HTML 下载、手机布局、焦点、延迟请求、SIGKILL 后状态）、`e2e-result-library`、`e2e-results`、`e2e-routine` 通过；`e2e-unbind` 在跑过 `e2e-routine` 的同一宿主上超时（计划已被改过），换新种子单独跑通过。
- 键盘：三个宽度下打开菜单焦点在“下载 Markdown”，Esc 后菜单关闭、焦点回到“更多”，菜单不超出视口。

## 三个问题

看过 [1280 卡片](../../outputs/result-actions-20261022/app-card-1280.png)、[1280 菜单](../../outputs/result-actions-20261022/app-card-menu-1280.png)、[1920 菜单](../../outputs/result-actions-20261022/app-card-menu-1920.png)、[375 卡片](../../outputs/result-actions-20261022/app-card-375.png)、[375 菜单](../../outputs/result-actions-20261022/app-card-menu-375.png)：

1. 有没有两个控件去同一个地方：卡片内没有，每个动作只有一处（测试也核对）。卡片下方的消息工具条另有一个“⋯”（表情、回复、更多里的“复制”），它的“复制”和卡上的“复制”复制同一段文字——这在改版前就存在（当时卡上叫“复制全文”），本次没有新增，记为后续：成果消息的工具条是否去掉“复制”。
2. 控件名字和它打开的东西是否一致：一致。“预览与版本”打开成果预览，“按此方式定时做”打开计划表单，“下载文档（HTML，可打印成 PDF）”下载的是 HTML。
3. 同一屏有没有两套样式的面板或按钮：没有。菜单用消息工具条“更多”的同一套 `action-menu more-menu` 样式；页脚按钮都是 `task-artifact-copy`，主按钮只多了实心薄荷底。375 宽度下页脚换成两行（状态一行、按钮一行），与稿的手机版一致。

## 限制

- 菜单项是普通 `menuitem`，没有方向键在项之间移动，与消息工具条的菜单一致。
- 另一个未合入分支 `fix/save-deliverable-single-entry`（统一两个“保存为成果”按钮的样式）改的是被本次取代的旧页脚，合入本次后它不再适用。
