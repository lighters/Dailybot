import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { getCurrentTools } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { expect, test } from 'vitest';
import { openApplication } from '../src/app/bootstrap.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';
import { repositoryPair } from './fixtures/repository-pair.js';

async function killAfterDiscovery(dir: string, mode: string): Promise<string> {
  const worker = fork(new URL('./fixtures/app-tools-worker.ts', import.meta.url), [dir, mode], {
    execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let stderr = '';
  worker.stderr?.on('data', data => { stderr = (stderr + data).slice(-2048); });
  const exited = once(worker, 'exit');
  try {
    const message = await Promise.race([
      once(worker, 'message', { signal: AbortSignal.timeout(WORKER_MESSAGE_TIMEOUT_MS) }),
      exited.then(() => { throw new Error('Worker exited before loading tools: ' + stderr); }),
    ]);
    return message[0].taskId;
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL');
    await exited;
  }
}

test.each(['keep', 'revoke'])('restart after discovery restores tools and checks current grants (%s)', async mode => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-load-reads-'));
  try {
    const taskId = await killAfterDiscovery(dir, mode);
    const reads: string[] = [];
    const model = fauxProvider({
      provider: 'reload-reads',
      models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
    });
    const turns: string[][] = [];
    let result = '';
    model.appendResponses([
      ({ messages }) => {
        turns.push(getCurrentTools(messages).map(tool => tool.name));
        return fauxAssistantMessage(fauxToolCall('gitee_list_issues', { repo: 'acme/widgets' }, { id: 'read' }),
          { stopReason: 'toolUse' });
      },
      ({ messages }) => {
        result = JSON.stringify(messages.at(-1));
        return fauxAssistantMessage('核对完成');
      },
    ]);
    const app = await openApplication({ dataDir: dir, delayMs: 1, testProviders: [model.provider], connectorFetch: repositoryPair(reads) });
    try {
      const task = await app.waitForTask(taskId);
      expect(task.status, task.error).toBe('succeeded');
      expect(turns).toHaveLength(1);
      expect(turns[0]).toContain('gitee_list_issues');
      expect(turns[0]).not.toContain('github_list_issues');
      expect(reads).toEqual(mode === 'keep' ? ['/repos/acme/widgets/issues'] : []);
      expect(result).toContain(mode === 'keep' ? '修复日期' : '没有授权');
      expect(app.tasks.chat(task.botId).filter(m => m.role === 'assistant')).toHaveLength(1);
    } finally {
      await app.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
