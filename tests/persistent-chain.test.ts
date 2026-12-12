import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap';
import { createHttpServer } from '../src/api/routes';
import type { ActionProposal, TaskRecord } from '../src/contracts/domain';
import { DeliverableCard } from '../web/src/Deliverable';
import { ProposalCard } from '../web/src/ProposalCard';
import { SkillsSettings } from '../web/src/SkillsSettings';
import { BotSkills } from '../web/src/BotSkills';
import { GoalsPanel } from '../web/src/GoalsPanel';

const renderProposal = (tool: ActionProposal['tool'], status: ActionProposal['status']) =>
  renderToStaticMarkup(createElement(ProposalCard, {
    proposal: {
      proposalId: 'p', taskId: 't', runId: 'r', botId: 'b', tool, status, args: {},
      instruction: '合成指令', summary: '合成提议', createdAt: '2026-10-28T00:00:00Z', updatedAt: '2026-10-28T00:00:00Z',
    },
    async onConfirm() {}, async onDismiss() {},
  }));

test('skill and goal cards explain what confirmation saves without promising automatic work after failure or withdrawal', () => {
  expect(renderProposal('create_skill', 'pending')).toContain('保存做法，不会自动启用，也不会创建计划');
  expect(renderProposal('create_skill', 'confirmed')).toContain('保存做法，不会自动启用，也不会创建计划');
  for (const status of ['pending', 'confirmed'] as const) {
    const card = renderProposal('create_goal', status);
    expect(card).toContain('确认目标不会自动创建计划');
    expect(card).toContain('在目标页添加计划或关联已有计划');
  }
  for (const status of ['failed', 'dismissed', 'expired'] as const) {
    expect(renderProposal('create_skill', status)).not.toContain('保存做法，不会自动启用');
    expect(renderProposal('create_goal', status)).not.toContain('在目标页添加计划');
  }
});

test('existing skill and goal pages explain scope, freezing and the lack of an automatic schedule', () => {
  const settings = renderToStaticMarkup(createElement(SkillsSettings));
  expect(settings).toContain('每次任务提交时冻结技能版本');
  expect(settings).toContain('指定该技能的计划会在下次准入时暂停');
  const skills = renderToStaticMarkup(createElement(BotSkills, { botId: 'b', disabled: false }));
  expect(skills).toContain('启用只让这个助手可用，不会开始执行或创建计划');
  const goals = renderToStaticMarkup(createElement(GoalsPanel, {
    goals: [], bots: [], busy: false, async onAct() {}, onOpenChat() {}, async loadPlans() { return []; }, async onLink() {},
    loadProgress: async goalId => ({ goalId, runs: [] }), onOpenRun() {},
  }));
  expect(goals).toContain('目标记录持续跟进的约定，不会自动创建定时计划');
});

let app: Application | undefined;
let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;
let dir: string | undefined;
afterEach(async () => {
  await server?.close();
  await app?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
  server = undefined;
  app = undefined;
  dir = undefined;
});

test('HTTP saved result opens only a schedule draft; repeated confirmations and reads retain one skill, plan and goal', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-p1-chain-'));
  app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
  server = await createHttpServer(app);
  const bot = app.bots.create({ name: '链路助手', purpose: '整理合成周报' }, 'bot').bot;
  const source = app.tasks.send(bot.botId, '这次做一次：整理周报', 'once');
  app.tasks.finish(source.taskId, 'succeeded', '# 合成周报\n\n- 变化\n- 来源待核\n- 下一步');
  const result = app.deliverables.setSaved(app.tasks.get(source.taskId), true);
  const task = (await server.inject({ method: 'GET', url: `/api/tasks/${source.taskId}` })).json<TaskRecord>();
  const html = renderToStaticMarkup(createElement(DeliverableCard, { task, deliverable: result, onSchedule() {} }));
  expect(html).toContain('这次做一次的成果');
  expect(html).toContain('只打开草稿，保存计划后才会执行');
  const recalled = { ...task, messageRecalledAt: '2026-10-28T00:00:00Z' };
  expect(renderToStaticMarkup(createElement(DeliverableCard, { task: recalled, deliverable: result }))).toBe('');
  const candidate = { ...result, excluded: undefined };
  expect(renderToStaticMarkup(createElement(DeliverableCard, { task, deliverable: candidate })))
    .not.toContain('这次做一次的成果');
  expect(app.workspace.details(bot.botId).routines).toEqual([]);

  const ask = '把刚才的周报做法存成技能';
  const skillTask = app.tasks.send(bot.botId, ask, 'skill');
  const proposed = app.proposals.proposeSkill(skillTask.taskId, {
    instruction: ask, name: '合成周报', whenToUse: '整理周报时', body: '先列变化，再列来源和待核项',
  });
  expect(proposed).toHaveProperty('proposalId');
  const skillCard = app.proposals.listForTask(skillTask.taskId)[0];
  const confirm = async (id: string, requestId: string) => {
    const response = await server!.inject({ method: 'POST', url: `/api/proposals/${id}/confirm`, payload: { requestId } });
    expect(response.statusCode).toBe(200);
  };
  await confirm(skillCard.proposalId, 'skill-confirm-1');
  await confirm(skillCard.proposalId, 'skill-confirm-2');
  const skills = (await server.inject({ method: 'GET', url: '/api/skills' })).json().skills;
  expect(skills).toHaveLength(1);
  expect(app.workspace.details(bot.botId).routines).toEqual([]);

  const payload = {
    name: '合成每周报告', prompt: '整理周报', intervalMinutes: 60, requestId: 'same-plan', skillId: skills[0].skillId,
    source: { taskId: source.taskId, title: '合成周报', materials: 'snapshot' },
  };
  const create = () => server!.inject({ method: 'POST', url: `/api/bots/${bot.botId}/routines`, payload });
  const plan = (await create()).json();
  expect(plan).toHaveProperty('id');
  expect((await create()).json().id).toBe(plan.id);
  const goalAsk = '帮我持续跟进合成项目进展';
  const goalTask = app.tasks.send(bot.botId, goalAsk, 'goal');
  app.proposals.proposeGoal(goalTask.taskId, {
    instruction: goalAsk, title: '合成项目', doneWhen: '用户说停', deliverable: '每周报告', nextStep: '核对来源',
  });
  const goalCard = app.proposals.listForTask(goalTask.taskId)[0];
  await confirm(goalCard.proposalId, 'goal-confirm-1');
  await confirm(goalCard.proposalId, 'goal-confirm-2');
  const goals = (await server.inject({ method: 'GET', url: '/api/goals' })).json().goals;
  expect(goals).toHaveLength(1);
  const linked = await server.inject({ method: 'POST', url: `/api/goals/${goals[0].goalId}/routines`, payload: {
    routineId: plan.id, linked: true, expectedRevision: goals[0].revision,
  } });
  expect(linked.statusCode).toBe(200);
  for (let read = 0; read < 2; read++) {
    const details = (await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/details` })).json();
    expect(details.routines).toHaveLength(1);
    expect(details.routines[0]).toMatchObject({ source: payload.source, skillId: skills[0].skillId });
    expect((await server.inject({ method: 'GET', url: '/api/goals' })).json().goals[0].routineIds).toEqual([plan.id]);
  }
  const started = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/routines/${plan.id}/run`, payload: {
    requestId: 'run-once',
  } });
  expect(started.statusCode).toBe(202);
  const run = started.json<TaskRecord>();
  const frozen = app.tasks.get(run.taskId);
  expect(frozen.skillSnapshot?.[0]).toMatchObject({ skillId: skills[0].skillId, revision: 1 });
  expect(frozen.sourceContext).toMatchObject({ taskId: source.taskId, materials: 'snapshot' });
  expect(frozen.goalContext?.[0]).toMatchObject({ goalId: goals[0].goalId, revision: linked.json().revision });
  app.skills.archive(skills[0].skillId, 1);
  expect(app.tasks.get(run.taskId).skillSnapshot).toEqual(frozen.skillSnapshot);
  app.tasks.finish(run.taskId, 'failed', undefined, '合成运行失败');
  const failed = (await server.inject({ method: 'GET', url: `/api/tasks/${run.taskId}` })).json<TaskRecord>();
  expect(failed.status).toBe('failed');
  expect(renderToStaticMarkup(createElement(DeliverableCard, { task: failed }))).toBe('');
  app.bots.beginArchive(bot.botId);
  app.bots.finishArchive(bot.botId);
  expect((await server.inject({ method: 'GET', url: '/api/goals' })).json().goals).toEqual([]);
});
