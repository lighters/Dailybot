import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { BotDefinition } from '../src/contracts/domain.js';

// Issue #4 (client feedback): before a model is connected, replies read like a developer's test log. A first-time
// user should see that this is not a real result, what was asked, and the one step that makes it real.
let dir: string;
let app: Application | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-simulated-'));
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

test('a simulated reply says it is not real, repeats the request and names how to connect a model', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  const first = app.tasks.send(main.botId, '帮我整理今天的会议纪要', 'sim-1');
  await app.waitForTask(first.taskId, 10_000);
  const reply = app.tasks.get(first.taskId).response ?? '';
  expect(reply).toContain('模拟回复');
  expect(reply).toContain('不是真实结果');
  expect(reply).toContain('帮我整理今天的会议纪要');
  expect(reply).toContain('账户菜单 → 模型');
  for (const devText of ['已跑通任务接收', '持久化', '真实分析和工具执行将在后续接入', '本 Bot 上一条用户消息', '我的职责']) {
    expect(reply).not.toContain(devText);
  }
});
