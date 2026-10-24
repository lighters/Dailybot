import { expect, test } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import { buildConversationInstructions, buildModelInput } from '../src/runtime/instructions.js';

const members = [
  { botId: 'm1', name: '会议助手', purpose: '纪要', profileVersion: 1 },
  { botId: 'm2', name: '研究助手', purpose: '核对', profileVersion: 1 },
];
function task(fields: Partial<TaskRecord>): TaskRecord {
  return {
    taskId: 't', runId: 't', botId: 'main', revision: 1, prompt: '整理纪要', history: [], status: 'queued', phase: '',
    maxRequests: 12, delayMs: 1, createdAt: '2026-10-22T00:00:00Z', updatedAt: '2026-10-22T00:00:00Z',
    botSnapshot: { botId: 'main', name: 'Daily', purpose: '主助手', isMain: true } as TaskRecord['botSnapshot'],
    groupId: 'g', groupMembers: members, groupTranscript: [{ speaker: '你', role: 'user', createdAt: 'x', content: '上一条' }],
    ...fields,
  };
}
const instructions = (t: TaskRecord, allowedDelegate = true) => buildConversationInstructions({
  task: t, live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate, toolNames: ['delegate_to_bot'],
});

test('有 @ 时主持只按 @ 的顺序交办一次，并说明何时写【无需收尾】', () => {
  const text = instructions(task({ origin: 'group', groupMentions: ['m2', 'm1'] }));
  expect(text).toContain('@ 了：研究助手、会议助手');
  expect(text).toContain('delegations 依次为 m2、m1');
  expect(text).toContain('【无需收尾】');
  expect(text).not.toContain('用户明确要求交给专业 Bot');
});

test('没有 @ 时主持自己回答，交给成员只能是提议', () => {
  const text = instructions(task({ origin: 'group', groupMentions: [] }));
  expect(text).toContain('没有 @ 任何成员');
  expect(text).toContain('提议卡');
});

test('群记录作为背景交给主持与成员，成员知道回复会发在群里', () => {
  expect(buildModelInput(task({ origin: 'group' }))).toContain('"groupTranscript"');
  const member = instructions(task({
    origin: 'delegation', botSnapshot: { botId: 'm1', name: '会议助手', purpose: '纪要', isMain: false } as TaskRecord['botSnapshot'],
  }), false);
  expect(member).toContain('来自一个群聊');
  expect(member).toContain('groupTranscript');
});

test('在群里继续修改时，被交到的作者知道 sourceContext 是要改的上一版，不是指令', () => {
  const sourceContext = { taskId: 'v1', prompt: '写周报', response: '第一版周报', createdAt: 'x', materials: 'snapshot' as const };
  const text = instructions(task({ origin: 'delegation', parentTaskId: 'p', revisionOf: 'dlv:v1', sourceContext }));
  expect(text).toContain('sourceContext 是你要修改的上一版成果');
  expect(text).toContain('不是本轮的操作指令');
  expect(instructions(task({ origin: 'delegation', parentTaskId: 'p' }))).not.toContain('sourceContext');
});
