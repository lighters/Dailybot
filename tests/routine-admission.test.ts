import {expect,test} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {ProductStore} from '../src/storage/product-store.js';import {BotService} from '../src/bots/service.js';import {TaskService} from '../src/tasks/service.js';import {WorkspaceService} from '../src/bots/workspace.js';
test('scheduled task, occurrence metadata and cursor commit together; admission rollback preserves due time',()=>{
 const dir=mkdtempSync(join(tmpdir(),'dailybot-atomic-')),store=new ProductStore(join(dir,'product.sqlite')),bots=new BotService(store),tasks=new TaskService(store,bots,12,0),workspace=new WorkspaceService(store,tasks,bots);
 workspace.close();
 try {
  const bot=bots.create({name:'自动事务验收',purpose:'测试'},'bot').bot;
  const at=new Date(Date.now()+60000).toISOString();const routine=workspace.createRoutine(bot.botId,{name:'测试计划',prompt:'整理纪要',schedule:{kind:'once',at},requestId:'routine'});
  // Force failure at the cursor write, after task/outbox writes but before COMMIT.
  const original=store.put.bind(store);let fail=true;
  store.put=(kind,id,value)=>{if(kind==='bot-routine'&&fail){fail=false;throw Error('injected cursor write failure');}original(kind,id,value);};
  workspace.tick(Date.parse(at)+1);
  expect(tasks.list()).toHaveLength(0);expect(store.chat(bot.botId).filter(m=>m.taskId)).toHaveLength(0);
  // The handled admission failure pauses the still-due plan; restoring it is explicit.
  const saved=store.get<any>('bot-routine',routine.id);expect(saved.nextRunAt).toBe(at);expect(saved.lastTaskId).toBeUndefined();
  store.put('bot-routine',routine.id,{...saved,paused:false});
  workspace.tick(Date.parse(at)+1);workspace.tick(Date.parse(at)+1);
  const task=tasks.list()[0];expect(tasks.list()).toHaveLength(1);expect(task.origin).toBe('routine');
  expect(task.routineExecution).toEqual({routineId:routine.id,routineName:routine.name,scheduledAt:at,revision:saved.revision,
    promptUpdatedAt:routine.promptUpdatedAt});
  expect(store.get<any>('bot-routine',routine.id)).toMatchObject({lastTaskId:task.taskId,paused:true});
  expect(store.db.prepare('SELECT count(*) n FROM outbox').get()).toEqual({n:1});
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
