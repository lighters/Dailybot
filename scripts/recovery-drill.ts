import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { WORKER_MESSAGE_TIMEOUT_MS } from './worker-deadline.js';

function worker(mode: string, dir: string, stage: string) {
  return fork(fileURLToPath(new URL('./recovery-worker.ts', import.meta.url)), [mode, dir, stage], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
}
async function message(child: ReturnType<typeof worker>, event: string): Promise<any> {
  return new Promise((resolve, reject) => {
    let stderr = ''; let received = false; child.stderr?.on('data', d => { stderr += d; });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Recovery worker timeout: ${stderr}`));
    }, WORKER_MESSAGE_TIMEOUT_MS);
    child.on('message', (m: any) => { if (m.event === event) { received = true; clearTimeout(timer); resolve(m); } });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('exit', code => { clearTimeout(timer); if (!received) reject(new Error(`Recovery worker exited ${code} before ${event}: ${stderr}`)); });
  });
}
async function stopped(child: ReturnType<typeof worker>) { if (child.exitCode !== null || child.signalCode !== null) return; await new Promise<void>(resolve => child.once('exit', () => resolve())); }

export async function recoveryDrill(stages = ['afterConversation', 'afterAdmission', 'onToolStart', 'beforeProjection']) {
  const evidence = [];
  for (const stage of stages) {
    const dir = await mkdtemp(join(tmpdir(), 'dailybot-drill-'));
    try {
      const seed = worker('seed', dir, stage); const boundary = await message(seed, 'boundary');
      seed.kill('SIGKILL'); await stopped(seed);
      const recover = worker('recover', dir, stage); const result = await message(recover, 'recovered'); await stopped(recover);
      assert.equal(result.task.taskId, boundary.taskId);
      assert.equal(result.task.status, 'succeeded'); assert.equal(result.mappings, stage==='afterHandoffAdmitted'?2:1); assert.equal(result.replies, 1);
      assert.equal(result.metrics.modelRequests, stage==='afterHandoffAdmitted'?3:2, 'tool-phase recovery must not repeat committed model calls');
      if(stage==='afterHandoffAdmitted'){
        assert.equal(result.children.length,1);
        assert.equal(result.children[0].taskId,result.task.delegations[0].childTaskId);
        assert.equal(result.children[0].status,'succeeded');assert.deepEqual(result.childReplies,[1]);
      }
      if (stage === 'afterBotCreated') { assert.equal(result.createdBots, 1); assert.ok(result.task.createdBotId); }
      if (stage === 'afterRoutineChanged') { assert.equal(result.routines.length,1); assert.equal(result.routines[0].id,result.task.routineResult.routineId); }
      const again = worker('recover', dir, stage); const repeated = await message(again, 'recovered'); await stopped(again);
      assert.equal(repeated.metrics.modelRequests, result.metrics.modelRequests); assert.equal(repeated.task.conversationId, result.task.conversationId);
      if (stage === 'afterBotCreated') assert.equal(repeated.createdBots, 1);
      if (stage === 'afterRoutineChanged') { assert.equal(repeated.routines.length,1); assert.equal(repeated.routines[0].id,result.routines[0].id); }
      if(stage==='afterHandoffAdmitted'){assert.equal(repeated.children.length,1);assert.equal(repeated.children[0].taskId,result.children[0].taskId);assert.equal(repeated.children[0].conversationId,result.children[0].conversationId);assert.deepEqual(repeated.childReplies,[1]);}
      evidence.push({ stage, signal: 'SIGKILL', taskId: result.task.taskId, conversationId: result.task.conversationId, modelRequests: result.metrics.modelRequests, replies: result.replies, status: 'passed' });
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
  return evidence;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(JSON.stringify(await recoveryDrill(), null, 2));
