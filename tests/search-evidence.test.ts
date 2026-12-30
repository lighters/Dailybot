import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { openApplication } from '../src/app/bootstrap.js';

it('shows the provider, candidates and Exa limit without saving queries in steps', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-search-receipt-'));
  const handle = fauxProvider({
    provider: 'fake-search',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  const call = (id: string) => fauxAssistantMessage(
    fauxToolCall('web_search', { query: 'synthetic-query' }, { id }), { stopReason: 'toolUse' },
  );
  handle.appendResponses([call('first'), call('throttled'), fauxAssistantMessage(fauxText('收到'))]);
  let count = 0;
  const app = await openApplication({
    dataDir: dir, delayMs: 1, testProviders: [handle.provider], testSimulation: true,
    searchFetch: async () => ++count === 1
      ? Response.json({ result: { content: [{ type: 'text', text: 'Title: Example\nURL: https://example.org/secret\nText:\nSample' }] } })
      : Response.json({ error: 'not-for-ui' }, { status: 429 }),
  });
  try {
    const task = app.tasks.send(app.bots.list().find(b => b.isMain)!.botId, '搜索一条消息', 'q');
    await app.waitForTask(task.taskId, 10000);
    const steps = app.tasks.steps(task.taskId);
    expect(steps.map(s => [s.label, s.status])).toEqual([
      ['联网搜索 · Exa · 1 条候选', 'succeeded'],
      ['联网搜索 · Exa 已限流', 'failed'],
    ]);
    expect(JSON.stringify(steps)).not.toMatch(/synthetic-query|secret|not-for-ui/u);
    expect(app.store.fetchedPages(task.botId, task.taskId)).toHaveLength(0);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
