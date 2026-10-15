# M1 真实工作底座验收记录

日期：2026-10-15 · 阶段：M1 · 基线：`f0d952b` / `d307ab4` / `d4a8ee3` / `447abeb`。

本文档记录 M1（真实工作底座）各项能力验收证据。

---

## 性能基准验收（R1-01 · Task 3）

### 验收目标
在 10,000 任务 / 100,000 消息合成数据目录下，验证索引化后的空闲 CPU 与热路径接口延迟：
- `tickP95Ms < 5`
- `chatP95Ms < 50`
- `idleCpuPercent < 2`

### 测试环境
- **操作系统**: macOS (Darwin arm64)
- **Node.js**: v26.11.1
- **TypeScript**: 5.9.3
- **SQLite**: node:sqlite (WAL 模式)
- **命令**: `pnpm exec tsx scripts/store-bench.ts <emptyDir> --tasks 10000 --messages 100000`

### 测试结果
```json
{
  "seedMs": 3032,
  "tickP95Ms": 0.47,
  "chatP95Ms": 4.07,
  "statusP95Ms": 0.14,
  "idleCpuPercent": 0.51
}
```

### 指标分析
1. **调度器轮询延迟 (`tickP95Ms = 0.47ms`)**: 远优于 5ms 阈值。通过 `records_kind_status` 索引精确过滤活跃任务（`queued` / `running`），彻底消除了原 75ms 定时器对全量任务的扫描。
2. **聊天分页延迟 (`chatP95Ms = 4.07ms`)**: 远优于 50ms 阈值。通过倒序限制结合反转，只抓取最近 200 条消息及关联任务，避免了随着消息增长而增加全量序列化开销。
3. **空闲 CPU 占用 (`idleCpuPercent = 0.51%`)**: 远优于 2% 阈值。在 10,000 任务与 100,000 消息的规模下，单宿主空闲调度 CPU 占用保持在 0.5% 左右，满足长期常驻运行的基础要求。

---

## 存储索引化与数据库迁移演练（R1-01 · Task 1, 2）

### 演练目标
验证从旧版存储（`user_version = 1`，未加索引与生成列）平滑升级到新版本存储的过程：
- 启动前自动在 `<dataDir>/backups/` 下生成时间戳备份文件。
- 事务性执行结构升级（生成列 `bot_id`, `status`, `parent_task_id`, `updated_at` 与复合索引）。
- 历史记录完整保留，无数据丢失。
- 迁移期间若发生 SIGKILL 异常终止，自动回滚至原文件，保证数据完整性。

### 演练证据
- **演练测试**: `tests/store-migration.test.ts`（5 项迁移专项测试，包含多进程 SIGKILL 强杀演练）。
- **实测结果**:
  - 生成备份文件形如 `backups/product-v1-20261015203234.sqlite`。
  - 数据目录读写与任务查询正常，历史 V1 数据无损迁移。
  - 升级后 `PRAGMA user_version = 5`。
  - 强杀子进程测试断言备份文件存在且数据库未损坏。

---

## 只读工作工具与能力网关（R1-04 · Task 4, 5, 6, 7, 8）

### 验收目标
建立严格受限的只读工作工具与能力网关，杜绝工具越权与内网攻击风险：
1. **资料只读工具**: 提供 `library_search` 与 `library_read`，支持按版本返回切片与引用，替代全量文本硬编码注入。
2. **安全网页抓取 (`web_fetch`)**:
   - 严格进行 SSRF 防御：阻止访问私有 IPv4 网段（`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`）及 IPv6 本地/私有地址（`::1`, `fc00::/7`, `fe80::/10`）。
   - 禁止内部主机名（`localhost` 及 `.local`）。
   - 重定向后再次执行 IP 校验，防止重定向逃逸。
   - 抓取内容持久化为带 URL、哈希和读取时间的 `Evidence`，最大单页字符限制为 300,000 字符。
3. **网页搜索工具 (`web_search`)**:
   - 支持可插拔搜索连接器（`SearchProvider`），内置 `faux` 模式，并预留 SerpApi / Bing 适配器。
   - 提供方未配置时工具自动屏蔽，绝不向模型提供伪造网络能力的执行按钮。
4. **能力网关 (`BotCapabilityService`)**:
   - 按 Bot 进行能力鉴权；仅当 Bot 被显式授予 `web: true` 时，模型工具集才开放 `web_fetch` 与 `web_search`。
   - Details 面板提供持久化能力开关。

### 测试证据
- `tests/web-fetch.test.ts`: 7 项测试全部通过（私有 IP 拦截、域名解析校验、重定向防御、字符截断与证据持久化）。
- `tests/library-tools.test.ts`: 6 项测试全部通过（关键词命中、按块读取、版本引用与权限隔离）。
- `tests/bot-capabilities.test.ts`: 6 项测试全部通过（无权限拦截、持久化授权与路由更新）。

---

## 意图识别安全守卫与渐进式审批提案（R1-03 · Task 9, 10, 11, 12, 13）

### 验收目标
将副作用工具（`create_bot`、`manage_routine`、`delegate_to_bot`）由“正则硬编码开放”升级为“确定性动作守卫 + 渐进式审批提案”：
1. **意图三态判定 (`decideAction`)**:
   - `execute`: 明确的确定性执行指令（逐字引用本轮消息，动宾完整）。
   - `propose`: 存在模糊性、同义改写或潜在歧义的意图，触发生成用户审批提案卡片。
   - `reject`: 包含讨论、提问、否定（“不要创建”、“别交办”）、引用（“如上所述”）的指令，彻底阻断工具执行。
2. **渐进式审批卡片 (`ProposalService` / `ProposalCard`)**:
   - 高风险意图生成结构化提案记录（`ProposalRecord`），并在前端聊天流中呈现审批卡片。
   - 包含操作摘要与“确认执行”、“放弃”按钮；未经用户显式确认前绝不静默落盘。
3. **意图评测集与评测脚本 (`scripts/intent-eval.ts`)**:
   - 基于 `tests/fixtures/intent-cases.json` 覆盖 60 项标准案例（中英文指令、否定句式、口语化表达）。
   - 统计判定结果，验证 0 误执行与 0 漏判。

### 评测结果（`scripts/intent-eval.ts`）
```json
{
  "live": false,
  "intentSummary": {
    "total": 60,
    "executed": 16,
    "proposed": 17,
    "rejected": 27,
    "falsePositives": 0,
    "falseNegatives": 0,
    "mismatches": 0,
    "errorRate": "0.00%"
  },
  "e2eSampleSummary": {
    "sampled": 5,
    "succeeded": 5,
    "failed": 0
  }
}
```
- **误执行 (False Positives)**: 0 项（讨论、否定与引用无一误触真实执行）。
- **漏判 (False Negatives)**: 0 项（明确指令全部被正确识别与分派）。
- **误报率**: 0.00%。

---

## 并发调度与事件驱动等待（R1-06 · Task 14, 15）

### 验收目标
1. **全局并发信号量 (`RequestBudget.acquire`)**:
   - 支持通过运行时设置动态配置 `maxConcurrentRequests`（1~8，默认 2），持久化于 `settings` 表。
   - 支持交互优先级调度：`chat` 交互优先，`routine` / `summary` 后台降级队列。
2. **事件驱动等待 (`waitForSettled`)**:
   - 彻底废除 50ms 固定 `sleep` 轮询等待子任务完成的方式。
   - 基于 Node `EventTarget` 实现单调事件通知与响应，任务完成后 20ms 内即刻返回，大幅降低端到端交接耗时与 CPU 开销。

### 测试证据
- `tests/concurrency.test.ts`: 5 项并发测试全部通过（多任务并发限流、优先级抢占、`waitForSettled` 毫秒级响应、取消信号中断）。
- `tests/budget-settings.test.ts`: 7 项设置与持久化测试全部通过。

---

## Pi 历史压缩（Compaction）与滚动摘要评估（R1-05 · Task 16）

### 评估背景
针对超长上下文管理，评估了 Pi Durable 框架自带的 Compaction 机制与产品层滚动摘要（Rolling Summary）方案。

### 评估结论
1. **Compaction 兼容性风险**:
   - Pi Durable 的底层压缩机制会改写或折叠会话历史 Entry，这与 Dailybot 当前依赖的 `RunResult`、精确步长投影（`projectSteps`）以及故障重放幂等性存在不兼容风险。
   - 强行开启 Pi compaction 会破坏基于固定事件流和会话重放的确定性核对。
2. **决策结果**:
   - **本任务不开启 Pi compaction**。
   - 采用产品层解耦的滚动摘要（`SummaryService`）方案：由产品层管理 `autoSummary` 开关（默认关闭，避免额外消耗模型调用预算），当未总结消息超过 40 条时，提交独立的 `origin: 'summary'` 后台任务提炼摘要。
   - 新任务通过 `summarySnapshot` 冻结当前摘要版本，并将上下文历史消息裁切为最近 10 条，且在系统提示词中注入显式免责声明（“摘要仅为对话回顾，事实以原文和资料为准”），确保事实以原文和资料为准。

---

## 流式回复文本与实时增量呈现（R1-02 · Task 17）

### 验收目标
解决任务执行中无文字反馈的体验痛点，实现增量流式文本向聊天的实时投影：
1. **内存增量维护**:
   - 监听 Pi Durable 的 `message_update` 事件流，累积当前轮次生成的部分文本。
   - 保持增量文本仅在内存维护，不落库、不写入永久消息表，规避中间截断状态污染数据。
2. **SSE 广播接口**:
   - `/api/events` 广播 `event: delta\ndata: {"taskId","text"}`。
   - `text` 字段携带该任务当前最新累积完整文本，天然抵抗网络乱序和丢包；客户端重连后自动以最新一帧补齐。
3. **前端平滑接管**:
   - 任务运行期间，在当前任务卡片中以 Markdown 实时渲染 assistant 正在输出的文本气泡，并显示“回复中…”。
   - 任务完成后，数据库持久化消息入库，前端清空内存 delta，持久化消息平滑无缝替换气泡，无任何闪烁。

### 测试证据
- `tests/streaming.test.ts`: 3 项增量流式测试全部通过（多 chunk 累积合并、HTTP SSE 实时广播、新连接即时回放最新帧）。

---

## 真实模型与离线 Faux 证据边界说明

根据 [AGENTS.md](AGENTS.md) 约定：
1. **环境与凭据边界**:
   - 当前开发与持续集成环境默认使用 Faux 模拟 Provider。
   - 真实模型接入（ChatGPT GPT-6.1 Sol / OAuth）需用户显式授权并配置每日请求预算；在缺少外部账号与凭据时，严格保持 Faux 离线开发与回归，不伪造真实模型调用证据。
2. **搜索能力边界**:
   - `web_search` 依赖用户配置 `DAILYBOT_SEARCH_PROVIDER` 与对应 API Key；当前离线环境使用 Faux 模拟检索，真实搜索引擎凭据未配置时，工具对模型不可见。

---

## M1 最终集成与质量基线（Task 18）

- **全量测试套件**: 49 个测试套件，449 项测试全部通过（耗时约 17 秒）。
- **恢复与强杀演练**: 4 项真实的进程 SIGKILL 强杀边界测试通过（`tests/recovery.e2e.test.ts`）。
- **代码规则规范**: `pnpm check --style-only` 全部通过，0 规则违背，行宽严格控制在 140 字符以内。
- **类型安全**: `tsc -p tsconfig.server.json` 与 `tsc -p web/tsconfig.json` 0 错误；严禁 `any` / `@ts-ignore`。
- **生产打包构建**: `pnpm build`（Vite + Rollup）编译成功，产物正常生成。
