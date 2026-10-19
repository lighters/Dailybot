# 天气查询工具设计（日常工具第一步）

日期：2026-10-19 · 状态：已实施（MiniMax 真实验收部分通过：上海明天预报通过，追问城市未做真实验证，见[验收记录](../operations/weather-tool-acceptance.md)） · 基线：`0617dc1` · 关联：[ROADMAP.md](../../ROADMAP.md) R1-04 / R1-10 / R2-07 / R5-00、[AGENTS.md](../../AGENTS.md)

## 1. 背景与目标

用户在桌面客户端问 Daily “明天天气怎么样”，Daily 回答“没有连接天气查询工具”；Grok Bot 与 Cue 都会直接给出带来源链接的预报。问题出在三处：

- 每个 Bot 的 `web` 能力默认关闭，Daily 默认连 `web_fetch` 也不能用。
- `web_search` 只在设置 `DAILYBOT_SEARCH_PROVIDER` 时出现，且只实现了 `faux`；桌面客户端的后台服务不传这个变量，所以发布版没有真实搜索。
- 任务只要开了 `web`，模型路由就会升到 strong 档（[policy.ts](../../src/models/routing/policy.ts)），默认打开 `web` 会抬高每次聊天的成本。

本次目标：用真实模型问“明天上海天气怎么样”时，Bot 直接给出带来源的预报；不需要用户配置任何 Key。

### 已确认的决定

| # | 决定 |
|---|---|
| 1 | 第一步只做天气。可配置的搜索服务（博查等）和命令执行另行设计，不在本次实现。 |
| 2 | 数据源使用 [Open-Meteo](https://open-meteo.com/)：免费、无需 Key，提供地名解析和逐日预报。 |
| 3 | 天气工具对所有可用工具的任务开放，不挂在 `web` 开关下。Bot 的 `web` 默认值与模型路由保持不变。 |

### 不在本次范围

- 可配置搜索服务及其密钥存储（依赖 R2-07 的钥匙串方案）。
- 命令行与安装软件（依赖 R5-00 执行环境评估，需要沙箱和逐条命令确认）。
- 用户位置或默认城市的设置；没有地名时由 Bot 询问。
- 工具调用计量进预算账本（R1-10），本次只有每次运行的调用上限。

## 2. 产品行为

- 工具名 `weather_forecast`，只读。参数只有 `location`（地名，必填，1–60 字）与 `days`（1–7，默认 3）。模型不能传入网址，因此没有 SSRF 面。
- 可用范围：使用真实模型的主助手聊天、专业 Bot 聊天、主助手交办的子任务和 Routine 任务。`reply`（回复重试）与 `summary` 任务没有工具；离线模拟任务也不开放（它会访问真实网络）。天气说明只在任务确实有这个工具时加入。
- 模型指令要求：
  - 地名取自本轮用户消息或已确认的记忆；都没有时先问“你想查哪个城市的天气？”，不猜测。
  - 回答写明解析到的地点（如“上海市，中国”）、日期、天气、最高/最低气温与降水概率，句末附来源链接。
  - 工具返回错误时如实说明，不凭模型知识编造预报。
- 失败时给出可读中文：找不到地点时返回“找不到地点：X”；网络或服务出错时返回“天气服务暂时不可用”；超过本次运行的调用上限时返回“本次任务的天气查询次数已用完”。不暴露栈、URL 参数或本机路径。

## 3. 组件

### 3.1 `src/connectors/weather.ts`：Open-Meteo 客户端

- `fetchWeather(input, options)`：先请求地名解析（`geocoding-api.open-meteo.com/v1/search`，`language=zh`，取第一条），再请求预报（`api.open-meteo.com/v1/forecast`，逐日字段：`weather_code`、`temperature_2m_max`、`temperature_2m_min`、`precipitation_probability_max`、`wind_speed_10m_max`，`timezone=auto`，`forecast_days=days`）。
- 返回：

  ```ts
  {
    place: { name, admin1?, country?, latitude, longitude, timezone },
    days: [{ label?, date, weather, weatherCode, tempMaxC, tempMinC, precipitationProbabilityMax?, windSpeedMaxKmh? }],
    source: { name: 'Open-Meteo', url: 'https://open-meteo.com/' }
  }
  ```

- 前三天带 `label`（今天/明天/后天）：Open-Meteo 的第一天是该地当天，模型自行推算“明天”会取错（真实验收中出现过）。
- WMO 天气代码在本模块映射为中文（晴、少云、多云、阴、雾、毛毛雨、小雨、中雨、大雨、阵雨、雷阵雨、小雪等），未知代码映射为“未知天气”。这样模型不需要自己解释代码。
- 响应用显式校验收窄：字段缺失或类型不对就按“服务不可用”处理。
- 可以注入 `fetch`（测试使用）；单次请求超时使用命名常量 `WEATHER_TIMEOUT_MS = 8000`，并与任务的 `AbortSignal` 合并。代理沿用 `configureNetwork()` 已设置的全局代理，不另做配置。

### 3.2 `src/capabilities/weather.ts`：能力校验

沿用 `WebCapability` 的模式：

- 运行必须存在，并且没有取消或待取消；不满足时返回 `unavailable()`。
- 每次运行调用上限使用常量 `WEATHER_CALLS_PER_RUN = 4`，计数来自 `capability_calls` 表（`name = 'weather.forecast'`）。
- 每次调用写入一行 `capability_calls`，状态从 `started` 更新为 `succeeded` 或 `failed`。表结构不变，因此不需要迁移。
- 参数在边界校验：`location` 去掉首尾空白后为 1–60 字；`days` 为 1–7 的整数，未传时取 3。

### 3.3 `src/tools/weather-tool.ts`：Pi 工具

- `defineTool({ name: 'weather_forecast', replay: 'safe', ... })`：读取天气是只读查询，重放不会产生副作用。返回 JSON 文本；错误同样以 `{ error }` 返回，与 `web_*` 工具保持一致。
- 在 `bootstrap.ts` 注册。`pi-adapter.ts` 的工具过滤对 `weather_forecast` 返回 `true`；`reply` 和 `summary` 任务已经整体没有工具，这一点不变。
- `instructions.ts` 增加命名常量 `WEATHER_INSTRUCTION`。主助手、专业 Bot 和交办子任务的指令里都加入这条。

### 3.4 界面

- 工作记录里如果有工具名到中文的映射，就给 `weather_forecast` 加上“查询天气”。没有映射时不新增界面。
- 不新增设置项，也不新增按钮。

## 4. 数据与兼容

- 不新增表或字段，也不改变已有数据结构；旧数据目录直接可用。
- 回滚：回退这次提交即可。`capability_calls` 中留下的 `weather.forecast` 行不影响其他功能。

## 5. 测试与验收

TDD，模型使用 Faux provider，测试不访问真实网络：

1. 连接器：地名命中与未命中；WMO 代码映射（含未知代码）；`days` 截断；HTTP 错误、响应格式不符和超时都转成“服务不可用”；取消信号能中止请求。
2. 能力：取消的运行返回不可用；达到调用上限后返回不可用；调用行按状态落库。
3. 运行时：Faux 脚本调用 `weather_forecast`，结果出现在任务步骤中；`reply` 和 `summary` 任务拿不到这个工具；主助手和专业 Bot 任务的指令包含天气说明。
4. `pnpm check` 通过。
5. 真实验收：在独立工作树中用 `pnpm dev`（4318 端口、临时数据目录）连接 MiniMax，问“明天上海天气怎么样”，得到带来源的回答；再问“明天天气怎么样”，Bot 先追问城市。最多 4 次模型请求，失败不重试；不动正在运行的 4317 服务和个人数据目录。结果写入 `docs/operations/` 验收记录。

已知限制：Open-Meteo 是境外服务。本机测试时可以访问（如果设置了系统代理，经由代理）；在没有代理的国内网络上可能失败，这时 Bot 会说“天气服务暂时不可用”，不会编造结果。

## 6. 后续（另起任务）

- **审阅暂缓的次要问题**：`days` 的 1–7 范围已由工具 schema 拒绝越界值，能力层的截断目前用不到；“今天/明天”按该地日期，与用户所在日期不同时（如在上海问纽约）依赖模型注明日期；“城市, 州”这类写法可能解析不到；崩溃重放时被中断的调用记录停在 `started`，并占用一次上限（与 `web_*` 相同）；Routine 中缺城市时无法追问；`web_*` 工具出错时步骤同样显示成功。

- **可配置搜索服务**：在应用内选择服务商并保存密钥（优先博查等国内可达的服务），密钥存储遵循 R2-07；完成后新闻、事实类问题可以带来源回答。
- **命令执行设计**：沙箱、逐条命令确认、执行记录与撤销，结论依赖 R5-00。完成之前，“帮我安装企微 CLI”仍然只能给出安装步骤。
