import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppError } from '../src/contracts/domain.js';
import { selectContextNotes } from '../src/contracts/library-context.js';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { LibraryService } from '../src/bots/library.js';
import { TaskService } from '../src/tasks/service.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { AttachmentChips } from '../web/src/AttachmentChips';
import { LibraryContextLine } from '../web/src/LibraryContextLine';
import { TaskLibrarySnapshot } from '../web/src/TaskArtifacts';
import type { TaskRecord } from '../src/contracts/domain';

const FIXTURES = new URL('./fixtures/', import.meta.url);
let dir: string;
let store: ProductStore;
let bots: BotService;
let library: LibraryService;
let tasks: TaskService;
let botId: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-attachments-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  bots = new BotService(store);
  library = new LibraryService(store, bots, join(dir, 'library-files'));
  tasks = new TaskService(store, bots, 12, 0);
  botId = bots.create({ name: '资料助手' }, 'bot').bot.botId;
});
afterEach(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });

async function rejects(action: () => unknown, status: number, message: string) {
  let error: unknown;
  try { await action(); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).statusCode).toBe(status);
  expect((error as AppError).message).toContain(message);
}

test('an attachment is kept apart from the Library but readable by the tools through a revision record', async () => {
  const text = await library.attach(botId, { requestId: 'a1', fileName: '会议记录.md', content: '周一上线，林宁负责' });
  expect(text).toMatchObject({ botId, title: '会议记录.md', fileName: '会议记录.md', content: '周一上线，林宁负责' });
  const bytes = await readFile(new URL('sample.pdf', FIXTURES));
  const pdf = await library.attach(botId, { requestId: 'a2', fileName: '资料.pdf', bytes: bytes.toString('base64') });
  expect(pdf.document).toMatchObject({ kind: 'pdf', pages: 2 });
  expect(store.list('bot-library')).toHaveLength(0);
  expect(library.attachments(botId).map(a => a.id)).toEqual([text.id, pdf.id]);
  expect(store.get('bot-library-rev', `${text.id}:1`)).toMatchObject({ noteId: text.id, content: '周一上线，林宁负责' });
  expect(await library.attach(botId, { requestId: 'a1', fileName: '会议记录.md', content: '周一上线，林宁负责' })).toEqual(text);
  await rejects(() => library.attach(botId, { requestId: 'a3', fileName: 'x.exe', content: 'x' }), 400, '文件');
});

test('keeping an attachment turns it into a Library note with the same id and original file', async () => {
  const bytes = await readFile(new URL('sample.docx', FIXTURES));
  const attachment = await library.attach(botId, { requestId: 'k1', fileName: '周报.docx', bytes: bytes.toString('base64') });
  const note = library.keep(botId, attachment.id);
  expect(note.id).toBe(attachment.id);
  expect(note).toMatchObject({ title: '周报.docx', fileName: '周报.docx', revision: 1 });
  expect(note.document).toEqual(attachment.document);
  expect(library.attachments(botId)).toEqual([]);
  expect(Buffer.compare((await library.original(botId, note.id)).bytes, bytes)).toBe(0);
  await rejects(() => library.keep(botId, attachment.id), 404, '附件不存在');
});

test('a message carries its attachments in the frozen snapshot and consumes them', async () => {
  const note = library.import(botId, { requestId: 'n', fileName: '长期资料.md', content: '长期内容' });
  const attachment = await library.attach(botId, { requestId: 'a', fileName: '本次.md', content: '本次内容' });
  const other = bots.create({ name: '别的助手' }, 'other').bot.botId;
  const foreign = await library.attach(other, { requestId: 'f', fileName: '别人的.md', content: '不该出现' });
  const steal = () => tasks.send(botId, '偷看', 'steal', { attachmentIds: [foreign.id] });
  await rejects(steal, 400, '附件不存在');
  const task = tasks.send(botId, '看看这两份', 'send', { attachmentIds: [attachment.id] });
  expect(task.libraryContext).toEqual([
    { id: note.id, title: '长期资料.md', content: '长期内容', revision: 1, fileName: '长期资料.md', truncated: false },
    { id: attachment.id, title: '本次.md', content: '本次内容', revision: 1, fileName: '本次.md', truncated: false, attachment: true },
  ]);
  expect(task.librarySnapshot?.map(s => s.noteId)).toEqual([note.id, attachment.id]);
  expect(library.attachments(botId)).toEqual([]);
  expect(store.get('bot-library-rev', `${attachment.id}:1`)).toBeTruthy();
  const replay = tasks.send(botId, '看看这两份', 'send', { attachmentIds: [attachment.id] });
  expect(replay.taskId).toBe(task.taskId);
  const again = () => tasks.send(botId, '再用', 'again', { attachmentIds: [attachment.id] });
  await rejects(again, 400, '附件不存在');
});

test('attachments count toward the six-note limit, and unsent ones are swept after a day', async () => {
  for (let i = 0; i < 6; i++) library.import(botId, { requestId: `n${i}`, fileName: `n${i}.md`, content: `内容 ${i}` });
  const extra = await library.attach(botId, { requestId: 'extra', fileName: '第七.md', content: '第七' });
  const ids = store.listWhere<{ id: string }>('bot-library', { botId }).map(n => n.id);
  // Choosing nothing leaves room for the attachment: the newest five notes plus it.
  const trimmed = tasks.send(botId, '默认', 'default', { attachmentIds: [extra.id] });
  expect(trimmed.libraryContext?.map(n => n.id)).toEqual([...ids.slice(1), extra.id]);
  const seventh = await library.attach(botId, { requestId: 'seventh', fileName: '又一篇.md', content: '又一篇' });
  const explicit = { noteIds: ids, attachmentIds: [seventh.id] };
  await rejects(() => tasks.send(botId, '七篇', 'seven', explicit), 400, '6');
  const choice = { noteIds: ids.slice(0, 5), attachmentIds: [seventh.id] };
  const five = tasks.send(botId, '五篇加一', 'six', choice);
  expect(five.libraryContext).toHaveLength(6);
  const stale = await library.attach(botId, { requestId: 'stale', fileName: '旧.md', content: '旧' });
  const fresh = await library.attach(botId, { requestId: 'fresh', fileName: '新.md', content: '新' });
  store.put('bot-attachment', stale.id, { ...stale, createdAt: '2026-10-01T00:00:00.000Z' });
  library.sweepAttachments(Date.parse('2026-10-02T00:00:01.000Z'));
  expect(library.attachments(botId).map(a => a.id)).toEqual([fresh.id]);
});

test('the original file of a sent document attachment is removed at the next sweep; kept notes keep theirs', async () => {
  const bytes = (await readFile(new URL('sample.pdf', FIXTURES))).toString('base64');
  const sent = await library.attach(botId, { requestId: 'sent', fileName: '发送.pdf', bytes });
  const kept = library.keep(botId, (await library.attach(botId, { requestId: 'kept', fileName: '保存.pdf', bytes })).id);
  const pending = await library.attach(botId, { requestId: 'pending', fileName: '待发.pdf', bytes });
  tasks.send(botId, '看看这份', 'with-pdf', { attachmentIds: [sent.id] });
  library.sweepAttachments();
  const files = join(dir, 'library-files');
  expect(existsSync(join(files, sent.id))).toBe(false);
  expect(existsSync(join(files, kept.id))).toBe(true);
  expect(existsSync(join(files, pending.id))).toBe(true);
  expect(store.get('bot-library-rev', `${sent.id}:1`)).toBeTruthy();
});

test('HTTP: attach, list, keep, discard and send with attachmentIds', async () => {
  const appDir = await mkdtemp(join(tmpdir(), 'dailybot-attachments-http-'));
  let app: Application | undefined; let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;
  try {
    app = await openApplication({ dataDir: appDir, delayMs: 1, testSimulation: true });
    server = await createHttpServer(app);
    const bot = app.bots.create({ name: '资料助手' }, 'bot').bot;
    const attached = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/attachments`, payload: {
      requestId: 'h1', fileName: '本次.md', content: '只用这一次',
    } });
    expect(attached.statusCode).toBe(201);
    const id = attached.json().id as string;
    const listed = await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/attachments` });
    expect(listed.json().attachments.map((a: { id: string }) => a.id)).toEqual([id]);
    const discarded = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/attachments`, payload: {
      requestId: 'h2', fileName: '丢掉.md', content: '不用了',
    } });
    const gone = await server.inject({ method: 'DELETE', url: `/api/bots/${bot.botId}/attachments/${discarded.json().id}` });
    expect(gone.statusCode).toBe(200);
    expect(existsSync(join(appDir, 'library-files', discarded.json().id))).toBe(false);
    const kept = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/attachments`, payload: {
      requestId: 'h3', fileName: '留下.md', content: '保存为资料',
    } });
    const note = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/attachments/${kept.json().id}/keep` });
    expect(note.statusCode).toBe(201);
    expect(note.json()).toMatchObject({ id: kept.json().id, title: '留下.md' });
    const sent = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/messages`, payload: {
      content: '带上附件', requestId: 'm1', attachmentIds: [id],
    } });
    expect(sent.statusCode).toBe(202);
    const carried = sent.json().libraryContext.map((n: { id: string; attachment?: boolean }) => [n.id, n.attachment]);
    expect(carried).toEqual([[kept.json().id, undefined], [id, true]]);
  } finally {
    await server?.close(); await app?.close(); await rm(appDir, { recursive: true, force: true });
  }
});

test('the composer shows pending attachments, the line counts them, and the snapshot marks them', () => {
  const chips = renderToStaticMarkup(createElement(AttachmentChips, {
    attachments: [{
      id: 'a', botId: 'b', title: '周报.pdf', fileName: '周报.pdf', content: '预览', createdAt: '2026-10-18T00:00:00Z',
      document: { kind: 'pdf' as const, pages: 2, characters: 146, truncated: false, bytes: 975 },
    }],
    busy: false, onKeep() {}, onDiscard() {},
  }));
  expect(chips).toContain('周报.pdf');
  expect(chips).toContain('仅本次');
  expect(chips).toContain('保存为资料');
  expect(chips).toContain('移除');
  const line = renderToStaticMarkup(createElement(LibraryContextLine, {
    notes: [{ id: 'n', title: '长期', content: '内容' }], attachments: 1,
  }));
  expect(line).toContain('1 篇资料');
  expect(line).toContain('1 个本次附件');
  const only = renderToStaticMarkup(createElement(LibraryContextLine, { notes: [], total: 0, attachments: 2 }));
  expect(only).toContain('2 个本次附件');
  const task = {
    taskId: 't', runId: 'r', botId: 'b', revision: 1, prompt: 'p', history: [], status: 'succeeded', phase: '', maxRequests: 1, delayMs: 0,
    createdAt: '2026-10-18T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z',
    libraryContext: [{ id: 'a', title: '本次.md', content: '内容', revision: 1, truncated: false, attachment: true }],
  } as unknown as TaskRecord;
  expect(renderToStaticMarkup(createElement(TaskLibrarySnapshot, { task }))).toContain('本次附件');
});

test('six attachments still send when the Bot has notes: no room is left for automatic notes, not every note', async () => {
  library.import(botId, { requestId: 'n1', fileName: '已有资料.md', content: '已有的资料' });
  const ids: string[] = [];
  for (let i = 0; i < 6; i++) {
    ids.push((await library.attach(botId, { requestId: `six-${i}`, fileName: `附件${i}.txt`, content: `附件 ${i}` })).id);
  }
  const task = tasks.send(botId, '按六个附件整理', 'six', { attachmentIds: ids });
  expect((task.libraryContext ?? []).map(note => note.title)).toEqual(ids.map((_, i) => `附件${i}.txt`));
  expect(selectContextNotes([{ id: 'a' }, { id: 'b' }], undefined, 0)).toEqual([]);
});
