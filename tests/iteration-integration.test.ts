import {afterEach,expect,test} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {openApplication,type Application} from '../src/app/bootstrap.js';import {createHttpServer} from '../src/api/routes.js';import {delegationIntent,namedDelegation} from '../src/bots/delegation-intent.js';
import {chatArtifact} from '../src/artifacts/chat-artifact.js';
let dir:string,app:Application;afterEach(async()=>{await app?.close();if(dir)await rm(dir,{recursive:true,force:true});});
async function setup(maxRequests = 12) {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-iteration-'));
  app = await openApplication({ dataDir: dir, delayMs: 10, maxRequests, testSimulation: true });
  return app.bots.list().find(b => b.isMain)!;
}
test('main chat hands frozen input to one existing Bot; exposes progress and downloadable versioned output',async()=>{
 const main=await setup(),bot=app.bots.create({name:'迭代会议助手',purpose:'会议整理'},'specialist').bot;
 const note=app.library.import(main.botId,{requestId:'input',fileName:'meeting.md',content:'李明负责测试，截止10月16日。'});
 const parent=app.tasks.send(main.botId,'让「迭代会议助手」负责：根据资料整理待办','handoff');
 app.library.update(main.botId,note.id,1,{title:'新的纪要',content:'王红负责审查。'});
 await app.waitForTask(parent.taskId);
 const saved=app.tasks.get(parent.taskId);expect(saved.status).toBe('succeeded');expect(saved.delegations?.[0]?.botId).toBe(bot.botId);
 const child=app.tasks.get(saved.delegations![0].childTaskId);
 expect(child.status).toBe('succeeded');expect(child.history).toEqual([]);
 expect(child.libraryContext).toMatchObject([{revision:1,content:'李明负责测试，截止10月16日。'}]);
 expect(child.parentTaskId).toBe(parent.taskId);
 expect(app.metrics().modelRequests).toBe(3);
 const server=await createHttpServer(app);try{
  const chat=(await server.inject(`/api/bots/${main.botId}/chat`)).json();expect(chat.delegatedTasks.map((t:any)=>t.taskId)).toEqual([child.taskId]);
  const record = await server.inject(`/api/tasks/${child.taskId}/record`);
  expect(record.statusCode).toBe(200);
  expect(record.headers['content-disposition']).toMatch(/attachment/);
  expect(record.body).toContain('版本：1');
  expect(record.body).toContain('李明');
  expect(record.body).not.toContain('王红');
  expect(record.body).toContain('模拟 Provider');
  const download = await server.inject(`/api/tasks/${child.taskId}/artifact`);
  expect(download.statusCode).toBe(200);
  const reply = `${app.tasks.get(child.taskId).response!.trimEnd()}\n`;
  expect(download.body).toBe(`> 模拟 Provider：未进行真实专业分析\n\n${reply}`);
  expect(download.body).not.toContain('任务ID');
 }finally{await server.close();}
});
test('parent and specialist share one ceiling, and the specialist leaves the last request for the summary',async()=>{
 const main=await setup(3);
 app.bots.create({name:'预算助手',purpose:'预算'},'bot');
 const parent=app.tasks.send(main.botId,'让「预算助手」负责：整理工作','request');
 await app.waitForTask(parent.taskId);
 const saved=app.tasks.get(parent.taskId);
 expect(saved.status).toBe('succeeded');
 expect(app.metrics().modelRequests).toBe(3);
 expect(app.tasks.get(saved.delegations![0].childTaskId).status).toBe('succeeded');
});
test('with too little shared budget left the handoff is refused and the main assistant still replies',async()=>{
 const main=await setup(2);
 app.bots.create({name:'预算助手',purpose:'预算'},'bot');
 const parent=app.tasks.send(main.botId,'让「预算助手」负责：整理工作','request-low');
 await app.waitForTask(parent.taskId);
 expect(app.tasks.get(parent.taskId).status).toBe('succeeded');
 expect(app.tasks.children(parent.taskId)).toEqual([]);
 expect(app.metrics().modelRequests).toBe(2);
});
test('artifact rejects missing or unfinished replies without generating content',async()=>{
 const main=await setup();const task=app.tasks.send(main.botId,'工作','input');expect(()=>chatArtifact(task)).toThrow(/完整结果/);
});
test('library HTTP scope, revision conflicts and content snapshots are enforced',async()=>{
 const main=await setup(),other=app.bots.create({name:'另一个',purpose:'隔离'},'other').bot,server=await createHttpServer(app);
 try{const inserted=await server.inject({method:'POST',url:`/api/bots/${main.botId}/library/import`,payload:{requestId:'import',fileName:'source.txt',content:'原始资料\n'}});expect(inserted.statusCode).toBe(201);const note=inserted.json();
 expect((await server.inject(`/api/bots/${other.botId}/library/${note.id}/download`)).statusCode).toBe(404);
 const edit={expectedRevision:1,patch:{title:'更新',content:'第二版'}};expect((await server.inject({method:'PATCH',url:`/api/bots/${main.botId}/library/${note.id}`,payload:edit})).statusCode).toBe(200);expect((await server.inject({method:'PATCH',url:`/api/bots/${main.botId}/library/${note.id}`,payload:edit})).statusCode).toBe(409);
 }finally{await server.close();}
});

test('delegation can carry negative output constraints without losing the explicit handoff',()=>{
 const delegationContext=[{botId:'bot',name:'小研',purpose:'研究',profileVersion:1}];
 expect(delegationIntent('让小研整理资料，不要编造负责人')).toBe(true);
 expect(namedDelegation({prompt:'让小研根据资料整理待办',delegationContext}))
  .toMatchObject({targets:[{candidate:{botId:'bot'},objective:'根据资料整理待办'}]});
 expect(delegationIntent('不要让小研整理资料')).toBe(false);
});

test('quoted explicit target supports question objectives and Bot names containing operation keywords',()=>{
 const delegationContext=[{botId:'bot',name:'取消恢复助手',purpose:'恢复',profileVersion:1}];
 expect(namedDelegation({prompt:'让「取消恢复助手」负责：分析如果暂停推广会怎样？',delegationContext})).toMatchObject({targets:[{candidate:{botId:'bot'}}]});
 expect(delegationIntent('让小研整理这次资料，但不要真的委派')).toBe(false);
});
test('multiline handoff goals preserve their constraints and questions',()=>{
 const delegationContext=[{botId:'bot',name:'小研',purpose:'研究',profileVersion:1}];
 for(const objective of ['整理资料\n不要编造负责人','分析以下问题：\n如果暂停推广会怎样？']){
  const prompt=`让「小研」负责：${objective}`;
  expect(delegationIntent(prompt)).toBe(true);
  expect(namedDelegation({prompt,delegationContext})).toMatchObject({targets:[{candidate:{botId:'bot'},objective}]});
 }
});
test('specialist objective is bound to the actual current user request, not model-added history',async()=>{
 const main=await setup(),bot=app.bots.create({name:'边界助手',purpose:'资料'},'scope').bot;
 const parent=app.tasks.send(main.botId,'让「边界助手」负责：整理本次资料','scope-parent');
 const child=app.handoffs.admit(parent.taskId,{botId:bot.botId,objective:'模型试图添加整段私有历史或改成别的任务'});
 expect(child.prompt).toBe('整理本次资料');expect(child.history).toEqual([]);
 const userMessage=app.tasks.chat(bot.botId).find(message=>message.taskId===child.taskId&&message.role==='user');
 expect(userMessage?.content).toBe('整理本次资料');
 const followup=app.tasks.send(bot.botId,'继续检查','scope-followup');
 expect(followup.history).not.toContainEqual({role:'user',content:'模型试图添加整段私有历史或改成别的任务'});
});
