import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { BotMemory } from '../src/contracts/domain.js';
import { frozenMemories } from '../src/contracts/memory.js';
import { decideAction } from '../src/bots/action-guard.js';
import { buildModelInput } from '../src/runtime/instructions.js';
import { memoryMetadata } from '../web/src/MemoryEditor.js';

let dir: string;
let app: Application;
let api: Awaited<ReturnType<typeof createHttpServer>>;
let botId: string;
let url: string;
const base = { content: '本周例会改到周四', when: '写纪要时', requestId: 't' };
const temporary = { kind: 'temporary', until: '2099-01-01' } as const;
const fact = { kind: 'fact', on: '2025-05-01' } as const;
const post = (payload: Record<string, unknown>, path = url) => api.inject({ method: 'POST', url: path, payload });
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-layered-'));
  app = await openApplication({ dataDir: dir, testSimulation: true, delayMs: 1 });
  api = await createHttpServer(app);
  botId = app.bots.create({ name: '例会助手' }, 'bot').bot.botId;
  url = '/api/bots/' + botId + '/memories';
});
afterEach(async () => {
  await api.close();
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

test('day boundaries are inclusive in Shanghai, expired notes remain editable, dated facts stay distinct', async () => {
  const old = app.memory.add(botId, { content: '用中文写', requestId: 'old' });
  const saved = (await post({ ...base, layer: temporary })).json<BotMemory>();
  expect(saved.layer).toEqual(temporary);
  expect(saved.when).toBe(base.when);
  const dated = (await post({ content: '已确认负责人为李立', layer: fact, requestId: 'f' })).json<BotMemory>();
  const shared = (await post({ ...base, layer: temporary }, '/api/memories')).json<BotMemory>();
  const own = app.memory.list(botId);
  const before = frozenMemories([shared], own, new Date('2099-01-01T15:59:59.999Z'));
  expect(before).toHaveLength(4);
  expect(before.find(m => m.id === shared.id)).toMatchObject({ shared: true, layer: temporary });
  const after = frozenMemories([shared], own, new Date('2099-01-01T16:00:00Z'));
  expect(after).toEqual([
    { id: old.id, content: old.content, revision: 1 },
    { id: dated.id, content: dated.content, revision: 1, layer: fact },
  ]);
  expect(memoryMetadata(saved)).toContain('2099-01-01');
  expect(memoryMetadata(dated)).toContain('2025-05-01');
  expect(app.memory.list(botId)).toHaveLength(3);
  const regular = app.tasks.send(botId, '整理纪要', 'regular');
  expect(buildModelInput(regular)).toContain('"until":"2099-01-01"');
  const other = app.bots.create({ name: '其他' }, 'other').bot.botId;
  expect(app.tasks.send(other, '整理纪要', 'other').memoryContext?.map(m => m.id)).toEqual([shared.id]);
});

test('expiry is enforced during admission and after restart without making deleted entries reappear on correction', async () => {
  const entry = app.memory.add(botId, { ...base, layer: temporary });
  app.store.put('bot-memory', entry.id, { ...entry, layer: { kind: 'temporary', until: '2000-01-01' } });
  await api.close();
  await app.close();
  app = await openApplication({ dataDir: dir, testSimulation: true, delayMs: 1 });
  api = await createHttpServer(app);
  expect(memoryMetadata(app.memory.list(botId)[0])).toContain('已到期');
  const keep = app.memory.add(botId, { content: '有待办时单列', layer: fact, requestId: 'keep' });
  const source = app.tasks.send(botId, '这周写清时间', 'source');
  expect(source.memoryContext?.map(m => m.id)).toEqual([keep.id]);
  app.memory.remove(botId, keep.id);
  const next = app.tasks.steer(botId, source.taskId, 1, '用中文', 'steer');
  expect(next.memoryContext ?? []).toEqual([]);
  expect(buildModelInput(next)).not.toContain(keep.content);
  expect(buildModelInput(source)).toContain(keep.content);
  await app.dispatcher.cancel(source.taskId);
});

test('a layer is part of an idempotent write, and older editors preserve it', async () => {
  const entry = (await post({ ...base, layer: temporary })).json<BotMemory>();
  expect((await post({ ...base, layer: fact })).statusCode).toBe(409);
  const path = url + '/' + entry.id;
  const revise = (changes: object) => api.inject({ method: 'PATCH', url: path, payload: { content: '改期', ...changes } });
  expect((await revise({ expectedRevision: 1 })).json().layer).toEqual(temporary);
  expect((await revise({ expectedRevision: 1, layer: fact })).statusCode).toBe(409);
  expect((await revise({ expectedRevision: 2, layer: fact })).json().layer).toEqual(fact);
  const general = (await revise({ expectedRevision: 3, layer: { kind: 'profile' } })).json<BotMemory>();
  expect(general.layer).toEqual({ kind: 'profile' });
  expect(general.when).toBe(base.when);
});

test('an invalid layer cannot silently become permanent, even in shared settings', async () => {
  for (const layer of [
    { kind: 'temporary' }, { kind: 'temporary', until: '2099-02-29' }, { kind: 'temporary', until: '2020-01-01' },
    { kind: 'fact' }, { kind: 'fact', on: '2099-07-01' }, { kind: 'profile', until: '2099-01-01' }, { kind: 'other' },
  ]) {
    for (const path of [url, '/api/memories']) {
      const result = await post({ ...base, layer }, path);
      expect(result.statusCode, JSON.stringify(layer)).toBe(400);
    }
  }
  expect(app.memory.listShared()).toHaveLength(0);
  expect(app.memory.list(botId)).toHaveLength(0);
});

test('a one-off change neither proposes a permanent preference nor mutates the plan', () => {
  for (const prompt of ['这周改周四', '本次例会提醒改到周四', '这一次把周报计划调整到周四', '请记住这次用英文']) {
    const task = app.tasks.send(botId, prompt, 'ask-' + prompt);
    const proposal = app.proposals.proposeMemory(task.taskId, { content: prompt, instruction: prompt });
    expect(proposal).toMatchObject({ rejected: true });
    expect(app.proposals.listForTask(task.taskId)).toEqual([]);
    expect(decideAction('routine.update', prompt, prompt).kind).toBe('reject');
  }
  const permanent = '把周报计划以后都改为每周四九点';
  expect(decideAction('routine.update', permanent, permanent).kind).toBe('propose');
  const request = '从这周起，每周五下午给我发一份报告';
  expect(decideAction('routine.create', request, request).kind).not.toBe('reject');
});
