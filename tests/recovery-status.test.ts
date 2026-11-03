import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BotDefinition, TaskRecord } from '../src/contracts/domain';
import { ChatMessages, type ChatMessagesProps } from '../web/src/ChatMessages';
import { DelegationCard, delegationProgress } from '../web/src/Delegation';
import { GroupProgress } from '../web/src/GroupConversation';
import { recoveryStatusText, TaskOutcome } from '../web/src/task-outcome';

const bot: BotDefinition = {
  botId: 'bot', ownerId: 'owner', name: '薄荷助手', purpose: '整理资料', profileVersion: 1,
  status: 'active', pinned: false, hidden: false, isMain: true, color: '#36d6bf',
  createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z',
};
const nextAttemptAt = '2026-11-02T16:05:09Z';
const recovery = (stage: 'runtime' | 'projection'): NonNullable<TaskRecord['recoveryRetry']> => ({
  attempt: 2, stage, nextAttemptAt,
});
const task = (patch: Partial<TaskRecord> = {}): TaskRecord => ({
  taskId: 'task', runId: 'run', botId: bot.botId, revision: 1, prompt: '整理本次资料', botSnapshot: bot,
  history: [], status: 'running', phase: '原有工作阶段', error: 'PRIVATE_EXCEPTION /private/provider',
  maxRequests: 12, delayMs: 0, createdAt: bot.createdAt, updatedAt: bot.updatedAt, ...patch,
});
const renderChat = (value: TaskRecord) => {
  const props: ChatMessagesProps = {
    bot, bots: [bot], chat: { bot, tasks: [value], messages: [{
      id: 'message', botId: bot.botId, taskId: value.taskId, role: 'user', content: value.prompt, createdAt: value.createdAt,
    }] }, taskSteps: {}, deltas: { [value.taskId]: 'UNSAVED_STREAM_TEXT' }, now: new Date('2026-11-02T12:00:00Z'),
    onDraft() {}, onCreateBot() {}, onOpenBot() {}, onOpenRoutines() {}, onRetry() {}, onResend() {},
    onOpenModels() {}, onCancelTask() {}, onConfirmProposal: async () => {}, onDismissProposal: async () => {},
  };
  return renderToStaticMarkup(createElement(ChatMessages, props));
};
const assertRecovery = (html: string, stage: 'runtime' | 'projection') => {
  expect(html).toContain(stage === 'runtime' ? '等待恢复执行' : '执行结果已保存，等待同步到聊天');
  expect(html).toContain('11/3 00:05:09');
  expect(html).toContain('上海时间');
  expect(html).not.toContain('PRIVATE_EXCEPTION');
  expect(html).not.toContain('/private/provider');
  expect(html).not.toContain('秒后');
  expect(html).not.toContain('模型已成功');
};

describe('persisted recovery status on existing task surfaces', () => {
  for (const stage of ['runtime', 'projection'] as const) {
    for (const status of ['queued', 'running'] as const) {
      it(`${status} ${stage} uses structured state in the single chat and keeps its stop button`, () => {
        const value = task({ status, recoveryRetry: recovery(stage) });
        const html = renderChat(value);
        assertRecovery(html, stage);
        expect(html).not.toContain('UNSAVED_STREAM_TEXT');
        expect(html).not.toContain('回复中…');
        expect(html).toContain('aria-label="停止这项任务"');
        expect(html).toContain('>停止</button>');
        assertRecovery(renderToStaticMarkup(createElement(TaskOutcome, { task: value })), stage);
      });
    }
    it(`${stage} appears in the actual delegation card rather than claiming completion`, () => {
      const child = task({ recoveryRetry: recovery(stage) });
      const html = renderToStaticMarkup(createElement(DelegationCard, {
        task: task({ taskId: 'parent' }), child,
        receipt: { childTaskId: child.taskId, botId: bot.botId, botName: bot.name }, onOpenBot() {},
      }));
      assertRecovery(html, stage);
      expect(html).not.toContain('已完成');
      expect(delegationProgress(task(), child)).toBe(recoveryStatusText(child));
    });
    it(`${stage} parent recovery replaces a speculative main assistant summary after child success`, () => {
      const parent = task({ recoveryRetry: recovery(stage) });
      const child = task({ taskId: 'child', status: 'succeeded' });
      const html = renderToStaticMarkup(createElement(DelegationCard, {
        task: parent, child, last: true,
        receipt: { childTaskId: child.taskId, botId: bot.botId, botName: bot.name }, onOpenBot() {},
      }));
      assertRecovery(html, stage);
      expect(html).toContain('已完成');
      expect(html).not.toContain('主助手正在汇总');
      expect(delegationProgress(parent, child, false)).toBe('已完成');
    });
    it(`${stage} appears on member and host group execution rows with member stop preserved`, () => {
      const value = task({ recoveryRetry: recovery(stage) });
      const member = renderToStaticMarkup(createElement(GroupProgress, {
        parent: task({ taskId: 'parent' }), children: [value], members: [bot], host: bot, onStop() {},
      }));
      assertRecovery(member, stage);
      expect(member).toContain('aria-label="停止 薄荷助手"');
      expect(member).toContain('>停止</button>');
      const host = renderToStaticMarkup(createElement(GroupProgress, {
        parent: value, children: [], members: [], host: bot, onStop() {},
      }));
      assertRecovery(host, stage);
    });
  }
  for (const status of ['succeeded', 'failed', 'cancelled'] as const) {
    it(`${status} never displays recovery, even if stale metadata remains`, () => {
      for (const recoveryRetry of [undefined, recovery('runtime'), recovery('projection')]) {
        const value = task({ status, recoveryRetry });
        expect(recoveryStatusText(value)).toBeUndefined();
        for (const html of [renderChat(value), renderToStaticMarkup(createElement(TaskOutcome, { task: value }))]) {
          expect(html).not.toContain('下次尝试');
          expect(html).not.toContain('等待同步到聊天');
          expect(html).not.toContain('等待恢复执行');
        }
        const group = renderToStaticMarkup(createElement(GroupProgress, {
          parent: value, children: [value], members: [bot], host: bot, onStop() {},
        }));
        expect(group).not.toContain('下次尝试');
        expect(group).not.toContain('等待同步到聊天');
        expect(delegationProgress(task(), value)).not.toContain('下次尝试');
      }
    });
  }
  it('single chat keeps a saved plan receipt and its failed reply independent while projection recovers', () => {
    const html = renderChat(task({
      routineResult: { action: 'create', routineId: 'routine', summary: '简报计划已创建' },
      replyStatus: 'failed', recoveryRetry: recovery('projection'),
    }));
    assertRecovery(html, 'projection');
    expect(html).toContain('计划操作已保存');
    expect(html).toContain('聊天回复失败');
    expect(html).not.toContain('重试聊天回复');
    expect(html).not.toContain('模型连接暂时中断');
  });
  it('clearing retry metadata restores the ordinary active status and keeps cancellation pending readable', () => {
    const value = task({ recoveryRetry: recovery('runtime'), cancellationPending: true });
    const html = renderChat(value);
    expect(html).toContain('正在停止…');
    expect(html).toContain('disabled=""');
    const cleared = renderChat({ ...value, recoveryRetry: undefined, cancellationPending: undefined });
    expect(cleared).toContain('正在处理');
    expect(cleared).not.toContain('下次尝试');
  });
  it('does not infer recovery from phase or error text when structured metadata is absent', () => {
    const value = task({ phase: '等待恢复 PRIVATE_EXCEPTION', error: 'projection retry runtime' });
    expect(recoveryStatusText(value)).toBeUndefined();
    const html = renderChat(value);
    expect(html).toContain('正在处理');
    expect(html).not.toContain('下次尝试');
  });
});
