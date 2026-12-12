import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { BotRoutine } from '../src/bots/workspace.js';
import type { Deliverable } from '../src/contracts/deliverable.js';
import { GOAL_PROGRESS_RUNS, type Goal } from '../src/contracts/goals.js';

let app: Application;
let dir: string;
let owner: string;
let routine: BotRoutine;
let goal: Goal;
const makePlan = (id: string) => app.workspace.createRoutine(owner, {
  requestId: id, name: '每周评审', intervalMinutes: 60, prompt: '整理上线计划', saveResults: true,
});
const newGoal = (id: string) => app.goals.create({
  botId: owner, title: '跟进评审', doneWhen: '上线验收', deliverable: '每期纪要', nextStep: '核对时间', sourceTaskId: 'seed',
}, id);
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-goal-deliveries-'));
  app = await openApplication({ dataDir: dir, testSimulation: true, delayMs: 60_000 });
  app.workspace.close();
  owner = app.bots.create({ name: '会议秘书', purpose: '整理纪要' }, 'bot').bot.botId;
  routine = makePlan('weekly');
  const initial = newGoal('review');
  goal = app.goals.link(initial.goalId, initial.revision, routine.id, true);
});
afterEach(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

const deliver = (key: string, plan = routine) => {
  const task = app.workspace.runRoutineNow(owner, plan.id, key);
  app.tasks.finish(task.taskId, 'succeeded', `# 项目纪要\n\n正文仅在打开后读取：${key}`);
  return app.deliverables.forTask(task.taskId)!;
};
function revise(previous: Deliverable, id: string) {
  const prompt = '请修改这份会议纪要，补上负责人';
  const task = app.tasks.send(owner, prompt, id, { pageReference: { id: previous.id, version: previous.version } });
  const page = app.pages.publish(task.taskId, { instruction: prompt, title: '修订后纪要', content: `修订内容 ${id}` });
  app.tasks.finish(task.taskId, 'succeeded', '已更新。');
  return page;
}
const progress = () => app.goals.progress(goal.goalId);
const item = (page: Deliverable) => progress().runs.find(run => run.taskId === page.taskId)!;
const period = (page: Deliverable) => app.deliverables.period(app.tasks.get(page.taskId));

test('result history compares the selected admission, even without a goal or after it left the recent runs', () => {
  const plan = makePlan('standalone');
  const first = deliver('first', plan);
  const sameName = deliver('unrelated', makePlan('different-id'));
  const second = deliver('second', plan);
  const late = revise(first, 'first-revised');
  const edit = revise(second, 'second-revised');
  const last = deliver('third', plan);
  for (let i = 0; i < GOAL_PROGRESS_RUNS; i++) deliver(`later-${i}`, plan);
  const earlier = period(first);
  expect(earlier).toEqual({ routineId: plan.id, routineName: plan.name, startedAt: app.tasks.get(first.taskId).createdAt });
  expect(period(sameName)?.previous).toBeUndefined();
  for (const version of [second, edit]) {
    expect(period(version)).toMatchObject({
      routineId: plan.id, startedAt: app.tasks.get(second.taskId).createdAt,
      previous: { id: late.id, taskId: late.taskId, version: 2, startedAt: earlier!.startedAt },
    });
  }
  expect(period(last)?.previous?.id).toBe(edit.id);
  expect(JSON.stringify(period(edit))).not.toContain('修订内容');
  app.deliverables.setSaved(app.tasks.get(late.taskId), false);
  expect(period(late)).toBeUndefined();
  expect(period(second)?.previous?.id).toBe(first.id);
  app.tasks.patch(first.taskId, { messageRecalledAt: new Date().toISOString() });
  expect(period(second)?.previous).toBeUndefined();
});

test('history keeps linked and unassigned periods separate across relinks and only includes private visible results', () => {
  const assigned = deliver('linked');
  goal = app.goals.link(goal.goalId, goal.revision, routine.id, false);
  const unassigned = deliver('unassigned');
  expect(period(unassigned)?.previous).toBeUndefined();
  const off = app.workspace.updateRoutine(owner, routine.id, { saveResults: false }, routine.revision);
  const candidate = deliver('candidate', off);
  expect(period(candidate)).toBeUndefined();
  app.deliverables.setSaved(app.tasks.get(candidate.taskId), true);
  expect(period(candidate)?.previous?.id).toBe(unassigned.id);
  app.workspace.updateRoutine(owner, routine.id, { saveResults: true }, off.revision);
  goal = app.goals.link(goal.goalId, goal.revision, routine.id, true);
  const current = deliver('relinked');
  expect(period(current)).toEqual(item(current).comparison);
  expect(period(current)?.previous?.id).toBe(assigned.id);
  const task = app.tasks.get(assigned.taskId);
  app.tasks.patch(task.taskId, { botSnapshot: { ...task.botSnapshot, ownerId: 'elsewhere' } });
  expect(period(current)?.previous).toBeUndefined();
  expect(app.deliverables.period({ ...task, groupId: 'some-group' })).toBeUndefined();
  expect(app.deliverables.period({ ...task, parentTaskId: 'parent' })).toBeUndefined();
  const chat = app.tasks.send(owner, '普通回复', 'ordinary');
  app.tasks.finish(chat.taskId, 'succeeded', '# 普通结果');
  expect(period(app.deliverables.setSaved(app.tasks.get(chat.taskId), true))).toBeUndefined();
});

test('each edition compares to the previous distinct run of this plan, using the latest visible revision', () => {
  const a = deliver('period-one');
  const b = deliver('period-two');
  const a2 = revise(a, 'one-late-edit');
  const c = deliver('period-three');
  const b2 = revise(b, 'two-late-edit');
  expect(item(a).comparison).toBeUndefined();
  expect(item(a2).comparison).toBeUndefined();
  for (const page of [b, b2]) {
    expect(item(page).comparison).toMatchObject({
      routineId: routine.id, startedAt: app.tasks.get(b.taskId).createdAt,
      previous: { id: a2.id, taskId: a2.taskId, rootId: a.id, version: 2, startedAt: app.tasks.get(a.taskId).createdAt },
    });
  }
  expect(item(c).comparison?.previous.id).toBe(b2.id);
  expect(JSON.stringify(progress())).not.toMatch(/正文仅在打开后读取|修订内容/u);
  app.deliverables.setSaved(app.tasks.get(b2.taskId), false);
  expect(item(c).comparison?.previous.id).toBe(b.id);
  app.tasks.patch(b.taskId, { messageRecalledAt: new Date().toISOString() });
  expect(item(c).comparison?.previous.id).toBe(a2.id);
});

test('parallel revisions with the same version follow page publication order', () => {
  const first = deliver('first');
  const branch = (id: string) => app.tasks.send(owner, '继续修改纪要', id, { revisionOf: first.id });
  const a = branch('first-request');
  const b = branch('second-request');
  const save = (taskId: string) => {
    app.tasks.finish(taskId, 'succeeded', '# 修订后纪要');
    return app.deliverables.setSaved(app.tasks.get(taskId), true);
  };
  const earlier = save(b.taskId);
  const later = save(a.taskId);
  // The two synchronous completions can share a millisecond. Give A a distinct, later publication time.
  app.store.put('deliverable', later.id, { ...later, createdAt: new Date(Date.parse(earlier.createdAt) + 1).toISOString() });
  const next = deliver('next');
  expect(app.pages.read(first.id).versions.at(-1)?.id).toBe(later.id);
  expect(item(next).comparison?.previous.id).toBe(later.id);
  expect(period(next)?.previous?.id).toBe(later.id);
  app.store.put('deliverable', later.id, { ...later, createdAt: earlier.createdAt });
  expect(period(next)?.previous?.id).toBe(app.pages.read(first.id).versions.at(-1)?.id);
  app.deliverables.setSaved(app.tasks.get(a.taskId), false);
  expect(period(next)?.previous?.id).toBe(earlier.id);
});

test('removing the original from saved results preserves the period of an independently visible revision', () => {
  const a = deliver('first');
  const b = deliver('second');
  const b2 = revise(b, 'edit');
  const c = deliver('third');
  app.deliverables.setSaved(app.tasks.get(b.taskId), false);
  expect(item(b).deliverable).toBeUndefined();
  expect(item(c).comparison?.previous).toMatchObject({
    id: b2.id, taskId: b2.taskId, version: 2, startedAt: app.tasks.get(b.taskId).createdAt,
  });
  expect(item(b2).comparison?.previous.id).toBe(a.id);
  app.tasks.patch(b.taskId, { messageRecalledAt: new Date().toISOString() });
  expect(item(c).comparison?.previous.id).toBe(a.id);
  expect(item(b2).comparison).toBeUndefined();
});

test('link changes, same names, ordinary chat, candidates and failed runs are not evidence of another period', () => {
  const first = deliver('one');
  const other = makePlan('other');
  goal = app.goals.link(goal.goalId, goal.revision, other.id, true);
  const unrelated = deliver('same-name', other);
  expect(item(unrelated).comparison).toBeUndefined();
  goal = app.goals.link(goal.goalId, goal.revision, routine.id, false);
  const separate = newGoal('another');
  const linked = app.goals.link(separate.goalId, separate.revision, routine.id, true);
  const outOfScope = deliver('different-goal');
  app.goals.link(linked.goalId, linked.revision, routine.id, false);
  goal = app.goals.link(goal.goalId, goal.revision, routine.id, true);
  app.tasks.finish(app.tasks.send(owner, '普通聊天', 'chat').taskId, 'succeeded', '# 一份普通候选');
  const skip = app.workspace.updateRoutine(owner, routine.id, { saveResults: false }, routine.revision);
  const candidate = deliver('candidate', skip);
  expect(item(candidate).deliverable).toBeUndefined();
  app.tasks.finish(app.workspace.runRoutineNow(owner, routine.id, 'broken').taskId, 'failed');
  app.workspace.updateRoutine(owner, routine.id, { saveResults: true }, skip.revision);
  const last = deliver('three');
  expect(item(last).comparison?.previous.id).toBe(first.id);
  expect(JSON.stringify(progress())).not.toContain(outOfScope.id);
});

test('a string of unsuccessful runs cannot hide the prior issue or widen the recent runs list', () => {
  const first = deliver('one');
  const next = revise(first, 'edit');
  for (let i = 0; i < GOAL_PROGRESS_RUNS + 2; i++) {
    app.tasks.finish(app.workspace.runRoutineNow(owner, routine.id, `failure-${i}`).taskId, 'failed');
  }
  const last = deliver('two');
  expect(progress().runs).toHaveLength(GOAL_PROGRESS_RUNS);
  expect(item(last).comparison?.previous.id).toBe(next.id);
  expect(progress().runs.some(run => run.taskId === first.taskId)).toBe(false);
});

test('the separate active list follows the admitted goal beyond ten runs and through pause, end and stop', async () => {
  const other = makePlan('other');
  const related = makePlan('related');
  goal = app.goals.link(goal.goalId, goal.revision, related.id, true);
  const earlier = app.workspace.runRoutineNow(owner, routine.id, 'long-running');
  const unrelated = app.workspace.runRoutineNow(owner, other.id, 'not-my-goal');
  for (let i = 0; i <= GOAL_PROGRESS_RUNS; i++) deliver(`newer-${i}`, related);
  const recent = app.workspace.runRoutineNow(owner, related.id, 'current');
  expect(progress().runs.map(run => run.taskId)).not.toContain(earlier.taskId);
  const active = () => progress().activeRuns ?? [];
  expect(active().map(run => run.taskId)).toEqual([recent.taskId, earlier.taskId]);
  expect(JSON.stringify(active())).not.toMatch(/整理上线计划|正文仅在打开后读取/u);
  goal = app.goals.act(goal.goalId, goal.revision, 'pause');
  expect(active()).toHaveLength(2);
  app.tasks.requestCancel(recent.taskId);
  expect(active()[0]).toMatchObject({ taskId: recent.taskId, status: 'stopping' });
  expect(progress().runs[0].cancellationPending).toBe(true);
  await app.cancelTask(recent.taskId);
  expect(active().map(run => run.taskId)).toEqual([earlier.taskId]);
  goal = app.goals.act(goal.goalId, goal.revision, 'end');
  expect(active()[0]).toMatchObject({ taskId: earlier.taskId, routine: { id: routine.id }, live: false });
  await app.cancelTask(earlier.taskId);
  expect(active()).toEqual([]);
  expect(app.tasks.get(unrelated.taskId).status).toMatch(/queued|running/u);
  expect(app.tasks.get(earlier.taskId).status).toBe('cancelled');
  await app.cancelTask(unrelated.taskId);
});

test('finishing before a delayed stop preserves both the saved delivery and the next due time', async () => {
  const completed = deliver('on-time');
  await app.cancelTask(completed.taskId);
  expect(progress().activeRuns ?? []).toEqual([]);
  expect(item(completed)).toMatchObject({ status: 'succeeded', deliverable: { id: completed.id } });
  expect(app.workspace.details(owner).routines[0].nextRunAt).toBe(routine.nextRunAt);
});

test('inconsistent task or assistant identities, recalled sources and removed results cannot supply a comparison', () => {
  const first = deliver('source');
  const next = deliver('current');
  const invalid = [
    { ...first, groupId: 'private-group' }, { ...first, botId: 'another' }, { ...first, taskId: next.taskId },
    { ...first, excluded: true }, { ...first, id: 'wrong-result' },
  ];
  for (const value of invalid) {
    app.store.put('deliverable', first.id, value);
    expect(item(first).deliverable).toBeUndefined();
    expect(item(next).comparison).toBeUndefined();
  }
  app.store.put('deliverable', first.id, first);
  app.tasks.patch(first.taskId, { messageRecalledAt: new Date().toISOString() });
  expect(item(next).comparison).toBeUndefined();
});
