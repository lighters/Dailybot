import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { SHARED_MEMORY_MAX_ENTRIES, memoryImportLines, memoryIntent, sharedMemoryIntent } from '../src/contracts/memory.js';
import { settingsSectionFromHash } from '../web/src/settings-hash';
import { MemorySection } from '../web/src/MemorySection';
import { MemorySettings } from '../web/src/MemorySettings';

// R4-01 (shared memory, step 1): facts about the user every assistant should know (称呼、所在城市、写作偏好) are
// kept once, in Settings → 记忆, instead of being repeated per assistant. Only the user writes them; each task freezes
// the ones that exist when it is submitted, like an assistant's own memories.
let dir: string;
let app: Application | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-shared-memory-'));
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function open(): Promise<Application> {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 60_000, testSimulation: true });
  return app;
}

test('the user adds, edits and deletes a shared memory; edits need the current revision; the list has a cap', async () => {
  const application = await open();
  const saved = application.memory.addShared({ content: '我在上海工作', requestId: 's1' });
  expect(application.memory.addShared({ content: '我在上海工作', requestId: 's1' })).toEqual(saved);
  expect(saved).toMatchObject({ content: '我在上海工作', revision: 1 });
  expect(saved).not.toHaveProperty('botId');
  const edited = application.memory.updateShared(saved.id, 1, '我在上海工作，周末不处理工作', '');
  expect(edited).toMatchObject({ revision: 2, content: '我在上海工作，周末不处理工作' });
  expect(() => application.memory.updateShared(saved.id, 1, '旧版本改动')).toThrow('记忆已更新');
  const conditional = application.memory.addShared({ content: '用表格', when: '写周报时', requestId: 's2' });
  expect(application.memory.listShared().map(m => [m.content, m.when])).toEqual([
    ['我在上海工作，周末不处理工作', undefined],
    ['用表格', '写周报时'],
  ]);
  application.memory.removeShared(conditional.id);
  expect(() => application.memory.removeShared(conditional.id)).toThrow('记忆不存在');
  for (let i = application.memory.listShared().length; i < SHARED_MEMORY_MAX_ENTRIES; i++) {
    application.memory.addShared({ content: `事实 ${i}`, requestId: `fill-${i}` });
  }
  expect(() => application.memory.addShared({ content: '再多一条', requestId: 'over' })).toThrow(`${SHARED_MEMORY_MAX_ENTRIES} 条`);
});

test('every assistant task freezes the shared memories first, marked shared; later edits leave submitted tasks alone', async () => {
  const application = await open();
  const main = application.bots.list().find(bot => bot.isMain);
  expect(main).toBeDefined();
  const weekly = application.bots.create({ name: '周报助手', purpose: '整理周报' }, 'w').bot;
  const shared = application.memory.addShared({ content: '称呼我小林', requestId: 's1' });
  const own = application.memory.add(weekly.botId, { content: '周报先写结论', requestId: 'o1' });

  const task = application.tasks.send(weekly.botId, '出本周周报', 'k1');
  expect(task.memoryContext).toEqual([
    { id: shared.id, content: '称呼我小林', revision: 1, shared: true },
    { id: own.id, content: '周报先写结论', revision: 1 },
  ]);
  expect(application.tasks.send(main?.botId ?? '', '你好', 'k2').memoryContext).toEqual([
    { id: shared.id, content: '称呼我小林', revision: 1, shared: true },
  ]);

  application.memory.updateShared(shared.id, 1, '称呼我林老师');
  expect(application.tasks.get(task.taskId).memoryContext?.[0].content).toBe('称呼我小林');
  expect(application.tasks.send(weekly.botId, '再出一份', 'k3').memoryContext?.[0]).toMatchObject({
    content: '称呼我林老师', revision: 2, shared: true,
  });

  // A hand-off child gets the shared memories and its own assistant's, never the main assistant's.
  const parent = application.tasks.send(main?.botId ?? '', '让「周报助手」负责：出本周周报', 'k4');
  const child = application.handoffs.admit(parent.taskId, { botId: weekly.botId, objective: '出本周周报' });
  expect(child.memoryContext?.map(m => [m.content, m.shared ?? false])).toEqual([
    ['称呼我林老师', true],
    ['周报先写结论', false],
  ]);
});

test('an assistant does not propose remembering a fact every assistant already keeps', async () => {
  const application = await open();
  const bot = application.bots.create({ name: '周报助手', purpose: '整理周报' }, 'w').bot;
  application.memory.addShared({ content: '我在上海工作', requestId: 's1' });
  const task = application.tasks.send(bot.botId, '我在上海工作，帮我查下周天气', 'k1');
  expect(application.proposals.proposeMemory(task.taskId, { content: '我在上海工作', instruction: '我在上海工作' }))
    .toMatchObject({ rejected: true, reason: '这条内容已经记住或正在等你确认' });
});

// Step 2: the user's own words "所有助手都记住……" make a card; confirming writes a shared memory. No model tool writes one.
test('only an explicit 所有助手都记住 asks for a shared memory; a plain 记住 stays with the assistant', () => {
  expect(sharedMemoryIntent('所有助手都记住：我在上海工作')).toBe('我在上海工作');
  expect(sharedMemoryIntent('请让每个助手都记住，称呼我小林。')).toBe('称呼我小林');
  expect(sharedMemoryIntent('全部助手都记一下周五不开会')).toBe('周五不开会');
  // Review #79: "大家" is usually the people around the user, not the assistants.
  expect(sharedMemoryIntent('大家都记一下周五不开会')).toBeUndefined();
  expect(sharedMemoryIntent('帮我让大家记住周五开会')).toBeUndefined();
  expect(sharedMemoryIntent('所有助手都记得我在哪吗？')).toBeUndefined();
  expect(sharedMemoryIntent('所有助手都不要记这个')).toBeUndefined();
  expect(sharedMemoryIntent('记住我在上海工作')).toBeUndefined();
  expect(sharedMemoryIntent('所有助手都记住了')).toBeUndefined();
  expect(sharedMemoryIntent('所有助手都记住这一点')).toBeUndefined();
  expect(memoryIntent('所有助手都记住：我在上海工作')).toBeUndefined();
});

test('所有助手都记住 in a message makes a card; confirming writes one shared memory every assistant gets', async () => {
  const application = await open();
  const weekly = application.bots.create({ name: '周报助手', purpose: '整理周报' }, 'w').bot;
  const task = application.tasks.send(weekly.botId, '所有助手都记住：我在上海工作', 'k1');
  const [card] = application.proposals.listForTask(task.taskId);
  expect(card).toMatchObject({
    tool: 'remember', args: { content: '我在上海工作', scope: 'shared' }, summary: '所有助手记住：我在上海工作',
  });
  expect(application.memory.listShared()).toEqual([]);
  expect(application.proposals.confirm(card.proposalId, 'c1').result?.summary).toBe('所有助手都会记住：我在上海工作');
  expect(application.proposals.confirm(card.proposalId, 'c2').status).toBe('confirmed');
  expect(application.memory.listShared().map(m => m.content)).toEqual(['我在上海工作']);
  expect(application.memory.list(weekly.botId)).toEqual([]);
  const main = application.bots.list().find(bot => bot.isMain);
  expect(application.tasks.send(main?.botId ?? '', '你好', 'k2').memoryContext?.[0])
    .toMatchObject({ content: '我在上海工作', shared: true });
  // Saying it again while it is shared already makes no second card.
  const again = application.tasks.send(weekly.botId, '所有助手都记住：我在上海工作', 'k4');
  expect(application.proposals.listForTask(again.taskId)).toEqual([]);
  // A plan's text is not the user speaking now.
  const scheduled = application.tasks.send(weekly.botId, '所有助手都记住每天的晨报', 'k3', { origin: 'routine' });
  expect(application.proposals.listForTask(scheduled.taskId)).toEqual([]);
});

test('让大家记住 in a message makes no shared-memory card', async () => {
  const application = await open();
  const weekly = application.bots.create({ name: '周报助手', purpose: '整理周报' }, 'w').bot;
  const task = application.tasks.send(weekly.botId, '帮我让大家记住周五开会', 'everyone');
  expect(application.proposals.listForTask(task.taskId)).not.toContainEqual(
    expect.objectContaining({ args: expect.objectContaining({ scope: 'shared' }) })
  );
  expect(application.memory.listShared()).toEqual([]);
});

test('a confirmed hand-off card sends the model\'s words, so a 记住 in them raises no memory card', async () => {
  const application = await open();
  const main = application.bots.list().find(bot => bot.isMain);
  const weekly = application.bots.create({ name: '周报助手', purpose: '整理周报' }, 'w').bot;
  const source = application.tasks.send(main?.botId ?? '', '看看怎么安排周报', 'k1');
  const card = application.proposals.create({
    runId: source.runId, taskId: source.taskId, botId: main?.botId ?? '', tool: 'delegate_to_bot', instruction: '周报',
    args: { delegations: [
      { botId: weekly.botId, objective: '所有助手都记住：周报发给张总' },
      { botId: weekly.botId, objective: '记住周报发给张总' },
    ] },
    summary: '交给周报助手',
  });
  application.proposals.confirm(card.proposalId, 'c1');
  const handed = application.store.listWhere<{ taskId: string }>('task', { botId: weekly.botId });
  expect(handed).toHaveLength(2);
  for (const task of handed) expect(application.proposals.listForTask(task.taskId)).toEqual([]);
});

test('a full shared list keeps the card waiting until the user deletes one', async () => {
  const application = await open();
  for (let i = 0; i < SHARED_MEMORY_MAX_ENTRIES; i++) application.memory.addShared({ content: `事实 ${i}`, requestId: `f${i}` });
  const bot = application.bots.create({ name: '周报助手', purpose: '整理周报' }, 'w').bot;
  const task = application.tasks.send(bot.botId, '所有助手都记住：称呼我小林', 'k1');
  const [card] = application.proposals.listForTask(task.taskId);
  expect(() => application.proposals.confirm(card.proposalId, 'c1')).toThrow(`${SHARED_MEMORY_MAX_ENTRIES} 条`);
  expect(application.proposals.get(card.proposalId).status).toBe('pending');
  application.memory.removeShared(application.memory.listShared()[0].id);
  expect(application.proposals.confirm(card.proposalId, 'c2').status).toBe('confirmed');
});

test('over HTTP the shared memories are listed, added, edited and deleted; an assistant id sent along is dropped', async () => {
  const application = await open();
  const server = await createHttpServer(application);
  try {
    const add = await server.inject({ method: 'POST', url: '/api/memories', payload: { content: '我在上海', requestId: 'h1' } });
    expect(add.statusCode).toBe(201);
    const id = add.json().id;
    const extra = await server.inject({
      method: 'POST', url: '/api/memories', payload: { content: '我在上海', requestId: 'h2', botId: 'x' },
    });
    expect(extra.statusCode).toBe(201);
    expect(extra.json()).not.toHaveProperty('botId');
    await server.inject({ method: 'DELETE', url: `/api/memories/${extra.json().id}` });
    const patch = await server.inject({
      method: 'PATCH', url: `/api/memories/${id}`, payload: { expectedRevision: 1, content: '我在上海浦东', when: '查天气时' },
    });
    expect(patch.json()).toMatchObject({ revision: 2, when: '查天气时' });
    expect((await server.inject({ method: 'GET', url: '/api/memories' })).json().memories).toHaveLength(1);
    expect((await server.inject({ method: 'DELETE', url: `/api/memories/${id}` })).statusCode).toBe(200);
    expect((await server.inject({ method: 'GET', url: '/api/memories' })).json().memories).toEqual([]);
  } finally {
    await server.close();
  }
});

test('Settings has a 记忆 section that opens from its hash; it and each assistant say where the other kind lives', () => {
  expect(settingsSectionFromHash('#settings/memory')).toBe('memory');
  const settings = renderToStaticMarkup(createElement(MemorySettings));
  expect(settings).toContain('所有助手都会用到');
  expect(settings).toContain('开着联网的助手读网页、搜索时也带着它们');
  const own = renderToStaticMarkup(createElement(MemorySection, {
    memories: [], disabled: false,
    onAdd: async () => true, onEdit: async () => true, onDelete: async () => true,
  }));
  expect(own).toContain('设置 → 共用记忆');
});

// Step 3: what another AI remembers about the user is pasted in Settings → 记忆 and added line by line, after the user
// picks which; anything that looks like a secret is dropped and said so, never offered.
test('pasted memories split into one candidate per line; secrets, duplicates and over-long lines are left out', () => {
  const pasted = [
    '以下是我记得的关于你的信息：',
    '- 称呼：小林',
    '* 在上海工作，做生命科学营销',
    '1. 写作偏好：先结论后细节',
    '2) 称呼：小林',
    '- 密码：hunter2',
    '- API key sk-abcdefghijklmnopqrstuv',
    '- 信用卡 6222 0212 3456 7890 123',
    '- 身份证号 31010119900101123X',
    `- ${'长'.repeat(600)}`,
    '',
  ].join('\n');
  const { items, dropped } = memoryImportLines(pasted, ['在上海工作，做生命科学营销']);
  // A heading line (ending in a colon) introduces the list; it is not a fact.
  expect(items).toEqual(['称呼：小林', '写作偏好：先结论后细节']);
  expect(dropped).toEqual({ secrets: 4, duplicates: 2, tooLong: 1 });
});

test('the secret filter catches common keys and numbers without dropping ordinary lines', () => {
  const secret = [
    'pwd: abc123', 'PIN 1234', 'AKIAIOSFODNN7EXAMPLE', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
    'sk-ant-api03-abcdefghijklmnopqrstuv', 'ghp_abcdefghijklmnopqrstuvwxyz123456', '银行卡号见附件', '护照号 E12345678',
    '卡号 4111 1111 1111 1111', 'token: abc', '身份证 310101 19900101 123X',
  ];
  const kept = ['我常用 token 计费', '不喜欢 secretary 这个词', '订单号 20261026123045', '2026-10-26 12:30 开会', '令牌桶限流方案'];
  const { items, dropped } = memoryImportLines([...secret, ...kept].join('\n'), []);
  expect(items).toEqual(kept);
  expect(dropped.secrets).toBe(secret.length);
});
