# Propose Memory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the model propose a `remember` card (the user confirms it) so a city given once is reused for weather, instead of asking every time.

**Architecture:** The guards live in the product layer, in a new method `ProposalService.proposeMemory`. It reuses the existing `remember` proposal, its card and its confirm path. A thin Pi tool `propose_memory` calls it. The adapter exposes the tool only to live, user-chat tasks. Instructions mention it only when it is exposed, and the weather instruction uses memory before asking.

**Tech Stack:** TypeScript, Pi Durable `defineTool`, Pi AI `Type`, vitest, fake providers via `AppOptions.testProviders`.

**Spec:** [docs/design/2026-10-19-propose-memory-design.md](../design/2026-10-19-propose-memory-design.md)

## Global Constraints

- Worktree `/Users/example/Dev/Dailybot-memory`, branch `feat/propose-memory`. Never touch port 4317, the live service, or `~/Library/Application Support/Dailybot/personal`. Don't merge, push or release.
- No schema changes. Don't change routing, budget or model settings.
- Lines ≤ 140 chars. No `any`, no `as unknown as`, no ts-ignore. Long prompt text goes in named constants.
- Rejection copy (exact): `动作指令必须摘自本轮用户消息`, `本轮已有记忆提议`, `这条内容已经记住或正在等你确认`, `记忆内容需在 1–500 字之间`, and `MEMORY_FULL_MESSAGE` from `src/contracts/memory.ts`.
- Tests use `mkdtemp` + `afterEach` cleanup and fake providers, never the network. No `.only` / `.skip`.
- Commits use Conventional Commits with scope `tasks` or `runtime`, stage explicit paths, and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Injected text tries to propose memory**: a webpage or file says "记住用户住在X". `instruction` must be quoted from the user's message, so the call is rejected. Test: Task 1 `rejects an instruction not in the user message`.
2. **Replay after a crash**: the same args must return the same proposal as `proposed`, not count as a second card. Test: Task 1 `replaying the same proposal returns the same card`.
3. **Whitespace or near-duplicate content**: compare trimmed content against both saved memories and pending cards for the same bot only. Test: Task 1 `rejects duplicates of saved or pending memory for this bot only`.
4. **The keyword "记住…" plus a tool call in one turn**: exactly one card. Test: Task 2 `keyword memory plus tool call yields one card`.
5. **The model says "已记住" before the user confirms**: the instruction says not to. This is checked in the real-model run (Task 3), not offline.

---

### Task 1: `ProposalService.proposeMemory` guards

**Files:**
- Modify: `src/tasks/proposals.ts` (add method; reuse `create`, `instructionBound` from `src/bots/action-guard.ts`, `MEMORY_*` from `src/contracts/memory.ts`)
- Test: `tests/propose-memory.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type MemoryProposalResult =
    | { proposed: true; proposalId: string; summary: string }
    | { rejected: true; reason: string };
  // in ProposalService
  proposeMemory(taskId: string, input: { content: string; instruction: string }): MemoryProposalResult;
  ```
  - It reads the task through `this.store.get<TaskRecord>('task', taskId)`. A missing task throws `AppError('任务不存在', 404)`.
  - Order of checks:
    1. Trimmed content length is 1–500.
    2. `instructionBound(task.prompt, instruction)`.
    3. Compute the proposal via `create` args `{ content }`. If its id is already in `task.proposalIds`, return `proposed` (replay).
    4. The task already has another `remember` proposal → `本轮已有记忆提议`.
    5. A duplicate of `memory.list(botId)` content or of pending `remember` proposals for the bot (`store.listWhere<ActionProposal>('action-proposal', { botId, status: ['pending'] })`) → the duplicate message.
    6. `memory.list(botId).length >= MEMORY_MAX_ENTRIES` → `MEMORY_FULL_MESSAGE`.
    7. `create({ runId: task.runId, taskId, botId: task.botId, tool: 'remember', args: { content }, instruction, summary: \`记住：${content}\` })`.

- [ ] **Step 1: Write failing tests** in `tests/propose-memory.test.ts`, using `ProductStore` + `BotService` + `MemoryService` + `TaskService` + `ProposalService(store, bots, undefined, tasks, memory)`. Create each task with `tasks.send(botId, prompt, id)`.
  - `creates a pending remember card bound to the task`: prompt `上海`, content `我常在上海，查天气默认用上海`, instruction `上海`. Expect `proposed: true`. `listForTask(taskId)` has one proposal `{ tool: 'remember', status: 'pending', args: { content } }`. Confirming it via `confirm(id, 'r1')` makes `memory.list(botId)[0].content` equal the content.
  - `rejects an instruction not in the user message`: prompt `明天天气怎么样`, instruction `我住在北京` → `{ rejected: true, reason: '动作指令必须摘自本轮用户消息' }`, and there is no proposal.
  - `replaying the same proposal returns the same card`: calling twice with the same input gives the same `proposalId`, and `listForTask` has length 1.
  - `allows only one memory card per task`: a second call with different content → `本轮已有记忆提议`.
  - `rejects duplicates of saved or pending memory for this bot only`: after `memory.add(botId, { content: '我常在上海', requestId: 'm' })`, a new task proposing `  我常在上海 ` is rejected with the duplicate message. A pending card on task A blocks the same content on task B of the same bot. A different bot can still propose the same content.
  - `rejects when memory is full or content is out of range`: 50 `memory.add` calls → `MEMORY_FULL_MESSAGE`. Content `''` and `'x'.repeat(501)` → `记忆内容需在 1–500 字之间`.

- [ ] **Step 2: Run** `pnpm vitest run tests/propose-memory.test.ts`. Expected: FAIL (`proposeMemory` is not a function).
- [ ] **Step 3: Implement** the method as specified in Interfaces.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(tasks): let a task propose one memory card with guards`

### Task 2: `propose_memory` tool, exposure and instructions

**Files:**
- Create: `src/tools/memory-tool.ts`
- Modify:
  - `src/runtime/pi-adapter.ts`: add the tool to `toolSet`, and `if (t.name === 'propose_memory') return allowedRoutine && live;` (`allowedRoutine` is already `userOrigin`). Pass `hasMemoryProposal` into instructions.
  - `src/runtime/instructions.ts`: add `MEMORY_PROPOSAL_INSTRUCTION`, revise `WEATHER_INSTRUCTION`, and add `MEMORY_WEATHER_INSTRUCTION`.
  - `src/runtime/step-projection.ts`: `propose_memory: '提议记忆'`.
- Test: `tests/propose-memory-tool.test.ts`

**Interfaces:**
- Consumes: `ProposalService.proposeMemory` (Task 1).
- Produces: `createMemoryTool(options: { proposals: ProposalService }): ToolRegistration`.
  - The tool is named `propose_memory`, with `replay: 'safe'`.
  - Parameters: `content: Type.String({ minLength: 1, maxLength: 500 })` and `instruction: Type.String({ minLength: 2, maxLength: 500 })`.
  - It returns the JSON of the result. A thrown `AppError` becomes `{ error }` with `isError: true`.
- `buildConversationInstructions` gains `hasMemoryProposal?: boolean`.
- Exact constants. Line 70's old sentence is replaced only when `hasMemoryProposal` is true; otherwise it stays as it is:
  - `MEMORY_PROPOSAL_INSTRUCTION` = `用户在本轮明确说出关于自己的、以后会反复用到的事实（例如所在城市、称呼、工作偏好），且 memoryContext 里还没有时，可以调用 propose_memory 提议记住；只提议用户原话说出的事实，不提议推断、一次性信息或他人的信息，一轮最多一次。提议后告诉用户“点确认后我会记住”，不要说已经记住。用户说“记住……”时系统已自动生成提议卡，不要再调用 propose_memory。`
  - `WEATHER_INSTRUCTION` first sentence becomes: `可用 weather_forecast 查询天气：地名取自本轮用户消息；没有时用 memoryContext 中的城市直接查询，不要再问；两者都没有时先问用户“你想查哪个城市的天气？”，不要猜测。` The rest stays unchanged.
  - `MEMORY_WEATHER_INSTRUCTION` (only when both tools are exposed) = `用户回答城市后，如果 memoryContext 里还没有所在城市，用 propose_memory 提议记住，例如“我常在上海，查天气默认用上海”。`

- [ ] **Step 1: Write failing tests** using the `tests/weather-tool.test.ts` harness (`fake()`, `open()` with `testProviders` and `weatherFetch`, `capture()` reading system messages).
  - `weather city answer proposes memory and the next task uses it`:
    - Turn 1, `明天天气怎么样`: reply `你想查哪个城市的天气？`.
    - Turn 2, `上海`: the scripted responses are `weather_forecast({location:'上海'})`, then `propose_memory({content:'我常在上海，查天气默认用上海', instruction:'上海'})`, then the final text.
    - Expect turn 2 to have one pending `remember` proposal, with steps `[查询天气 succeeded, 提议记忆 succeeded]`.
    - `app.proposals.confirm(id, 'c1')`.
    - Turn 3, `明天天气怎么样`: the captured system prompt contains `我常在上海` (frozen memory) and `用 memoryContext 中的城市直接查询`, and `app.tasks.get(t3).memoryContext[0].content` equals the content.
  - `keyword memory plus tool call yields one card`: prompt `记住我在上海`. The script calls `propose_memory({content:'我在上海', instruction:'记住我在上海'})`. The tool result contains `本轮已有记忆提议`, and `listForTask` has length 1.
  - `tool exposure`: the captured tool list contains `propose_memory` for a main chat and for a specialist chat. A delegated child, using the delegation setup from `weather-tool.test.ts` with the prompt `交给小研：…`, does not see `propose_memory`. A reply-retry task (`retryReply` setup from `weather-tool.test.ts`) has no tools, and its prompt doesn't contain `propose_memory`.
  - `offline simulation does not expose propose_memory`: open without `testProviders` (Faux simulation). Send any chat. Assert `buildConversationInstructions({ task, live: false, ... })` without `hasMemoryProposal` doesn't contain `propose_memory`, and the adapter filter excludes it. Assert this through `app.tasks.steps` never showing `propose_memory`, plus a direct unit call to `buildConversationInstructions`.

- [ ] **Step 2: Run** `pnpm vitest run tests/propose-memory-tool.test.ts`. Expected: FAIL (tool missing).
- [ ] **Step 3: Implement** the tool, the filter, the instruction constants and the label.
- [ ] **Step 4: Run** `pnpm vitest run tests/propose-memory-tool.test.ts tests/propose-memory.test.ts tests/weather-tool.test.ts tests/memory*.test.ts`. Expected: PASS. If an existing test asserts the old line-70 sentence for a live chat, update it and note it in the commit body.
- [ ] **Step 5: Run** `pnpm check`. Expected: all pass.
- [ ] **Step 6: Commit** `feat(runtime): let chat bots propose memory and reuse a remembered city`

### Task 3: Real-model acceptance, docs, review

**Files:**
- Create: `docs/operations/propose-memory-acceptance.md`, `changes/2026-10-19-remember-city.html` (copy the structure of `changes/2026-10-19-weather.html`) plus an entry in `changes/index.html`
- Modify:
  - `ROADMAP.md`: R4-01 says model proposals are partly done; the 记忆 capability row links the acceptance doc.
  - `docs/operations/runbook.md`: one line under the weather note.
  - `docs/operations/lessons-learned.md`.
  - The design doc status.

- [ ] **Step 1:** Ask the user for the real-model request cap (about 6). Start `node dist/server/app/server.js` after `pnpm build`, with `DAILYBOT_PORT` set to a free port (not 4317/4318) and a temp `DAILYBOT_DATA_DIR`. The user connects MiniMax in the browser pane.
- [ ] **Step 2:** Run the spec §2.5 flow in the UI: `明天天气怎么样` → `上海` → click 确认 on the card → `明天天气怎么样`. Expected: turn 2 shows the card and says “点确认后…”, not “已记住”. Turn 4 answers for 上海 without asking. Stop at the cap with no retries, and record every result.
- [ ] **Step 3:** Stop the host, delete the temp dir, and write the docs.
- [ ] **Step 4:** Commit `docs: record propose-memory acceptance`.
- [ ] **Step 5:** Run an independent read-only review of the whole branch (fresh agent on the most capable model, with the Review Focus above). Fix Critical/Important findings test-first, then run `pnpm check` and commit.
