# Review #79 后端待决项修复验收（2026-10-27）

- 分支：`fix/review-79-backend`，基线 `origin/main` `1bccf9e`。
- 来源：PR #79（每日审阅 2026-10-27）“待决”第 4–8 项；夜间计划 [2026-10-27-night-iteration](../plans/2026-10-27-night-iteration.md)“1 · 修复批”。
- 状态：本地提交并推送到分支；未合入 main，未发布。没有调用真实模型（全部用 Faux）。

## 修复内容

| 项 | 提交 | 问题 → 现在 |
|---|---|---|
| 6 连接器卸载恢复 | `216a948` | 启动时补完断开、删除密钥失败：以前删掉变更记录并标成待重连，断开意图丢失、密钥留在磁盘。现在保留变更记录，下次启动再试，不标待重连，期间拒绝使用。 |
| 6 复审 | `f6b8c7a` `8516257` `f6a1c4a` | 断开未完成时设置 → 连接和助手详情 → 连接写“断开未完成，请重试断开”（`DISCONNECT_PENDING`），设置保留“断开”，助手详情只给“去连接”；使用时以同一句拒绝。重新连接在写密钥前失败时，把被它覆盖的断开记录放回去。 |
| 5 交办拒绝的名字 | `c137d1a` | “让小说家写诗”以前回“没有找到叫「小」的助手”。第二个字是单字动词时，后面还有边界就不在这里截断：小说家、小查理、小看板完整引用；“让甲说笑话”仍是「甲」。 |
| 7 联网关闭时的命令识别 | `016d6b9` `9ed01e8` `e0d4f57` `5ff210c` `8580b9f` `1facfb5` `a59ebaa` | 见下面“联网关闭时的命令规则”。 |
| 7 复审 | `3f25750` | Vite 开发服务器固定在 5173（`strictPort`），不会挪到命令检查不认识的端口。 |
| 4 循环守卫 | `6a852ed` `a964fb0` | 错误结果本身不再算拒绝：网页超时、5xx、命令失败可以第三次再试（请求预算已限制次数）。产品层的拒绝仍然算：`{ rejected: true }`、命令被拒（`status: 'denied'`）、交办全部被拒；等用户回答时的 run_command、记忆 / 技能 / 资料 / 提问 / 职责 / 聊天检索工具的 AppError、连接器的 `ConnectorRefusal`（连接正在更新、断开未完成、需要重新连接、未授权）都改为 `{ rejected: true, reason }`。 |
| 8 共用记忆 | `9f9d697` | 去掉“大家”：“帮我让大家记住周五开会”不再出共用记忆卡；“所有助手 / 每个助手 / 全部助手 / 各位助手都记住…”照旧。 |

## 联网关闭时的命令规则（最终）

1. 以下都算联网：curl / wget 带网址或主机、nc / ncat / socat / telnet / ssh 等客户端（不论目标）、git clone（远端来源）/ fetch / pull / push / ls-remote / remote update / submodule update / lfs pull / lfs fetch、pip install / download（`--no-index` 只豁免没有显式远端 URL 的本机来源）、npm install / i / ci / add / exec、pnpm install / i / add / dlx、yarn install / add / dlx、npx / pnpx / uvx / bunx、内联代码加载联网模块（含 `__import__("requests")`）。
2. 本机回环例外只有两种：ping 只指向回环地址；`curl -q --noproxy '*'`（`-q` / `--disable` 必须是第一个参数，curl 才不读 `~/.curlrc`，见 `man curl`；`--noproxy '*'` 明确禁用代理，不能再用其他值覆盖它）的简单请求。wget 没有例外（默认跟随跳转）。
3. curl 只能用白名单选项：`-s -S -f -i -I -v -k`、`-X GET|POST|PUT|HEAD`、`-H`（不能设 `Host:`）、`-d` / `--data` / `--data-raw` / `--json`、`-o`、`-w`、`-m` / `--max-time` 及其长写法；短选项只能组合不带值的，值不能连写。其余（`-L`、`-x`、`-K`、`--url=` 等）都算联网。
4. 每个目标都必须是 127.0.0.0/8、localhost、::1 上的 http(s) 地址，且不是 Dailybot 自己的端口：本宿主实际监听的端口（`server.ts` 传入 `listenPort`）、4317–4336 和 5173。省略端口按 80 / 443。
5. 命令行任何地方设置 `*_proxy` / `CURL_HOME` / `WGETRC`、提到 `.curlrc` / `.wgetrc`，或出现 `$`、反引号，都没有例外；网址里有 `?`、`*`、`[`（shell 可能把它当通配符展开成另一个主机）也没有例外。扫描不记录引号，所以加了引号的查询串（`'http://localhost:3000/api?x=1'`）和 `[::1]` 写法同样算联网，本机服务请用 localhost 或 127.0.0.1、不带查询串。
6. `WEB_OFF_INSTRUCTION`：“…curl、wget、git clone、pip install、npx 等会被直接拒绝；只访问本机 localhost、127.0.0.1 上其他服务时，用 curl -q --noproxy "*" 的简单请求可以运行”。
7. 另外，`curl --json`、`-X PATCH` / `DELETE`、wget `--method=PATCH|DELETE` 归入“可能把本机数据发到网络”，任何模式下都要确认。

扫描仍不是解析，已知漏判记在 [local-computer-acceptance.md](local-computer-acceptance.md) 的已知限制：整数或十六进制 IP、`xargs` / `env -S` / `find -exec` 转交、脚本文件、变量里的网址。

## 测试

每项都先写失败测试再修（只有标注的例外）：

- `tests/connector-change.test.ts`：启动时删除密钥失败保留断开、拒绝使用、下次启动完成；凭据文件读不出时保留断开；重新连接写密钥前失败时保留断开。`tests/connector-ui.test.ts`：断开未完成的状态、授权行与 `connectorUsable`。`tests/connector-integration.test.ts`：Dailybot 自己拒绝的读取两次后不再第三次。
- `tests/delegation-name-suffix.test.ts`：名字第二个字是单字动词时引用完整名字（8 例）。
- `tests/computer-risk.test.ts`：联网与不联网两张表（含复审给的全部样例），上传标志 5 例；`tests/computer-capability.test.ts`：联网关闭时拒绝 Dailybot 端口；`tests/computer-tool.test.ts`：按 `listenPort` 拒绝本宿主端口；`tests/instruction-truth.test.ts`：提示文字。
- `tests/loop-guard.test.ts`：网页超时两次后仍可第三次（503 一例修复前后都通过，只作回归）；命令同样失败两次后仍可第三次；联网关闭时被拒两次的 curl 第三次被挡（修复前后都通过）；等用户回答时被拒两次的命令第三次被挡。
- `tests/shared-memory.test.ts`：“大家”不触发、“让大家记住”不出卡。

## 验证

- `pnpm check --base origin/main`：通过（代码规则、typecheck、252 个测试文件、build）。
- `pnpm build` 后 `DAILYBOT_E2E_PORT=4396 pnpm e2e e2e-ia.mjs e2e-sweep.mjs`：两个都退出码 0。
- 断开未完成的界面：`scripts/e2e/seed-pending-disconnect.mts` 在临时目录写入一条已断开但密钥删不掉的 GitHub 连接（凭据文件故意写坏，启动恢复照样失败），隔离宿主 4396、Faux，按 PID 停止；`scripts/e2e/shots-pending-disconnect.mjs` 截 1280 / 1920 / 375 的设置 → 连接与 Daily 的助手详情 → 连接，并检查文字、按钮与横向滚动（`pending-disconnect-e2e.json`，无失败）。

截图（[outputs/review-79-backend-20261027/](../../outputs/review-79-backend-20261027/)）：

| 宽度 | 设置 → 连接 | 助手详情 → 连接 |
|---|---|---|
| 1280 | `pending-disconnect-settings-1280.jpg` | `pending-disconnect-details-1280.jpg` |
| 1920 | `pending-disconnect-settings-1920.jpg` | `pending-disconnect-details-1920.jpg` |
| 375 | `pending-disconnect-settings-375.jpg` | `pending-disconnect-details-375.jpg` |

本人看图后的三个问题：

1. 有没有两个控件去同一个地方：没有。设置里“断开”重试断开、“重新填写”打开表单；助手详情里只有“去连接”，打开设置 → 连接，和其他未连接、需重新连接的行同一个去处同一个名字。第一次截图里助手详情还显示“选择仓库”，与“断开未完成”矛盾，已在 `f6a1c4a` 改为“去连接”后重截。
2. 控件名字和它打开的东西是否一致：一致。“去连接”打开的是名为“连接”的设置分区；“断开”就是断开。
3. 同一屏上有没有两套样式的面板或按钮：没有。状态行沿用设置里已有的警示文字样式（与“授权已失效”同一种），按钮都是现有的 `settings-button`。

## 审阅轮次

1. PR #79 每日审阅给出第 4–8 项待决（本分支前 5 个提交）。
2. 独立只读审阅：修后可合。P1 回环例外能调用 Dailybot 自己的 API（`curl -X PATCH --json … 127.0.0.1:4317/…/capabilities` 可打开联网）、P2 nc / 代理 / `-L` 等绕过、P3 包管理器与守卫拒绝、断开未完成的显示 → `9ed01e8` 至 `a964fb0`。
3. 协调者补充：`~/.curlrc` 由之前的命令写入的缺口 → `8580b9f`（要求 `curl -q` 在第一位、wget `--no-config`）。
4. 复审：修后可合。P2 `$(…)` / 反引号、P3 去掉 wget 与 `Host:` 头、P4 Vite `strictPort`、记录已知漏判、补界面截图 → `1facfb5` `a59ebaa` `3f25750` `f6a1c4a` 与本记录。
5. 终审：P3 通配符（`mkdir -p 'http:/127.0.0.1.evil.com'; curl -q http://127.0.0.1?evil.com/` 会展开成远端网址）→ 网址含 `?` `*` `[` 时没有例外。可选的“助手详情里断开未完成用警示色”没有做，避免没有截图的界面改动。

## 限制

- 没有在实体手机上操作，375 是浏览器视口。
- 断开未完成的状态是合成数据；真实的“删除密钥失败”只在测试里用故障注入复现。
- 命令扫描不是沙箱，见上面的已知漏判。
