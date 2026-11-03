import { afterEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BotService } from '../src/bots/service.js';
import { ProductStore } from '../src/storage/product-store.js';
import { TaskService } from '../src/tasks/service.js';
import { PiAdapter, type TestHooks } from '../src/runtime/pi-adapter.js';
import { Dispatcher, RECOVERY_RETRY_BASE_MS, RECOVERY_RETRY_MAX_MS } from '../src/tasks/dispatcher.js';
import type { RuntimePort } from '../src/runtime/port.js';
import type { TaskRecord } from '../src/contracts/domain.js';

const fixtures: { dispatcher: Dispatcher; store: ProductStore; dir: string }[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const { dispatcher, store, dir } of fixtures.splice(0)) {
    try {
      await dispatcher.close();
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

async function fixture(hooks: TestHooks = {}, port?: RuntimePort) {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-dispatcher-retry-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const runtime = port ?? await PiAdapter.open(join(dir, 'runtime.sqlite'), store, tasks, hooks, bots);
  let clock = Date.parse('2099-01-01T00:00:00.000Z');
  // Keep the regression runnable against the old four-argument constructor.
  const dispatcher: Dispatcher = Reflect.construct(Dispatcher, [tasks, runtime, store, hooks, () => new Date(clock)]);
  fixtures.push({ dispatcher, store, dir });
  const bot = bots.create({ name: '测试助手', purpose: '离线验证恢复' }, 'retry-bot').bot;
  const send = (requestId: string) => tasks.send(bot.botId, '请回答这条测试消息', requestId);
  const drain = async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
  };
  return { store, tasks, runtime, dispatcher, send, drain, advance: (ms: number) => { clock += ms; } };
}

function runtimeFixture(run: RuntimePort['run']): RuntimePort {
  return { run, cancel: async () => {}, mappingCount: async () => 0, close: async () => {} };
}

const success = { conversationId: 'stable-conversation', status: 'succeeded' as const, response: '已保存回复', error: '' };

test('persisted recovery deadline prevents execution before its due time', async () => {
  let runs = 0;
  const f = await fixture({ afterConversation: () => { runs++; } });
  const task = f.send('future');
  f.tasks.patch(task.taskId, {
    recoveryRetry: { attempt: 1, nextAttemptAt: '2099-01-01T00:00:01.000Z', stage: 'runtime' },
    phase: '等待恢复重试',
  });
  f.dispatcher.tick();
  await f.drain();
  expect(f.tasks.get(task.taskId).status).toBe('queued');
  expect(runs).toBe(0);
});

test('persistent runtime faults back off exponentially to the cap and do not hot loop', async () => {
  let runs = 0;
  const f = await fixture({}, runtimeFixture(async () => {
    runs++;
    throw new Error('private /secret/path token');
  }));
  const task = f.send('fault');
  expect(RECOVERY_RETRY_BASE_MS).toBe(1000);
  expect(RECOVERY_RETRY_MAX_MS).toBe(60000);
  const delays = [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000];
  let elapsed = 0;
  for (const [index, delay] of delays.entries()) {
    f.dispatcher.tick();
    await f.drain();
    const current = f.tasks.get(task.taskId);
    expect(current.recoveryRetry).toEqual({
      attempt: index + 1,
      nextAttemptAt: new Date(Date.parse('2099-01-01T00:00:00.000Z') + elapsed + delay).toISOString(),
      stage: 'runtime',
    });
    expect(current.phase).toBe('等待恢复重试');
    expect(current.error).toBe('执行暂时中断，正在等待恢复重试');
    for (let tick = 0; tick < 20; tick++) f.dispatcher.tick();
    await f.drain();
    expect(runs).toBe(index + 1);
    f.advance(delay - 1);
    f.dispatcher.tick();
    await f.drain();
    expect(runs).toBe(index + 1);
    f.advance(1);
    elapsed += delay;
  }
});

test('projection retry reuses durable Faux result and stable identities when the deadline arrives', async () => {
  let fail = true;
  const f = await fixture({ beforeProjection: () => {
    if (fail) throw new Error('private projection');
  } });
  const original = f.send('projection');
  f.dispatcher.tick();
  await vi.waitFor(() => expect(f.tasks.get(original.taskId).recoveryRetry?.stage).toBe('projection'));
  const waiting = f.tasks.get(original.taskId);
  expect(waiting.error).toBe('结果保存暂时中断，正在等待恢复重试');
  const calls = f.store.calls(original.runId);
  expect(calls).toBeGreaterThan(0);
  fail = false;
  f.dispatcher.tick();
  await f.drain();
  expect(f.tasks.get(original.taskId).status).toBe('running');
  f.advance(1000);
  const done = await f.dispatcher.wait(original.taskId);
  expect(done.status).toBe('succeeded');
  expect(done.runId).toBe(original.runId);
  expect(done.conversationId).toBe(waiting.conversationId);
  expect(done.recoveryRetry).toBeUndefined();
  expect(await f.runtime.mappingCount()).toBe(1);
  expect(f.store.calls(original.runId)).toBe(calls);
  expect(f.tasks.list()).toHaveLength(1);
});

test('normal returned model failure settles once without recovery retry', async () => {
  let runs = 0;
  const f = await fixture({}, runtimeFixture(async () => {
    runs++;
    return { ...success, status: 'failed', response: '', error: '模型连接失败，请检查后重试' };
  }));
  const task = f.send('model-failure');
  const done = await f.dispatcher.wait(task.taskId);
  expect(done.status).toBe('failed');
  expect(done.recoveryRetry).toBeUndefined();
  f.advance(60000);
  f.dispatcher.tick();
  await f.drain();
  expect(runs).toBe(1);
});

test('cancelled waiting task stays cancelled after deadline and never runs again', async () => {
  let runs = 0;
  const f = await fixture({}, runtimeFixture(async () => { runs++; throw new Error('fault'); }));
  const task = f.send('cancel');
  f.dispatcher.tick();
  await f.drain();
  await f.dispatcher.cancel(task.taskId);
  f.advance(60000);
  f.dispatcher.tick();
  await f.drain();
  expect(f.tasks.get(task.taskId).status).toBe('cancelled');
  expect(f.tasks.get(task.taskId).recoveryRetry).toBeUndefined();
  expect(runs).toBe(1);
});

test('cancellation intent wins over a concurrent runtime rejection without reviving recovery', async () => {
  let rejectRun: ((reason: Error) => void) | undefined;
  const gate = new Promise<never>((_resolve, reject) => { rejectRun = reject; });
  const f = await fixture({}, runtimeFixture(() => gate));
  const task = f.send('cancel-race');
  f.dispatcher.tick();
  f.tasks.requestCancel(task.taskId);
  rejectRun!(new Error('runtime interrupted after cancellation'));
  await f.drain();
  await f.dispatcher.cancel(task.taskId);
  expect(f.tasks.get(task.taskId).status).toBe('cancelled');
  expect(f.tasks.get(task.taskId).recoveryRetry).toBeUndefined();
});

test('one due recovery runs concurrently while ordinary admissions are not blocked', async () => {
  const started: string[] = [];
  let release: (() => void) | undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({}, runtimeFixture(async task => {
    started.push(task.taskId);
    if (task.recoveryRetry) await gate;
    return success;
  }));
  const first = f.send('recovery-one');
  const second = f.send('recovery-two');
  for (const task of [first, second]) {
    f.tasks.patch(task.taskId, {
      recoveryRetry: { attempt: 1, nextAttemptAt: '2099-01-01T00:00:01.000Z', stage: 'runtime' },
    });
  }
  const ordinary = f.send('ordinary');
  f.dispatcher.tick();
  await f.drain();
  expect(started).toEqual([ordinary.taskId]);
  f.advance(1000);
  f.dispatcher.tick();
  await f.drain();
  f.dispatcher.tick();
  expect(started).toEqual([ordinary.taskId, first.taskId]);
  const fresh = f.send('fresh');
  expect((await f.dispatcher.wait(fresh.taskId)).status).toBe('succeeded');
  expect(started).not.toContain(second.taskId);
  release!();
  await f.drain();
  expect((await f.dispatcher.wait(second.taskId)).status).toBe('succeeded');
});

test('recovery admits a waiting descendant before its parent so the single slot cannot deadlock', async () => {
  const started: string[] = [];
  let releaseChild: (() => void) | undefined;
  const gate = new Promise<void>(resolve => { releaseChild = resolve; });
  const f = await fixture({}, runtimeFixture(async task => {
    started.push(task.taskId);
    if (task.parentTaskId) await gate;
    else await f.tasks.waitForSettled(child.taskId, AbortSignal.timeout(1000));
    return success;
  }));
  const parent = f.send('parent-recovery');
  const child = f.send('child-recovery');
  f.tasks.patch(child.taskId, { parentTaskId: parent.taskId });
  for (const task of [parent, child]) {
    f.tasks.patch(task.taskId, {
      recoveryRetry: { attempt: 1, nextAttemptAt: '2099-01-01T00:00:01.000Z', stage: 'runtime' },
    });
  }
  f.advance(1000);
  f.dispatcher.tick();
  await f.drain();
  try {
    expect(started).toEqual([child.taskId]);
  } finally {
    releaseChild!();
  }
  await f.drain();
  expect((await f.dispatcher.wait(parent.taskId)).status).toBe('succeeded');
  expect(started).toEqual([child.taskId, parent.taskId]);
});

test('a running recovery parent yields its repair slot when a newly admitted child needs retry', async () => {
  const started: string[] = [];
  let childId = '';
  let childRuns = 0;
  const f = await fixture({}, runtimeFixture(async task => {
    started.push(task.taskId);
    if (!task.parentTaskId) {
      const child = f.send('dynamic-child');
      childId = child.taskId;
      f.tasks.patch(childId, { parentTaskId: task.taskId });
      await f.tasks.waitForSettled(childId, AbortSignal.timeout(1000));
    } else if (++childRuns === 1) {
      throw new Error('child infrastructure fault');
    }
    return success;
  }));
  const parent = f.send('dynamic-parent');
  f.tasks.patch(parent.taskId, {
    recoveryRetry: { attempt: 1, nextAttemptAt: '2099-01-01T00:00:00.000Z', stage: 'runtime' },
  });
  f.dispatcher.tick();
  await f.drain();
  f.dispatcher.tick();
  await f.drain();
  expect(f.tasks.get(childId).recoveryRetry?.attempt).toBe(1);
  for (let tick = 0; tick < 10; tick++) f.dispatcher.tick();
  await f.drain();
  expect(childRuns).toBe(1);
  f.advance(1000);
  expect((await f.dispatcher.wait(parent.taskId)).status).toBe('succeeded');
  expect(started).toEqual([parent.taskId, childId, childId]);
  expect(f.tasks.get(childId).status).toBe('succeeded');
});

test('a pre-runtime patch fault is caught and persisted as runtime recovery', async () => {
  let runs = 0;
  const f = await fixture({}, runtimeFixture(async () => { runs++; return success; }));
  const task = f.send('patch-fault');
  const put = f.store.put.bind(f.store);
  let fail = true;
  vi.spyOn(f.store, 'put').mockImplementation((kind, id, value) => {
    if (kind === 'task' && id === task.taskId && fail) {
      fail = false;
      throw new Error('write interrupted');
    }
    put(kind, id, value);
  });
  f.dispatcher.tick();
  await f.drain();
  expect(f.tasks.get(task.taskId).recoveryRetry?.stage).toBe('runtime');
  expect(runs).toBe(0);
});

test('failed retry persistence is surfaced, blocks only that task and never pretends to have backed off', async () => {
  const f = await fixture({}, runtimeFixture(async task => {
    if (task.prompt === 'fault') throw new Error('runtime fault');
    return success;
  }));
  const task = f.send('write-fault');
  f.tasks.patch(task.taskId, { prompt: 'fault' });
  const put = f.store.put.bind(f.store);
  vi.spyOn(f.store, 'put').mockImplementation((kind, id, value) => {
    const record = value as TaskRecord;
    if (kind === 'task' && id === task.taskId && record.recoveryRetry) throw new Error('存储不可写');
    put(kind, id, value);
  });
  const waiting = f.dispatcher.wait(task.taskId);
  await expect(waiting).rejects.toThrow('任务恢复状态保存失败');
  expect(f.tasks.get(task.taskId).recoveryRetry).toBeUndefined();
  expect(f.dispatcher.hasRecoveryFailure()).toBe(true);
  await expect(f.dispatcher.wait(task.taskId)).rejects.toThrow('任务恢复状态保存失败');
  const ordinary = f.send('unaffected');
  expect((await f.dispatcher.wait(ordinary.taskId)).status).toBe('succeeded');
  await expect(f.dispatcher.close()).rejects.toThrow('任务恢复状态保存失败');
  const [entry] = fixtures.splice(fixtures.findIndex(item => item.dispatcher === f.dispatcher), 1);
  f.store.close();
  rmSync(entry.dir, { recursive: true, force: true });
});
