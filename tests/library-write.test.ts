import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { visibleToolNames } from '../src/tools/registry.js';
import { ProposalCard } from '../web/src/ProposalCard';

// R2-09 step 2: an assistant can write into the Library only as a draft card. Nothing changes until the user
// confirms; an update is based on the version the task saw, so a note the user edited meanwhile is not overwritten.
const fixtures: { dir: string; app: Application }[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.app.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

const MINUTES = '# 周会纪要\n\n- 帮助页周一上线\n- 导出按钮本周修复';

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-library-write-'));
  const app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
  fixtures.push({ dir, app });
  const bot = app.bots.create({ name: '会议助手', purpose: '整理纪要' }, 'bot').bot;
  return { app, bot };
}

test('a draft changes nothing until confirmed, then becomes a note; confirming again does not add a second', async () => {
  const { app, bot } = await setup();
  const task = app.tasks.send(bot.botId, '把这次周会纪要存到资料里', 'w1');
  const proposed = app.proposals.proposeLibraryWrite(task.taskId, {
    instruction: '把这次周会纪要存到资料里', title: '周会纪要', content: MINUTES,
  });
  expect(proposed).toMatchObject({ proposed: true, summary: '存为资料《周会纪要》' });
  expect(app.workspace.details(bot.botId, { environment: 'test' }).library).toHaveLength(0);
  if (!('proposalId' in proposed)) throw new Error('no card');
  const confirmed = app.proposals.confirm(proposed.proposalId, 'c1');
  expect(confirmed.result?.summary).toBe('已存为资料《周会纪要》');
  app.proposals.confirm(proposed.proposalId, 'c2');
  const library = app.workspace.details(bot.botId, { environment: 'test' }).library;
  expect(library.map(n => [n.title, n.content])).toEqual([['周会纪要', MINUTES]]);
});

test('a draft needs the user own words, fits the note limit, and one task makes at most one card', async () => {
  const { app, bot } = await setup();
  const task = app.tasks.send(bot.botId, '整理一下纪要并保存', 'w2');
  const unquoted = app.proposals.proposeLibraryWrite(task.taskId, { instruction: '存到资料', title: '纪要', content: MINUTES });
  expect(unquoted).toMatchObject({ rejected: true });
  const tooLong = app.proposals.proposeLibraryWrite(task.taskId, {
    instruction: '整理一下纪要并保存', title: '纪要', content: 'x'.repeat(12_001),
  });
  expect(tooLong).toMatchObject({ rejected: true });
  const args = { instruction: '整理一下纪要并保存', title: '纪要', content: MINUTES };
  const first = app.proposals.proposeLibraryWrite(task.taskId, args);
  const replayed = app.proposals.proposeLibraryWrite(task.taskId, args);
  expect(replayed).toEqual(first);
  const second = app.proposals.proposeLibraryWrite(task.taskId, { ...args, title: '另一份' });
  expect(second).toMatchObject({ rejected: true });
});

test('an update is based on the version the task saw; if the user edited it meanwhile, the draft does not overwrite', async () => {
  const { app, bot } = await setup();
  const note = app.workspace.addLibrary(bot.botId, { title: '待办', content: '- 截图（林宁）', requestId: 'n1' });
  const task = app.tasks.send(bot.botId, '把导出修复加进待办', 'w3');
  const update = { instruction: '把导出修复加进待办', title: '待办', content: '- 截图（林宁）\n- 导出修复（周岚）', noteId: note.id };
  const proposed = app.proposals.proposeLibraryWrite(task.taskId, update);
  expect(proposed).toMatchObject({ proposed: true, summary: '更新资料《待办》为第 2 版（替换全文：原 1 行 → 2 行）' });
  const notInSnapshot = app.proposals.proposeLibraryWrite(task.taskId, { ...update, noteId: 'someone-else' });
  expect(notInSnapshot).toMatchObject({ rejected: true });
  app.library.update(bot.botId, note.id, 1, { title: '待办', content: '- 截图（林宁）\n- 用户自己加的' });
  if (!('proposalId' in proposed)) throw new Error('no card');
  const settled = app.proposals.confirm(proposed.proposalId, 'c3');
  expect(settled.status).toBe('failed');
  expect(settled.error).toContain('已被修改');
  expect(app.library.get(bot.botId, note.id).content).toBe('- 截图（林宁）\n- 用户自己加的');
});

test('a retry after a crash between saving and marking the card confirms instead of reporting a conflict', async () => {
  const { app, bot } = await setup();
  const note = app.workspace.addLibrary(bot.botId, { title: '待办', content: '- 截图', requestId: 'n2' });
  const task = app.tasks.send(bot.botId, '更新待办', 'w6');
  const proposed = app.proposals.proposeLibraryWrite(task.taskId, {
    instruction: '更新待办', title: '待办', content: '- 截图\n- 导出', noteId: note.id,
  });
  if (!('proposalId' in proposed)) throw new Error('no card');
  // The note was written, then the host died before the card was marked confirmed.
  app.library.update(bot.botId, note.id, 1, { title: '待办', content: '- 截图\n- 导出' });
  const retried = app.proposals.confirm(proposed.proposalId, 'c6');
  expect(retried.status).toBe('confirmed');
  expect(app.library.get(bot.botId, note.id).revision).toBe(2);
});

test('a deleted note fails the card in words, an archived assistant saves nothing, and uploaded documents are not rewritten', async () => {
  const { app, bot } = await setup();
  const note = app.workspace.addLibrary(bot.botId, { title: '待办', content: '- 截图', requestId: 'n3' });
  const task = app.tasks.send(bot.botId, '更新待办，另外把纪要存到资料', 'w7');
  const update = app.proposals.proposeLibraryWrite(task.taskId, {
    instruction: '更新待办', title: '待办', content: '- 截图\n- 导出', noteId: note.id,
  });
  if (!('proposalId' in update)) throw new Error('no card');
  app.library.delete(bot.botId, note.id);
  const failed = app.proposals.confirm(update.proposalId, 'c7');
  expect(failed).toMatchObject({ status: 'failed', error: expect.stringContaining('已删除') });

  const other = app.tasks.send(bot.botId, '把纪要存到资料', 'w8');
  const create = app.proposals.proposeLibraryWrite(other.taskId, { instruction: '把纪要存到资料', title: '纪要', content: MINUTES });
  if (!('proposalId' in create)) throw new Error('no card');
  app.store.put('bot', bot.botId, { ...app.bots.get(bot.botId), status: 'archived' });
  expect(() => app.proposals.confirm(create.proposalId, 'c8')).toThrow('归档');
  expect(app.store.listWhere('bot-library', { botId: bot.botId })).toHaveLength(0);
});

test('a draft cannot replace the text of an uploaded document, and a replay after the user handled the card says so', async () => {
  const { app, bot } = await setup();
  const doc = app.workspace.addLibrary(bot.botId, { title: '合同', content: '合同正文', requestId: 'n4' });
  app.store.put('bot-library', doc.id, { ...app.library.get(bot.botId, doc.id), document: {
    kind: 'pdf', characters: 4, truncated: false, bytes: 10,
  } });
  const task = app.tasks.send(bot.botId, '改一下合同', 'w9');
  const rewrite = app.proposals.proposeLibraryWrite(task.taskId, { instruction: '改一下合同', title: '合同', content: '新正文', noteId: doc.id });
  expect(rewrite).toMatchObject({ rejected: true, reason: expect.stringContaining('文档') });
  const asNew = { instruction: '改一下合同', title: '合同（修改稿）', content: '新正文' };
  const card = app.proposals.proposeLibraryWrite(task.taskId, asNew);
  if (!('proposalId' in card)) throw new Error('no card');
  app.proposals.dismiss(card.proposalId);
  expect(app.proposals.proposeLibraryWrite(task.taskId, asNew)).toMatchObject({ rejected: true, reason: expect.stringContaining('已处理') });
});

test('a task that asked the user a question writes no draft, since the answer re-runs the request', async () => {
  const { app, bot } = await setup();
  const task = app.tasks.send(bot.botId, '整理纪要存到资料里', 'w5');
  app.questions.ask(task.taskId, { title: '确认', questions: [{ id: 'd', prompt: '哪次会议？', kind: 'text' }] });
  const proposed = app.proposals.proposeLibraryWrite(task.taskId, { instruction: '整理纪要存到资料里', title: '纪要', content: MINUTES });
  expect(proposed).toMatchObject({ rejected: true });
});

test('only a live user chat gets the tool, and the card shows the draft before it is confirmed', async () => {
  const { app, bot } = await setup();
  const task = app.tasks.send(bot.botId, '存一下', 'w4');
  const names = ['library_write'];
  expect(visibleToolNames(task, { live: true, searchAvailable: false }, names).has('library_write')).toBe(true);
  expect(visibleToolNames({ ...task, origin: 'delegation' }, { live: true, searchAvailable: false }, names).size).toBe(0);
  expect(visibleToolNames({ ...task, origin: 'routine' }, { live: true, searchAvailable: false }, names).size).toBe(0);
  const card = renderToStaticMarkup(createElement(ProposalCard, {
    proposal: {
      proposalId: 'p', runId: 'r', taskId: task.taskId, botId: bot.botId, tool: 'library_write',
      args: { title: '周会纪要', content: MINUTES }, instruction: '存一下', summary: '存为资料《周会纪要》', status: 'pending',
      createdAt: task.createdAt, updatedAt: task.createdAt,
    },
    async onConfirm() {}, async onDismiss() {},
  }));
  expect(card).toContain('资料草稿');
  expect(card).toContain('导出按钮本周修复');
  expect(card).toContain('保存到资料');
});
