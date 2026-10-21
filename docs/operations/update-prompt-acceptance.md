# 更新提示与右栏空白验收 · 2026-10-21

状态：分支 `feat/update-prompt`，待合入 `main`；未发布。

## 起因

用户截图：升级通知是系统对话框，原样显示 GitHub Release 正文——`## 本次更新`、`[url](url)` 和一串英文提交标题，链接还指向当天按文件名排最后的那一页；助手详情顶部空出一段（约 80px）。

原因：
- 对话框只能显示纯文本，而 `scripts/release/notes.ts` 写的是 markdown 提交列表，“完整更新记录”取的是 `latestChangesPage`（当天文件名最大的一页），不是这一版的内容。
- 右栏在顶栏之下，桌面壳却又给它加了 `padding-top: var(--titlebar)`（28px）；“助手详情”没有标题，顶部那一行只有右侧两个圆按钮，左边空着。

## 改动

- 发布说明：`changeEntries` 读 `changes/index.html`，`releaseHighlights` 取上次 tag 以来新增的页面，`releaseNotes` 写成纯文本（“· 标题：说明”和“完整更新记录：<index 链接>”），没有新页面时写“这一版没有新的功能，只有修复和整理”。不再列提交标题。旧版客户端的系统对话框读起来也是干净的中文。
- 桌面壳：`update_prompt.rs` 打开本地窗口 `prompt.html`（capability 只给这个窗口三个命令：读信息、回答、打开链接），更新线程等待回答，关窗等于“稍后”；窗口建不起来时退回原来的系统对话框。只打开本仓库地址的链接。
- 页面：设计系统 token、深浅色；Return 更新、Esc 稍后；失败与运行中任务的提示放在按钮上方，不随列表滚走。
- 网页：去掉右栏多余的 28px；`SidePanel` 无标题时加 `untitled`，编辑与关闭浮在身份卡右上角。

## 验证

- `pnpm check`：通过（1425 项测试）；新增 `tests/release-notes.test.ts`（解析 index、只取新增页、纯文本无 markdown 与提交标题、无新页时的说明），`tests/navigation.test.ts` 断言无标题面板的 class。
- `cargo test`（desktop/src-tauri）：127 项通过，含 `update_prompt` 的三项（解析说明与链接、旧 markdown 说明不显示提交标题也不接受外部链接、只提正数的任务数）。
- 页面：Chromium 打开 `desktop/ui/prompt.html`，用替身 `__TAURI__` 注入信息：Return → `answer_update_prompt {accept:true}`，Esc → `false`，链接 → `open_update_notes`；浅 / 深色、带提示、无新功能四种截图。
- 网页：隔离宿主 `?shell=desktop`，头像距面板顶部从 90px（手机 62px）变为 24px；`e2e-ia` 三宽度通过，`e2e-sweep` 通过。

截图：[窗口浅色](../../outputs/update-prompt-20261021/prompt-plain-light.png) · [窗口深色带提示](../../outputs/update-prompt-20261021/prompt-notices-dark.png) · [无新功能](../../outputs/update-prompt-20261021/prompt-empty-light.png) · [右栏改前](../../outputs/update-prompt-20261021/panel-before-desktop-light.png) · [右栏改后](../../outputs/update-prompt-20261021/panel-after-desktop-light.png) · [1920](../../outputs/update-prompt-20261021/panel-after-wide-light.png) · [手机改前](../../outputs/update-prompt-20261021/panel-before-phone-dark.png) · [手机改后](../../outputs/update-prompt-20261021/panel-after-phone-dark.png)。

## 独立审阅

另一个代理只读审阅了分支（结论：修完再合）。已修：
- 无标题面板的按钮只在身份卡位于最前时浮起；错误提示、子页和例行任务编辑保留按钮行（[子页](../../outputs/update-prompt-20261021/panel-subview-desktop-light.png)、[编辑](../../outputs/update-prompt-20261021/panel-editor-desktop-light.png)）。
- 更新记录条目里的 `<code>` 与实体转成纯文字（原来 `2026-10-19-desktop-client` 这条会被静默跳过）；新增页面没进 index 时发布直接报错，不再写成“没有新的功能”。
- 提示窗口在等待时，菜单栏“更新到 x”“检查更新”把它带到最前，而不是什么都不做。
- 链接先解析：只接受 `https://github.com/lighters/Dailybot/…`，`..` 解析后再判断，带查询或片段的拒绝。
- 恢复演练测试去掉了不可能失败的断言，测试后清理可能残留的命令进程组；能力描述行缩到 140 字以内；页面去掉重复的兜底文案。
未改：标题里含“：”会被拆开（更新记录标题目前没有）。

## 三个问题

1. 两个控件去同一个地方：没有。窗口只有稍后、立即更新、查看完整更新记录；右栏仍是名字 → 助手详情、左栏 → 成果。
2. 名字和打开的东西一致：标题写版本号，“查看完整更新记录”打开更新记录总页。
3. 两套样式：窗口用设计系统 token 和主按钮样式（薄荷底、深色字）；右栏的圆按钮仍是 `.panel-round`。

## 限制

- 没有构建 Tauri 客户端点一遍真实更新：窗口在客户端里的标题栏样式、焦点与关窗行为只在代码和替身页面上验证。第一次真正看到它是从下一个版本更新到再下一个版本时（当前客户端仍用旧的系统对话框，但会读到新的纯文本说明）。
- 下载大小没有显示：更新清单不带大小。
