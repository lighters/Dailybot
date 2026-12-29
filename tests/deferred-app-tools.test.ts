import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { getCurrentSystemPrompt, getCurrentTools } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { TaskRecord } from '../src/contracts/domain.js';
import { allToolSpecs, visibleToolNames } from '../src/tools/registry.js';
import { github, gitee, grantRepos, repositoryPair } from './fixtures/repository-pair.js';

const specs = allToolSpecs();
const list = specs.map(spec => spec.name);
const tool = 'load_app_tools';
const read = 'gitee_list_issues';
function visible(prompt: string, patch: Partial<TaskRecord> = {}, live = true, available = list) {
  const task = {
    origin: 'chat', prompt, botSnapshot: { isMain: true }, connectorGrants: [github, gitee], maxRequests: 6, ...patch,
  } as TaskRecord;
  return visibleToolNames(task, { live, searchAvailable: false }, available, specs);
}

test('only ordinary live multi-app chats defer unmentioned reads, leaving approvals and explicit requests alone', () => {
  const initial = visible('帮我整理项目进展');
  expect(initial.has(tool)).toBe(true);
  expect(initial.has(read)).toBe(false);
  expect(initial.has('github_list_issues')).toBe(false);
  for (const spec of specs.filter(s => s.connector === 'github' && s.effect === 'external_send')) {
    expect(initial.has(spec.name)).toBe(true);
  }
  for (const prompt of ['查码云', 'gItEe 上有什么？', '看看 acme/widgets']) {
    expect(visible(prompt).has(read)).toBe(true);
    expect(visible(prompt).has('github_list_issues')).toBe(false);
  }
  expect(visible('GitHub 和 Gitee').has(tool)).toBe(false);
  const pagesOnly = { connectorGrants: [github, { connectorId: 'feishu', resources: ['page:abc'] }] };
  for (const prompt of ['查飞书', '查 Lark']) {
    expect(visible(prompt, pagesOnly).has('feishu_read_doc')).toBe(true);
    expect(visible(prompt, pagesOnly).has('feishu_read_messages')).toBe(false);
  }
  expect(visible('核对进展', pagesOnly).has('feishu_read_messages')).toBe(false);
  expect(visible('核对进展', pagesOnly).has('feishu_read_doc')).toBe(false);
  for (const patch of [
    { origin: 'routine' as const }, { origin: 'delegation' as const }, { maxRequests: 2 },
    { connectorGrants: [gitee] }, { steerFrom: 'old' }, { simulationRetryOf: 'prior' },
  ]) {
    expect(visible('进展', patch).has(tool)).toBe(false);
    expect(visible('进展', patch).has(read)).toBe(true);
  }
  expect(visible('进展', {}, false).has(tool)).toBe(false);
  expect(visible('进展', {}, true, list.filter(n => n !== tool)).has(read)).toBe(true);
  const scoped = visible('进展', { appSource: { connectorId: 'gitee', resource: 'acme/widgets', revision: 1 } });
  expect(scoped.has(tool)).toBe(false);
  expect(scoped.has(read)).toBe(true);
  expect(scoped.has('github_list_issues')).toBe(false);
});

let dir: string;
let app: Application;
let botId: string;
const model = () => fauxProvider({
  provider: 'catalog-test',
  models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
});
let handle: ReturnType<typeof model>;
const seen: { names: string[]; prompt: string; results: string }[] = [];
const requests: string[] = [];
let seq = 0;
function turn(name?: string, args: Parameters<typeof fauxToolCall>[1] = {}, before?: () => Promise<unknown>): FauxResponseFactory {
  return async ({ messages }) => {
    seen.push({
      names: getCurrentTools(messages).map(t => t.name), prompt: getCurrentSystemPrompt(messages),
      results: JSON.stringify(messages.filter(message => message.role === 'toolResult')),
    });
    await before?.();
    return name ? fauxAssistantMessage(fauxToolCall(name, args, { id: 'c-' + ++seq }), { stopReason: 'toolUse' })
      : fauxAssistantMessage('核对完成');
  };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-app-tools-'));
  handle = model();
  app = await openApplication({
    dataDir: dir, testProviders: [handle.provider], delayMs: 1,
    connectorFetch: repositoryPair(requests),
  });
  botId = app.bots.create({ name: '项目助手' }, 'project').bot.botId;
  await grantRepos(app, botId);
  requests.length = seen.length = 0;
});

afterEach(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

async function run(...responses: FauxResponseFactory[]) {
  handle.appendResponses(responses);
  const task = app.tasks.send(botId, '请整理项目进展', 'status-' + ++seq);
  const result = await app.waitForTask(task.taskId);
  expect(result.status, result.error).toBe('succeeded');
  return result;
}

test('Pi loads only the named connector reads next turn, verifies each read, and resets for a new run', async () => {
  const task = await run(turn(tool, { connector: 'gitee' }), turn(read, { repo: 'acme/widgets' }), turn());
  expect(seen[0].names).toContain(tool);
  expect(seen[0].names).not.toContain(read);
  expect(seen[0].prompt).toContain('connector=gitee');
  expect(seen[1].names.filter(n => !seen[0].names.includes(n)).sort()).toEqual(
    specs.filter(s => s.connector === 'gitee' && s.effect === 'read').map(s => s.name).sort());
  expect(seen[1].names).not.toContain('github_list_issues');
  expect(seen[2].results).toContain('修复日期');
  expect(requests).toEqual(['/repos/acme/widgets/issues']);
  const calls = app.store.db.prepare('SELECT usage FROM calls WHERE run_id=? ORDER BY rowid').all(task.runId);
  const usage = calls.map(row => JSON.parse(String(row.usage)).context);
  expect(usage[1].continuation).toBe(true);
  expect(usage[1].toolsChars).toBeGreaterThan(usage[0].toolsChars);
  expect(usage[1].group).not.toBe(usage[0].group);
  await run(turn());
  expect(seen[3].names).not.toContain(read);
});

test.each(['unknown', 'grant', 'connection'])('cannot use a catalog entry after %s changes', async change => {
  const connector = change === 'unknown' ? 'run_command' : 'gitee';
  await run(turn(tool, { connector }, async () => {
    if (change === 'grant') await app.connectors.setGrant(botId, 'gitee', []);
    if (change === 'connection') await app.connectors.install('gitee', { token: 'another' });
  }), turn());
  expect(seen[1].results).toContain('rejected');
  expect(seen[1].names).toEqual(seen[0].names);
  expect(seen[1].names).not.toContain(read);
  expect(requests).toEqual([]);
});

test('loading is not a grant and a later revocation denies the actual read', async () => {
  await run(turn(tool, { connector: 'gitee' }),
    turn(read, { repo: 'acme/widgets' }, () => app.connectors.setGrant(botId, 'gitee', [])), turn());
  expect(seen[1].names).toContain(read);
  expect(seen[2].results).toContain('没有授权');
  expect(requests).toEqual([]);
});

test('two loads keep the original tool set unique and do not contact either service', async () => {
  await run(turn(tool, { connector: 'gitee' }), turn(tool, { connector: 'github' }), turn());
  const both = seen[2].names;
  expect(both).toEqual(expect.arrayContaining([read, 'github_list_issues', ...seen[0].names]));
  expect(new Set(both).size).toBe(both.length);
  expect(requests).toEqual([]);
});

test('a new connection separates call samples even for the same account, grants and initial tools', async () => {
  const sample = async () => {
    const { runId } = await run(turn());
    const row = app.store.db.prepare('SELECT usage FROM calls WHERE run_id=?').get(runId);
    const raw = String(row?.usage);
    expect(raw).not.toMatch(/acme|tester|项目进展/);
    return JSON.parse(raw).context.group;
  };
  const before = await sample();
  expect(await sample()).toBe(before);
  await app.connectors.install('gitee', { token: 'new-fixture' });
  await app.connectors.setGrant(botId, gitee.connectorId, gitee.resources);
  expect(await sample()).not.toBe(before);
  expect(seen[2].names).toEqual(seen[0].names);
});
