import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition, ChatMessage, TaskRecord } from '../src/contracts/domain';
import type { Deliverable } from '../src/contracts/deliverable';
import { REACTION_EMOJIS } from '../src/contracts/message-actions';
import { ChatMessages, type ChatMessagesProps } from '../web/src/ChatMessages';
import { ComposerQuote, RecallDialog } from '../web/src/MessageActions';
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
const followUp: ChatMessage = { id: 'm3', botId: bot.botId, role: 'user', content: '这段再展开一些', taskId: 't2', createdAt: bot.createdAt };
const quote = { messageId: 'm2', role: 'assistant' as const, content: '周报整理好了' };
const count = (html: string, text: string) => html.split(text).length - 1;

function render(messages: ChatMessage[], tasks: TaskRecord[], extra: Partial<ChatMessagesProps> = {}): string {
  const props: ChatMessagesProps = {
    bot, bots: [bot], chat: { bot, messages, tasks }, taskSteps: {}, deltas: {},
    onDraft() {}, onOpenBot() {}, onOpenRoutines() {}, onRetry() {}, onResend() {}, onOpenModels() {},
    async onConfirmProposal() {}, async onDismissProposal() {}, onRecall() {}, onReact() {}, onReply() {}, onCancelTask() {}, ...extra,
  };
  return renderToStaticMarkup(createElement(ChatMessages, props));
}

// R1-11: every message with text gets the Grok Bot toolbar (表情回应, 回复, 更多); copy and recall live in 更多.
describe('message actions', () => {
  it('shows the toolbar with 表情回应, 回复 and 更多 on the user message and on the reply', () => {
    const html = render([userMessage, reply], [task()]);
    expect(count(html, 'role="toolbar"')).toBe(2);
    expect(count(html, 'aria-label="表情回应"')).toBe(2);
    expect(count(html, 'aria-label="回复这条消息"')).toBe(2);
    expect(count(html, 'aria-label="更多操作"')).toBe(2);
    for (const emoji of REACTION_EMOJIS) expect(count(html, `>${emoji}<`)).toBe(2);
  });

  it('puts copy in 更多 for every message, and recall only for the user’s own chat message', () => {
    const html = render([userMessage, reply], [task()]);
    expect(count(html, 'aria-label="复制这条消息"')).toBe(2);
    expect(count(html, 'aria-label="撤回这条消息"')).toBe(1);
    expect(html.indexOf('aria-label="撤回这条消息"')).toBeLessThan(html.indexOf('周报整理好了'));
  });

  it('offers no recall for scheduled messages or when the chat cannot recall', () => {
    expect(render([userMessage], [task({ origin: 'routine' })])).not.toContain('撤回这条消息');
    expect(render([userMessage], [task()], { onRecall: undefined })).not.toContain('撤回这条消息');
  });

  it('keeps only copy when the chat can neither react nor reply', () => {
    const html = render([userMessage, reply], [task()], { onReact: undefined, onReply: undefined, onRecall: undefined });
    expect(html).not.toContain('aria-label="表情回应"');
    expect(html).not.toContain('aria-label="回复这条消息"');
    expect(count(html, 'aria-label="复制这条消息"')).toBe(2);
  });

  it('shows a recalled message as recalled, without a toolbar, and marks the reply that answered it', () => {
    const recalledAt = '2026-10-20T01:00:00Z';
    const html = render([{ ...userMessage, content: '', recalledAt }, reply], [task({ messageRecalledAt: recalledAt, prompt: '' })]);
    expect(html).toContain('你撤回了一条消息');
    expect(html).toContain('回复的消息已撤回');
    expect(html).toContain('周报整理好了');
    expect(html).not.toContain('撤回这条消息');
    expect(count(html, 'role="toolbar"')).toBe(1);
  });

  it('offers no reply on the reply to a recalled request, which the model no longer reads', () => {
    const recalledAt = '2026-10-20T01:00:00Z';
    const html = render([{ ...userMessage, content: '', recalledAt }, reply], [task({ messageRecalledAt: recalledAt, prompt: '' })]);
    expect(html).not.toContain('回复这条消息');
    expect(html).toContain('aria-label="表情回应"');
    expect(html).toContain('aria-label="复制这条消息"');
  });

  it('shows the reaction under the bubble as a button that removes it', () => {
    const html = render([userMessage, { ...reply, reaction: '👍' }], [task()]);
    expect(count(html, 'class="message-reaction"')).toBe(1);
    expect(html).toContain('aria-label="取消回应 👍"');
    const readOnly = render([userMessage, { ...reply, reaction: '👍' }], [task()], { onReact: undefined });
    expect(readOnly).toContain('class="message-reaction"');
    expect(readOnly).not.toContain('取消回应');
  });

  it('marks the chosen emoji as checked in the reaction menu', () => {
    const html = render([{ ...userMessage, reaction: '🎉' }], [task()]);
    expect(html).toContain('aria-checked="true"');
    expect(html.slice(html.indexOf('aria-checked="true"'))).toMatch(/^aria-checked="true"[^>]*>🎉</u);
    expect(count(html, 'aria-checked="true"')).toBe(1);
  });

  it('shows the quoted message above the user’s text, named after who said it', () => {
    const html = render([userMessage, reply, followUp], [task(), task({ taskId: 't2', prompt: followUp.content, quote })]);
    expect(count(html, 'class="message-quote"')).toBe(1);
    const block = html.slice(html.indexOf('class="message-quote"'));
    expect(block.indexOf('主助手')).toBeLessThan(block.indexOf('周报整理好了'));
    expect(block.indexOf('周报整理好了')).toBeLessThan(block.indexOf('这段再展开一些'));
    const ownQuote = { ...quote, messageId: 'm1', role: 'user' as const };
    const own = render([userMessage, followUp], [task(), task({ taskId: 't2', prompt: followUp.content, quote: ownQuote })]);
    expect(own.slice(own.indexOf('class="message-quote"'))).toMatch(/^class="message-quote"[^]*?>你</u);
  });

  it('says so when the quoted message was recalled', () => {
    const recalled = { ...quote, content: '', recalledAt: '2026-10-20T01:00:00Z' };
    const html = render([userMessage, reply, followUp], [task(), task({ taskId: 't2', prompt: followUp.content, quote: recalled })]);
    expect(html).toContain('引用的消息已撤回');
    expect(count(html, '周报整理好了')).toBe(1);
  });

  it('keeps long replies ordinary and puts the message toolbar after a legacy saved Page, not inside it', () => {
    const plain = render([userMessage, reply], [task()]);
    expect(count(plain, 'class="message-bubble"')).toBe(2);
    const result = `# 周报\n\n${'本周上线了帮助页。'.repeat(60)}`;
    const messages = [userMessage, { ...reply, content: result }];
    const tasks = [task({ response: result })];
    const unsaved = render(messages, tasks);
    expect(count(unsaved, 'class="message-bubble"')).toBe(2);
    expect(unsaved).not.toContain('class="page-card"');
    expect(count(unsaved, 'role="toolbar"')).toBe(2);
    const saved: Deliverable = {
      id: 'dlv:t1', rootId: 'dlv:t1', botId: bot.botId, taskId: 't1', title: '周报', version: 1,
      createdAt: bot.createdAt, excluded: false,
    };
    const html = render(messages, tasks, { deliverables: { t1: saved }, onOpenPage() {} });
    expect(count(html, 'class="page-card"')).toBe(1);
    const cardStart = html.indexOf('class="page-card"');
    const cardEnd = html.indexOf('</article>', cardStart);
    const card = html.slice(cardStart, cardEnd);
    expect(html.lastIndexOf('role="toolbar"')).toBeGreaterThan(cardEnd);
    expect(count(html, 'role="toolbar"')).toBe(2);
    expect(card).toContain('markdown-heading level-1');
    expect(card).not.toContain('role="toolbar"');
    expect(html).not.toMatch(/deliverable-card|deliverable-bar|保存为成果|继续修改/u);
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

  it('shows the quote waiting in the composer with a way to drop it', () => {
    const html = renderToStaticMarkup(createElement(ComposerQuote, { author: '主助手', content: '周报整理好了', onCancel() {} }));
    expect(html).toContain('回复 主助手');
    expect(html).toContain('周报整理好了');
    expect(html).toContain('aria-label="取消引用"');
  });

  it('says what recall does and does not undo before it happens', () => {
    const html = renderToStaticMarkup(createElement(RecallDialog, { busy: false, onConfirm() {}, onCancel() {} }));
    expect(html).toContain('role="alertdialog"');
    for (const text of ['之后的回复不再参考这条消息和它的回复', '还在进行的任务会停止', '已经执行的操作不会撤销', '已经发给模型的内容无法收回']) {
      expect(html).toContain(text);
    }
    // The same confirmation as archiving an assistant or deleting a plan: it starts on 取消.
    expect(html).toMatch(/<button[^>]*class="[^"]*\bdanger\b[^"]*"[^>]*>/u);
    expect(html).toMatch(/<button[^>]*autofocus=""[^>]*>取消<\/button>/u);
  });
});
