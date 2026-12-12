import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { BotDefinition } from '../src/contracts/domain.js';
import type { PermissionOverview } from '../src/bots/permissions.js';
import { feishuPlugin } from '../src/connectors/plugins/feishu/index.js';
import { connectorRevokePayload, PermissionsView } from '../web/src/PermissionsSettings';
import { DEMO_TOKEN, demoPlugin, DemoService } from './fixtures/demo-connector.js';
import { APP_ID, APP_SECRET, FakeFeishu } from './fixtures/fake-feishu.js';

// R2-16: Settings → 权限 reads every grant from the records that hold it and revokes through the existing APIs, so
// the assistant page and the next task see the change at once and there is no second copy of any grant.
const fixtures: { dir: string; app: Application; close: () => Promise<unknown> }[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.close();
    await f.app.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-permissions-'));
  const service = new DemoService();
  const feishu = new FakeFeishu();
  // A long delay keeps tasks queued: the test reads what each one froze at admission, not what it did.
  const app = await openApplication({
    dataDir: dir,
    delayMs: 60_000,
    testSimulation: true,
    connectorPlugins: [demoPlugin, feishuPlugin],
    connectorFetch: (input, init) => new URL(input).hostname === 'api.demo.test' ? service.fetch(input, init) : feishu.fetch(input, init),
  });
  const server = await createHttpServer(app);
  fixtures.push({ dir, app, close: () => server.close() });
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  const inject = async (method: 'GET' | 'PUT' | 'PATCH' | 'POST', url: string, payload?: object) => {
    const response = await server.inject({ method, url, ...(payload ? { payload } : {}) });
    return { status: response.statusCode, body: response.json() };
  };
  const overview = async () => (await inject('GET', '/api/permissions')).body as PermissionOverview;
  return { app, main, inject, overview };
}

test('lists each active assistant\'s grants from the existing records, main first, archived ones left out', async () => {
  const { app, main, inject, overview } = await setup();
  const writer = app.bots.create({ name: '写作助手', purpose: '写周报' }, 'b1').bot;
  const gone = app.bots.create({ name: '旧助手', purpose: '不用了' }, 'b2').bot;
  app.bots.finishArchive(gone.botId);
  expect((await inject('POST', '/api/connectors/demo/install', { fields: { token: DEMO_TOKEN } })).status).toBe(200);
  await inject('PUT', `/api/bots/${writer.botId}/connectors/demo`, { resources: ['acme/widgets', 'acme/gears'] });
  const skill = app.skills.create({ name: '周报', whenToUse: '写周报时', body: '先列变化', requestId: 's1' });
  app.skills.setForBot(writer.botId, [skill.skillId], 0);
  app.capabilities.update(main.botId, 0, { web: false });

  const result = await overview();
  expect(result.bots.map(bot => bot.name)).toEqual([main.name, '写作助手']);
  expect(result.bots[0]).toMatchObject({ web: { on: false, revision: 1 }, connectors: [], skills: { items: [] } });
  expect(result.bots[1]).toMatchObject({
    web: { on: true, revision: 0 },
    connectors: [{
      connectorId: 'demo', name: 'Demo', resourceLabel: '仓库', status: 'connected', resources: ['acme/widgets', 'acme/gears'],
    }],
    skills: { revision: 1, items: [{ skillId: skill.skillId, name: '周报' }] },
  });
  expect(result.computer).toEqual({ execution: 'ask', local: true });
  // The page shows what the API returned, nothing it could not revoke.
  const html = renderToStaticMarkup(createElement(PermissionsView, {
    overview: result, busy: undefined, status: '已撤销：Daily 的读取公开网页与联网搜索', error: '', onRevoke() {},
  }));
  expect(html).toContain('没有授予任何权限');
  expect(html).toContain('Demo：acme/widgets');
  // Same words as 助手详情 → 连接 (可读写 for a connector that can send, 可读取 for a read-only one).
  expect(html).toContain('仓库 · 可读写，发送前先确认');
  expect(html).toMatch(/role="status" aria-live="polite"[^>]*>已撤销：Daily 的读取公开网页与联网搜索</u);
  expect(html).toContain('连接器与电脑的撤销立即生效');
  expect(html).toContain('aria-label="撤销写作助手的技能“周报”"');
  const group = html.match(/<section[^>]*data-group="[^"]+"[^>]*>/u)?.[0];
  expect(group).toContain('aria-labelledby=');
  expect(html).toMatch(/<h3[^>]*tabindex="-1"[^>]*>/iu);
  expect(html.match(/data-slot="button"/gu)).toHaveLength((html.match(/data-revoke=/gu) ?? []).length);
  expect(html).not.toContain('旧助手');
});

test('names each granted resource by the title saved with it, and by its id when it has none', () => {
  const html = renderToStaticMarkup(createElement(PermissionsView, {
    overview: {
      bots: [{
        botId: 'b1', name: '会议助手', isMain: false, web: { on: false, revision: 0 },
        connectors: [{
          connectorId: 'feishu', name: '飞书', resourceLabel: '群或文档', status: 'connected',
          resources: ['chat:oc_1', 'chat:oc_2'], titles: { 'chat:oc_1': '群 · 项目周会群' }, writable: ['chat:oc_1'],
        }],
        skills: { revision: 0, items: [] },
      }],
      computer: { execution: 'off', local: true },
    },
    busy: undefined, status: '', error: '', onRevoke() {},
  }));
  expect(html).toContain('<strong>飞书：群 · 项目周会群</strong>');
  expect(html).toContain('<strong>飞书：chat:oc_2</strong>');
  expect(html).not.toContain('飞书：chat:oc_1');
  expect(html).toContain('aria-label="撤销会议助手的飞书群或文档“群 · 项目周会群”"');
  // Each item says what it allows: oc_2 has no write tool in this view, so it is only readable. A title that already
  // names its kind (群 · …) is not followed by the resource label again.
  expect(html).toContain('<strong>飞书：群 · 项目周会群</strong><small>可读写，发送前先确认</small>');
  expect(html).toContain('<strong>飞书：chat:oc_2</strong><small>群或文档 · 可读取</small>');
});

test('a revoke in 权限 shows in the assistant\'s own reads and is absent from the next task\'s frozen grants', async () => {
  const { app, main, inject, overview } = await setup();
  await inject('POST', '/api/connectors/demo/install', { fields: { token: DEMO_TOKEN } });
  await inject('PUT', `/api/bots/${main.botId}/connectors/demo`, { resources: ['acme/widgets', 'acme/gears'] });
  const skill = app.skills.create({ name: '周报', whenToUse: '写周报时', body: '先列变化', requestId: 's1' });
  app.skills.setForBot(main.botId, [skill.skillId], 0);
  const before = app.tasks.send(main.botId, '看看 acme/widgets', 't1');
  expect(before.capabilities).toEqual({ web: true });
  expect(before.connectorGrants).toMatchObject([{ connectorId: 'demo', resources: ['acme/widgets', 'acme/gears'] }]);
  expect(before.skillSnapshot?.map(item => item.skillId)).toEqual([skill.skillId]);

  const seen = (await overview()).bots[0]!;
  const web = await inject('PATCH', `/api/bots/${main.botId}/capabilities`, { expectedRevision: seen.web.revision, patch: { web: false } });
  expect(web.status).toBe(200);
  const payload = connectorRevokePayload(seen.connectors[0]!, 'acme/widgets');
  const repo = await inject('PUT', `/api/bots/${main.botId}/connectors/demo`, payload);
  expect(repo.body).toEqual({ resources: ['acme/gears'], titles: { 'acme/gears': 'acme/gears' }, writable: ['acme/gears'] });
  const skills = await inject('PUT', `/api/bots/${main.botId}/skills`, { skillIds: [], expectedRevision: seen.skills.revision });
  expect(skills.status).toBe(200);

  // 助手详情 reads these same endpoints.
  expect((await inject('GET', `/api/bots/${main.botId}/capabilities`)).body.web).toBe(false);
  expect((await inject('GET', `/api/bots/${main.botId}/connectors/demo`)).body.resources).toEqual(['acme/gears']);
  expect((await inject('GET', `/api/bots/${main.botId}/skills`)).body.skillIds).toEqual([]);
  const after = app.tasks.send(main.botId, '再看看', 't2');
  expect(after.capabilities).toEqual({ web: false });
  expect(after.connectorGrants).toMatchObject([{ connectorId: 'demo', resources: ['acme/gears'] }]);
  expect(after.skillSnapshot).toBeUndefined();
  // The task admitted before the revoke keeps what it was admitted with.
  expect(app.tasks.get(before.taskId).skillSnapshot?.map(item => item.skillId)).toEqual([skill.skillId]);
  expect((await overview()).bots[0]).toMatchObject({ web: { on: false }, skills: { items: [] } });
});

test.each(['feishu.cn', 'larksuite.com'])('rechecks connection identity when revoking the same chat after a %s reconnect', async domain => {
  const { app, main, inject, overview } = await setup();
  const chat = 'chat:oc_1';
  const path = `/api/bots/${main.botId}/connectors/feishu`;
  const attach = async (domain: string) => {
    const fields = { app_id: APP_ID, app_secret: APP_SECRET, domain };
    expect((await inject('POST', '/api/connectors/feishu/install', { fields })).status).toBe(200);
    expect((await inject('PUT', path, { resources: [chat] })).status).toBe(200);
  };
  await attach('feishu.cn');
  const stale = (await overview()).bots[0].connectors[0];
  expect(stale.connectionRevision).toBe(1);
  await attach(domain);
  const { connectionRevision: _revision, ...legacy } = stale;
  for (const grant of [stale, legacy]) {
    const response = await inject('PUT', path, connectorRevokePayload(grant, chat));
    expect(response.status).toBe(409);
    expect(response.body.error).toContain('刷新');
    expect(response.body.code).toBe('connector_revision_changed');
  }
  // An expired login still allows revoking its grants, as long as the user is looking at that login.
  if (domain === 'larksuite.com') app.connectors.markNeedsReauth('feishu');
  const current = (await overview()).bots[0].connectors[0];
  expect(current).toMatchObject({ name: domain === 'feishu.cn' ? '飞书' : 'Lark', connectionRevision: 2, resources: [chat] });
  expect((await inject('PUT', path, connectorRevokePayload(current, chat))).status).toBe(200);
  expect((await overview()).bots[0].connectors).toEqual([]);
});

test('a revoke sent from a stale overview is refused with 409 and leaves the newer grant alone', async () => {
  const { app, main, inject, overview } = await setup();
  await inject('POST', '/api/connectors/demo/install', { fields: { token: DEMO_TOKEN } });
  await inject('PUT', `/api/bots/${main.botId}/connectors/demo`, { resources: ['acme/widgets'] });
  const skill = app.skills.create({ name: '周报', whenToUse: '写周报时', body: '先列变化', requestId: 's1' });
  app.skills.setForBot(main.botId, [skill.skillId], 0);
  const stale = (await overview()).bots[0]!;
  // Another device changes each grant after this page read it.
  app.capabilities.update(main.botId, stale.web.revision, { web: true });
  await inject('PUT', `/api/bots/${main.botId}/connectors/demo`, { resources: ['acme/widgets', 'acme/bolts'] });
  app.skills.setForBot(main.botId, [skill.skillId], stale.skills.revision);

  const web = await inject('PATCH', `/api/bots/${main.botId}/capabilities`, {
    expectedRevision: stale.web.revision, patch: { web: false },
  });
  const repo = await inject('PUT', `/api/bots/${main.botId}/connectors/demo`, { resources: [], expected: stale.connectors[0]!.resources });
  const skills = await inject('PUT', `/api/bots/${main.botId}/skills`, { skillIds: [], expectedRevision: stale.skills.revision });
  expect([web.status, repo.status, skills.status]).toEqual([409, 409, 409]);
  expect(repo.body.error).toBe('授权已在别处修改，请刷新后再改');
  expect((await overview()).bots[0]).toMatchObject({
    web: { on: true }, connectors: [{ resources: ['acme/widgets', 'acme/bolts'] }], skills: { items: [{ name: '周报' }] },
  });
});
