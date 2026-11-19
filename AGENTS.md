# AGENTS.md

Owner: Miracle · Repository: [lighters/Dailybot](https://github.com/lighters/Dailybot)（private）

## 项目目标与文档入口

Dailybot 是基于 Pi Durable 的个人工作助手。以 [Grok Bot](https://x.ai/bot) 的按需创建、持续交办和成果回传体验为产品参考，让用户用自然语言创建助手、分配工作、安排 Routine，并在电脑与手机查看同一份状态。

- [ROADMAP.md](ROADMAP.md)：当前能力、优先级、依赖与阶段验收；这是当前排期入口。
- [产品 PRD](docs/design/dailybot-prd.md)：目标用户、核心旅程、需求边界与业务验收；计划增量不代表已实现。
- [Design.md](Design.md)：Grok Bot 风格的界面与交互规则。
- [详细设计](docs/design/dailybot-design.md)：技术边界与历史目标合同参考；按节区分现行主宿主与未接入模型，不替代 PRD 或排期。
- [运行说明](docs/operations/runbook.md)：实际运行方式；[验收记录索引](docs/operations/README.md)：每项能力验证到哪、证据在哪。
- 交办仓库巡检、修复验收或接续维护时，使用 [dailybot-maintain 维护流程](docs/operations/dailybot-maintain.md)。
- [更新记录](changes/index.html)：每次迭代发布的功能（HTML，每次迭代一页）；[经验教训](docs/operations/lessons-learned.md)：每次迭代后追加，开工前先读。
- [文档地图](docs/README.md)：各类文档放在哪、怎么命名。夜间概要、验收记录、计划各有目录索引（`docs/iterations/README.md`、`docs/operations/README.md`、`docs/plans/README.md`），新增文件在同一提交里补一行。
- `docs/plans/` 和其他验收记录保留历史阶段上下文；其中旧状态、临时文件归属和原计划不覆盖当前代码或当前任务授权。

本文件约束仓库开发代理。产品内 Bot 的职责、授权和工具权限由产品协议决定，不能通过注入本文件授予权限。

## 工作约定

- 先检查 Git 状态、相关代码、实际运行与已有验收，再决定修改。用户明确的任务授权与约束优先；普通可逆实现选择自行解决，不重复申请已有授权。
- 持续完成已授权的实现、相关验证和可访问交付。缺少平台、账号、成本范围或部署目标时，只阻塞依赖该信息的工作，继续其余部分。
- 保持用户选择的开发模型和设置。真实模型可由用户在模型服务设置中指定，也可由 Dailybot 按档位自动选择，规则见 [模型路由设计](docs/design/2026-10-16-model-auto-routing-design.md)。`pnpm dev` 与显式 `testSimulation: true` 的隔离夹具使用 Faux。正式宿主未连接时拒绝新模型任务。不能将模型设置改动混入无关任务。
- 对照 Grok Bot 的用户工作流程，按 ROADMAP 的阶段交付。避免一次铺开多个 Connector、多个运行时或完整云电脑平台。
- 新功能同时更新受影响的说明与验收证据；路线图中的“计划”只能在完成对应验收后改为“已验证”。

## 产品行为

- Bot 由用户按需创建，名称或职责即可开始；保存后进入独立聊天。外部账号、模型授权、长提示词和角色完善不进入创建关键路径。
- 主助手接收目标并协调已有专业 Bot；专业 Bot 执行明确的子目标。仅讨论、引用或否定操作不构成执行指令。
- 聊天、Details、Library、Computer 与工作记录显示同一后端事实。操作保存、模型回复、子任务执行、外部动作和成果发布分别展示结果。
- 保留“计划操作已保存”与“聊天回复失败”的独立状态。回复重试不能重复应用已保存的操作；交办失败也不能生成一个新的重复子任务。
- 空态与尚未接入的能力说明真实状态；没有真实 API 的能力不提供可执行假按钮。遵循 Design.md 的响应式布局和可访问性。

## 界面改动

- 后续 UI/UX 不得低于 Owner 于 2026-11-04 确认的设置稿视觉质量；开工先读 [视觉底线与方法](docs/design/2026-11-04-visual-quality-baseline-design.md)，验收做同内容、同状态、同尺寸对照。保持已确认页面方向；视觉确认不自动批准原型中的功能或模型策略变化。

- 右栏的面板、名称和唯一入口以 [Design.md 入口清单](Design.md#入口清单) 为准，代码对应 [PANEL_SECTIONS](web/src/panel.ts)。聊天顶栏不放工具按钮；一个去处只有一个入口；面板的名称与入口一致；右栏任何时候只有一个面板，面板内没有页签，长列表进带返回的子页，每个子页只写一次名字。新增或改动入口先改入口清单，再改代码；`tests/navigation.test.ts` 和 `scripts/e2e/e2e-ia.mjs` 核对这些规则，不能为通过而放宽。
- 改信息架构不保留过渡态：旧入口、旧抽屉、旧页签在同一提交里删掉，新旧不并存；做不完就留在分支，不合入 `main`，不发布。
- 用户选定方向、等待视觉确认的改版，只按已确认的稿落地（本轮聊天 / Page 路径为 `docs/design/directions/conversation-next.html`，2026-11-03 Owner 已确认；范围见 `docs/design/2026-11-03-grok-page-directions.md`，未覆盖部分沿用现行 Design.md）：稿上没有的控件不加，稿上有的不自行省略；拿不准就做在分支上等确认。“先做方案、不停等确认”只适用于用户没有保留决定的事项。
- 每次界面改动都在隔离宿主上看整屏：1280、1920、375 三个宽度的截图自己先看一遍，回答三个问题——有没有两个控件去同一个地方；控件名字和它打开的东西是否一致；同一屏上有没有两套样式的面板或按钮。答案写进验收记录；只跑脚本不看图不算验证。
- 界面改动合入前，另一个代理或人工按入口清单与上面三个问题做只读审阅（与运行时审阅同级），结论写入交付说明。

## ui-sdk

- Before using ui-sdk, follow the `ui-sdk` skill if it is installed, and read
  `node_modules/@ui-sdk/react/docs/llms.txt` for the installed version.
- To build a new component, also search `node_modules/@ui-sdk/react/docs/core.md` by heading,
  and read `node_modules/@ui-sdk/react/docs/rendering.md` next to it.

## 架构与可信边界

- 保持现有 TypeScript / Node / Fastify / React / Vite / pnpm 技术栈。Pi Durable、Pi AI、Chord 当前锁定 1.1.0；升级须检查兼容性、存储与恢复，不顺便替换框架。
- `src/runtime/` 封装 Pi 模型/工具循环、会话、持久结果、取消与重放。通过 `RuntimePort` 接入；不要在产品层再实现第二套 LLM agent loop。
- Dailybot 产品层拥有 Bot、Task、Routine、资料版本、身份/权限、Outbox、调用预算和结果投影。Pi 的执行恢复不替代这些业务约束。
- 每个数据目录只能有一个宿主持有独占锁；恢复复用原 Task/Run/Conversation。客户端读取同一宿主，不启动第二个调度器或 Pi 运行时；多进程部署必须先设计数据归属与迁移。
- 任务准入、用户消息与 Outbox 原子提交。父子关联和取消意图也需原子保存；重启先修复取消，再继续工作。提交时冻结角色、模型、预算和输入资料版本，不能被后续编辑悄悄替换。
- 当前主聊天走 `src/tasks/handoff.ts`，每个主任务最多 3 个专业 Bot，按用户点名的顺序依次执行（G10 B1）；子任务目标与消息绑定当前用户指令，history 为空，仅共享本次资料快照与前序助手的结果（只作参考材料），禁止递归工具。
- `src/app/work-application.ts`、`src/contracts/work.ts` 及相关模块是独立的离线工作扩展。多 Bot、Gateway/Evidence、Meeting/Artifact 的存在不代表已经接入主宿主 HTTP/Web 或真实分析。接入前冻结转换合同，避免形成第二套身份或预算账本。
- 新 Connector 的资源访问通过可信产品上下文和 Capability Gateway 校验。现有产品工具保持自身身份、意图和版本校验；外部工具列表、资料文字及模型参数均不能提供授权。
- Bot 上下文按角色隔离，资料共享有明确范围；Bot 创建不自动授予工具。唯一例外（2026-10-21，Owner 批准，见 [联网研究设计](docs/design/2026-10-20-web-research-design.md)）：只读的读取公开网页与联网搜索默认开启，用户可在助手详情关闭；没有连接模型账号或自填密钥时，搜索词默认发给境外第三方 Exa 公共搜索，设置页写明“搜索词会发送给它”；写入、外部发送和本机执行类工具仍不自动授予。未来电脑、浏览器、文件和登录态可在同一用户环境共享，不能据此共享所有聊天或扩大权限。
- GitHub 新建议题和评论已走确认、持久动作记录、回执与 `outcome_unknown` 读回核对（见 [Connector 动作](src/connectors/framework/actions.ts)）。新增外部写入须明确幂等键、执行尝试、回执及核对方式，优先复用现有协议。结果不确定先读回，禁止凭 Pi 重放再次发送。

## 模型、资料与数据

- 模型请求使用持久预算预留。当前为上海自然日每日请求上限、每任务上限、父子共享上限及全局并发控制；失败和中断预留也计入。禁止重新引入固定 6 次限制。
- 请求数预算不等于 token 或费用预算。增加 token/费用控制时，要保留请求账本兼容性，并明确缺失 usage 的处理方式；没有依据不能显示精确费用。
- 流开始前，每次请求最多尝试 3 个冻结候选，每个一次并计入预算；流开始后中断不自动重放。已保存的成功结果直接投影，不另起请求。改变策略需恢复和预算回归。
- Library 的版本、原文字节、截断标记与任务快照保持可追溯。成果附来源与不确定性；缺负责人、日期或来源时保留待核，不用模型输出补成事实。
- 模型与应用凭据由 Dailybot 自身授权管理。不能把 Codex、Grok Bot 或其他应用的凭据/连接状态当作 Dailybot 已有权限；不读取其他应用令牌来接通功能。
- 保持 `.gitignore` 排除凭据、`.dailybot/`、SQLite、依赖、构建和完整运行导出。`outputs/` 仅按白名单收录检查过的合成验收材料；Markdown 证据遵守 `.gitattributes`，不因格式化改变哈希。
- 不打印或提交 Key、OAuth token、Cookie、配对码、完整私有聊天和真实业务资料。修改数据结构需说明旧数据兼容、备份/恢复、迁移失败与回滚策略。

## 开发与验证

使用 Node.js 24.19+ 和仓库现有依赖；复用可用环境，新增依赖必须有具体必要性。

```sh
pnpm install --frozen-lockfile
pnpm dev          # 后端；另一个终端用 pnpm dev:web 启动前端
pnpm typecheck
pnpm test
pnpm build
pnpm check        # 代码规则 + typecheck + test + build + desktop:build；--style-only 只查规则，--base <ref> 指定对比基准
pnpm start        # 正式构建，默认 http://127.0.0.1:4317
```

- 按改动验证：文档检查内容、链接与 diff；UI 验证实际渲染及受影响流程；逻辑验证可复现的行为；运行时/存储改动使用临时目录验证真实进程重启或 SIGKILL。
- 测试不使用用户的 `.dailybot/`，不绕过宿主锁，不为低风险格式修改新增重复测试。基础阶段可用 `pnpm test:foundation`，完整集成检查用 `pnpm test`；`pnpm recovery:drill` 为隔离目录演练。
- 真实模型验证只在已授权的连接和成本范围内进行，读取当前可配置预算；有明确的小型验收场景和停止条件，不无界重试。记录实际调用与失败，不能把 Faux 或 mock 结果改称真实模型成功。
- 电脑/手机界面共享数据、手机尺寸渲染、实体手机操作和跨网络访问是不同证据；宿主运行中调度不等于合上电脑后 24/7 运行。
- 当前测试基线记录在 [ROADMAP.md](ROADMAP.md) 能力表下方；它是历史证据，以实际命令结果为准。

## 代码标准

现有部分文件写法较压缩（单行数百到上千字符）。新代码以本节为准，不模仿这种写法；未改动的旧代码不在功能提交中整体重排。

- **可读格式**：一行一个语句，新增或修改的行不超过 140 字符；JSX 属性、长条件、长参数列表分行。格式整理单独使用 `style:` 提交，且不改变行为。
- **长文本独立**：系统指令、模型提示与较长的用户文案放在命名常量或独立模块中，不内联在逻辑表达式里。
- **类型**：`src/`、`web/src/` 与 `desktop/electron/src/` 不使用 `any`、`as unknown as`、`@ts-ignore` / `@ts-expect-error` / `@ts-nocheck`。HTTP body、模型工具参数、文件与网页内容在边界处用 schema 或显式校验收窄。
- **错误处理**：只在边界捕获异常。吞掉异常时必须转成明确的产品状态（例如 `unavailable()`、`AppError`），并有测试覆盖。用户可见的错误是可读中文，不暴露栈、本机路径或令牌。
- **不写投机代码**：不保留未使用的参数、导出、配置开关、占位 TODO、注释掉的代码或为“将来”预留的抽象；只用一次的逻辑不单独建文件或类。新增前先复用已有工具，例如 `text()`、`AppError`、`store.once()`、`store.transaction()`、`RequestBudget`、`BotService`。
- **注释**：只写代码表达不了的原因，例如不变量、恢复与幂等的理由、协议约束；不复述代码。删除或改动代码时同步删除失效的注释与文档。
- **存储读取**：按 Bot、状态或父任务取记录用 `listWhere`，按 id 前缀用 `listByIdPrefix`，不要读出整类记录再在代码里过滤；`pnpm check` 的 `no-list-filter` 规则检查新增代码。
- **工具 schema 上限**：模型工具参数的长度、数量上限（maxLength / maximum / maxItems）引用守卫导出的常量（例如 `INSTRUCTION_LIMITS`），不另写数字；`no-literal-limit` 规则检查 `src/tools`、`src/runtime`、`src/connectors`。
- **数值与配置**：超时、上限、并发、重试次数用命名常量或持久设置表示，数值与文档一致。用户可调的值进入设置并有校验范围。
- **依赖**：新增 npm 依赖时，在提交正文写明必要性、考虑过的替代方案和影响；锁定精确版本，并更新 `pnpm-lock.yaml`。
- **范围**：一个提交只做一件事。不顺手重构、改名、改格式，不修改模型或预算设置；发现的无关问题记入 ROADMAP 或另起任务。

## 测试标准

- 行为变化先写失败测试；缺陷修复先用测试复现。断言用户可观察的行为或持久状态，不断言私有实现细节。
- 不 mock 被测对象本身。模型使用 Faux provider；时间通过注入的 `now` 控制；等待状态用 `waitForTask` 等现有等待，不用固定 sleep 猜时序。
- 每个测试使用独立的 `mkdtemp` 目录，并在 `afterEach` 关闭应用、清理目录。不提交 `.only` / `.skip`。测试名写清场景与预期结果。
- 恢复相关改动在关键边界用 worker 进程 + SIGKILL 演练（参考 `scripts/recovery-worker.ts`）；只做进程内 close/reopen 不算强杀证据。
- 界面结构用静态渲染测试断言入口清单（唯一入口、名称一致、单一面板，见 `tests/navigation.test.ts`）；布局与观感用隔离宿主的截图。单元测试通过不代表界面没有重复或不协调。

## 提交前检查

每次提交前逐项确认，任何一项不满足就不提交：

1. `pnpm check` 通过（代码规则、typecheck、test、build、desktop:build）；分支上的多次提交用 `pnpm check --base <起点>` 检查全部改动。行长检查覆盖 TS、TSX、MTS、JS、MJS 和 CSS 的新增与修改行。UI 的 E2E、审图及适用的独审另按第 5、6 项验收。仅改文档的提交可只检查内容、链接与 diff。Web 新增设置动作使用 `SettingsButton`。增量检查拦截原生按钮上直接使用 `settings-button` 类，以及设置行、助手详情行里重复写入已有字体变量的像素字号。规则实现见 `scripts/check-rules.ts`，新增或放宽规则需同步本节与其测试。
2. 逐行阅读 `git diff --staged`：没有调试输出、注释掉的代码、无关文件、凭据或私有数据，也没有超出任务范围的改动。
3. 行为变化在 `docs/operations/` 记录专项验收。排期或能力状态变化更新 ROADMAP，界面合同变化更新 Design，运行、配置或发布步骤变化更新 runbook。共享文档及目录索引由本轮指定的负责人随对应变更更新。实施计划放在 `docs/plans/`；新的 `outputs/` 证据必须同时加入 `.gitignore` 白名单。
4. 提交信息使用 Conventional Commits：`<type>(<scope>): <summary>`。
   - type 取 `feat`、`fix`、`perf`、`refactor`、`test`、`docs`、`style`、`chore` 之一。
   - scope 取本次改动的实际目录或领域名，例如 `storage`、`runtime`、`api`、`web`、`desktop` 或 `tools`；只改文档的提交可省略 scope（如 `docs: ...`）。
   - summary 用英文祈使句，不超过 72 字符。
   - 正文说明为什么改、兼容性影响和已运行的验证命令。修改数据结构的提交，正文必须写明迁移、备份与回滚方式。
5. 修改运行时、存储、预算、权限或 HTTP 接口的提交，合入前另做一次独立的只读审阅（另一个代理或人工），审阅结论写入交付说明。
6. 界面改动：`scripts/e2e/e2e-ia.mjs` 与 `scripts/e2e/e2e-sweep.mjs` 在隔离宿主上通过（运行方式见 `scripts/e2e/README.md`），1280 / 1920 / 375 三个宽度的截图经本人看过并把「界面改动」的三个问题答案写入验收记录；入口清单、Design.md 与代码一致。

## 并行协作与交付

### 派工与隔离

- 协调者先查 `git status --short --branch` 和 `git worktree list`。派工时写清目标、基线 SHA、依赖的接口版本、负责人、可写路径、验收场景和用户授权的交付终点。开发代理按独立任务分工，产品内专业 Bot 的交办上限只适用于产品运行时。
- 多名代理同时写代码时，每位写入者从约定的 SHA 使用独立分支和 Git 工作树，例如 `git worktree add -b <任务分支> <独立目录> <基线SHA>`。新树只包含该提交里的内容。依赖他人未提交改动时，先让原负责人提供可复用的基线，期间继续独立工作。保留原工作区、暂存区和未跟踪文件。
- 每个共享文件同一时间只有一位写入者。contracts、runtime、bootstrap、API 接线默认由协调者集成；ROADMAP、Design、runbook、索引及证据白名单按本轮改动指定负责人。子代理负责分配路径及专项验收。需要改共享接口时，先由负责人更新合同并告知依赖方新的基线，再继续接线。
- 每个测试宿主使用独立临时数据目录。并行 E2E 用 [现有 runner](scripts/e2e/README.md)，为各工作树分配不同且空闲的 `DAILYBOT_E2E_PORT`；手工联调另分配前后端端口和 `DAILYBOT_DATA_DIR`。各自在本树构建，只停止自己启动的服务。真实模型与预算沿用已授权范围。

### 验收与集成

- 子代理交付基线、实际改动或提交 SHA、验证命令、结果和未验证项。提交前遵循上节门禁，显式按路径暂存并阅读暂存 diff，不使用无差别 `git add -A`。
- 协调者在独立集成工作树组合本轮改动，确认 diff 只含约定范围。代码变更用 `pnpm check --base <本轮基线SHA>` 核对整个组合。检查读取当前工作树及未跟踪源码，运行期间保持输入稳定；处理冲突或补改后在最终版本复验。纯文档变更沿用文档检查。
- UI 在最终组合上运行 IA、sweep，核对三宽截图。按上节范围安排独立只读审阅，记录受审版本、结论和遗留问题。并行审计固定源码 SHA 和路径归属，工作副本另记未提交差异。缺少覆盖率不能证明代码无用，沙箱 `EPERM` 单列为验证限制；保护性 fallback 和运维兼容路径的删改须先人工复核。

### 交付与发布

- 按用户授权止于工作副本、提交、推送、合并、本机安装或公开发行。子代理交回成果，由协调者统一集成；只有本轮获授权的发布负责人执行安装或发行。同一迭代只安排一人发布。未经授权不得 force push、amend 或重置。
- 发布负责人按 [runbook 发布步骤](docs/operations/runbook.md#发布) 核对干净的 `main`、已推送的 SHA 及目标。开发期授权本机安装时使用 `pnpm release --local`，它会停用当前服务并替换本机客户端。授权公开发行时使用 `pnpm release`。合并或推送本身不触发发布。
- 源码远端 `lighters/Dailybot` 保持私有，推送后核对实际可见性和提交 SHA。已批准的公开发行仓库 `lighters/Dailybot-Releases` 仅分发安装包与更新元数据。交付说明列出实际到达的阶段、验证方式与限制，生产验收需有实际业务结果。
