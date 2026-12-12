import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { visibleToolNames } from '../src/tools/registry.js';
import { buildConversationInstructions } from '../src/runtime/instructions.js';
import { readSkill } from '../src/skills/service.js';
import { parseSkillFile } from '../web/src/skill-import';
import type { BotRoutine } from '../src/bots/workspace.js';

// R2-05 step 1: a skill is a reusable "how to do it" the account's assistants share. An assistant uses only the skills
// enabled for it; a task freezes them at admission, so editing a skill never changes work already submitted.
const fixtures: { dir: string; app: Application }[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.app.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

const STANDUP = {
  name: '项目晨报', whenToUse: '用户要每日项目晨报或进展汇总时',
  body: '1. 列出昨天以来的变化\n2. 风险单列\n3. 待办写负责人和期限，缺的写“待核”',
};

async function setup(testProviders?: Parameters<typeof openApplication>[0]['testProviders']) {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-skills-'));
  const app = await openApplication({
    dataDir: dir,
    delayMs: testProviders ? 1 : 60_000,
    testSimulation: true,
    ...(testProviders ? { testProviders } : {}),
  });
  fixtures.push({ dir, app });
  return app;
}

test('a task freezes the skills enabled for its assistant; later edits and archiving leave it unchanged', async () => {
  const app = await setup();
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  const research = app.bots.create({ name: '研究助手', purpose: '调研' }, 'b2').bot;
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  app.skills.setForBot(meeting.botId, [skill.skillId], 0);
  const frozen = app.tasks.send(meeting.botId, '出今天的晨报', 't1');
  expect(frozen.skillSnapshot).toEqual([expect.objectContaining({ skillId: skill.skillId, revision: 1, body: STANDUP.body })]);
  expect(app.tasks.send(research.botId, '出今天的晨报', 't2').skillSnapshot).toBeUndefined();
  const edited = app.skills.update(skill.skillId, { ...STANDUP, body: '新步骤' }, 1);
  expect(app.tasks.get(frozen.taskId).skillSnapshot?.[0]?.body).toBe(STANDUP.body);
  app.skills.archive(skill.skillId, edited.revision);
  expect(app.tasks.send(meeting.botId, '再出一份', 't3').skillSnapshot).toBeUndefined();
  expect(app.skills.forBot(meeting.botId).skillIds).toEqual([]);
});

test('names are unique, edits need the current revision, and an assistant enables at most the allowed number', async () => {
  const app = await setup();
  const bot = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  expect(app.skills.create({ ...STANDUP, requestId: 's1' }).skillId).toBe(skill.skillId);
  expect(() => app.skills.create({ ...STANDUP, requestId: 's2' })).toThrow('同名');
  expect(() => app.skills.update(skill.skillId, STANDUP, 2)).toThrow('已被修改');
  expect(() => app.skills.setForBot(bot.botId, ['missing'], 0)).toThrow('不存在');
  expect(() => app.skills.setForBot(bot.botId, [skill.skillId], 5)).toThrow('已被修改');
});

test('the marketplace enables only the skill revision the user reviewed, keeping other enabled skills', async () => {
  const app = await setup();
  const bot = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  const first = app.skills.create({ ...STANDUP, name: '整理笔记', requestId: 's0' });
  const enabled = app.skills.setForBot(bot.botId, [first.skillId], 0);
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  const ids = [...enabled.skillIds, skill.skillId];
  const reviewed = { skillId: skill.skillId, revision: skill.revision };
  const updated = app.skills.update(skill.skillId, { ...STANDUP, body: '已在另一窗口修改' }, 1);
  expect(() => app.skills.setForBot(bot.botId, ids, enabled.revision, reviewed)).toThrow('内容已变化');
  expect(app.skills.forBot(bot.botId)).toEqual(enabled);
  expect(app.skills.setForBot(bot.botId, ids, enabled.revision, updated).skillIds).toEqual(ids);
});

test('the prompt lists only name and when to use; use_skill reads the frozen text; handoffs get only allowed skills', async () => {
  const app = await setup();
  const bot = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  app.skills.setForBot(bot.botId, [skill.skillId], 0);
  const task = app.tasks.send(bot.botId, '出今天的晨报', 't1');
  const names = ['use_skill'];
  const context = { live: true, searchAvailable: false };
  expect(visibleToolNames(task, context, names).has('use_skill')).toBe(true);
  expect(visibleToolNames({ ...task, skillSnapshot: undefined }, context, names).size).toBe(0);
  // A handoff sees use_skill only when it froze skills allowed in handoffs (by default none).
  expect(visibleToolNames({ ...task, origin: 'delegation', skillSnapshot: undefined }, context, names).size).toBe(0);
  expect(visibleToolNames({ ...task, origin: 'delegation' }, context, names).has('use_skill')).toBe(true);
  const text = buildConversationInstructions({
    task, live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: names,
  });
  expect(text).toContain('项目晨报');
  expect(text).toContain(STANDUP.whenToUse);
  expect(text).not.toContain('风险单列');
  expect(readSkill(task, skill.skillId)).toMatchObject({ name: '项目晨报', revision: 1, body: STANDUP.body });
  expect(() => readSkill(task, 'other')).toThrow('没有启用');
});

test('over HTTP the library and an assistant list are managed, and the chat payload leaves skill text out', async () => {
  const app = await setup();
  const server = await createHttpServer(app);
  const main = app.bots.list().find(b => b.isMain)!;
  const created = await server.inject({ method: 'POST', url: '/api/skills', payload: { ...STANDUP, requestId: 'h1' } });
  expect(created.statusCode, created.body).toBe(201);
  const { skillId } = created.json();
  const listed = await server.inject({ method: 'GET', url: '/api/skills' });
  expect(listed.json().skills.map((s: { name: string }) => s.name)).toEqual(['项目晨报']);
  const enabled = await server.inject({
    method: 'PUT', url: `/api/bots/${main.botId}/skills`, payload: { skillIds: [skillId], expectedRevision: 0 },
  });
  expect(enabled.json()).toMatchObject({ skillIds: [skillId], revision: 1 });
  const patched = await server.inject({
    method: 'PATCH', url: `/api/skills/${skillId}`, payload: { ...STANDUP, whenToUse: '每天早上', expectedRevision: 1 },
  });
  expect(patched.json().revision).toBe(2);
  const task = app.tasks.send(main.botId, '出晨报', 'h2');
  const chat = await server.inject({ method: 'GET', url: `/api/bots/${main.botId}/chat` });
  const listedTask = chat.json().tasks.find((t: { taskId: string }) => t.taskId === task.taskId);
  expect(listedTask.skillSnapshot).toBeUndefined();
  const archived = await server.inject({ method: 'POST', url: `/api/skills/${skillId}/archive`, payload: { expectedRevision: 2 } });
  expect(archived.statusCode).toBe(200);
  expect((await server.inject({ method: 'GET', url: '/api/skills' })).json().skills).toEqual([]);
  await server.close();
});

test('a task handed to another assistant carries no skills, even when that assistant has some enabled', async () => {
  const app = await setup();
  const main = app.bots.list().find(b => b.isMain)!;
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  app.skills.setForBot(meeting.botId, [skill.skillId], 0);
  const parent = app.tasks.send(main.botId, '让「会议助手」负责：出今天的晨报', 'p1');
  const child = app.handoffs.admit(parent.taskId, { botId: meeting.botId, objective: '出今天的晨报' });
  expect(app.tasks.get(child.taskId).skillSnapshot).toBeUndefined();
});

test('enabling refuses a stale list, an archived skill and an archived assistant; names stay on one line', async () => {
  const app = await setup();
  const server = await createHttpServer(app);
  const bot = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  const skill = app.skills.create({ ...STANDUP, name: '项目\n晨报', requestId: 's1' });
  expect(skill.name).toBe('项目 晨报');
  app.skills.setForBot(bot.botId, [skill.skillId], 0);
  const stale = await server.inject({
    method: 'PUT', url: `/api/bots/${bot.botId}/skills`, payload: { skillIds: [], expectedRevision: 0 },
  });
  expect(stale.statusCode).toBe(409);
  const archived = app.skills.archive(skill.skillId, 1);
  const gone = await server.inject({
    method: 'PUT', url: `/api/bots/${bot.botId}/skills`, payload: { skillIds: [archived.skillId], expectedRevision: 1 },
  });
  expect(gone.statusCode).toBe(404);
  app.store.put('bot', bot.botId, { ...app.bots.get(bot.botId), status: 'archived' });
  expect(() => app.skills.setForBot(bot.botId, [], 1)).toThrow('归档');
  await server.close();
});

test('an assistant can only propose a skill; it exists after the user confirms, and needs the user own words', async () => {
  const app = await setup();
  const bot = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  const task = app.tasks.send(bot.botId, '把刚才的晨报做法存成技能', 'k1');
  const unquoted = app.proposals.proposeSkill(task.taskId, { instruction: '存成技能吧', ...STANDUP });
  expect(unquoted).toMatchObject({ rejected: true });
  const proposed = app.proposals.proposeSkill(task.taskId, { instruction: '把刚才的晨报做法存成技能', ...STANDUP });
  expect(proposed).toMatchObject({ proposed: true, summary: '新建技能《项目晨报》' });
  expect(app.skills.list()).toEqual([]);
  if (!('proposalId' in proposed)) throw new Error('no card');
  expect(app.proposals.confirm(proposed.proposalId, 'c1').result?.summary).toBe('已新建技能《项目晨报》，可在助手详情里启用');
  app.proposals.confirm(proposed.proposalId, 'c2');
  expect(app.skills.list().map(s => s.name)).toEqual(['项目晨报']);
  // Proposing does not enable it: the user turns it on per assistant.
  expect(app.skills.forBot(bot.botId).skillIds).toEqual([]);
});

test('a skill draft keeps one card per task, finds itself on replay, fails in words on a name clash', async () => {
  const app = await setup();
  const bot = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  app.skills.create({ ...STANDUP, requestId: 'existing' });
  const task = app.tasks.send(bot.botId, '把晨报做法存成技能', 'k2');
  const args = { instruction: '把晨报做法存成技能', ...STANDUP, whenToUse: '用户要\n晨报时' };
  const first = app.proposals.proposeSkill(task.taskId, args);
  expect(first).toMatchObject({ proposed: true });
  expect(app.proposals.proposeSkill(task.taskId, args)).toEqual(first);
  expect(app.proposals.proposeSkill(task.taskId, { ...args, name: '另一个' })).toMatchObject({ rejected: true });
  if (!('proposalId' in first)) throw new Error('no card');
  expect(app.proposals.get(first.proposalId).args.whenToUse).toBe('用户要 晨报时');
  const clash = app.proposals.confirm(first.proposalId, 'c3');
  expect(clash).toMatchObject({ status: 'failed', error: expect.stringContaining('同名') });
  const asked = app.tasks.send(bot.botId, '把周报做法存成技能', 'k3');
  app.questions.ask(asked.taskId, { title: '确认', questions: [{ id: 'd', prompt: '哪种周报？', kind: 'text' }] });
  expect(app.proposals.proposeSkill(asked.taskId, { instruction: '把周报做法存成技能', ...STANDUP, name: '周报' }))
    .toMatchObject({ rejected: true });
});

test('in a live chat the model reads the skill it needs through use_skill', async () => {
  const handle = fauxProvider({
    provider: 'fake-skill',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  let toolResult = '';
  const app = await setup([handle.provider]);
  const main = app.bots.list().find(b => b.isMain)!;
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  app.skills.setForBot(main.botId, [skill.skillId], 0);
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('use_skill', { skillId: skill.skillId }, { id: 'u1' }), { stopReason: 'toolUse' }),
    async (context: Context) => {
      const last = context.messages.at(-1);
      if (last?.role === 'toolResult') toolResult = last.content.map(part => (part.type === 'text' ? part.text : '')).join('');
      return fauxAssistantMessage(fauxText('晨报：变化、风险、待办（负责人待核）。'));
    },
  ]);
  const task = app.tasks.send(main.botId, '出今天的晨报', 'live');
  await app.waitForTask(task.taskId, 10_000);
  expect(app.tasks.get(task.taskId).status).toBe('succeeded');
  expect(JSON.parse(toolResult)).toMatchObject({ name: '项目晨报', revision: 1, body: STANDUP.body });
});

test('a SKILL.md file fills the form: frontmatter name and description, the rest as steps; bad files are refused in words', () => {
  const file = '---\nname: weekly-report\ndescription: "Use when the user asks for a weekly report"\n---\n'
    + '\n# Weekly report\n\n1. Collect\n';
  expect(parseSkillFile(file)).toEqual({
    name: 'weekly-report', whenToUse: 'Use when the user asks for a weekly report', body: '# Weekly report\n\n1. Collect',
  });
  expect(parseSkillFile('# 只有正文\n\n步骤')).toEqual({ error: expect.stringContaining('name') });
  const windows = '\uFEFF---\r\nname: 周报\r\ndescription: 每周汇总时\r\n---\r\n\r\n步骤\r\n';
  expect(parseSkillFile(windows)).toEqual({ name: '周报', whenToUse: '每周汇总时', body: '步骤' });
  const folded = '---\nname: 周报\ndescription: >-\n  每周汇总\n  进展时\n---\n步骤';
  expect(parseSkillFile(folded)).toEqual({ name: '周报', whenToUse: '每周汇总 进展时', body: '步骤' });
  const tooLong = `---\nname: x\ndescription: y\n---\n${'长'.repeat(8_001)}`;
  expect(parseSkillFile(tooLong)).toEqual({ error: expect.stringContaining('8000') });
});

test('a plan can name a skill: each run freezes it and is told to follow it; an archived skill pauses the plan', async () => {
  const app = await setup();
  const bot = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  expect(() => app.workspace.createRoutine(bot.botId, {
    name: '晨报', prompt: '出晨报', schedule: { kind: 'interval', intervalMinutes: 60 }, skillId: 'missing', requestId: 'r0',
  })).toThrow('技能');
  const routine = app.workspace.createRoutine(bot.botId, {
    name: '晨报', prompt: '出晨报', schedule: { kind: 'interval', intervalMinutes: 60 }, skillId: skill.skillId, requestId: 'r1',
  });
  expect(routine.skillId).toBe(skill.skillId);
  app.workspace.tick(Date.parse(routine.nextRunAt!) + 1);
  const run = app.tasks.get(app.store.get<{ lastTaskId: string }>('bot-routine', routine.id)!.lastTaskId);
  // Not enabled for the assistant, yet the plan's own skill is frozen and named in the instructions.
  expect(run.skillSnapshot?.map(s => s.skillId)).toEqual([skill.skillId]);
  const text = buildConversationInstructions({
    task: run, live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: ['use_skill'],
  });
  expect(text).toContain('这个计划指定按技能《项目晨报》');
  // Enabled for the assistant as well, it is frozen once.
  app.skills.setForBot(bot.botId, [skill.skillId], 0);
  expect(app.tasks.send(bot.botId, '再出一份', 'dup', { origin: 'routine', routineExecution: {
    routineId: routine.id, routineName: '晨报', scheduledAt: new Date().toISOString(), revision: 1, skillId: skill.skillId,
  } }).skillSnapshot).toHaveLength(1);
  app.skills.archive(skill.skillId, 1);
  const current = app.store.get<{ nextRunAt: string; revision: number }>('bot-routine', routine.id)!;
  app.workspace.tick(Date.parse(current.nextRunAt) + 1);
  const paused = app.store.get<BotRoutine>('bot-routine', routine.id)!;
  expect(paused.paused).toBe(true);
  expect(paused.lastError).toContain('技能');
  expect(() => app.workspace.setRoutine(bot.botId, routine.id, false)).toThrow('技能');
  const renamed = app.workspace.updateRoutine(bot.botId, routine.id, { name: '晨报（旧）', skillId: skill.skillId }, paused.revision);
  expect(renamed.name).toBe('晨报（旧）');
  const released = app.workspace.updateRoutine(bot.botId, routine.id, { skillId: null }, renamed.revision);
  expect(released.skillId).toBeUndefined();
  expect(app.workspace.setRoutine(bot.botId, routine.id, false).paused).toBe(false);
});

test('over HTTP a plan takes a skill, and a patch with null releases it', async () => {
  const app = await setup();
  const server = await createHttpServer(app);
  const main = app.bots.list().find(b => b.isMain)!;
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  const created = await server.inject({ method: 'POST', url: `/api/bots/${main.botId}/routines`, payload: {
    name: '晨报', prompt: '出晨报', schedule: { kind: 'interval', intervalMinutes: 60 }, skillId: skill.skillId, requestId: 'h1',
  } });
  expect(created.statusCode, created.body).toBe(201);
  const patched = await server.inject({ method: 'PATCH', url: `/api/bots/${main.botId}/routines/${created.json().id}`, payload: {
    expectedRevision: 1, patch: { skillId: null },
  } });
  expect(patched.json().skillId).toBeUndefined();
  await server.close();
});

test('the chat plan tool names a skill by name, a card shows it, and an empty name removes it', async () => {
  const app = await setup();
  const main = app.bots.list().find(b => b.isMain)!;
  app.skills.create({ ...STANDUP, requestId: 's1' });
  const schedule = { kind: 'interval' as const, intervalMinutes: 60 };
  expect(() => app.workspace.applyRoutineAction(main.botId, {
    action: 'create', name: '晨报', prompt: '出晨报', schedule, skillName: '不存在',
  }, 'a0')).toThrow('没有名为《不存在》的技能');
  const created = app.workspace.applyRoutineAction(main.botId, {
    action: 'create', name: '晨报', prompt: '出晨报', schedule, skillName: '项目晨报',
  }, 'a1');
  expect(created.summary).toContain('按技能《项目晨报》');
  const { proposalSummary } = await import('../src/tasks/proposals.js');
  expect(proposalSummary('manage_routine', { action: 'create', name: '晨报', schedule, skillName: '项目晨报' }, []))
    .toContain('按技能《项目晨报》');
  const updated = app.workspace.applyRoutineAction(main.botId, {
    action: 'update', routineId: created.routineId, expectedRevision: 1, skillName: '',
  }, 'a2');
  expect(app.store.get<BotRoutine>('bot-routine', updated.routineId!)!.skillId).toBeUndefined();
});

test('a plan confirm replayed after its skill was archived returns the plan it made, and update cards name the skill', async () => {
  const app = await setup();
  const main = app.bots.list().find(b => b.isMain)!;
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  const schedule = { kind: 'interval' as const, intervalMinutes: 60 };
  const args = { action: 'create' as const, name: '晨报', prompt: '出晨报', schedule, skillName: '项目晨报' };
  const first = app.workspace.applyRoutineAction(main.botId, args, 'replay');
  app.skills.archive(skill.skillId, 1);
  expect(app.workspace.applyRoutineAction(main.botId, args, 'replay').routineId).toBe(first.routineId);
  const { proposalSummary } = await import('../src/tasks/proposals.js');
  expect(proposalSummary('manage_routine', { action: 'update', name: '晨报', skillName: '项目晨报' }, [])).toContain('按技能《项目晨报》');
  expect(proposalSummary('manage_routine', { action: 'update', name: '晨报', skillName: '' }, [])).toContain('不再按技能');
});

// D3 (real acceptance 2026-10-24): asked to 按技能 without any skill, a model went looking for skill files on disk.
const NO_SKILLS_LINE = '本助手没有启用技能';

test('an assistant without skills is told to say so and not to search the disk; one with skills is not', async () => {
  const app = await setup();
  const bot = app.bots.create({ name: '会议助手', purpose: '整理会议' }, 'b1').bot;
  const base = { live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false };
  const bare = app.tasks.send(bot.botId, '按技能出今天的晨报', 't-bare');
  expect(bare.skillSnapshot).toBeUndefined();
  const without = buildConversationInstructions({ ...base, task: bare, toolNames: ['run_command'], hasComputer: true });
  expect(without).toContain(NO_SKILLS_LINE);
  expect(without).toContain('设置 → 技能');
  expect(without).toContain('不要在电脑上查找技能文件');
  expect(buildConversationInstructions({ ...base, task: { ...bare, origin: 'delegation' }, toolNames: [] })).toContain(NO_SKILLS_LINE);
  // A summary or reply run never gets tools, so a missing use_skill there says nothing about the assistant.
  expect(buildConversationInstructions({ ...base, task: { ...bare, origin: 'summary' }, toolNames: [] })).not.toContain(NO_SKILLS_LINE);
  expect(buildConversationInstructions({ ...base, task: { ...bare, origin: 'reply' }, toolNames: [] })).not.toContain(NO_SKILLS_LINE);
  const skill = app.skills.create({ ...STANDUP, requestId: 's1' });
  app.skills.setForBot(bot.botId, [skill.skillId], 0);
  const frozen = app.tasks.send(bot.botId, '按技能出今天的晨报', 't-skilled');
  const withSkills = buildConversationInstructions({ ...base, task: frozen, toolNames: ['use_skill', 'run_command'], hasComputer: true });
  expect(withSkills).toContain('本助手启用了以下技能');
  expect(withSkills).not.toContain(NO_SKILLS_LINE);
});
