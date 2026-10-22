import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectorError, type ConnectorProcess } from '../src/connectors/framework/contract.js';
import { createConnectorProcess } from '../src/connectors/framework/process.js';
import { DAYUAN_TEXT_CHARACTERS, DAYUAN_WAIT_SECONDS, dayuanPlugin } from '../src/connectors/plugins/wecom/dayuan.js';

const FAKE_DAYUAN = fileURLToPath(new URL('./fixtures/wecom/fake-dayuan.mjs', import.meta.url));
const NAME = '项目讨论群';
/** dayuan has no group ids and one resource kind: the exact group name is the granted id, unprefixed. */
const CHAT = NAME;

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-wecom-dayuan-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function program(): ConnectorProcess {
  const env = { PATH: process.env.PATH ?? '', HOME: dir, DAYUAN_STATE_DIR: dir };
  return createConnectorProcess({ command: FAKE_DAYUAN, cwd: dir, env });
}

async function scenario(value: Record<string, unknown>) {
  await writeFile(join(dir, 'scenario.json'), JSON.stringify(value));
}

async function calls(): Promise<{ args: string[]; call: { name: string; arguments: Record<string, unknown> } }[]> {
  const text = await readFile(join(dir, 'calls.jsonl'), 'utf8').catch(() => '');
  return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

function tool(name: string) {
  const found = dayuanPlugin.readTools.find(t => t.name === name);
  if (!found) throw new Error(`missing ${name}`);
  return found;
}

const context = () => ({ process: program(), repo: CHAT });

describe('dayuan-lite connector', () => {
  it('points DAYUAN_STATE_DIR at the framework state directory and has no write tools', () => {
    expect(dayuanPlugin.manifest.process.stateEnv).toEqual(['DAYUAN_STATE_DIR']);
    expect(dayuanPlugin.writeTools).toEqual([]);
    for (const read of dayuanPlugin.readTools) expect(read.description).toContain('不保证逐字原文');
  });

  it('a state directory without a login is a readable needs-authorization state', async () => {
    await scenario({ configured: false });
    const error = await dayuanPlugin.verify(program()).catch(e => e);
    expect(error).toBeInstanceOf(ConnectorError);
    expect(error.kind).toBe('needs_reauth');
    expect(error.message).toContain('dayuan login');
    expect((await calls()).map(c => [c.args, c.call.name])).toEqual([[['serve'], 'dayuan_status']]);
  });

  it('a configured login verifies', async () => {
    expect(await dayuanPlugin.verify(program())).toEqual({ login: 'dayuan-lite', name: '企业微信（大渊）' });
  });

  it('lists no groups (dayuan has no group list) without running the program', async () => {
    expect(await dayuanPlugin.listResources(program(), 1)).toEqual({ items: [], hasMore: false });
    expect(await calls()).toEqual([]);
  });

  it('checks a pasted exact group name with one group search and grants the name itself', async () => {
    const check = dayuanPlugin.checkResource;
    if (!check) throw new Error('dayuan must check pasted groups');
    expect(await check(program(), NAME)).toEqual({ id: CHAT, name: NAME, private: true, url: '' });
    // The saved id is checked again on save: it resolves to itself and resumes the same remote search.
    expect(await check(program(), CHAT)).toMatchObject({ id: CHAT });
    const searches = (await calls()).map(c => c.call.arguments);
    expect(searches).toEqual([
      expect.objectContaining({ operation: 'search_groups', query: NAME, wait_seconds: DAYUAN_WAIT_SECONDS }),
      expect.objectContaining({ operation: 'search_groups', query: NAME }),
    ]);
    expect(searches[0].request_id).toBe(searches[1].request_id);
    expect(String(searches[0].request_id)).toMatch(/^grp-[0-9a-f]{24}-[0-9]{8}$/u);
  });

  it('a group the search does not find, or a summary that only says it is missing, is refused with a readable reason', async () => {
    const check = dayuanPlugin.checkResource;
    if (!check) throw new Error('dayuan must check pasted groups');
    const missing = await check(program(), '不存在的群').catch(e => e);
    expect(missing).toMatchObject({ kind: 'not_found' });
    expect(missing.message).toContain('准确的群名');
    expect(missing.message).toContain('搜索摘要');
    expect(missing.message).not.toContain('不存在的群');
    await scenario({ groups: ['项目讨论群（二期）'] });
    expect(await check(program(), NAME).catch(e => e)).toMatchObject({ kind: 'not_found' });
  });

  const notFound = [
    '没有找到名为“项目讨论群”的群',
    '未能找到与“项目讨论群”匹配的群聊。',
    '没能找到项目讨论群，请确认群名。',
    '查无此群：项目讨论群',
    '关键词“项目讨论群”没有匹配的群。',
    '共找到 0 个群（关键词：项目讨论群）',
    '找到0个与项目讨论群相关的群',
    'No group named 项目讨论群 was found.',
    '项目讨论群: not found',
    '你不在“项目讨论群”中，无权查看。',
    '暂无与项目讨论群相关的群聊',
  ];
  for (const text of notFound) {
    it(`a not-found summary is refused: ${text}`, async () => {
      await scenario({ groupText: text });
      expect(await dayuanPlugin.checkResource?.(program(), NAME).catch(e => e)).toMatchObject({ kind: 'not_found' });
    });
  }

  const found = [
    '找到 1 个群：项目讨论群（12 人）',
    '匹配到群聊「项目讨论群」，最近一条消息在昨天。',
    '1. 项目讨论群 — 成员 8 人',
  ];
  for (const text of found) {
    it(`a summary naming the group is accepted: ${text}`, async () => {
      await scenario({ groupText: text });
      expect(await dayuanPlugin.checkResource?.(program(), NAME)).toMatchObject({ id: NAME });
    });
  }

  it('dates the check id in Shanghai time, so a search after midnight there is a new one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-22T17:30:00Z'));
    try {
      await dayuanPlugin.checkResource?.(program(), NAME);
    } finally {
      vi.useRealTimers();
    }
    expect(String((await calls())[0].call.arguments.request_id)).toMatch(/-20261023$/u);
  });

  it('links, empty or over-long names never reach dayuan', async () => {
    const check = dayuanPlugin.checkResource;
    if (!check) throw new Error('dayuan must check pasted groups');
    for (const input of ['https://work.weixin.qq.com/x', '   ', '群\n名', '群'.repeat(DAYUAN_TEXT_CHARACTERS + 1)]) {
      expect(await check(program(), input)).toBeUndefined();
    }
    expect(await calls()).toEqual([]);
  });

  it('a search still running is a readable wait-and-retry, not a refusal', async () => {
    await scenario({ state: 'working' });
    const error = await dayuanPlugin.checkResource?.(program(), NAME).catch(e => e);
    expect(error).toBeInstanceOf(ConnectorError);
    expect(error.kind).toBe('unavailable');
    expect(error.message).toContain('再点一次');
  });

  it('reads a granted chat as a bounded remote summary with a request id bound to that chat', async () => {
    const result = await tool('dayuan_read_chat').execute(
      { chat: CHAT, since: '2026-10-15T00:00:00+08:00', until: '2026-10-15T12:00:00+08:00', limit: 3 },
      context()
    );
    const [{ call }] = await calls();
    expect(call.name).toBe('dayuan_read_start');
    expect(call.arguments).toMatchObject({
      operation: 'read_chat',
      chat: NAME,
      since: '2026-10-15T00:00:00+08:00',
      until: '2026-10-15T12:00:00+08:00',
      limit: 3,
      wait_seconds: DAYUAN_WAIT_SECONDS,
    });
    expect(String(call.arguments.request_id)).toMatch(/^[0-9a-f]{16}-[0-9a-f]{24}$/u);
    expect(result.items).toEqual([expect.objectContaining({
      state: 'completed',
      summary: 'read_chat：项目群讨论了发布时间',
      verbatim: false,
    })]);
    expect(JSON.stringify(result.items)).toContain('不保证逐字原文');
  });

  it('has no free-text search tool: a query goes to a remote agent that resolves groups itself', () => {
    expect(dayuanPlugin.readTools.map(read => read.name)).toEqual(['dayuan_read_chat', 'dayuan_chat_result']);
  });

  it('says plainly that group names and messages go to the WorkBuddy cloud', () => {
    expect(dayuanPlugin.manifest.auth.scopesHint).toContain('群名和群消息会发送到 WorkBuddy 云端，由它生成摘要');
  });

  it('a task still running returns its request id, and the result tool continues it for the same chat only', async () => {
    await scenario({ state: 'working' });
    const started = await tool('dayuan_read_chat').execute({ chat: CHAT }, context());
    const [pending] = started.items as { requestId: string; state: string; next: string }[];
    expect(pending.state).toBe('working');
    expect(pending.next).toContain('dayuan_chat_result');

    await scenario({ state: 'completed' });
    const result = await tool('dayuan_chat_result').execute({ chat: CHAT, request_id: pending.requestId }, context());
    expect(result.items).toEqual([expect.objectContaining({ state: 'completed' })]);
    expect((await calls()).at(-1)?.call).toEqual({
      name: 'dayuan_read_result',
      arguments: { request_id: pending.requestId, wait_seconds: DAYUAN_WAIT_SECONDS },
    });

    const other = await tool('dayuan_chat_result')
      .execute({ chat: '别的群', request_id: pending.requestId }, { process: program(), repo: '别的群' })
      .catch(e => e);
    expect(other).toMatchObject({ kind: 'invalid' });
    expect(await calls()).toHaveLength(2);
  });

  it('maps its error codes to readable states', async () => {
    await scenario({ toolError: 'LOGIN_REQUIRED' });
    expect(await tool('dayuan_read_chat').execute({ chat: CHAT }, context()).catch(e => e)).toMatchObject({ kind: 'needs_reauth' });
    await scenario({ toolError: 'AUTH_BUSY' });
    expect(await tool('dayuan_read_chat').execute({ chat: CHAT }, context()).catch(e => e)).toMatchObject({ kind: 'unavailable' });
    await scenario({ toolError: 'INVALID_TIME_RANGE' });
    const invalid = await tool('dayuan_read_chat').execute({ chat: CHAT }, context()).catch(e => e);
    expect(invalid).toMatchObject({ kind: 'invalid' });
    expect(invalid.message).toContain('INVALID_TIME_RANGE');
  });

  it('an outcome_unknown submit is reported as such, never resubmitted under a new id', async () => {
    await scenario({ state: 'outcome_unknown' });
    const result = await tool('dayuan_read_chat').execute({ chat: CHAT }, context());
    expect(result.items).toEqual([expect.objectContaining({ state: 'outcome_unknown' })]);
    expect(JSON.stringify(result.items)).toContain('不要重新提交');
    expect(await calls()).toHaveLength(1);
  });
});
