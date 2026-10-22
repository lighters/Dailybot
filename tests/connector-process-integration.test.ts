import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Context } from '@earendil-works/pi-ai';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxProviderHandle,
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { BotDefinition } from '../src/contracts/domain.js';
import { EXTERNAL_ACTION, type ExternalAction } from '../src/connectors/framework/actions.js';
import { processPlugin } from './fixtures/process-connector.js';

const WAIT_MS = 10_000;
const SEND_PROMPT = '在周会群发消息：明天停会';
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

let dir: string;
let app: Application | undefined;
let seq = 0;
const results: string[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-connector-process-e2e-'));
  results.length = 0;
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function turn(message: ReturnType<typeof fauxAssistantMessage>): FauxResponseFactory {
  return async (context: Context) => {
    const last = context.messages.at(-1);
    if (last?.role === 'toolResult') results.push(last.content.map(p => (p.type === 'text' ? p.text : '')).join(''));
    return message;
  };
}
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  turn(fauxAssistantMessage(fauxToolCall(name, args, { id: `p-${seq++}` }), { stopReason: 'toolUse' }));
const say = (text: string) => turn(fauxAssistantMessage(fauxText(text)));

function fake(): FauxProviderHandle {
  return fauxProvider({
    provider: 'fake-p',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
  });
}

async function start(handle: FauxProviderHandle) {
  const dataDir = join(dir, 'app');
  app = await openApplication({ dataDir, delayMs: 1, testProviders: [handle.provider], connectorPlugins: [processPlugin] });
  const server = await createHttpServer(app);
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  const install = await server.inject({ method: 'POST', url: '/api/connectors/local/install', payload: { fields: {} } });
  expect(install.statusCode, install.body).toBe(200);
  const grant = await server.inject({
    method: 'PUT',
    url: `/api/bots/${main.botId}/connectors/local`,
    payload: { resources: ['chat:1'] },
  });
  expect(grant.statusCode, grant.body).toBe(200);
  return { application: app, server, main, dataDir };
}

describe('local-process connector end to end', () => {
  it('runs a granted chat read in the data directory, and refuses an ungranted chat or a chat id passed as a page', async () => {
    const handle = fake();
    handle.appendResponses([
      call('local_env', { chat: 'chat:1' }),
      call('local_env', { chat: 'chat:2' }),
      call('local_page', { page: 'chat:1' }),
      say('好的'),
    ]);
    const { application, server, main, dataDir } = await start(handle);
    const task = application.tasks.send(main.botId, '看看周会群', `pe-${seq++}`);
    await application.waitForTask(task.taskId, WAIT_MS);

    expect(results[0]).toContain(JSON.stringify(join(dataDir, 'connector-state', 'local')));
    expect(results[0]).toContain('"args":["chat:1"]');
    // The program's temporary files go to the only directory readOutputFile reads from.
    expect(results[0]).toContain(`"TMPDIR":${JSON.stringify(join(dataDir, 'connector-state', 'local', 'tmp'))}`);
    expect(results[1]).toContain('没有授权给当前助手');
    // A grant of one kind never authorises another kind that happens to share the id.
    expect(results[2]).toContain('没有授权给当前助手');
    await server.close();
  });

  it('a confirm that fails before the program starts is a definite failure, not an unknown outcome', async () => {
    const handle = fake();
    handle.appendResponses([call('local_send', { chat: 'chat:1', text: '明天停会', instruction: SEND_PROMPT }), say('已生成确认卡')]);
    const { application, server, main, dataDir } = await start(handle);
    const task = application.tasks.send(main.botId, SEND_PROMPT, `pe-${seq++}`);
    await application.waitForTask(task.taskId, WAIT_MS);
    const [card] = application.proposals.listForTask(task.taskId);
    // The state directory cannot be prepared: a file sits where it should be.
    const stateDir = join(dataDir, 'connector-state', 'local');
    await rm(stateDir, { recursive: true, force: true });
    await writeFile(stateDir, '');

    const confirm = await server.inject({ method: 'POST', url: `/api/proposals/${card.proposalId}/confirm`, payload: { requestId: 'r1' } });
    expect(confirm.statusCode, confirm.body).toBe(200);
    expect(confirm.json()).toMatchObject({ status: 'failed' });
    expect(application.store.list<ExternalAction>(EXTERNAL_ACTION).map(action => action.status)).toEqual(['failed']);
    await server.close();
  });
});
