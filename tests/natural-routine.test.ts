import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach,beforeEach,expect,test } from 'vitest';
import {openApplication,type Application} from '../src/app/bootstrap.js';
let app:Application;let dir:string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-natural-routine-'));
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
});
afterEach(async()=>{await app.close();await rm(dir,{recursive:true,force:true});});
async function chat(botId:string,prompt:string){const t=app.tasks.send(botId,prompt,crypto.randomUUID());await app.waitForTask(t.taskId);return app.tasks.get(t.taskId);}
test('chat creates, lists, pauses, resumes, modifies and soft deletes an actual routine',async()=>{
 const bot=app.bots.create({name:'会务'},'a').bot;
 const created=await chat(bot.botId,'每天上午9点帮我准备会议');expect(created.status).toBe('succeeded');expect(created.routineResult?.action).toBe('create');
 const id=created.routineResult!.routineId!;expect(app.workspace.details(bot.botId).routines[0].schedule).toEqual({kind:'calendar',timeZone:'Asia/Shanghai',weekdays:[0,1,2,3,4,5,6],times:['09:00']});
 const listed=await chat(bot.botId,'列出我的例行任务');expect(listed.routineResult?.action).toBe('list');
 expect((await chat(bot.botId,'暂停定时工作计划')).status).toBe('succeeded');expect(app.workspace.details(bot.botId).routines[0].paused).toBe(true);
 expect((await chat(bot.botId,'恢复定时工作计划')).status).toBe('succeeded');
 expect((await chat(bot.botId,'把定时工作计划改到每个工作日10:26和16:26')).status).toBe('succeeded');expect(app.workspace.details(bot.botId).routines[0].schedule).toEqual({kind:'calendar',timeZone:'Asia/Shanghai',weekdays:[1,2,3,4,5],times:['10:26','16:26']});
 await app.close();
 app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
 expect(app.workspace.details(bot.botId).routines[0].id).toBe(id);
 expect((await chat(bot.botId,'删除定时工作计划')).status).toBe('succeeded');expect(app.workspace.details(bot.botId).routines).toHaveLength(0);
});
test('missing time asks a question without mutation, discussion and scheduled origins cannot create plans',async()=>{
 const main=app.bots.list().find(b=>b.isMain)!;
 const missing=await chat(main.botId,'创建一个定时计划，帮我整理会议');expect(missing.status).toBe('succeeded');expect(missing.response).toContain('补充执行时间');
 await chat(main.botId,'如何创建一个定时计划？');expect(app.workspace.details(main.botId).routines).toHaveLength(0);
 const scheduled=app.tasks.send(main.botId,'每天上午9点帮我准备会议','scheduled', { origin: 'routine' });await app.waitForTask(scheduled.taskId);
 expect(app.workspace.details(main.botId).routines).toHaveLength(0);expect(app.tasks.get(scheduled.taskId).routineResult).toBeUndefined();
});
test('committed routine receipt remains available when reply request exceeds task budget',async()=>{
 await app.models.updateBudget({dailyLiveRequests:100,perTaskRequests:1});const bot=app.bots.list()[0];
 const task=await chat(bot.botId,'每天上午9点帮我准备会议');expect(task.status).toBe('failed');expect(task.routineResult?.routineId).toBeTruthy();expect(task.phase).toContain('计划操作已保存');expect(task.error).toBe('模型调用预算已用完');
 const original=task.routineResult!.routineId;expect(app.workspace.details(bot.botId).routines).toHaveLength(1);
 await app.close();
 app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
 expect(app.tasks.get(task.taskId).routineResult?.routineId).toBe(original);
 expect(app.metrics().modelRequests).toBe(1);
});
