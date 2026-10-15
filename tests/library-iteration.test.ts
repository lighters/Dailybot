import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AppError } from '../src/contracts/domain.js';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { LibraryService } from '../src/bots/library.js';
import type { LibraryNote } from '../src/bots/workspace.js';
import { TaskService } from '../src/tasks/service.js';

let dir: string;
let store: ProductStore;
let bots: BotService;
let library: LibraryService;
let botId: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-library-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  bots = new BotService(store);
  library = new LibraryService(store, bots);
  botId = bots.create({ name: '资料助手' }, 'library-bot').bot.botId;
});
afterEach(async () => { vi.useRealTimers(); store.close(); await rm(dir, { recursive: true, force: true }); });

function expectStatus(action: () => unknown, statusCode: number) {
  let error: unknown;
  try { action(); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).statusCode).toBe(statusCode);
}

test('imports Unicode text with exact whitespace and downloads the original file name', () => {
  const content = '\uFEFF# 会议材料\r\n\t第一项：整理🙂\n\n';
  const note = library.import(botId, { requestId: 'import-1', fileName: '  会前材料.MD', content });
  expect(note).toMatchObject({ botId, title: '会前材料.MD', content, fileName: '  会前材料.MD', revision: 1 });
  expect(note.updatedAt).toBe(note.createdAt);
  expect(library.get(botId, note.id)).toEqual(note);
  expect(library.download(botId, note.id)).toEqual({ fileName: '  会前材料.MD', content });
  expect(store.list<LibraryNote>('bot-library')).toHaveLength(1);
});

test('normalizes legacy notes without rewriting their stored data and generates a safe download name', () => {
  const legacy = { id: 'legacy:note', botId, title: '旧资料', content: '原文\n', createdAt: '2026-10-01T00:00:00.000Z' };
  store.put('bot-library', legacy.id, legacy);
  expect(library.get(botId, legacy.id)).toEqual({ ...legacy, revision: 1, updatedAt: legacy.createdAt });
  expect(library.download(botId, legacy.id)).toEqual({ fileName: 'legacy_note.md', content: '原文\n' });
  expect(store.get('bot-library', legacy.id)).toEqual(legacy);
});

test('edits use revision comparison, preserve file metadata, and leave stale attempts unchanged', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-15T01:00:00.000Z'));
  const note = library.import(botId, { requestId: 'edit-source', fileName: 'agenda.txt', content: '原内容\n' });
  vi.setSystemTime(new Date('2026-10-15T01:01:00.000Z'));
  const next = library.update(botId, note.id, 1, { title: '  新标题  ', content: '  新内容\r\n\t' });
  expect(next).toMatchObject({ title: '新标题', content: '  新内容\r\n\t', revision: 2, fileName: 'agenda.txt', createdAt: note.createdAt });
  expect(next.updatedAt).toBe('2026-10-15T01:01:00.000Z');
  expectStatus(() => library.update(botId, note.id, 1, { title: '过期覆盖', content: '错误' }), 409);
  for (const revision of [0, -1, 1.5, Number.NaN]) {
    expectStatus(() => library.update(botId, note.id, revision, { title: '错误版本', content: '错误' }), 409);
  }
  expect(library.get(botId, note.id)).toEqual(next);
});

test('legacy revision one can be edited while blank input cannot erase or create a note', () => {
  const legacy = { id: 'legacy-edit', botId, title: '旧资料', content: '旧内容', createdAt: '2026-10-01T00:00:00.000Z' };
  store.put('bot-library', legacy.id, legacy);
  for (const content of ['', ' \n\t\r\n']) {
    expectStatus(() => library.update(botId, legacy.id, 1, { title: '清空后保留', content }), 400);
    expectStatus(() => library.import(botId, { requestId: 'empty-file', fileName: 'empty.csv', content }), 400);
  }
  expect(library.update(botId, legacy.id, 1, { title: '新资料', content: ' 新内容\n' })).toMatchObject({ revision: 2, content: ' 新内容\n', createdAt: legacy.createdAt });
});

test('imports replay once across reopen, reject changed payloads, and scope request ids by Bot', () => {
  const input = { requestId: 'same-request', fileName: '材料.md', content: '第一版\n' };
  const first = library.import(botId, input);
  expect(library.import(botId, input)).toEqual(first);
  expectStatus(() => library.import(botId, { ...input, content: '第一版' }), 409);
  expectStatus(() => library.import(botId, { ...input, fileName: '另一份.md' }), 409);
  const otherId = bots.create({ name: '另一助手' }, 'second-bot').bot.botId;
  const second = library.import(otherId, input);
  expect(second.id).not.toBe(first.id);
  store.close();
  store = new ProductStore(join(dir, 'product.sqlite')); bots = new BotService(store); library = new LibraryService(store, bots);
  expect(library.import(botId, input)).toEqual(first);
  expect(store.list<LibraryNote>('bot-library')).toHaveLength(2);
});

test('cross-Bot and nonexistent access cannot read, download, or edit another Bot note', () => {
  const note = library.import(botId, { requestId: 'private', fileName: 'private.md', content: '仅当前助手可见' });
  const otherId = bots.create({ name: '另一助手' }, 'other-access').bot.botId;
  for (const scope of [otherId, 'missing-bot']) {
    expectStatus(() => library.get(scope, note.id), 404);
    expectStatus(() => library.download(scope, note.id), 404);
    expectStatus(() => library.update(scope, note.id, 1, { title: '越界', content: '越界' }), 404);
  }
  expectStatus(() => library.import('missing-bot', { requestId: 'invalid-bot', fileName: 'a.md', content: 'a' }), 404);
  expect(library.get(botId, note.id)).toEqual(note);
});

test('archiving and archived Bots retain read access but cannot import, replay imports, or edit', () => {
  const input = { requestId: 'archive-source', fileName: 'archive.md', content: '保留原文' };
  const note = library.import(botId, input);
  bots.beginArchive(botId);
  for (const phase of ['archiving', 'archived']) {
    expect(bots.get(botId).status).toBe(phase);
    expect(library.get(botId, note.id)).toEqual(note);
    expect(library.download(botId, note.id).content).toBe('保留原文');
    expectStatus(() => library.import(botId, input), 409);
    expectStatus(() => library.import(botId, { ...input, requestId: `new-${phase}` }), 409);
    expectStatus(() => library.update(botId, note.id, 1, { title: '改动', content: '改动' }), 409);
    if (phase === 'archiving') bots.finishArchive(botId);
  }
  bots.restore(botId);
  expect(library.import(botId, input)).toEqual(note);
});

test.each(['../private.md', '/private.md', 'folder/file.txt', 'folder\\file.csv', 'bad\r\nname.md', 'bad\u0000.md', 'bad\u007F.md', 'bad\u0085.md', 'document.pdf', 'README', 'x'.repeat(118) + '.md'])('rejects unsafe or unsupported filename %j without writing a note', fileName => {
  expectStatus(() => library.import(botId, { requestId: 'bad-name', fileName, content: '文本' }), 400);
  expect(store.list('bot-library')).toHaveLength(0);
});

test.each(['NUL\u0000bytes', 'binary\u0001', 'bell\u0007', 'vertical\u000Btab', 'form\u000Cfeed', 'escape\u001B', 'delete\u007F', 'C1\u0080', 'invalid\uD800', 'invalid\uDC00'])('rejects binary controls or invalid Unicode %j on both import and update', content => {
  const note = library.import(botId, { requestId: 'valid-source', fileName: 'valid.txt', content: '有效内容' });
  expectStatus(() => library.import(botId, { requestId: 'binary', fileName: 'invalid.txt', content }), 400);
  expectStatus(() => library.update(botId, note.id, 1, { title: '二进制内容', content }), 400);
  expect(library.get(botId, note.id)).toEqual(note);
  expect(store.list('bot-library')).toHaveLength(1);
});

test('accepts text at the character boundary and rejects oversized ASCII and multibyte input', () => {
  const note = library.import(botId, { requestId: 'boundary', fileName: 'large.txt', content: '汉'.repeat(12000) });
  expect(note.content).toHaveLength(12000);
  for (const content of ['a'.repeat(12001), '汉'.repeat(22000)]) {
    expectStatus(() => library.import(botId, { requestId: 'over-limit', fileName: 'large.txt', content }), 400);
    expectStatus(() => library.update(botId, note.id, 1, { title: '超量', content }), 400);
  }
  expect(library.get(botId, note.id).content).toHaveLength(12000);
});

test('each Bot admits at most 100 notes while successful import replay remains available at capacity', () => {
  const input = { requestId: 'last-admission', fileName: 'last.md', content: '第100份' };
  for (let i = 0; i < 99; i++) store.put('bot-library', `existing-${i}`, { id: `existing-${i}`, botId, title: `${i}`, content: '旧笔记', createdAt: '2026-10-01T00:00:00.000Z' });
  const last = library.import(botId, input);
  expect(store.list<LibraryNote>('bot-library').filter(note => note.botId === botId)).toHaveLength(100);
  expect(library.import(botId, input)).toEqual(last);
  expectStatus(() => library.import(botId, { ...input, requestId: 'overflow' }), 400);
  const otherId = bots.create({ name: '另一助手' }, 'capacity-other').bot.botId;
  expect(library.import(otherId, { ...input, requestId: 'overflow' }).botId).toBe(otherId);
});

test('malformed mutation fields cannot bypass content, title, request id, or filename validation', () => {
  const note = library.import(botId, { requestId: 'patch-source', fileName: 'valid.md', content: '原文' });
  for (const patch of [null, [], {}, { title: '只有标题' }, { content: '只有内容' }, { title: '', content: 'x' }, { title: 'x'.repeat(121), content: 'x' }, { title: 'x', content: 42 }, { title: 'x', content: 'x', botId: 'other' }]) {
    expectStatus(() => library.update(botId, note.id, 1, patch as any), 400);
  }
  for (const input of [{ requestId: '', fileName: 'valid.md', content: 'x' }, { requestId: 'x'.repeat(161), fileName: 'valid.md', content: 'x' }, { requestId: 'x', fileName: 42, content: 'x' }, { requestId: 'x', fileName: 'valid.md', content: 42 }]) {
    expectStatus(() => library.import(botId, input as any), 400);
  }
  expect(library.get(botId, note.id)).toEqual(note);
});

test('editing a note preserves the material already stored on an admitted task across reopen', () => {
  const note = library.import(botId, { requestId: 'snapshot-source', fileName: 'evidence.md', content: '本次提交的原始资料\n' });
  const tasks = new TaskService(store, bots, 2, 1);
  const task = tasks.send(botId, '依据资料整理', 'snapshot-task');
  const saved = tasks.get(task.taskId);
  expect(saved.libraryContext).toEqual([{ id: note.id, title: 'evidence.md', content: '本次提交的原始资料\n', revision: 1, fileName: 'evidence.md', truncated: false }]);
  library.update(botId, note.id, 1, { title: '修改后的名称', content: '后来修改的内容' });
  expect(tasks.get(task.taskId)).toEqual(saved);
  expect(tasks.send(botId, '重新整理', 'snapshot-next').libraryContext).toEqual([{ id: note.id, title: '修改后的名称', content: '后来修改的内容', revision: 2, fileName: 'evidence.md', truncated: false }]);
  store.close(); store = new ProductStore(join(dir, 'product.sqlite')); bots = new BotService(store); library = new LibraryService(store, bots);
  expect(new TaskService(store, bots, 2, 1).get(task.taskId)).toEqual(saved);
  expect(library.get(botId, note.id)).toMatchObject({ title: '修改后的名称', content: '后来修改的内容', revision: 2 });
});
