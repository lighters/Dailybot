# 桌面客户端与每日发布验收（R5-06 第一阶段）

日期：2026-10-19 · 设计：[desktop-client-release-design](../design/2026-10-19-desktop-client-release-design.md) 第 8.2 节 · 运行说明：[runbook](runbook.md#桌面客户端)

## 环境

- Apple Silicon，macOS 27，客户端未签名（ad-hoc），由用户在“隐私与安全性”中放行。
- 验收期间后台服务改用临时数据目录 `~/Library/Application Support/Dailybot-acceptance`，用户的 `Dailybot/personal` 未被读写（`product.sqlite` 最后修改时间停在切换前的 14:34）。验收结束后服务切回 `personal`，仍由客户端托管；临时目录、验收产生的快照与 `failed-*` 已移入废纸篓 `dailybot-acceptance-20261019/`。
- 没有发起真实模型请求。

## 发布

| 版本 | 结果 | 说明 |
|---|---|---|
| `v0.20261019.0` | ✅ 已发布 | 第 1 次：上传 70 MB 更新包时本机代理连接被重置，清理只删除了本次创建的草稿与 tag（已核对远端无残留）。第 2 次：`bundle_dmg.sh` 等待 Finder AppleScript 1839 秒后失败，没有任何远端操作；改为 `CI=true` 让 Tauri 传 `--skip-jenkins`（`fbc0eb0`）。第 3 次成功：4 个资产，tag 指向 `fbc0eb0`，`latest.json` 的下载地址为资产 API URL。 |
| `v0.20261019.1` | ✅ 已发布 | 第 1 次：前置检查时 `gh` 访问失败（网络瞬断），未做远端操作；重试成功，tag 指向 `f65242b`（含模型分档与首次连接模型提示）。 |
| `v0.20261019.2` | 已删除 | 回退验收专用：宿主入口改为立即退出，其余与正式构建相同并用同一私钥签名，tag 指向 `f65242b`（未改 main）。验收后删除 Release 与 tag，`releases/latest` 回到 `.1`。 |

签名私钥为空密码，`pnpm release` 全程没有交互提示。日志中没有出现 `--skip-jenkins` 的提示行，`CI=true` 是否生效未直接确认；之后两次构建 DMG 都正常完成。

## 结果（设计第 8.2 节）

| # | 项目 | 结论 | 证据 |
|---|---|---|---|
| 1 | 从 Release 页下载 DMG 安装，首次打开放行后可用；服务指向应用、版本正确 | ✅ 通过 | 用户在浏览器下载，应用带 `com.apple.quarantine`，在“隐私与安全性”中“仍要打开”；接管对话框确认后 `status` 为 `source: app`、`payloadRoot` 为 `/Applications/Dailybot.app/Contents/Resources/host`，健康正常，版本 `0.20261019.0`；带 quarantine 的应用内 Node 能被 launchd 正常拉起 |
| 2 | 发布 `.1` 后应用内更新，版本、数据与快照正确 | ✅ 通过 | 更新后应用与宿主均为 `0.20261019.1`（`f65242b`），健康正常；更新前创建的标记 Bot 仍在；生成快照 `pre-0.20261019.1-…`（0700，含三个数据库）与 `previous-app/`；`pending-update.json` 已清除 |
| 3 | 启动即失败的版本回退到上一版本，数据恢复 | ✅ 通过（发现问题 A） | 三轮均为：快照 → 安装 `.2` → 宿主退出码 1、60 秒确认超时 → 数据恢复（失败数据保留为 `failed-<时间>`）→ 应用换回 `.1`。最终应用与宿主为 `.1`、健康正常、标记清除、Bot 数据完整 |
| 4 | 令牌缺失、错误、断网时的状态 | ⏳ 未验证 | 只验证了已设置令牌的正常路径 |
| 5 | 更新中途强杀客户端后的恢复 | ⏳ 未验证 | 有单元测试（`rollback_interrupted_…` 等），未做真实强杀 |
| 6 | 关闭窗口、退出应用后 Routine 按时运行 | ⏳ 未验证 | — |

## 发现的问题

- **A. 回退后立即重新提示同一个失败版本（重要）**。回退回到 `.1` 后，下一次检查仍把 `.2` 当作最新版本提示更新，用户点“立即更新”就再次失败、再次回退，循环了三轮，直到删除 `.2` 的 Release。需要记住确认失败的版本，自动检查不再提示它（手动检查时说明“该版本更新失败过”）。
- **B. 每次换版本都弹钥匙串授权**。ad-hoc 签名每次构建都不同，钥匙串按签名授权，“始终允许”只对当前这一份应用有效；托盘启动时还会读取一次令牌。改进：用固定的签名身份（本机自签名代码签名证书或 Apple 开发者证书）签名；托盘只检查条目是否存在，不读取内容。
- **C. 更新入口只在菜单栏图标里**。用户找不到“更新设置…”；彩色图标在刘海屏上也容易被挡住。改进：应用菜单（Dailybot → 检查更新 / 更新设置）提供同样的入口，菜单栏改用模板图标。
- **D. 失败的更新会累积快照**。快照只在确认成功后清理，三轮失败后留下 4 份快照。
- **E. 首次打开时引导与“未连接模型”提示不够明显**（用户反馈）。界面整体改版在单独任务中进行。
- **E2. 更新结果只通过系统通知告知**。用户没有看到“已更新到 …”，也没有看到“更新失败，已回退到 …”：Dailybot 在“系统设置 → 通知”中被关闭，`notify()` 忽略失败，结果就此丢失。修复（分支 `fix/desktop-token-file`，**待复验**）：结果记入 `Dailybot Updates/update-result.json`，应用回到前台时弹一次对话框，关闭后删除，没看到的下次启动再显示；菜单栏更新状态行保留简短结果，直到发现新版本或手动检查；通知保留为额外渠道。单元测试覆盖四种结果的记录（`apply_failure_is_kept_as_a_result_to_show`、`confirmed_update_is_kept_as_a_result_to_show`、`completed_rollback_is_kept_as_a_result_to_show`、`failed_rollback_is_kept_once_not_on_every_halted_start`）、菜单栏短文本和保留规则。复验：关闭通知后完成一次成功更新和一次回退，两次都在回到前台时看到对话框，菜单栏显示结果；对话框出现前退出应用，下次打开仍会显示。

- **F. 点“立即更新”后没有任何可见变化，直到应用突然重启**（用户反馈，2026-10-20）。修复（分支 `feat/desktop-update-progress`，**待复验**）：更新窗口显示进度条和逐个步骤（下载进度来自更新插件的下载回调），菜单栏同步显示阶段；只有下载期间可以取消；失败显示在窗口中且只显示一次；重新启动后启动页显示确认与回退阶段。单元测试覆盖阶段顺序与下载进度事件（`apply_reports_each_stage_in_order`）、下载中取消不留下记录、快照、旧应用或结果（`cancelling_during_the_download_changes_nothing`）、失败步骤是最后一个上报的阶段、失败只在一处显示（`a_failure_is_shown_in_exactly_one_place`）、启动时的确认与回退提示，以及进度模型（`progress.rs`）。窗口在浏览器中用模拟数据检查过下载、大小未知、备份中、失败和已取消五种状态与启动页的确认阶段；真实应用中尚未运行。复验：下一次真实更新时观察进度窗口、菜单栏状态行、确认阶段；再发起一次更新并在下载中取消，确认没有快照、`pending-update.json` 和 `previous-app` 变化。

## 问题 A–D 的修复（2026-10-19，待真实复验）

| 问题 | 修复 | 已有证据 | 待复验 |
|---|---|---|---|
| A | 回退时把目标版本写入 `Dailybot Updates/failed-version`；自动检查跳过该版本（不通知、不弹窗），手动“检查更新”弹窗并注明上次失败，可重试；该版本确认成功后删除记录 | `cargo test`：`rollback_records_the_failed_version_and_a_later_success_clears_it`、`a_failed_version_is_offered_again_only_on_a_manual_check`、`retry_prompt_says_the_version_failed_before`、`failed_version_roundtrips_and_clears` | 发布一个启动即失败的版本，回退后等待自动检查不再提示；手动检查出现“上次更新失败”说明 |
| B | 菜单栏与更新设置只按属性查询钥匙串条目（不取内容），只有检查更新时读取令牌；`pnpm release` 用受信任的本机证书“Dailybot Local Signing”签名，缺失时警告并退回 ad-hoc | 用临时钥匙串（不在用户搜索列表中）验证：对访问控制为空的条目做属性查询，立即返回“存在”且无授权弹窗，缺失条目返回“不存在”；`tests/release-signing.test.ts`；当前已安装的 `.1` 指定要求为 `cdhash H"…"`（ad-hoc，随构建变化） | 用户创建证书后连续发布两个版本：`codesign -d -r-` 的指定要求相同且为 `certificate root = H"…"`；第二个版本更新后不再弹钥匙串授权（结果：指定要求稳定为 `certificate leaf = H"…"`，但仍弹授权；令牌改为文件保存，见“复验进展”） |
| C | 应用菜单“Dailybot”在“关于 Dailybot”下加入“检查更新”“更新设置…”，与菜单栏同名项共用处理；菜单栏改用黑色透明底的模板图标（`icons/tray-template.png`，36×36） | `cargo clippy`、`cargo test` 通过；图标渲染预览检查过 | 在已安装的应用里看应用菜单两项可用，菜单栏图标在深色和浅色菜单栏下都清晰 |
| D | 回退完成（旧版本启动并清除记录）后同样只保留最近 3 份快照；任何时候都不删除 `pending-update.json` 指向的快照，记录无法读取时不清理 | `old_app_after_rollback_prunes_old_snapshots_but_keeps_the_restored_one`、`prune_never_removes_the_snapshot_the_marker_names`、`prune_removes_nothing_while_the_marker_is_unreadable` | 多次失败更新后 `snapshots/` 不超过 3 份 |

这些修复没有在已安装的 `/Applications/Dailybot.app` 上运行，也没有发布新版本。

### 复验进展

- **A、D 已验证**（包含修复的基线 `.3` → 启动即失败的 `.4`，两者均为证书签名）：只回退一轮，`failed-version` 为 `0.20261019.4`，回到 `.3` 且健康正常，快照保留 3 份，菜单栏显示“上次更新失败”。之后删除了 `.4` 的 Release 与 tag，`releases/latest` 回到 `.3`。复验中发现问题 E2。

- `v0.20261019.2`（`7f0c069`）用本机证书签名：`Authority=Dailybot Local Signing`，指定要求为 `identifier "com.dailybot.desktop" and certificate leaf = H"d711d46e…"`（不再是 `cdhash`）。从 `.1` 应用内更新成功：应用与宿主均为 `.2`、健康正常、`personal` 数据完整、标记清除；更新后快照只保留 1 份（旧的验收快照已在此前移入废纸篓）。从 ad-hoc 的 `.1` 切换到证书签名的 `.2` 时按预期弹了一次钥匙串授权。
- `.2 → .3`（同一证书签名，指定要求相同，均为 `certificate leaf = H"d711d46e…"`）更新后仍弹钥匙串授权，B 未解决。原因：没有 Apple 团队 ID 时钥匙串的分区 ID 退化为 `cdhash`，“始终允许”只对这一份构建有效，固定证书只稳定了指定要求。处理：令牌改存 `Dailybot Updates/github-release-token`（0600 文件），旧钥匙串条目在第一次检查更新时迁移一次后删除（分支 `fix/desktop-token-file`，单元测试覆盖保存、迁移、迁移失败重试和清除）；证书签名保留。**待复验**：从 `.3` 更新到包含此修改的版本时最多弹一次授权（迁移读取），之后的更新不再弹出，令牌文件权限为 0600、钥匙串条目已删除。
- 独立只读审阅 `f1e6429` 后的补充修改：钥匙串旧令牌读取被拒绝或迁移失败时记下 `keychain-token-failed`，自动检查不再反复弹授权，菜单栏如实显示“自动更新未设置”，只有手动检查重试；手动重试失败版本后的“点此重试”入口在下一次自动检查后仍可用；令牌问题与保存/清除令牌会替换保留的结果行；结果记录写不进去时直接弹错误对话框。B 复验时另需观察：删除旧钥匙串条目（`SecItemDelete`）是否弹出授权——临时钥匙串上访问控制为空的条目删除时没有弹窗，但用户真实条目尚未验证。
- 应用菜单：已安装的 `.2` 二进制包含“检查更新”“更新设置…”，启动时注册了应用菜单；界面显示待用户目视确认（本会话没有桌面截图能力，`osascript` 无辅助功能权限，未授予）。

- **B、C 已验证**（`v0.20261019.4`，`a3705d1`，证书签名）：
  - B：从 `.3` 更新到 `.4` 并在 `.4` 里多次手动检查更新，全程只弹了一次钥匙串授权（迁移读取），之后不再弹出。`Dailybot Updates/github-release-token` 为 0600（93 字节，未读取内容），`Dailybot Updates/` 收紧为 0700，钥匙串条目 `com.dailybot.desktop / github-release-token` 已删除；删除旧条目没有额外弹窗。
  - C：用户截图确认应用菜单“Dailybot”下有“检查更新”“更新设置…”，菜单栏为单色模板图标，状态行显示“0.20261019.4 上次更新失败，不再自动提示；可以用“检查更新”重试”。
  - 版本号复用：真实 `.4` 与之前删除的回退测试版本同号，`failed-version` 仍记着 `0.20261019.4`，所以真实 `.4` 只能手动检查后更新（对话框说明失败过）；确认 `.4` 健康后 `failed-version` 被自动清除。以后的回退测试使用不会被正式发布占用的版本号。
- **E2 部分验证**：更新后 `update-result.json` 已清除（说明结果已展示并确认），但用户不记得是否看到“已更新到 0.20261019.4”对话框，界面上尚未目视确认；下一次更新时观察。

- **E2 已验证**：从 `.4` 更新到 `v0.20261019.5`（`4acca47`）后，用户看到了“已更新到 0.20261019.5”对话框（系统通知仍为关闭状态），全程没有钥匙串授权。

**复验需要包含修复的基线**：回退后接手的是旧版本，旧版本处理“已回退”并执行之后的自动检查。已安装的 `.1` 没有这些修复，从它出发的回退仍会再次提示失败版本、不清理快照，菜单栏启动时仍读取令牌。复验 A、D（以及 B 的菜单栏部分）的顺序：先发布并安装包含修复的版本 N，再发布启动即失败的 N+1，验证回退到 N 之后的行为。B 的签名部分另需用证书连续发布两个版本。

独立只读审阅（2026-10-19）后的补充修改：快照保护按目录名比较（`prune_protects_the_marker_snapshot_even_when_its_path_is_spelled_differently`）；令牌查询跳过认证界面，临时钥匙串在加锁状态下查询同样立即返回且无解锁窗口；`security find-identity` 执行失败时按“没有证书”处理并退回 ad-hoc（`findSigningIdentity` 测试）；手动“检查更新”后选“稍后”，本次运行内的自动检查保留“更新到 x”入口而不是改为“上次更新失败”。

## 隐藏标题栏（2026-10-19，待真实复验）

用户要求像 Grok Bot 一样去掉窗口顶部单独的标题栏，红黄绿按钮直接浮在内容上。

- 窗口改为 `titleBarStyle: "Overlay"`、`hiddenTitle: true`。
- 远程宿主页面没有任何 IPC 权限，不能用 Tauri 的 `data-tauri-drag-region`（它通过 IPC 调用开始拖动）。改为在窗口顶部 28pt 放一条透明的原生视图（`desktop/src-tauri/src/titlebar.rs`）：按住拖动窗口，双击缩放；能力文件不变。
- 客户端打开宿主时地址带 `?shell=desktop`，网页只在这时给顶部留出 28px：左栏内容从红黄绿按钮下方开始，顶栏、工作抽屉和详情下移；浏览器与手机布局不变。

| 检查 | 结果 |
|---|---|
| `cargo test` | 通过，含 `host_url_marks_the_page_as_running_in_the_desktop_shell` |
| `pnpm check` | 通过（含 `tests/shell.test.ts`） |
| 网页 | 临时数据目录的构建产物：带 `?shell=desktop` 时顶栏高 84px、380px 窄窗口的菜单按钮在 28px 以下；不带参数时顶栏仍为 56px |
| `pnpm tauri build --bundles app` | 通过（关闭更新包产物），`Dailybot.app` 249 MiB，二进制含 `DailybotDragStrip` 与 `?shell=desktop`；没有安装或启动 |

待复验：发布后在已安装的客户端里确认红黄绿按钮位置、顶部拖动与双击缩放，以及启动页的显示。

## 待完成

第 4–6 项；问题 F 的复验。在这些完成之前，ROADMAP 中 R5-06 保持“第一阶段已实现，待真实验收”。
