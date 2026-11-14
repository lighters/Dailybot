import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { BotDefinition, ChatMessage, TaskRecord } from '../src/contracts/domain.js';
import type { GroupChat, GroupListing } from '../src/contracts/group-chat.js';

const WAIT_MS = 10_000;
const EVENT_TIMEOUT_MS = 5000;

interface Install {
  dir: string;
  app: Application;
  http: FastifyInstance;
  address: string;
}

interface GroupState {
  group: GroupChat;
  tasks: TaskRecord[];
  delegatedTasks: TaskRecord[];
  messages: ChatMessage[];
}

const installs: Install[] = [];
afterEach(async () => {
  for (const { dir, app, http } of installs.splice(0)) {
    await http.close();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

async function install(): Promise<Install> {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-group-isolation-'));
  const app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  const http = await createHttpServer(app);
  const created = { dir, app, http, address: '' };
  installs.push(created);
  created.address = await http.listen({ host: '127.0.0.1', port: 0 });
  return created;
}

async function createGroup(installation: Install, marker: string): Promise<GroupState> {
  const members: BotDefinition[] = [];
  for (const name of ['整理助手', '核对助手']) {
    const created = await installation.http.inject({
      method: 'POST', url: '/api/bots',
      payload: { name, purpose: '只整理合成资料', requestId: name },
    });
    expect(created.statusCode).toBe(201);
    members.push(created.json<{ bot: BotDefinition }>().bot);
  }
  const created = await installation.http.inject({
    method: 'POST', url: '/api/groups',
    payload: { name: marker, memberBotIds: members.map(member => member.botId), requestId: 'same-group-request' },
  });
  expect(created.statusCode).toBe(201);
  const group = created.json<GroupChat>();
  const sent = await installation.http.inject({
    method: 'POST', url: `/api/groups/${group.groupId}/messages`,
    payload: { content: marker, mentions: members.map(member => member.botId), requestId: 'same-message-request' },
  });
  expect(sent.statusCode).toBe(202);
  const parent = await installation.app.waitForTask(sent.json<TaskRecord>().taskId, WAIT_MS);
  expect(parent.status).toBe('succeeded');
  const response = await installation.http.inject(`/api/groups/${group.groupId}/chat`);
  expect(response.statusCode).toBe(200);
  const state = response.json<GroupState>();
  expect(state.tasks).toHaveLength(1);
  expect(state.delegatedTasks.map(task => task.botId)).toEqual(members.map(member => member.botId));
  expect(state.delegatedTasks.every(task => task.status === 'succeeded')).toBe(true);
  expect(state.messages.filter(message => message.role === 'user').map(message => message.content)).toEqual([marker]);
  return state;
}

async function eventHistory(installation: Install): Promise<string> {
  const response = await fetch(`${installation.address}/api/events?after=0`, {
    signal: AbortSignal.timeout(EVENT_TIMEOUT_MS),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (!text.includes('\n\n')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    expect(text).toContain('event: events\n');
    return text;
  } finally {
    await reader.cancel();
  }
}

async function assertIsolated(owner: Install, other: Install, state: GroupState, marker: string) {
  const groupId = state.group.groupId;
  const parent = state.tasks[0];
  const taskIds = [parent, ...state.delegatedTasks].map(task => task.taskId);
  const message = state.messages.find(item => item.role === 'user')!;
  const ids = [groupId, ...taskIds, message.id, ...state.group.memberBotIds];
  const before = await owner.http.inject(`/api/groups/${groupId}/chat`);
  const ownerCalls = owner.app.store.calls();
  const otherCalls = other.app.store.calls();
  const list = await other.http.inject('/api/groups');
  expect(list.statusCode).toBe(200);
  expect(list.json<{ groups: GroupListing[] }>().groups.map(item => item.group.groupId)).not.toContain(groupId);
  expect(list.body).not.toContain(marker);

  const reads = [
    `/api/groups/${groupId}/chat`,
    `/api/groups/${groupId}/runs`,
    ...taskIds.flatMap(id => [`/api/tasks/${id}`, `/api/tasks/${id}/steps`, `/api/tasks/${id}/record`]),
  ];
  for (const url of reads) {
    expect((await owner.http.inject(url)).statusCode, `owner GET ${url}`).toBe(200);
    const response = await other.http.inject(url);
    expect(response.statusCode, `other GET ${url}`).toBe(404);
    expect(response.body).not.toContain(marker);
  }
  for (const id of taskIds) {
    const response = await other.http.inject(`/api/tasks/${id}/events`);
    expect(response.statusCode).toBe(404);
    expect(other.app.store.calls(id)).toBe(0);
    expect(owner.app.store.calls(id)).toBeGreaterThan(0);
  }

  const writes: { method: 'POST' | 'PATCH'; url: string; payload: Record<string, unknown> }[] = [
    { method: 'PATCH', url: `/api/groups/${groupId}`, payload: { name: '越界改名', expectedRevision: state.group.revision } },
    { method: 'POST', url: `/api/groups/${groupId}/archive`, payload: {} },
    {
      method: 'POST', url: `/api/groups/${groupId}/messages`,
      payload: { content: '越界交办', mentions: state.group.memberBotIds, requestId: 'same-message-request' },
    },
    { method: 'POST', url: `/api/groups/${groupId}/messages/${message.id}/recall`, payload: {} },
    ...taskIds.map(id => ({ method: 'POST' as const, url: `/api/tasks/${id}/cancel`, payload: {} })),
  ];
  for (const request of writes) {
    const response = await other.http.inject(request);
    expect(response.statusCode, `${request.method} ${request.url}`).toBe(404);
    expect(response.body).not.toContain(marker);
  }

  const ownEvents = await eventHistory(owner);
  const otherEvents = await eventHistory(other);
  expect(ownEvents).toContain(groupId);
  for (const id of ids) expect(otherEvents).not.toContain(id);
  expect(otherEvents).not.toContain(marker);
  expect((await owner.http.inject(`/api/groups/${groupId}/chat`)).json()).toEqual(before.json());
  expect(owner.app.store.calls()).toBe(ownerCalls);
  expect(other.app.store.calls()).toBe(otherCalls);
  expect(ownerCalls).toBeGreaterThan(0);
}

// Two temporary hosts prove API and execution isolation, not installation under two real macOS users.
test('群、成员任务、消息、SSE 与请求账本在两套独立宿主间双向隔离', async () => {
  const alice = await install();
  const bob = await install();
  const a = await createGroup(alice, '合成内部资料青鸟');
  const b = await createGroup(bob, '合成内部资料白鹭');
  expect(a.group.groupId).not.toBe(b.group.groupId);
  expect(a.tasks[0].taskId).not.toBe(b.tasks[0].taskId);
  await assertIsolated(alice, bob, a, '合成内部资料青鸟');
  await assertIsolated(bob, alice, b, '合成内部资料白鹭');
});
