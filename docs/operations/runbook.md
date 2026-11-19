# Dailybot 本地运行说明

控件样式检查：构建后运行 `pnpm e2e e2e-form-styles.mjs e2e-sweep.mjs --keep`，合成环境检查原生样式遗漏和布局溢出。
密钥表单局部修复验证：构建后运行 `pnpm e2e e2e-workspace-models.mjs --keep`。
使用隔离合成服务，检查浅深色三宽字段、错误后输入保留、验证后保存与预算不变；不使用真实密钥。

桌面窗口间距排查：`?shell=desktop` 且视口大于 800px 时，收起栏宽 96px；
普通网页收起栏仍宽 72px。原生红黄绿按钮由 Electron `hiddenInset` 提供，网页截图不含系统按钮；
[本次验证范围](2026-11-16-desktop-titlebar-spacing-acceptance.md)。

## 外观与主题（2026-11-16）

账户 → 设置 → 外观（`#settings/appearance`），选择配色模式后，点色球分别设置浅色／深色主题，
点主题方框任意留白或主题名同时采用两套配色，卡内导出／编辑按钮保持独立操作。
创建／编辑即时预览，取消恢复；导入支持本地 JSON 文件、拖放与粘贴，导出下载 JSON。
主题只保存在当前浏览器／桌面客户端，不通过宿主同步到手机；同一浏览器的标签页自动同步。
跟随系统时，系统明暗变化也适用于正在编辑的预览。

保留原 `dailybot.theme`，新增 `dailybot.appearance` 版本 1 偏好，最多保存 20 个自定义主题。
文件上限 16 KiB，名称上限 40 字符，颜色仅六位 HEX；不支持 T3／VS Code 文件、任意 CSS 或远程资源。
读取失败或损坏数据回退默认；保存被浏览器阻止时，只应用于当前访问并显示未保存提示。
备份配色用主题卡的导出；选 Dailybot 恢复默认颜色，删除自定义主题会清理对应浅深引用。
旧版本忽略新增偏好键，原明暗偏好仍可读取，不涉及宿主 SQLite 或凭据迁移。

验证：`pnpm e2e e2e-appearance.mjs e2e-ui-sdk-settings.mjs --keep`，
使用隔离宿主／组件夹具，无真实模型调用；[详细证据](2026-11-16-appearance-themes-acceptance.md)。

## 临时固定企业授权码（2026-11-07，网关部署前）

Owner 要求临时固定码：`DAILYBOT-ENTERPRISE-2026`。这是随代码公开的启用开关，不是安全许可或上游凭据。
不部署授权网关时，管理员将真正的上游 API Key 放入宿主数据目录下的 `enterprise-api-key`，文件权限必须为0600，
拒绝符号链接及组/其他用户可读文件；文件已加入gitignore。不要把网站密码填进去，不将Key写入源码/安装包/launchd。
宿主启动读取后固定直连 `https://s2api.yuncheng-group.com/v1`，用户输入固定码才加入路由；没有Key文件则显示未配置，不能启用。
启用只核对固定码和本机配置存在，不调用模型、不验证上游余额或Key有效性；实际请求失败仍按原失败流程显示。
密钥文件变更需要重启宿主，已有任务仍须按原停止/恢复规则操作。固定模式不提供服务端撤销、到期或企业额度查询。
宿主仍执行每日/单任务请求预算，不代表上游金额限制。停用删除本机启用记录，Key文件保留但不能因此自动启用。

后续配置 `DAILYBOT_ENTERPRISE_GATEWAY_URL` 后强制切换动态模式，旧固定码不被发送到网关、不能绕过动态验证；
已提供但非法/空的地址会拒绝宿主启动，不会读取直连Key或降级固定模式；修正地址后可重试，失败会释放宿主锁。
服务重装/桌面接管未提供地址覆盖时继承已安装值，显式非空地址替换原值；ServiceManager内部以null明确清除。
空环境变量不是清除操作，会保留到plist并由宿主报错。固定→动态后的额度查询也先检查凭据兼容性，不发送旧固定码。
旧启用记录显示需重新授权，必须取得网关签发的有效设备码。回滚旧PR版本不识别固定模式，先停用并停止任务再回滚。

## 企业授权版（2026-11-07，分支）

同一客户端，企业模型默认不启用；个人继续从设置 → 模型服务添加自己的账号。
管理员签发企业设备授权码后，用户在该页“企业授权”输入并验证；停用只删除本机授权，不自动续开。
自配模型优先规则保持，企业模型只在没有可服务该档位的自配模型时使用。

授权网关运行于独立数据目录，不能和旧免费网关共用数据库或端口：

```sh
# 上游 Key 通过服务端受保护环境提供，不写入命令行、仓库或客户端
GATEWAY_MODE=enterprise GATEWAY_DATA_DIR=/srv/dailybot-enterprise pnpm gateway
GATEWAY_DATA_DIR=/srv/dailybot-enterprise pnpm gateway:admin enterprise 设备名称
```

前者需要服务端 `ENTERPRISE_UPSTREAM_API_KEY`，固定上游为 `https://s2api.yuncheng-group.com/v1`，
固定模型 `gpt-6.1-terra`。后者只显示一次授权码与 device id，授权码属于敏感设备令牌，分发时按凭据保护。
`revoke-device <id>` 可撤销；每次模型转发前都检查。现阶段不自动绑定硬件或提供到期时间，不能宣传有这些能力。

宿主通过可信运行环境的 `DAILYBOT_ENTERPRISE_GATEWAY_URL=https://<企业授权服务域名>` 接入；
服务安装会写入 launchd 公共地址，不携带密码/Key。未配置则设置显示尚未开放；不把 s2api 的 /v1 当授权服务地址。
网关需部署 HTTPS，并配置反向代理访问控制、请求体限制及限流；未经 Owner 指定目标与费用范围不部署。
当前 GatewayStore 仍使用既有上海自然日请求、并发、全局日/月上限，不代表已批准线上成本预算。

安全与恢复：上游网站密码不进入客户端，设备令牌只在宿主 0600 凭据文件保存，网关仅存哈希。
数据表无迁移，使用新网关目录；部署前备份 product 与 gateway SQLite。回滚旧代码会忽略新 provider 凭据，
不可在有企业任务未结束时回滚；先停止任务、停用本机企业授权并服务端撤销，再恢复备份/旧代码。
没有实际部署、创建真实 API Key、修改网站密码或发起真实模型请求。真实验收需指定成本上限和小场景。

## 环境与启动

- 验证环境：Node 24.19.0；Pi Durable、Pi AI、Chord 均锁定 1.1.0。
- `pnpm install --frozen-lockfile` 安装，`pnpm build` 构建，`pnpm start` 启动正式构建。
- 默认地址 `http://127.0.0.1:4317`，监听本机；可按 [跨设备说明](device-access.md) 启用私网配对，不支持公网部署。
- 数据目录默认 `.dailybot/`；`DAILYBOT_DATA_DIR` 可指定独立目录。后台服务用 `pnpm service install --data-dir <绝对路径> --no-import` 切到另一个数据目录（例如干净的个人环境），`pnpm service status` 与详情“运行设备”页的“环境”显示目录名；之后不带 `--data-dir` 再次 `install` 会切回默认目录，不会提示。`DAILYBOT_PORT` 可指定端口，改变端口时需同步 API origin allowlist。`pnpm dev` 后端默认 4318（`pnpm start` 与后台服务为 4317），`DAILYBOT_PORT` 始终优先；Vite 代理默认指向 4318。
- 搜索服务：默认不需要配置，见下方“联网搜索”。`DAILYBOT_SEARCH_PROVIDER=faux` 只用于离线开发和测试，设置后固定使用它。
- 天气查询：使用真实模型、能用工具的任务（主助手、专业 Bot、交办子任务、Routine）都有只读工具 `weather_forecast`，数据来自 [Open-Meteo](https://open-meteo.com/)，无需 Key 或配置，不受 Bot 的 web 开关影响。每次运行最多查询 4 次，记录在 `capability_calls`（`weather.forecast`）。Open-Meteo 是境外服务，跟随上面的代理设置；网络不通时 Bot 回答“天气服务暂时不可用”。没有给城市时先用该助手记忆里的城市，记忆里也没有才追问。设计见 [天气查询工具设计](../design/2026-10-19-weather-tool-design.md)。
- 权限总览（R2-16）：`GET /api/permissions` 只读，按未归档助手列出读网页（含 revision）、连接器授权（`listWhere`，含名称与令牌状态）、已启用技能（含 revision）与本机执行模式（`local` 表示这台 Mac）。撤销走各自已有接口；连接器 `PUT /api/bots/:id/connectors/:connectorId` 可带 `expected`（撤销前或选择器打开时的资源列表），与当前不同返回 409；缩小授权不向服务核对，令牌失效时也能撤销；核对新增资源期间若已有授权被别处撤销，保存返回 409，不会未经核对把它加回来。
- 计划“现在运行一次”：`POST /api/bots/:id/routines/:routineId/run {requestId}`。按已保存的设置（技能、来源、有变化才提醒的上一次结果）马上提交一次计划任务，算作计划的最近一次运行；下次运行时间、版本和暂停状态不变；也会进入“计划结果”并照常通知。一次性计划、助手已归档、技能已归档、上一次运行还没结束、今日真实模型请求已到上限时拒绝（只在首次提交时检查，同一请求标识重试拿回原任务）。
- 技能“交办时也可用”（`forHandoffs`）：默认关闭。打开后，主助手把工作交给启用了这个技能的专业助手时，交办任务冻结这类技能并可用 `use_skill` 读取；没打开的技能交办时看不到。
- 技能的历史版本：每次新建或修改技能都保存一份 `skill-rev` 记录（升级前的技能在第一次修改时补存修改前的那一版）；`GET /api/skills/:id/revisions` 列出，`POST /api/skills/:id/restore {revision, expectedRevision}` 把旧版本存成新的一版。已归档的技能不能查看或恢复。回滚到上一版时这些记录被忽略，技能本身不受影响。
- 记忆的使用条件：详情 → 记忆里每条可写“什么时候用”（最多 60 字，例如“写周报时”）。有条件的记忆只在本轮请求符合时使用，留空表示总是使用；任务提交时连同条件一起冻结。回滚到上一版后，有条件的记忆会变成总是使用（上一版不读这个字段）。
- 目标（R7-01，方向 A，2026-10-27）：`GET /api/goals`（不列已归档助手的目标，恢复后回来；这些目标的操作和挂计划都返回 409“请先恢复归档 Bot”）；`POST /api/goals/:id/actions {action, expectedRevision}`（pause / resume / complete / end）；`POST /api/goals/:id/routines {routineId, linked, expectedRevision}` 把负责助手的计划挂到目标上。助手的聊天和计划任务在提交时冻结它进行中的目标：最多最近更新的 5 个，标题、完成条件、每次交付和创建时写的下一步合计不超过 2,000 字，超出的从最旧的开始不带（`GOAL_CONTEXT_MAX`、`GOAL_CONTEXT_CHARACTERS`）；不带的个数记在任务的 `goalsOmitted`，指令里告诉模型“另有 N 个进行中的目标未列出”，让它请用户在目标面板查看。数据：产品库 `records` 表里新增 `goal` 记录，计划记录多一个可选的 `pausedByGoal`，任务多一个可选的 `goalContext`，提议卡多一种 `create_goal`；不加表、不改库版本，所以升级不跑迁移、也不生成自动备份。回滚到上一版：目标记录和新字段被忽略；被目标暂停的计划保持暂停，要在助手详情里手动恢复；还没确认的目标提议卡在上一版里点确认不会建目标却显示已确认，“待处理”里种类为空，所以回滚前先在聊天里处理或拒绝这些卡。备份照下文“备份前停止服务，复制整个数据目录”。
- 目标运行归属（2026-11-13）：`TaskRecord.goalAssignment={goalId,revision}`在首次任务准入事务内冻结。
  定时、手动和邮件运行只归当前同助手的active关联目标；显式改稿、重发和补回复继承原归属，引用/材料复用不继承。
  `GET /api/goals/:id/progress`只读返回最近10条精确归属运行（排除撤回、仅补回复与模拟重答），附明确保存/发布的成果标识。
  不返回任务正文、邮件、原始错误或凭据。目标详情的“最近运行”由此读取；不据任务成功自动完成目标。
  #112 首屏修复：标题、状态后直接显示最近运行，创建约定与计划在后；无归属和读取失败继续显示原状态。
  只调整 Web 顺序，无迁移；回滚 Web 提交即可恢复旧布局。[三宽验收](2026-11-13-goal-first-screen-acceptance.md)。
  仅新增可选JSON字段，不改表、不跑迁移、不回填旧任务。升级前停宿主后备份整个数据目录；
  回滚代码后旧宿主忽略字段，保留数据和计划现态。新客户端配旧宿主时明确显示读取错误，不猜测历史归属。
  [验收与SIGKILL证据](2026-11-13-goal-progress-acceptance.md)。
- 目标计划次级摘要（2026-11-13，组合验收通过）：沿用`GET /api/bots/:id/details`的routines，
  GoalPlan只增加可选nextRunAt/lastError/pausedByGoal/trigger/until/mailStatus字段，没有新HTTP端点或持久结构。
  旧最小DTO仍可关联，缺时间时显示尚无下一次计划时间；过去时间仅为原定，until不用于判定结束。
  未暂停错误显示上次记录，邮件只展示已有检查记录。目标与计划快照不匹配时显示正在更新，保留行与焦点。
  构建后的隔离回归使用`pnpm e2e e2e-goal-plan-status.mjs e2e-goal-plan-status-ui.mjs e2e-goal-action-feedback.mjs --keep`，
  依次覆盖真实HTTP、组件/合成读取与真实跨访问回执；需要pw-local受管Chromium与协调者注册的runner recipe。
  本轮没有迁移，回滚Web代码即可恢复旧显示，不改变目标或计划；[验收范围](2026-11-13-goal-plan-status-acceptance.md)。
- BotDetails 责任摘要（P1，分支）：现有 `GET /api/bots/:id/details` 增加只读 `responsibility`，不新增 API 写入口或持久状态。字段为当前未结束目标（最多 3 个与省略数）、最近非撤回且非内部摘要任务的最小状态、最近用户保存的成功成果、该助手在既有 pending 投影中的件数和最早卡片摘要、现有通知的未查看数。任务请求和卡片摘要只取前 120 字（超长带省略号），计划与宿主仍使用 details 原字段。UI 在身份下面显示；读取失败撤下旧摘要，恢复读取后按最新事实展示。没有数据库迁移、模型调用或权限变更，旧客户端忽略新增字段；回滚代码即可恢复旧界面。验收见 [P1 责任摘要](2026-10-28-bot-responsibility-acceptance.md)。
- 目标审阅修复（2026-10-28，PR #84）：明确暂停或恢复计划，即使状态相同，也清掉 `pausedByGoal`；普通编辑保留。每次 goal 写入发出带 `botId` 的 `goal.updated`，事件只带目标 id、revision、status，不带目标内容；事件与关联计划的状态同事务提交。客户端首次加载、常规刷新和事件流 reset 都读 `/api/goals`，其他助手的目标更新也刷新全局目标列表。目标卡复用动作守卫校验完整当前请求，不能从否定、讨论或翻译里摘出“持续 / 每周”来生成卡。恢复演练：`pnpm test tests/goals-recovery.test.ts`；详见 [PR #84 验收](2026-10-28-goals-pr-review.md)。
- 目标暂停屏障（2026-11-12）：手动运行在首次准入事务内读取当前计划和 `pausedByGoal` 指向的目标。
  仅当计划仍暂停、目标仍暂停、Bot 一致、目标仍关联该计划时返回 409；拒绝不新增任务、聊天、Outbox 或幂等结果。
  已准入请求重放不再检查此屏障；新请求需先继续目标或明确恢复单个计划。显式暂停/恢复单计划仍清除暂停归属，普通编辑保留。
  已完成/结束目标、解除关联或缺失目标留下的旧标记不阻止独立计划或新目标复用；不从历史关联猜测任务目标归属。
  无存储或配置变化，升级不迁移，回退代码即恢复旧行为；备份沿用现有停宿主后复制完整数据目录的方法。
  定向验证 `pnpm test tests/goal-hold.test.ts tests/goals-recovery.test.ts`；浏览器 `pnpm e2e e2e-goal-hold.mjs --keep`。
- 模型提议记忆：使用真实模型的用户聊天（主助手与专业 Bot）有工具 `propose_memory`，用户说出关于自己的长期事实（如所在城市）时生成与“记住……”相同的待确认记忆卡，点确认才保存。指令必须摘自本轮用户消息，每轮最多一张，与已有或待确认记忆重复时不生成。记忆按助手隔离：在 Daily 记住的城市，专业 Bot 看不到。设计见 [模型提议记忆设计](../design/2026-10-19-propose-memory-design.md)。
- 事件流接口：`/api/events?after=<seq>` 支持单调递增事件及 `Last-Event-ID` 断线补齐；包含 `event: delta` 流式文本推送。
- 启动时打开独占 SQLite 宿主锁；若目录被占用则拒绝启动。进程退出或强杀后 OS 自动释放锁。

## Page（当前实施分支，未发布）

原型还原跟进位于 `fix/page-prototype-parity`：目录锚点只滚动当前文档，不修改导航 hash；
单聊/群聊仍共用原输入框，模拟/截断与群请求预算说明保持可见。
验证与预览入口见[还原验收](2026-11-03-page-parity-acceptance.md)，该跟进尚未安装到正式客户端。

自然语言明确要求生成文档时由 `publish_page` 保存一任务一份不可变成果；普通长回复不自动发布。
点 Page 卡进入 Stage，沿原输入框提问或明确修改；只有修改授权才新增版本，当前Stage本轮新版发布后同步正文。
Share 只下载当前确定版本MD/安全HTML；成果“历史与管理”保留版本差异、复制、收录和合法范围的资料/计划动作。
API：`GET /api/pages/:id`、`GET /api/pages/:id/download?format=md|html`；消息只附 `pageReference:{id,version}`。
群修改要求@author，读引用不要求；非群专业child Page回原父聊天，不进入专家私库或私有计划。
正文保存与最终回复独立，回复失败仍可读/导出；回复重试无写工具，不重复Page。
显式Page取消保存只退出成果索引，聊天卡、历史版本和导出仍可用；撤回原消息才禁止读取。
撤回同时清空冻结引用正文并取消活跃引用任务；重发/回答/模拟重答会重验源文档。Task API不返回引用正文。
三项缺陷修复与离线复验见[Page修复复验](2026-11-03-page-fixes-acceptance.md)。
数据仅Task.pageReference与Deliverable.page可选JSON字段，无SQL迁移；旧记录兼容但旧载荷不呈现新Page正文。
回滚前排空/取消任务、停机全目录备份，并成对恢复旧应用/备份，勿让旧运行时接手未结Page任务。
验收与范围见[Page分支验收](2026-11-03-page-acceptance.md)，真实模型/合入推送/发布需另授权。

## workspace-next 验收分支

workspace-next 已在隔离宿主完成验收，并于2026-11-06按本地更新流程安装。实际运行版本以`/api/health`为准。
设置 `#settings/models` 管理连接，
`#settings/usage` 管理请求预算，`#settings/search` 管理联网搜索。旧预算设置仍在原 hash。
渠道与应用快照为明确的未接入说明，电脑操作继续使用现有本机命令确认合同；更新页调用现有客户端入口。
回访摘要读取已有 Inbox / pending，不建立第二份任务状态；点击返回原消息，决策仍在原卡进行。
无数据库迁移，旧数据保持兼容；回退本轮前端及生成 token 即恢复旧布局，不回写用户设置。
[验收与能力差异](2026-11-05-workspace-next-acceptance.md)。

## 聊天阅读布局

已有消息会话使用浮动身份标题与统一960px内容轨道，正文16px；首屏和Page阅读独立。
仅前端与生成token变化，无迁移；回退本轮前端和token恢复旧密度。
[同题测量](2026-11-06-chat-reading-layout-acceptance.md)。

## 使用

1. 点击“新建 Bot”，至少填写名称或职责。
2. 创建后直接进入该 Bot 的聊天，输入任务；Enter 发送，Shift+Enter 换行。
3. 用侧栏切换 Bot；各自的历史与本次任务上下文分别保存。
4. 点击聊天顶部的 Bot 名称修改职责、复制、置顶、隐藏或归档。
5. “工作记录”查看任务阶段、职责版本、Pi 会话和请求上限，进行中任务可取消。

在 Daily 主助手发送“创建一个会议助手，负责准备会议和整理纪要”，助手调用持久化 `create_bot` 工具，完成后自动打开新 Bot。创建记录提交后即使服务中断，恢复也沿用同一 Bot 身份。询问创建条件、明确表示不要创建或仅要方案不会开放创建工具。专业 Bot 不能创建其他 Bot。

默认模拟 Provider 用于离线验证执行与恢复。当前已支持真实模型聊天、单个专业 Bot 交办、资料快照与 Routine；外部工具和跨 Bot 长期记忆尚未接入。各阶段真实与离线证据见对应验收记录。

## Magpie 本机网关

先由用户启动并配置 Magpie，再在“设置 → 模型服务 → 添加服务”查找 Magpie，首次引导复用同一入口。
地址默认 `http://127.0.0.1:3425/v1`；修改端口时显式填写，只支持本机 HTTP 127.0.0.1/localhost。
网关密钥可留空使用 `magpie-dailybot` 应用标识；需要受限网关密钥时由用户填写，不读取 Magpie 或其他应用的令牌。
“检查并连接”只 GET hello 与目录，不产生模型推理；已连接不等于上游一定可回复。连接后主动发消息，不自动重答旧模拟消息。
目录模型进入现有自动选型，刷新目录保留连接与预算。断开或更换连接会中止旧 Magpie 流。
已连接的 Magpie 刷新成功后，以新目录为准。若最后一个对话模型下架，选择器保留已选模型并显示「不可用」。模型重新出现在目录中后可继续使用。同一连接遇到网络中断或 HTTP 5xx 时保留上次成功的目录。
当前连接刷新目录或发送聊天请求时，Magpie 返回 HTTP 401 或 403，模型服务会显示「需要重新连接」。可在「设置 → 模型服务 → Magpie」重新检查并连接，或改选其他服务的可用模型。收到授权拒绝的聊天请求占用一次请求预算。单独刷新目录以及随后在准入时被拒绝的新任务均不占用推理预算。
请求内容可能被 Magpie 转发至其配置的外部供应商，内部路由/分类请求与费用不由 Dailybot 请求数预算完整覆盖。
Magpie 目录基础价格按 USD/token 转为 USD/百万 token（policy 8）；输出价未知不再归经济档，>15 归强力，>80 沿原规则排除。
只读 preview 不等于费用硬上限，跨档降级仍可能用高档模型；已准入任务保留旧候选。未知价格不显示为免费；模型上下文缺失时保守用 32768、输出 4096，非源服务保证。当前仅支持文本/工具 Chat Completions 接入。

数据只在 Dailybot `credentials.json` 新增 magpie entry 及 `env.MAGPIE_BASE_URL`（0600），无 SQL 迁移。
升级/回退先结束活动任务并停机备份整个数据目录；旧代码忽略 Magpie entry，其他连接不变。回滚前取消未完成 Magpie 任务。
协议与合成验收见[Magpie 验收](2026-11-03-magpie-acceptance.md)；不等同于真实安装 Magpie/上游账号/模型成功。

## 模型连接与自动选型

1. 正式宿主未连接时展示“让 Daily 开始为你工作”，可连接模型服务或稍后设置。首次/回访均打开设置 → 模型服务；
   跳过后仍能建助手、浏览历史和准备草稿。单群发送会进入同一连接流程，不创建模拟回复、不消耗草稿/附件。
   成功后核对宿主可运行状态并返回原草稿，由用户主动发送；连接回调不自动发送或重答。
2. 以 Dailybot 显示的连接状态为准（已连接 / 需要重新连接）。浏览器回调页成功只说明收到授权码。“断开”会同时清除该 provider 的健康记录。
3. 打开「设置 → 模型服务」总览，在服务列表下方找到「默认模型」。保留「自动选择」时，Dailybot 按任务类型归入
   `strong` / `fast` / `economy` 三档并冻结最多 3 个候选。流开始前候选失败会按序降级，每次尝试计入预算。
   手动选定后，新任务（含交办、计划和摘要）使用该模型并计入原预算。选中模型不可用时重新选择或切回自动。
   已提交的任务沿用其冻结候选。没有任何连接时拒绝正式宿主的新模型任务。
4. 档位规则（价格分界、归类规则、不适合聊天的模型排除名单、策略版本 `ROUTING_POLICY_VERSION`，当前为 8）在 `src/models/routing/policy.ts`，设计见 [model-auto-routing-design](../design/2026-10-16-model-auto-routing-design.md)。调整规则属于代码改动，需要对应测试。价格只在不同 provider 之间近似代表能力；同一 provider 的同系列里，`strong` 优先新一代、非速度变体的模型（例如只连 MiniMax 时，强力为 `MiniMax-M3`，快速为 `MiniMax-M2.7-highspeed`，经济为 `MiniMax-M3`）。「用量与预算」显示当前指定模型或按目录计算的自动候选。

默认模型使用现有产品库的 `settings/model-preference` 记录。缺省或清空表示自动，升级无需 SQL 迁移。
需要回退时先结束活动任务、停宿主并备份整个数据目录。旧版本忽略新增设置记录并继续自动选型，已冻结候选沿用原记录格式。
恢复备份时保持同一数据目录仅由一个宿主打开。

模型服务表单的“连接并验证”发送 `POST /api/models/connections/:providerId/api-key {key, verify:true}`：候选凭据只放在内存，先由 Pi 对该服务发送一条最小请求（15 秒、16 个输出 token、一次尝试），得到有效正文才保存。测试不计入 Dailybot 的任务请求预算，但服务商可能计入用量。401/403、402/429、网络与其他错误只返回固定中文及 `kind/status`，失败保留原凭据和路由。省略 `verify` 的旧保存接口保持兼容。关闭设置或返回服务列表会中止在途API Key验证；已提交成功的保存不能被浏览器关闭撤销。

已有模型可用时，用户显式点击旧模拟回复的“用真实模型重新回答”，`POST /api/tasks/:id/retry-simulation {requestId}` 为已完成的普通模拟聊天准入一次真实重答，复用原资料、附件、引用、目标快照和背景，按当前模型路由和请求预算运行。每条模拟消息只有一个持久关联任务，重复回调与重启不重复准入。重答只开放读取类工具，已保存的操作或提议不重复；成功才标“已用真实模型重新回答”，失败保留“真实回复未完成”及“编辑后重发”。原消息撤回会同时撤回并取消该重答。只读重答不能作为普通消息重新发送；如需再次处理，请用“编辑后重发”准备一条新的用户请求。

任务增加可选 JSON 字段 `simulationRetryOf` / `simulationRetryTaskId`，无 SQL schema 迁移；旧数据缺省为空。备份、恢复沿用下方整个数据目录流程。回退前先等所有真实重答结束或取消：旧版本忽略此关联及只读限制，不应让旧运行时接手尚未结束的新任务。迁移不存在独立中间态；代码升级失败可恢复停机备份。

`/api/status` 的 `mode/modelAvailability` 与 `/api/models.availability` 同源：live可路由、unconfigured未连接、
unavailable配置/凭据/目录暂不可用、simulation仅显式离线宿主。未知读取不冒充空配置。
未连接/不可用准入返回409及MODEL_NOT_CONNECTED/MODEL_UNAVAILABLE，无Task/消息/Outbox/预算副作用；
同requestId连接后可显式重试。到期计划与邮件等待连接，不自动暂停、不推进游标；恢复后按原调度合并处理。
真实父任务每次新交办都要检查宿主当前的模型可用性，并为子任务冻结本次选择。若交办被拒，原因记在父任务上。恢复或重试已经入队的交办会取回原子任务及其冻结模型。

`openApplication({testSimulation:true})`供合成测试，默认false。`pnpm dev`通过--dev显式启用；
runner的Faux宿主通过--test-simulation启用，首次生产模式场景不传该参数。页面与设置不能开启Faux。
旧冻结模拟任务仍按原Task/Run/Conversation恢复，其子任务不能转成真实调用；历史来源标记保留。
本轮无数据结构迁移，升级先结束任务并停机备份；回退旧版会恢复原默认模拟准入，不更改凭据/预算。
[引导验收与限制](2026-11-14-real-work-onboarding-acceptance.md)。

使用 Pi 1.1.0 各 Provider 的原生授权，不读取 Codex 或其他应用的凭据，也不读取环境 API Key。OAuth 令牌和手动填写的 API key 都保存在应用数据目录的 `credentials.json`，权限 0600，不进入产品库、事件或日志；备份整个目录会包含此文件，请按凭据管理备份，勿提交或分享。

模型连接面板中可保存“每日真实请求上限”和“每任务请求上限”，默认 100 / 12。每日真实请求按上海自然日统计，午夜自动换日；累计账本不清空，失败与中断的预留也计入次数。每日设为 0 可暂停真实请求（不再有“切回模拟 Provider”按钮）。调整每日上限即时作用于后续预留；每任务上限只对新任务生效，已有任务保留快照。这是请求次数预算，不是费用或 token 预算。

OAuth 本地回调使用 `127.0.0.1:1455`，需保持该端口空闲。服务优先使用现有 HTTP/HTTPS 代理环境变量；macOS 未设置时读取已启用的系统代理，本机应用和回调流量直连，不修改系统配置。真实连接使用 SSE、90 秒超时与低推理强度。每次请求的输出上限：不推理的模型 4096 token，推理模型 6144 token（Anthropic 风格 API 上 Pi 再加 2048 的思考预算，`max_tokens` 为 8192；数值与来源见[选型设计](../design/2026-10-16-model-auto-routing-design.md)第 4.1 节）。回复在上限处停住时任务不算失败，但带 `responseTruncated` 标记：聊天里的成果候选旁显示“回复在输出上限处被截断”，保存的成果带同样标记，交给主助手或下一位助手的结果末尾附“（此结果在输出上限处被截断）”。

## 联网搜索

- 不填密钥也能搜索（2026-10-21 起）。每次搜索按顺序选第一个可用的服务：你在设置里填的 Tavily / Brave / DeepSeek 密钥 → 已连接的 MiniMax 模型账号（`minimax-cn` 走 `api.minimaxi.com`，`minimax` 走 `api.minimax.io`，接口 `/v1/coding_plan/search`，占用该账号套餐额度）→ 已连接的智谱账号（`zai-coding-cn` / `zai`，`/api/paas/v4/web_search` 的 `search_std`）→ Exa 公共搜索（`mcp.exa.ai`，免费、限频、境外服务，没有代理的国内网络可能连不上）。实现见 `src/connectors/search-chain.ts`。
- 某个服务失败后 10 分钟内跳过它，直接用下一个；全部失败时助手说明“搜索服务暂时不可用”。设置 → 连接 → 联网搜索和助手详情的“可用能力”写明当前使用哪一个，以及上次搜索是否失败。搜索词会发送给当时使用的服务。
- 模型账号的密钥只放在发往该厂商自己搜索接口的请求头里，不进入日志、事件、工具结果或状态接口。智谱搜索没有做过真实验证。
- 助手默认开启“允许读取公开网页”（没有保存过设置的助手都算开启）；用户关掉的保持关闭。开启网页读取不再让聊天改用强力档（选型策略版本 7）。
- 设置 → 连接 → 联网搜索：选 Tavily、Brave Search 或 DeepSeek（`api.deepseek.com/v1/tools/search`，与模型 API 同一个密钥，每 1000 次成功请求 5 元，见[接口核对](../research/2026-10-22-deepseek-search-fetch.md)），填自己的密钥，“验证并连接”会试搜一次（消耗 1 次额度）。只能在运行宿主的这台电脑上填写；密钥存在数据目录的 `search-credentials.json`（0600），接口不返回密钥。
- 同一时间一个服务，连接另一个会替换当前的。断开或连接只影响**新的**对话；已经开始的任务保留开始时的工具，断开后它的搜索会返回不可用。
- 每个任务最多 4 次搜索、8 次网页读取（`src/capabilities/web.ts`）；另有每日搜索上限，默认 50 次（上海时间自然日，0–1000 可在设置里改），已发出或中断的搜索都计入，没连接服务时被拒绝的不计入。
- 搜索时密钥被拒（401/403，Brave 还有 422）或额度用完（429，Tavily 432/433），DeepSeek 余额不足（402）：助手拿到可读原因并转告用户去哪里改；设置里该服务显示“已连接，但上次搜索失败：…”，直到下一次搜索成功或重新连接。这个状态只在内存里，宿主重启后由下一次搜索重新发现。网络中断、DeepSeek 的限速（429）等其他失败仍只说“暂时不可用”。
- 连接的是 DeepSeek 时，`web_fetch` 直连被拒（403、406、429、451、503）或拿到 2xx、正文不足 200 字且带 `<script>`/`<noscript>` 的 HTML（需要脚本渲染）后，用 DeepSeek Fetch（`/v1/tools/fetch`）再读一次：发送的是直连最后到达的地址（每一跳都已过私网地址检查），带用户名、密码、查询参数或片段的链接不发送（可能带签名令牌）；DeepSeek 的回答按字节计数读取，超过 2 MB 即停止并视为失败，非 JSON 也视为失败；正文同样截到 8000 字。结果与证据标记 `readBy: deepseek`。这次读取记为 `web.fetch.deepseek`，与搜索一起计入每日上限；已达上限或 DeepSeek 失败时返回直连结果。直连抛错（连不上、内容类型不支持、超过大小）时不兜底。
- 用 `DAILYBOT_SEARCH_PROVIDER` 指定了搜索服务（例如开发用的 `faux`）时，设置里不接受密钥并写明原因。

## 持久化与恢复

- `product.sqlite`：Bot、消息、Task、Outbox 和调用预算账本。
- `runtime.sqlite`：Pi 会话、输入、工具执行与自定义 Run 索引/结果。
- `host-lock.sqlite`：宿主独占锁；不要手工删除以绕过正在运行的宿主。
- `library-files/`：上传的 PDF/DOCX 原文件（资料与本次附件），按资料/附件 id 命名（0600）；备份整个数据目录时一并复制（升级时自动生成的 `backups/*.sqlite` 只含数据库，不含这些原文件）；缺失时资料文字仍在，只是“下载原文件”会提示原文件不存在。附件随消息发送后，任务只保留文字快照，它的原文件在下次宿主启动时与其他不再被资料或待发送附件引用的文件一起删除。
- 关闭浏览器不会取消后端任务；停止后端时保存运行状态，下次启动修复待确认工作。
- 产品取消意图先持久化；启动时补发未完成的 Pi abort，再处理其他任务。
- 创建草稿和未确认 requestId 在浏览器 localStorage 中保留；成功返回后清除。
- 聊天里的“记住……”在任务提交后另行生成记忆提议；若宿主恰好在两者之间被杀，重发同一条消息会补上同一张提议卡（提议 id 由任务与内容推导）。
- 备份前停止服务，复制整个数据目录；恢复时先停服务，再指定恢复目录启动。不同目录可独立运行。
- 数据库自动备份：当版本升级时，系统在启动前自动在 `<dataDir>/backups/` 下生成时间戳备份文件（例如 `product-v1-*.sqlite`）。
- 回退到自动选型之前的版本时，已按自动选型提交且仍在执行中的任务不会在旧版本上继续（旧版本没有 `dailybot` provider）。

## 正式环境与历史环境（2026-10-19 起）

- 后台服务（4317）使用正式个人环境：`~/Library/Application Support/Dailybot/personal`。
- 原目录 `~/Library/Application Support/Dailybot` 保留为历史环境，不再由服务打开；需要回看时：`DAILYBOT_DATA_DIR="$HOME/Library/Application Support/Dailybot" DAILYBOT_PORT=4393 node dist/server/app/server.js`，看完停止。不要让两个宿主同时打开同一目录。
- 回滚到历史环境：`pnpm service install --data-dir "$HOME/Library/Application Support/Dailybot" --no-import`。
- 开发与验收继续只用临时目录和 4391 端口。

## 迁入另一个环境的助手

`pnpm migrate:bots --from <来源目录> --to <目标目录> --list` 只读列出来源里的助手及其消息/任务/计划/资料/记忆/成果数量；`--bot <id>`（可重复）把选中的助手迁入目标目录：助手得到新 id 并记录 `migratedFrom`，已完成任务、全部消息、资料及版本与原文件、计划（一律暂停）、记忆、成果随同迁入；未完成任务、请求账本、待发送附件、提议不迁；设置 → 记忆里所有助手共用的记忆不属于某个助手，也不迁（2026-10-26），需要时在目标的设置里重新添加。目标目录被宿主占用时拒绝；目标已有同样 id 的记录时拒绝（不合并）；目标已有数据库时先在目标的 `backups/pre-migration-*.sqlite` 备份（来源只读打开，不写）；对话摘要不迁（目标会重新生成）；迁入的任务里指向未迁内容的引用（交办父子、步骤记录、记忆来源任务）会悬空，只影响展示；清单写到 `<目标>/migrations/<时间>.json`；再次执行会跳过已迁入的助手。`--dry-run` 只计算；`--with-budget`、`--with-credentials` 才复制预算设置与 `credentials.json`。主助手不迁移。

## 排障与检查

- 隔离E2E：先构建并按[脚本说明](../../scripts/e2e/README.md)复用已安装Playwright/受管Chromium，给工作树独立空闲端口。
  runner只信任精确临时目录instance和自有存活child；占用即失败，不停止已有服务。默认每阶段300秒，
  可用`DAILYBOT_E2E_TIMEOUT_MS`缩短；超时、中断和清理异常保留目录与日志。不要因失败改指正式4317或用户数据。
  POSIX仅清理自身创建PGID，Windows子孙清理未实测；[验收](2026-11-13-e2e-host-acceptance.md)保留presence原失败及修后证据，
  118项完整登记与实际回归见[统一验收](2026-11-14-e2e118-acceptance.md)，以该记录冻结运行结论为准。
  这里的runner进程收尾不替代产品任务停止或恢复协议；实体手机、跨网络和真实账号另行验收。
- 如果请求被拒绝，核对访问地址是否为 localhost / 127.0.0.1 和默认端口，不使用任意域名。
- 如果任务显示失败，工作记录会保存实际错误；预算耗尽不自动退款或重启。
- 如果模型连接面板提示“模型授权存储无法读取，请检查后重试”，说明 `credentials.json` 无法读取；宿主照常启动但不选用真实模型，修复或重新连接后恢复。
- 恢复异常（2026-11-02）：Task 可选 `recoveryRetry` 保存次数、阶段及下次时间；缺字段的旧任务立即按原身份恢复。现有 Dispatcher 按 1/2/4/8/16/32 秒、最高 60 秒退避，重启不清 deadline。模型正常失败不自动重试；已保存 Pi 结果只补产品投影，不新建任务或请求。聊天显示“等待恢复执行”或“执行结果已保存，等待同步到聊天”与上海下次时间，停止仍立即生效。持久退避写入也失败时，宿主健康明确异常，检查存储后重启，不清空数据库；无法写盘不等于已持久保存。
- 新增字段只在 Task JSON，无 SQL 迁移或自动迁移备份；备份仍需停机复制整个数据目录。回退旧版本会忽略退避字段并立即恢复，故障未修时可能重新快速重试；先等任务结束或停止，再升级/回退。冻结权限、预算与外部未知结果核对协议不变。
- 运行 `pnpm typecheck:foundation`、`pnpm test:foundation` 验证第一阶段。
- 运行 `pnpm recovery:drill`：独立临时数据目录中的四个 SIGKILL 演练，不操作当前 `.dailybot`。
- 运行 `pnpm eval`：端到端评测集（E1，`evals/cases/*.md`），每个用例在独立临时目录起一个宿主、用离线 Faux 模型，只按 HTTP 接口与请求账本判定，结果写进 `evals/report.md`，有失败时退出码 1。Faux 做不到的用例（本机命令、联网、提问卡、记忆、技能、真实降级）标“Faux 不覆盖”，不算通过；真实模型模式（`--live`）还没做，要等 Owner 定频率与预算。
- 运行意图评测：`pnpm exec tsx scripts/intent-eval.ts <dataDir> [--live] [--limit <n>] [--all]`，统计意图识别与误报率。
- 全量 `pnpm test` 包含后续并行开发模块；以各模块负责人最新验收结果判断整体可发布状态。

从源码构建后，可手动启动宿主，也可安装[本机后台服务](#本机后台服务)，让宿主在登录后自动启动。Routine 由运行中的宿主调度。Node 内置 SQLite 的实验性提示不等于测试失败。

在已授权的 GitHub 或 Gitee 仓库新建 issue 或发表评论时，助手先生成确认卡，用户点“确认发送”后才发送。若发送结果不确定，宿主只读回核对。详见[连接器写入说明](#连接器github--gitee)。

## 本机后台服务

`pnpm service` 管理 macOS LaunchAgent `com.dailybot.host`，让宿主在登录后自动启动、崩溃后自动拉起。仅限 macOS，仅在图形登录会话中加载。命令均支持 `--json`。

### 安装

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm service install            # 可加 --lan 监听 0.0.0.0；默认只监听 127.0.0.1
```

`install` 依次检查：已运行 `pnpm build`、Node 24.19+、可用端口、数据目录没有被其他宿主占用，然后写入服务定义并启动。端口优先沿用服务定义里已有的端口，否则用 4317；被占用时（例如同一台 Mac 上另一个 macOS 用户的 Dailybot）依次尝试 4319–4336（跳过 `pnpm dev` 的 4318），实际端口写入服务定义并由 `pnpm service status` 显示，桌面客户端按状态里的端口打开。已安装且配置相同时不做改动，配置不同时重写并重启。服务定义只包含 Node 路径、仓库路径、`DAILYBOT_DATA_DIR`、`DAILYBOT_PORT`、`DAILYBOT_BIND_HOST`，不含任何凭据。

两份数据互相独立：

| 用途 | 位置 |
|---|---|
| 开发数据（`pnpm dev`） | 仓库 `.dailybot/` |
| 服务数据（后台服务） | `~/Library/Application Support/Dailybot/`（权限 0700） |
| 服务日志 | `~/Library/Logs/Dailybot/host.log`、`host.err.log` |
| 服务定义 | `~/Library/LaunchAgents/com.dailybot.host.plist` |

服务数据目录为空而仓库 `.dailybot/` 存在时，`install` 会询问是否把开发数据整体复制过去（含数据库、WAL 与凭据文件，原目录不改动，复制后各自独立）。非交互或 `--json` 必须显式传 `--import-dev-data` 或 `--no-import`。复制前会尝试获取源目录的宿主锁，`pnpm dev` 正在使用时拒绝并提示先停止。

**注意**：复制的数据包含模型授权。不要在 pnpm dev 中同时使用真实模型或 Routine，或在其中一个里重新登录模型。两份数据共享同一个模型授权，同时使用可能让两边都需要重新登录，Routine 也会在两个宿主里各触发一次。需要开发时用 Faux 或在服务停止后再用真实模型。

### 日常使用

- `pnpm service status`：是否安装、运行、PID、端口、数据目录、是否开放局域网、运行中的版本、健康状态与日志路径；`--json` 输出同样内容；要得到干净的 JSON 请用 `pnpm -s service status --json`（不加 `-s` 时 pnpm 会先打印一行标题）。运行中 `pid` 为数字，未运行为 `null`；已加载但未运行时显示上次退出码。
- `pnpm service logs [--lines N]`：两份日志末尾（默认 50 行）。`install`、`start`、`restart` 前日志超过 10 MiB 会改名为 `.1`，只保留一代。
- `pnpm service stop` / `start` / `restart`：停止（`stop` 后本次登录期间不会被自动拉起，服务定义仍在，下次登录会再次启动；要永久移除请运行 `pnpm service uninstall`）、启动、重启。
- 服务启动早于代理软件设置系统代理时，`host.log` 第一行的网络模式会显示 `direct`；此时运行 `pnpm service restart` 让服务重新检测代理。
- 健康检查 `GET /api/health`：Routine 调度器或任务分发器超过 30 秒未执行时 `ok` 为 false 并写明原因；不返回路径、凭据或任务内容。

### 升级

```sh
pnpm build
pnpm service restart
```

`restart` 在宿主还有排队或运行中的任务时会拒绝并写明任务数（排队的任务重启后会继续，正在生成的回复会丢掉已生成的部分，可能重新请求、多用预算）；等任务完成再执行，任务一直不结束时加 `--force`。`stop` 不检查，桌面客户端更新与回滚依赖它。构建后若运行中的版本与磁盘构建不同，`status` 提示“已构建新版本，尚未重启”；服务由客户端托管时改为提示“重启用不上它；新代码要经 pnpm release 发布后随客户端更新”（2026-10-24），因为重启只会重启客户端内的宿主。数据库迁移沿用自动备份与失败回滚；重启失败时 `status` 会显示未运行，或健康为无/异常，并列出日志路径，查看 `host.err.log`。回退：检出上一个 commit，`pnpm build`，`pnpm service restart`。`status` 的版本含构建时是否有未提交改动。

回退到 2026-10-22 之前的版本（`0.20261021.x`）时注意（先确认没有排队或运行中的任务）：

- 数据库迁移 10、11 各只加了一个索引（工具调用按名称与时间、消息按助手与顺序），旧版本直接打开，不需要恢复备份。
- 还在运行中的“交给几个助手”的请求，旧版本重放时会报“已经交给一个 Bot”而失败；待确认的多助手交办卡在旧版本里确认会失败。回退前让它们结束或取消。
- 记忆的“什么时候用”在旧版本里不生效（有条件的记忆变成总是使用）；技能的历史版本记录被忽略，技能本身不变；交办只显示第一张卡。

### 卸载

`pnpm service uninstall` 停止并删除服务定义，保留服务数据目录和日志，并输出它们的位置；需要清理时由你手动删除。

### 端口分工

后台服务和 `pnpm start` 使用 4317，`pnpm dev` 后端与 Vite 代理使用 4318，二者可同时运行，但开发数据若由 `install` 导入则共享模型授权：复制的数据包含模型授权。不要在 pnpm dev 中同时使用真实模型或 Routine，或在其中一个里重新登录模型。开发仍使用仓库 `.dailybot/`。服务运行时手动 `pnpm start` 会因端口占用失败，正式使用请走 `pnpm service`。

### 运行行为

以下为设计行为，尚未完成真实 launchd、注销与休眠验收（见 ROADMAP R5-01）。

| 情况 | 行为 |
|---|---|
| 关闭浏览器或终端 | 不受影响，Routine 照常到点执行 |
| 登录 | 自动启动 |
| 进程崩溃 | launchd 10 秒后重启；任务按现有持久记录恢复 |
| 停止或卸载 | launchd 发送 SIGTERM，宿主正常关闭；20 秒未退出则强制结束，重启后按现有规则恢复 |
| 睡眠 | 不运行；唤醒后错过的 Routine 合并补跑一次 |
| 关机或注销 | 不运行 |

后台服务不等于合上电脑后仍能执行；那需要后续独立宿主（M5b）。

### 常见错误

- `pnpm service status` 的问题里出现“这个端口上运行的是另一个 Dailybot”：端口上的宿主不属于这个安装（常见于同一台 Mac 的另一个用户），状态不会把它当成自己的，桌面客户端也不会打开它；再运行一次 `pnpm service install`（或重新打开客户端）会换到空闲端口。
- 端口 4317–4336 都已被其他程序占用：停止手动运行的 `pnpm start` 或其他占用者后重试（`lsof -nP -iTCP:4317 -sTCP:LISTEN` 可查占用进程）。只有部分端口被占时，安装与启动会自动改用下一个空闲端口，并在输出里写明端口从几改为几。
- Dailybot 数据目录已由另一个宿主占用：有别的 Dailybot 进程正在使用服务数据目录，先停止它；不要手工删除 `host-lock.sqlite`。
- 请先停止正在使用 .dailybot 的 pnpm dev：复制开发数据时源目录被 `pnpm dev` 持有，停止后重试，或传 `--no-import`。
- 服务定义中的路径已失效：升级或删除 Node、移动仓库目录后出现在 `status` 的“问题”中，在新位置重新运行 `pnpm service install`。
- 服务未能停止，请稍后重试：重装时旧进程 5 秒内未退出；稍后重试，仍失败查看 `pnpm service logs`。
- 请先运行 pnpm build / 需要 Node 24.19 或更高版本：按提示处理。

## 桌面客户端

macOS（Apple Silicon）客户端 Dailybot.app 是 Electron 外壳：窗口打开本机宿主的 Web 界面；后台服务仍是 launchd 的 `com.dailybot.host`，客户端只安装、检查和更新它，不另起宿主，也不直接打开数据库。关闭窗口或退出应用不影响 Routine 运行。设计见 [Electron 外壳设计](../design/2026-10-21-electron-shell-design.md)（取代 [桌面客户端与每日发布设计](../design/2026-10-19-desktop-client-release-design.md) 中与 Tauri 相关的部分），验收见 [electron-shell-acceptance.md](electron-shell-acceptance.md)。

外壳自己的 Chromium 配置（Cookies、本地存储、缓存）在 `~/Library/Application Support/Dailybot Client`，不在宿主数据目录里，所以不会进入更新快照。

### 从源码构建（开发）

```sh
pnpm install --frozen-lockfile
pnpm build && pnpm payload && pnpm desktop:build
pnpm exec electron-builder --projectDir desktop --mac --arm64 --dir --publish never
```

`pnpm payload` 下载并校验 Node 24.19.0（`desktop/.cache/`），把 `dist/` 和生产依赖装入 `desktop/payload/host`。`pnpm desktop:build` 用 Vite 把主进程（含 electron-updater）打成单文件 `desktop/electron/app/build/main.cjs`。版本号只由 `pnpm release` 通过 `DAILYBOT_VERSION` 注入，开发构建显示 `dev`。产物在 `desktop/electron/dist/mac-arm64/`。

`pnpm install` 偶尔不运行 `electron` 的安装脚本（`node_modules/electron/dist` 缺失，启动报“Electron failed to install correctly”），这时执行 `node node_modules/electron/install.js`。

**不要让开发或验收中的外壳托管宿主**：`com.dailybot.host` 这个 launchd 标签每个用户只有一个，与 HOME 无关，临时 HOME 挡不住外壳停掉正在运行的正式宿主。`pnpm desktop:dev` 不设 `DAILYBOT_DESKTOP_PAYLOAD` 时只显示“找不到应用内的宿主文件”，不碰服务；不要设置它。需要外壳真正安装、停止、更新宿主时，用下面的验收构建。

### 验收构建

验收包把隔离写死在打包后的 `package.json` 里（受 asar 完整性校验保护），因为 Squirrel.Mac 更新后、回滚时的 `open -n` 都经 LaunchServices 以真实 HOME 重启应用：

```sh
DAILYBOT_VERSION=<版本> pnpm build && DAILYBOT_VERSION=<版本> pnpm payload && pnpm desktop:build
pnpm exec electron-builder --projectDir desktop --mac --arm64 --publish never \
  -c.extraMetadata.version=<版本> -c.appId=com.dailybot.desktop.acceptance -c.productName="Dailybot Acceptance" \
  -c.extraMetadata.name=dailybot-acceptance -c.extraMetadata.dailybotAcceptanceHome=<绝对路径> \
  -c.extraMetadata.dailybotAcceptanceFeed=http://127.0.0.1:<端口>/ -c.directories.output=<输出目录>
```

- `dailybotAcceptanceHome`：数据目录、`Dailybot Updates`、日志、Chromium 配置和服务定义都放在这里；服务标签改为 `com.dailybot.host.acceptance`，端口与正式宿主冲突时自动顺延。
- `dailybotAcceptanceFeed`（可选，只接受 `http://127.0.0.1:<端口>/`）：更新改读本机 generic 源（放 `.zip` 与 `latest-mac.yml`），不访问 GitHub，不需要令牌文件。
- 设置无效时外壳弹出“这个验收构建的数据目录配置无效”并退出。正式包两个字段都没有。
- 验收结束：`launchctl bootout gui/$(id -u)/com.dailybot.host.acceptance`，再删除验收目录与 `~/Library/Caches/com.dailybot.desktop.acceptance.ShipIt`、`~/Library/Caches/dailybot-acceptance-updater`。

### 工程回归入口

`pnpm e2e e2e-routine-failures.mjs e2e-delegation-queue.mjs --keep` 使用各自专用合成种子，
核对API/UI的暂停、等待和父子交办状态；预算等待是人工lastError，不是实际预算耗尽演练。种子只接受OS临时目录下真实路径。

`pnpm e2e e2e-first-run.mjs e2e-skill-editor.mjs e2e-chat-lost-response.mjs e2e-group-lost-send.mjs --keep`
覆盖现行首屏连接、技能409及草稿保持、单双聊丢回执幂等；空宿主/种子由runner准备，不连接真实模型。

`pnpm e2e e2e-group-quote-recall.mjs e2e-skill-history.mjs e2e-routine-delete.mjs --keep`
现已支持群聊引用撤回、技能历史恢复与计划删除；均使用隔离合成数据，按`scripts/e2e/README.md`设置浏览器与独立端口。
`pnpm check`中的设计token测试扫描所有自有Web CSS，Page局部别名与运行时变量遵守现有合同，不能靠免检新增变量。

### ui-sdk 设置控件验证

通用页主题选择用方向键切换，显示隐藏与归档助手用空格切换；设置按钮等待时保留焦点，不重复提交。
`pnpm e2e e2e-ui-sdk-settings.mjs --keep` 在合成 API 的隔离浏览器中检查三宽深浅色、键盘、配对失败重试和 agent 边界。
这里的 agent bridge 只在测试中创建，不对真实产品开放新权限；公开更新仍由 Mac 客户端处理。

### 安装与首次打开

1. 从[公开发行页](https://github.com/lighters/Dailybot-Releases)下载 `Dailybot-mac-arm64.dmg`，把 Dailybot 拖到“应用程序”。
   [固定下载地址](https://github.com/lighters/Dailybot-Releases/releases/latest/download/Dailybot-mac-arm64.dmg)始终指向最新包；
   首个固定签名版 `v0.20261113.0` 已于 2026-11-13 发布并完成本机匿名下载安装。
2. 应用由本机自签名证书“Dailybot Local Signing”签名，没有公证。首次打开被 macOS 拦截时，在“系统设置 → 隐私与安全性”点“仍要打开”。
3. 直接从 DMG 或被 macOS 临时挂载（路径含 `/Volumes/` 或 `AppTranslocation`）运行时，客户端只显示“请先把 Dailybot 拖到“应用程序”再打开”，不会安装服务，也不检查更新。

### 从 Tauri 版升级（迁移桥，至 2026-11-04）

已装的 Tauri 版只认 `latest.json` 与 minisign 签名。迁移桥期间用 `pnpm release --bridge` 发布时额外上传 `Dailybot.app.tar.gz`（Electron 版 `.app`）、它的 `.sig` 和 `latest.json`，Tauri 版照旧应用内更新：快照、保存 `previous-app`、换包，再用 `open -n` 打开 Electron 版；Electron 版接手同一份 `pending-update.json` 完成确认，确认失败就回滚到 `previous-app` 里的 Tauri 版。

2026-10-22 起默认不上传这三个文件（这台 Mac 已是 Electron 版）；还有 Tauri 版要升级时在 11-04 前加 `--bridge` 发一次，之后只能手动下载 `.dmg` 安装（数据目录不受影响）。注意 Tauri 版读的是 `releases/latest`，所以要让它升级，带桥的版本必须是最新的那一个。Tauri 版把令牌只存在钥匙串、从未迁移到文件的（极少见），升级后 Dailybot 应用菜单显示“自动更新未设置”，重新在“更新设置…”里粘贴即可。

**Electron 版连启动都失败时**（没有程序能执行回滚）：退出所有 Dailybot，用 `~/Library/Application Support/Dailybot Updates/previous-app/Dailybot.app` 替换 `/Applications/Dailybot.app`，再按下文“回退与‘回退未完成’”的第 3 步核对数据，然后打开 Dailybot。

### 接管已有服务

后台服务指向仓库（`pnpm service install` 装的）或另一份应用副本时，客户端启动会弹出对话框，标题“由客户端托管宿主”，内容“后台服务目前由仓库托管。将改由客户端托管宿主，数据目录与局域网设置保持不变。”，按钮“由客户端托管”和“退出”：

- 同意（“由客户端托管”）：用原来的 `--data-dir` 与 `--lan` 重新安装服务（`--no-import`，不复制数据），服务改为从应用内的宿主运行。
- 拒绝（“退出”）：客户端退出，服务不变。
- 改回仓库运行：先从 Dailybot 应用菜单选“卸载后台服务…”或在仓库运行 `pnpm service uninstall`，再 `pnpm service install --no-import [--data-dir <原目录>] [--lan]`。数据目录不会被改动。

### Dailybot 应用菜单

从 Dock 打开或恢复 Dailybot 窗口。激活应用后，左上角“Dailybot”菜单提供“关于 Dailybot”（查看版本）、更新状态、
“检查更新”、“更新设置…”、“设置…”、“打开日志目录”（`~/Library/Logs/Dailybot`）和“卸载后台服务…”。
“退出 Dailybot”只关客户端，后台服务继续运行。屏幕右上角没有 Dailybot 状态图标。

### 公开更新与旧令牌

公开发行仓库为 `lighters/Dailybot-Releases`，只提供安装包、更新 ZIP、blockmap 和 `latest-mac.yml`；
源码仓库 `lighters/Dailybot` 保持私有。用户不需要 GitHub 账号或更新令牌。
“更新设置…”显示当前版本、更新方式与唯一“下载安装包”；下载入口只打开共享合同中的固定公开 URL。

每次检查先匿名读取公开 `releases/latest`，404 显示“还没有发布的版本”，401/403 显示“更新服务暂时无法访问”，
网络失败不会冒充“已是最新版本”；清单缺失或格式错误仍明确报错。通过后由公开 GitHub provider 读取更新清单，
不发送 Authorization，不使用发布机环境中的 GitHub 凭据。

旧 `~/Library/Application Support/Dailybot Updates/github-release-token` 文件不再读取或写入，且不会自动删除。
旧私有版用户可在 GitHub 设置中撤销原令牌，再自行删除旧文件。模型与工作应用连接凭据不受影响。
当前 ad-hoc 本机版切换固定自签名版时，先手动安装一次；之后每版沿用同一证书及私钥。

### 更新流程

客户端启动时检查一次，之后每 6 小时检查一次；发现新版本打开应用内窗口“更新 Dailybot”（列出这一版新增的更新记录页，窗口打不开时退回系统对话框；说明由 `scripts/release/notes.ts` 从 `changes/index.html` 生成），选“稍后”只关闭自动弹窗，仍可从 Dailybot 应用菜单手动更新。选“立即更新”后依次：下载并校验完整性（`latest-mac.yml` 里的 sha512）→ 停止服务 → 复制数据目录快照 → 保存当前应用 → 退出并由 Squirrel.Mac 核对签名身份、替换应用、重启 → 新版本启动服务，60 秒内健康检查通过且版本等于目标版本才算成功。更新成功或回退完成后都只保留最近 3 份快照；`pending-update.json` 指向的快照任何时候都不会被清理，记录文件损坏时不清理任何快照。

点“立即更新”后打开“更新 Dailybot”小窗口（应用内的本地页面，远端界面没有 IPC 权限），用进度条和逐行步骤显示：下载更新（x / y MB，百分比；服务器没有给出大小时显示已下载的 MB 和不定进度条）→ 校验签名 → 停止后台服务 → 备份数据 → 安装新版本 → 重新启动，完成的步骤打勾。Dailybot 应用菜单的更新状态行同步显示“正在更新：下载 42%”等，点它可以重新打开这个窗口；关闭窗口不会中断更新。

- 开始下载前先确认应用位置和后台服务（不是列出的步骤）；这里失败只显示原因，不会把“下载更新”标成失败。
- 只有下载期间可以“取消更新”：窗口会说明取消已接受（“正在取消…”）或因下载刚好完成而被拒绝；下载任务被中止，没有写入更新记录、快照或保存的旧应用，后台服务也没有停止，应用菜单恢复“更新到 x”。校验签名开始后不能取消；停止后台服务之后窗口说明更新必须完成或自动回退，因为中途停止会让服务、应用和数据不一致。
- 窗口里第二步仍写作“校验签名”，实际是 electron-updater 的 sha512 完整性校验；签名身份由 Squirrel.Mac 在“安装新版本”时核对，不符时安装失败、清除记录、重启后台服务，旧版本继续运行。
- 任一步骤失败时，窗口在该步骤标红并显示原因，结果照常记入 `update-result.json` 和应用菜单的更新状态行；窗口可见时视为已经看到，不再弹结果对话框，窗口被关闭时改由对话框显示，不会出现两次。
- 重新启动后，启动页显示“正在确认新版本…（最多 60 秒）”和同样的进度条，确认后显示结果对话框；确认失败时先显示“更新失败，正在回退…”，回退后的旧版本再显示结果对话框。

回退过的版本记在 `failed-version`。之后的自动检查不再弹窗或通知这个版本，应用菜单的更新状态显示“<版本> 上次更新失败，不再自动提示；可以用“检查更新”重试”。手动“检查更新”仍会弹出更新对话框，并注明“这个版本上次更新失败并已回退”，可以有意再试一次；再次失败会再次回退。手动检查后选了“稍后”，本次运行内的自动检查保留应用菜单的“更新到 <版本>”入口，只是不再弹窗。发布了更新的版本后，自动检查照常提示新版本；某个版本更新成功后，指向它的记录被清除。

更新结果不只靠系统通知（通知可能在“系统设置 → 通知”中被关闭）。“已更新到 x”“更新失败，已回退到 x…”“回退未完成…”以及“更新失败：…”都会：

- 记入 `update-result.json`，在 Dailybot 回到前台时（启动、点 Dock 图标、切换到它的窗口）弹一次对话框“Dailybot 更新”显示完整内容，关闭对话框后删除记录；没看到就退出的，下次打开时再显示。新的结果会替换没看过的旧结果。
- 在应用菜单的更新状态行显示简短结果：“已更新到 x”“更新到 x 失败，已回退”“回退未完成，见 Dailybot 窗口”“更新到 x 失败，点此重试”（点它重新打开更新对话框）。启动后的自动检查没有发现新版本时保留这一行；发现新版本、手动“检查更新”、令牌缺失或无效，以及在更新设置中保存或清除令牌时替换。“点此重试”只在本次运行中找到了该版本时可点（启动时恢复的这一行要等检查找到该版本后才可点）。
- 同时照常发送系统通知（作为额外渠道）；客户端不会反复申请通知权限。

“回退未完成”只在回退失败的那一次记录；之后每次启动都由窗口显示同样的说明。

回退后运行的是旧版本，所以跳过失败版本、回退后清理快照、只查询令牌是否存在这些行为，要求被回退到的版本本身已包含它们（2026-10-19 之后的构建）。从 `0.20261019.0`/`.1` 更新失败回退时仍是旧行为：会再次提示失败版本，回退后不清理快照，旧版状态菜单读取令牌。

更新状态都在 `~/Library/Application Support/Dailybot Updates/`（快照目录权限 0700）：

| 内容 | 位置 |
|---|---|
| 更新进行中的记录 | `pending-update.json` |
| 数据快照 | `snapshots/pre-<版本>-<时间>/` |
| 更新前的应用 | `previous-app/Dailybot.app` |
| 回退时出错版本留下的数据 | `failed-<时间>/` |
| 最近一次回退的目标版本 | `failed-version` |
| 旧 GitHub 更新令牌（新版本不读写） | `github-release-token` |
| 尚未显示的更新结果 | `update-result.json` |

任一步骤在替换应用之前失败，会清除记录、重新启动服务并提示“更新失败：…”，数据不变。Squirrel.Mac 替换失败后应用会退出且不自动重启，后台服务一直停着，直到再次打开 Dailybot：这时更新记录还停在 `Prepared`，旧版本会删除记录、启动服务并通知“上次更新没有完成，继续使用 x”。

### 回退与“回退未完成”

确认超时或健康检查失败时，客户端自动：停止服务，把出错时的数据整体移到 `failed-<时间>`，用快照还原数据目录，用 `previous-app` 替换应用并重新打开旧版本，旧版本提示“更新失败，已回退到 x。出错时的数据保留在…”。

任何一步没做完，客户端显示“回退未完成。数据快照：…。出错时的数据保留在：…。手动恢复：…”，并且不再启动服务。手动处理：

1. 退出 Dailybot。
2. 恢复旧应用：用 `previous-app/Dailybot.app` 替换 `/Applications/Dailybot.app`。
3. 恢复数据：回退未完成时数据目录可能已被还原为快照，先核对 `failed-<时间>/`，不要覆盖。需要时把当前数据目录（默认 `~/Library/Application Support/Dailybot/`）移开，把 `snapshots/pre-<版本>-<时间>/` 复制成数据目录。
4. 重新打开 Dailybot，旧版本会清除记录并提示更新失败。

想保留新版本而不是回退时：先注意，回退中途失败后数据目录可能已经是还原的快照，请先查看 `failed-<时间>/`（出错时的数据）再决定；确认后删除 `pending-update.json`（`rm ~/Library/Application\ Support/Dailybot\ Updates/pending-update.json`）后重新打开新版本；这等于接受当前数据状态，快照仍保留可供手动还原。若新版本也无法启动，改为从 Release 重新下载 DMG 安装，数据目录不受影响。

### 卸载

先在 Dailybot 应用菜单选择“卸载后台服务…”（停止并删除服务定义，保留数据目录与日志并提示位置），再把应用拖进废纸篓。先删应用会留下指向已删除路径的服务定义，此时可在仓库运行 `pnpm service uninstall`。数据目录与 `Dailybot Updates` 目录由你手动决定是否删除。

## 发布

每个迭代结束，代码已提交到 `main` 并推送后，在仓库运行 `pnpm release`。
远端发布默认上传固定名 `Dailybot-mac-arm64.dmg`、版本化 `.zip`、`.zip.blockmap` 与 `latest-mac.yml`，
这样固定下载地址在每个正式版本都有首次安装包。发行仓库必须为 PUBLIC，源码 origin 仍必须指向私有 `lighters/Dailybot`。

- `pnpm release --dmg`：保留旧命令兼容性；公开发布现在默认已有 DMG。
- `pnpm release --bridge`：同时上传迁移桥（见上文“从 Tauri 版升级”），只在还有 Tauri 版客户端要升级时加；2026-11-04 之后加这个参数会被拒绝。
- `pnpm release --local`：只装到这台 Mac，不打 tag、不上传（见下文“本地安装”）。开发迭代期间只有这台 Mac 在用时默认用它；要给新机器装或多台电脑自动更新时再跑完整发布。不能与 `--dmg`、`--bridge` 同用。

上传通常比构建慢。发布仍会清理清单中没有实际上传的文件条目，并读回核对版本、ZIP sha512 与资产齐全。
历史上私有 GitHub provider 因清单引用缺失 DMG 导致更新失败（2026-10-23），该事实保留在旧验收中。
更新错误看 `~/Library/Logs/Dailybot/client.log` 的 `electron-updater: error` 行，上游凭据形状的文本继续脱敏。
版本号为 `0.YYYYMMDD.N`（Asia/Shanghai，同日递增），tag 为 `v0.YYYYMMDD.N`，只由本机发布。

### 前置条件

脚本先检查以下全部满足，否则逐条列出问题并退出，不创建 tag：

- 当前分支是 `main`，工作区干净，HEAD 已推送到 `origin/main`。
- `gh` 已登录且能访问源码仓库与公开发行仓库；`--local` 不访问公开发行仓库。
- 钥匙串里有代码签名证书“Dailybot Local Signing”，且 30 天内不过期。找不到证书时**停止发布**，不再退回 ad-hoc 签名：Squirrel.Mac 只接受与已装应用同一签名身份的更新，一个签名不同的版本会让所有已装客户端更新失败。
- 加了 `--bridge` 时：还在迁移桥期内（至 2026-11-04），且钥匙串中有 minisign 签名私钥（只用来给迁移桥压缩包签名）。
- 本次发布含界面改动时，`scripts/e2e/e2e-ia.mjs` 与 `e2e-sweep.mjs` 已在隔离宿主上通过（`pnpm e2e --all` 会跑全部脚本），三个宽度的截图已写入验收记录（AGENTS.md「界面改动」）。脚本不检查这一条，由发布者确认。

### 脚本做什么

1. `pnpm check`。
2. 计算版本并注入 `DAILYBOT_VERSION`，运行 build、payload、desktop:build；从 `changes/` 生成公开更新说明。
   用证书的 SHA-1 指定签名，生成 `Dailybot-mac-arm64.dmg`、版本化 ZIP、blockmap 与 `latest-mac.yml`。
   `forceCodeSigning` 保持开启；打包后核对应用内构建 SHA、版本和完整载荷，签名缺失时停止。
3. 加了 `--bridge` 时再把 `mac-arm64/Dailybot.app` 打成 `Dailybot.app.tar.gz`（`COPYFILE_DISABLE=1`），用 `tauri signer sign` 生成 `.sig`。
4. 源码 tag 只推送到私有 origin，公开发行 tag 指向公开仓库自身的说明提交；不把私有源码推到发行仓库。
   在公开发行仓库创建草稿 Release，上传并核对固定 DMG、ZIP、blockmap 与清单，发布前再次核对 PUBLIC 可见性和冻结源码 SHA。
   草稿不会被客户端看到；失败清理仅处理本次创建的草稿和源码 tag，已发布或状态未知时保留现场。
5. 读回公开 `releases/latest` 核对资产、版本与 ZIP sha512，检查公开 tag 指向冻结的说明提交、私有源码 tag 指向构建 SHA。
   版本号同时考虑两仓库已有 tag，防止公开 tag 与源码 tag 序列冲突。

发布过程出错时，只清理自己创建的草稿 Release 与 tag；Release 已是“已发布”或状态未知时不删除，请手动核对。中途被强行中断（例如 Ctrl-C 或杀掉进程）时清理不会运行，要自己查并删掉草稿 Release 与远端、本地 tag（2026-10-27 发生过一次）。

### 本地安装（`--local`）

已知待办（2026-11-13）：独立目录构建不会生成 `app-update.yml`，后续下载更新会缺少缓存配置；
`--local` 的目录包需专项补齐验证。要保留当前公开更新能力，可安装完整发布生成的 DMG；
本次 `v0.20261113.0` 已从公开 DMG 安装，包含该配置，见[首发验收](2026-11-13-public-release-acceptance.md)。

前置条件与完整发布相同，只是不需要 `gh`（仍要求在 `main`、工作区干净、HEAD 已推送，这样装上的版本能追溯到提交）。版本号按同样规则从远端 tag 算出，但**不打 tag**；宿主的 `/api/health` 和 `pnpm service status` 用版本号加提交标识这次构建。同一天之后再做完整发布会用到同一个版本号，已装的本地版本不会被它更新（本机已经是更新的代码），第二天恢复正常。

脚本做的事：

1. `pnpm check`、`pnpm build`、`pnpm payload`、`pnpm desktop:build`，`electron-builder --mac --arm64 --dir` 只生成签名后的 `mac-arm64/Dailybot.app`（不打 zip 和 DMG，省约一分钟）。
2. 读 `pnpm service status --json`：服务必须已安装、由客户端托管，且宿主没有排队或运行中的任务（有则停止，等任务完成再跑）；由仓库托管的服务用 `pnpm service restart` 即可，不走这条路。
3. 退出 Dailybot 客户端（AppleScript，最多等 30 秒），`pnpm service stop`。
4. 把当前 `/Applications/Dailybot.app` 复制到更新器的回退位置 `~/Library/Application Support/Dailybot Updates/previous-app/Dailybot.app`（与应用内更新用的是同一份副本，回退步骤相同）。
5. 用 `ditto` 把新应用复制到 `/Applications/.Dailybot.app.local-<时间>`，删掉旧应用后改名换入。
6. `pnpm service start`，打开 Dailybot；最多等 120 秒，直到宿主健康且报告的版本与提交等于本次构建，才算完成。超时则打印回退方法：退出 Dailybot，用 `previous-app/Dailybot.app` 替换 `/Applications/Dailybot.app`，再打开。

### 一次性设置：迁移桥的 minisign 私钥（至 2026-11-04）

2026-10-19 生成，空密码，存在钥匙串（服务 `com.dailybot.release`，账户 `tauri-signing-key`），公钥 ID `A766B1E033DDC34C`（已装 Tauri 版内置这把公钥）。开发代理不输入也不读取私钥。只在迁移桥期间用于 `tauri signer sign`，私钥通过环境变量传给这个子进程，同一用户下的其他进程在这段时间内可能读到它；发布时不要运行不可信程序。迁移桥结束后不再需要，可以从钥匙串删除（备份另行保管）。

### 一次性设置：代码签名证书

更新的可信与否依赖这张证书：Squirrel.Mac 只接受与已装应用指定要求（designated requirement）相同的更新，即 `identifier "com.dailybot.desktop" and certificate leaf = H"…"`。证书和私钥要像签名私钥一样备份；丢失或过期后，已装客户端无法再接受新版本，只能手动下载 `.dmg` 重装。

证书由用户自己创建，开发代理不创建也不导出它：

1. 打开“钥匙串访问”，菜单“钥匙串访问 → 证书助理 → 创建证书…”。
2. 名称填 `Dailybot Local Signing`，身份类型“自签名根证书”，证书类型“代码签名”，创建到“登录”钥匙串。
3. 在“登录 → 我的证书”中双击这张证书，展开“信任”，把“代码签名”设为“始终信任”，关闭窗口并输入登录密码确认。
4. 核对：`security find-identity -v -p codesigning` 列出 `"Dailybot Local Signing"`。
5. 第一次用这张证书构建时，`codesign` 会请求使用证书私钥，选“始终允许”。
6. 备份：在“钥匙串访问”里右键证书“导出…”为带密码的 `.p12`，放到只有你能访问的位置。

续期：`pnpm release` 在证书 30 天内过期时拒绝发布。续期必须保持同一张证书的身份不变才能让已装客户端继续更新——自签证书无法“续期”出相同的叶证书哈希，因此请在过期前创建新证书，并安排一次手动重装（发布一个用新证书签名的版本后，用户手动下载 `.dmg` 安装）。

核对两次构建的指定要求相同：

```sh
codesign -d -r- /Applications/Dailybot.app
codesign -dvv /Applications/Dailybot.app
```

第一条应显示 `certificate leaf = H"…"` 且哈希在两个版本间相同；第二条的 `Authority` 应为 `Dailybot Local Signing`。证书只在本机有效，它不能代替 Apple 公证，首次打开仍需“仍要打开”。

## 本机执行（在这台电脑上运行命令）

设计见[本机连接设计](../design/2026-10-19-local-computer-design.md)，验收见[本机执行验收](local-computer-acceptance.md)。

- **设置**：设置 → 电脑（地址 `#settings/computer`；助手详情的“电脑”页签显示当前状态并链接到这里）。模式为始终允许 / 每次询问（默认）/ 关闭，命令超时 1–30 分钟（默认 5），无人在场时的确认时限 10 分钟到 7 天（默认 24 小时）。只有在这台 Mac 上打开的页面（桌面窗口或 `127.0.0.1`）能修改；配对手机只读。
- **确认**：每次询问模式下，聊天里出现命令卡（允许一次 / 始终允许 / 拒绝 / 以后都不允许），也只能在这台 Mac 上处理。Routine 与交办子任务产生的卡按“无人在场时的确认时限”过期（默认 24 小时，2026-10-27 之前固定 10 分钟），命令不会运行；截止时间在卡片产生时按当时的设置算好存在卡上，之后改设置不影响已有的卡，卡上写明截止时间。宿主重启时仍在等待的卡照旧一律过期。等待确认不占模型并发名额，也不占用请求预算；但同一个邮件触发的计划在上一次运行结束前不会再运行，“运行一次”也会提示上一次还没结束，所以卡等得越久，这两处等得越久。按时间运行的计划也不会和上一次并行：上一次还没结束时，这次到点不运行，计划写“上一次运行还没结束（可能在等你确认命令），这次到点没有运行；可以在聊天里停止上一次运行”（只在上一次仍在进行时显示，结束后自动清掉），下次时间照常往后排；一次性计划则暂停，并加一句“修改时间后可以恢复”。一直重试失败、停在“等待恢复重试”的任务目前没有时限，会让它的计划一直跳过（backlog R5-08）。过了截止时间的卡即使 Mac 睡眠时计时器没触发，也不能再确认（返回“确认已过期，命令没有运行”），也不再列在待处理里。目前没有提醒有命令在等确认的系统通知（系统通知只发计划结果），卡只在聊天和左栏“待处理”里，只能在这台 Mac 上确认。硬性确认清单（提权、系统设置、凭据目录、主目录外写入、大范围删除、外传数据、下载即执行、安装或卸载软件）命中时，即使始终允许也要确认。包管理器安装需确认：`npm install -g` / `pnpm add -g` / `yarn global add`、`brew install`（含 `--cask`）、`pip install`、`gem install`、`cargo install` 及对应的卸载都在清单上；项目内的 `npm install`、`npm view`、`brew list` 等只读或本地操作不在。
- **受保护路径**：命令里的任一路径（含 `~`、`$HOME`、相对路径与 `..`，按工作目录规范化后）落在本宿主的数据目录、`~/.dailybot` 或 `~/Library/Application Support/Dailybot` 之内时，无论始终允许还是每次询问都直接拒绝，不出确认卡；审计表记一行 `denied`（`decided_by` 为 `auto`），模型收到“这条命令会访问 Dailybot 自己的数据目录，已拒绝；技能和资料请在设置里管理”。
- **联网关闭的助手**：助手详情里关闭联网后，系统提示写明没有联网能力。`run_command` 扫描到 curl / wget 的网址或主机、联网客户端、远端 git、pip 下载、JavaScript 包管理器下载，以及内联代码中的联网模块时直接拒绝，不出确认卡；审计表记录 `denied`。普通本机命令、版本查询、纯本机文件操作不受影响。回环 HTTP 只放行 `curl -q --noproxy '*'` 的简单请求：`-q` 必须在首位、代理绕过不可被覆盖、不能跟随跳转或设置 `Host:`，不能访问 Dailybot 宿主与开发端口。这样即使宿主环境或登录 shell 配置了代理，请求也只去本机。pip 的 `--no-index` 不豁免显式远端包、wheel 目录或 requirements URL。扫描不是网络沙箱，仍有变量、编码、脚本转交等限制，见[本机执行验收](local-computer-acceptance.md)。
- **执行方式**：宿主以登录 zsh（`zsh -l -c`）运行命令，读取 `~/.zprofile` 等登录配置，不读取 `~/.zshrc`；只在 `.zshrc` 里设置 PATH 的工具（例如部分 nvm 安装）可能找不到。没有终端输入，需要密码的命令会直接失败。同一时间只运行一条命令；输出只保留末尾 64 KiB。
- **审计**：每条命令都在数据目录 `product.sqlite` 的 `command_runs` 表中，含命令、目录、原因、批准方式、退出码与输出末尾。只读查询：

  ```sh
  sqlite3 "<数据目录>/product.sqlite" "SELECT created_at, status, decided_by, exit_code, command FROM command_runs ORDER BY created_at DESC LIMIT 20"
  ```

- **宿主中断**：重启或被强杀时，正在运行的命令标为“结果未知”，不会重跑；记录的进程仍在运行且确认是同一进程时会被结束。等待确认的命令标为“已过期”。
- **数据结构**：存储迁移 7 只新增 `command_runs` 表；迁移前自动备份，旧版本不读这张表。

## 新版工作台

首次访问直接进入主助手的聊天，没有入门弹窗。没有任何模型连接时，欢迎区有“先连接一个模型”卡片，输入框顶部有“模拟模式 · 回复不是真实模型”一行，左栏账户按钮带琥珀色圆点，连接后都消失。左栏底部的账户菜单打开设置：通用（外观、隐藏与归档的助手、手机配对）、电脑（本机执行设置）、用量与预算（模型连接、请求预算）、更新（版本；在 Mac 客户端里还能检查更新），Mac 客户端也可以按 ⌘,；规则见 [对话优先改版](../design/2026-10-19-ui-redesign-design.md)。右栏 Details 编辑 Bot、添加间隔计划并暂停/恢复、检查或取消任务；Library 保存 Bot 独立的文字资料；电脑页签查看宿主状态、本机执行状态与最近命令。模型默认选 GPT-6.1 Sol，已有任务保留原模型快照。

Library 在新任务中提供最近六条资料，每条最多 2000 字，作为参考背景而非工具权限。删除资料不改变已经提交的任务快照。计划支持固定间隔（5 分钟至 30 天）、每天、工作日、指定星期、多时间点和一次性提醒；重启后错过的多个周期合并为一次待执行任务；通过稳定发生标识防止重复提交。归档时不再触发新计划，恢复时检查计划暂停状态。计划可在聊天中自然语言创建、查看、暂停、恢复、修改和软删除。当前仅支持上海时区，没有 Webhook 或桌面操作自动化；文件导入仅支持本地 UTF-8 文本。宿主持续运行且保持唤醒时才能定时触发。

## 离线回归集（录制的真实模型回合）

`tests/real-model-turns.test.ts` 把验收时真实模型实际发出的工具调用和回复用 Faux 回放，`pnpm test` 中运行，不发出模型请求。增加一条用例：

1. 在验收用的隔离数据目录里找到该任务：`runtime.sqlite` 的 `entries` 表按 `conversation_id` 记录模型消息；工具调用在 `toolCall` 的 `name` 与 `arguments`，最终回复在 `text`。
2. 在 `tests/fixtures/real-model-turns.json` 增加一项：`prompt` 为用户原话，`turns` 按顺序写 `{ "tool", "args" }` 或 `{ "text" }`；相对时间写 `{{in:2m}}`；资料或执行设置写在 `setup`。
3. `expect` 只写用户可见或持久的结果：工具结果（executed / proposed / rejected）、步骤、提议卡、计划动作、是否成果、回复与指令里应有或不应有的文字。
4. 只录合成资料；不录个人聊天、凭据或真实业务内容。

## 连接器（GitHub / Gitee）

- **连接**：设置 → 连接 → GitHub / Gitee → 连接，填入你在对方网站创建的个人令牌。令牌只能在运行 Dailybot 的这台电脑上填写（局域网设备会被拒绝），先经对方服务校验，通过后才保存到数据目录的 `connector-credentials.json`（0600），不出现在聊天、模型输入、日志和事件里。“断开”删除令牌、连接状态和所有助手的仓库授权。
- **权限**：GitHub 用细粒度令牌，Metadata / Contents / Pull requests 只读，Issues 读写（只读时写入会被拒）；Gitee 勾选 `user_info`、`projects`、`pull_requests`、`issues`。权限不够时返回“令牌缺少这类数据的权限”，到对方网站补权限即可，不用重新连接。令牌失效（401）后状态变为“令牌已失效”，重新填写。
- **授权仓库**：助手详情 → 工作应用 → 选择仓库。只能选令牌看得到的仓库；新任务提交时冻结授权，撤销后进行中的任务下一次读写也会被拒。换成另一个账号的令牌会清空旧授权。
- **写入**：新建 issue、评论只会生成确认卡，点“确认发送”后才发送一次；卡上显示“已发送”和链接、发送失败原因，或“结果待核对”。结果不确定时不会自动重发：宿主启动时和点“核对结果”时按正文里的隐藏标记读回，确定没有发出去后（至少过 60 秒）才显示“未发送”。
- **先改再发（R4-09）**：卡上点“编辑”可以改正文（标题、标签不能改），上限与助手起草时相同；确认后按改后的文字发送，读回核对也用改后的文字，卡上写“已按你的修改发送”并逐行标出改动，之后的请求里助手能看到实际发出的文字。被拒时改动留在卡上。见[验收](2026-10-23-edit-before-send-acceptance.md)。
- **迁移环境**：连接器令牌与安装记录不随环境迁移，迁移后重新连接。
- **换账号或断开时宿主被强杀**（#57，2026-10-24）：连接变更先记一条“进行中的改动”，启动时补完或丢弃：密钥已写好就补上新账号的记录（换了账号则清旧授权、暂停依赖计划），没写到就保持旧账号；断开中途被杀的下次启动补删干净。`connector-credentials.json` 里的条目带它所属的连接代次 `revision`，旧条目没有也能用。
- **扫码登录（本机程序连接器，如企业微信 CLI；R2-18，2026-10-22）**：设置 → 应用连接 → 企业微信 → 连接，需要时在“高级设置与诊断”填写程序完整路径，再点“扫码登录”。宿主在 `<数据目录>/connector-state/wecom/` 里运行 `wecom-cli auth init --noninteractive --no-browser --output-qrcode <状态目录>/login-qr.png`（无 shell、独立进程组），表单里显示二维码与状态；用手机企业微信扫码确认后，宿主重新验证并保存连接，表单自动收起。明确点“取消”、断开、宿主退出或 5 分钟未扫码都会结束整组进程；同一连接器一次只能有一个登录。只能在运行 Dailybot 的这台电脑上进行：局域网设备调用登录接口或二维码都被拒绝，也看不到状态目录路径。表单里折叠的“用终端登录”给出等价的终端命令（含真实状态目录），在终端扫码后点“已在终端登录，验证”也可以。宿主重启后进行中的登录不会恢复，重新点“扫码登录”；宿主被强杀时登录程序可能继续等完自己的 5 分钟，重新登录是在现用的状态目录里进行（取消不会恢复已被替换的登录），见验收记录的已知限制。

### 2026-10-23 连接在途请求与扫码故障

- 连接凭据代际只存在宿主内存，重连、断开和当前凭据失效时递增；缓存、凭据加载、令牌交换前后和 HTTP 派发前核对。
  安装/断开共享变更门；断开可使在途安装失效，凭据文件队列最终删除秘密，旧操作不能释放新操作的门。
- 派发前本地拒绝为明确失败；网络调用开始后的断线、未知服务响应仍按现有外部动作协议核对，不重发。
  迟到的旧 401 不把新账号标为失效。该守卫不是持久账号绑定；原账号动作核对隔离仍需草稿 PR #30 的独立验证。
- 二维码文件故障（lstat、open 及读句柄的 stat/read/close 出错；文件尚不存在不算故障）转为登录失败
  “无法读取登录二维码，已停止，请重新扫码”并结束登录程序，宿主不退出；打开文件不跟随符号链接并使用非阻塞模式，
  FIFO 不能挂住取消；取消或程序退出后迟到的读取结果不再把旧二维码放回视图。
- 无新增字段、SQL 迁移或依赖；内存代际在宿主重启后从零开始，已保存连接照常加载。
  回退代码无需改库，但会重新暴露旧竞态；继续按现有停宿主备份/恢复规程操作。
  [维护验收与产品取舍](2026-10-23-maintenance-review.md)注明合成服务、故障注入和真实平台边界。

## 资料、交办与成果

P1 持续工作链文案（2026-10-28，独立分支，未发布）：保存成果只保留本次交付；成果更多菜单里的“按此方式定时做”
只预填已有计划表单，仍需用户保存。保存技能只保留做法，不自动启用或建计划；目标只记录确认过的持续约定，
定时推进由已保存并明确关联的计划负责。目标页的第一步是创建时的文字，不是实时进度。
技能页显示当前版本，并说明任务准入时冻结、之后编辑/归档不改旧任务；指定技能归档后的计划按现有准入规则暂停。
失败、撤回、归档和模型回复状态仍由原后端事实决定；本轮无数据迁移、权限变更或新运行路径。
复验：`pnpm e2e e2e-persistent-chain.mjs --keep`（先构建并按 E2E README 设置隔离浏览器）。
见 [P1 验收](2026-10-28-persistent-chain-acceptance.md)。

Library 可导入 `.txt/.md/.csv`，限 UTF-8、64 KiB 和 12,000 字内；导入后可以编辑版本、下载原文。任务保存提交时的资料版本，后续编辑/删除不改变旧任务。导入保留 BOM 与原有换行；二进制或无效 UTF-8 会被拒绝。

任务读到的一定是提交时冻结的那一版（R1-13，2026-10-22）：任务提交时给每篇资料记下内容哈希，`library_read` / `library_search` 只在版本归档的哈希一致时使用归档；归档缺失时，当前资料的版本号和哈希都与快照一致才可读，否则该资料返回 `revision_unavailable`（不给内容），检索结果另列不可用的资料，并用中文提示模型说明无法核对。2026-10-22 之前提交的旧任务快照没有哈希，归档还在时照常读取；归档缺失时一律报告不可用，不再用当前内容顶替，也不补写历史版本。证据：`tests/library-tools.test.ts`、[Faux 任务工具结果](../../outputs/r1-13-20261022/faux-task-tool-results.json)。

在 Daily 主助手输入“让「会议助手」负责：根据资料整理待办”，或打开输入框上方“交给 Bot”，选择一个已有助手。名称必须唯一且仍有效；多行目标和约束保留。专业助手只收到当前目标和本次资料快照，不继承主助手旧聊天，不递归交办。卡片区分专业执行与主助手汇总，支持进入独立聊天查看结果。

一句话最多点名 3 个助手（“让会议助手整理纪要，再让研究助手核对风险”），按点名顺序一个接一个执行，后一个能看到前面助手的结果（每份最多 6000 字，只作参考）；每个助手一张卡。第 4 个、重复点名、某一段没点名或有“不要”、连接词之前那段的任务里有冒号或引号、或以“说/问/告诉”等结尾（可能是在转述一句话）时先问；助手名后面的冒号（“让「A」负责：…”，交给 Bot 选择器写出的格式）不算。某个助手被拒绝时前面的结果保留、后面的不开始。几个助手共用主任务的请求上限；主助手的最后一次请求留给它自己回复，剩余不足两次时不再交给下一个助手（该项报告为被拒绝）。保留的是一次尝试，这次候选失败时备用候选仍受上限限制。需要确认的交办卡（用户没有明确点名时）确认后各自作为普通消息同时发出，不按顺序、不传前序结果；任一助手已归档则整张卡失败、一个都不发。

数据：父任务新写 `delegations`（列表），同时把第一项写入旧字段 `delegationResult`，回滚到上一版仍能显示第一张卡；回滚后只看得到第一张，子任务不会被重复交办（旧版按“已有子任务”拒绝）。不迁移已存数据。

成果卡上的“存入资料”把成果存为这个助手的一条资料（`POST /api/bots/:id/library/from-result`，重复保存不产生副本）。

PR85 动态修复（独立分支，未发布）：成果详情、Markdown / HTML、复制、存入资料、继续修改及绑定成果的计划统一组装回复与动态条目；入资料按实际正文检查 12,000 字和 64 KiB 上限。讨论动态发送 `quoteMessageId` 与可选 `digestItemIndex`（0-based，0–7）；后端从所属助手的源回复中取选中条目，不接收前端原文作为引用。发布第一次规范化模型输入的 SHA-256 记为任务可选字段 `digestRequestFingerprint`，与 evidence 派生的核验结果分开；同参数重放保留首次结果。旧任务没有指纹时只按可恢复字段比对并绑定首次匹配重放；历史模型 `verified` 值不能还原。失败或停止后仍显示已保存条目，但没有成功下载。新增可选 JSON 字段不需 SQL 迁移；升级和回退均先停止宿主并备份整个数据目录，避免旧版恢复未结任务时重新解释指纹；具体兼容、回退与恢复演练见 [PR85 独立验收](2026-10-28-pr85-digest-integration-acceptance.md)。

助手要写资料时只能生成“资料草稿”卡（`library_write`），用户点“保存到资料”才写入；更新以任务资料快照的版本为基准，用户期间改过就不覆盖。设置 → 技能维护账号级技能库，助手详情里逐个启用；任务提交时冻结已启用技能，模型用 `use_skill` 读全文。验收：[成果存入资料](result-to-library-acceptance.md)、[资料草稿](library-draft-acceptance.md)、[技能](skills-acceptance.md)。

父子任务共享主任务的请求预算，主助手最后汇总也计入；取消主任务会取消其活动子任务。重启沿用原父子身份。已成功回复可以下载 Markdown，附原始输入快照；下载不调用模型。失败/未完成的任务返回 409，不生成虚假成果。材料本身不是所有模型结论已经核验的证明。

macOS 代理模式下，Pi OAuth 刷新端点也沿用现有系统 curl 传输；其他 fetch 请求保持原行为。SDK 原生授权存储、证书验证和预算账本保持不变。流开始前，每次请求最多尝试 3 个冻结候选，每个一次并计入预算；流开始后不自动重放。

## 助手群聊（方向 A，2026-10-23 已授权合入 main）

左栏“新建” → “新建群聊”，选 1–3 位专业助手（主助手自动主持），群名可留空（用成员名拼成）。群排在助手之后；点群名打开“群聊详情”：成员（移出、添加助手）、谁在什么时候说话、最近运行、归档群聊；右上“编辑群聊”改名。

- 在群里输入 `@` 只列本群成员（方向键选、Enter 插入、Escape 关闭）。@ 了谁，谁按 @ 的先后各回一条，后面的看得到前面的回复；主持在两位以上回复或有人没完成时收尾，只有一位且成功时不写。没有 @ 时只有主持回答，它可以出一张“交给某某？”卡，确认后在群里以你的名义 @ 那位成员。
- 草稿与引用按群存储在本机（`dailybot.draft.group:<id>`），包含点名的成员 id 与文本范围。旧版纯文字草稿仍可读取，但可见点名须从列表重选；不按名字猜测身份。
- 发送前将完整 payload 与 requestId 写入 `dailybot.pending.group:<id>`。响应未知、重开窗口或授权过期后复用原请求；成员变化仍可核对原结果。当前草稿已改时先确认旧请求，保留新草稿，用户再次发送才创建新工作。
- 有成员未完成时父任务为失败，显示已完成、未开始/失败/停止的成员与可核对原因；已完成结果保留，确认后只重新 @ 未完成成员。免收尾仅限单成员确实成功、非空回复且主持只输出标记；标记后有正文仍展示。
- 一个群一次一条：还有成员在回复时发送不可用（接口返回 409）。成员那行的“停止”只停它；输入框上方“停止这条消息”停全部；撤回你的消息同样会停止它。进行中不能改成员或归档。
- 成员只看到：你在群里的原话、这个群之前最近 20 条消息（每条最多 2000 字、合计 8000 字）、主持的资料快照与前面成员的结果；看不到你和它们的单聊、别的群和别的助手的记忆。群里的事不写进任何助手的单聊。
- 预算：@ 两位每条消息至少 4 次请求（主持交办 1 + 成员 2 + 收尾 1），共用这条消息的请求上限；不够交给下一位时那位“没有开始”，主持仍收尾。
- 数据：群在 `records` 的 `group-chat`（每次改名或成员留一份 `group-chat-rev`），群消息在 `messages`，`bot_id` 为 `group:<群 id>`；群消息是主持的任务（`origin: group`），成员回复是子任务（`origin: delegation`，带 `groupId`）。迁移 12 在升级前写 `backups/product-v11-*.sqlite`。
- 恢复：强杀后按原父子身份继续（K1–K5 演练见[验收](2026-10-22-group-chat-acceptance.md)）。
- **回滚前必做**：停止宿主后检查没有进行中的群任务（主持与成员都算），结果必须是 0，否则先启动当前版本在群里停止，或改用备份恢复：

  ```sh
  sqlite3 <数据目录>/product.sqlite "SELECT count(*) FROM records WHERE kind='task' AND group_id IS NOT NULL AND status IN ('queued','running')"
  ```

  旧版本会把排队的群任务当主助手单聊执行。完整回到 11 版要用 `backups/product-v11-*.sqlite` 覆盖（命令见验收记录“回滚”）。

## 聊天管理 Routine

在执行计划的 Bot 自己的聊天中输入，例如：

- 创建：“每天上午9点帮我准备会议”“每个工作日10:26和16:26帮我整理工作摘要”“明天下午3点提醒我开会”。
- 查看：“列出我的例行任务”。
- 管理：“暂停会前准备计划”“恢复会前准备计划”“把会前准备计划改到每天10点”“删除会前准备计划”。

默认 Asia/Shanghai；工作日指周一到周五，不自动排除法定节假日。多项同名计划或时间不足时需要补充信息；每条指令操作一个计划，不支持批量管理。外部平台未连接，因此“检查 UAT 表、发群消息”等真实操作仍需要后续接入工具。

模型负责将当前指令转换为结构化操作，产品层核对 Bot、目标 ID、版本和权限，并在同一事务中保存变更与回执。工具重放沿用原回执，不重复创建或修改；自动计划的执行不能递归创建或管理其他计划。暂停/删除阻止未来触发，不回滚已发生的操作，也不取消已经提交的任务（可在工作记录单独取消）。删除为软删除，保留历史记录。

聊天中回执可打开右栏。若工具变更已经提交而模型回复失败，界面仍显示“操作已保存；聊天回复未完成”，不要因回复失败重复创建。定时计划保持宿主唤醒时触发；关闭网页不会取消宿主任务。

## 新邮件触发计划（R2-19，2026-10-23）

- 前提：设置 → 连接里连好邮箱（IMAP），并在助手详情 → 连接里把要看的文件夹授权给这个助手。然后在“添加计划 / 编辑计划”的“执行计划”里选“新邮件到达时”，选文件夹，按需填收件人（可写 `+minutes` 这样的 plus 别名）、发件人、主题。
- 运行方式：宿主的计划 tick 每 5 分钟（`MAIL_POLL_INTERVAL_MS`）对每个邮件计划只读检查一次：`EXAMINE` 与 `BODY.PEEK`，不标已读、不移动、不删除。保存（或恢复、换文件夹）时文件夹里已有的邮件不会触发；同一次检查到的多封合并成一次运行，最多附 10 封正文，其余在任务的 `mailSnapshot.omitted / unscanned` 里计数。上一次运行没结束时不检查，邮件留到下一次一起处理。
- 记录：`mail-trigger-cursor`（每个计划一条：UIDVALIDITY、UIDNEXT、上次检查时间、文件夹重建时间、上次检查失败原因）与 `mail-trigger-event`（每封触发过的邮件一条，id 为 `<账号>:<文件夹>:<UIDVALIDITY>:<UID>`，与运行同一事务写入）。同一封邮件不会触发第二次，宿主强杀后也一样。
- 停止：授权撤销、邮箱未连接或密码失效时计划自动暂停，计划行写原因；修好后打开开关恢复（恢复从文件夹当前末尾开始，暂停期间的邮件不补跑）。网络或服务器一时出错只记一句“这次没能检查邮箱，5 分钟后再试”，不暂停。
- 准入：读取邮件期间撤销授权、连接失效或归档/移除指定技能，提交任务前在同一事务内再检查；被拒时不创建任务、不推进游标，计划暂停并显示原因。见[PR #22 独立复验](2026-10-23-pr22-review.md)。
- 试一下：已保存的邮件计划编辑页顶部“试一下”（`POST /api/bots/:id/routines/:routineId/dry-run`）用最近 20 封邮件判断哪些会触发，不建任务、不调用模型、不记账、不动游标。
- 安全：邮件正文只作资料快照交给模型，系统提示写明它是别人写的数据。邮件触发的运行只有不出站的读工具（资料、技能、已授权连接器的读取）：没有本机命令、读网页、联网搜索、天气，也没有任何写入或发送工具。
- 其他：宿主同时只开 1 个邮箱会话；预算用完时不检查，计划行写明，预算恢复后新邮件一起处理；一次超过 200 封时分几次读完，不跳过；匹配超过 10 封时只附前 10 封正文，其余计数、不再单独运行。
- 回退：存储只新增记录类型与可选字段，没有迁移步骤。回到旧版本时邮件计划显示为已过时间的一次性计划，不会运行、不能恢复；新记录类型被忽略。

## 模型连接与回复恢复（2026-10-13）

在 macOS 检测到已有代理时，模型 HTTPS 请求默认通过系统 `/usr/bin/curl` 的安全流式传输发送；仍验证证书，不更改系统代理。其他环境保留 Node fetch。可用 `DAILYBOT_MODEL_TRANSPORT=native` 排查旧传输，或 `curl` 显式选择系统传输。代理、授权头和请求正文通过匿名管道传递，不放入命令参数、临时文件或日志。curl 和 SDK 的隐式重试均关闭；预算层在流开始前对每个冻结候选各尝试一次（每次请求最多 3 个），每次都计入预算。流开始后中断不自动重放。

计划操作提交与聊天回复是独立结果。任务存在 `routineResult` 就显示“计划操作已保存”；回复失败同时显示“聊天回复失败”及原因。点击“重试聊天回复”只根据原回执生成确认文字，创建一个工具集合为空的新持久任务，使用当前模型和预算，不重复修改计划。重复点击合并为同一个待执行任务。原任务的历史失败保留，`replyStatus` 展示补回结果。预算耗尽时先在模型连接面板调整预算；已有计划保存结果不会撤销。

连接诊断仅保存白名单故障代码、连接/流阶段与任务 ID，不保存凭据或响应原文。部分流中断不能保证网络可用，可安全使用回复恢复入口。

## 计划结果的系统通知

计划每次执行结束（完成或失败，取消不算），宿主在同一事务里记一条通知（`records` 表 `notification` 类，id `routine:<taskId>`），Mac 客户端每 5 秒经本机接口领取并用 macOS 通知中心弹出，标题是“助手 · 计划名”，正文是回复前 120 字。点击通知打开 Dailybot 并进入那个助手的聊天。设计见 [计划结果的系统通知](../design/2026-10-20-routine-notifications-design.md)，验收见 [routine-notifications-acceptance.md](routine-notifications-acceptance.md)。

- **四种状态分开记**：计划已保存（Details 的计划卡）、本次已执行（聊天与工作记录）、系统通知（等待客户端 / 已发出 / 未发出 / 可能未发出 / 没有弹出）、是否已查看。计划卡显示“上次结果：…”，设置 → 通知列出最近 5 条。
- **已查看**：页面可见且有焦点时打开那个助手的聊天（电脑或手机）、在打开的聊天里点击或按键，或点击通知，都算已查看。窗口隐藏时不算。有未查看结果的助手在左栏头像右上角有圆点。
- **权限**：第一次有结果要弹或点“发送测试通知”时 macOS 才询问。被拒绝时结果记为“未发出（系统通知已关闭）”，只在应用内显示未读；设置 → 通知可打开系统设置。
- **至多一次**：领取后 2 分钟没有回报（客户端崩溃）记为“可能未发出”，不再重弹；客户端重启不会重复弹出。

| 情况 | 计划 | 系统通知 |
|---|---|---|
| 关闭窗口（客户端继续运行，可从 Dock 恢复） | 照常执行 | 照常弹出 |
| 退出客户端，后台服务仍运行 | 照常执行，结果进聊天 | 等待客户端；12 小时内重开时补发（超过 3 条合并成一条），更久的只显示未读 |
| 电脑睡眠或关机 | 不执行；唤醒后错过的只补跑一次 | 补跑的结果弹一次 |
| 只用手机或浏览器 | 照常执行 | 没有系统通知，只显示未读 |
| 正在看这个助手的聊天时结果到达 | 照常执行 | 已查看，不再弹出 |

局域网模式下，`/api/notifications/` 下的接口对本机 loopback 请求免配对（客户端没有浏览器 Cookie），写操作仍要同源 `Origin`；手机不能领取或回报。

验收时不要打开会接管 `com.dailybot.host` 的正式客户端，改用上文“验收构建”：它有自己的 bundle id，通知权限与正式应用分开。

Electron 读不到 macOS 的通知授权状态，客户端上报 `unknown`，设置页说明“客户端读不到 macOS 的通知权限”并保留“打开系统设置”；通知被关闭时 macOS 静默丢弃，记录仍是“系统通知已发出”。客户端重启前发出的通知，点击后只打开主窗口，不会跳到对应聊天。未打包运行（`pnpm desktop:dev`）时上报“不支持系统通知”。

## Routine 自动执行与恢复

保持一个宿主运行即可自动触发，不需要聊天页打开。发生时间对应稳定 Task，任务与计划游标原子提交。手机只查看同一后端，不运行第二个调度器。查看 Bot 聊天中的“定时任务”标签，或 Details 的最近运行与“查看运行结果”。一次性任务完成后显示“已完成”。

正常重启和強杀后，已有任务继续原 Task/Conversation；已保存的模型结果直接回传，不重新调用。若请求发出后结果尚未持久化，恢复可能重新请求模型；旧请求记为 interrupted并计入预算。任务和最终聊天结果仍按固定身份去重。宿主离线期间无法执行，到期错过的计划在启动后合并补跑一次，后续时间推进到将来。预算耗尽延后入队，恢复可用预算后继续。

同一局域网 HTTP 页面使用安全随机UUID兼容手机浏览器；Wi-Fi变更请在Computer面板获取当前地址，更新允许地址后重新配对。详情见routine-execution-acceptance.md。

## 免费模型网关

网关是独立的服务端进程（`src/gateway/`），代 Dailybot 用户转发到 MiniMax 并按设备令牌限额。本节只描述运行方式，不代表已经部署；生产服务器、域名和上线时间由 Owner 另行确认。

### 环境文件

在服务器上由 Owner 本人创建 `/etc/dailybot-gateway.env`，权限 600，所有者为运行网关的用户。密钥只在服务器上填写，不经过聊天、仓库、CI 或截图：

```sh
MINIMAX_API_KEY=<由 Owner 在服务器上填写>
GATEWAY_DATA_DIR=/var/lib/dailybot-gateway
GATEWAY_PORT=8787
GATEWAY_HOST=127.0.0.1
```

缺少 `MINIMAX_API_KEY` 或 `GATEWAY_DATA_DIR` 时进程以非 0 退出码退出，信息不含密钥片段。上游地址固定为 `https://api.minimaxi.com/anthropic`，不可配置。日志只记录方法、路径（不含查询串）、状态码和耗时，不记录请求与回复正文、客户端地址或令牌。

### 启动

```sh
set -a; . /etc/dailybot-gateway.env; set +a
pnpm gateway
```

用 systemd 时在 unit 里写 `EnvironmentFile=/etc/dailybot-gateway.env`，`ExecStart` 为 `pnpm gateway`。收到 SIGTERM / SIGINT 会先停止接收请求，再关闭数据库。

同一个数据目录只能有一个网关进程。启动时会把上次遗留的 pending 预留标记为 interrupted（仍计入次数），所以不要让两个进程共用同一目录，也不要在网关运行时从另一台机器写同一份文件。

### 反向代理与 HTTPS

网关默认只监听 `127.0.0.1`，由反向代理终止 TLS。Caddy 示例（`gateway.example.com` 换成实际域名，证书由 Caddy 自动向 Let's Encrypt 申请并续期）：

```
gateway.example.com {
    reverse_proxy 127.0.0.1:8787 {
        flush_interval -1
    }
}
```

`flush_interval -1` 保证流式回复不被缓冲。使用 Nginx 时同样需要关闭 `proxy_buffering`，并通过 certbot 申请 Let's Encrypt 证书。请求体上限为 2 MiB，代理的上限不得低于此值。

### 管理命令

管理命令直接打开同一个 SQLite 文件，不经过 HTTP，只能在服务器本机运行，需要同一个 `GATEWAY_DATA_DIR`。数据库只由网关创建，所以网关至少启动过一次后才能使用管理命令；目录中没有 `gateway.sqlite` 时命令直接报错退出，不会新建空库。撤销不存在的 id 会提示“未找到该 id”并以非零状态退出：

```sh
pnpm gateway:admin invite <名称>        # 创建邀请码，只显示一次
pnpm gateway:admin users                # 用户与今日用量
pnpm gateway:admin revoke-user <id>     # 撤销用户及其全部设备
pnpm gateway:admin revoke-device <id>   # 撤销单个设备
pnpm gateway:admin settings             # 查看设置
pnpm gateway:admin set <键> <值>        # perUserDaily / perUserConcurrency / globalDaily / globalMonthly
pnpm gateway:admin pause                # 总开关：暂停；resume 恢复
```

默认每用户每上海自然日 100 次、并发 2，全体每日 2000、每月 30000。设置修改后立即对新请求生效。邀请码只存哈希，丢失后重新创建。

### 备份与恢复

每天备份一次 SQLite（在线备份，网关无需停止）：

```sh
sqlite3 "$GATEWAY_DATA_DIR/gateway.sqlite" ".backup '/var/backups/dailybot-gateway/gateway-$(date +%F).sqlite'"
```

备份文件含用户名与哈希后的令牌，权限设为 600，不放入仓库。恢复时先停止网关，用备份替换 `gateway.sqlite`，删除遗留的 `gateway.sqlite-wal` 和 `gateway.sqlite-shm`，再启动。备份里的撤销记录一并恢复，所以备份之前已撤销的设备和用户保持撤销；备份之后新发的邀请码、新绑定的设备和新增用量会丢失，需要重新发放，用量按备份时刻重新计数。

## 免费模型（宿主侧）

宿主通过环境变量 `DAILYBOT_FREE_GATEWAY_URL` 找到网关（运行方式见上文“免费模型网关”）。只接受 `https://`；`http://` 仅允许 `127.0.0.1` 与 `localhost`，用于本机联调。未设置或值无效时宿主不注册免费 provider，界面显示“免费模型暂未开放”。`pnpm service install` 在安装时的环境里设置了该变量就会把它写入 launchd 服务定义；之后修改地址需要在新环境里重新运行 `pnpm service install`。

宿主提供三个接口，设备令牌只保存在 `credentials.json`，不会返回给浏览器：

- `POST /api/models/free/redeem`，body 为 `{code}`：向网关兑换邀请码，设备名取本机 hostname；成功后连接 `dailybot-free`。
- `GET /api/models/free/usage`：读取今日已用次数和服务状态；网关不可达时返回“暂时无法读取免费额度”，不返回旧数字。
- `DELETE /api/models/free`：断开并清除本机令牌，网关不可达时同样可以断开。

免费模型只在自动选型的其他候选都不可用时作为最后兜底。当日用户额度用完后，路由在上海自然日内不再选它；网关暂停或全局额度用完时，路由 15 分钟后重试。验收状态见 [免费模型验收记录](free-model-acceptance.md)，网关尚未部署。

## 聊天接口的体积（2026-10-21）

`GET /api/bots/:id/chat` 列出任务时不带模型才用的上下文（上一版成果、对话摘要、计划与交办上下文、记忆），每篇冻结资料只带标题、版本、截断标记，正文为空并标 `omitted: true`；完整任务用 `GET /api/tasks/:id`。100 个任务、每个 6 篇资料的聊天从每次刷新约 1.49 MB 降到约 0.29 MB。取证脚本要读这些字段时先找到任务，再读 `/api/tasks/:id`。

## 成果选择与导出（2026-10-21）

普通成功回复可保存为成果，也可取消并恢复。取消保留原记录与版本关联，启动回填不会重新展示被取消的成果。
索引 JSON 的 `excluded: false` 表示用户已保存，缺省表示可见候选，`true` 表示已取消；无 SQL schema 迁移。备份/恢复仍需停宿主后复制整个数据目录。
回退旧代码不需要改库，但旧界面会忽略 `excluded` 而再次列出已取消成果；如需严格恢复旧时点，使用升级前备份。
新增接口沿用当前工作区 owner 检查，并非多账号登录实现：

- `POST /api/tasks/:id/deliverable`，正文 `{ "saved": true/false }`。只允许成功的普通非撤回回复。
- `GET /api/deliverables?q=&botId=&from=&to=&selection=`，日期为上海自然日，包含两端。可选 `selection=saved|candidate` 在 50 项截断前筛选状态；省略时保持混合列表兼容。成果面板各取两类最近 50 项，候选与助手/日期筛选默认折叠。
- `GET /api/deliverables/:id` 返回成果、同根且可见的版本元数据与该任务全文。

隔离浏览器检查（先构建；不使用个人数据或真实模型）：

```sh
pw-local --project /absolute/path/to/Dailybot info
DAILYBOT_E2E_PLAYWRIGHT=$(pw-local --project /absolute/path/to/Dailybot module-path) \
  pw-local --project /absolute/path/to/Dailybot node scripts/e2e/e2e-results-workspace.mjs /tmp/dailybot-results-evidence
```

HTML 下载保留表格与来源文字，使用浏览器打印可另存 PDF；尚无原生 DOCX/PDF 生成。
成果“复制”同时提供安全 HTML 与原文纯文本；不支持或拒绝 HTML 时明确显示“已复制纯文本”。原生 Word 与 Safari 仍需实际验收，浏览器合成粘贴证据不能替代。
群成员参考说明只把非空回复算作回复；停止或失败且无回复时明确说明状态。
[2026-10-23 未结 issue 复核](2026-10-23-issue-closeout.md) 区分已修缺陷、用户暂停的真实项目测试与 #27/#28 后续设计。

## 设计 token（2026-10-21）

颜色、字号、间距、圆角、阴影、动效时长的唯一来源是 `web/src/styles.css` 顶部到 `tokens:end` 标记为止的 token 块；规范与 HIG 对照见 [Dailybot 设计系统](https://claude.ai/artifact/FaErZsofzc6EPbvd8nXGeT)（源文件 `docs/design/design-system/project/`，用 Artifact 工具以 `root: docs/design/design-system` 重新发布）。

- 改 token 后运行 `pnpm tokens`：把 token 块原样写到 `desktop/ui/tokens.css`（Mac 客户端三个本地页面 `<link>` 它，深色跟随系统）。`tests/design-tokens.test.ts` 核对这份副本、`docs/design/design-system/project/tokens.json` 的每个值，以及网页样式表里用到的每个 `var(--…)` 都有定义；副本过期时 `pnpm check` 失败。
- 改 token 或组件样式的截图证据：先 `pnpm build`，在隔离宿主上改前改后各跑一次 `node scripts/e2e/shots-tokens.mjs <目录>`（环境变量见 `scripts/e2e/README.md`），用 `compare -metric AE 前 后 diff.png` 逐像素比对；只改 token 引用时网页截图只允许时间戳不同。
- 组件的视觉调整按设计系统逐个开 PR，每个先出对比稿，不在 token 提交里顺手改值。

### 2026-10-23 群聊主线集成

用户授权合并 PR #24 与群聊分支；集成保留 main 的通用焦点、网页代理、邮件和客户端更新修复。
运行仍须单宿主、备份后迁移 12，不对用户正在使用的数据目录做测试。
[集成验收与未结 issue](2026-10-23-group-main-integration.md) 区分隔离浏览器验收、发布与已安装客户端状态。

### 企业微信扫码连接的凭据代次（2026-10-23，待真实验收）

设置 → 应用连接 → 企业微信 → 扫码登录；手机企业微信确认后，再到助手详情 → 连接选择允许访问的内容。
刷新页面或暂时关闭设置不会取消扫码；重开企业微信表单恢复进度。明确点“取消”或等待到期才结束。

官方 CLI 要求稳定版本 1.3.4 及以上。宿主会检查 PATH 与 macOS Homebrew 路径，也支持高级设置中的完整程序路径。
点击“扫码登录”时，找不到兼容版本会先询问是否安装。确认后，宿主从 npm 官方发布包下载固定的 `wecom-cli` 1.3.4，
校验 SHA-512 后把可执行文件安装到 `<数据目录>/connector-state/managed-programs/wecom-cli/1.3.4/`，随后继续出码。
支持 macOS 和 Linux 的 arm64 / x64。本机已有兼容程序会直接出码；填写了完整程序路径时，报错就地显示，可修正路径后重试。
安装确认后可以关闭表单，重开时恢复进度；宿主退出会中止尚未完成的安装。
通过扫码确认并完成身份验证后，连接才会保存。程序与授权凭据使用各自的目录。

新登录目录为 `connector-state/wecom/generations/<generation>/`：

- `auth/`：CLI 私有凭据与密钥，权限 0700；不移动或重命名。
- `login-qr.png`：临时二维码；会话结束即删除。
- `tmp/`：受约束的工具输出文件。

官方 CLI 禁止把二维码或下载文件写入 `auth/`。旧连接保留原目录，下一次扫码才创建新代次。
失败或取消的新登录不替换已有凭据。换账号后，需要重新授予助手权限并检查已暂停的计划。
不确定发送的原凭据代次保留供核对；断开后不再核对，不能重新发送来猜结果。
不再核对的确认卡写明“Dailybot 不再自动核对，请到对应应用里查看”；断开连接同时删除各代次的登录目录与记录。

升级后：旧企微（本机程序）连接缺少稳定身份，启动时标为需重连，重新扫码即可；
大渊等不提供稳定身份的本机程序连接：升级后需重连，且包括这次在内每次重新验证都按新账号处理（撤销授权、暂停相关计划），需重新授权。
令牌类旧连接（GitHub 等）无需重连。升级前停止宿主并完整备份数据目录与凭据目录；
回退必须恢复配套备份，不能让旧代码读取新代次目录后继续外部写入。

代码在集成分支 `integration/connector-onboarding-20261024` 复核通过、待合入，
状态与证据见[扫码连接验收](2026-10-23-connector-onboarding-acceptance.md)。

### 2026-11-06 · 回访摘要与焦点

回访先读取当前助手未读计划结果，再清除通知。摘要读取失败或本次没有可读未读目标时显示暂时无法读取，不把旧已读结果标作新进展；切换助手丢弃旧请求。同聊天新批次到达时先失效旧就绪标记再读取，已捕获摘要保留至下次更新或切换助手。无存储迁移、权限或模型变更。验收见 [#87–#90](2026-11-06-issues-87-90-acceptance.md)。


## 聊天与记忆可靠性回归（2026-11-12）

隔离宿主执行 `pnpm e2e e2e-open-older.mjs e2e-memory-retry.mjs e2e-pages.mjs e2e-ia.mjs e2e-sweep.mjs --keep`。
通过pw-local指定受管Playwright模块，省略DAILYBOT_E2E_CHROME；无需真实账号或用户数据目录。
记忆丢回执时在原表单重试，不把刷新失败当成保存未发生；取消/重载后的新表单不承诺复用旧身份。
原红灯、三宽截图及独审见[验收](2026-11-12-context-reliability-acceptance.md)。

### Page与持续工作回归（2026-11-13）

通过`pw-local`进入受管Chromium后，执行`pnpm e2e e2e-group-results.mjs e2e-group-rework.mjs e2e-persistent-chain.mjs --keep`。
脚本使用runner临时数据与Faux；UI操作核保存、原Stage改稿、收录/取消，末尾HTTP/Faux另核计划冻结。
技能保存、计划草稿、Page发布和收藏分别断言；[验收](2026-11-13-page-flow-e2e-acceptance.md)。

### 单聊资料与准入回执（2026-11-13）

资料读取失败与已经保存/准入的事实分开；GET失败时不要用重新上传或发送代替读取。
准入后消费附件立即移除，旧快照不能恢复；不确定发送仍按原请求核对，刷新不自动重发。
新访问/另一标签页草稿与W2身份不被旧回执删除，旧404不继续替已离开的访问开工。
无数据库迁移、模型或权限变化；[验收](2026-11-13-bot-context-acceptance.md)区分分支/独审与已完成主干组合。

### 群聊读取可靠性（2026-11-13）

`pnpm e2e e2e-group-read.mjs e2e-group-read-ui.mjs --keep`，先构建当前树，按上文使用pw-local和受管Chromium。
前者是实际Faux/HTTP状态与持久响应延迟；后者明确为真实组件加合成API，覆盖父Page回调、StrictMode与实际发送结束态。
只改变Web快照接受顺序，不改API、数据结构、模型、预算或授权；回滚代码无需迁移数据。
[验收](2026-11-13-group-read-acceptance.md)。

### 群聊已接收后的本地状态（2026-11-13）

已接收回执按冻结 Task 的附件 id 清理输入；写后读取失败单独提示，不把已用附件带进下一条。
只有仍拥有原 pending 记录的请求可删除它，离开聊天后旧回执不删除新草稿。
草稿与 pending 格式兼容，无数据迁移；回滚 Web 即可，切勿手工重写 Task。

### 全局列表与确认回执（2026-11-13）

新建助手已保存后，旧列表不能删除侧栏中的新助手或切回Daily；同id已知新版本不被迟到创建回执回滚。
全局刷新失败不等于创建失败，勿以再次POST代替GET核对；过期全局批次仍应读取当前聊天和资料。
连接专项中的live是本地合成Provider标记，不可据此报告真实模型接通。无API、数据结构或权限变更，回退Web不需迁移。
[验收](2026-11-13-global-lists-acceptance.md)；分支证据不替代与第五轮e088的主干组合检查，未发布。

### 目标操作保存回执与读取（2026-11-13，组合验收通过）

目标pause/resume/link/unlink的可信POST回执直接投影对应Goal，旧全局读取失效，已知更高版本不被旧ACK替换。
已保存与GET刷新分开：读取慢或失败不代表保存失败，不以重复POST代替核对；未知或409不假成功，不自动重发。
构建后按pw-local/受管Chromium运行`pnpm e2e e2e-goal-receipts.mjs --keep`，
runner recipe为noSeed加seed-goal-receipts.mts；33业务状态检查不包含手机错误提示已通过的声明。
375宽四项读取503告警曾被隐藏conversation遮住，已由第九轮修复并复验；历史不通过证据保留。
无API、存储、模型或权限改动，回滚Web不迁移数据、不重复保存目标。[验收与限制](2026-11-13-goal-receipts-acceptance.md)。


### 当前上下文中的全局错误提示（2026-11-13，第九轮）

打开面板时，App全局提示位于面板标题下；无面板时保留聊天输入区原位置。关闭提示不关闭面板、切助手或重发请求。
局部API操作错误仍在原位置；单一提示宿主不合并不同请求的相关警告，不改重新连接、模型或预算策略。
producer24专项/44测试/IA/sweep、最终独审与主干组合通过；[验收](2026-11-13-error-host-acceptance.md)。
成果列表GET失败后仍可能出现空态文案，暂不能把它视为已确认没有成果；用原“刷新成果”读取，不以再次保存/发送代替GET。


### 目标里的待回答说明（2026-11-13，第十二轮）

目标最近运行显示“等你回答”时，通过原“查看记录”回实际消息和提问卡处理；Task succeeded 仍是执行结果，
不据此宣布成果已交付或目标完成。卡处理后沿用 question.updated 和原轮询刷新；其他卡型不在此合同内。
构建后可按计划运行 e2e-goal-journey（自有临时真实应用/本地 Faux）和 e2e-goal-pending-ui（Strict 组件）；
两条 recipe 都是 selfHosted/noSeed/outOnly，端口必须自有，不能指向已有用户宿主。
51 项/Strict/SSE/三期五 Task 的独立专项通过，root main104 组合完整检查与八项 E2E 已通过；liveRequests16 只记本地 Faux 工具路径。
可选 DTO 实时计算，无数据迁移；正常运维备份沿用停宿主后完整数据目录，回退构建不改原卡、消息或成果链。
不重放已保存操作、不手工改 Task/Question，也不把本轮当新的强杀恢复证据。[验收与命令](2026-11-13-goal-pending-acceptance.md)。


### 目标负责人完整名称（2026-11-13，第十轮，main105组合通过）

目标详情的负责人仍显示完整名称；旁边唯一“打开聊天”使用原botId，Enter/Space均应进入对应聊天。
长中文或连续英文允许自然换行；不以省略号、缩小字体或横向裁切隐藏名称。计划及最近运行不受本轮影响。
构建后用pw-local/受管Chromium运行`pnpm e2e e2e-goal-owner-layout.mjs --keep`；
recipe为noSeed加seed-goal-owner-layout.mts，36场景使用独立临时Faux宿主，不使用用户资料或真实模型。
producer36专项/38测试/Goals/IA/sweep及三宽看图通过；独审及main105隔离组合通过。
无API、存储、模型或权限变化，回滚Web不需迁移。[验收与限制](2026-11-13-goal-owner-layout-acceptance.md)。


### 成果列表读取与恢复（2026-11-13，第十三轮）

当前条件没有成功快照时，“—”表示数量未知；读取失败不是没有成果。同条件上次结果会标“可能未更新”。
使用现有“刷新成果”重读，不用再次发送或保存代替读取核对；恢复不清其他业务或 App 警告。
构建后用临时 Faux 宿主运行 e2e-results-read 与 e2e-error-host；前者 noSeed/seed-results-read，后者沿用原种子。
第九轮只有三项 results-read 随局部错误合同迁移，其他二十一项保留。分支 24＋24、71 项/IA/sweep 和独审通过，
main106 最终组合完整检查与六专项通过；[验收与命令](2026-11-13-results-read-acceptance.md)。无 API/数据迁移，回退 Web 不改成果与版本链。


### 助手详情读取与写后保鲜（2026-11-13，第十四轮）

详情首次失败显示暂时无法读取，已成功列表可保留并标旧；用原重新加载读取，不以重做保存代替GET。
详情200只清自己的读错，原操作/能力错误与App独立告警保留。已确认POST后GET失败不等于未保存；未知回执不假成功、不自动重发。
长pending沿用原await/busy，不提供新的通用ACK机制；无数据迁移，回退Web无需重写数据。
构建后按pw-local运行`pnpm e2e e2e-botdetails-read.mjs e2e-botdetails-read-ui.mjs --keep`；
两条都是noSeed+seed-botdetails-read.mts和默认dist后端，UI后缀场景的Vite只用于Strict组件，不代替产品dist。
19项/Strict3与三宽草稿独审通过，main107组合301/3359与相关E2E通过；详情19专项为零模型，记忆业务回归用本地Faux，未发布。[验收与边界](2026-11-13-botdetails-read-acceptance.md)。


### 计划结果读取事实（2026-11-13，第十五轮）

计划结果“—”代表尚未成功读取，失败或上次快照不能作为没有计划运行的证明。
用原“刷新成果”并发重读两域；不要以再次运行计划或重复发送代替GET核对。
受管Chromium运行`pnpm e2e e2e-inbox-read.mjs --keep`，recipe为selfHosted/noSeed/outOnly。
夹具自行创建临时持久历史与随机loopback，模型请求0，正常导航只沿用原notifications/seen。
无迁移，回滚Web不改Task；markBotSeen/returnSummary未扩，main108组合完整检查与八专项通过。[验收](2026-11-13-inbox-read-acceptance.md)。

### 夜间长时证据的使用边界（2026-11-13）

[本次验收](2026-11-13-nightly-endurance-acceptance.md)分别接受旧76d的四小时双门槛与main109保留页面30分钟正式结果，不把核心文件未变推成最新Web四小时。
旧dirty build-info原样保留；另一目录精确76d重建183文件，仅build-info不同，182逐字相同，补源码载荷绑定但不新增长稳。
main109实际1UI手动＋3天然10min，4Task/8消息/8Faux done/live0，中点正常重启后draft/阅读锚点保持；停止后RO与全载荷独审通过。
headless原页hidden=false/focus=true，不推广为后台节流或睡眠；旧SIGKILL只证明已准入后，不宣称命中in-flight屏障。
PR110显式50脚本全部退出0、完整302/3364另行通过，不写pnpm e2e --all。
outputs/nightly-20261113的四份源码仅供审计，不接入recipe、常驻任务或自动运行；没有真实模型/第三方/实体手机/发布验收。
