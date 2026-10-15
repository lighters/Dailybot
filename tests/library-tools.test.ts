import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { ToolRegistration } from '@earendil-works/pi-durable';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { searchLibrary } from '../src/bots/library-search.js';
import { createLibraryTools } from '../src/tools/library-tools.js';
import type { LibraryNote } from '../src/bots/workspace.js';
import type { LibraryRevisionRecord } from '../src/contracts/domain.js';

type ToolApi = Parameters<ToolRegistration['execute']>[1];

let dir: string;
let app: Application;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-lib-tools-'));
  app = await openApplication({ dataDir: dir, delayMs: 10, maxRequests: 12 });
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
  app.workspace.deleteLibrary(main.botId, created.id);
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
