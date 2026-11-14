import { afterEach, expect, test, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { TaskRecord } from '../src/contracts/domain.js';

let dir: string | undefined;
let app: Application | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('unpersistable recovery is unhealthy and failed close still releases the host lock and store', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-recovery-health-'));
  app = await openApplication({
    dataDir: dir,
    delayMs: 1,
    testSimulation: true,
    testHooks: { beforeProjection: () => { throw new Error('private infrastructure failure'); } },
  });
  const put = app.store.put.bind(app.store);
  vi.spyOn(app.store, 'put').mockImplementation((kind, id, value) => {
    if (kind === 'task' && (value as TaskRecord).recoveryRetry) throw new Error('private storage failure');
    put(kind, id, value);
  });
  const task = app.tasks.send(app.bots.list()[0].botId, '恢复健康验收', 'recovery-health');
  await expect(app.waitForTask(task.taskId)).rejects.toThrow('任务恢复状态保存失败');
  const report = app.hostHealth();
  expect(report.ok).toBe(false);
  expect(report.reasons).toContain('任务恢复状态无法保存，请检查存储后重启 Dailybot');
  expect(JSON.stringify(report)).not.toContain('private');
  vi.restoreAllMocks();
  const closing = app;
  app = undefined;
  await expect(closing.close()).rejects.toThrow('任务恢复状态保存失败');
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  expect((await app.waitForTask(task.taskId)).status).toBe('succeeded');
  expect(app.hostHealth().ok).toBe(true);
});
