import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { selectContextNotes, LIBRARY_CONTEXT_NOTES } from '../src/contracts/library-context.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { LibraryChooser } from '../web/src/LibraryChooser';

type Fixture = { dir: string; store?: ProductStore; app?: Application; server?: Awaited<ReturnType<typeof createHttpServer>> };
const fixtures: Fixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.server?.close(); await f.app?.close(); f.store?.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

function notes(count: number) {
  return Array.from({ length: count }, (_, i) => ({ id: `n${i}`, title: `资料 ${i}` }));
}

test('without a choice the newest notes go; with a choice exactly those go, in creation order, at most six', () => {
  const all = notes(9);
  expect(selectContextNotes(all).map(n => n.id)).toEqual(['n3', 'n4', 'n5', 'n6', 'n7', 'n8']);
  expect(selectContextNotes(all, ['n8', 'n0', 'n2']).map(n => n.id)).toEqual(['n0', 'n2', 'n8']);
  expect(selectContextNotes(all, ['n0', 'missing']).map(n => n.id)).toEqual(['n0']);
  expect(selectContextNotes(all, []).map(n => n.id)).toEqual([]);
  expect(() => selectContextNotes(all, ['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6'])).toThrow(`${LIBRARY_CONTEXT_NOTES}`);
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-selection-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  fixtures.push({ dir, store });
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const bot = bots.create({ name: '资料助手', purpose: '测试' }, 'bot').bot;
  const other = bots.create({ name: '别的助手', purpose: '测试' }, 'other').bot;
  for (let i = 0; i < 8; i++) {
    const note = { id: `n${i}`, botId: bot.botId, title: `资料 ${i}`, content: `内容 ${i}`, createdAt: `2026-10-0${i + 1}T00:00:00Z` };
    store.put('bot-library', note.id, note);
  }
  const foreign = { id: 'foreign', botId: other.botId, title: '别人的', content: '不该出现', createdAt: '2026-10-09T00:00:00Z' };
  store.put('bot-library', foreign.id, foreign);
  return { store, tasks, bot };
}

test('a message carries only the chosen notes, never another Bot’s, and the snapshot lists the same set', () => {
  const { tasks, bot } = setup();
  const chosen = tasks.send(bot.botId, '只看这两篇', 'chosen', undefined, 'chat', undefined, undefined, { noteIds: ['n7', 'n0', 'foreign'] });
  expect(chosen.libraryContext?.map(n => n.id)).toEqual(['n0', 'n7']);
  expect(chosen.librarySnapshot?.map(n => n.noteId)).toEqual(['n0', 'n7']);
  const none = tasks.send(bot.botId, '这次不带资料', 'none', undefined, 'chat', undefined, undefined, { noteIds: [] });
  expect(none.libraryContext).toEqual([]);
  expect(none.librarySnapshot).toEqual([]);
  const plain = tasks.send(bot.botId, '照常', 'plain');
  expect(plain.libraryContext?.map(n => n.id)).toEqual(['n2', 'n3', 'n4', 'n5', 'n6', 'n7']);
  const seven = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6'];
  expect(() => tasks.send(bot.botId, '太多', 'many', undefined, 'chat', undefined, undefined, { noteIds: seven })).toThrow('6');
});

test('POST /api/bots/:id/messages accepts noteIds and rejects a malformed list', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-selection-http-'));
  const app = await openApplication({ dataDir: dir, delayMs: 1 });
  const server = await createHttpServer(app);
  fixtures.push({ dir, app, server });
  const bot = app.bots.create({ name: '资料助手', purpose: '测试' }, 'bot').bot;
  for (const i of [1, 2]) app.library.import(bot.botId, { requestId: `import-${i}`, fileName: `m${i}.md`, content: `材料 ${i}` });
  const ids = app.workspace.details(bot.botId).library.map(n => n.id);
  const sent = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/messages`, payload: {
    content: '只用第一篇', requestId: 'r1', noteIds: [ids[0]],
  } });
  expect(sent.statusCode).toBe(202);
  expect(sent.json().libraryContext.map((n: { id: string }) => n.id)).toEqual([ids[0]]);
  const bad = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/messages`, payload: {
    content: '坏', requestId: 'r2', noteIds: 'n1',
  } });
  expect(bad.statusCode).toBe(400);
});

test('the chooser lists every note, marks the chosen ones and shows the limit', () => {
  const all = notes(8).map((n, i) => ({ ...n, content: '内容', revision: i + 1 }));
  const html = renderToStaticMarkup(createElement(LibraryChooser, {
    notes: all, selected: ['n7', 'n6', 'n5', 'n4', 'n3', 'n2'], onChange() {}, onClose() {},
  }));
  expect(html).toContain('资料 0');
  expect(html).toContain('资料 7');
  expect(html).toContain('已选 6 篇，最多 6 篇');
  expect((html.match(/type="checkbox"/g) ?? []).length).toBe(8);
  expect((html.match(/checked=""/g) ?? []).length).toBe(6);
  expect(html).toContain('disabled=""');
});
