# Weather Tool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every tool-capable task a read-only `weather_forecast` tool backed by Open-Meteo. Then “明天上海天气怎么样” gets a sourced answer, with no Key and no change to `web` defaults or model routing.

**Architecture:** There are three layers, following the existing `web_*` pattern. A connector (`src/connectors/weather.ts`) talks to Open-Meteo and normalizes the response. A capability (`src/capabilities/weather.ts`) checks the run, enforces the per-run cap and records `capability_calls`. A Pi tool (`src/tools/weather-tool.ts`) is registered in `PiAdapter` and allowed for every origin that already has tools. A model instruction constant tells the bot to ask for the city when none is given.

**Tech Stack:** TypeScript, Node 24 global `fetch`, Pi Durable `defineTool`, Pi AI `Type`, vitest, Faux providers via `AppOptions.testProviders`.

**Spec:** [docs/design/2026-10-19-weather-tool-design.md](../design/2026-10-19-weather-tool-design.md)

## Global Constraints

- Worktree `/Users/example/Dev/Dailybot-weather`, branch `feat/weather-tool`. Never touch port 4317, the live service, or `~/Library/Application Support/Dailybot/personal`.
- Do not change `src/models/routing/*`, the default bot capabilities, or the model/budget settings.
- New code: one statement per line, lines ≤ 140 chars. No `any`, no `as unknown as`, no `@ts-ignore`. Validate boundary input explicitly.
- Constants: `WEATHER_TIMEOUT_MS = 8000`, `WEATHER_CALLS_PER_RUN = 4`, `WEATHER_DEFAULT_DAYS = 3`, `WEATHER_MAX_DAYS = 7`, `WEATHER_LOCATION_MAX = 60`.
- User-visible error copy (exact): `找不到地点：${location}`, `天气服务暂时不可用`, `本次任务的天气查询次数已用完`.
- Source object (exact): `{ name: 'Open-Meteo', url: 'https://open-meteo.com/' }`.
- Tests use `mkdtemp` + `afterEach` cleanup, inject `fetch`, and never hit the network. No `.only` / `.skip`.
- Commits: Conventional Commits with scope `connectors` / `capabilities` / `runtime`. Body says why and which commands ran. Ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Stage explicit paths only.

## Review Focus

1. **Ambiguous or English place names** ("Springfield", "Shanghai", "浦东"): take the first geocoding hit and return its `admin1`/`country`, so the answer names the place it actually resolved. Test: Task 1 `returns admin1 and country of the first match`.
2. **Open-Meteo returns 200 with an unexpected body** (missing `daily`, or arrays of different lengths): must become `天气服务暂时不可用`, not a crash and not a partial forecast. Test: Task 1 `rejects mismatched daily arrays`.
3. **The model passes `days` as 0, 10, 2.5 or a string**: clamp the integer into 1–7 and reject non-numbers, using the default when absent. Test: Task 2 `normalizes days`.
4. **A task cancelled while the HTTP request is in flight**: the abort signal stops the fetch, and the call row ends `failed`, never stuck at `started`. Test: Task 2 `marks call failed when aborted`.
5. **Retrying a reply after a weather answer**: the `reply` origin gets no tools, so the retry never calls weather again. Test: Task 3 `reply and summary tasks do not get weather_forecast`.

---

### Task 1: Open-Meteo connector

**Files:**
- Create: `src/connectors/weather.ts`
- Test: `tests/weather-connector.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const WEATHER_TIMEOUT_MS = 8000;
  export const WEATHER_SOURCE = { name: 'Open-Meteo', url: 'https://open-meteo.com/' } as const;
  export interface WeatherDay {
    date: string; weather: string; weatherCode: number;
    tempMaxC: number; tempMinC: number;
    precipitationProbabilityMax?: number; windSpeedMaxKmh?: number;
  }
  export interface WeatherReport {
    place: { name: string; admin1?: string; country?: string; latitude: number; longitude: number; timezone: string };
    days: WeatherDay[];
    source: typeof WEATHER_SOURCE;
  }
  export class WeatherError extends Error {} // message is the exact user-visible copy
  export type WeatherFetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  export function describeWeatherCode(code: number): string;
  export async function fetchWeather(
    input: { location: string; days: number },
    options: { fetch?: WeatherFetch; signal?: AbortSignal }
  ): Promise<WeatherReport>;
  ```

- [ ] **Step 1: Write failing tests** in `tests/weather-connector.test.ts`, using a fake `fetch` that routes on hostname and returns `new Response(JSON.stringify(body))`:
  - `returns admin1 and country of the first match`: geocode body `{ results: [{ name: '上海', admin1: '上海市', country: '中国', latitude: 31.22, longitude: 121.46, timezone: 'Asia/Shanghai' }] }` plus a 2-day forecast. Expect `place` to equal those fields, `days.length === 2`, `days[1]` to equal `{ date: '2026-10-20', weather: '小雨', weatherCode: 61, tempMaxC: 29.9, tempMinC: 21.6, precipitationProbabilityMax: 84, windSpeedMaxKmh: 18 }`, and `source` to equal `WEATHER_SOURCE`. Also assert that the geocode URL had `name=%E4%B8%8A%E6%B5%B7&count=1&language=zh`, and that the forecast URL had `forecast_days=2`, `timezone=auto` and `latitude=31.22`.
  - `throws 找不到地点 when geocoding has no results`: body `{}` → rejects with `WeatherError` whose message is `找不到地点：火星城`.
  - `rejects mismatched daily arrays`: `time` has 2 entries and `temperature_2m_max` has 1 → `天气服务暂时不可用`.
  - `maps non-2xx and network errors to 天气服务暂时不可用`: a 500 response, and `fetch` throwing `TypeError`.
  - `aborts when the caller signal aborts`: the fake `fetch` waits on `init.signal`. Abort the controller, then expect a rejection with `天气服务暂时不可用`.
  - `describeWeatherCode maps WMO codes`: `0→'晴'`, `2→'多云'`, `3→'阴'`, `45→'雾'`, `61→'小雨'`, `63→'中雨'`, `65→'大雨'`, `80→'阵雨'`, `95→'雷阵雨'`, `71→'小雪'`, `999→'未知天气'`.

- [ ] **Step 2: Run** `pnpm vitest run tests/weather-connector.test.ts`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement** `src/connectors/weather.ts`.
  - Endpoints: `https://geocoding-api.open-meteo.com/v1/search` and `https://api.open-meteo.com/v1/forecast`, built with `URLSearchParams`. Daily fields: `weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max`.
  - Combine the caller's signal with the timeout through `AbortSignal.any([signal, AbortSignal.timeout(WEATHER_TIMEOUT_MS)])`.
  - Use a full WMO table: 0 晴; 1 少云; 2 多云; 3 阴; 45/48 雾; 51/53/55 毛毛雨; 56/57 冻毛毛雨; 61 小雨; 63 中雨; 65 大雨; 66/67 冻雨; 71 小雪; 73 中雪; 75 大雪; 77 雪粒; 80/81 阵雨; 82 强阵雨; 85/86 阵雪; 95 雷阵雨; 96/99 雷阵雨伴冰雹.
  - Narrow the response with explicit `typeof` checks. Any failure other than "no geocode result" throws `new WeatherError('天气服务暂时不可用')`. Catch at this boundary only.

- [ ] **Step 4: Run** `pnpm vitest run tests/weather-connector.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(connectors): add Open-Meteo weather client`

### Task 2: Weather capability (run checks, cap, call ledger)

**Files:**
- Create: `src/capabilities/weather.ts`
- Test: `tests/weather-capability.test.ts`

**Interfaces:**
- Consumes: `fetchWeather`, `WeatherError`, `WeatherFetch`, `WeatherReport` from Task 1, and `unavailable()` from `src/evidence/service.ts`.
- Produces:
  ```ts
  export const WEATHER_CALLS_PER_RUN = 4;
  export class WeatherCapability {
    constructor(store: ProductStore, tasks: TaskService, fetch?: WeatherFetch);
    forecast(args: unknown, runId: string, signal?: AbortSignal): Promise<WeatherReport>;
  }
  ```
  `forecast` throws `unavailable()` for an unknown, cancelled or cancellation-pending run, or a non-object `args`. It throws `WeatherError` for invalid `location`, a reached cap, or connector failures.

- [ ] **Step 1: Write failing tests.** Set up `ProductStore` / `BotService` / `TaskService` the way `tests/web-search.test.ts` does. Create the task with `tasks.send(...)`.
  - `returns a report and records a succeeded call`: the row in `capability_calls` for `run_id` has `name = 'weather.forecast'` and `status = 'succeeded'`.
  - `normalizes days`: the fake fetch captures `forecast_days`. Inputs `{days: 0}`→1, `{days: 10}`→7, `{days: 2.5}`→2, `{}`→3. `{days: '3'}` rejects with `天气服务暂时不可用` and the row is `failed`. Use 4 runs, or reset between them, so the cap doesn't interfere.
  - `rejects empty or overlong location`: `'  '` and `'x'.repeat(61)` both reject with `WeatherError`, and no fetch happens.
  - `enforces 4 calls per run`: the 5th call rejects with `本次任务的天气查询次数已用完`, and fetch is called exactly 4×2 times.
  - `is unavailable for a cancelled run`: `tasks.cancel(...)`, or patch `status: 'cancelled'`, then expect a rejection and no fetch.
  - `marks call failed when aborted`: abort mid-fetch, and the row ends `failed`.

- [ ] **Step 2: Run** `pnpm vitest run tests/weather-capability.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.** Check the run, then count `capability_calls` rows where `run_id = ? AND name = 'weather.forecast'`. Insert a `started` row, call `fetchWeather`, then update the row to `succeeded` or `failed` in a `finally`-style path, so no row stays `started`. Invalid `days` (not a finite number) counts as a failed call with `天气服务暂时不可用`. Clamp finite values with `Math.trunc`.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(capabilities): gate weather lookups per run`

### Task 3: Tool registration, filtering, instructions, step label

**Files:**
- Create: `src/tools/weather-tool.ts`
- Modify: `src/runtime/pi-adapter.ts` (the `PiAdapter.open` signature and toolSet near line 493; the tool filter near line 550), `src/app/bootstrap.ts` (`AppOptions.weatherFetch`, construct `WeatherCapability`, pass it to `PiAdapter.open`), `src/runtime/instructions.ts` (`WEATHER_INSTRUCTION` in both the delegation branch and the main branch), `src/runtime/step-projection.ts` (`weather_forecast: '查询天气'`)
- Test: `tests/weather-tool.test.ts`

**Interfaces:**
- Consumes: `WeatherCapability` from Task 2.
- Produces: `createWeatherTool(options: { weather: WeatherCapability }): ToolRegistration`. The tool name is `weather_forecast`, with `replay: 'safe'` and parameters `location: Type.String({ minLength: 1, maxLength: 60 })` and `days: Type.Optional(Type.Integer({ minimum: 1, maximum: 7 }))`. It returns `{ content: [{ type: 'text', text: JSON.stringify(report) }] }`. On error it returns `JSON.stringify({ error: err instanceof WeatherError ? err.message : '天气服务暂时不可用' })`. Also produces `AppOptions.weatherFetch?: WeatherFetch`.
- `WEATHER_INSTRUCTION` (exact): `可用 weather_forecast 查询天气：地名取自本轮用户消息或已确认的记忆；都没有时先问用户“你想查哪个城市的天气？”，不要猜测。回答写明工具返回的地点、日期、天气、最高/最低气温和降水概率，句末附来源链接 [Open-Meteo](https://open-meteo.com/)。工具返回 error 时如实说明，不要凭记忆编造天气。`

- [ ] **Step 1: Write failing tests.** Use the `tests/model-fallback.test.ts` harness: a `fauxProvider({ provider: 'fake-w', models: [...] })` handle passed as `testProviders`, plus `weatherFetch` set to the Task 1 fake.
  - `main assistant answers weather with a recorded step`: append `fauxAssistantMessage(fauxToolCall('weather_forecast', { location: '上海', days: 2 }, { id: 'w1' }), { stopReason: 'toolUse' })`, then a factory that asserts the last tool result text contains `"name":"上海"` and replies `上海明天小雨`. Send `明天上海天气怎么样` to the main bot and wait. Expect `status === 'succeeded'`, `response` contains `上海明天小雨`, and `tasks.steps(taskId)` has one step `{ toolName: 'weather_forecast', label: '查询天气', status: 'succeeded' }`.
  - `instructions include the weather rule for main and specialist bots`: capture `context.systemPrompt` in the response factory, and expect it to contain `你想查哪个城市的天气？` for a main-bot task and for a task on a newly created non-main bot.
  - `reply and summary tasks do not get weather_forecast`: the factory captures `context.tools?.map(t => t.name)`. For a chat task the list contains `weather_forecast`. Then reproduce the setup from `tests/reply-retry.test.ts`: a saved routine action whose reply failed, followed by `app.tasks.retryReply(sourceTaskId, requestId)`. The tool list captured for the `origin: 'reply'` task must be empty.
  - `tool error is returned as readable text`: the fake geocode returns `{}`. The tool result text equals `{"error":"找不到地点：火星城"}` and the step status is `succeeded`, because the tool returned a result rather than throwing.

- [ ] **Step 2: Run** `pnpm vitest run tests/weather-tool.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.** In the filter, add `if (t.name === 'weather_forecast') return true;` before `return !live`. Reply and summary tasks already get `[]` earlier. In the instructions, push `WEATHER_INSTRUCTION` unconditionally in both branches, right before the `web` block, and also when `!live`, since the Faux step test uses scripted calls. Add `runIdFor` usage the same way `web-tools.ts` does.

- [ ] **Step 4: Run** `pnpm vitest run tests/weather-tool.test.ts tests/task-steps.test.ts tests/web-search.test.ts`. Expected: PASS. Existing step tests still see exactly their own single step.

- [ ] **Step 5: Run** `pnpm check`. Expected: rules, typecheck, all tests and build pass. If an existing test asserts the exact system prompt or tool list, update its expectation to include the weather entry and note it in the commit body.

- [ ] **Step 6: Commit** `feat(runtime): expose weather_forecast to tool-capable tasks`

### Task 4: Real-model acceptance and docs

**Files:**
- Create: `docs/operations/weather-tool-acceptance.md`, `changes/2026-10-19-weather.html` (follow the newest page in `changes/` and add it to `changes/index.html`)
- Modify: `ROADMAP.md` (capability table: a new row "天气查询 | 已验证（真实模型）" with a link to the acceptance doc; under 后续, add the search-provider and command-execution follow-ups), `docs/operations/runbook.md` (a short "天气查询" note: Open-Meteo, no Key, overseas service and proxy caveat), `docs/operations/lessons-learned.md`, and the design doc status → `已实施`.

- [ ] **Step 1: Start the dev host.** `DAILYBOT_DATA_DIR=$(mktemp -d) PORT=4318 pnpm dev` runs in the background, from the worktree. Connect MiniMax through the Settings panel, using a key the user supplies or approves copying. No other model settings change.
- [ ] **Step 2: Ask the main bot** `明天上海天气怎么样`. Expected: the reply names 上海, the date, conditions, temperatures and rain probability, and links Open-Meteo. Work records show `查询天气` succeeded.
- [ ] **Step 3: Ask** `明天天气怎么样` in a fresh exchange. Expected: the bot asks which city, and there is no weather step. Stop condition: at most 4 model requests in total, and no retries on failure. Record the actual results, including failures.
- [ ] **Step 4: Stop the dev host** and delete the temp dir.
- [ ] **Step 5: Write the docs listed above.** Record the model id, request count, and the screenshot path if one was taken (no private chat content beyond these prompts).
- [ ] **Step 6: Commit** `docs: record weather tool acceptance`
