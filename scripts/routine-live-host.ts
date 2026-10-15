/** Explicit local live recovery drill host; never used by ordinary server startup. */
import {resolve} from 'node:path';
import {openApplication} from '../src/app/bootstrap.js';
import {createHttpServer} from '../src/api/routes.js';
import {configureNetwork} from '../src/models/network.js';
import type {TestHooks} from '../src/runtime/pi-adapter.js';
const [live,stage,botId]=process.argv.slice(2);
if(live!=='--live'||!botId||!['afterRoutineAdmission','afterConversation','beforeProjection','afterModelResponseHeaders'].includes(stage))throw Error('Explicit --live, valid stage and drill Bot ID required');
configureNetwork();
const hooks:TestHooks={};let stopped=false;
const stop=(taskId:string)=>{
 const task=app.tasks.get(taskId);
 if(stopped||task.botId!==botId||task.origin!=='routine')return false;
 stopped=true;console.log(JSON.stringify({event:'recovery-boundary',stage,pid:process.pid,taskId,conversationId:task.conversationId,liveCalls:app.metrics().liveRequests}));
 process.kill(process.pid,'SIGSTOP'); return true;
};
if(stage==='afterRoutineAdmission')hooks.afterRoutineAdmission=stop;
else { const barrier=async(taskId:string)=>{if(!stop(taskId))return;await new Promise(()=>{});}; if(stage==='afterConversation')hooks.afterConversation=barrier;else if(stage==='afterModelResponseHeaders')hooks.afterModelResponseHeaders=barrier;else hooks.beforeProjection=barrier; }
const dataDir=resolve(process.env.DAILYBOT_DATA_DIR??'.dailybot');
const app=await openApplication({dataDir,testHooks:hooks});
const host=process.env.DAILYBOT_BIND_HOST??'127.0.0.1';
const allowedHosts=process.env.DAILYBOT_ALLOWED_HOSTS?.split(',');
const server=await createHttpServer(app,{dataDir,bindHost:host,allowedHosts});
await server.listen({host,port:Number(process.env.DAILYBOT_PORT??4317)});
console.log(JSON.stringify({event:'drill-host-ready',pid:process.pid,stage}));
let closing=false;const close=async()=>{if(closing)return;closing=true;await server.close();await app.close();};
process.on('SIGINT',()=>void close());process.on('SIGTERM',()=>void close());
