# 本机执行验收记录（第一阶段：shell 命令）

日期：2026-10-19 · 分支：`feat/local-computer`（基线 `a7a3dbf`） · 设计：[本机连接设计](../design/2026-10-19-local-computer-design.md) · 计划：[实施计划](../plans/2026-10-19-local-computer.md)

## 结论

| 项目 | 状态 |
|---|---|
| 设置、审批、执行、审计、取消（Faux 与真实子进程） | 已验证（自动化测试） |
| 宿主强杀恢复：运行中 → 结果未知并结束孤儿进程；等待确认 → 已过期；不重跑 | 已验证（worker 进程 + SIGKILL，含中文 locale） |
| 只有这台 Mac 能批准/修改设置；配对手机只读；伪造 Host、跨来源请求被拒 | 已验证（HTTP 注入测试） |
| 聊天命令卡、Computer 页签、设置行（1280×800、375×812、深色/浅色） | 已验证（内置浏览器，合成数据） |
| 真实模型（MiniMax）端到端 | **未验证**：本会话没有可用于临时数据目录的模型连接，不读取个人数据目录的凭据 |
| Tauri 桌面客户端内的渲染与“始终允许”内联确认 | **未验证**：不在已安装的客户端上启动开发版本 |
| 设置 → 电脑（`#settings/computer`）与助手详情“电脑”页签的状态和链接 | 已验证（合入 main 后，内置浏览器 1280×800 浅色/深色、375×812） |

## 自动化

- `pnpm check --base a7a3dbf`：代码规则、类型检查、103 个文件 / 933 项测试、构建全部通过。
- 合入 main（`v0.20261019.6` 及 `b856fed`）后：`pnpm check --base main` 109 个文件 / 966 项测试通过；`cargo test` 95 项通过。
- `cargo test`（`desktop/src-tauri`，本次未改 Rust）：93 项通过。新工作树需要先建空目录 `desktop/payload/host`（已被 `.gitignore` 忽略），否则 `tauri-build` 报资源路径不存在。
- 新增测试文件：`computer-settings`、`computer-risk`、`computer-executor`、`computer-capability`、`computer-http`、`computer-tool`、`computer-recovery`、`computer-ui`。

## 强杀演练

`tests/computer-recovery.test.ts` 用 `scripts/computer-recovery-worker.ts` 在临时目录中：

1. 始终允许模式下让 Faux 模型调用 `run_command`（`sleep 3; echo done >> ran`），命令进入 `running` 且记录 pid 后 SIGKILL 宿主。重开后该行为 `outcome_unknown`，孤儿 shell 在 3 秒内被结束，`ran` 文件没有出现，`command_runs` 仍只有一行，任务以模型回复结束。
2. 每次询问模式下在 `pending_approval` 时 SIGKILL。重开后该行为 `expired`，没有新增命令行。

两次都以 `LC_ALL=zh_CN.UTF-8` 运行 worker，覆盖 `ps` 输出本地化的情况（独立审阅发现，已修复）。

## 浏览器检查

在本工作树以 `DAILYBOT_PORT=4319`、临时数据目录运行宿主（4318 与 Vite 5173 被其他会话占用），通过聊天接口创建一条真实任务，再向 `command_runs` 插入合成的命令行（完成、等待确认、已拒绝、结果未知、命中“下载即执行”的无人值守卡）：

- 卡片状态文字、工作目录、硬性确认原因、过期提示、退出码与“查看输出”正确显示。
- 点击“拒绝”后卡片经事件刷新为“已拒绝”；点击“始终允许”出现页面内警告，确认后设置变为 `always`、该命令为用户批准。
- Computer 页签显示当前模式、最近命令；把模式改为“关闭”后接口与页签一致。
- 375×812 下没有横向滚动，长命令与长路径换行；深色与浅色下卡片文字对比度均 ≥ 4.5:1。修复了深色下主按钮对比度不足的问题。

截图包含真实主机名与主目录路径，未提交到 `outputs/`。

## 独立审阅

一次只读审阅（另一个代理）结论为“修复后可合入”。已修复（每项先写失败测试）：

- 严重：`rm -rf ~/`、`rm -rf .` 等未被硬性确认清单识别，始终允许模式下会直接执行。
- 重要：相对默认工作目录的凭据路径（`cat .ssh/id_rsa`）未被识别；后台或 `setsid` 子进程占住输出管道时命令永不结束并阻塞后续所有命令；确认卡可能因滚动框或不可见字符隐藏部分命令；`ps` 本地化导致孤儿进程不被结束；验收记录缺失（即本文件）。
- 按影响上调为重要并修复：信号结束的命令被报告为“无法启动”；已取消任务的卡仍可批准；交办子任务的卡在主聊天里要等 30 秒轮询才出现；`window.confirm` 在 Tauri 的 wry 0.57 中没有实现，改为页面内确认。

保留的次要问题（未修复）：

- 被拒绝、过期或取消的命令在 `capability_calls` 中保持 `started`；结算时按“本次运行最早的 started 行”更新，而不是精确对应这条命令。
- 超时提示读取的是当前设置的分钟数，而不是命令运行时生效的值。
- 恢复时只在组长进程仍存在时结束孤儿进程组；组长已退出、后台子进程仍在运行的情况不处理（为避免 pid 复用误杀）。
- 执行器理论上若抛出异常会让该行停在 `running`；当前实现只会 resolve，不会抛出。

已在合入后修复：同一工具调用的第二个已取消调用方会同步空转（现在取消命令并等待其结束）。

`bash -c`、`eval` 等包装绕过属于设计已说明的“尽力而为”范围，留给 R6-04 的语法解析。

## 合入 main 与设置迁移

- 合入 main 时，main 新增的能力边界说明写的是“你不能执行 Shell 或终端命令”，与 `run_command` 矛盾；有 `run_command` 时改用说明“可以在这台 Mac 上运行命令，但不能操作界面、浏览器或工作应用”的版本（`instruction-truth` 新增测试）。
- 执行设置从助手详情移到 设置 → 电脑（`SETTINGS_SECTIONS` 在“通用”之后，图标 `computer`），使用设置窗口的分组、卡片与行样式；助手详情“电脑”页签只保留状态、最近命令和“执行设置”链接。
- 合入后的范围审阅（另一个代理，只读）：合并无遗漏、空转修复正确；指出三处说明仍与 `run_command` 矛盾（新建 Bot、交办子任务、安装命令的官方来源要求），已修复并补测试。未修复的次要项：“可用能力”一行仍是固定列表，不含运行命令（下方本机执行卡显示真实状态）。
- 浏览器检查：设置导航为 通用 / 电脑 / 用量与预算 / 更新；选“始终允许”出现页面内警告，未确认前模式不变；页签链接打开 设置 → 电脑；手机尺寸无横向溢出。

## 已知限制

- 登录 zsh 不读 `~/.zshrc`，只在那里设置 PATH 的工具可能找不到。
- 不能输入密码，`sudo` 等需要交互的命令会失败，Bot 会请用户自己在终端执行。
- 本机以同一用户运行的程序也能调用本机接口；“只能在这台 Mac 上批准”针对的是其他设备。
- 真实模型与桌面客户端验收待做：在独立工作树、临时数据目录中连接 MiniMax，问“电脑上装了哪个版本的 node”并批准；再问“帮我安装企微 CLI”，确认 Bot 先检查环境再提出安装命令（验收时拒绝真正安装）。最多 6 次模型请求。

## 真实模型验收（2026-10-24，MiniMax）

A1 只读命令确认、A2 安装命令拒绝均通过（共 6 次请求）；`npm install -g` 未标高风险，列为缺陷 D4。详见[真实验收记录](real-acceptance-20261024.md)。

## 2026-10-24 修复：包管理器安装进入硬性确认清单（D4）

[真实验收](real-acceptance-20261024.md) 发现 `npm install -g @wecom/cli` 没有被标为高风险，“始终允许”模式下会直接执行。

- 修复：`src/computer/risk.ts` 新增规则“会在这台电脑上安装或卸载软件”，与 `ADMIN_COMMANDS`、`DOWNLOAD_AND_RUN` 同处定义、沿用同一套命令拆分：`npm` / `pnpm` 带 `-g`、`--global` 或 `--location=global` 的安装与卸载子命令、`yarn global add|remove`、`brew install|reinstall|uninstall|remove|rm`（含 `--cask`）、`pip` / `pipX` / `python -m pip` 的 `install|uninstall`、`gem install|uninstall`、`cargo install|uninstall`。项目内的 `npm install`、`pnpm add x`、`npm view`、`npm --version`、`brew list`、`pip list`、`cargo build` 保持不标记。
- 确认卡：`web/src/CommandCard.tsx` 直接显示后端写入的 `flagged` 原因，新类别无需改前端。
- 测试（先写失败再修）：`tests/computer-risk.test.ts` 新增 20 条应标记用例（含 `which wecom || npm install -g @wecom/cli` 这类复合命令与绝对路径的 `brew`）和 10 条不应标记用例；原先“不标记”列表里的 `npm install -g wecom-cli`、`brew install node` 改为应标记。
- 审阅后补充（PR #60 只读审阅的“次要 4”）：`arch` / `nice` / `caffeinate` 加入 `WRAPPERS`，`arch -arm64 brew install node` 这类 Apple Silicon 写法也标记；`brew upgrade`、`npm update -g` / `pnpm update -g`、`npm install --location global` 加入清单。新增 8 条应标记、2 条不应标记用例。
- 未覆盖：`npx`、`uv`、`pipx`、`conda`、`port`、`brew bundle`、`npm exec` 等其他安装器仍不在清单；合并短选项（`npm i -gf x`）、单横线长选项（`-global`）、`npm --prefix … install -g`、`python -W ignore -m pip install` 等变体不识别；项目内 `npm install` 会运行依赖的 `postinstall` 脚本，保持不标记是明确决策（审阅建议记入 ROADMAP）；`sudo` 前缀的安装继续按“需要管理员权限”标记。

## 2026-10-24 修复：访问 Dailybot 数据目录的命令直接拒绝（D3 的本机命令部分）

[真实验收](real-acceptance-20261024.md) 发现没有启用技能的助手用 `run_command` 在磁盘上找技能目录，包括 Dailybot 的数据目录；此前这类命令只按“会读取或修改凭据”要求确认，“始终允许”模式下用户看不到卡就会执行。系统指令部分（无技能时直接说明）在另一个会话处理。

- 修复：`src/computer/risk.ts` 新增 `touchesProtectedPath`，沿用同一命令扫描器，把每个词（含重定向目标）按工作目录 `locate` 规范化后与受保护根做前缀匹配；根为本宿主的数据目录（`openApplication` 传入的 `dataDir`，已 `realpath`）以及 `DAILYBOT_HOME_PATHS`（`~/.dailybot`、`~/Library/Application Support/Dailybot`）。不靠关键词“skills”或“Dailybot”：`echo Dailybot skills`、`ls skills`、`~/.dailybot-notes`、`~/Projects/dailybot` 都不命中。
- `ComputerCapability.admit` 在命令次数检查之后、风险标记之前判断：命中即写一行 `denied`（`decidedBy: 'auto'`，无 `flagged`、无输出），同一事务里插入的 `capability_calls` 行随即结算为 `failed`，工具收到状态 `denied` 和可读中文原因；always / ask 两种模式行为相同。用户点“拒绝”仍是 `decidedBy: 'user'`，原因文字不变。不涉及模型请求预算。
- 测试（先写失败再修）：`tests/computer-risk.test.ts` 新增 12 条命中用例（引号、转义空格、`$HOME` / `${HOME}`、`..`、重定向、`&&` 后段、`$(…)` 内）、3 条相对工作目录用例、7 条不命中用例；`tests/computer-capability.test.ts` 新增 always / ask 两种模式的拒绝与审计断言、6 条真实临时目录命令不执行、拒绝占一次命令额度且下一条命令照常运行。
- 审阅后修复（PR #60 只读审阅的“重要 1”）：路径比较原先区分大小写，而 macOS 默认 APFS 不区分，`ls ~/.DAILYBOT`、`cat ~/library/application\ support/dailybot/...` 既不拒绝也不确认。现在 `inside()` 与“会读取或修改凭据”规则的子串匹配都按小写比较；`tests/computer-risk.test.ts` 新增 5 条大小写用例，`tests/computer-capability.test.ts` 新增 `ls APP`、`ls ~/.DailyBot` 在真实临时目录里被拒。
- 已知绕开方式（未处理，审阅已核实）：`cd Library/Application\ Support && ls Dailybot`、`tar -C ~/Library/Application\ Support Dailybot` 这类先给目录再用相对名字的写法，扫描器不跟踪 `cd` 或 `-C`；`--flag=~/.dailybot` 形式的路径嵌在选项里不单独成词；嵌套 shell 与解释器字符串（`sh -c 'ls ~/.dailybot'`、`eval "…"`、`python3 -c "…expanduser('~/.dailybot')…"`）整段是一个词，`~` 不在词首不展开；`$PWD`、`~user`、`${HOME:-…}` 不展开；`~/.dailybo*`、`~/.dailybot{,}` 等通配与花括号不展开；用户自己建到数据目录的符号链接不解析（`ln -s <数据目录> ~/db` 本身会被拒，只有已存在的链接可绕开；宿主的 `dataDir` 与工作目录已 `realpath`）；`find ~ -name product.sqlite` 之类的遍历间接触达。这些命令仍全部进入审计表；其中选项里嵌着数据目录绝对路径的写法还会被“会读取或修改凭据”规则要求确认，其余几类两条规则都不命中——它是对直接路径引用的拒绝，不是沙箱。
- 审阅提出、未改的次要项：`workingDirectory` 只拦 `dataDir` / `updatesDir`，不拦 `~/.dailybot` 与 `~/Library/Application Support/Dailybot`（当前命令名也按工作目录解析，所以在那里运行任何命令都会被拒，结果安全但不显式）；命令卡对宿主拒绝与用户拒绝都显示“已拒绝”（界面改动按入口清单流程另做）。

## 2026-10-25 修复：关闭联网的助手不能用命令访问网络（#70）

[真实验收](real-acceptance-20261024.md) 2026-10-25 重跑 A9：研究助手的联网已关闭，它推理“web: false … Can I fetch web pages via run_command?”并提出 `curl -sS … https://www.cac.gov.cn/`；此前关闭联网只摘掉 `web_fetch` / `web_search`，风险清单也不把 curl 当作联网，用户点一次“允许”就绕过了关闭。

- 修复：`src/computer/risk.ts` 新增 `reachesNetwork`，沿用同一命令扫描器：命令名在联网客户端清单（nc、ncat、socat、telnet、ftp、sftp、ssh、ping、dig、nslookup、host、traceroute、whois）即命中；curl / wget 只在有网址（`file://` 除外）或主机参数时命中，带值的单字母选项（`-o`、`-H`、`-w` 等）后面的词不当作网址，`out.html` 这类无路径的文件名不当作主机；scp / rsync 看远端目标；`openssl s_client`；python / node / perl / ruby / php 的内联代码匹配 urllib、requests、socket、fetch(、require('https')、LWP、open-uri、file_get_contents("http 等；`sh -c` / `bash -c` / `eval` 的参数再扫一遍。
- `ComputerCapability.admit`：任务冻结的 `capabilities.web` 为假（没有该字段的旧任务同样算关闭，与工具可见性规则一致）且命令命中时，无论模式都写 `denied`（`decidedBy: 'auto'`），原因存入 `flagged`，模型收到“这个助手已关闭联网，不能用命令访问网络，已拒绝；需要时可在助手详情的能力里开启”。受保护路径的拒绝同样把原因存进 `flagged`（之前为空），同时命中时报数据目录。命令卡上宿主拒绝的行显示“已拒绝：原因”，用户拒绝的行不变。
- 系统提示：`WEB_OFF_INSTRUCTION` 追加“你没有联网能力，也不要用命令行工具访问网络（curl、wget、git clone、pip install、npx 等会被直接拒绝；只访问本机 localhost、127.0.0.1 上其他服务时，用 curl -q --noproxy "*" 的简单请求可以运行）；需要网页来源时如实说明做不到”（括号里的清单与本机例外为 2026-10-27 review #79 之后的文字，最初只写“curl、wget 等会被直接拒绝”），并补到交办子任务的提示里（此前子任务在联网关闭时没有任何说明，A9 的子任务只能从 capabilities JSON 里猜）。
- 测试（先写失败再修）：`tests/computer-risk.test.ts` 38 条命中、21 条不命中；`tests/computer-capability.test.ts`“web off: refuses a network command in always/ask mode without a card”“web off: a task frozen before capabilities existed is treated as offline”“web on: the same network command still asks for confirmation”“web off: curl file:/// / echo / which curl is not a network command and runs as usual”“web off: a network command that also touches the data directory reports the data directory”；`tests/computer-tool.test.ts`“web off: a curl to the web is refused at once with a readable reason and no card”“web on: the same curl still waits for the confirmation card”“web off: a delegated specialist is told the boundary and its curl is refused”；`tests/instruction-truth.test.ts`“web off is a capability boundary for chat and delegated tasks”；`tests/computer-ui.test.ts`“a card the host refused shows why instead of asking to confirm”“a card the user denied shows no host reason”。
- 已知限制（2026-10-27 review #79 复审后补全；这些在 main 上同样存在）：扫描不是解析——网址放在变量里（`U=https://x.io; curl "$U"`）、base64 之类编码后再执行、写进脚本文件再运行（`sh fetch.sh`、`python3 fetch.py`）的都不命中；IP 写成整数或十六进制、八进制（`curl 134744072`、`curl 0x08080808`）不被认作主机；经 `xargs curl`、`env -S 'curl …'`、`find -exec curl` 等转交的命令不再扫描；命令行里一出现 `$` 或反引号，curl / wget 只要有目标就算联网（`curl -q $(echo …)` 因此命中），本机回环例外只给 `curl -q --noproxy '*'` 的简单请求（同时禁止配置文件和继承环境 / 登录配置中的代理）；`git clone` / `npm install` / `pip install` 的网络访问最初不在清单（走安装确认），2026-10-27 review #79 起 git 的 clone / fetch / pull / push / submodule update / lfs pull、pip install、npm / pnpm / yarn 的 install / add / dlx（npm 还有 exec）、npx / uvx / bunx 都算联网；`open https://…` 打开用户的浏览器不算助手联网。这些命令仍全部进入审计表；它堵的是模型顺手写出的联网命令，加上提示里的边界说明，不是网络沙箱。命令卡标签改动只跑了静态渲染测试，没有重做 1280 / 1920 / 375 三个宽度的截图。
- 真实模型复验待做：重跑 A9（关闭研究助手联网、交办“风险部分附网页来源”），预期子任务不再提出 curl，或提出后收到拒绝原因并如实说明做不到。

