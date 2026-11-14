import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AppError } from '../src/contracts/domain.js';
import { LIBRARY_DOCUMENT_CHARACTERS, LIBRARY_PREVIEW_CHARACTERS } from '../src/contracts/library-context.js';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { LibraryService } from '../src/bots/library.js';
import { WorkspaceService } from '../src/bots/workspace.js';
import { TaskService } from '../src/tasks/service.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';

const FIXTURES = new URL('./fixtures/', import.meta.url);
async function fixture(name: string) { return readFile(new URL(name, FIXTURES)); }

let dir: string;
let store: ProductStore;
let bots: BotService;
let library: LibraryService;
let botId: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-documents-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  bots = new BotService(store);
  library = new LibraryService(store, bots, join(dir, 'library-files'));
  botId = bots.create({ name: '资料助手' }, 'library-bot').bot.botId;
});
afterEach(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });

async function rejects(action: () => Promise<unknown>, status: number, message: string) {
  let error: unknown;
  try { await action(); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).statusCode).toBe(status);
  expect((error as AppError).message).toContain(message);
}

test('a text PDF becomes a note with its pages, character count and the original file kept', async () => {
  const bytes = await fixture('sample.pdf');
  const note = await library.importDocument(botId, { requestId: 'pdf-1', fileName: '项目资料.pdf', bytes: bytes.toString('base64') });
  expect(note.content).toContain('export button owner Zhou Lan due 22 October');
  expect(note.content).toContain('help page owner Lin Ning launches Monday');
  // Page markers let a reply cite where something came from.
  expect(note.content.indexOf('[第 1 页]')).toBe(0);
  expect(note.content).toMatch(/\[第 2 页\]\nDailybot PDF fixture page two/u);
  expect(note).toMatchObject({ title: '项目资料.pdf', fileName: '项目资料.pdf', revision: 1 });
  expect(note.document).toEqual({ kind: 'pdf', pages: 2, characters: note.content.length, truncated: false, bytes: bytes.length });
  const original = await library.original(botId, note.id);
  expect(original.fileName).toBe('项目资料.pdf');
  expect(original.contentType).toBe('application/pdf');
  expect(Buffer.compare(original.bytes, bytes)).toBe(0);
  expect(library.get(botId, note.id)).toEqual(note);
});

test('a DOCX keeps its Chinese paragraphs in order', async () => {
  const bytes = await fixture('sample.docx');
  const note = await library.importDocument(botId, { requestId: 'docx-1', fileName: '周报.docx', bytes: bytes.toString('base64') });
  expect(note.content).toBe('项目周报（合成）\n\n帮助页周一上线，林宁负责；截图尚未完成。\n\n导出按钮报错，周岚负责，10月22日修复，年份待核。');
  expect(note.document).toMatchObject({ kind: 'docx', characters: note.content.length, truncated: false });
  expect(note.document?.pages).toBeUndefined();
  expect((await library.original(botId, note.id)).contentType)
    .toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
});

test('documents without extractable text, unreadable files and wrong types are refused with a reason', async () => {
  const scanned = (await fixture('no-text.pdf')).toString('base64');
  await rejects(() => library.importDocument(botId, { requestId: 'scan', fileName: 'scan.pdf', bytes: scanned }), 400, '没有可提取的文字');
  const blank = (await fixture('empty.docx')).toString('base64');
  await rejects(() => library.importDocument(botId, { requestId: 'blank', fileName: 'blank.docx', bytes: blank }), 400, '没有可提取的文字');
  const garbage = Buffer.from('not a document').toString('base64');
  await rejects(() => library.importDocument(botId, { requestId: 'bad-pdf', fileName: 'bad.pdf', bytes: garbage }), 400, '无法读取');
  await rejects(() => library.importDocument(botId, { requestId: 'bad-docx', fileName: 'bad.docx', bytes: garbage }), 400, '无法读取');
  await rejects(() => library.importDocument(botId, { requestId: 'txt', fileName: 'notes.txt', bytes: garbage }), 400, '.pdf 或 .docx');
  await rejects(() => library.importDocument(botId, { requestId: 'nonsense', fileName: 'x.pdf', bytes: '%%%not base64' }), 400, '文件内容无效');
  expect(store.list('bot-library')).toHaveLength(0);
});

test('text past the document limit is cut visibly, not silently', async () => {
  const bytes = await fixture('long.docx');
  const note = await library.importDocument(botId, { requestId: 'long', fileName: 'long.docx', bytes: bytes.toString('base64') });
  expect(note.content.length).toBe(LIBRARY_DOCUMENT_CHARACTERS);
  expect(note.document?.truncated).toBe(true);
  expect(note.document?.characters).toBeGreaterThan(LIBRARY_DOCUMENT_CHARACTERS);
  // A document note may be edited at its own size; plain notes keep the 12,000 limit.
  const edited = library.update(botId, note.id, 1, { title: 'long', content: '改'.repeat(20000) });
  expect(edited.revision).toBe(2);
  expect(edited.document).toEqual({ ...note.document, characters: 20000, truncated: false });
  const plain = library.import(botId, { requestId: 'plain', fileName: 'plain.md', content: '短' });
  expect(() => library.update(botId, plain.id, 1, { title: 'plain', content: '改'.repeat(20000) })).toThrow('12000');
});

test('the same request replays the same note; a changed file under the same request is rejected', async () => {
  const bytes = (await fixture('sample.pdf')).toString('base64');
  const first = await library.importDocument(botId, { requestId: 'again', fileName: 'a.pdf', bytes });
  expect(await library.importDocument(botId, { requestId: 'again', fileName: 'a.pdf', bytes })).toEqual(first);
  const other = (await fixture('sample.docx')).toString('base64');
  await rejects(() => library.importDocument(botId, { requestId: 'again', fileName: 'a.docx', bytes: other }), 409, '');
  expect(store.list('bot-library')).toHaveLength(1);
});

test('details list document notes as a preview with their size, while the single-note read is complete', async () => {
  const tasks = new TaskService(store, bots, 12, 0);
  const workspace = new WorkspaceService(store, tasks, bots);
  workspace.close();
  const bytes = await fixture('long.docx');
  const note = await library.importDocument(botId, { requestId: 'long', fileName: 'long.docx', bytes: bytes.toString('base64') });
  const listed = workspace.details(botId).library.find(n => n.id === note.id)!;
  expect(listed.content.length).toBe(LIBRARY_PREVIEW_CHARACTERS);
  expect(listed.document).toEqual(note.document);
  expect(library.get(botId, note.id).content.length).toBe(LIBRARY_DOCUMENT_CHARACTERS);
  const plain = library.import(botId, { requestId: 'plain', fileName: 'plain.md', content: '完整短文' });
  expect(workspace.details(botId).library.find(n => n.id === plain.id)?.content).toBe('完整短文');
});

test('HTTP: upload, details preview, full read and original download', async () => {
  const appDir = await mkdtemp(join(tmpdir(), 'dailybot-documents-http-'));
  let app: Application | undefined; let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;
  try {
    app = await openApplication({ dataDir: appDir, delayMs: 1, testSimulation: true });
    server = await createHttpServer(app);
    const bot = app.bots.create({ name: '资料助手' }, 'bot').bot;
    const bytes = await fixture('sample.pdf');
    const created = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/library/import-document`, payload: {
      requestId: 'http-pdf', fileName: '资料.pdf', bytes: bytes.toString('base64'),
    } });
    expect(created.statusCode).toBe(201);
    expect(created.json().document).toMatchObject({ kind: 'pdf', pages: 2 });
    const id = created.json().id as string;
    const details = await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/details` });
    expect(details.json().library[0].document.pages).toBe(2);
    const full = await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/library/${id}` });
    expect(full.json().content).toContain('page two');
    const download = await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/library/${id}/download` });
    expect(download.headers['content-type']).toBe('application/pdf');
    expect(Buffer.compare(download.rawPayload, bytes)).toBe(0);
    expect(download.headers['content-disposition']).toContain('.pdf');
    const tooBig = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/library/import-document`, payload: {
      requestId: 'http-big', fileName: 'big.pdf', bytes: 'A'.repeat(12 * 1024 * 1024),
    } });
    expect(tooBig.statusCode).toBe(413);
    expect(tooBig.json().error).toContain('8 MiB');
  } finally {
    await server?.close(); await app?.close(); await rm(appDir, { recursive: true, force: true });
  }
});
