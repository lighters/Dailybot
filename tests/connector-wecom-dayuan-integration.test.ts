import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
import { dayuanPlugin } from '../src/connectors/plugins/wecom/index.js';

const FAKE_DAYUAN = fileURLToPath(new URL('./fixtures/wecom/fake-dayuan.mjs', import.meta.url));
const WAIT_MS = 10_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

let dir: string;
let app: Application | undefined;
let seq = 0;
const results: string[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-dayuan-e2e-'));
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
  turn(fauxAssistantMessage(fauxToolCall(name, args, { id: `d-${seq++}` }), { stopReason: 'toolUse' }));
const say = (text: string) => turn(fauxAssistantMessage(fauxText(text)));

function fake(): FauxProviderHandle {
  return fauxProvider({
    provider: 'fake-d',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
  });
}

async function open(handle: FauxProviderHandle) {
  const dataDir = join(dir, 'app');
  app = await openApplication({ dataDir, delayMs: 1, testProviders: [handle.provider], connectorPlugins: [dayuanPlugin] });
  const server = await createHttpServer(app);
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  const stateDir = join(dataDir, 'connector-state', 'wecom-dayuan');
  return { application: app, server, main, stateDir };
}

describe('dayuan-lite connector end to end', () => {
  it('a state directory without a login is refused with the scan-in instructions', async () => {
    const { server, stateDir } = await open(fake());
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, 'scenario.json'), JSON.stringify({ configured: false }));
    const install = await server.inject({
      method: 'POST',
      url: '/api/connectors/wecom-dayuan/install',
      payload: { fields: { program: FAKE_DAYUAN } },
    });
    expect(install.statusCode).toBe(401);
    expect(install.json().error).toContain('dayuan login');
    await server.close();
  });

  it('a pasted group name is checked, granted as chat:<name>, and read as a remote summary', async () => {
    const handle = fake();
    handle.appendResponses([call('dayuan_read_chat', { chat: '项目讨论群' }), say('好的')]);
    const { application, server, main } = await open(handle);
    const install = await server.inject({
      method: 'POST',
      url: '/api/connectors/wecom-dayuan/install',
      payload: { fields: { program: FAKE_DAYUAN } },
    });
    expect(install.statusCode, install.body).toBe(200);
    const listed = await server.inject({ method: 'GET', url: '/api/connectors/wecom-dayuan/resources?page=1' });
    expect(listed.json()).toEqual({ items: [], hasMore: false });
    const catalog = await server.inject({ method: 'GET', url: '/api/connectors' });
    expect(catalog.json().connectors).toEqual([
      expect.objectContaining({ id: 'wecom-dayuan', writable: false, pastable: true, pasteHint: '输入群名' }),
    ]);

    const check = (input: string) =>
      server.inject({ method: 'POST', url: '/api/connectors/wecom-dayuan/resources/check', payload: { input } });
    const found = await check('项目讨论群');
    expect(found.statusCode, found.body).toBe(200);
    expect(found.json().resource).toMatchObject({ id: '项目讨论群', name: '项目讨论群' });
    const missing = await check('不存在的群');
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toContain('大渊没有找到这个群');

    const grant = (resources: string[]) =>
      server.inject({ method: 'PUT', url: `/api/bots/${main.botId}/connectors/wecom-dayuan`, payload: { resources } });
    expect((await grant(['不存在的群'])).statusCode).toBe(400);
    const granted = await grant(['项目讨论群']);
    expect(granted.statusCode, granted.body).toBe(200);

    const task = application.tasks.send(main.botId, '看看项目讨论群最近在聊什么', `dy-${seq++}`);
    await application.waitForTask(task.taskId, WAIT_MS);
    expect(results[0]).toContain('项目群讨论了发布时间');
    expect(results[0]).toContain('不保证逐字原文');
    await server.close();
  });
});
