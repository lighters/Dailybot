import { openApplication } from '../src/app/bootstrap.js';
import type { DigestItem } from '../src/contracts/digest.js';

const [mode, dataDir, taskId] = process.argv.slice(2);
if (mode !== 'seed' && mode !== 'recover') throw new Error('Expected seed or recover mode');
const KEEP_ALIVE_MS = 1000;
const DISPATCH_DELAY_MS = 60_000;
const keepAlive = setInterval(() => {}, KEEP_ALIVE_MS);
const items: DigestItem[] = [{
  topic: '恢复演练', title: '合成发布', body: '已提交的正文', why: '验证发布后的恢复',
  source: { url: 'https://example.com/recovery', firsthand: true, verified: true },
}];

function send(value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!process.send) return reject(new Error('Digest worker requires an IPC parent'));
    process.send(value, undefined, undefined, error => error ? reject(error) : resolve());
  });
}

const app = await openApplication({ dataDir, delayMs: DISPATCH_DELAY_MS, testSimulation: true });
try {
  if (mode === 'seed') {
    const bot = app.bots.create({ name: '动态恢复助手', purpose: '离线恢复演练' }, 'digest-bot').bot;
    const task = app.tasks.send(bot.botId, '整理合成动态', 'digest-request');
    app.tasks.publishDigest(task.taskId, items);
    // Same run acquires new evidence after publication. Replaying must keep the original unverified result.
    app.store.put('web-evidence', 'recovery-page', {
      evidenceId: 'recovery-page', taskId: task.taskId, botId: bot.botId,
      url: items[0].source.url, finalUrl: items[0].source.url,
      title: '合成页面', hash: 'synthetic', excerpt: '', readAt: new Date().toISOString(),
    });
    await send({ event: 'boundary', taskId: task.taskId, digest: app.tasks.get(task.taskId).digest });
    process.kill(process.pid, 'SIGSTOP');
    await new Promise<void>(() => {});
  } else {
    const task = app.tasks.get(taskId);
    const replay = app.tasks.publishDigest(taskId, items);
    const repeated = app.tasks.send(task.botId, '整理合成动态', 'digest-request');
    let changedRefused = false;
    try {
      app.tasks.publishDigest(taskId, [{ ...items[0], source: { ...items[0].source, verified: false } }]);
    } catch {
      changedRefused = true;
    }
    app.tasks.finish(taskId, 'succeeded', '合成动态已保存。');
    const evidence = {
      event: 'recovered', task: app.tasks.get(taskId), replayDigest: replay.digest,
      repeatedTaskId: repeated.taskId, changedRefused,
      tasks: app.tasks.list(task.botId).map(record => record.taskId),
      messages: app.tasks.chat(task.botId).map(message => ({ role: message.role, taskId: message.taskId })),
      outbox: app.store.db.prepare('SELECT run_id,task_id,state FROM outbox WHERE task_id=?').all(taskId),
    };
    await app.close();
    clearInterval(keepAlive);
    await send(evidence);
    process.disconnect?.();
  }
} catch (error) {
  clearInterval(keepAlive);
  await app.close();
  throw error;
}
