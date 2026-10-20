import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { visibleToolNames } from '../src/tools/registry.js';
import { buildConversationInstructions } from '../src/runtime/instructions.js';
import { readSkill } from '../src/skills/service.js';

// R2-05 step 1: a skill is a reusable "how to do it" the account's assistants share. An assistant uses only the skills
// enabled for it; a task freezes them at admission, so editing a skill never changes work already submitted.
const fixtures: { dir: string; app: Application }[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.app.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

const STANDUP = {
  name: '项目晨报', whenToUse: '用户要每日项目晨报或进展汇总时',
  body: '1. 列出昨天以来的变化\n2. 风险单列\n3. 待办写负责人和期限，缺的写“待核”',
};

async function setup(testProviders?: Parameters<typeof openApplication>[0]['testProviders']) {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-skills-'));
  const app = await openApplication({ dataDir: dir, delayMs: testProviders ? 1 : 60_000, ...(testProviders ? { testProviders } : {}) });
  fixtures.push({ dir, app });
  return app;
}

test('a task freezes the skills enabled for its assistant; later edits and archiving leave it unchanged', async () => {
  const app = await setup();
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  const research = app.bots.create({ name: '研究助手', purpose: '调研' }, 'b2').bot;
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  app.skills.setForBot(meeting.botId, [skill.skillId], 0);
  const frozen = app.tasks.send(meeting.botId, '出今天的晨报', 't1');
  expect(frozen.skillSnapshot).toEqual([expect.objectContaining({ skillId: skill.skillId, revision: 1, body: STANDUP.body })]);
  expect(app.tasks.send(research.botId, '出今天的晨报', 't2').skillSnapshot).toBeUndefined();
  const edited = app.skills.update(skill.skillId, { ...STANDUP, body: '新步骤' }, 1);
  expect(app.tasks.get(frozen.taskId).skillSnapshot?.[0]?.body).toBe(STANDUP.body);
  app.skills.archive(skill.skillId, edited.revision);
  expect(app.tasks.send(meeting.botId, '再出一份', 't3').skillSnapshot).toBeUndefined();
  expect(app.skills.forBot(meeting.botId).skillIds).toEqual([]);
});

test('names are unique, edits need the current revision, and an assistant enables at most the allowed number', async () => {
  const app = await setup();
  const bot = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  expect(app.skills.create({ ...STANDUP, requestId: 's1' }).skillId).toBe(skill.skillId);
  expect(() => app.skills.create({ ...STANDUP, requestId: 's2' })).toThrow('同名');
  expect(() => app.skills.update(skill.skillId, STANDUP, 2)).toThrow('已被修改');
  expect(() => app.skills.setForBot(bot.botId, ['missing'], 0)).toThrow('不存在');
  expect(() => app.skills.setForBot(bot.botId, [skill.skillId], 5)).toThrow('已被修改');
});

test('the prompt lists only name and when to use; use_skill reads the frozen text; delegated tasks get no skills', async () => {
  const app = await setup();
  const bot = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  app.skills.setForBot(bot.botId, [skill.skillId], 0);
  const task = app.tasks.send(bot.botId, '出今天的晨报', 't1');
  const names = ['use_skill'];
  const context = { live: true, searchAvailable: false };
  expect(visibleToolNames(task, context, names).has('use_skill')).toBe(true);
  expect(visibleToolNames({ ...task, skillSnapshot: undefined }, context, names).size).toBe(0);
  expect(visibleToolNames({ ...task, origin: 'delegation' }, context, names).size).toBe(0);
  const text = buildConversationInstructions({
    task, live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: names,
  });
  expect(text).toContain('项目晨报');
  expect(text).toContain(STANDUP.whenToUse);
  expect(text).not.toContain('风险单列');
  expect(readSkill(task, skill.skillId)).toMatchObject({ name: '项目晨报', revision: 1, body: STANDUP.body });
  expect(() => readSkill(task, 'other')).toThrow('没有启用');
});

test('over HTTP the library and an assistant list are managed, and the chat payload leaves skill text out', async () => {
  const app = await setup();
  const server = await createHttpServer(app);
  const main = app.bots.list().find(b => b.isMain)!;
  const created = await server.inject({ method: 'POST', url: '/api/skills', payload: { ...STANDUP, requestId: 'h1' } });
  expect(created.statusCode, created.body).toBe(201);
  const { skillId } = created.json();
  const listed = await server.inject({ method: 'GET', url: '/api/skills' });
  expect(listed.json().skills.map((s: { name: string }) => s.name)).toEqual(['项目晨报']);
  const enabled = await server.inject({
    method: 'PUT', url: `/api/bots/${main.botId}/skills`, payload: { skillIds: [skillId], expectedRevision: 0 },
  });
  expect(enabled.json()).toMatchObject({ skillIds: [skillId], revision: 1 });
  const patched = await server.inject({
    method: 'PATCH', url: `/api/skills/${skillId}`, payload: { ...STANDUP, whenToUse: '每天早上', expectedRevision: 1 },
  });
  expect(patched.json().revision).toBe(2);
  const task = app.tasks.send(main.botId, '出晨报', 'h2');
  const chat = await server.inject({ method: 'GET', url: `/api/bots/${main.botId}/chat` });
  const listedTask = chat.json().tasks.find((t: { taskId: string }) => t.taskId === task.taskId);
  expect(listedTask.skillSnapshot).toBeUndefined();
  const archived = await server.inject({ method: 'POST', url: `/api/skills/${skillId}/archive`, payload: { expectedRevision: 2 } });
  expect(archived.statusCode).toBe(200);
  expect((await server.inject({ method: 'GET', url: '/api/skills' })).json().skills).toEqual([]);
  await server.close();
});

test('a task handed to another assistant carries no skills, even when that assistant has some enabled', async () => {
  const app = await setup();
  const main = app.bots.list().find(b => b.isMain)!;
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  app.skills.setForBot(meeting.botId, [skill.skillId], 0);
  const parent = app.tasks.send(main.botId, '让「会议助手」负责：出今天的晨报', 'p1');
  const child = app.handoffs.admit(parent.taskId, { botId: meeting.botId, objective: '出今天的晨报' });
  expect(app.tasks.get(child.taskId).skillSnapshot).toBeUndefined();
});

test('enabling refuses a stale list, an archived skill and an archived assistant; names stay on one line', async () => {
  const app = await setup();
  const server = await createHttpServer(app);
  const bot = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  const skill = app.skills.create({ ...STANDUP, name: '项目\n晨报', requestId: 's1' });
  expect(skill.name).toBe('项目 晨报');
  app.skills.setForBot(bot.botId, [skill.skillId], 0);
  const stale = await server.inject({
    method: 'PUT', url: `/api/bots/${bot.botId}/skills`, payload: { skillIds: [], expectedRevision: 0 },
  });
  expect(stale.statusCode).toBe(409);
  const archived = app.skills.archive(skill.skillId, 1);
  const gone = await server.inject({
    method: 'PUT', url: `/api/bots/${bot.botId}/skills`, payload: { skillIds: [archived.skillId], expectedRevision: 1 },
  });
  expect(gone.statusCode).toBe(404);
  app.store.put('bot', bot.botId, { ...app.bots.get(bot.botId), status: 'archived' });
  expect(() => app.skills.setForBot(bot.botId, [], 1)).toThrow('归档');
  await server.close();
});

test('in a live chat the model reads the skill it needs through use_skill', async () => {
  const handle = fauxProvider({
    provider: 'fake-skill',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  let toolResult = '';
  const app = await setup([handle.provider]);
  const main = app.bots.list().find(b => b.isMain)!;
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  app.skills.setForBot(main.botId, [skill.skillId], 0);
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('use_skill', { skillId: skill.skillId }, { id: 'u1' }), { stopReason: 'toolUse' }),
    async (context: Context) => {
      const last = context.messages.at(-1);
      if (last?.role === 'toolResult') toolResult = last.content.map(part => (part.type === 'text' ? part.text : '')).join('');
      return fauxAssistantMessage(fauxText('晨报：变化、风险、待办（负责人待核）。'));
    },
  ]);
  const task = app.tasks.send(main.botId, '出今天的晨报', 'live');
  await app.waitForTask(task.taskId, 10_000);
  expect(app.tasks.get(task.taskId).status).toBe('succeeded');
  expect(JSON.parse(toolResult)).toMatchObject({ name: '项目晨报', revision: 1, body: STANDUP.body });
});
