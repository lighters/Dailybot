# 免费模型网关迁移到 Cloudflare Workers（免费版）设计

日期：2026-10-21 · 状态：**草案，待 Owner 确认**；未实现、未部署、未调用真实 MiniMax · 关联：[内置免费模型设计](2026-10-19-built-in-free-model-design.md)、[实施计划](../plans/2026-10-20-built-in-free-model.md) Task 8、[运行说明](../operations/runbook.md#免费模型网关)

## 1. 目标与范围

把 `src/gateway/` 从“自建服务器上的 Node 进程（Fastify + `node:sqlite` + Caddy）”改为部署在 Cloudflare Workers 免费版上，省去服务器运维和月费。对外接口、错误码、额度语义和隐私承诺与[原设计](2026-10-19-built-in-free-model-design.md) 第 3.1 节保持一致，宿主和客户端不需要改代码，只换 `DAILYBOT_FREE_GATEWAY_URL`。

不在本次范围：改额度规则、换上游模型、公开注册、按 token 计费。

## 2. 免费版限额与本项目用量（2026-10-21 查阅官方文档）

| 项目 | 免费版限额 | 本项目估算（少于 20 人，每人每日 100 次） | 结论 |
|---|---|---|---|
| Worker 请求数 | 每日 10 万（UTC 零点重置） | 每次聊天 1 次，加上用量查询，每日最多约 3000 次 | 够用 |
| Worker CPU 时间 | 每次请求 10 ms，只计 JS 执行时间，不计等待上游的时间 | 解析并重写请求体（最大 2 MiB）、逐块扫描 SSE 统计 token | **主要风险**，见第 6 节 |
| 请求时长 | 客户端保持连接期间不限时（流式回复同样适用）；`waitUntil` 在断开后最多再运行 30 秒 | 流式回复持续数秒到几分钟 | 够用 |
| Durable Object（SQLite） | 免费版只提供 SQLite 存储；每日 10 万次请求、读 500 万行、写 10 万行、13000 GB·s，总存储 5 GB | 每次聊天 2 次调用（预留、结算），写入约 5 行 | 够用，**前提是计数不扫表**，见 4.2 节 |
| 请求体 | 账户级别 100 MB | 网关自己限制为 2 MiB | 够用 |

## 3. 架构

```
本机宿主 ──HTTPS──▶ Worker（gateway.<域名>，Cloudflare 边缘节点）
                      │  ① 鉴权 + 预留（DO RPC）
                      │  ② 转发上游，流式回传
                      │  ③ 结算（DO RPC，放在 waitUntil 中）
                      ├──▶ Durable Object "Ledger"（全局唯一实例，SQLite）
                      └──▶ api.minimaxi.com/anthropic（x-api-key 来自 Worker Secret）
```

- **Worker（无状态）**：处理 HTTP、校验请求体、改写 `model` / `max_tokens`、转发上游，并把上游的 SSE 原样传回客户端。等待上游的时间都花在 Worker 中，不花在 DO 中，所以不占 DO 的计费时长。
- **Durable Object `Ledger`（单实例）**：持有与现在相同的表（users / invites / devices / usage / settings），以及新增的计数表。DO 单线程串行执行，“预留”在一个 `transactionSync` 内完成，并发兑换和并发预留的原子性与现在的 `BEGIN IMMEDIATE` 等价。实例用 `idFromName('ledger')` 创建，并加 `locationHint: 'apac'`，使它落在亚太地区，靠近用户和 MiniMax。
- **密钥**：`MINIMAX_API_KEY` 和 `ADMIN_TOKEN` 都是 Worker Secret，由 Owner 在自己的电脑上运行 `wrangler secret put` 交互输入，不进入仓库、聊天、CI 或 `wrangler.jsonc`。上游地址仍是代码常量，不可配置。
- **域名**：只用自定义域名（Workers Custom Domain，自动签发证书）。关闭 `workers_dev` 和预览地址：`*.workers.dev` 在中国大陆基本无法访问，关闭后也少一个暴露面。前提是域名的 DNS 托管在 Cloudflare（免费版即可）。

## 4. 代码改动

### 4.1 运行时中立的核心

`node:sqlite` 和 Fastify 都不能在 Workers 中运行。改为一份核心代码、两个很薄的适配层，避免出现两套网关：

- **`SqlPort`**：`run` / `get` / `all` / `transaction`，只有同步接口。DO 的 `ctx.storage.sql.exec` 和 `transactionSync` 是同步的，Node 测试中用 `DatabaseSync` 实现同一接口。`GatewayStore` 的 SQL 和事务逻辑基本不变，只把 `this.db.prepare(...)` 换成这个接口。
- **HTTP 处理器**：`handleGatewayRequest(request: Request, deps): Promise<Response>`，使用 Web 标准的 `Request` / `Response` / `ReadableStream`，替换 Fastify 路由。请求体按 2 MiB 上限边读边计数，超限返回 413。日志策略不变：只记录方法、路径、状态码和耗时。
- **哈希与随机数**：开启兼容标志 `nodejs_compat`，继续使用 `node:crypto` 的 `createHash` / `randomBytes` 同步接口，让 Store 保持同步。
- **重定向**：Workers 的 `fetch` 不支持 `redirect: 'error'`，构造请求时就会抛出 TypeError。改为 `redirect: 'manual'`，收到 3xx 时按 `upstream_error`（502）处理并计次。语义不变，上游 Key 仍不会发往其他主机。
- **客户端断开**：开启兼容标志 `enable_request_signal`，客户端断开时 `request.signal` 会触发。另外回传给客户端的流在被取消时（`cancel()`）也中止上游请求。两条路径都只结算一次（沿用现有的 `finished` 标记），结算的 RPC 放在 `ctx.waitUntil` 中，确保断开后仍能写入。

### 4.2 计数改为计数表（必须改）

现在 `reserve()` 每次都对 `usage` 执行 `count(*)`：全体当日、全体当月和用户当日各一次。在 DO 中这些扫描会按“读取行数”计费。全体当月的计数到月底会扫数万行，按每日 2000 次请求算，每天会读上亿行，远超免费版的每日 500 万行。

改为新增一张计数表 `counters(scope TEXT, window TEXT, n INTEGER, PRIMARY KEY(scope, window))`：

- `scope` 取 `global-day`、`global-month`、`user-day:<userId>` 之一。`window` 为上海日期 `2026-10-21` 或月份 `2026-10`，与现在的上海自然日、月窗口一致。
- 在 `reserve()` 的同一事务内先读三个计数、检查上限，然后插入一条 `usage` 记录，并把这三个计数各加 1。语义不变：失败和中断仍然计入，不退还次数。
- `usageOf` 和 `listUsers` 也改为读计数表。`usage` 明细照常保留，供审计以及核对宿主 `calls` 的记录数。
- 并发检查仍查询 `usage` 中该用户 `status = 'pending'` 的行，并为此新增索引 `(user_id, status)`，每次只读几行。

这些是新表，没有旧数据需要迁移：Workers 版从空库开始，原 Node 网关从未部署，没有生产数据。

### 4.3 遗留预留（替代启动时恢复）

DO 没有“进程启动”时机，`recoverInterrupted()` 无处调用。Worker 被驱逐、或结算 RPC 失败时，`pending` 记录会一直占着并发名额。改为租约：`reserve()` 在检查并发之前，先把该用户 `created_at` 早于 `PENDING_LEASE_MS`（定为 15 分钟，大于 8192 个输出 token 的最长生成时间）的 `pending` 记录标为 `interrupted`（仍然计次）。并发上限因此在最坏情况下会被一条遗留记录占用 15 分钟，规模小，可以接受。

### 4.4 管理命令改为经 HTTPS 调用

数据库现在在 DO 中，服务器上没有可以直接打开的 SQLite 文件。管理命令改为：

- Worker 增加 `/admin/*` 接口（invite / users / revoke-user / revoke-device / settings / set / pause / resume），必须带 `Authorization: Bearer <ADMIN_TOKEN>`，令牌用定长比较（`timingSafeEqual`）校验。缺少或错误时一律返回 404，不暴露接口的存在。
- `pnpm gateway:admin <命令>` 保持现在的子命令和中文输出，改为向 `GATEWAY_ADMIN_URL` 发请求，令牌从环境变量 `GATEWAY_ADMIN_TOKEN` 读取。Owner 把它放在本机一个权限为 600 的文件里，命令不在输出中打印令牌。
- 邀请码仍然只显示一次，只经过 HTTPS 返回给 Owner 的终端。

这改变了原设计“管理只在服务器本机进行、不开放 HTTP”的取舍。Workers 上没有“服务器本机”，替代方案是用 Cloudflare Access 保护 `/admin`（免费版支持 50 人）。Access 更安全，但多一套配置和服务令牌，所以首版只用 Bearer 令牌，遇到风险再加 Access。**此处需要 Owner 确认**。

### 4.5 删除的部分

`src/gateway/main.ts`（Node 入口）、Fastify 依赖的网关代码、runbook 中 systemd 和 Caddy 的部署说明，以及 SQLite 文件备份命令。只保留一种部署方式，不让两套网关并存（AGENTS.md：不写投机代码）。宿主侧代码不变。

### 4.6 依赖与配置

- 新增 devDependencies（锁定精确版本）：`wrangler` 用于本地 `wrangler dev`、类型生成和部署，没有替代方案；`@cloudflare/workers-types` 提供 `DurableObject`、`ExecutionContext` 的类型，也可以改用 `wrangler types` 生成的文件，二者选一。
- `src/gateway/wrangler.jsonc`：`main` 指向 Worker 入口，`compatibility_date` 固定，`compatibility_flags: ["nodejs_compat", "enable_request_signal"]`，DO 绑定和 `new_sqlite_classes` 迁移，`routes` 只有 `custom_domain: true` 的那一个域名，`workers_dev: false`，`preview_urls: false`。
- 可观测性：关闭 invocation logs（它会记录请求元数据），只用控制台的 Metrics 查看 CPU 时间和错误率。代码中不使用 `console.log` 输出请求或回复内容。
- 单独的 `tsconfig.gateway.json` 使用 Workers 类型，避免与 Node 类型冲突；`pnpm typecheck` 同时检查它。

## 5. 测试与验证

- **Node 单元测试**（vitest，沿用 `tests/gateway-*.test.ts` 的场景）：核心处理器配合 `DatabaseSync` 版的 `SqlPort` 和注入的假上游，覆盖现有全部用例，并新增以下用例：
  - 计数表与 `usage` 明细的条数一致；
  - 跨上海零点和月初重置；
  - 遗留 `pending` 超过租约后释放并发名额，且仍然计次；
  - 3xx 上游返回 502 并计次；
  - 取消回传流会中止上游并只结算一次；
  - `/admin/*` 无令牌或令牌错误时返回 404。
- **本地 workerd 冒烟**（`wrangler dev`，本地 DO，占位 Secret）：验证兑换、用量、401、管理接口和 DO 持久化（重启 `wrangler dev` 后数据仍在），不调用上游。workerd 下的真实流式转发留到真实验收的第一次请求时验证，这是本方案已知的测试缺口。
- `pnpm check` 通过。改动涉及 HTTP 接口、权限和存储，合入前需要另一个代理做只读审阅。

## 6. 风险与停止条件

1. **CPU 10 ms**：大请求体需要 `JSON.parse` 和 `JSON.stringify`，耗时可能接近上限（2 MiB 的 JSON 解析在 V8 中约几毫秒）。超限时 Cloudflare 直接返回错误 1102，这次请求已经计入额度。验收时在 Metrics 中记录 CPU 时间的 P50 和 P99。若 P99 超过 8 ms、或出现 1102，有三个选项：降低请求体上限、升级 Workers Paid（每月 5 美元，CPU 上限 30 秒）、退回香港服务器方案。三者由 Owner 选择。
2. **中国大陆访问质量**：Cloudflare 免费版在中国大陆没有节点，大陆请求会绕到境外节点（常见为美西或香港），可能出现额外延迟或丢包。Worker 再从境外访问 `api.minimaxi.com`，又跨一次境。验收时记录首字延迟。若明显劣于预期（例如 P50 首字延迟超过 5 秒），可以先试 Smart Placement，或退回香港服务器方案。
3. **MiniMax 对 Cloudflare 出口 IP 的态度**：未知。第一次真实请求就能确认，失败即停止。
4. **备份**：DO 的 SQLite 支持 30 天时间点恢复（PITR），但官方文档没有写明免费版是否可用，部署前需要在控制台确认。如果免费版没有 PITR，再增加 `gateway:admin export`，把数据导出到本机权限为 600 的文件。
5. **隐私说明**：请求会经过 Cloudflare（TLS 在 Cloudflare 终止）。原隐私文案说请求“经过 Dailybot 服务器转发给 MiniMax”，Cloudflare 属于托管方，文案是否补充这一点**由 Owner 确认**。

## 7. 部署步骤（每一步都需要 Owner 在聊天中明确授权）

1. Owner 把域名的 DNS 托管到 Cloudflare 免费版，在本机执行 `wrangler login`（OAuth 由 Owner 本人完成）。
2. `wrangler deploy`（配置文件为 `src/gateway/wrangler.jsonc`）。首次部署会创建 DO 和自定义域名。
3. Owner 运行 `wrangler secret put MINIMAX_API_KEY` 和 `wrangler secret put ADMIN_TOKEN`，交互输入值，不经过聊天。
4. 用 `curl https://gateway.<域名>/v1/usage` 确认返回 401，此时还没有请求到达 MiniMax。
5. 用 `pnpm gateway:admin set` 写入 Owner 确认的全体上限，再用 `gateway:admin invite Owner` 生成邀请码。
6. 宿主侧按 runbook，带上 `DAILYBOT_FREE_GATEWAY_URL=https://gateway.<域名>` 重新运行 `pnpm service install`，然后兑换邀请码。
7. 真实验收按 Task 8 Step 4：一台设备，最多 10 次真实请求，出现第一次非预期失败即停止。除原有的核对项外，还要记录 CPU 时间、DO 的读写行数和首字延迟。

## 8. 待 Owner 确认

1. 同意改用 Workers 免费版，以及第 6 节的停止条件和退路。
2. 管理接口首版只用 Bearer 令牌，暂不配置 Cloudflare Access。
3. 隐私说明是否补充“经 Cloudflare 托管”。
4. 用于网关的域名（DNS 需要托管到 Cloudflare）。
5. 部署所需的其他前置信息仍未提供：全体每日和每月请求上限、人民币月度上限，以及 Token Plan 的限额与条款确认。
