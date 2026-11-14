import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { BotDefinition, TaskRecord } from '../src/contracts/domain.js';

// Every update event reloads the chat. Each task froze up to 6 library notes of 2,000 characters, so a 100-task chat
// was about 1.5 MB per reload, nearly all of it note text the chat only shows when a snapshot is opened.
let dir: string;
let app: Application | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-payload-'));
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

test('the chat lists snapshot notes without their text; the task itself still has it', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 0, testSimulation: true });
  const server = await createHttpServer(app);
  const main = app.bots.list().find(b => b.isMain) as BotDefinition;
  const text = '项目进展记录。'.repeat(250);
  for (let i = 0; i < 6; i++) app.workspace.addLibrary(main.botId, { title: `资料 ${i}`, content: text, requestId: `n${i}` });
  for (let i = 0; i < 30; i++) {
    const t = app.tasks.send(main.botId, `第 ${i} 个请求`, `t${i}`);
    app.tasks.finish(t.taskId, 'succeeded', `第 ${i} 份回复`);
  }
  const chat = await server.inject({ method: 'GET', url: `/api/bots/${main.botId}/chat` });
  const tasks = chat.json().tasks as TaskRecord[];
  expect(chat.body).not.toContain(text.slice(0, 200));
  expect(chat.body.length).toBeLessThan(80_000);
  const note = tasks[0].libraryContext![0];
  expect(note).toMatchObject({ title: expect.stringMatching(/^资料 /), revision: 1, omitted: true, content: '' });
  for (const field of ['sourceContext', 'summarySnapshot', 'routineContext', 'delegationContext', 'memoryContext']) {
    expect(tasks[0]).not.toHaveProperty(field);
  }
  const full = (await server.inject({ method: 'GET', url: `/api/tasks/${tasks[0].taskId}` })).json() as TaskRecord;
  expect(full.libraryContext![0].content).toBe(text);
  expect(full.libraryContext![0].omitted).toBeUndefined();
  await server.close();
});

test('a listed snapshot says it is reading the text instead of showing an empty note', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { TaskLibrarySnapshot } = await import('../web/src/TaskArtifacts');
  const task = {
    taskId: 't', libraryContext: [{ id: 'n', title: '项目更新', content: '', revision: 2, truncated: false, omitted: true as const }],
  } as unknown as TaskRecord;
  const html = renderToStaticMarkup(createElement(TaskLibrarySnapshot, { task }));
  expect(html).toContain('项目更新');
  expect(html).toContain('正在读取…');
  expect(html).not.toContain('<pre></pre>');
});
