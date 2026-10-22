import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { openApplication } from '../../src/app/bootstrap.js';
import type { BotRoutine } from '../../src/bots/workspace.js';
const dir = process.argv[2];
// Synthetic data must never land in the service's own directories (the shared one or any environment under it).
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-routine-failures.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
// Runs never start on their own here; each is failed by hand, as a plan whose source is gone would fail.
const app = await openApplication({ dataDir: dir, delayMs: 60_000 });
const bot = app.bots.create({ name: '晨报助手', purpose: '出项目晨报（合成）' }, 'seed-failures-bot').bot;
const routine = app.workspace.createRoutine(bot.botId, {
  name: '项目晨报（合成）', prompt: '出今天的项目晨报', schedule: { kind: 'interval', intervalMinutes: 60 }, requestId: 'seed-failures',
});
for (const n of [1, 2, 3]) {
  const run = app.workspace.runRoutineNow(bot.botId, routine.id, `seed-failure-${n}`);
  app.tasks.finish(run.taskId, 'failed', undefined, '合成：资料来源无法读取');
}
const stored = app.store.get<BotRoutine>('bot-routine', routine.id)!;
app.workspace.tick(Date.parse(stored.nextRunAt!) + 1);
// A plan due while today's live budget is spent: the scheduler keeps it running and only notes the wait. Faux never
// spends live budget, so the note is written as the scheduler would write it.
const waiting = app.workspace.createRoutine(bot.botId, {
  name: '周报（合成）', prompt: '出本周周报', schedule: { kind: 'interval', intervalMinutes: 60 }, requestId: 'seed-waiting',
});
app.store.put('bot-routine', waiting.id, { ...app.store.get<BotRoutine>('bot-routine', waiting.id)!, lastError: '等待每日模型预算恢复' });
console.log(JSON.stringify({ bot: bot.botId, routine: routine.id, paused: app.store.get<BotRoutine>('bot-routine', routine.id)!.paused }));
await app.close();
