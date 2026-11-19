import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { Deliverable } from '../src/contracts/deliverable.js';
import { GROUP_KIND, type GroupChat } from '../src/contracts/group-chat.js';

const SYNTHETIC_DELAY_MS = 60_000;
const PAGE_BODY = '# Synthetic scope report\n\nOnly synthetic regression material: page-body-scope-marker.';
const REPLY = 'The independent document is ready; this is not its body.';
type HttpServer = Awaited<ReturnType<typeof createHttpServer>>;
const fixtures: { dir: string; app: Application; server?: HttpServer }[] = [];

afterEach(async () => {
  for (const { dir, app, server } of fixtures.splice(0)) {
    await server?.close();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

async function setup(scope: 'private' | 'group' | 'delegated' = 'private') {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-page-api-scope-'));
  const app = await openApplication({ dataDir: dir, delayMs: SYNTHETIC_DELAY_MS, testSimulation: true });
  const fixture: (typeof fixtures)[number] = { dir, app };
  fixtures.push(fixture);
  const server = await createHttpServer(app);
  fixture.server = server;
  const author = app.bots.create({ name: '作者', purpose: '合成文档回归' }, 'author').bot;
  const host = app.bots.list().find(bot => bot.isMain)!;
  const group: GroupChat = {
    groupId: 'synthetic-group', ownerId: host.ownerId, name: '合成群', hostBotId: host.botId,
    memberBotIds: [author.botId], status: 'active', revision: 1,
    createdAt: author.createdAt, updatedAt: author.updatedAt,
  };
  if (scope === 'group') app.store.put(GROUP_KIND, group.groupId, group);
  const parent = scope === 'delegated'
    ? app.tasks.send(host.botId, '让作者写一份项目报告', 'parent') : undefined;
  if (parent) app.tasks.patch(parent.taskId, { delegationContext: [author] });
  const task = parent
    ? app.handoffs.admit(parent.taskId, { botId: author.botId, objective: '写一份项目报告' })
    : app.tasks.send(author.botId, '请写一份项目报告', 'source');
  if (scope === 'group') app.tasks.patch(task.taskId, { groupId: group.groupId, origin: 'group' });
  // Publish through the real authority/field validation while the synthetic task is still active.
  const page = app.pages.publish(task.taskId, {
    instruction: '写一份项目报告', title: 'Synthetic scope report', content: PAGE_BODY,
  });
  app.tasks.finish(task.taskId, 'succeeded', REPLY);
  return { app, server, author, host, task, parent, page, group };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

function bodyUrls({ page, task }: Fixture): string[] {
  const pageId = encodeURIComponent(page.id);
  const taskId = encodeURIComponent(task.taskId);
  return [
    `/api/pages/${pageId}`,
    `/api/pages/${pageId}/download`,
    `/api/pages/${pageId}/download?format=html`,
    `/api/deliverables/${pageId}`,
    `/api/tasks/${taskId}/artifact`,
    `/api/tasks/${taskId}/record`,
  ];
}

async function expectReadable(fixture: Fixture, listed = true) {
  for (const url of bodyUrls(fixture)) {
    const response = await fixture.server.inject(url);
    expect(response.statusCode, url).toBe(200);
    expect(response.body, url).toContain('page-body-scope-marker');
    if (!url.endsWith('/record')) expect(response.body, url).not.toContain(REPLY);
  }
  const list = await fixture.server.inject('/api/deliverables');
  expect(list.statusCode).toBe(200);
  const ids = list.json<{ deliverables: Deliverable[] }>().deliverables.map(page => page.id);
  if (listed) expect(ids).toContain(fixture.page.id);
  else expect(ids).not.toContain(fixture.page.id);
}

async function expectUnavailable(fixture: Fixture) {
  for (const url of bodyUrls(fixture)) {
    const response = await fixture.server.inject(url);
    expect.soft([403, 404, 409], url).toContain(response.statusCode);
    expect.soft(response.body, url).not.toContain('page-body-scope-marker');
  }
  for (const query of ['', '?selection=saved', '?selection=candidate']) {
    const response = await fixture.server.inject(`/api/deliverables${query}`);
    expect.soft(response.statusCode, `list${query}`).toBe(200);
    if (response.statusCode === 200) {
      const ids = response.json<{ deliverables: Deliverable[] }>().deliverables.map(page => page.id);
      expect.soft(ids, `list${query}`).not.toContain(fixture.page.id);
    }
    expect.soft(response.body, `list${query}`).not.toContain('page-body-scope-marker');
  }
}

test.each(['private', 'group', 'delegated'] as const)(
  '%s explicit Page exposes the same published body through every HTTP reader', async scope => {
    const fixture = await setup(scope);
    await expectReadable(fixture);
    const response = await fixture.server.inject(`/api/pages/${encodeURIComponent(fixture.page.id)}`);
    expect(response.json<{ content: string }>().content).toBe(PAGE_BODY);
    expect(fixture.app.deliverables.forTask(fixture.task.taskId)?.page?.content).toBe(PAGE_BODY);
  },
);

test('excluding a Page removes it from result lists but keeps its body and history readable', async () => {
  const fixture = await setup();
  await expectReadable(fixture);
  const removed = await fixture.server.inject({
    method: 'POST', url: `/api/tasks/${encodeURIComponent(fixture.task.taskId)}/deliverable`, payload: { saved: false },
  });
  expect(removed.statusCode).toBe(200);
  expect(removed.json<{ deliverable: Deliverable }>().deliverable.excluded).toBe(true);
  await expectReadable(fixture, false);
  const list = await fixture.server.inject('/api/deliverables');
  expect(list.json<{ deliverables: Deliverable[] }>().deliverables.map(page => page.id)).not.toContain(fixture.page.id);
  const chat = await fixture.server.inject(`/api/bots/${fixture.author.botId}/chat`);
  expect(chat.json<{ pages: Deliverable[] }>().pages.map(page => page.id)).toContain(fixture.page.id);
  const pageDetail = await fixture.server.inject(`/api/pages/${encodeURIComponent(fixture.page.id)}`);
  expect(pageDetail.json<{ versions: Deliverable[] }>().versions.map(page => page.id)).toContain(fixture.page.id);
  const restored = await fixture.server.inject({
    method: 'POST', url: `/api/tasks/${fixture.task.taskId}/deliverable`, payload: { saved: true },
  });
  expect(restored.statusCode).toBe(200);
  await expectReadable(fixture);
  await fixture.server.inject({
    method: 'POST', url: `/api/tasks/${fixture.task.taskId}/deliverable`, payload: { saved: false },
  });
  const detail = await fixture.server.inject(`/api/deliverables/${encodeURIComponent(fixture.page.id)}`);
  expect(detail.statusCode).toBe(200);
  expect(detail.json<{ deliverable: Deliverable }>().deliverable.excluded).toBe(true);
});

test('recalling a Page source redacts frozen references from chat and prevents reruns', async () => {
  const fixture = await setup();
  const reference = { id: fixture.page.id, version: fixture.page.version };
  const reader = fixture.app.tasks.send(fixture.author.botId, '请解释这份文档', 'reader', { pageReference: reference });
  const sourceMessage = fixture.app.store.chat(fixture.author.botId)
    .find(message => message.role === 'user' && message.taskId === fixture.task.taskId);
  expect(sourceMessage).toBeDefined();
  const recalled = await fixture.server!.inject({
    method: 'POST', url: `/api/bots/${encodeURIComponent(fixture.author.botId)}/messages/${sourceMessage!.id}/recall`,
  });
  expect(recalled.statusCode).toBe(200);
  expect(fixture.app.tasks.get(reader.taskId).pageReference?.content).toBe('');
  const chat = await fixture.server!.inject(`/api/bots/${encodeURIComponent(fixture.author.botId)}/chat`);
  expect(chat.statusCode).toBe(200);
  expect(chat.body).not.toContain('page-body-scope-marker');
  const task = await fixture.server!.inject(`/api/tasks/${encodeURIComponent(reader.taskId)}`);
  expect(task.statusCode).toBe(200);
  expect(task.body).not.toContain('page-body-scope-marker');
  expect(fixture.app.tasks.get(reader.taskId).status).toBe('cancelled');
  expect(() => fixture.app.tasks.send(fixture.author.botId, '重试引用', 'rerun', { rerunOf: reader })).toThrow();
});

test.each(['group', 'delegated'] as const)(
  '%s source recall clears host and child references and persists their cancellation', async scope => {
    const { app, page, group, host, author, task, parent, server } = await setup(scope);
    if (parent) app.tasks.finish(parent.taskId, 'succeeded', '已交付');
    const reference = { id: page.id, version: page.version };
    const reader = scope === 'group'
      ? app.groups.send(group.groupId, {
          content: '总结报告', mentions: [author.botId], clientRequestId: 'group-reader', pageReference: reference,
        })
      : app.tasks.send(host.botId, '让作者总结报告', 'delegated-reader', { pageReference: reference });
    if (scope === 'delegated') app.tasks.patch(reader.taskId, { delegationContext: [author] });
    const child = app.handoffs.admit(reader.taskId, { botId: author.botId, objective: '总结报告' });
    const source = parent ?? task;
    const botId = parent ? host.botId : author.botId;
    const conversation = parent ? host.botId : author.botId;
    const messageId = app.store.taskMessageIds(source.taskId, 'user')[0];
    const result = app.tasks.recall(botId, messageId, conversation);
    expect(result.alsoStop).toContain(reader.taskId);
    for (const id of [reader.taskId, child.taskId]) {
      expect(app.tasks.get(id)).toMatchObject({
        status: 'cancelled', cancellationPending: true, pageReference: { content: '', title: '' },
      });
      const response = await server.inject(`/api/tasks/${id}`);
      expect(response.body).not.toContain('page-body-scope-marker');
    }
    expect(() => app.handoffs.admit(reader.taskId, { botId: author.botId, objective: '总结报告' })).toThrow();
  },
);

test('task HTTP projections never expose frozen Page text, including old references predating recall cleanup', async () => {
  const { app, author, page, task, server } = await setup();
  const reader = app.tasks.send(author.botId, '总结报告', 'old-reader', {
    pageReference: { id: page.id, version: page.version },
  });
  app.tasks.patch(task.taskId, { messageRecalledAt: new Date().toISOString() });
  expect(app.tasks.get(reader.taskId).pageReference?.content).toBe(PAGE_BODY);
  for (const url of [`/api/tasks/${reader.taskId}`, `/api/bots/${author.botId}/chat`]) {
    const response = await server.inject(url);
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('page-body-scope-marker');
  }
});

test('recalled parent makes a legally delegated Page unavailable through every body reader', async () => {
  const fixture = await setup('delegated');
  await expectReadable(fixture);
  fixture.app.tasks.patch(fixture.parent!.taskId, { messageRecalledAt: new Date().toISOString() });
  await expectUnavailable(fixture);
});

test('recalled source makes its explicit Page unavailable through every body reader', async () => {
  const fixture = await setup();
  await expectReadable(fixture);
  fixture.app.tasks.patch(fixture.task.taskId, { messageRecalledAt: new Date().toISOString() });
  await expectUnavailable(fixture);
});

test('archived author makes its explicit Page unavailable without breaking result lists', async () => {
  const fixture = await setup();
  await expectReadable(fixture);
  fixture.app.store.put('bot', fixture.author.botId, { ...fixture.author, status: 'archived' });
  await expectUnavailable(fixture);
});

test.each(['archived-group', 'departed-member'] as const)(
  '%s removes a published group Page from every body reader and list', async state => {
    const fixture = await setup('group');
    await expectReadable(fixture);
    const group: GroupChat = state === 'archived-group'
      ? { ...fixture.group, status: 'archived' } : { ...fixture.group, memberBotIds: [] };
    fixture.app.store.put(GROUP_KIND, group.groupId, group);
    await expectUnavailable(fixture);
  },
);

test('legacy candidates remain readable for historical management but only saved replies become Pages', async () => {
  const { app, server, author } = await setup();
  const task = app.tasks.send(author.botId, '聊聊合成测试', 'legacy');
  const legacyBody = '# Synthetic legacy report\n\nHistorical body remains readable.';
  app.tasks.finish(task.taskId, 'succeeded', legacyBody);
  const candidate = app.deliverables.forTask(task.taskId)!;
  expect(candidate.page).toBeUndefined();
  expect(candidate.excluded).toBeUndefined();
  const id = encodeURIComponent(candidate.id);
  const detail = await server.inject(`/api/deliverables/${id}`);
  expect(detail.statusCode).toBe(200);
  expect(detail.json<{ response: string }>().response).toBe(legacyBody);
  const candidates = await server.inject('/api/deliverables?selection=candidate');
  expect(candidates.statusCode).toBe(200);
  expect(candidates.json<{ deliverables: Deliverable[] }>().deliverables.map(page => page.id)).toContain(candidate.id);
  expect((await server.inject(`/api/pages/${id}`)).statusCode).toBe(404);
  const saved = await server.inject({
    method: 'POST', url: `/api/tasks/${encodeURIComponent(task.taskId)}/deliverable`, payload: { saved: true },
  });
  expect(saved.statusCode).toBe(200);
  const page = await server.inject(`/api/pages/${id}`);
  expect(page.statusCode).toBe(200);
  expect(page.json<{ content: string }>().content).toBe(legacyBody);
  for (const url of [`/api/pages/${id}/download`, `/api/tasks/${encodeURIComponent(task.taskId)}/artifact`]) {
    const response = await server.inject(url);
    expect(response.statusCode, url).toBe(200);
    expect(response.body, url).toContain(legacyBody);
  }
});

test('Page routes preserve workspace owner checks on every result reader and selection mutation', async () => {
  const fixture = await setup();
  await expectReadable(fixture);
  const task = fixture.app.tasks.get(fixture.task.taskId);
  fixture.app.store.put('task', task.taskId, {
    ...task, botSnapshot: { ...task.botSnapshot, ownerId: 'synthetic-foreign-owner' },
  });
  for (const url of bodyUrls(fixture)) {
    const response = await fixture.server.inject(url);
    expect(response.statusCode, url).toBe(403);
    expect(response.body, url).not.toContain('page-body-scope-marker');
  }
  const list = await fixture.server.inject('/api/deliverables');
  expect(list.statusCode).toBe(200);
  expect(list.json<{ deliverables: Deliverable[] }>().deliverables.map(page => page.id)).not.toContain(fixture.page.id);
  const mutation = await fixture.server.inject({
    method: 'POST', url: `/api/tasks/${encodeURIComponent(task.taskId)}/deliverable`, payload: { saved: false },
  });
  expect(mutation.statusCode).toBe(403);
  expect(fixture.app.deliverables.get(fixture.page.id)?.excluded).toBeUndefined();
});

test('real HTTP selection and export schemas reject malformed fields without altering the Page', async () => {
  const fixture = await setup();
  const url = `/api/tasks/${encodeURIComponent(fixture.task.taskId)}/deliverable`;
  for (const payload of [{ saved: 'invalid' }, {}, { saved: {} }]) {
    expect((await fixture.server.inject({ method: 'POST', url, payload })).statusCode).toBe(400);
  }
  const id = encodeURIComponent(fixture.page.id);
  expect((await fixture.server.inject(`/api/pages/${id}/download?format=pdf`)).statusCode).toBe(400);
  expect((await fixture.server.inject('/api/deliverables?selection=invalid')).statusCode).toBe(400);
  expect(fixture.app.deliverables.get(fixture.page.id)?.excluded).toBeUndefined();
  await expectReadable(fixture);
});

test('an archived group also hides a saved legacy reply in history and both download routes', async () => {
  const fixture = await setup('group');
  const { app, page, task, group } = fixture;
  app.tasks.patch(task.taskId, { response: PAGE_BODY });
  app.store.put('deliverable', page.id, { ...page, excluded: false, page: undefined });
  await expectReadable(fixture);
  app.store.put(GROUP_KIND, group.groupId, { ...group, status: 'archived' });
  await expectUnavailable(fixture);
});
