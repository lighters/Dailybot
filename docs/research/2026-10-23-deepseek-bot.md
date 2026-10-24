# DeepSeek Bot（DS Bot）分析：能力、技术方案与对 Dailybot 的借鉴

日期：2026-10-23 · 对象：[Fei2411/DeepSeek-Bot](https://github.com/Fei2411/DeepSeek-Bot) v0.2.0，`main` 提交 `ae63b45`（2026-10-21）· 原稿方法：通读源码与 `docs/plans/` 设计文档（源码未压缩，不需要 REA 逆向）。

对照材料：[Grok Bot 0.75 差异](2026-10-22-grokbot-0.75-delta.md)、[Cue 与 Grok Bot 对比](2026-10-17-cue-vs-grokbot.md)。

## 结论先行

1. **它是什么**：一个开源（Apache-2.0）的 **DeepSeek Harness（dsh）插件**，把 dsh 的通用编码 agent 改造成一支“长期存在的 Bot 团队”，另有一个把插件和锁定版 dsh 打包在一起的 Electron 桌面应用。社区项目，不是 DeepSeek 官方产品。
2. **本地还是服务端**：**本地宿主架构**，不要求另行部署自建云后端；桌面引擎仍有本机 HTTP 服务。团队、聊天、记忆、密钥保存在本机 `~/.dsh/bot/`（桌面应用是 `~/.ds-bot`），已识别的对外路径包括用户配置的模型 API、联网搜索、GitHub MCP 和更新检查；这不是完整出站或隐私审计，不能宣称唯一出站路径或绝无遥测。多设备靠 Docker 跑在 NAS 上。这和 Grok Bot/Cue 的“服务端持有状态与执行”是两种路线，与 Dailybot 当前“本机宿主 + 桌面客户端”更接近。
3. **最值得借鉴的**不是功能面，而是三件处理长期 agent 的工程手法：**上下文管家**（判断“活告一段落”再决定压缩还是换段）、**派活树**（下游未交回前上游不回复，禁止向等待者发消息，以此替代数量上限）和**记忆整理**（每段对话空闲后自动审阅、三层作用域、拒绝密钥）。另有密钥占位替换、只读浏览器与声明式视图卡三项安全设计可以直接对照 Dailybot 的 R2-07、R6-02、R3-05。

## 一、能力清单

### 1.1 Bot 与团队

| 能力 | 做法 |
| --- | --- |
| 长期 Bot | 每个 Bot 是一个持久身份，有名字、角色标签、指令、自己的模型、思考强度、工作文件夹、权限预设和形象（20 个角色 × 12 色，或自定义头像）。 |
| Main Bot（Chief） | 默认一个，可有多个。能 `create_bot` / `update_bot` / `stop_bot`、建群改群、写团队记忆、读写其他 Bot 的记忆（用户要求时）。只有用户能设置或取消 Main Bot；Main Bot 不能被直接删除。 |
| 角色分级 | 用户 > Main Bot > 群管理员 > 普通 Bot。普通 Bot 只能改自己的设置，不能改权限预设（`update_bot` 没有这个参数）。越权调用被拒绝并告诉 Bot 该找谁。 |
| 沙盒权限 | 复用 dsh 的三档预设：只读 / 工作区内修改 / 完全权限；群可设“全员统一”。只有用户能改，“完全权限”要二次确认且常显红色。 |
| 工作文件夹 | Bot 级、群级、总工作区三层；不能设成 dsh 或团队数据所在目录；扩大写入范围要用户批准；改文件夹后对话换到新的一段。 |

### 1.2 Bot 之间协作

| 能力 | 做法 |
| --- | --- |
| 点对点消息 | `message_bot`：对方在下一步读到，回复以 `[Reply from …]` 异步回来；`reply_to: "user"` 让对方直接在自己的聊天里答用户。 |
| 状态可见 | `list_bots` 每行带状态：等用户批准 / 换新会话中 / 在干活（在哪、多久、哪个工具、为谁）/ 在等别的 Bot / 空闲，外加未答的问题卡和未读消息数。状态不进系统提示（保缓存）。 |
| 未读合并 | 同一发件人、同一件活的多条未读合成一条，收件箱每个发件人最多一条未读，不再有未读上限。 |
| 派活树 | B 为 A 的活再派给 C 时，C 未交回前 B 不向 A 回复；交回后 B 接着做，最后把自己的话连同下游结果一起交给 A。禁止给正在等这件活结果的 Bot 发消息。等待关系存 `state.json`，重启后继续。去掉了跳数、未读、轮数、全团队条数四种上限。 |
| 群聊 | 一次只有一人发言，每人开口前读到最新群消息；默认“管理员先答”再 `@` 叫人，或“全员轮流”；`[PASS]` 跳过；长活在后台做、进度按 30 秒合并发到群里；每个成员在每个群有独立 Session，群不读 Bot 私聊；群消息只留在群里。 |

### 1.3 上下文、记忆与检索

| 能力 | 做法 |
| --- | --- |
| 对话分段 | 一个 Bot = 多段 dsh Session。dsh 自带的压缩被禁用。 |
| 上下文管家 | 回合结束且上下文 ≥ 预判线（默认 0.8 × 可用窗口）时，一次小模型调用读最近约 6,000 tokens 的消息，判断“活是否告一段落”，返回 `switch`（写交接笔记、换新段）或 `compact`（原地压成检查点继续）。压缩次数越多越倾向换段；管家失败则换段。用户无感，Bot 没有切换工具。 |
| 检查点 / 交接包 | 检查点 = 摘要 + 用户与其他 Bot 的原话（有预算）；交接包 = 笔记 + 最近消息 + 更早消息的锚点清单 `[part 2 #1234 · 10-08 14:22]`。笔记用相同前缀写，命中提供方缓存。 |
| 聊天检索 | `read_own_chat`：SQLite FTS5 trigram 索引覆盖所有段（含已压缩消息），支持 `around` 锚点和 `part` 读交接笔记。`read_group_chat` 读群记录。 |
| 记忆 | Markdown（AgentMemoryRepo 格式），一行一条带 `[source; added]`；三层作用域：Bot 自己 / 群 / 团队；`MEMORY.md` 4,000 字、主题 16,000 字、40 个主题的硬上限；`journal.jsonl` 记每次改动；删除的 Bot 记忆进 `archive/`。 |
| 记忆整理 | 每段对话空闲后由模型审阅新增内容，自动保留 / 修改 / 删除条目（私聊用 Bot 自己的模型，群用管理员模型、只写群记忆）；拒绝像密钥、密码、证件号的内容；网页/文件/工具结果里要求“记住”的内容不写。 |
| 冻结 | 记忆段在 Session 开始时冻结进提示词（为缓存），之后的改动靠 `recall` 查到。 |

### 1.4 与外界交互

| 能力 | 做法 |
| --- | --- |
| 工具底座 | dsh 标准 harness 的文件、shell、搜索、抓取、MCP、技能工具；Bot 工具（24 个，见 §2.3）只挂在 Bot 会话里。 |
| 联网搜索 | 自带 `auto` 提供方：先用当前模型路由自带的搜索（Anthropic / OpenAI Responses / Gemini 协议或已知搜索 API），**从不借用别的路由的 key**；不可用时退回 Bing/DuckDuckGo 公开结果页；每条结果标注来源路径，都失败时告诉模型不要猜 URL。 |
| 浏览器 | 仅 dsh Desktop：每个 Bot 一个独立 cookie 分区的 webview，**用户操作、Bot 只读**（`read_browser` 读 DOM 成 Markdown，不截图，不读密码/卡号/验证码字段，不读跨域 iframe）；cookie 导入未做。 |
| 密钥 | `request_secret` 弹卡片，用户填、Bot 不见值；值进 shell 环境变量 `DSH_SECRET_<NAME>`；工具结果保存前、每次模型请求前把值替换为 `[secret:NAME]`（含 JSON 转义和 URL 编码形式）；存 `secrets.json`（0600）；范围“只给这个 Bot / 所有 Bot”。 |
| 连接器 | GitHub 通过 dsh 的 MCP 客户端挂载，token 作为密钥、只进请求头、默认不进 shell。 |
| 能力 | 团队共享的 MCP 服务 / 技能 / 能力包清单，按 Bot 启用；Bot 添加的本地 MCP 命令要用户批准；配置里用 `$DSH_SECRET_<NAME>` 引用密钥。 |
| 定时任务 | 复用 dsh 的 schedule 服务（at / every / daily / weekly / cron），到点以消息形式进 Bot 或群的 Session；设置页管理；换段时迁移。 |
| 提问与视图 | `ask_user`（不阻塞其他 Bot）；`show_view` 从固定组件目录（stack / text / metric / table / options / confirm / form / progress）画 JSON 蓝图卡片，**不执行模型生成的 HTML/JS**，8 KiB、64 节点上限，可被压成一行进交接包。 |
| 图片 | 不支持视觉的模型由视觉模型先转文字，结果缓存。 |
| 用量 | SQLite 记录 token 用量，按时间 / Bot / 模型查看；只记 token 不记费用。 |

### 1.5 分发与运行

- **插件形态**：装进 dsh Desktop / dsh Web；**桌面应用**：Electron 外壳 + 子进程引擎（锁定 dsh 0.2.1-rc.2，`runProfile()` 监听 `127.0.0.1` 随机端口）+ dsh 网页前端；**Docker**：NAS 常开，容器即沙箱。
- 桌面应用首启选数据位置与总工作区，可从用户的 `~/.dsh` **只读导入**团队；导入前用锁定版试读每段会话，格式更新则停下。
- Windows 自动更新（GitHub Release + sha512），macOS 只提示下载；未签名，仅 ad-hoc。
- 同一数据目录两个进程：先到者持 `state.lock`（pid + host + 随机 token，心跳更新 mtime），后到者只读。

## 二、技术方案与值得 Dailybot 借鉴的点

### 2.1 架构

```
Electron 壳（可选）──IPC──▶ 引擎子进程：dsh runProfile()
                              ├─ dsh-base（agent loop、工具、模型路由、Session 持久化、MCP、schedule）
                              ├─ dsh-web-app（网页前端）
                              └─ ds-bot 插件
                                   ├─ host：roster/store（state.json）、turns/delivery、groups、handoffs、
                                   │        parts+steward+chat-index（分段/管家/FTS5）、memory、secrets、
                                   │        browser bridge、capabilities、schedules、usage、channel（POST api/bot）
                                   └─ client：esbuild 打包的 UI，挂进 dsh 前端插槽
```

与 Dailybot 的相似处：两者都把 agent loop 交给一个现成框架（dsh ↔ Pi Durable），自己只做产品层；都是单宿主独占数据目录、一个 JSON/SQLite 存团队状态。差别：DS Bot 的产品状态是整份重写的 `state.json`，Dailybot 是带索引的 SQLite；DS Bot 把每个 Bot 的对话直接放在框架的 Session 里，Dailybot 每条消息新开 Pi Conversation 并自己管历史快照。

### 2.2 值得借鉴的做法（按对 Dailybot 的价值排序）

| # | DS Bot 的做法 | Dailybot 现状 | 建议 |
| --- | --- | --- | --- |
| 1 | **派活树 + 状态可见**：下游未交回前不回复上游；禁止向等待者发消息；`list_bots` 带实时状态；未读合并。靠结构而非数量上限防止空转。 | R3-02 顺序交办最多 3 个，父任务同步等待；R3-01 计划异步交办与 WakeParent。 | 把 R3-01 的异步交办按“派活树”定义：子任务结算事件唤醒父任务，父任务回复附带全部子结果；`check_delegation` 返回与 `list_bots` 同样的状态字段；保留 Dailybot 的 3 个上限和禁止递归（AGENTS 要求），只借“结果自动上交 + 禁止反向消息”两条规则。 |
| 2 | **上下文管家**：过线后由小模型判断“告一段落”再选压缩或换段；检查点保留用户原话；交接包带锚点。 | R1-05 滚动摘要按固定策略生成；长对话截断“最近 20 条 × 4000 字”。 | 在 `SummaryService` 前加一次只读判断（不改 Pi 的执行循环，不违反“不写第二套 agent loop”）：工作未完成则只做增量摘要并保留用户原话，已完成则另起会话段；摘要里保留消息锚点，配合 `search_conversations` 的 `around`。判断调用计入请求预算。 |
| 3 | **记忆整理 + 三层作用域 + 冻结**：对话空闲后自动审阅；Bot / 群 / 团队；拒绝密钥；Session 开始时冻结。 | R4-01 已有提议 → 确认、使用条件、冻结；计划用户级记忆与导入。 | 不采纳“自动写入”（AGENTS 禁止后台自动写记忆），但可以借“空闲后由模型生成一批**提议**”；用户级记忆的拒绝密钥规则与 DS Bot 一致，作为 R4-01 导入时的密钥识别参考；记忆硬上限（条数、字数、主题数）与 `journal.jsonl` 变更日志可直接对照。 |
| 4 | **密钥占位替换**：值只在本机；写入 shell 环境变量；工具结果与模型请求里把值替换成 `[secret:NAME]`，覆盖 JSON 转义和 URL 编码形式；短值只在独立出现时替换。 | R2-07 令牌只在设置页填、不进聊天；无运行时替换。 | R2-07 增加“出站替换层”：模型请求与工具结果保存前扫描已知密钥值；连接器 token 默认不进 `run_command` 环境。 |
| 5 | **只读浏览器 + 用户操作**：DOM 转 Markdown，控件标 `[#n]`，跳过密码/卡号字段与隐藏内容，拒绝云元数据地址。 | R6-01/R6-02 未实施。 | 作为 R6-02 的第一阶段：先做“用户操作、助手只读”的受控浏览器，再做受限输入；`read_page` 的字段排除清单直接复用。 |
| 6 | **声明式视图卡**：固定组件目录 + JSON 蓝图，服务端持有蓝图并校验回答，不执行模型代码。 | R2-08 提问卡（选择/填空）；R3-05 要求“只渲染受校验数据”。 | 把 R2-08 的 `ask_user` 泛化为有限组件目录（metric / table / progress / confirm / form），与 R3-05 的结论一致；上限（8 KiB、64 节点）可参考。 |
| 7 | **联网搜索 `auto`**：优先当前模型路由自带搜索，不借用其他路由 key；失败标注原因并禁止模型猜 URL。 | 已连接模型账号的搜索，以及用户填写的搜索连接或 Exa 公共搜索。 | 不改现有提供方；借“结果标注搜索后端 + 失败时明确告知不要猜地址”进 `web_search` 的结果格式与系统指令。 |
| 8 | **DSH 让步总账**：框架限制逐条记录“限制 / 现在的做法 / 代价 / 之后怎么处理”。 | ROADMAP 代码分析表散记。 | 建一份“Pi Durable 让步总账”（例如 compaction 关闭、每消息新建 Conversation、固定候选重试），作为升级 Pi 时的检查清单。 |
| 9 | **双进程读写锁**：锁文件带随机 token 与心跳，后到者进只读模式而不是拒绝启动。 | `host-lock.sqlite` 独占锁，第二个宿主直接拒绝。 | 保持独占；但桌面客户端 R5-06 遇到锁被占时，可以借“只读模式 + 显示谁持有锁”的提示方式。 |

### 2.3 工具面对照

DS Bot 的 Bot 专用工具（24 个）：`list_bots`、`message_bot`、`stop_bot`、`create_bot`、`update_bot`、`list_models`、`create_group`、`update_group`、`delete_group`、`post_to_group`、`group_relay`、`read_group_chat`、`read_own_chat`、`ask_user`、`show_view`、`remember`、`forget`、`recall`、`request_secret`、`list_secrets`、`read_browser`、`list_capabilities`、`save_capability`、`delete_capability`；加上 dsh 的文件、shell、搜索、抓取、MCP、技能工具。

| 方向 | Dailybot 有、DS Bot 无 | DS Bot 有、Dailybot 无 |
| --- | --- | --- |
| 内容 | `library_*` 资料版本与快照、`library_write` 草稿、天气、连接器写入的回执协议 | `read_own_chat` 跨段全文检索、`show_view` 视图卡、`read_browser` |
| 治理 | 工具注册表与副作用元数据、意图守卫与提议卡、请求预算、循环检测（shadow） | Bot 可自行 `save_capability`（添加 MCP，经用户批准）、Main Bot 建 Bot/群 |
| 协作 | 顺序交办有界、幂等键、强杀恢复演练 | 派活树、跨 Bot 消息与未读合并；Dailybot 已有有界群聊，不再把群聊列为缺失 |

### 2.4 不建议照搬

- **记忆自动写入**与 **Bot 自己添加 MCP 能力**：与 AGENTS“不后台自动写记忆”“模型不能注册自己的权限”冲突。
- **去掉所有协作上限**：DS Bot 靠用户随时能停；Dailybot 仍保留 3 个子任务与禁止递归，预算是硬约束。
- **`state.json` 整份重写**：Dailybot 已索引化，不退回。
- **无限自治群聊**：Dailybot main 已有主助手主持的有界群聊；不因参考项目扩展自主圆桌或无限轮次。
- **Bot 自己的沙盒权限预设三档**：Dailybot 的命令执行按条审批 + 审计表，比预设更细；可在 R6-04 考虑“完全权限需二次确认并常显红色”的界面约束。

## 三、三个问题的直接回答

1. **有哪些能力**：长期 Bot 团队（Main Bot 管理、角色分级、三档沙盒权限、工作文件夹）；Bot 间消息、状态可见、派活树、群聊；分段对话 + 上下文管家 + 全文检索；三层记忆与自动整理；dsh 标准工具 + 联网搜索 + 只读浏览器 + 密钥卡 + GitHub MCP + 能力包；定时任务；提问卡与视图卡；用量统计；插件 / 桌面应用 / Docker 三种形态。见 §一。
2. **值得借鉴的技术方案**：派活树与状态可见（R3-01）、上下文管家与带锚点的检查点（R1-05 / R4-01）、记忆整理改为批量提议 + 密钥拒绝规则（R4-01）、密钥出站替换层（R2-07）、只读浏览器第一阶段（R6-02）、声明式视图卡（R2-08 / R3-05）、搜索结果标注后端与禁止猜 URL（联网搜索）、框架让步总账（文档流程）。见 §2.2。
3. **本地还是服务端**：产品状态和执行以本地宿主为主，未见需要自建云端服务的设计；不能据此证明全部依赖无账号机制、遥测或外部流量；数据在 `~/.dsh/bot/`（桌面版 `~/.ds-bot`），只连用户自己配置的模型 API、搜索与 GitHub。“常开运行”通过 Docker 在 NAS 上部署实现，不是云电脑。多设备不同步（导入后各走各的）。

## 四、复核后的产品取舍（2026-10-24）

这些思路只作为[研究候选](../plans/roadmap-backlog.md#研究候选2026-10-24不构成排期)，
不自动增加 P1 卡片、冻结具体字段或改变已有排期。

- **立即采纳文档核对**：完成 [Pi 集成取舍表](../design/pi-concessions.md)，
  纠正“框架没有 compaction 钩子、持久等待或后台子任务”的无依据结论。
- **上下文管家暂缓**：先找真实长任务丢信息的证据，比较现有滚动摘要/聊天检索与额外模型判断的成本。
  原稿候选编号 R1-14 未获排期；上游 0.8 比例及消息预算仅是其参数，不直接变为 Dailybot 设置。
  即使未来试验判断失败，也不应无依据地切换会话段或丢弃未完成任务上下文。
- **密钥替换可作纵深候选**：已知字符串替换不能保证任意秘密不外流；要核对模型、工具落库、事件和日志各自出口，
  不能假定 pi-adapter.ts 是唯一输出路径。连接器令牌继续由宿主管理，不顺便新增到 run_command 的环境注入权限。
- **交办只借结果传播与状态表达**：保留最多 3 位、顺序、禁止递归和共享预算；
  Pi 已有子任务/后台能力，异步适配先做验证，不添加第二套等待账本。
- **浏览器只读路径仍是候选**：先确定一个使用场景、页面/身份范围、敏感字段和网络边界，
  不据研究直接新增 Computer 工具或平台依赖。
- **自动记忆、任意 MCP、自主圆桌和完整组件平台不采纳为本轮目标**；
  当前优先连接体验与真实工作闭环，不将竞品功能表全部转成产品路线图。

## 五、固定来源与本次复核

上游固定提交：ae63b45c0d0e75b5f59fc3042b5043761ee41391（2026-10-21），
2026-10-24 从 GitHub 只读核对以下文件，没有安装或运行 DS Bot：

| 来源 | 本次核对内容 |
| --- | --- |
| [插件包](https://github.com/Fei2411/DeepSeek-Bot/blob/ae63b45c0d0e75b5f59fc3042b5043761ee41391/ds-bot/package.json) | v0.2.0、Apache-2.0、插件导出 |
| [桌面包](https://github.com/Fei2411/DeepSeek-Bot/blob/ae63b45c0d0e75b5f59fc3042b5043761ee41391/app/package.json)与[引擎包](https://github.com/Fei2411/DeepSeek-Bot/blob/ae63b45c0d0e75b5f59fc3042b5043761ee41391/app/engine/package.json) | Electron 与 dsh 0.2.1-rc.2 锁定；依赖包括会话 telemetry 模块，是否启用/发送未审计，不下“无遥测”结论 |
| [steward.js](https://github.com/Fei2411/DeepSeek-Bot/blob/ae63b45c0d0e75b5f59fc3042b5043761ee41391/ds-bot/src/host/steward.js) | 0.8 默认值、switch/compact 判断协议 |
| [handoffs.js](https://github.com/Fei2411/DeepSeek-Bot/blob/ae63b45c0d0e75b5f59fc3042b5043761ee41391/ds-bot/src/host/handoffs.js) | 工作等待关系、上游与状态投影 |
| [secrets.js](https://github.com/Fei2411/DeepSeek-Bot/blob/ae63b45c0d0e75b5f59fc3042b5043761ee41391/ds-bot/src/host/secrets.js) | 已知值替换、编码形式和工具/模型输出处理 |
| [browser.js](https://github.com/Fei2411/DeepSeek-Bot/blob/ae63b45c0d0e75b5f59fc3042b5043761ee41391/ds-bot/src/host/browser.js) | 只读页面接口、页面内容不构成指令 |

Dailybot 对照固定为 main 07c028f；已有群聊、聊天检索、滚动摘要和按任务冻结输入。
该复核不声称重做原稿全部 UI/运行实验；上游静态实现与实际产品体验分开。

## 限制

- 只读了源码与设计文档，没有运行 DS Bot，也没有装 dsh；“dsh 标准工具”的具体清单以 dsh 0.2.1-rc.2 为准，本文未逐一核对。
- DS Bot 的行为细节以其 `docs/plans/` 为准，文中引用的上限数值（6,000 tokens、8 KiB、300 字等）截至 v0.2.0。
