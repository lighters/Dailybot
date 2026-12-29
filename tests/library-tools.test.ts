import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { ToolRegistration } from '@earendil-works/pi-durable';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { searchLibrary } from '../src/bots/library-search.js';
import { createLibraryTools } from '../src/tools/library-tools.js';
import { buildModelInput } from '../src/runtime/instructions.js';
import type { LibraryNote } from '../src/bots/workspace.js';
import type { LibraryRevisionRecord } from '../src/contracts/domain.js';

type ToolApi = Parameters<ToolRegistration['execute']>[1];

let dir: string;
let app: Application;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-lib-tools-'));
  app = await openApplication({ dataDir: dir, delayMs: 10, maxRequests: 12, testSimulation: true });
});

afterEach(async () => {
  await app?.close();
  if (dir) {
    await rm(dir, { recursive: true, force: true });
  }
});

function mockRunApi(taskId: string, runId: string): ToolApi {
  return {
    conversationId: taskId as unknown as ToolApi['conversationId'],
    snapshot: async <T>() => ({ runs: { [runId]: taskId } } as unknown as T),
  } as unknown as ToolApi;
}

function parseOutput(res: {
  content?: readonly { type: string; text?: string }[];
}): Record<string, unknown> {
  const item = res.content?.[0];
  const text = item && 'text' in item && typeof item.text === 'string' ? item.text : '{}';
  return JSON.parse(text) as Record<string, unknown>;
}

test('searchLibrary ranks title hits and returns CJK snippets', () => {
  const docs = [
    {
      noteId: 'doc-1',
      revision: 1,
      title: '系统架构概览',
      content:
        '这是一份关于整体架构的说明。提到 Node 24 安全更新，并在内部系统规划中重点讨论了安全性与升级计划。',
    },
    {
      noteId: 'doc-2',
      revision: 1,
      title: 'Node 24 安全更新与补丁说明',
      content: '详细列出了本次版本发布的各项补丁和变动。',
    },
    {
      noteId: 'doc-3',
      revision: 1,
      title: '完全无关的文档',
      content: '这里记录的是会议室预订规则和日常考勤说明。',
    },
  ];

  const results = searchLibrary(docs, 'Node 24 安全更新');
  expect(results.length).toBe(2);
  // doc-2 has hits in title (weighted 3x) and should rank first
  expect(results[0].noteId).toBe('doc-2');
  expect(results[0].score).toBeGreaterThan(results[1].score);
  expect(results[0].snippet).toContain('补丁');

  // doc-1 also matched in content
  expect(results[1].noteId).toBe('doc-1');
  expect(results[1].snippet).toContain('Node 24 安全更新');

  // doc-3 had 0 score and should not be returned
  expect(results.some(r => r.noteId === 'doc-3')).toBe(false);
});

test('migration backfills revision archives for existing notes', async () => {
  const store = app.store;
  const main = app.bots.list().find(b => b.isMain)!;
  const note: LibraryNote = {
    id: 'note-legacy-1',
    botId: main.botId,
    title: '旧资料文档',
    content: '这是旧版本的正文内容。',
    revision: 2,
    createdAt: new Date().toISOString(),
  };
  store.put('bot-library', note.id, note);

  // Archive record should exist after put
  const rev = store.get<LibraryRevisionRecord>('bot-library-rev', 'note-legacy-1:2');
  expect(rev).toBeDefined();
  expect(rev?.noteId).toBe('note-legacy-1');
  expect(rev?.revision).toBe(2);
  expect(rev?.title).toBe('旧资料文档');
  expect(rev?.content).toBe('这是旧版本的正文内容。');
});

test('tools read the frozen revision even after the note is edited', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const created = app.workspace.addLibrary(main.botId, {
    title: '升级规范',
    content: '版本一的内容：禁止跳过小版本升级。',
    requestId: 'req-lib-v1',
  });

  const task = app.tasks.send(main.botId, '请阅读升级规范并总结', 'req-task-v1');
  expect(task.librarySnapshot).toBeDefined();
  expect(task.librarySnapshot?.some(s => s.noteId === created.id && s.revision === 1)).toBe(true);

  // Edit the note to revision 2
  app.library.update(main.botId, created.id, 1, {
    title: '升级规范',
    content: '版本二的内容：可以按需跳过小版本。',
  });

  const current = app.library.get(main.botId, created.id);
  expect(current.revision).toBe(2);

  // Read via library tools for the frozen task
  const [, readTool] = createLibraryTools({ tasks: app.tasks, store: app.store });
  expect(readTool).toBeDefined();

  const api = mockRunApi(task.taskId, task.runId);
  const result = await readTool.execute(
    { noteId: created.id },
    api,
    BACKGROUND_CONTEXT
  );

  const parsed = parseOutput(result);
  expect(parsed.revision).toBe(1);
  expect(parsed.content).toContain('版本一的内容');
});

test('deleted notes remain readable inside old task snapshots', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const created = app.workspace.addLibrary(main.botId, {
    title: '将删除的资料',
    content: '这段内容在被删除后依然需要在历史快照中可读。',
    requestId: 'req-lib-del',
  });

  const task = app.tasks.send(main.botId, '查看将删除的资料', 'req-task-del');
  expect(task.librarySnapshot?.some(s => s.noteId === created.id)).toBe(true);

  // Delete note
  app.library.delete(main.botId, created.id);
  expect(() => app.library.get(main.botId, created.id)).toThrow();

  // Read via tool
  const [, readTool] = createLibraryTools({ tasks: app.tasks, store: app.store });
  const api = mockRunApi(task.taskId, task.runId);
  const result = await readTool.execute(
    { noteId: created.id },
    api,
    BACKGROUND_CONTEXT
  );

  const parsed = parseOutput(result);
  expect(parsed.noteId).toBe(created.id);
  expect(parsed.content).toContain('历史快照中可读');
});

test('read reports the frozen revision as unavailable instead of returning newer content', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const created = app.workspace.addLibrary(main.botId, {
    title: '发布流程',
    content: '版本一：发布前必须双人复核。',
    requestId: 'req-lib-missing-read',
  });
  const task = app.tasks.send(main.botId, '请阅读发布流程', 'req-task-missing-read');
  app.library.update(main.botId, created.id, 1, { title: '发布流程', content: '版本二：单人即可发布。' });
  app.store.remove('bot-library-rev', `${created.id}:1`);

  const [, readTool] = createLibraryTools({ tasks: app.tasks, store: app.store });
  const result = await readTool.execute({ noteId: created.id }, mockRunApi(task.taskId, task.runId), BACKGROUND_CONTEXT);

  const parsed = parseOutput(result);
  expect(parsed).toMatchObject({ status: 'revision_unavailable', noteId: created.id, revision: 1 });
  expect(parsed.content).toBeUndefined();
  expect(JSON.stringify(parsed)).not.toContain('版本二');
  expect(parsed.message).toContain('《发布流程》v1');
  expect(parsed.message).toMatch(/历史版本已不可用/);
});

test('search skips a source whose frozen revision is missing and lists it as unavailable', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const kept = app.workspace.addLibrary(main.botId, {
    title: '值班安排',
    content: '值班表：周一由甲负责发布检查。',
    requestId: 'req-lib-kept',
  });
  const lost = app.workspace.addLibrary(main.botId, {
    title: '发布检查清单',
    content: '版本一：发布检查需要截图留档。',
    requestId: 'req-lib-lost',
  });
  const task = app.tasks.send(main.botId, '整理发布检查要求', 'req-task-missing-search');
  app.library.update(main.botId, lost.id, 1, { title: '发布检查清单', content: '版本二：发布检查无需留档。' });
  app.store.remove('bot-library-rev', `${lost.id}:1`);

  const [searchTool] = createLibraryTools({ tasks: app.tasks, store: app.store });
  const result = await searchTool.execute({ query: '发布检查' }, mockRunApi(task.taskId, task.runId), BACKGROUND_CONTEXT);

  const parsed = parseOutput(result);
  const results = parsed.results as { noteId: string }[];
  expect(results.map(r => r.noteId)).toEqual([kept.id]);
  expect(parsed.unavailable).toEqual([{ status: 'revision_unavailable', noteId: lost.id, revision: 1 }]);
  expect(JSON.stringify(parsed)).not.toContain('无需留档');
  expect(parsed.message).toContain('《发布检查清单》v1');
});

test('a missing revision record is still readable when the current note has the same revision and hash', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const created = app.workspace.addLibrary(main.botId, {
    title: '未改动的资料',
    content: '这份资料自任务开始后没有改动。',
    requestId: 'req-lib-same',
  });
  const task = app.tasks.send(main.botId, '阅读未改动的资料', 'req-task-same');
  app.store.remove('bot-library-rev', `${created.id}:1`);

  const [searchTool, readTool] = createLibraryTools({ tasks: app.tasks, store: app.store });
  const api = mockRunApi(task.taskId, task.runId);
  const read = parseOutput(await readTool.execute({ noteId: created.id }, api, BACKGROUND_CONTEXT));
  expect(read.revision).toBe(1);
  expect(read.content).toBe('这份资料自任务开始后没有改动。');

  const search = parseOutput(await searchTool.execute({ query: '没有改动' }, api, BACKGROUND_CONTEXT));
  expect((search.results as { noteId: string }[]).map(r => r.noteId)).toEqual([created.id]);
  expect(search.unavailable).toBeUndefined();
});

test('the same revision with different content is not treated as the frozen version', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const created = app.workspace.addLibrary(main.botId, {
    title: '被原地改写的资料',
    content: '原文：预算上限十万。',
    requestId: 'req-lib-rewrite',
  });
  const task = app.tasks.send(main.botId, '阅读被原地改写的资料', 'req-task-rewrite');
  const note = app.store.get<LibraryNote>('bot-library', created.id)!;
  app.store.put('bot-library', created.id, { ...note, content: '改写：预算上限一百万。' });
  app.store.remove('bot-library-rev', `${created.id}:1`);

  const [, readTool] = createLibraryTools({ tasks: app.tasks, store: app.store });
  const result = await readTool.execute({ noteId: created.id }, mockRunApi(task.taskId, task.runId), BACKGROUND_CONTEXT);

  const parsed = parseOutput(result);
  expect(parsed.status).toBe('revision_unavailable');
  expect(JSON.stringify(parsed)).not.toContain('一百万');
});

test('an archive rewritten at the same revision is not served as the frozen version', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const created = app.workspace.addLibrary(main.botId, {
    title: '原地改写且保留归档的资料',
    content: '原文：截止日期是周五。',
    requestId: 'req-lib-rewrite-archive',
  });
  const task = app.tasks.send(main.botId, '阅读原地改写且保留归档的资料', 'req-task-rewrite-archive');
  const note = app.store.get<LibraryNote>('bot-library', created.id)!;
  app.store.put('bot-library', created.id, { ...note, content: '改写：截止日期是下个月。' });
  expect(app.store.get<LibraryRevisionRecord>('bot-library-rev', `${created.id}:1`)?.content).toContain('下个月');

  const [searchTool, readTool] = createLibraryTools({ tasks: app.tasks, store: app.store });
  const api = mockRunApi(task.taskId, task.runId);
  const read = parseOutput(await readTool.execute({ noteId: created.id }, api, BACKGROUND_CONTEXT));
  expect(read.status).toBe('revision_unavailable');
  expect(JSON.stringify(read)).not.toContain('下个月');

  const search = parseOutput(await searchTool.execute({ query: '截止日期' }, api, BACKGROUND_CONTEXT));
  expect(search.results).toEqual([]);
  expect(JSON.stringify(search)).not.toContain('下个月');
});

test('an attachment whose archive is gone is reported unavailable', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const attachment = await app.library.attach(main.botId, {
    requestId: 'req-attach-lost',
    fileName: '本次附件.md',
    content: '附件正文：周三交付。',
  });
  const task = app.tasks.send(main.botId, '看看附件', 'req-task-attach-lost', { attachmentIds: [attachment.id] });
  app.store.remove('bot-library-rev', `${attachment.id}:1`);

  const [, readTool] = createLibraryTools({ tasks: app.tasks, store: app.store });
  const result = await readTool.execute({ noteId: attachment.id }, mockRunApi(task.taskId, task.runId), BACKGROUND_CONTEXT);

  const parsed = parseOutput(result);
  expect(parsed).toMatchObject({ status: 'revision_unavailable', noteId: attachment.id, revision: 1 });
  expect(parsed.message).toContain('《本次附件.md》v1');
});

test('search over a snapshot whose every source is unavailable returns no results and lists them all', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const first = app.workspace.addLibrary(main.botId, { title: '甲资料', content: '甲：合同条款。', requestId: 'req-all-1' });
  const second = app.workspace.addLibrary(main.botId, { title: '乙资料', content: '乙：合同附件。', requestId: 'req-all-2' });
  const task = app.tasks.send(main.botId, '查合同', 'req-task-all-missing');
  app.library.update(main.botId, first.id, 1, { title: '甲资料', content: '甲：新合同条款。' });
  app.library.update(main.botId, second.id, 1, { title: '乙资料', content: '乙：新合同附件。' });
  app.store.remove('bot-library-rev', `${first.id}:1`);
  app.store.remove('bot-library-rev', `${second.id}:1`);

  const [searchTool] = createLibraryTools({ tasks: app.tasks, store: app.store });
  const result = await searchTool.execute({ query: '合同' }, mockRunApi(task.taskId, task.runId), BACKGROUND_CONTEXT);

  const parsed = parseOutput(result);
  expect(parsed.results).toEqual([]);
  expect((parsed.unavailable as { noteId: string }[]).map(u => u.noteId).sort()).toEqual([first.id, second.id].sort());
  expect(parsed.message).toContain('《甲资料》v1');
  expect(parsed.message).toContain('《乙资料》v1');
});

test('the model input carries the snapshot without its content hashes', () => {
  const main = app.bots.list().find(b => b.isMain)!;
  app.workspace.addLibrary(main.botId, { title: '输入资料', content: '输入正文。', requestId: 'req-lib-input' });
  const task = app.tasks.send(main.botId, '看输入资料', 'req-task-input');

  const input = buildModelInput(app.tasks.get(task.taskId));
  expect(input).not.toContain('contentHash');
  expect(input).toContain('"librarySnapshot":[{"noteId"');
  expect(app.tasks.get(task.taskId).librarySnapshot?.[0]?.contentHash).toMatch(/^[0-9a-f]{64}$/);
});

test('a snapshot frozen without a content hash does not fall back to the current note', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const created = app.workspace.addLibrary(main.botId, {
    title: '旧快照资料',
    content: '旧快照冻结时的正文。',
    requestId: 'req-lib-legacy-snapshot',
  });
  const task = app.tasks.send(main.botId, '阅读旧快照资料', 'req-task-legacy-snapshot');
  const legacySnapshot = (task.librarySnapshot ?? []).map(({ noteId, revision, title, length }) => ({
    noteId, revision, title, length,
  }));
  app.store.put('task', task.taskId, { ...app.tasks.get(task.taskId), librarySnapshot: legacySnapshot });
  app.store.remove('bot-library-rev', `${created.id}:1`);

  const [, readTool] = createLibraryTools({ tasks: app.tasks, store: app.store });
  const result = await readTool.execute({ noteId: created.id }, mockRunApi(task.taskId, task.runId), BACKGROUND_CONTEXT);

  expect(parseOutput(result).status).toBe('revision_unavailable');
});

test('delegated child shares the parent snapshot', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const specialist = app.bots.create({ name: '分析助手', purpose: '负责分析数据' }, 'req-spec-bot').bot;

  const note = app.workspace.addLibrary(main.botId, {
    title: '共享业务资料',
    content: '主助手与专业助手共享此份资料快照。',
    requestId: 'req-lib-shared',
  });

  const parentTask = app.tasks.send(main.botId, `请让分析助手分析：${note.title}`, 'req-task-parent');
  expect(parentTask.librarySnapshot?.some(s => s.noteId === note.id)).toBe(true);

  const child = app.handoffs.admit(parentTask.taskId, {
    botId: specialist.botId,
    objective: '分析共享业务资料',
  });

  expect(child.librarySnapshot).toBeDefined();
  expect(child.librarySnapshot?.some(s => s.noteId === note.id)).toBe(true);
});

test('notes beyond 2000 chars are fully readable in 4000-char pages', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const chunk1 = 'A'.repeat(3000);
  const chunk2 = 'B'.repeat(2000);
  const full = chunk1 + chunk2; // 5000 chars

  const created = app.workspace.addLibrary(main.botId, {
    title: '超长文档',
    content: full,
    requestId: 'req-lib-long',
  });

  const task = app.tasks.send(main.botId, '阅读超长文档', 'req-task-long');

  const [, readTool] = createLibraryTools({ tasks: app.tasks, store: app.store });
  const api = mockRunApi(task.taskId, task.runId);

  // Page 1: 0..4000
  const res1 = await readTool.execute(
    { noteId: created.id, offset: 0, length: 4000 },
    api,
    BACKGROUND_CONTEXT
  );
  const p1 = parseOutput(res1);
  expect(p1.offset).toBe(0);
  expect(p1.totalLength).toBe(5000);
  expect(typeof p1.content === 'string' && p1.content.length).toBe(4000);
  expect(p1.truncated).toBe(true);

  // Page 2: 4000..5000
  const res2 = await readTool.execute(
    { noteId: created.id, offset: 4000, length: 4000 },
    api,
    BACKGROUND_CONTEXT
  );
  const p2 = parseOutput(res2);
  expect(p2.offset).toBe(4000);
  expect(typeof p2.content === 'string' && p2.content.length).toBe(1000);
  expect(p2.truncated).toBe(false);
});

test('search and read return the same decision passage from a frozen meeting record', async () => {
  const main = app.bots.list().find(bot => bot.isMain)!;
  const decision = '预算由财务复核，周五前提交。';
  const minutes = app.workspace.addLibrary(main.botId, {
    title: '周会纪要', requestId: 'minutes',
    content: '开场提及预算。' + 'İ📝背景材料。'.repeat(120) + decision + '其他议题。'.repeat(80),
  });
  app.workspace.addLibrary(main.botId, {
    title: '术语索引', requestId: 'glossary', content: '预算。'.repeat(50),
  });
  const task = app.tasks.send(main.botId, '请核对周会的决定', 'verify-decision');
  app.library.update(main.botId, minutes.id, 1, { title: '新版周会', content: '周一另议。' });
  const [search, read] = createLibraryTools(app);
  const api = mockRunApi(task.taskId, task.runId);
  const output = parseOutput(await search.execute({ query: '预算 财务 周五' }, api, BACKGROUND_CONTEXT));
  const [hit] = output.results as { noteId: string; revision: number; offset: number; snippet: string }[];
  expect(hit.noteId).toBe(minutes.id);
  expect(hit.revision).toBe(1);
  expect(hit.snippet).toContain(decision);
  expect(hit.offset).toBeGreaterThan(0);
  expect(hit.snippet).not.toMatch(/[\uD800-\uDFFF]/u);
  const page = parseOutput(await read.execute({
    noteId: hit.noteId, offset: hit.offset, length: hit.snippet.length,
  }, api, BACKGROUND_CONTEXT));
  expect(page).toMatchObject({ revision: 1, content: hit.snippet, offset: hit.offset });
});

test('title-only search identifies its preview and keeps it at the beginning of the source', () => {
  const doc = { noteId: 'a', revision: 1, title: '北区目标', content: '甲'.repeat(299) + '📎备注' };
  const [hit] = searchLibrary([doc], '北区目标');
  expect(hit).toMatchObject({ matchLocation: 'title', offset: 0, snippet: '甲'.repeat(299) });
});
