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
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { BotDefinition, TaskRecord } from '../src/contracts/domain.js';
import type { BotRoutine } from '../src/bots/workspace.js';
import { DEMO_TOKEN, demoPlugin, DemoService } from './fixtures/demo-connector.js';

// Issue #3: the morning report as a routine over a connected source, run three times in a row: the source has news,
// the source has not changed, the source cannot be read. The model is scripted (Faux); what is checked is what the
// product hands it and records: the frozen grant, the source data or the read error, the previous report, the steps,
// the result in the chat and the routine state. Real-model quality on a real repository is a separate acceptance.
const WAIT_MS = 10_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const REPORT_1 = '项目晨报：新增 1 个问题——登录页白屏（https://demo.test/acme/widgets/issues/1），负责人待核。';
const REPORT_2 = '项目晨报：与上次相比没有新变化，登录页白屏仍未关闭。';
const REPORT_3 = '项目晨报：今天没能读取 acme/widgets（连接器返回错误），以下沿用上次结论，未核实。';

let dir: string;
let app: Application | undefined;
let service: DemoService;
const seen: { input: string; tool: string }[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-morning-'));
  service = new DemoService();
  seen.length = 0;
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function record(text?: string, toolCall?: Parameters<typeof fauxToolCall>): FauxResponseFactory {
  return async (context: Context) => {
    const last = context.messages.at(-1);
    seen.push({
      input: JSON.stringify(context.messages.filter(m => m.role === 'user')),
      tool: last?.role === 'toolResult' ? last.content.map(p => (p.type === 'text' ? p.text : '')).join('') : '',
    });
    if (toolCall) return fauxAssistantMessage(fauxToolCall(...toolCall), { stopReason: 'toolUse' });
    return fauxAssistantMessage(fauxText(text ?? ''));
  };
}

async function runDue(application: Application, routineId: string): Promise<TaskRecord> {
  const routine = application.store.get<BotRoutine>('bot-routine', routineId)!;
  application.workspace.tick(Date.parse(routine.nextRunAt!) + 1);
  const run = application.store.get<BotRoutine>('bot-routine', routineId)!.lastTaskId!;
  await application.waitForTask(run, WAIT_MS);
  return application.tasks.get(run);
}

test('a morning report routine reports news, then no change, then an honest read failure', async () => {
  const handle = fauxProvider({
    provider: 'fake-morning',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
  });
  const list = (id: string): Parameters<typeof fauxToolCall> => ['demo_list_issues', { repo: 'acme/widgets' }, { id }];
  handle.appendResponses([
    record(undefined, list('r1')), record(REPORT_1),
    record(undefined, list('r2')), record(REPORT_2),
    record(undefined, list('r3')), record(REPORT_3),
  ]);
  app = await openApplication({
    dataDir: join(dir, 'app'),
    delayMs: 1,
    testProviders: [handle.provider],
    connectorPlugins: [demoPlugin],
    connectorFetch: service.fetch,
  });
  const server = await createHttpServer(app);
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  await server.inject({ method: 'POST', url: '/api/connectors/demo/install', payload: { fields: { token: DEMO_TOKEN } } });
  await server.inject({ method: 'PUT', url: `/api/bots/${main.botId}/connectors/demo`, payload: { resources: ['acme/widgets'] } });
  const { routineId } = app.workspace.applyRoutineAction(main.botId, {
    action: 'create',
    name: '项目晨报',
    prompt: '读取 acme/widgets 的 issue，生成今天的项目晨报：和上次比有什么变化，缺的信息标待核',
    schedule: { kind: 'interval', intervalMinutes: 60 },
  }, 'morning-routine');

  // Run 1: the source has news. The routine run reads it with the grant frozen at admission.
  const first = await runDue(app, routineId!);
  expect(first).toMatchObject({ origin: 'routine', status: 'succeeded', response: REPORT_1 });
  expect(first.connectorGrants).toMatchObject([{ connectorId: 'demo', resources: ['acme/widgets'] }]);
  expect(seen[1].tool).toContain('登录页白屏');
  expect(app.tasks.steps(first.taskId).map(s => [s.label, s.status])).toEqual([['列出问题', 'succeeded']]);

  // Run 2: nothing changed. The previous report is in what the model reads, so "no change" can be said.
  const second = await runDue(app, routineId!);
  expect(second.status).toBe('succeeded');
  expect(seen[2].input).toContain('新增 1 个问题');
  expect(seen[3].tool).toContain('登录页白屏');

  // Run 3: the source fails. The model gets the error, not an empty list, and the step shows the failure.
  service.status = 500;
  const third = await runDue(app, routineId!);
  expect(third.status).toBe('succeeded');
  expect(seen[5].tool).toContain('error');
  expect(seen[5].tool).not.toContain('"items":[]');
  expect(app.tasks.steps(third.taskId).map(s => s.status)).toEqual(['failed']);

  // All three results are in the chat, in order, and the routine keeps running.
  const replies = app.tasks.chat(main.botId).filter(m => m.role === 'assistant').map(m => m.content);
  expect(replies.slice(-3)).toEqual([REPORT_1, REPORT_2, REPORT_3]);
  const routine = app.store.get<BotRoutine>('bot-routine', routineId!)!;
  expect(routine.paused).toBeFalsy();
  expect(routine.lastTaskId).toBe(third.taskId);
  await server.close();
});
