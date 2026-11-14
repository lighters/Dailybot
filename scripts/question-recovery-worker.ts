/**
 * SIGKILL drill for question cards. `ask` lets a live (fake) model call ask_user and stops right after the card and
 * the task's marker are saved, before Pi stores the tool result, until the parent kills the process. `recover`
 * reopens the same data dir: Pi replays the tool, which must land on the same card, and the turn finishes.
 */
import { join } from 'node:path';
import type { Context } from '@earendil-works/pi-ai';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication } from '../src/app/bootstrap.js';
import type { BotDefinition } from '../src/contracts/domain.js';
import type { UserQuestion } from '../src/contracts/questions.js';

const [mode, dir, taskId] = process.argv.slice(2);
if (mode !== 'ask' && mode !== 'recover') throw new Error('Expected ask or recover mode');
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const handle = fauxProvider({
  provider: 'fake-drill',
  models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
});
const ASK = {
  title: '准备议程前需要确认',
  questions: [{ id: 'date', prompt: '周会是哪一天？', kind: 'choice', options: ['周一', '周三'] }],
};
let toolResult = '';
if (mode === 'ask') {
  handle.appendResponses([fauxAssistantMessage(fauxToolCall('ask_user', ASK, { id: 'drill-ask' }), { stopReason: 'toolUse' })]);
} else {
  handle.appendResponses([
    async (context: Context) => {
      const last = context.messages.at(-1);
      if (last?.role === 'toolResult') toolResult = last.content.map(p => (p.type === 'text' ? p.text : '')).join('');
      return fauxAssistantMessage(fauxText('请在卡片里回答。'));
    },
  ]);
}

const app = await openApplication({
  dataDir: join(dir, 'app'),
  delayMs: 1,
  testSimulation: true,
  testProviders: [handle.provider],
});
if (mode === 'ask') {
  const ask = app.questions.ask.bind(app.questions);
  app.questions.ask = (id, input) => {
    const result = ask(id, input);
    process.send?.({ event: 'boundary', taskId: id });
    // Freeze before Pi saves the tool result, so the kill lands exactly on this boundary.
    process.kill(process.pid, 'SIGSTOP');
    return result;
  };
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  app.tasks.send(main.botId, '帮我准备周会议程', 'drill-question');
  setInterval(() => {}, 1000);
} else {
  await app.waitForTask(taskId, 15_000);
  const task = app.tasks.get(taskId);
  const cards = app.store.list<UserQuestion>('user-question');
  process.send?.({ event: 'recovered', task, cards, toolResult });
  await app.close();
  process.exit(0);
}
