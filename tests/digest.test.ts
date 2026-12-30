import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Context } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { digestMarkdown, withDigest, DIGEST_ITEMS_MAX, type DigestItem } from '../src/contracts/digest.js';
import { DeliverableCard } from '../web/src/Deliverable';
import { deliverableDownload } from '../src/artifacts/chat-artifact.js';
import type { ChatMessage, TaskRecord } from '../src/contracts/domain.js';
import { createHttpServer } from '../src/api/routes.js';
import { visibleToolNames } from '../src/tools/registry.js';
import { DigestCard } from '../web/src/DigestCard';
import { ChatMessages, type ChatMessagesProps } from '../web/src/ChatMessages';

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

// What is stored when the run read no page: the model's "verified" alone does not make an item 已核实.
const UNREAD: DigestItem[] = ITEMS.map(item => ({ ...item, source: { ...item.source, verified: false } }));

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
    testSimulation: true,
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
  let prompt = '';
  let fields: string[] = [];
  const application = await open([handle.provider]);
  const bot = research(application);
  handle.appendResponses([
    async (context: Context) => {
      const system = context.messages.filter(message => message.role === 'system');
      const tools = system.flatMap(message => message.toolsAdded ?? []);
      prompt = JSON.stringify(system.map(message => [message.content, message.sections]));
      const schema = tools.find(tool => tool.name === 'publish_digest')?.parameters;
      if (schema && 'properties' in schema && schema.properties) fields = Object.keys(schema.properties);
      return fauxAssistantMessage(fauxToolCall('publish_digest', { items: ITEMS }, { id: 'd1' }), { stopReason: 'toolUse' });
    },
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
  expect(fields).toEqual(['items']);
  expect(prompt).toContain('publish_digest 只传 items');
  expect(prompt).not.toContain('所有具备副作用的工具均需传入 instruction');
  expect(prompt).toContain('逐字摘自本轮用户要求该动作的原文');
  expect(application.tasks.steps(task.taskId).map(step => step.label)).toEqual(['发布动态']);
  expect(application.tasks.get(task.taskId).digest).toEqual(UNREAD);
});

test('a digest takes only web links, is published once per run, and goes to that run alone', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, '整理动态', 'k1');
  const bad = [{ ...ITEMS[0], source: { ...ITEMS[0].source, url: 'javascript:alert(1)' } }];
  expect(() => application.tasks.publishDigest(task.taskId, bad)).toThrow('来源链接只能是 http 或 https');
  const padded = [{ ...ITEMS[1], title: `  ${ITEMS[1].title}  ` }];
  expect(application.tasks.publishDigest(task.taskId, padded).digest).toEqual([UNREAD[1]]);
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
  // A confirmed hand-off card's words are the main assistant's, not the user's asking for news.
  expect(sees({ origin: 'chat', fromCard: true })).toBe(false);
});

test('the chat carries the digest with its task', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, '整理动态', 'k1');
  application.tasks.publishDigest(task.taskId, ITEMS);
  const server = await createHttpServer(application);
  try {
    const chat = (await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/chat` })).json();
    expect(chat.tasks.find((t: TaskRecord) => t.taskId === task.taskId)?.digest).toEqual(UNREAD);
  } finally {
    await server.close();
  }
});

test('the card shows what happened, why it matters and the source, and names its buttons by what they show', () => {
  const card = { items: ITEMS, ranAt: '2026-10-27T00:00:00Z', onDiscuss() {}, onLessLike() {} };
  const html = renderToStaticMarkup(createElement(DigestCard, card));
  expect(html).toContain('AI 编程助手');
  expect(html).toContain('某编辑器发布后台代理（合成）');
  expect(html).toContain('可以在云端跑测试再提交。');
  expect(html).toContain('与你有关：你在评估让助手直接改仓库。');
  // The source's kind is the assistant's judgement; 本次读过原文 is what the product checked.
  expect(html).toContain('助手判断为原始来源 · 本次读过原文 · 发布于 2026-10-26');
  expect(html).toContain('助手判断为转述 · 未核实');
  expect(html).toMatch(/href="https:\/\/example.com\/release"[^>]*rel="noopener noreferrer"/u);
  expect(html).toContain('aria-label="example.com，某编辑器发布后台代理（合成），在新窗口打开"');
  expect(html).toContain('aria-label="讨论这一条：某编辑器发布后台代理（合成）"');
  expect(html.match(/>讨论这一条</gu)).toHaveLength(2);
  expect(html.match(/>少一点这类</gu)).toHaveLength(2);
  // Outside a plan run there is no plan to ask for less of.
  const once = renderToStaticMarkup(createElement(DigestCard, { items: ITEMS, ranAt: '2026-10-27T00:00:00Z', onDiscuss() {} }));
  expect(once).not.toContain('少一点这类');
});

test('a replayed publish of the same items succeeds; other items, odd links or dates and hand-off cards are refused', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, '整理动态', 'k1');
  application.tasks.publishDigest(task.taskId, ITEMS);
  // A host killed after the commit replays the call: same items, same answer.
  expect(application.tasks.publishDigest(task.taskId, ITEMS).digest).toEqual(UNREAD);
  expect(() => application.tasks.publishDigest(task.taskId, [ITEMS[1]])).toThrow('本轮已经发布过动态');
  const fresh = () => application.tasks.send(bot.botId, '整理动态', `k-${Math.random()}`);
  const withSource = (source: Partial<DigestItem['source']>) => [{ ...ITEMS[0], source: { ...ITEMS[0].source, ...source } }];
  for (const url of ['http://[', 'https://user:secret@example.com/x']) {
    expect(() => application.tasks.publishDigest(fresh().taskId, withSource({ url }))).toThrow('来源链接只能是 http 或 https');
  }
  expect(() => application.tasks.publishDigest(fresh().taskId, withSource({ date: '2026/10/26' }))).toThrow('日期');
  const card = application.tasks.send(bot.botId, '整理动态', 'k-card', { fromCard: true });
  expect(() => application.tasks.publishDigest(card.taskId, ITEMS)).toThrow('这里不能发布动态');
});

test('the next run of a plan sees the titles and links the last run published', async () => {
  const application = await open();
  const bot = research(application);
  const schedule = { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [1], times: ['08:00'] };
  const plan = application.workspace.createRoutine(bot.botId, {
    name: '每天 AI 动态', prompt: '整理 AI 编程助手的动态', schedule, requestId: 'plan', notifyOnlyOnChange: true,
  });
  const run = application.workspace.runRoutineNow(bot.botId, plan.id, 'run-1');
  application.tasks.publishDigest(run.taskId, ITEMS);
  application.tasks.finish(run.taskId, 'succeeded', '第 1 期两条。');
  const next = application.tasks.send(bot.botId, '整理 AI 编程助手的动态', 'run-2', {
    origin: 'routine',
    routineExecution: {
      routineId: plan.id, routineName: '每天 AI 动态', scheduledAt: new Date().toISOString(), revision: 1, onlyChanges: true,
    },
  });
  expect(next.previousRun?.digest).toEqual(ITEMS.map(item => ({ title: item.title, url: item.source.url })));
});

// Each issue says which version of the plan's instructions (the user's preferences) it was made from: the time they were
// last set, frozen when the run is admitted, so editing the plan changes later issues only.
test('a plan run freezes when the plan\'s instructions were last set; renames and pauses do not move it', async () => {
  const application = await open();
  const bot = research(application);
  const schedule = { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [1], times: ['08:00'] };
  const plan = application.workspace.createRoutine(bot.botId, {
    name: '每天 AI 动态', prompt: '整理 AI 编程助手的动态', schedule, requestId: 'plan',
  });
  expect(plan.promptUpdatedAt).toBe(plan.createdAt);
  const earlier = '2026-10-23T17:00:00.000Z';
  application.store.put('bot-routine', plan.id, { ...plan, promptUpdatedAt: earlier });
  const first = application.workspace.runRoutineNow(bot.botId, plan.id, 'run-1');
  expect(application.tasks.get(first.taskId).routineExecution?.promptUpdatedAt).toBe(earlier);
  application.tasks.finish(first.taskId, 'succeeded', '第 1 期。');

  const renamed = application.workspace.updateRoutine(bot.botId, plan.id, { name: '每天动态' }, plan.revision);
  application.workspace.setRoutine(bot.botId, plan.id, true);
  const resumed = application.workspace.setRoutine(bot.botId, plan.id, false);
  expect([renamed.promptUpdatedAt, resumed.promptUpdatedAt]).toEqual([earlier, earlier]);

  const edited = application.workspace.updateRoutine(bot.botId, plan.id, { prompt: '只要和改代码有关的' }, resumed.revision);
  expect(edited.promptUpdatedAt).toBe(edited.updatedAt);
  const second = application.workspace.runRoutineNow(bot.botId, plan.id, 'run-2');
  expect(application.tasks.get(second.taskId).routineExecution?.promptUpdatedAt).toBe(edited.promptUpdatedAt);
  // The issue already made keeps the version it was made from.
  expect(application.tasks.get(first.taskId).routineExecution?.promptUpdatedAt).toBe(earlier);
});

test('a scheduled run freezes it too; a plan saved before this has it only while never edited', async () => {
  const application = await open();
  const bot = research(application);
  const schedule = { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [1], times: ['08:00'] };
  const plan = application.workspace.createRoutine(bot.botId, {
    name: '每天 AI 动态', prompt: '整理 AI 编程助手的动态', schedule, requestId: 'plan',
  });
  const { promptUpdatedAt: _set, ...older } = plan;
  const due = new Date(Date.now() - 60_000).toISOString();
  application.store.put('bot-routine', plan.id, { ...older, nextRunAt: due });
  application.workspace.tick();
  const scheduled = application.store.get<{ lastTaskId?: string }>('bot-routine', plan.id)?.lastTaskId;
  expect(application.tasks.get(scheduled!).routineExecution?.promptUpdatedAt).toBe(plan.createdAt);
  application.tasks.finish(scheduled!, 'succeeded', '第 1 期。');
  // Revision 3 of an older plan: its instructions may have changed since it was made, so no date is claimed.
  application.store.put('bot-routine', plan.id, { ...older, revision: 3 });
  const run = application.workspace.runRoutineNow(bot.botId, plan.id, 'run-old');
  expect(application.tasks.get(run.taskId).routineExecution).not.toHaveProperty('promptUpdatedAt');
});

const owner = {
  botId: 'research', ownerId: 'owner', name: '研究助手', purpose: '整理行业动态', profileVersion: 1, status: 'active' as const,
  pinned: false, hidden: false, isMain: false, color: '#168a83', createdAt: '2026-10-20T00:00:00Z', updatedAt: '2026-10-20T00:00:00Z',
};

function renderIssue(routineExecution?: TaskRecord['routineExecution'], extra: Partial<ChatMessagesProps> = {}): string {
  const record: TaskRecord = {
    taskId: 't1', runId: 't1', botId: owner.botId, revision: 1, prompt: '整理动态', botSnapshot: owner, history: [],
    status: 'succeeded', phase: '完成', maxRequests: 12, delayMs: 0, createdAt: owner.createdAt, updatedAt: owner.updatedAt,
    response: '第 3 期两条。', digest: ITEMS, ...(routineExecution ? { origin: 'routine' as const, routineExecution } : {}),
  };
  const reply: ChatMessage = {
    id: 'm1', botId: owner.botId, role: 'assistant', content: '第 3 期两条。', taskId: 't1', createdAt: owner.createdAt,
  };
  const props: ChatMessagesProps = {
    bot: owner, bots: [owner], chat: { bot: owner, messages: [reply], tasks: [record] }, taskSteps: {}, deltas: {},
    onDraft() {}, onAddDraft() {}, onOpenBot() {}, onOpenRoutines() {}, onRetry() {}, onResend() {},
    onOpenModels() {}, async onConfirmProposal() {}, async onDismissProposal() {}, onRecall() {}, onReact() {}, onReply() {},
    onCancelTask() {}, ...extra,
  };
  return renderToStaticMarkup(createElement(ChatMessages, props));
}

test('the card says which day\'s preferences made the issue, in Shanghai time; older issues say nothing', () => {
  const run = { routineId: 'p1', routineName: '每天 AI 动态', scheduledAt: '2026-10-27T00:00:00.000Z', revision: 4 };
  expect(renderIssue({ ...run, promptUpdatedAt: '2026-10-23T17:00:00.000Z' })).toContain('按 10/24 的偏好生成');
  expect(renderIssue(run)).not.toContain('偏好生成');
  expect(renderIssue()).not.toContain('偏好生成');
});

test('an archived assistant\'s past issue still shows its card, without the buttons it cannot use', () => {
  const run = { routineId: 'p1', routineName: '每天 AI 动态', scheduledAt: '2026-10-27T00:00:00.000Z', revision: 4 };
  const html = renderIssue(run, { onReply: undefined });
  expect(html).toContain('某编辑器发布后台代理（合成）');
  expect(html).toContain('助手判断为转述 · 未核实');
  expect(html).not.toContain('讨论这一条');
  expect(html).not.toContain('少一点这类');
});

test('each card is named by when its issue ran, so a screen reader can tell issues apart', () => {
  const run = { routineId: 'p1', routineName: '每天 AI 动态', scheduledAt: '2026-10-27T00:00:00.000Z', revision: 4 };
  expect(renderIssue(run)).toContain('aria-label="动态 · 每天 AI 动态 · 10/27 08:00"');
  expect(renderIssue()).toContain('aria-label="动态 · 10/20 08:00"');
});

test('publish replays the first result after new evidence, while a changed model verified flag conflicts', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, '整理动态', 'changing-evidence');
  application.tasks.publishDigest(task.taskId, ITEMS);
  expect(() => application.tasks.publishDigest(task.taskId, UNREAD)).toThrow('本轮已经发布过动态');
  const padded = ITEMS.map(item => ({ ...item, title: `  ${item.title}  ` }));
  expect(application.tasks.publishDigest(task.taskId, padded).digest).toEqual(UNREAD);
  const page = evidence(task.taskId, bot.botId, ITEMS[0].source.url);
  application.store.put('web-evidence', page.evidenceId, page);
  expect(application.tasks.publishDigest(task.taskId, ITEMS).digest).toEqual(UNREAD);
  expect(() => application.tasks.publishDigest(task.taskId, UNREAD)).toThrow('本轮已经发布过动态');
});

test('legacy digests keep the saved result and bind the first matching normalized replay', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, '整理动态', 'legacy');
  application.tasks.patch(task.taskId, { digest: UNREAD });
  const page = evidence(task.taskId, bot.botId, ITEMS[0].source.url);
  application.store.put('web-evidence', page.evidenceId, page);
  expect(application.tasks.publishDigest(task.taskId, ITEMS).digest).toEqual(UNREAD);
  expect(() => application.tasks.publishDigest(task.taskId, UNREAD)).toThrow('本轮已经发布过动态');
});

test('a selected digest item is frozen from the source reply, with ownership, recall and replay checks', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, '整理动态', 'issue');
  application.tasks.publishDigest(task.taskId, ITEMS);
  application.tasks.finish(task.taskId, 'succeeded', '两条动态。');
  const messages = application.tasks.chat(bot.botId);
  const quoted = messages.find(m => m.taskId === task.taskId && m.role === 'assistant')!;
  const user = messages.find(m => m.taskId === task.taskId && m.role === 'user')!;
  const options = { quoteMessageId: quoted.id, digestItemIndex: 1 };
  const sent = application.tasks.send(bot.botId, '关于这一条：', 'discuss', options);
  expect(sent.quote).toMatchObject({ messageId: quoted.id, digestItemIndex: 1, content: digestMarkdown([UNREAD[1]]) });
  expect(sent.quote?.content).not.toContain(ITEMS[0].title);
  expect(sent.history.map(m => m.content).join('\n')).not.toContain(ITEMS[0].body);
  expect(() => application.tasks.send(bot.botId, '关于这一条：', 'discuss', {
    ...options, digestItemIndex: 0,
  })).toThrow('请求标识与内容冲突');
  const invalid = [
    { digestItemIndex: 0 }, { ...options, digestItemIndex: -1 }, { ...options, digestItemIndex: 0.5 },
    { ...options, digestItemIndex: DIGEST_ITEMS_MAX }, { ...options, digestItemIndex: 2 },
    { ...options, quoteMessageId: user.id },
  ];
  for (const [index, input] of invalid.entries()) {
    expect(() => application.tasks.send(bot.botId, '关于这一条：', `invalid-${index}`, input)).toThrow();
  }
  const other = application.bots.create({ name: '其他', purpose: '测试' }, 'other').bot;
  expect(() => application.tasks.send(other.botId, '关于这一条：', 'foreign', options)).toThrow('引用的消息不存在');
  application.tasks.recall(bot.botId, user.id);
  expect(application.tasks.send(bot.botId, '关于这一条：', 'discuss', options).quote?.content).toBe('');
  expect(() => application.tasks.send(bot.botId, '关于这一条：', 'recalled', options)).toThrow('已撤回');
});

test('the Faux model receives only the selected item quote with body, relevance and source', async () => {
  const handle = fauxProvider({
    provider: 'fake-digest-quote',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  const application = await open([handle.provider]);
  const bot = research(application);
  let modelInput = '';
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('publish_digest', { items: ITEMS }, { id: 'd1' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxText('两条动态。')),
    async (context: Context) => {
      const user = context.messages.filter(message => message.role === 'user').at(-1)!;
      modelInput = typeof user.content === 'string' ? user.content
        : user.content.map(part => part.type === 'text' ? part.text : '').join('');
      return fauxAssistantMessage(fauxText('已收到选中的条目。'));
    },
  ]);
  const issue = application.tasks.send(bot.botId, '整理动态', 'model-issue');
  await application.waitForTask(issue.taskId, WAIT_MS);
  const quoted = application.tasks.chat(bot.botId).find(message => message.taskId === issue.taskId && message.role === 'assistant')!;
  const discussed = application.tasks.send(bot.botId, '这一条展开', 'model-discuss', { quoteMessageId: quoted.id, digestItemIndex: 1 });
  await application.waitForTask(discussed.taskId, WAIT_MS);
  const input = JSON.parse(modelInput.split('\n\n', 1)[0]) as { quote: TaskRecord['quote'] };
  expect(input.quote).toMatchObject({ digestItemIndex: 1, content: digestMarkdown([UNREAD[1]]) });
  expect(modelInput).not.toContain(ITEMS[0].body);
});

test('HTTP accepts only an in-range item index with a source message and never trusts client item text', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, '整理动态', 'issue');
  application.tasks.publishDigest(task.taskId, ITEMS);
  application.tasks.finish(task.taskId, 'succeeded', '两条动态。');
  const quoteMessageId = application.tasks.chat(bot.botId).find(m => m.taskId === task.taskId && m.role === 'assistant')!.id;
  const server = await createHttpServer(application);
  try {
    const url = `/api/bots/${bot.botId}/messages`;
    const payload = { content: '讨论', requestId: 'http-item', quoteMessageId, digestItemIndex: 0 };
    const sent = await server.inject({ method: 'POST', url, payload });
    expect(sent.statusCode, sent.body).toBe(202);
    expect(sent.json().quote.content).toBe(digestMarkdown([UNREAD[0]]));
    expect((await server.inject({ method: 'POST', url, payload })).json().taskId).toBe(sent.json().taskId);
    for (const digestItemIndex of [-1, 0.5, DIGEST_ITEMS_MAX, '0']) {
      expect((await server.inject({ method: 'POST', url, payload: { ...payload, digestItemIndex } })).statusCode).toBe(400);
    }
    expect((await server.inject({ method: 'POST', url, payload: {
      content: '讨论', requestId: 'no-source', digestItemIndex: 0,
    } })).statusCode).toBe(400);
    const spoofed = await server.inject({ method: 'POST', url, payload: { ...payload, requestId: 'spoof', content: '客户端正文' } });
    expect(spoofed.json().quote.content).toBe(digestMarkdown([UNREAD[0]]));
  } finally {
    await server.close();
  }
});

test('all result consumers retain the same digest body and Library limits include the appended items', async () => {
  const application = await open();
  const bot = research(application);
  const first = application.tasks.send(bot.botId, '整理动态', 'result');
  application.tasks.publishDigest(first.taskId, ITEMS);
  application.tasks.finish(first.taskId, 'succeeded', '两条动态。');
  const task = application.tasks.get(first.taskId);
  const result = application.deliverables.setSaved(task, true);
  const expected = withDigest(task.response!, UNREAD);
  expect(application.library.saveResult(bot.botId, task.taskId).note.content).toBe(expected);
  expect(deliverableDownload(task, 1).content).toContain(expected);
  const revised = application.tasks.send(bot.botId, '展开', 'revise', { revisionOf: result.id });
  expect(revised.sourceContext?.response).toBe(expected);
  const plan = application.workspace.createRoutine(bot.botId, {
    name: '动态计划', prompt: '按这个方式做', requestId: 'plan-result',
    schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [1], times: ['08:00'] },
    source: { taskId: task.taskId, title: result.title, materials: 'snapshot' },
  });
  expect(application.workspace.runRoutineNow(bot.botId, plan.id, 'bound-run').sourceContext?.response).toBe(expected);
  const html = renderToStaticMarkup(createElement(DeliverableCard, { task, deliverable: result }));
  expect(html).toContain(`${expected.length} 字`);
  const large = application.tasks.send(bot.botId, '整理长动态', 'large');
  application.tasks.publishDigest(large.taskId, ITEMS);
  application.tasks.finish(large.taskId, 'succeeded', `# 长动态\n\n${'字'.repeat(11_950)}`);
  application.deliverables.setSaved(application.tasks.get(large.taskId), true);
  expect(() => application.library.saveResult(bot.botId, large.taskId)).toThrow('下载 Markdown');
});

test.each(['failed', 'cancelled'] as const)('a %s final reply keeps one saved digest visible without success actions', async status => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, '整理动态', 'unfinished');
  application.tasks.publishDigest(task.taskId, ITEMS);
  application.tasks.finish(task.taskId, status);
  const props: Partial<ChatMessagesProps> = { bot, bots: [bot], chat: {
    bot, messages: application.tasks.chat(bot.botId), tasks: [application.tasks.get(task.taskId)],
  } };
  const html = renderIssue(undefined, props);
  expect(html.match(/class="digest-card"/gu)).toHaveLength(1);
  expect(html).toContain(ITEMS[0].body);
  expect(html).toContain(status === 'failed' ? '动态已保存 · 回复失败' : '动态已保存 · 已停止');
  expect(html).not.toContain('下载 Markdown');
  expect(html).not.toContain('保存为成果');
  expect(() => deliverableDownload(application.tasks.get(task.taskId), 1)).toThrow('尚无已保存的完整结果');
});

test('a digest with an assistant reply never renders a duplicate fallback, and recalled requests hide it', () => {
  const record: TaskRecord = {
    taskId: 't1', runId: 't1', botId: owner.botId, revision: 1, prompt: '整理', botSnapshot: owner, history: [],
    status: 'failed', phase: '失败', maxRequests: 12, delayMs: 0, createdAt: owner.createdAt, updatedAt: owner.updatedAt,
    digest: UNREAD,
  };
  const messages: ChatMessage[] = [{
    id: 'm1', botId: owner.botId, role: 'assistant', content: '回复中断', taskId: 't1', createdAt: owner.createdAt,
  }];
  const html = renderIssue(undefined, { chat: { bot: owner, messages, tasks: [record] } });
  expect(html.match(/class="digest-card"/gu)).toHaveLength(1);
  expect(html).toContain('动态已保存 · 回复失败');
  const recalled = renderIssue(undefined, { chat: {
    bot: owner, messages: [], tasks: [{ ...record, messageRecalledAt: owner.createdAt }],
  } });
  expect(recalled).not.toContain('digest-card');
});

const evidence = (taskId: string, botId: string, url: string, finalUrl = url) => ({
  evidenceId: `web_${taskId}_${url}`, botId, taskId, url, finalUrl, title: '页面', hash: 'h', excerpt: '', readAt: '2026-10-27T00:00:00Z',
});

test('an item is 已核实 only when this run read its page with web_fetch; the model saying so is not enough', async () => {
  const application = await open();
  const bot = research(application);
  const read = application.tasks.send(bot.botId, '整理动态', 'read');
  // Asked for with a trailing slash, landed on the same page without it.
  const page = evidence(read.taskId, bot.botId, 'https://example.com/release/', 'https://example.com/release');
  application.store.put('web-evidence', page.evidenceId, page);
  const items = [
    { ...ITEMS[0], source: { ...ITEMS[0].source, url: 'https://example.com/release#notes' } },
    { ...ITEMS[1], source: { ...ITEMS[1].source, verified: true } },
  ];
  const published = application.tasks.publishDigest(read.taskId, items).digest!;
  expect(published.map(item => item.source.verified)).toEqual([true, false]);
  // The same page read by another run does not count for this one.
  const other = application.tasks.send(bot.botId, '整理动态', 'other');
  expect(application.tasks.publishDigest(other.taskId, [items[0]]).digest![0].source.verified).toBe(false);
  // Read, but the assistant says it did not check the claim against it: still 未核实.
  const unsure = application.tasks.send(bot.botId, '整理动态', 'unsure');
  const unsurePage = evidence(unsure.taskId, bot.botId, 'https://example.com/release');
  application.store.put('web-evidence', unsurePage.evidenceId, unsurePage);
  const declined = [{ ...ITEMS[0], source: { ...ITEMS[0].source, verified: false } }];
  expect(application.tasks.publishDigest(unsure.taskId, declined).digest![0].source.verified).toBe(false);
  // Asked for the cited page but redirected to a sign-in page: what was read is not the cited page.
  const walled = application.tasks.send(bot.botId, '整理动态', 'walled');
  const login = evidence(walled.taskId, bot.botId, 'https://example.com/paper', 'https://example.com/login?next=%2Fpaper');
  application.store.put('web-evidence', login.evidenceId, login);
  const cited = [{ ...ITEMS[0], source: { ...ITEMS[0].source, url: 'https://example.com/paper' } }];
  expect(application.tasks.publishDigest(walled.taskId, cited).digest![0].source.verified).toBe(false);
});

test('a digest stores links as parsed and keeps titles and topics on one line, also in its Markdown', async () => {
  const application = await open();
  const bot = research(application);
  const task = application.tasks.send(bot.botId, '整理动态', 'k1');
  const item = {
    ...ITEMS[1], topic: 'Agent\n实践', title: '一篇\r\n团队复盘\n# 不是标题',
    source: { ...ITEMS[1].source, url: 'https://example.com/博客 复盘' },
  };
  const [stored] = application.tasks.publishDigest(task.taskId, [item]).digest!;
  expect(stored.source.url).toBe('https://example.com/%E5%8D%9A%E5%AE%A2%20%E5%A4%8D%E7%9B%98');
  expect([stored.topic, stored.title]).toEqual(['Agent 实践', '一篇 团队复盘 # 不是标题']);
  // An item saved before this keeps its newlines; the Markdown heading is still one line.
  const markdown = digestMarkdown([{ ...item, source: stored.source }]);
  expect(markdown.split('\n')[0]).toBe('### 一篇 团队复盘 # 不是标题');
  expect(markdown).toContain('Agent 实践 · ');
});

test('a saved issue, its download and its notification carry the items, not only the one-line reply', async () => {
  const application = await open();
  const bot = research(application);
  const schedule = { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [1], times: ['08:00'] };
  const plan = application.workspace.createRoutine(bot.botId, {
    name: '每天 AI 动态', prompt: '整理 AI 编程助手的动态', schedule, requestId: 'plan',
  });
  const run = application.workspace.runRoutineNow(bot.botId, plan.id, 'run-1');
  application.tasks.publishDigest(run.taskId, ITEMS);
  application.tasks.finish(run.taskId, 'succeeded', '第 1 期两条，见下方动态卡。');
  const server = await createHttpServer(application);
  try {
    const saved = (await server.inject({ method: 'POST', url: `/api/tasks/${run.taskId}/deliverable`, payload: { saved: true } }))
      .json<{ deliverable: { id: string } }>();
    const detail = (await server.inject({ method: 'GET', url: `/api/deliverables/${saved.deliverable.id}` })).json();
    const download = (await server.inject({ method: 'GET', url: `/api/tasks/${run.taskId}/artifact` })).body;
    for (const body of [detail.response as string, download]) {
      expect(body).toContain('第 1 期两条');
      expect(body).toContain('某编辑器发布后台代理（合成）');
      expect(body).toContain('可以在云端跑测试再提交。');
      expect(body).toContain('与你有关：你在评估让助手直接改仓库。');
      expect(body).toContain('https://example.com/blog');
      expect(body).toContain('助手判断为转述 · 未核实');
    }
    const inbox = (await server.inject({ method: 'GET', url: '/api/inbox' })).json<{ items: { preview: string }[] }>();
    expect(inbox.items[0].preview).toContain('动态 2 条：某编辑器发布后台代理（合成）');
  } finally {
    await server.close();
  }
});
