import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';

// R2-05: a skill keeps its earlier versions; restoring one saves it as a new version and never rewrites a frozen task.
let dir: string;
let app: Application | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-skill-versions-'));
  app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
  const skill = app.skills.create({ name: '项目晨报', whenToUse: '出晨报时', body: '1. 列变化', requestId: 'c1' });
  return { app, skill };
}

test('每次保存留下一个版本；恢复旧版本生成新版本，已提交任务的快照不变', async () => {
  const { app, skill } = await setup();
  const v2 = app.skills.update(skill.skillId, { name: '项目晨报', whenToUse: '出晨报时', body: '1. 列变化\n2. 风险单列' }, 1);
  const bot = app.bots.create({ name: '晨报助手', purpose: '出晨报' }, 'bot').bot;
  app.skills.setForBot(bot.botId, [skill.skillId], 0);
  const task = app.tasks.send(bot.botId, '出今天的晨报', 't1');
  expect(task.skillSnapshot?.[0]).toMatchObject({ revision: 2, body: '1. 列变化\n2. 风险单列' });

  expect(app.skills.revisions(skill.skillId).map(r => [r.revision, r.body])).toEqual([
    [2, '1. 列变化\n2. 风险单列'],
    [1, '1. 列变化'],
  ]);
  const restored = app.skills.restore(skill.skillId, 1, v2.revision);
  expect(restored).toMatchObject({ revision: 3, body: '1. 列变化' });
  expect(app.skills.revisions(skill.skillId).map(r => r.revision)).toEqual([3, 2, 1]);
  expect(app.tasks.get(task.taskId).skillSnapshot?.[0]).toMatchObject({ revision: 2, body: '1. 列变化\n2. 风险单列' });
  expect(() => app.skills.restore(skill.skillId, 1, 2)).toThrow('技能已被修改');
  expect(() => app.skills.restore(skill.skillId, 9, 3)).toThrow('这个版本不存在');
});

test('升级前保存的技能第一次修改时，把修改前的内容也记为一个版本', async () => {
  const { app, skill } = await setup();
  // A skill saved before versions were kept has no version record at all.
  app.store.remove('skill-rev', `${skill.skillId}:1`);
  expect(app.skills.revisions(skill.skillId)).toEqual([]);
  app.skills.update(skill.skillId, { name: '项目晨报', whenToUse: '出晨报时', body: '新的做法' }, 1);
  expect(app.skills.revisions(skill.skillId).map(r => [r.revision, r.body])).toEqual([[2, '新的做法'], [1, '1. 列变化']]);
});

test('接口：列出版本、恢复版本', async () => {
  const { app, skill } = await setup();
  app.skills.update(skill.skillId, { name: '项目晨报', whenToUse: '出晨报时', body: '第二版' }, 1);
  const server = await createHttpServer(app);
  try {
    const listed = await server.inject({ method: 'GET', url: `/api/skills/${skill.skillId}/revisions` });
    expect(listed.json().revisions.map((r: { revision: number }) => r.revision)).toEqual([2, 1]);
    const restored = await server.inject({
      method: 'POST', url: `/api/skills/${skill.skillId}/restore`, payload: { revision: 1, expectedRevision: 2 },
    });
    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toMatchObject({ revision: 3, body: '1. 列变化' });
  } finally {
    await server.close();
  }
});

test('恢复时名字已被别的技能占用或技能已归档：拒绝并写明原因', async () => {
  const { app, skill } = await setup();
  app.skills.update(skill.skillId, { name: '周报', whenToUse: '出晨报时', body: '改名后' }, 1);
  app.skills.create({ name: '项目晨报', whenToUse: '别的', body: '另一个', requestId: 'c2' });
  expect(() => app.skills.restore(skill.skillId, 1, 2)).toThrow('已有同名技能');
  app.skills.archive(skill.skillId, 2);
  expect(() => app.skills.revisions(skill.skillId)).toThrow('技能不存在');
  expect(() => app.skills.restore(skill.skillId, 1, 3)).toThrow('技能不存在');
});

test('按 id 前缀读版本走主键，不扫整类记录', async () => {
  const { app } = await setup();
  const plan = app.store.db
    .prepare('EXPLAIN QUERY PLAN SELECT data FROM records WHERE kind=? AND id >= ? AND id < ? ORDER BY id')
    .all('skill-rev', 'a:', 'a:\uffff') as { detail: string }[];
  expect(plan.map(row => row.detail).join(' ')).toMatch(/USING (?:INDEX|PRIMARY KEY|COVERING INDEX)/u);
});

test('技能可以设为“交办时也可用”：专业助手被交办时只带上这类技能，并能读取', async () => {
  const { app, skill } = await setup();
  const handoffSkill = app.skills.create({
    name: '纪要写法', whenToUse: '整理会议纪要时', body: '1. 决策\n2. 待办', forHandoffs: true, requestId: 'c-handoff',
  });
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理纪要' }, 'meeting').bot;
  app.skills.setForBot(meeting.botId, [skill.skillId, handoffSkill.skillId], 0);
  const lead = app.bots.list().find(bot => bot.isMain)!;
  const parent = app.tasks.send(lead.botId, '让会议助手整理今天的会议纪要', 'handoff-skill');
  const child = app.handoffs.admit(parent.taskId, { botId: meeting.botId, objective: '整理今天的会议纪要' });
  expect(child.skillSnapshot?.map(item => item.name)).toEqual(['纪要写法']);
  const { visibleToolNames } = await import('../src/tools/registry.js');
  expect(visibleToolNames(child, { live: true, searchAvailable: false }, ['use_skill']).has('use_skill')).toBe(true);
  const { buildConversationInstructions } = await import('../src/runtime/instructions.js');
  const text = buildConversationInstructions({
    live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, task: child, toolNames: ['use_skill'],
  });
  expect(text).toContain('纪要写法（skillId:');
  expect(app.skills.update(handoffSkill.skillId, {
    name: '纪要写法', whenToUse: '整理会议纪要时', body: '新的做法', forHandoffs: false,
  }, 1).forHandoffs).toBeUndefined();
});

test('修改技能时没带“交办时也可用”（旧版页面或接口调用），保留原来的设置；明确取消才去掉', async () => {
  const { app } = await setup();
  const skill = app.skills.create({
    name: '纪要写法', whenToUse: '整理会议纪要时', body: '1. 决策', forHandoffs: true, requestId: 'c-keep',
  });
  const edited = app.skills.update(skill.skillId, { name: '纪要写法', whenToUse: '整理会议纪要时', body: '1. 决策\n2. 待办' }, 1);
  expect(edited.forHandoffs).toBe(true);
  expect(app.skills.update(skill.skillId, { ...edited, forHandoffs: false }, 2).forHandoffs).toBeUndefined();
});
