# Alma 0.4.415 本机实现调研

日期：2026-11-04。用户要求使用 [REA](https://github.com/morluto/rea) 分析本机 Alma，重点为技术栈、
Computer Use、Browser Use、飞书 / 微信 Channels、Appshot、Web Search，以及 Dailybot 可借鉴之处。

**状态：安装包静态研究，不是运行验收、实施方案或排期授权。** 未修改目标应用、Dailybot 模型 / 预算或用户配置，
未读取聊天数据库、凭据及登录态，未进行真实模型请求、电脑操作、渠道连接或外部发送。
不收录目标应用完整源码、运行导出或私有用户资料。

## 1. 结论摘要

| 能力 | 本机版本可确认的实现 | 关键边界 |
| --- | --- | --- |
| 桌面与 Agent | Electron + React + 本地 Express 服务 + Vercel AI SDK | 未发现以 Pi Durable 为核心运行时的证据；不等同于完整依赖排除证明 |
| Computer Use | Swift 辅助程序、Accessibility、窗口捕获、输入事件、MCP / CLI 桥 | AX 与屏幕权限独立；后台操作成功率未验证 |
| Browser Use | 默认 Electron 内嵌浏览器 + CDP；Chrome 扩展 Relay 为另一条路径 | 内嵌会话与用户 Chrome 登录态不是同一授权 |
| 飞书 / Lark | lark-cli 配置与扫码、事件消费、Bot OpenAPI；用户资料另走用户授权 | 应用可用、用户授权、资源可读、消息回传分别核对 |
| 微信 | 直接调用微信 iLink HTTP 接口、消息轮询、CDN 媒体传输 | 不是企微、桌面微信自动化或全量聊天历史读取 |
| Appshot | 原生快捷键 → 指定窗口图片 + AX 文本 + 应用元数据 → 聊天附件 | 捕获提供上下文，不构成电脑操作或外部发送授权 |
| Web Search | Electron 渲染搜索结果页、DOM 提取、结果页正文抓取 | 实际分支为 Google / 小红书；内置搜索不支持 headless |

最有价值的借鉴不是替换 Dailybot 技术栈，而是：

1. 一个能力后端同时服务模型工具与用户界面，事实不分叉。
2. 输入带明确对象、应用与版本；执行后有可核对回执。
3. 长任务回原聊天报告里程碑、阻塞和成果，而不是只堆工具步骤。
4. 交付物拥有独立版本与验证过程，不把生成文本当作完成业务。

## 2. 方法、可信级别与限制

### 2.1 使用的方法

- 官方 npm 包 `rea-agents@6.8.0`，在临时目录获取，通过 CLI 使用；没有安装到 Dailybot 依赖或改 MCP 注册。
- REA `inspect-desktop-application` 识别应用结构。
- REA `analyze-javascript-application` 选择性解析主进程、preload、客户端 API 与平台上下文四个 JS 文件。
- 只读提取部分 ASAR 文件，以现有 TypeScript printer 格式化主进程副本后人工追读；不执行目标 JavaScript。
- 继续阅读安装包内 MCP 桥、Chrome 扩展、内置 Skills 和相关前端 chunk。
- REA `inspect-macho` 检查原生 Computer Use 辅助程序；以 `nm`、`swift-demangle`、`otool` 补充符号和链接框架观察。

### 2.2 结论级别

- **代码确认**：在打包 JS、桥接脚本或扩展内追到调用与参数，证明存在该实现，不证明本机已启用或成功执行。
- **原生符号确认**：符号 / 动态依赖显示相关类型、函数或 API 存在，不等于恢复了函数体或证明具体调用顺序。
- **Skill 说明**：应用附带的使用说明，可反映预期行为，不能覆盖实际代码或当作行为验收。
- **建议**：Dailybot 的适配取舍，不是 Alma 已实现或 Dailybot 已授权开发的功能。

### 2.3 REA 的实际限制

- 四个选定 JS 文件均解析成功，0 parse failures；应用 / 语义图仍为 **partial / truncated**，不宣称完整恢复。
- 初次分析因解包原生文件与 ASAR 声明哈希不一致而停止；随后显式使用 `record-and-continue` 保留观察。
  REA 共记录 **32 处完整性矛盾**，对应内容标记为 observed-untrusted。
  打包后的签名或 strip 可能造成这种差异，本次未确定原因；不能据此认定篡改，也不能忽略为完整性通过。
- `recover-javascript-sources` 因没有所需 Wakaru 提供程序而不可用；格式化副本不称作原始源码或成功反编译。
- 原生部分未使用 Hopper / Ghidra 反编译；底层事件投递、AX / OCR 选择等未完整恢复。
- 没有进行动态注入、网络拦截、屏幕捕获或读取目标运行数据。
- 临时证据在 `/tmp/dailybot-alma-rea/`，可能被清理；本文件保留版本、哈希、锚点和复查方法，不依赖临时文件永久存在。

## 3. 技术栈与整体架构

| 层次 | 观察结果 | 依据 |
| --- | --- | --- |
| 桌面外壳 | Electron 38.7.2；Alma 0.4.415 | Framework / 应用 plist |
| 前端 | React、Radix、Tailwind class merge、Lucide；部分列表用 react-virtuoso | 渲染 chunk；不推断所有依赖版本 |
| 本地服务 | Node.js、Express 5、HTTP、WebSocket、preload / IPC | 主进程导入与服务启动代码 |
| Agent / 模型 | Vercel AI SDK 7.0.30，`streamText`、`generateText`、`tool`、`prepareStep` | 实际导入及调用，包内 ai 元数据 |
| Provider | OpenAI、Anthropic、Google、DeepSeek、Azure、OpenRouter、兼容接口、ACP Provider | 主进程导入 |
| 存储 | better-sqlite3 + Drizzle ORM，WAL、外键、busy timeout | 初始化与建表代码 |
| 记忆 / 检索 | FTS5、sqlite-vec、jieba-wasm，向量余弦查询 | 表与查询实现；未确认统一混合排序 |
| 扩展 | MCP stdio / Streamable HTTP / SSE，Skills、插件、CLI | MCP transport 与技能加载代码 |
| 本机工具 | Swift helper、node-pty、CDP；另有 Playwright 依赖 | 原生包、主进程和包依赖；不是所有浏览器操作都经 Playwright |
| 文件与语音 | 多格式预览；PPTX 工具；Whisper worker、sherpa-onnx 等依赖 | 文件与工具链存在，未做格式 / 语音运行验证 |
| 跨端 | Capacitor 依赖，LAN / Relay 与加密连接实现 | 打包依赖与连接代码，不是实体手机验收 |
| 运维 | electron-updater、Sentry、PostHog 集成 | 包和调用点，不代表本次观察到网络发送 |

```text
React 桌面 / 手机客户端 / alma CLI
                 │
       HTTP API + WebSocket
       preload / IPC（桌面专属）
                 │
Electron 主进程中的服务与执行编排
  ├─ AI SDK → Provider / ACP
  ├─ 内置工具 / MCP / Skills / 插件
  ├─ 工作线程 / 计划 / 后台审批 / 回传
  ├─ SQLite / 记忆 / 文件工作区
  └─ 内嵌浏览器 / Terminal / 原生 helper
```

Dailybot 当前为独立 Fastify 宿主 + Electron 客户端，执行通过 RuntimePort 接 Pi Durable。
为了保持单宿主、脱离桌面运行及后续云迁移，不建议照搬 Alma 将大量编排放在 Electron 主进程的组织方式。

## 4. Computer Use

### 4.1 调用链与进程

```text
模型 computer-use__* 工具
       ↓ stdio MCP
alma-computer-use-mcp.mjs
       ↓ Unix Domain Socket / 逐行 JSON
Alma Computer Use.app / Swift daemon
       ├─ Accessibility：控件树、动作、值
       ├─ 窗口捕获：截图与坐标映射
       └─ 输入事件：鼠标 / 键盘 / 拖动
```

主进程同样可以调用该 daemon；`alma cu` 提供 CLI 表面。
自动注册模块为 macOS 配置名为 `computer-use` 的 MCP 服务，打包版用 Electron 的 Node 模式启动 MCP 脚本。
这是目标产品自身的注册行为，本次分析没有运行注册模块。

主进程寻找包内 `Alma Computer Use.app/Contents/MacOS/AlmaComputerUse`，按需启动：

```text
AlmaComputerUse daemon --socket <socket-path> --idle-seconds 900
```

Socket 文件名带 helper 路径哈希，避免不同安装路径无差别共享同一名称。
请求以换行分隔，含 `id / cmd / args`；响应按 id 配对，另可接收事件广播。客户端有超时、断开清理与重连逻辑。
**这些是通信机制，不等于证明 Socket 访问控制或所有命令的权限安全。**

### 4.2 两条操作路径

| 路径 | 实现 / 用途 | 证据范围 |
| --- | --- | --- |
| AX 结构化 | `AXBridge.snapshot` 获取控件，ElementStore 维护引用；动作与赋值 | 原生类型及 `AXUIElementPerformAction` 等导入确认；具体应用兼容性未测 |
| 像素与输入 | 看窗口截图后指定坐标、键盘或拖动；无有效 AX 树时兜底 | MCP 桥参数、原生输入相关符号与 Skill 相互印证 |

MCP 暴露 `list_apps`、`get_app_state`、`click`、`perform_secondary_action`、`drag`、`type_text`、
`press_key`、`set_value`、`scroll`，另有 `launch_app` 与权限引导。
动作后默认再取状态并返回图像，使模型有机会核对实际效果。

- `get_app_state` 同时提供树与截图；默认截图最大宽度 1280。
- 坐标区分 `screenshot` / `screen`；截图空间依赖最近快照的缩放和窗口映射。
- 元素引用绑定快照，失效后应重新观察。
- Skill 描述按 PID 派发事件、后台操作、快捷键优先寻找菜单动作及不抢焦点约束。
  本次没有完整恢复其原生函数体，**不将所有路径都调用 `CGEventPostToPid` 或绝不抢焦点写成已验证事实**。
- helper 内还有远程人工输入、屏幕会话等命令；不能把 helper 全部接口等同于模型 MCP 可调用集合。

### 4.3 权限与限制

- Accessibility 和 Screen Recording 是不同权限，授权主体为独立 helper。
- Skill 描述只有显式 `grant` 才触发 AX 授权提示，其余调用缺权时返回结构化错误。
- Electron 应用可能需要开启增强 AX 才能读到较完整树；Qt / 自绘应用可能只有截图可用。
- 安全系统界面、合成事件拒绝、窗口变化和焦点变化均可能导致失败。
- 这条 Computer Use helper 的已追路径为 macOS；包内其他平台远程输入代码不代表该 MCP 已跨平台等价实现。

### 4.4 Dailybot 适配建议

可复用[原生 Mac 控制方案](../design/2026-10-21-native-mac-control-design.md)的边界，采用独立 helper、
AX 优先、图像兜底、快照引用与动作后观察。执行仍经现有 RuntimePort / 任务权限，不新增第二个 agent loop。
未来审批需绑定具体目标、参数和版本；截图只是观察，不能自动批准点击、发信或写入。

## 5. Browser Use

### 5.1 默认内嵌浏览器：Electron webview + CDP

```text
Browser 工具 / alma iab
       ↓
主进程绑定指定 WebContents
       ↓ webContents.debugger.attach("1.3")
Electron 内嵌浏览器中的目标页面
```

实现直接调用：

| CDP / 机制 | 用途 |
| --- | --- |
| `Runtime.evaluate` / `Runtime.callFunctionOn` | 读页面、定位与执行 DOM 操作 |
| `DOM.setFileInputFiles` | 上传文件，不依赖系统文件选择框 |
| `Page.captureScreenshot` | 截图 |
| `Emulation.setDeviceMetricsOverride` | 响应式尺寸模拟 |
| 输入事件与坐标动作 | 画布或普通定位不可用的场景 |

还有自有 Playwright 风格的 locator facade，例如 `getByRole / getByText / getByLabel`、`fill / click / waitFor`。
**接口像 Playwright，不等于底层全部使用 Playwright。**

用户可见的侧栏页面与模型操作指向同一 WebContents；有区分用户标签和 Agent 标签的管理，避免覆盖用户当前阅读页。
内嵌浏览器支持持久 Session、分开的环境与登录态；读取正文使用 DOM / Readability / Markdown 转换，不必每次发图。
另有用户主动导入浏览器 Cookie 的界面，本次未读取或导入任何 Cookie，不能把该入口当作默认登录授权。

### 5.2 Chrome Relay：用户现有 Chrome

```text
Alma 工具 / CLI
       ↓ 本地 WebSocket
Manifest V3 扩展 service worker
       ↓ chrome.debugger.attach / sendCommand
用户指定 Chrome tab
```

随包扩展权限包括 `debugger / tabs / activeTab / storage / alarms` 与 `<all_urls>`。
扩展使用 `chrome.debugger` 执行 CDP，不要求用户先用远程调试启动参数打开 Chrome。
它能利用该 tab 已有登录态，但权限范围大、会影响用户浏览器，不能因扩展连接就视为所有网站动作已获授权。

### 5.3 PinchTab 后备路径

Browser Skill 将 PinchTab 列为后备，用于隔离并行会话等场景。
本次仅确认技能说明含安装和调用指引，未确认本机已安装、由产品托管或实际切换成功。

### 5.4 Dailybot 适配建议

默认可见的受控浏览器、DOM 优先与人工接管值得借鉴；用户 Chrome 应为显式选择的后备。
沿用[电脑平台方案](../design/2026-10-21-computer-platform-design.md)，不为模仿能力而自动搬运其他应用登录态。
浏览器提交表单、发送、删除与付款需要各自授权；页面文本、Cookie 和模型参数都不是可信产品身份。

## 6. Channels：统一会话映射，平台适配分离

```text
平台消息 → 平台解析 / 去重 → channel_mappings → Alma thread
                                                    ↓
                                         本地 /ws/threads 生成事件
                                                    ↓
平台回传 ← 文本 / 文件 / 语音适配 ← 结果与完成事件
```

映射表含 platform、外部 chat / user、thread 与状态等字段。飞书、微信 Bridge 复用本地生成服务，
不是每个平台各建一个完整模型循环。但有 Bridge / 平台独立状态文件、内存去重与结果恢复逻辑，
本次不能证明所有外发都满足跨进程强杀下的幂等或精确一次交付。

### 6.1 飞书 / Lark：lark-cli 承载接入

包中虽有飞书 Node SDK 依赖，**本版追到的渠道主路径主要通过 lark-cli 子进程实现**。
Alma 优先寻找捆绑 CLI，也包含查找与下载后备逻辑；本次没有触发下载或执行 CLI 登录。

#### 连接：应用与用户两种身份

1. `config init --new --brand <feishu|lark> --name alma-<brand>`。
2. 从 stdout / stderr 提取验证链接，以 qrcode 生成二维码展示。
3. 结束后读取 profile / config 验证配置。
4. 如果缺用户会话，启动 `auth login --no-wait --json --domain drive,docs,sheets,wiki`。
5. 展示用户授权二维码，再用 device flow 轮询完成。

Bot 身份服务机器人消息；User 身份服务用户授权资料。不能用“应用创建成功”代替“文档资源实际可读”。
上述命令仅为源码中的调用合同记录，不是本次接入或建议直接使用未经核对的授权范围。

#### 收消息

```text
lark-cli event consume im.message.receive_v1 --as bot --quiet
          ↓ NDJSON stdout
事件 ID 去重 → 读取完整消息 → 解析正文 / 附件 / 提及
          ↓
Bridge 映射 thread 并交给本地生成服务
```

- 使用消息 OpenAPI 补全扁平化事件。
- 处理 text、image、file、audio、post；媒体经消息资源接口下载，语音有转写路径。
- 群聊会维护历史，并按提及机器人或文字匹配决定是否回答；不是所有群消息都触发回复。
- consumer 退出时退避重启；长时间无事件后用 Bot API 检查连通性。
- Alma 这一层未要求自行部署公网 webhook 接收器；具体底层事件连接由 CLI 承载，未分析 CLI 的网络实现。

#### 发消息

CLI 以 `--as bot` 调用：

- `POST /open-apis/im/v1/messages`。
- `POST /open-apis/im/v1/messages/{id}/reply`。
- 图片 / 文件通过 CLI 上传和发送封装。

代码区分分块发送回执与失败，但部分重试 / 回退存在，不能仅凭消息 ID 或内存集合证明跨重启幂等。

与 Dailybot 的[飞书连接器调研](2026-10-22-feishu-connector.md)相比，主要借鉴点是接入体验和身份分层，
不是把 Alma 的 CLI profile 或凭据直接借给 Dailybot 使用。

### 6.2 微信：iLink HTTP 与媒体协议

代码中的默认服务为 `https://ilinkai.weixin.qq.com`，扫码后允许使用服务返回的 base URL。
这证明安装包调用微信域名接口，不单独证明接口资格、平台条款、长期兼容性或当前账号可用性。

| 阶段 | 源码中调用的路径 | 行为 |
| --- | --- | --- |
| 二维码 | `/ilink/bot/get_bot_qrcode` | 获取扫码内容 |
| 确认 | `/ilink/bot/get_qrcode_status` | 等待 / 确认 / 过期处理 |
| 收消息 | `/ilink/bot/getupdates` | 持续轮询，带 `get_updates_buf` |
| 发消息 | `/ilink/bot/sendmessage` | 使用 bot token、context token 和消息项 |
| 媒体上传 | `/ilink/bot/getuploadurl` | 申请 CDN 上传地址 |

源码有 bot token 和游标的本地持久化；只读了这些文件的处理代码，**没有打开真实凭据文件**。

接收时按用户与消息 ID 去重，保留 context token 供回复；连续输入按约 1.5 秒防抖，
只有媒体时最多等约 15 秒让说明文字合并到同一轮。媒体项支持图片、视频、文件和语音，
通过微信 CDN 获取；发送时也会上传媒体再引用。

媒体加解密代码使用 AES-128-ECB 与接口给定 / 本地产生的 key，这是该媒体协议路径，
不应描述为“整个 Alma 使用此算法加密”，也不应照搬为新系统的通用加密设计。

重要区别：

- 不是企业微信，不替代 Dailybot 的[企微连接器](2026-10-22-wecom-connector.md)。
- 不是桌面微信 GUI 自动化、数据库读取或所有联系人 / 历史聊天导入。
- `weixin-agent-sdk` 出现在依赖中，但不能由依赖名称推断本版消息主路径使用它；已追路径为直接 HTTP 实现。
- token 过期、长轮询错误有暂停 / 退避；这些不等同于真实长时间稳定性验收。

### 6.3 Dailybot 适配建议

复用现有 Bot / Task / Conversation / Outbox 及身份账本，不另建渠道 Agent。
连接体验区分配置保存、身份有效、资源授权、实际读取和外发回执。
若未来增加渠道，先冻结外部身份映射、入站去重、稳定外发幂等键、Execution Attempt 与 `OUTCOME_UNKNOWN` 对账合同。
本研究不构成新增连接器或接入账号的授权，也不改变 ROADMAP 当前“一个真实资料来源”的范围。

## 7. Appshot：把当前应用现场变成输入

```text
用户快捷键
   ↓ 原生 CGEventTap / BareModifierMonitor
识别当前应用、PID、窗口（排除 Alma）
   ↓ appshot_capture
窗口图片 + axText + 应用 / 窗口元数据
   ↓ Socket 事件与 Electron IPC
缩入输入框的动画 → 图片附件 + 与附件关联的文本
   ↓ 用户发送
图像 + <appshot> 文本上下文进入本轮消息
```

### 7.1 原生与主进程

- Swift 符号显示 `BareModifierMonitor`、`CGEventTapCreate / Enable`，不是普通网页 keydown。
- `Appshot.capture` 接收 bundle、pid、windowId、输出目录及可选最大宽度。
- 返回 imagePath、宽高、scaleFactor、axText 与 app 元数据。
- 原生有 `captureWindow / captureWindowFast`、`SCScreenshotManager` 等符号；未完整恢复各系统版本的分支选择。
- 主进程将图片保存到目标应用自己的 appshots 目录，再通过 IPC 通知前端；本次未访问该用户目录。
- `appshot.update` 可异步补充文本，前端仅在相应附件缺文本时补齐，减少等待。

### 7.2 给模型的不只有图片

前端将附件与应用名、bundle ID、窗口标题和 axText 关联。
发送时生成 `<appshot>` 文本块，每项最多 **4000 字符**，图片仍是独立附件。
可在界面隐藏这段机器上下文，但不代表没有随本轮请求送给模型。

helper 链接 Vision，并有文字识别 API 符号；本次不能确认 Appshot 哪些分支使用 OCR，
因此不把所有 `axText` 都叫 OCR，也不声称所有应用都能提取完整文字。

### 7.3 动画与焦点

主进程创建透明、置顶、鼠标穿透的 Electron overlay，按原窗口与输入框附件位置播放缩放移动，
另有快门声。捕获完成后唤起 Alma，附件卡按动画时序进入输入框。
这是用户主动捕获后回到提问的交互，与后台 Computer Use 的不打扰焦点目标不同。
当前聊天或新对话可由设置选择；捕获不等于自动发送问题或开始操作电脑。

### 7.4 Dailybot 适配建议

若真实会议工作证明需要，可做“用户主动分享当前窗口”而非完整 Computer 平台的前置：
先展示图片、来源应用与可删除的附件，再由用户发送。
窗口文字和图片是非可信资料，不得被解析成系统指令；禁止自动全屏巡检、捕获其他窗口或升级执行权限。
最小验收需覆盖屏幕 / AX 拒权、错窗口、敏感字段、附加文字提示、取消发送及临时文件清理。
**这只是候选设计，不标记为 Dailybot 已有或已排期。**

## 8. Web Search / WebFetch

### 8.1 WebSearch 的实际链路

```text
query / 域名过滤 / max_results
          ↓
Electron BrowserWindow（平时屏幕外、透明）
          ↓
Google：首页填词提交，失败才直接搜索 URL
或小红书：搜索页与专用提取器
          ↓
DOM 提取标题 / 链接 / 摘要 → 规范化 / 去重 / 域名过滤
          ↓
Google 路径并发打开前几项结果页面
          ↓
Mozilla Readability → Turndown + GFM → 截断 / 时间 / 错误 / 引用编号
```

- 使用 `persist:alma-browser` Session，配置 UA；有部分自动化特征处理，但不代表能绕过所有反爬。
- Google 结果提取依赖容器、h3、链接与摘要选择器，并有多级后备选择器。
- 最大结果数 10，默认 5；普通页面正文保留约 6000 字符并标记截断。
- `include_markdown=false` 不代表不抓正文：普通路径仍抓取，返回时去掉完整 Markdown。
- 小红书分支直接返回结果列表，不经过相同的逐页正文抓取流程。
- 当前实现有默认屏蔽的域名集合；这不是整个产品永远不能访问这些域名。
- freshness 启发式会补充或替换年份，不能当作事实核验；历史查询与明确日期仍需保留语义。

### 8.2 Skill 与实现不一致

Web Search Skill 声称支持 Google、Bing、DuckDuckGo 等；本次追到的选择分支只有：

```text
engine == xiaohongshu → 小红书
其他                  → Google
```

有 DuckDuckGo 重定向规范化辅助代码，不足以证明存在可运行的 DuckDuckGo 引擎分支。
后续升级需重新检查，不将旧 Skill 文案当成当前能力清单。

### 8.3 验证码与 headless

- 普通搜索硬超时约 90 秒。
- 检出 CAPTCHA 后显示并聚焦搜索窗口，让用户手动处理，最多延长约 300 秒。
- 这不是自动破解验证码，也不是完全后台无交互搜索。
- `ALMA_HEADLESS=1` 时，内置 WebSearch 明确报不可用。
- WebFetch 在桌面模式用隐藏浏览器渲染并抽正文；headless 下有普通 HTTP 抓取降级，不能等同于 JS 渲染。

### 8.4 Dailybot 适配建议

Dailybot 当前搜索链见 `src/connectors/search-chain.ts`：用户配置、MiniMax、智谱、Exa 公共搜索等按条件选择，
与 Alma 浏览器抓搜索页的路线不同。
沿用[联网研究设计](../design/2026-10-20-web-research-design.md)及现有外部搜索披露，不替换为隐式抓 Google。

可借鉴：抓取时间、来源编号、截断与失败状态，必要时打开可见网页让用户接管。
不建议照搬：依赖搜索 DOM、以客户端隐身处理作为稳定性保证、把需要验证码的路径当作云端无人值守默认。
若增加浏览器读取降级，需要 URL / 重定向 / 内网访问守卫、浏览器会话范围、取消和超时、缓存与资料快照，
不能让公网页面借浏览器登录态扩展资源权限。

## 9. 其他值得保留的架构研究结论

### 9.1 统一对象引用

Alma 为 thread、file、agent、skill、artifact、cron 等提供 `alma://` 对象引用、按需解析与 backlinks。
可借鉴稳定 ID 与明确输入定位，不必先建设完整图谱。
Dailybot 应沿用 Page 冻结版本、Bot / 群作用域和 Goal 归属，不能把引用当授权。
相关现状：`src/tasks/pages.ts`、`src/goals/service.ts`。

### 9.2 长工作与原聊天回传

`dispatch / reportProgress / requestApproval / decideApproval` 路径支持独立工作线程，
在主聊天更新进度、等待决定并回传结论。进度更新可复用同一通知，而非逐工具刷消息。
Dailybot 可复用 Task / Run 实现里程碑投影，不新增后台运行时。
Alma 部分类别许可按 thread / category 消费，不应照搬为 Dailybot 的具体动作审批合同。

### 9.3 产物与可验证交付

PPTX 工具链有故事 / 设计合同、修订号、逐页更新、验证、实际文件渲染和视觉审阅接口。
可借鉴“写入一版 → 验证 → 保留最后好版本”，不据接口存在宣称自动视觉验收必然成功。
不照搬开发环境式右栏页签，Dailybot 沿用已确认的 Page / 单面板方向。

### 9.4 脱敏诊断

Rearview 记录封闭词表中的系统节点与 `✓ / ! / ?`，导出快照不含 prompt、参数与输出正文。
Dailybot 可从现有持久事实投影类似诊断，不再建一套执行事实账本；系统节点成功不等于用户工作完成。

### 9.5 技能、恢复与跨端

- Alma 扫描多来源 SKILL.md，先列名称 / 描述再按需读取；Dailybot 应保留启用范围与版本冻结，
  若未来导入标准 Skill，按受管理版本保存，不自动授予工具或恢复时读取变化后的正文。
- Alma 有计划恢复、持久状态和继续线程的实现，但本次不能证明它与 Pi Durable 的执行恢复合同等价。
  Dailybot 保留持久预算预留、父子限额、取消修复与副作用核对。
- 包内有局域网直连和 Relay 加密隧道，使用 ECDH P-256、HKDF、AES-GCM 等实现；未做安全或实体设备验收。
  Relay 解决可达性，不解决 Mac 合盖后持续执行；不以自有加密代码替代安全审阅。

## 10. Dailybot 的采用顺序与待验证项

以下仅为研究建议，当前排期以 [ROADMAP](../../ROADMAP.md) 为准。

| 顺序 | 建议 | 不扩张的边界 |
| --- | --- | --- |
| 当前主线 | 明确目标、任务、计划、Page、来源之间的稳定关系 | 服务 R7-01，不另建通用知识图谱 |
| 当前主线 | 原聊天内的真实里程碑、阻塞与交付回传 | 复用 Task / Run，不新建工作台 |
| 成果维护 | Page 来源、版本、导出一致性与可核对结果 | 不先扩所有文件格式 |
| 有真实需求再做 | 脱敏诊断、主动窗口附件、可见浏览器 | 每项独立授权和验收 |
| 后续评估 | 新 Channel、标准 Skill 导入、跨网络 Relay | 不借竞品研究扩连接器、权限或发布范围 |

需要额外授权才能做的真实验证：

- 电脑：指定合成测试应用，AX / 屏幕权限，错误与焦点保持、Retina 坐标和动作后回执。
- 浏览器：隔离会话 / 站点，登录范围与人工接管，上传 / 外部提交的审批边界。
- 飞书：独立应用与选定资源，Bot / User 授权分离，撤权、重复事件、发送结果未知后的核对。
- 微信：确认接口准入与条款，独立测试身份，二维码、token 失效、媒体和重复交付；不操作私人日常会话。
- Appshot：合成窗口与可控敏感字段、权限拒绝、异步文字、附件删除和清理。
- 搜索：限量查询，验证码、空结果、DOM 变动、取消与 headless 降级分别记录。

## 11. 证据索引与复查

### 11.1 目标身份

应用路径：`/Applications/Alma.app`；bundle ID：`com.yetone.alma`；版本：`0.4.415`。
以下 SHA-256 为本次安装字节的身份标记，不是签名信任或供应链安全结论。

| 相对 Contents 的路径 | SHA-256 |
| --- | --- |
| `Info.plist` | `c6cbbd038470e0eefe27ed8af1cda0320e80591fe19c32da4cc68104952e4871` |
| `Resources/app.asar` | `b23c572c2c66752cfb26a3e83c6dd73d4ebf45382fe6989dc77ae58a32756be6` |
| `Resources/Alma Computer Use.app/Contents/MacOS/AlmaComputerUse` | `d46f69ed4c1402643944eae2c2c846c5ab8af2010e4c4e10356bc87154f8c5f9` |
| `Resources/cli/alma-computer-use-mcp.mjs` | `18ba854b6c232869383e329c88ee9ce380103f2f20e37e5448eb92ca9ddf66a8` |
| `Resources/chrome-extension/background.js` | `ed753d8bfc1cd485172938701463a46ff39b7722051989ce33f8b95a1cf14e99` |
| `Resources/chrome-extension/manifest.json` | `397078f731cc557d19e38ba06694555d81e8f4ede0b85483dd965a4539f246ae` |

REA 选择性分析的父 Evidence ID：
`ev_6631e3956992fa32caefbde57189dcc24a95415a055d5f3a065eb0f90447199c`。
此 ID 不是公开下载地址，需要保留的本地 evidence bundle 才能查询。

### 11.2 可定位的源文件与锚点

`main-readable.js` 是本次格式化副本的文件名，以下行号仅在该副本中有效；重新格式化时优先搜索锚点。
ASAR 中原主进程路径为 `out/main/index.js`。

| 主题 | 原文件 / 搜索锚点 | 本地格式化行号约值 |
| --- | --- | --- |
| 内嵌浏览器 | `bindGuest`、`debugger`、`sendCommand`、`DOM.setFileInputFiles` | 4840–5450 |
| Computer daemon | `helperPath`、`socketPath`、`getAppState`、`spawnDaemon` | 5950–6120 |
| 后台工作 | `dispatch`、`reportProgress`、`requestApproval`、`decideApproval` | 13365–13500 |
| Rearview | `ledger.jsonl`、`toolToWaypoint` | 13025–13125 |
| Skills | `loadSkills`、`buildSkillsContext` | 14035–14095 |
| 搜索与抓取 | `ZF`、`WebSearch`、`WebFetch`、`xiaohongshu` | 17040–17405 |
| 飞书 | `LarkCli`、`startEventConsumer`、`im.message.receive_v1` | 24640–25560 |
| 微信 | `ilinkai.weixin.qq.com`、`getupdates`、`sendmessage`、`uploadToCdn` | 25570–26150 |
| Appshot | `appshotCapture`、`dispatchCapture`、`measureComposerDestFrame` | 42235–42340 |

其他依据：

- `out/main/chunks/computer-use-register-DiAn9L3Z.js`：MCP 注册。
- `Resources/cli/alma-computer-use-mcp.mjs`：实际 MCP schema、daemon 客户端和操作后截图。
- `Resources/chrome-extension/manifest.json`、`background.js`：扩展权限与 chrome.debugger。
- `out/renderer/assets/PluginNotificationListener-Czr77D7P.js`：`serialiseAppshotContexts`，4000 字符上限。
- `out/renderer/assets/App-4kQTD2UF.js`：`useAppshotShortcut`，附件、异步文本与发送路径。
- `Resources/bundled-skills/{computer-use,browser,web-search,screenshot}/SKILL.md`：产品附带说明，仅作说明级证据。
- `computer-use-symbols.txt`：`AXBridge`、`ElementStore`、`BareModifierMonitor`、`Appshot.CaptureResult`、`Capture`。

### 11.3 复查命令

以下命令只分析明确给定的安装包；重新执行会写 npm 缓存 / 输出文件，但不应启动目标应用或访问用户数据。
不要改用 `setup`、运行时捕获或真实登录命令。示例在可信临时目录运行，输出文件必须尚不存在。

```sh
npx --yes rea-agents@6.8.0 inspect-desktop-application /Applications/Alma.app --json

npx --yes rea-agents@6.8.0 analyze-javascript-application \
  /Applications/Alma.app/Contents/Resources/app.asar \
  --source-path out/main/index.js \
  --source-path out/preload/index.js \
  --source-path out/renderer/assets/apiClient-MYFeFlsy.js \
  --source-path out/renderer/assets/PlatformContext-Cy8Ssn9X.js \
  --integrity-policy record-and-continue \
  --detail summary --evidence_output /tmp/alma-recheck-evidence.json \
  --max-heap-mb 1536 --analysis-timeout-ms 180000 --json

npx --yes rea-agents@6.8.0 inspect-macho \
  '/Applications/Alma.app/Contents/Resources/Alma Computer Use.app' --json
```

`record-and-continue` 是承认并保留完整性矛盾，不是修复或认证；完整证据体积约 635 MiB，复查前注意内存和磁盘。
更新后的应用可能有不同哈希和 chunk 名，必须重新识别版本，不能把路径不存在当成能力消失。

## 12. 本次交付状态

仅新增本调研文档与文档地图索引；没有实现功能、改 ROADMAP 状态、提交 / 推送或发布。
文档验证限于内容、证据锚点、本地链接与 diff；没有重跑产品测试，也没有把静态研究写成真实业务验收。
