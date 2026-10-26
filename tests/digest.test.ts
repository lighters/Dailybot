import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Context } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { DigestItem } from '../src/contracts/digest.js';
import type { TaskRecord } from '../src/contracts/domain.js';
import { createHttpServer } from '../src/api/routes.js';
import { visibleToolNames } from '../src/tools/registry.js';
import { DigestCard } from '../web/src/DigestCard';

// R7-02 direction C (branch): a run publishes its news items as one card in the assistant's chat. Each item says what
// happened, why it matters and where it came from, marked firsthand or not and checked or not.
const WAIT_MS = 10_000;
const ITEMS: DigestItem[] = [
  {
    topic: 'AI 编程助手', title: '某编辑器发布后台代理（合成）', body: '可以在云端跑测试再提交。',
    why: '你在评估让助手直接改仓库。', source: { url: 'https://example.com/release', firsthand: true, verified: true, date: '2026-10-26' },
  },
  {
    topic: 'Agent 实践', title: '一篇团队复盘（合成）', body: '代理返工率在第三周下降。',
    why: '可作为提交前跑检查的佐证。', source: { url: 'https://example.com/blog', firsthand: false, verified: false },
  },
];

let dir: string;
let app: Application | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-digest-'));
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function open(testProviders?: Parameters<typeof openApplication>[0]['testProviders']): Promise<Application> {
  app = await openApplication({
    dataDir: join(dir, 'app'),
    delayMs: testProviders ? 1 : 60_000,
    ...(testProviders ? { testProviders } : {}),
  });
  return app;
}

const research = (application: Application) =>
  application.bots.create({ name: '研究助手', purpose: '整理行业动态' }, 'research').bot;

test('a live run publishes its items as the task\'s digest, once', async () => {
  const handle = fauxProvider({
    provider: 'fake-digest',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  let toolResult = '';
  const application = await open([handle.provider]);
  const bot = research(application);
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('publish_digest', { items: ITEMS }, { id: 'd1' }), { stopReason: 'toolUse' }),
    async (context: Context) => {
      const last = context.messages.at(-1);
      if (last?.role === 'toolResult') toolResult = last.content.map(part => (part.type === 'text' ? part.text : '')).join('');
      return fauxAssistantMessage(fauxText('第 1 期两条，见下方动态卡。'));
    },
  ]);
  const task = application.tasks.send(bot.botId, '整理今天 AI 编程助手的动态', 'live');
  await application.waitForTask(task.taskId, WAIT_MS);
  expect(application.tasks.get(task.taskId).status).toBe('succeeded');
  expect(JSON.parse(toolResult)).toEqual({ published: 2 });
  expect(application.tasks.steps(task.taskId).map(step => step.label)).toEqual(['发布动态']);
  expect(application.tasks.get(task.taskId).digest).toEqual(ITEMS);
});

test('a digest takes only web links, is published once per run, and goes to that run alone', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, '整理动态', 'k1');
  const bad = [{ ...ITEMS[0], source: { ...ITEMS[0].source, url: 'javascript:alert(1)' } }];
  expect(() => application.tasks.publishDigest(task.taskId, bad)).toThrow('来源链接只能是 http 或 https');
  const padded = [{ ...ITEMS[1], title: `  ${ITEMS[1].title}  ` }];
  expect(application.tasks.publishDigest(task.taskId, padded).digest).toEqual([ITEMS[1]]);
  expect(() => application.tasks.publishDigest(task.taskId, ITEMS)).toThrow('本轮已经发布过动态');
  const other = application.tasks.send(bot.botId, '别的事', 'k2');
  expect(application.tasks.get(other.taskId).digest).toBeUndefined();
});

test('only the user\'s chat and plan runs can publish; hand-offs, groups and mail-triggered runs cannot', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, '整理动态', 'k1');
  const sees = (patch: Partial<TaskRecord>) =>
    visibleToolNames({ ...task, ...patch }, { live: true, searchAvailable: false }, ['publish_digest']).has('publish_digest');
  expect(sees({ origin: 'chat' })).toBe(true);
  expect(sees({ origin: 'routine' })).toBe(true);
  expect(sees({ origin: 'delegation' })).toBe(false);
  expect(sees({ origin: 'group' })).toBe(false);
  expect(sees({ origin: 'routine', mailSnapshot: { mailbox: 'INBOX', mails: [], omitted: 0, unscanned: 0 } })).toBe(false);
});

test('the chat carries the digest with its task', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, '整理动态', 'k1');
  application.tasks.publishDigest(task.taskId, ITEMS);
  const server = await createHttpServer(application);
  try {
    const chat = (await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/chat` })).json();
    expect(chat.tasks.find((t: TaskRecord) => t.taskId === task.taskId)?.digest).toEqual(ITEMS);
  } finally {
    await server.close();
  }
});

test('the card shows what happened, why it matters and the source, marked firsthand or not and checked or not', () => {
  const html = renderToStaticMarkup(createElement(DigestCard, { items: ITEMS, onDiscuss() {}, onLessLike() {} }));
  expect(html).toContain('AI 编程助手');
  expect(html).toContain('某编辑器发布后台代理（合成）');
  expect(html).toContain('可以在云端跑测试再提交。');
  expect(html).toContain('与你有关：你在评估让助手直接改仓库。');
  expect(html).toContain('一手 · 已核实 · 2026-10-26');
  expect(html).toContain('二手 · 未核实');
  expect(html).toMatch(/href="https:\/\/example.com\/release"[^>]*rel="noopener noreferrer"/u);
  expect(html.match(/>讨论这一条</gu)).toHaveLength(2);
  expect(html.match(/>少一点这类</gu)).toHaveLength(2);
});
