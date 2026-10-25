import { expect, test } from 'vitest';
import { namedDelegation } from '../src/bots/delegation-intent.js';
import type { TaskRecord } from '../src/contracts/domain.js';

// #72 (real acceptance 2026-10-25): "让闲聊助手讲一个一句话的冷笑话" must reach the assistant named 「闲聊」. Only the
// words a user actually says decide the target; the whitelist of work verbs is a hint, not a gate, once the name is
// followed by a role suffix.
type Candidate = NonNullable<TaskRecord['delegationContext']>[number];
function candidates(...names: string[]): Candidate[] {
  return names.map((name, index) => ({ botId: `bot-${index}`, name, purpose: `负责${name}`, profileVersion: 1 }));
}
const bots = candidates('闲聊', '研究', '会议', '生活', '出行');
function parse(prompt: string) {
  return namedDelegation({ prompt, delegationContext: bots });
}
function targets(prompt: string): [string, string][] {
  const selected = parse(prompt);
  if (!selected || 'question' in selected) throw new Error(`expected targets, got ${JSON.stringify(selected)}`);
  return selected.targets.map(target => [target.candidate.name, target.objective]);
}

test('#72 让闲聊助手讲一个一句话的冷笑话：名字加后缀后，任何非空目标都交给「闲聊」', () => {
  expect(targets('让闲聊助手讲一个一句话的冷笑话')).toEqual([['闲聊', '讲一个一句话的冷笑话']]);
});

test('#72 让闲聊讲一个一句话的冷笑话：没有后缀时，“讲”也是交办动词', () => {
  expect(targets('让闲聊讲一个一句话的冷笑话')).toEqual([['闲聊', '讲一个一句话的冷笑话']]);
});

test('#72 让研究助手讲一下这个风险：交给「研究」', () => {
  expect(targets('让研究助手讲一下这个风险')).toEqual([['研究', '讲一下这个风险']]);
});

test('名字加后缀时不要求白名单动词；没有后缀时常见动词都接受', () => {
  // 安排 is not a work verb in the list: the suffix alone makes the name unambiguous.
  expect(targets('让生活助手安排一下周末')).toEqual([['生活', '安排一下周末']]);
  expect(targets('让出行Bot帮我看一下明天的航班')).toEqual([['出行', '看一下明天的航班']]);
  expect(targets('让「研究」助手随便聊聊')).toEqual([['研究', '随便聊聊']]);
  for (const verb of ['说', '告诉我', '查', '看', '找', '算', '推荐', '判断', '梳理', '核实', '收集', '调研', '确认', '起草', '拟', '提', '给我']) {
    expect(targets(`让研究${verb}一下这个风险`)).toEqual([['研究', `${verb}一下这个风险`]]);
  }
});

test('后缀后面是“的”、另一个后缀或否定词时仍然不交办；名字是另一个词的前缀时仍然先问', () => {
  expect(parse('让会议助手的负责人整理纪要')).toHaveProperty('question');
  expect(parse('让会议助手助手整理纪要')).toHaveProperty('question');
  expect(parse('让闲聊助手不要讲冷笑话')).toHaveProperty('question');
  expect(parse('让闲聊助手')).toHaveProperty('question');
  expect(parse('让研究二号讲一下风险')).toEqual({ question: expect.stringContaining('「研究二号」') });
  expect(parse('让研究告诉我他说，让会议核对风险')).toEqual({ question: expect.stringContaining('引号') });
});
