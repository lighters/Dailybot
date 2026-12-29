import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { canSteer, type ChatMessage, type TaskRecord } from '../src/contracts/domain.js';
import { allToolSpecs, visibleToolNames } from '../src/tools/registry.js';

let app: Application;
let api: Awaited<ReturnType<typeof createHttpServer>>;
let dir: string;
let botId: string;
let release: () => void;
let reached: Promise<void>;
let holdStop: string | undefined;
let holdNew = false;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-steering-'));
  let entered!: () => void;
  reached = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  app = await openApplication({
    dataDir: dir, testSimulation: true, delayMs: 2,
    testHooks: { afterCancelIntent: id => id === holdStop ? gate : undefined, beforeFauxReply: async id => {
      if (app.tasks.get(id).prompt === '项目例会在周三' || holdNew && app.tasks.get(id).steerFrom) {
        entered();
        await gate;
      }
    } },
  });
  api = await createHttpServer(app);
  botId = app.bots.create({ name: '纪要助手' }, 'bot').bot.botId;
});
afterEach(async () => {
  holdNew = false;
  release();
  await api.close();
  await app.close();
  await rm(dir, { recursive: true, force: true });
});
const begin = () => app.tasks.send(botId, '项目例会在周三', 'first');
const change = (source: TaskRecord, body = {}, bot = botId) => api.inject({
  method: 'POST', url: `/api/bots/${bot}/tasks/${source.taskId}/steer`,
  payload: { content: '改成周四，只保留日期', revision: source.revision, requestId: 'change', ...body },
});
const done = (id: string) => app.waitForTask(id);
const replies = () => app.tasks.chat(botId).filter(m => m.role === 'assistant');

test('a correction stops the running request before dispatching its read-only successor and suppresses late output', async () => {
  const source = begin();
  await reached;
  const response = await change(source);
  expect(response.statusCode, response.body).toBe(202);
  const next = response.json<TaskRecord>();
  expect(next.steerFrom).toBe(source.taskId);
  expect(next.revision).toBe(2);
  expect(next.maxRequests).toBe(source.maxRequests - app.store.calls(source.taskId));
  expect(next.prompt).toContain('项目例会在周三');
  expect(next.prompt).toContain('改成周四');
  expect(app.tasks.get(source.taskId)).toMatchObject({ status: 'cancelled', supersededBy: next.taskId });
  release();
  expect((await done(next.taskId)).status).toBe('succeeded');
  app.tasks.finish(source.taskId, 'succeeded', '迟到的原稿');
  expect(replies().map(m => m.taskId)).toEqual([next.taskId]);
  expect(app.store.taskMessageIds(next.taskId, 'user')).toHaveLength(1);
  expect((await change(source)).json().taskId).toBe(next.taskId);
  expect((await change(source, { content: '其实是周五' })).statusCode).toBe(409);
  expect((await change(source, { requestId: 'race' })).statusCode).toBe(409);
  expect(app.tasks.list(botId)).toHaveLength(2);
  const specs = allToolSpecs();
  const tools = visibleToolNames(app.tasks.get(next.taskId), { live: true, searchAvailable: true }, specs.map(s => s.name));
  expect(tools.has('library_read')).toBe(true);
  expect(specs.filter(s => tools.has(s.name) && s.effect !== 'read')).toEqual([]);
});

test('a new message is independent, and finished requests cannot be taken back by a stale edit', async () => {
  const source = begin();
  await reached;
  const other = app.tasks.send(botId, '请单独查收短信', 'other');
  expect((await done(other.taskId)).status).toBe('succeeded');
  expect(app.tasks.get(source.taskId).status).toBe('running');
  release();
  await done(source.taskId);
  expect((await change(source)).statusCode).toBe(409);
  expect(replies()).toHaveLength(2);
});

test('ownership, conflicting revisions and changes after admission of a side effect fail closed', async () => {
  const source = begin();
  const stranger = app.bots.create({ name: '另一位' }, 'bot2').bot.botId;
  expect((await change(source, {}, stranger)).statusCode).toBe(404);
  expect((await change(source, { revision: 3 })).statusCode).toBe(409);
  expect((await change(source, { content: '   ' })).statusCode).toBe(400);
  expect((await change(source, { appSource: {} })).statusCode).toBe(400);
  await reached;
  app.tasks.patch(source.taskId, { actionStarted: true });
  expect((await change(source)).statusCode).toBe(409);
  expect(app.tasks.get(source.taskId).status).toBe('running');
  expect(app.tasks.list(botId)).toHaveLength(1);
});

test('correction reuses only originally selected materials; recall scrubs every revision', async () => {
  const source = begin();
  await reached;
  const original = app.tasks.get(source.taskId);
  app.memory.add(botId, { content: '新加入的偏好', requestId: 'new' });
  const next = await change(source);
  expect(next.statusCode, next.body).toBe(202);
  const id = next.json().taskId;
  expect(app.tasks.get(id).memoryContext).toEqual(original.memoryContext);
  release();
  await done(id);
  await app.recallMessage(botId, app.store.taskMessageIds(source.taskId, 'user')[0]);
  const read = (await api.inject({ method: 'GET', url: '/api/bots/' + botId + '/chat' })).json();
  expect(read.messages.filter((message: ChatMessage) => message.role === 'user').map((m: ChatMessage) => m.content))
    .toEqual(['', '']);
  expect(read.tasks.map((t: TaskRecord) => t.prompt)).toEqual(['', '']);
  // As in ordinary recall, the assistant's reply stays visible but leaves future context along with both requests.
  const fresh = app.tasks.send(botId, '下一个任务', 'next');
  expect(JSON.stringify(fresh.history)).not.toMatch(/周三|周四/);
  expect(app.tasks.get(id).messageRecalledAt).toBeTruthy();
  expect((await change(source)).json().prompt).toBe('');
});

test('an explicit stop during a correction wins even when it targeted the original card', async () => {
  const source = begin();
  await reached;
  holdStop = source.taskId;
  const next = (await change(source)).json<TaskRecord>();
  expect(next.waitingForStop).toBe(true);
  app.dispatcher.tick();
  expect(app.tasks.get(next.taskId).status).toBe('queued');
  const stop = await api.inject({ method: 'POST', url: '/api/tasks/' + source.taskId + '/cancel' });
  release();
  expect(stop.statusCode).toBe(200);
  expect((await done(next.taskId)).status).toBe('cancelled');
  expect(replies()).toHaveLength(0);
});

test('a restart between accepting a correction and stopping the old job releases the new job once', async () => {
  const source = begin();
  const next = app.tasks.steer(botId, source.taskId, 1, '改成周四，只保留日期', 'change');
  expect(app.tasks.get(source.taskId).cancellationPending).toBe(true);
  expect(next.waitingForStop).toBe(true);
  release();
  await api.close();
  await app.close();
  app = await openApplication({ dataDir: dir, testSimulation: true, delayMs: 1 });
  api = await createHttpServer(app);
  expect((await done(next.taskId)).status).toBe('succeeded');
  expect((await change(source)).json().taskId).toBe(next.taskId);
  expect(replies().map(m => m.taskId)).toEqual([next.taskId]);
  expect(app.tasks.get(source.taskId).cancellationPending).toBe(false);
});

test('when a correction would exceed the budget it leaves the current run alone', async () => {
  const first = begin();
  await reached;
  app.tasks.patch(first.taskId, { maxRequests: app.store.calls(first.taskId) });
  const response = await change(first);
  expect(response.statusCode).toBe(409);
  expect(response.json().error).toContain('预算');
  expect(app.tasks.get(first.taskId).status).toBe('running');
  expect(app.tasks.list(botId)).toHaveLength(1);
});

test('successive corrections retain the original version of each note, and only the last is delivered', async () => {
  const add = (revision: number, content: string) => app.store.put('bot-library', 'week', {
    id: 'week', title: '例会纪要', content, revision, botId, createdAt: new Date().toISOString(),
  });
  add(1, '请带报表');
  const source = begin();
  await reached;
  add(2, '请带合同');
  const second = app.tasks.steer(botId, source.taskId, 1, '改成周四', 'second');
  release();
  await app.dispatcher.cancel(source.taskId);
  const last = app.tasks.steer(botId, second.taskId, 2, '最终改成周五', 'last');
  await app.dispatcher.cancel(second.taskId);
  const saved = await done(last.taskId);
  expect(saved.revision).toBe(3);
  expect(saved.libraryContext).toEqual(source.libraryContext);
  expect(saved.libraryContext?.[0].content).toBe('请带报表');
  expect(saved.prompt).toMatch(/周三[\s\S]+周四[\s\S]+周五/u);
  expect(replies().map(reply => reply.taskId)).toEqual([last.taskId]);
});

test('a stale stop after two successful handovers follows only the selected chain', async () => {
  holdNew = true;
  const first = app.tasks.send(botId, '临时测试', 'first');
  const next = app.tasks.steer(botId, first.taskId, 1, '改为周四', 'edit1');
  await app.dispatcher.cancel(first.taskId);
  const last = app.tasks.steer(botId, next.taskId, 2, '改为周五', 'edit2');
  await app.dispatcher.cancel(next.taskId);
  await reached;
  const other = app.tasks.send(botId, '另一件事', 'other');
  expect(app.tasks.get(first.taskId).cancellationPending).toBe(false);
  expect(app.tasks.get(last.taskId).status).toBe('running');
  const stopping = app.cancelTask(first.taskId);
  release();
  await stopping;
  expect((await done(last.taskId)).status).toBe('cancelled');
  expect((await done(other.taskId)).status).toBe('succeeded');
  expect(replies().map(m => m.taskId)).toEqual([other.taskId]);
});

test('a correction excludes recalled history without picking up later or previously unseen messages', async () => {
  const prior = app.tasks.send(botId, '原文机密', 'prior');
  await done(prior.taskId);
  const visible = app.tasks.send(botId, '需要继续保留的对话', 'visible');
  await done(visible.taskId);
  const source = begin();
  await reached;
  expect(JSON.stringify(source.history)).toContain('原文机密');
  await app.recallMessage(botId, app.store.taskMessageIds(prior.taskId, 'user')[0]);
  const aside = app.tasks.send(botId, '新的无关背景', 'aside');
  await done(aside.taskId);
  const next = (await change(source)).json<TaskRecord>();
  const history = JSON.stringify(app.tasks.get(next.taskId).history);
  expect(history).not.toMatch(/原文机密|新的无关背景/);
  expect(history).toContain('需要继续保留的对话');
  release();
  await done(next.taskId);
});

test('corrections preserve plan context but recheck web access, and only explicit chat sources can be edited', async () => {
  app.workspace.createRoutine(botId, { name: '汇总周报', prompt: '写周报', intervalMinutes: 60, requestId: 'weekly' });
  const skill = app.skills.create({ name: '晨报', whenToUse: '分析', body: '原格式', requestId: 'morning' });
  app.skills.setForBot(botId, [skill.skillId], 0);
  const first = begin();
  await reached;
  expect(first.skillSnapshot).toHaveLength(1);
  app.skills.setForBot(botId, [], 1);
  expect(first.routineContext?.[0]?.name).toEqual('汇总周报');
  expect(canSteer({ ...first, origin: undefined })).toBe(false);
  app.capabilities.update(botId, 0, { web: false });
  const next = (await change(first)).json<TaskRecord>();
  expect(next.capabilities?.web).toBe(false);
  expect(next.skillSnapshot).toEqual([]);
  expect(next.routineContext).toEqual(first.routineContext);
  app.capabilities.update(botId, 1, { web: true });
  const active = app.tasks.get(next.taskId);
  const tools = visibleToolNames(active, { live: true, searchAvailable: true }, allToolSpecs().map(s => s.name));
  expect(tools.has('web_search')).toBe(false);
  expect(tools.has('manage_routine')).toBe(false);
  release();
  await done(next.taskId);
});
