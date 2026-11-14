import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';

const dir = await realpath(resolve(process.argv[2] ?? ''));
assert(dir.startsWith((await realpath(tmpdir())) + sep), 'Use only temporary synthetic data');
const app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
app.workspace.close();
try {
  assert.equal(app.models.selection().mode, 'simulation');
  const make = (letter: string) => {
    const bot = app.bots.create({ name: `详情助手${letter}`, purpose: '合成读取状态验收' }, `details-${letter}`).bot;
    const plan = app.workspace.createRoutine(bot.botId, {
      name: `持久计划${letter}`, prompt: `整理合成资料${letter}`, intervalMinutes: 10080, requestId: `plan-${letter}`,
    });
    const note = app.library.import(bot.botId, {
      requestId: `note-${letter}`, fileName: `合成资料${letter}.md`, content: `只属于助手${letter}的合成正文`,
    });
    const memory = app.memory.add(bot.botId, { requestId: `memory-${letter}`, content: `合成记忆${letter}` });
    return { botId: bot.botId, botName: bot.name, planId: plan.id, planName: plan.name, noteId: note.id, memoryId: memory.id };
  };
  const a = make('A');
  const b = make('B');
  const empty = app.bots.create({ name: '空详情助手', purpose: '确认成功空快照' }, 'details-empty').bot;
  console.log(JSON.stringify({ a, b, empty: { botId: empty.botId, botName: empty.name } }));
} finally {
  await app.close();
}
