import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Context } from '@earendil-works/pi-ai';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxProviderHandle,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { TRUNCATED_RESULT_NOTE, type BotDefinition, type TaskRecord } from '../src/contracts/domain.js';
import { REASONING_REQUEST_MAX_TOKENS, REQUEST_MAX_TOKENS } from '../src/runtime/budget.js';

// Issue #71: a reply that stops at the output cap (Pi stop reason "length") must say so wherever it is reused.
const WAIT_MS = 15_000;
const CONTEXT_WINDOW = 128_000;
const COST = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
const CUT_REPORT = `# 合规风险清单\n\n## 风险\n\n${'- 法务提出新系统厂商合同中的数据条款需要复核\n'.repeat(12)}- 法务提出新系统厂商合同中的`;

let dir: string;
let app: Application | undefined;
let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;
let seq = 0;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-truncation-'));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function fake(reasoning: boolean): FauxProviderHandle {
  return fauxProvider({ provider: 'fake-cap', models: [{ id: 'm1', reasoning, contextWindow: CONTEXT_WINDOW, cost: COST }] });
}

async function open(handle: FauxProviderHandle): Promise<Application> {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider] });
  return app;
}

async function run(application: Application, prompt = '列出合规风险'): Promise<TaskRecord> {
  const main = application.bots.list().find(bot => bot.isMain) as BotDefinition;
  const task = application.tasks.send(main.botId, prompt, `cap-${seq++}`);
  await application.waitForTask(task.taskId, WAIT_MS);
  return application.tasks.get(task.taskId);
}

function lastToolResult(context: Context): string {
  const last = context.messages.at(-1);
  if (!last || last.role !== 'toolResult') return '';
  return last.content.map(part => (part.type === 'text' ? part.text : '')).join('');
}

test('a reply stopped at the output cap succeeds but is marked truncated on the task, the API and its result', async () => {
  const handle = fake(false);
  handle.appendResponses([
    fauxAssistantMessage(fauxText(CUT_REPORT), { stopReason: 'length' }),
    fauxAssistantMessage(fauxText('完整的简短回复。')),
  ]);
  const application = await open(handle);
  const cut = await run(application);
  expect(cut.status).toBe('succeeded');
  expect(cut.response).toBe(CUT_REPORT);
  expect(cut.responseTruncated).toBe(true);
  server = await createHttpServer(application);
  const detail = await server.inject({ method: 'GET', url: `/api/tasks/${encodeURIComponent(cut.taskId)}` });
  expect(detail.json()).toMatchObject({ taskId: cut.taskId, responseTruncated: true });
  const chat = await server.inject({ method: 'GET', url: `/api/bots/${cut.botId}/chat` });
  const listed = (chat.json() as { tasks: TaskRecord[] }).tasks.find(task => task.taskId === cut.taskId);
  expect(listed?.responseTruncated).toBe(true);
  // The candidate is recorded with the same mark, and saving it keeps the mark.
  expect(application.deliverables.forTask(cut.taskId)).toMatchObject({ truncated: true });
  const saved = await server.inject({
    method: 'POST', url: `/api/tasks/${encodeURIComponent(cut.taskId)}/deliverable`, payload: { saved: true },
  });
  expect(saved.statusCode).toBe(200);
  expect(saved.json().deliverable).toMatchObject({ excluded: false, truncated: true });
  const whole = await run(application, '你好');
  expect(whole.status).toBe('succeeded');
  expect(whole.responseTruncated).toBeUndefined();
});

test('the output cap sent with a request depends on whether the model reasons', async () => {
  const sent: (number | undefined)[] = [];
  for (const reasoning of [false, true]) {
    const handle = fake(reasoning);
    handle.appendResponses([
      async (_context, options) => {
        sent.push(options?.maxTokens);
        return fauxAssistantMessage(fauxText('好的。'));
      },
    ]);
    const application = await open(handle);
    expect((await run(application)).status).toBe('succeeded');
    await application.close();
    app = undefined;
  }
  expect(REASONING_REQUEST_MAX_TOKENS).toBeGreaterThan(REQUEST_MAX_TOKENS);
  expect(sent).toEqual([REQUEST_MAX_TOKENS, REASONING_REQUEST_MAX_TOKENS]);
});

test('a hand-off whose reply was cut at the output cap reaches the main assistant with a truncation note', async () => {
  const handle = fake(false);
  const application = await open(handle);
  const lead = application.bots.list().find(bot => bot.isMain) as BotDefinition;
  const research = application.bots.create({ name: '研究助手', purpose: '核对风险' }, 'bot-research').bot;
  const prompt = '让研究助手列出合规风险';
  let toolResult = '';
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('delegate_to_bot', {
      delegations: [{ botId: research.botId, objective: '列出合规风险' }],
      instruction: prompt,
    }, { id: 'd1' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxText(CUT_REPORT), { stopReason: 'length' }),
    async (context: Context) => {
      toolResult = lastToolResult(context);
      return fauxAssistantMessage(fauxText('研究助手的清单被截断了，以下是已拿到的部分。'));
    },
  ]);
  const request = application.tasks.send(lead.botId, prompt, 'cap-handoff');
  await application.waitForTask(request.taskId, WAIT_MS);
  expect(application.tasks.get(request.taskId).status).toBe('succeeded');
  const child = application.tasks.children(request.taskId)[0];
  expect(child).toMatchObject({ status: 'succeeded', responseTruncated: true });
  const parsed = JSON.parse(toolResult) as { results: { response?: string; responseTruncated?: boolean }[] };
  expect(parsed.results[0].responseTruncated).toBe(true);
  expect(parsed.results[0].response).toBe(`${CUT_REPORT}\n${TRUNCATED_RESULT_NOTE}`);
});
