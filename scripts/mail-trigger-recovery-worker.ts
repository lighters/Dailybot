import { connect as connectTcp } from 'node:net';
import { openApplication } from '../src/app/bootstrap.js';
import type { BotRoutine } from '../src/bots/workspace.js';
import type { TestHooks } from '../src/runtime/pi-adapter.js';
import { MAIL_CURSOR, MAIL_EVENT } from '../src/routines/triggers.js';

// seed: connect the fake mailbox, make a mail-triggered plan, take the folder's end, then poll the mail the parent
// adds and stop at `stage`. recover: poll again and finish whatever the seed left.
const [mode, dataDir, stage, port, user, password] = process.argv.slice(2);
function barrier(id: string) {
  process.send?.({ event: 'boundary', stage, id });
  // Stop the whole process at the durable boundary; the parent performs SIGKILL.
  process.kill(process.pid, 'SIGSTOP');
}
let polls = 0;
const hooks: TestHooks = mode !== 'seed' ? {}
  : stage === 'afterMailPoll'
    // The first poll only takes the folder's end; the second one read the parent's new mail.
    ? { afterMailPoll: id => { if (++polls === 2) barrier(id); } }
    : { afterMailAdmission: barrier };
const app = await openApplication({
  dataDir,
  delayMs: 10,
  testSimulation: true,
  testHooks: hooks,
  connectorSocket: ({ host, port: to }) => connectTcp(to, host),
});
try {
  if (mode === 'seed') {
    setInterval(() => {}, 1000);
    await app.connectors.install('imap', { host: '127.0.0.1', port, user, password });
    const bot = app.bots.create({ name: '纪要助手', purpose: '整理会议纪要' }, 'mail-recovery-bot').bot;
    await app.connectors.setGrant(bot.botId, 'imap', ['INBOX']);
    const routine = app.workspace.createRoutine(bot.botId, {
      name: '会议纪要', prompt: '把新到的会议邮件整理成纪要', requestId: 'mail-recovery-routine',
      trigger: { source: 'imap', mailbox: 'INBOX', to: '+minutes' },
    });
    const goal = app.goals.create({
      botId: bot.botId, title: '原纪要目标', doneWhen: '用户确认', deliverable: '纪要', nextStep: '整理邮件',
      sourceTaskId: 'synthetic-source',
    }, 'mail-goal-first');
    app.goals.link(goal.goalId, goal.revision, routine.id, true);
    await app.workspace.mailTriggers!.poll(routine.id);
    process.once('message', () => void app.workspace.mailTriggers!.poll(routine.id));
    process.send?.({ event: 'seeded', routineId: routine.id });
  } else {
    const routine = app.store.list<BotRoutine>('bot-routine')[0];
    const first = app.goals.list().find(goal => goal.title === '原纪要目标')!;
    if (first.routineIds?.includes(routine.id)) app.goals.link(first.goalId, first.revision, routine.id, false);
    const second = app.goals.create({
      botId: routine.botId, title: '新纪要目标', doneWhen: '用户确认', deliverable: '纪要', nextStep: '整理邮件',
      sourceTaskId: 'synthetic-source',
    }, 'mail-goal-second');
    const current = app.goals.get(second.goalId);
    if (!current.routineIds?.includes(routine.id)) app.goals.link(current.goalId, current.revision, routine.id, true);
    await app.workspace.mailTriggers!.poll(routine.id);
    const runs = app.tasks.list(routine.botId).filter(task => task.origin === 'routine');
    for (const run of runs) await app.waitForTask(run.taskId);
    process.send?.({ event: 'recovered',
      expectedAssignment: { goalId: stage === 'afterMailPoll' ? second.goalId : first.goalId, revision: 2 },
      runs: app.tasks.list(routine.botId).filter(task => task.origin === 'routine'),
      events: app.store.list(MAIL_EVENT), cursor: app.store.get(MAIL_CURSOR, routine.id),
      replies: runs.map(run => app.tasks.chat(routine.botId).filter(m => m.taskId === run.taskId && m.role === 'assistant').length) });
    await app.close(); process.disconnect?.();
  }
} catch (error) { await app.close(); throw error; }
