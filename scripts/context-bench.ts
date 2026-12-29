// Same synthetic input on first and repeat turns. Provider and repositories stay local. No billing or external calls.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCurrentSystemPrompt, getCurrentTools } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import { openApplication } from '../src/app/bootstrap.js';
import { github, gitee, grantRepos, repositoryPair } from '../tests/fixtures/repository-pair.js';

const PAIRS = 20;
const question = '把这段进展整理为一句话，验收清单已经提交，待核对时间。';
const answer = '验收清单已提交，时间待核对。';
const synthetic = fauxProvider({
  provider: 'context-bench',
  models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
});
function percentile(values: number[], p: number) {
  return Number(values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1].toFixed(2));
}
function common(a: string, b: string) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
}

const dataDir = await mkdtemp(join(tmpdir(), 'dailybot-input-'));
const reads: string[] = [];
const app = await openApplication({
  dataDir, delayMs: 0, testProviders: [synthetic.provider], connectorFetch: repositoryPair(reads),
});

async function submit(botId: string, id: string) {
  let input = '', tools = '', system = '', count = 0;
  synthetic.appendResponses([({ messages }) => {
    const user = messages.findLast(m => m.role === 'user');
    assert.equal(typeof user?.content, 'string');
    input = String(user?.content);
    assert(input.endsWith(question));
    const catalog = getCurrentTools(messages);
    count = catalog.length;
    tools = JSON.stringify(catalog);
    system = getCurrentSystemPrompt(messages);
    return fauxAssistantMessage(answer);
  }]);
  const start = performance.now();
  let first: number | undefined;
  const off = app.onDelta(delta => {
    if (delta.text.trim()) first ??= performance.now() - start;
  });
  try {
    const task = app.tasks.send(botId, question, id);
    const done = await app.waitForTask(task.taskId);
    const rows = app.store.db.prepare('SELECT usage FROM calls WHERE run_id=?').all(task.runId);
    assert.equal(rows.length, 1);
    const { input: tokens, cacheRead } = JSON.parse(String(rows[0].usage));
    assert.equal(done.response, answer);
    assert(first !== undefined, 'no visible text');
    return { input, tools, system, count, first, tokens, cacheRead, ok: done.status === 'succeeded' };
  } finally {
    off();
  }
}

function describe(rows: Awaited<ReturnType<typeof submit>>[]) {
  return {
    tasks: rows.length, completed: rows.filter(r => r.ok).length,
    firstTextMs: { p50: percentile(rows.map(r => r.first), .5), p95: percentile(rows.map(r => r.first), .95) },
    medianTools: percentile(rows.map(r => r.count), .5),
    medianToolChars: percentile(rows.map(r => r.tools.length), .5),
    medianSystemChars: percentile(rows.map(r => r.system.length), .5),
    medianInputChars: percentile(rows.map(r => r.input.length), .5),
    medianFauxInput: percentile(rows.map(r => r.tokens), .5),
    medianFauxCacheRead: percentile(rows.map(r => r.cacheRead), .5),
  };
}

try {
  const first = [], repeat = [], prefixes = [];
  // One warm-up pair and twenty independent assistants. This is a cold conversation, not process startup.
  for (let pair = 0; pair <= PAIRS; pair++) {
    const id = String(pair).padStart(2, '0');
    const bot = app.bots.create({ name: '助手' + id, purpose: '跟进项目' }, 'bot-' + id).bot.botId;
    if (pair === 0) await grantRepos(app, bot);
    else for (const grant of [github, gitee]) await app.connectors.setGrant(bot, grant.connectorId, grant.resources);
    app.memory.add(bot, { content: '默认用中文，先给结论。', requestId: 'mem-' + id });
    const a = await submit(bot, id + '-first');
    const b = await submit(bot, id + '-repeat');
    assert.equal(a.tools, b.tools);
    assert.equal(a.system, b.system);
    if (pair) {
      first.push(a);
      repeat.push(b);
      prefixes.push(common(a.input, b.input));
    }
  }
  assert.equal(reads.length, 0);
  console.log(JSON.stringify({
    node: process.version, provider: 'offline-faux', first: describe(first), repeat: describe(repeat),
    medianSharedUserPrefixChars: percentile(prefixes, .5), externalReads: reads.length,
  }, null, 2));
} finally {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
}

