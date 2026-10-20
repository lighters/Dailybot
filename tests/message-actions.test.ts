import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition, ChatMessage, TaskRecord } from '../src/contracts/domain';
import { ChatMessages, type ChatMessagesProps } from '../web/src/ChatMessages';
import { RecallDialog } from '../web/src/MessageActions';
import { taskDisplayPrompt } from '../web/src/task-outcome';

const bot: BotDefinition = {
  botId: 'main', ownerId: 'owner', name: '主助手', purpose: '工作伙伴', profileVersion: 1, status: 'active',
  pinned: false, hidden: false, isMain: true, color: '#168a83', createdAt: '2026-10-20T00:00:00Z', updatedAt: '2026-10-20T00:00:00Z',
};
const task = (patch: Partial<TaskRecord> = {}): TaskRecord => ({
  taskId: 't1', runId: 't1', botId: bot.botId, revision: 1, prompt: '整理周报', botSnapshot: bot, history: [],
  status: 'succeeded', phase: '完成', maxRequests: 12, delayMs: 0, createdAt: bot.createdAt, updatedAt: bot.updatedAt, ...patch,
});
const userMessage: ChatMessage = { id: 'm1', botId: bot.botId, role: 'user', content: '整理周报', taskId: 't1', createdAt: bot.createdAt };
const reply: ChatMessage = { id: 'm2', botId: bot.botId, role: 'assistant', content: '周报整理好了', taskId: 't1', createdAt: bot.createdAt };

function render(messages: ChatMessage[], tasks: TaskRecord[], extra: Partial<ChatMessagesProps> = {}): string {
  const props: ChatMessagesProps = {
    bot, bots: [bot], chat: { bot, messages, tasks }, taskSteps: {}, deltas: {},
    onDraft() {}, onCreateBot() {}, onOpenBot() {}, onOpenRoutines() {}, onRetry() {}, onResend() {}, onOpenModels() {},
    async onConfirmProposal() {}, async onDismissProposal() {}, onRecall() {}, ...extra,
  };
  return renderToStaticMarkup(createElement(ChatMessages, props));
}

describe('message actions', () => {
  it('lets the user copy and recall their own message, and copy a reply', () => {
    const html = render([userMessage, reply], [task()]);
    expect(html).toContain('aria-label="复制这条消息"');
    expect(html).toContain('aria-label="撤回这条消息"');
    expect(html.match(/aria-label="撤回这条消息"/gu)).toHaveLength(1);
    expect(html.match(/aria-label="复制这条消息"/gu)).toHaveLength(2);
  });

  it('offers no recall for scheduled messages or when the chat cannot recall', () => {
    expect(render([userMessage], [task({ origin: 'routine' })])).not.toContain('撤回这条消息');
    expect(render([userMessage], [task()], { onRecall: undefined })).not.toContain('撤回这条消息');
  });

  it('shows a recalled message as recalled and marks the reply that answered it', () => {
    const recalledAt = '2026-10-20T01:00:00Z';
    const html = render([{ ...userMessage, content: '', recalledAt }, reply], [task({ messageRecalledAt: recalledAt, prompt: '' })]);
    expect(html).toContain('你撤回了一条消息');
    expect(html).toContain('回复的消息已撤回');
    expect(html).toContain('周报整理好了');
    expect(html).not.toContain('撤回这条消息');
  });

  it('puts a proposal card after the reply that introduces it, as question cards are', () => {
    const proposal = {
      proposalId: 'p1', runId: 't1', taskId: 't1', botId: bot.botId, tool: 'library_write' as const,
      args: { title: '周报', content: '周报正文' }, instruction: '整理周报', summary: '存为资料《周报》', status: 'pending' as const,
      createdAt: bot.createdAt, updatedAt: bot.createdAt,
    };
    const html = render([userMessage, { ...reply, content: '已生成资料草稿，请在卡片里确认' }], [task()], {
      chat: { bot, messages: [userMessage, { ...reply, content: '已生成资料草稿，请在卡片里确认' }], tasks: [task()], proposals: [proposal] },
    });
    expect(html.indexOf('已生成资料草稿')).toBeGreaterThan(-1);
    expect(html.indexOf('存为资料《周报》')).toBeGreaterThan(html.indexOf('已生成资料草稿'));
  });

  it('names a recalled request in the work log without its text', () => {
    expect(taskDisplayPrompt(task({ messageRecalledAt: '2026-10-20T01:00:00Z', prompt: '' }))).toBe('（消息已撤回）');
  });

  it('says what recall does and does not undo before it happens', () => {
    const html = renderToStaticMarkup(createElement(RecallDialog, { busy: false, onConfirm() {}, onCancel() {} }));
    expect(html).toContain('role="alertdialog"');
    for (const text of ['之后的回复不再参考这条消息和它的回复', '还在进行的任务会停止', '已经执行的操作不会撤销', '已经发给模型的内容无法收回']) {
      expect(html).toContain(text);
    }
  });
});
