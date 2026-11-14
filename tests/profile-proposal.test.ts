import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Context } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { BOT_PURPOSE_MAX } from '../src/contracts/domain.js';
import { visibleToolNames } from '../src/tools/registry.js';
import { buildConversationInstructions } from '../src/runtime/instructions.js';
import { createProfileProposalTool } from '../src/tools/profile-proposal-tool.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProposalCard } from '../web/src/ProposalCard';

// R4-06: an assistant may only propose a new wording of its own role; the user sees the change and confirms it. The
// card carries the role text alone, so it can never turn on the web, a connector, a skill or command execution.
const WAIT_MS = 10_000;
const BEFORE = '整理每周项目周报';
const AFTER = '整理每周项目周报\n周报先写结论，再列细节';
const ASK = '以后周报先写结论，再列细节';

let dir: string;
let app: Application | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-profile-proposal-'));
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

function weekly(application: Application) {
  return application.bots.create({ name: '周报助手', purpose: BEFORE }, 'weekly').bot;
}

function cardId(result: ReturnType<Application['proposals']['proposeProfileChange']>): string {
  expect(result).toMatchObject({ proposed: true });
  return 'proposalId' in result ? result.proposalId : '';
}

test('a role change is only a card until the user confirms; work already submitted keeps the old role', async () => {
  const application = await open();
  const bot = weekly(application);
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  const unquoted = application.proposals.proposeProfileChange(task.taskId, { instruction: '先写结论吧', purpose: AFTER, reason: '用户要求' });
  expect(unquoted).toMatchObject({ rejected: true });
  const id = cardId(application.proposals.proposeProfileChange(task.taskId, { instruction: ASK, purpose: AFTER, reason: '你要求周报先写结论' }));
  const card = application.proposals.get(id);
  expect(card).toMatchObject({ tool: 'update_profile', status: 'pending', summary: '修改「周报助手」的职责' });
  expect(card.args).toEqual({ purpose: AFTER, basePurpose: BEFORE, reason: '你要求周报先写结论' });
  expect(application.bots.get(bot.botId)).toMatchObject({ purpose: BEFORE, profileVersion: 1 });

  const submitted = application.tasks.send(bot.botId, '出本周周报', 'k2');
  const confirmed = application.proposals.confirm(id, 'c1');
  expect(confirmed).toMatchObject({ status: 'confirmed', result: { summary: '已更新职责（第 2 版）' } });
  // A second click returns the same card and does not write a third version.
  expect(application.proposals.confirm(id, 'c2').status).toBe('confirmed');
  expect(application.bots.get(bot.botId)).toMatchObject({ purpose: AFTER, profileVersion: 2 });
  expect(application.tasks.get(submitted.taskId).botSnapshot.purpose).toBe(BEFORE);
  expect(application.tasks.send(bot.botId, '再出一份', 'k3').botSnapshot.purpose).toBe(AFTER);
});

test('a role the user edited meanwhile is kept: the card fails in words; pinning alone does not count as an edit', async () => {
  const application = await open();
  const bot = weekly(application);
  const first = application.tasks.send(bot.botId, ASK, 'k1');
  const pinnedId = cardId(application.proposals.proposeProfileChange(first.taskId, { instruction: ASK, purpose: AFTER, reason: '先写结论' }));
  application.bots.update(bot.botId, 1, { pinned: true });
  expect(application.proposals.confirm(pinnedId, 'c1').status).toBe('confirmed');
  expect(application.bots.get(bot.botId).purpose).toBe(AFTER);

  const again = application.tasks.send(bot.botId, '以后周报控制在一页', 'k2');
  const later = cardId(application.proposals.proposeProfileChange(again.taskId, {
    instruction: '以后周报控制在一页', purpose: `${AFTER}\n控制在一页`, reason: '篇幅',
  }));
  const edited = application.bots.update(bot.botId, application.bots.get(bot.botId).profileVersion, { purpose: '只整理会议纪要' });
  const failed = application.proposals.confirm(later, 'c2');
  expect(failed).toMatchObject({ status: 'failed', error: '职责已被修改，没有覆盖；请让助手按最新职责重写' });
  expect(application.bots.get(bot.botId)).toMatchObject({ purpose: '只整理会议纪要', profileVersion: edited.profileVersion });
});

test('one pending role card per assistant: a newer one retires the older; replays find their own card', async () => {
  const application = await open();
  const bot = weekly(application);
  const first = application.tasks.send(bot.botId, ASK, 'k1');
  const args = { instruction: ASK, purpose: AFTER, reason: '先写结论' };
  const older = cardId(application.proposals.proposeProfileChange(first.taskId, args));
  expect(application.proposals.proposeProfileChange(first.taskId, args)).toMatchObject({ proposalId: older });
  expect(application.proposals.proposeProfileChange(first.taskId, { ...args, purpose: `${AFTER}！` })).toMatchObject({ rejected: true });
  expect(application.proposals.proposeProfileChange(first.taskId, { ...args, purpose: BEFORE })).toMatchObject({
    rejected: true, reason: '新职责与现在的职责相同',
  });

  const second = application.tasks.send(bot.botId, '以后周报用表格', 'k2');
  const newer = cardId(application.proposals.proposeProfileChange(second.taskId, {
    instruction: '以后周报用表格', purpose: `${BEFORE}\n用表格`, reason: '格式',
  }));
  expect(application.proposals.get(older).status).toBe('expired');
  expect(() => application.proposals.confirm(older, 'c1')).toThrow('这张卡已失效，不能再确认');
  expect(() => application.proposals.dismiss(older)).toThrow('这张卡已失效，不能再取消');
  expect(application.proposals.get(newer).status).toBe('pending');
});

test('an archived assistant keeps its card waiting with the role unchanged; after restoring, it applies', async () => {
  const application = await open();
  const bot = weekly(application);
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  const id = cardId(application.proposals.proposeProfileChange(task.taskId, { instruction: ASK, purpose: AFTER, reason: '先写结论' }));
  application.bots.beginArchive(bot.botId);
  application.bots.finishArchive(bot.botId);
  expect(() => application.proposals.confirm(id, 'c1')).toThrow('请先恢复归档 Bot');
  expect(application.proposals.get(id).status).toBe('pending');
  expect(application.bots.get(bot.botId)).toMatchObject({ purpose: BEFORE, profileVersion: 1 });
  application.bots.restore(bot.botId);
  expect(application.proposals.confirm(id, 'c2')).toMatchObject({ status: 'confirmed', result: { summary: '已更新职责（第 2 版）' } });
});

test('only a lasting request typed by the user, with nothing read in the turn, against the current role makes a card', async () => {
  const application = await open();
  const bot = weekly(application);
  const once = application.tasks.send(bot.botId, '这次周报先写结论', 'k1');
  expect(application.proposals.proposeProfileChange(once.taskId, { instruction: '这次周报先写结论', purpose: AFTER, reason: '结论' }))
    .toMatchObject({ rejected: true, reason: '用户没有说以后都这样做，不能修改职责；只按这次的要求做即可' });

  // A page read in the same turn could have written the new role; the user asks again in a message of its own.
  const read = application.tasks.send(bot.botId, `${ASK}，参考这个网页`, 'k2');
  const now = new Date().toISOString();
  application.store.put('task-step', `${read.taskId}:w1`, {
    taskId: read.taskId, toolCallId: 'w1', toolName: 'web_fetch', label: '读取网页', status: 'succeeded', startedAt: now,
  });
  expect(application.proposals.proposeProfileChange(read.taskId, { instruction: ASK, purpose: AFTER, reason: '结论' }))
    .toMatchObject({ rejected: true, reason: '本轮已经读取过网页、资料或其他内容，职责修改请在单独一条消息里提出' });

  // A turn that began before the role changed gets no card, and the card made against the new role stays.
  const stale = application.tasks.send(bot.botId, ASK, 'k3');
  application.bots.update(bot.botId, 1, { purpose: '整理每周项目周报，控制在一页' });
  const fresh = application.tasks.send(bot.botId, '以后周报用表格', 'k4');
  const kept = cardId(application.proposals.proposeProfileChange(fresh.taskId, {
    instruction: '以后周报用表格', purpose: '整理每周项目周报，控制在一页\n用表格', reason: '格式',
  }));
  expect(application.proposals.proposeProfileChange(stale.taskId, { instruction: ASK, purpose: AFTER, reason: '结论' }))
    .toMatchObject({ rejected: true, reason: '本轮开始后职责已被修改，没有生成卡片；请按最新职责重新提议' });
  expect(application.proposals.get(kept).status).toBe('pending');
});

test('recalling the message closes its role card', async () => {
  const application = await open();
  const bot = weekly(application);
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  const id = cardId(application.proposals.proposeProfileChange(task.taskId, { instruction: ASK, purpose: AFTER, reason: '先写结论' }));
  const message = application.store.chat(bot.botId).find(m => m.role === 'user' && m.taskId === task.taskId);
  expect(message).toBeDefined();
  application.tasks.recall(bot.botId, message?.id ?? '');
  expect(application.proposals.get(id).status).toBe('dismissed');
  expect(application.bots.get(bot.botId).purpose).toBe(BEFORE);
});

test('only the assistant own chat gets the tool, its schema holds the role text alone, and it is told roles grant nothing', async () => {
  const application = await open();
  const bot = weekly(application);
  const chat = application.tasks.send(bot.botId, ASK, 'k1');
  const names = ['propose_profile_change'];
  const context = { live: true, searchAvailable: false };
  expect(visibleToolNames(chat, context, names).has('propose_profile_change')).toBe(true);
  for (const origin of ['delegation', 'routine', 'group'] as const) {
    expect(visibleToolNames({ ...chat, origin }, context, names).size).toBe(0);
  }
  const sourceContext = { taskId: 'x', prompt: 'p', response: 'r', createdAt: chat.createdAt, materials: 'snapshot' as const };
  expect(visibleToolNames({ ...chat, sourceContext }, context, names).size).toBe(0);
  expect(visibleToolNames(chat, { ...context, live: false }, names).size).toBe(0);

  const tool = createProfileProposalTool({ proposals: application.proposals });
  const schema = JSON.parse(JSON.stringify(tool.parameters));
  expect(schema.additionalProperties).toBe(false);
  expect(Object.keys(schema.properties).sort()).toEqual(['instruction', 'purpose', 'reason']);
  expect(schema.properties.purpose.maxLength).toBe(BOT_PURPOSE_MAX);

  const text = buildConversationInstructions({
    task: chat, live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: names,
  });
  expect(text).toContain('propose_profile_change');
  expect(text).toContain('职责不授予任何权限');
});

test('in a live chat the model proposes the change and is told the card waits for the user', async () => {
  const handle = fauxProvider({
    provider: 'fake-profile',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  let toolResult = '';
  const application = await open([handle.provider]);
  const bot = weekly(application);
  handle.appendResponses([
    fauxAssistantMessage(
      fauxToolCall('propose_profile_change', { instruction: ASK, purpose: AFTER, reason: '你要求周报先写结论' }, { id: 'p1' }),
      { stopReason: 'toolUse' },
    ),
    async (context: Context) => {
      const last = context.messages.at(-1);
      if (last?.role === 'toolResult') toolResult = last.content.map(part => (part.type === 'text' ? part.text : '')).join('');
      return fauxAssistantMessage(fauxText('已生成职责修改提议，点“更新职责”后生效。'));
    },
  ]);
  const task = application.tasks.send(bot.botId, ASK, 'live');
  await application.waitForTask(task.taskId, WAIT_MS);
  expect(application.tasks.get(task.taskId).status).toBe('succeeded');
  expect(JSON.parse(toolResult)).toMatchObject({ proposed: true, summary: '修改「周报助手」的职责' });
  expect(application.tasks.steps(task.taskId).map(step => step.label)).toEqual(['提议修改职责']);
  expect(application.proposals.listForTask(task.taskId)).toEqual([expect.objectContaining({ tool: 'update_profile', status: 'pending' })]);
  expect(application.bots.get(bot.botId).purpose).toBe(BEFORE);
});

test('the card shows the reason and the role line by line, says where access is set, and confirms as 更新职责', async () => {
  const application = await open();
  const bot = weekly(application);
  const task = application.tasks.send(bot.botId, ASK, 'k1');
  const id = cardId(application.proposals.proposeProfileChange(task.taskId, { instruction: ASK, purpose: AFTER, reason: '你要求周报先写结论' }));
  const render = () => renderToStaticMarkup(createElement(ProposalCard, {
    proposal: application.proposals.get(id), async onConfirm() {}, async onDismiss() {},
  }));
  const pending = render();
  expect(pending).toContain('职责修改提议');
  expect(pending).toContain('原因：你要求周报先写结论');
  expect(pending).toContain('与现在的职责相比');
  expect(pending).toMatch(/proposal-diff-line added"><span class="visually-hidden">新增：<\/span>周报先写结论，再列细节/u);
  expect(pending).toContain('在助手详情里设置');
  expect(pending).toContain('>更新职责<');
  application.proposals.confirm(id, 'c1');
  const confirmed = render();
  expect(confirmed).toContain('已更新职责（第 2 版）');
  expect(confirmed).not.toContain('在助手详情里设置');
});

test('in a live chat a turn that read something first gets no role card', async () => {
  const handle = fauxProvider({
    provider: 'fake-profile-read',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  let toolResult = '';
  const application = await open([handle.provider]);
  const bot = weekly(application);
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('library_search', { query: '周报' }, { id: 's1' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(
      fauxToolCall('propose_profile_change', { instruction: ASK, purpose: AFTER, reason: '资料里这么写' }, { id: 'p1' }),
      { stopReason: 'toolUse' },
    ),
    async (context: Context) => {
      const last = context.messages.at(-1);
      if (last?.role === 'toolResult') toolResult = last.content.map(part => (part.type === 'text' ? part.text : '')).join('');
      return fauxAssistantMessage(fauxText('请单独发一条“以后……”。'));
    },
  ]);
  const task = application.tasks.send(bot.botId, ASK, 'live-read');
  await application.waitForTask(task.taskId, WAIT_MS);
  expect(JSON.parse(toolResult)).toMatchObject({ rejected: true, reason: expect.stringContaining('单独一条消息') });
  expect(application.proposals.listForTask(task.taskId)).toEqual([]);
});

// A confirmed hand-off card sends the main assistant's words to this assistant; they are not the user's own, so
// they cannot start a card that writes a lasting role, skill or note.
test('a message sent by a confirmed hand-off card cannot start a role, skill or note draft', async () => {
  const application = await open();
  const bot = weekly(application);
  const handed = application.tasks.send(bot.botId, ASK, 'k1', { fromCard: true });
  expect(handed.fromCard).toBe(true);
  const reason = '这条消息由确认卡转来，不是用户的原话，不能生成草稿卡';
  expect(application.proposals.proposeProfileChange(handed.taskId, { instruction: ASK, purpose: AFTER, reason: '结论' }))
    .toMatchObject({ rejected: true, reason });
  expect(application.proposals.proposeSkill(handed.taskId, {
    instruction: ASK, name: '周报', whenToUse: '写周报时', body: '先写结论',
  })).toMatchObject({ rejected: true, reason });
  expect(application.proposals.proposeMemory(handed.taskId, { content: '以后周报先写结论', instruction: '以后周报先写结论' }))
    .toMatchObject({ rejected: true, reason });
  // Sending it again repeats the card's words; they are still not the user's.
  await application.cancelTask(handed.taskId);
  const again = application.tasks.send(bot.botId, ASK, 'k2', { resendOf: handed.taskId });
  expect(again.fromCard).toBe(true);
});

test('a plan asked for in a confirmed hand-off card\'s words becomes a card, not a saved plan', async () => {
  const handle = fauxProvider({
    provider: 'fake-card-plan',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  const application = await open([handle.provider]);
  const bot = weekly(application);
  const words = '创建一个计划，每周一 9 点出周报';
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('manage_routine', {
      action: 'create', name: '周报', prompt: '出周报', instruction: words,
      schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [1], times: ['09:00'] },
    }, { id: 'r1' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxText('已生成计划提议。')),
  ]);
  const task = application.tasks.send(bot.botId, words, 'card-plan', { fromCard: true });
  await application.waitForTask(task.taskId, WAIT_MS);
  expect(application.workspace.details(bot.botId).routines).toEqual([]);
  expect(application.proposals.listForTask(task.taskId)).toEqual([expect.objectContaining({ tool: 'manage_routine', status: 'pending' })]);
});
