import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Context } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { LISTED_CANDIDATES_MAX, namedDelegation } from '../src/bots/delegation-intent.js';
import { buildConversationInstructions } from '../src/runtime/instructions.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { TaskRecord } from '../src/contracts/domain.js';

// D1 (real acceptance 2026-10-24): "让会议助手整理…" must reach the assistant named 「会议」.
type Candidate = NonNullable<TaskRecord['delegationContext']>[number];
function candidates(...names: string[]): Candidate[] {
  return names.map((name, index) => ({ botId: `bot-${index}`, name, purpose: `负责${name}`, profileVersion: 1 }));
}
function parse(prompt: string, delegationContext: Candidate[]) {
  return namedDelegation({ prompt, delegationContext });
}
function targets(prompt: string, delegationContext: Candidate[]): [string, string][] {
  const selected = parse(prompt, delegationContext);
  if (!selected || 'question' in selected) throw new Error(`expected targets, got ${JSON.stringify(selected)}`);
  return selected.targets.map(target => [target.candidate.name, target.objective]);
}

test('名字后紧跟“助手”“Bot”“机器人”时仍然交给这个助手', () => {
  const bots = candidates('会议', '研究', '闲聊');
  expect(targets('让会议助手整理这段纪要的行动项，再请研究助手列出其中的风险：第一，预算超支', bots)).toEqual([
    ['会议', '整理这段纪要的行动项'],
    ['研究', '列出其中的风险：第一，预算超支'],
  ]);
  expect(targets('让研究Bot列出风险', bots)).toEqual([['研究', '列出风险']]);
  expect(targets('让研究bot列出风险', bots)).toEqual([['研究', '列出风险']]);
  expect(targets('让研究机器人列出风险', bots)).toEqual([['研究', '列出风险']]);
  expect(targets('让「研究」助手列出风险', bots)).toEqual([['研究', '列出风险']]);
  expect(targets('请会议助手负责整理纪要', bots)).toEqual([['会议', '整理纪要']]);
  // The suffix alone is not a name: the words after it must still read as work.
  expect(parse('让会议助手的负责人整理纪要', bots)).toHaveProperty('question');
  expect(parse('让会议助手', bots)).toHaveProperty('question');
});

test('最长的名字优先，名字本身以“助手”结尾时不再接受第二个后缀，同名仍然先问', () => {
  const both = candidates('会议', '会议助手', '研究');
  expect(targets('让会议助手整理纪要', both)).toEqual([['会议助手', '整理纪要']]);
  expect(targets('让会议整理纪要', both)).toEqual([['会议', '整理纪要']]);
  expect(parse('让会议助手助手整理纪要', both)).toHaveProperty('question');
  // 「会」 is not a prefix match of “会议助手”: the suffix has to follow the whole name.
  const short = candidates('会', '研究');
  expect(parse('让会议助手整理纪要', short)).toEqual({ question: expect.stringContaining('没有找到') });
  const twins = [...candidates('研究'), { botId: 'bot-twin', name: '研究', purpose: '另一个', profileVersion: 1 }];
  expect(parse('让研究助手列出风险', twins)).toEqual({ question: expect.stringContaining('同名') });
});

test('没有点到现有助手时，拒绝原因列出可交办的名字', () => {
  const bots = candidates('会议', '研究', '闲聊');
  expect(parse('让财务助手算一下预算', bots)).toEqual({
    question: '没有找到叫「财务助手」的助手；现有助手：会议、研究、闲聊。请用它们的名字再说一次。',
  });
  expect(parse('让小财整理预算', bots)).toEqual({
    question: '没有找到叫「小财」的助手；现有助手：会议、研究、闲聊。请用它们的名字再说一次。',
  });
  expect(parse('让会议整理纪要，再让财务核对预算', bots)).toEqual({ question: expect.stringContaining('「财务」') });
  // The opening quote is not part of the name the user meant.
  expect(parse('让「财务」算预算', bots)).toEqual({ question: expect.stringContaining('叫「财务」的助手') });
  const many = candidates('甲', '乙', '丙', '丁', '戊', '己', '庚');
  expect(many.length).toBeGreaterThan(LISTED_CANDIDATES_MAX);
  expect(parse('让财务助手算预算', many)).toEqual({
    question: `没有找到叫「财务助手」的助手；现有助手：${many.slice(0, LISTED_CANDIDATES_MAX).map(bot => bot.name).join('、')}`
      + ` 等 ${many.length} 个。请用它们的名字再说一次。`,
  });
  expect(parse('让财务助手算预算', [])).toEqual({ question: '现在没有可以交办的助手，请先创建一个专业助手。' });
});

// Review #79: the one-character verbs (说/查/看/拟…) cut a name that merely contains one ("小说家" read as 「小」).
test('名字第二个字是单字动词时，拒绝原因引用完整的名字', () => {
  const bots = candidates('会议', '研究');
  const head = (prompt: string) => {
    const selected = parse(prompt, bots);
    if (!selected || !('question' in selected)) throw new Error(`expected a question, got ${JSON.stringify(selected)}`);
    return /叫「(.*?)」的助手/u.exec(selected.question)?.[1];
  };
  expect(head('让小说家写诗')).toBe('小说家');
  expect(head('让小说家讲个故事')).toBe('小说家');
  expect(head('让小查理整理资料')).toBe('小查理');
  expect(head('让小看板汇总本周数据')).toBe('小看板');
  expect(head('让小拟稿起草通知')).toBe('小拟稿');
  // A verb after a two-character name still ends it, and a one-character name keeps its verb out when nothing follows.
  expect(head('让老王说个笑话')).toBe('老王');
  expect(head('让小财整理预算')).toBe('小财');
  expect(head('让甲说笑话')).toBe('甲');
});

let dir: string;
let app: Application | undefined;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-name-suffix-'));
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

test('主聊天里“让会议助手…再请研究助手…”按顺序交给「会议」和「研究」', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
  const lead = app.bots.list().find(bot => bot.isMain)!;
  app.bots.create({ name: '会议', purpose: '整理会议纪要' }, 'bot-meeting');
  app.bots.create({ name: '研究', purpose: '核对风险' }, 'bot-research');
  const prompt = '让会议助手整理这段纪要的行动项，再请研究助手列出其中的风险：第一，预算超支';
  const request = app.tasks.send(lead.botId, prompt, 'suffix-1');
  await app.waitForTask(request.taskId, 15_000);
  expect(app.tasks.get(request.taskId).status).toBe('succeeded');
  expect(app.tasks.children(request.taskId).map(child => [child.botSnapshot.name, child.prompt, child.status])).toEqual([
    ['会议', '整理这段纪要的行动项', 'succeeded'],
    ['研究', '列出其中的风险：第一，预算超支', 'succeeded'],
  ]);
});

function lastToolResult(context: Context): string {
  const last = context.messages.at(-1);
  if (!last || last.role !== 'toolResult') return '';
  return last.content.map(part => (part.type === 'text' ? part.text : '')).join('');
}

const REFUSED_DELEGATION_LINE = '交办被拒时，把工具返回的原因转述给用户并询问';

test('交办被拒的回合：原因列出现有助手，主助手被告知转述而不自己做，也没有联网步骤', async () => {
  const handle = fauxProvider({
    provider: 'fake-refused',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider] });
  const lead = app.bots.list().find(bot => bot.isMain)!;
  app.bots.create({ name: '会议', purpose: '整理会议纪要' }, 'bot-meeting');
  const research = app.bots.create({ name: '研究', purpose: '核对风险' }, 'bot-research').bot;
  const prompt = '让财务助手算一下预算';
  let toolResult = '';
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('delegate_to_bot', {
      delegations: [{ botId: research.botId, objective: '算一下预算' }],
      instruction: prompt,
    }, { id: 'd1' }), { stopReason: 'toolUse' }),
    async (context: Context) => {
      toolResult = lastToolResult(context);
      return fauxAssistantMessage(fauxText('没有叫「财务助手」的助手，现有会议、研究。要交给哪一位？'));
    },
  ]);
  const request = app.tasks.send(lead.botId, prompt, 'refused-1');
  await app.waitForTask(request.taskId, 15_000);
  const done = app.tasks.get(request.taskId);
  expect(done.status).toBe('succeeded');
  expect(app.tasks.children(request.taskId)).toEqual([]);
  const parsed = JSON.parse(toolResult) as { results: { botId: string; status: string; error?: string }[] };
  expect(parsed.results).toEqual([{
    botId: research.botId,
    status: 'rejected',
    error: '没有找到叫「财务助手」的助手；现有助手：会议、研究。请用它们的名字再说一次。',
  }]);
  expect(app.tasks.steps(request.taskId).map(step => step.toolName)).not.toContain('web_search');
  expect(app.tasks.steps(request.taskId).map(step => step.toolName)).not.toContain('web_fetch');
  const instructions = buildConversationInstructions({
    task: done, live: true, allowedCreate: true, allowedRoutine: true, allowedDelegate: true, toolNames: ['delegate_to_bot'],
  });
  expect(instructions).toContain(REFUSED_DELEGATION_LINE);
  expect(buildConversationInstructions({
    task: done, live: true, allowedCreate: true, allowedRoutine: true, allowedDelegate: false, toolNames: [],
  })).not.toContain(REFUSED_DELEGATION_LINE);
});

test('默认模拟模型里被拒的交办只回一句原因，没有任何工具步骤', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
  const lead = app.bots.list().find(bot => bot.isMain)!;
  app.bots.create({ name: '会议', purpose: '整理会议纪要' }, 'bot-meeting');
  const request = app.tasks.send(lead.botId, '让财务助手算一下预算', 'refused-faux');
  await app.waitForTask(request.taskId, 15_000);
  const done = app.tasks.get(request.taskId);
  expect(done.status).toBe('succeeded');
  expect(done.response).toBe('没有找到叫「财务助手」的助手；现有助手：会议。请用它们的名字再说一次。');
  expect(app.tasks.steps(request.taskId)).toEqual([]);
});
