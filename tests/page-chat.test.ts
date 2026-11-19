import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BotDefinition, ChatMessage, TaskRecord } from '../src/contracts/domain';
import type { Deliverable } from '../src/contracts/deliverable';
import { ChatMessages, type ChatMessagesProps } from '../web/src/ChatMessages';
import { draftAlreadySent, readPendingSend, resendRequest, type ChatRequest } from '../web/src/chat-send';

const bot: BotDefinition = {
  botId: 'main', ownerId: 'owner', name: '主助手', purpose: '工作伙伴', profileVersion: 1, status: 'active',
  pinned: false, hidden: false, isMain: true, color: '#168a83', createdAt: '2026-11-03T00:00:00Z',
  updatedAt: '2026-11-03T00:00:00Z',
};
const task: TaskRecord = {
  taskId: 'task', runId: 'run', botId: bot.botId, revision: 1, prompt: '写报告', botSnapshot: bot, history: [],
  status: 'succeeded', phase: '完成', maxRequests: 12, delayMs: 0, createdAt: bot.createdAt, updatedAt: bot.updatedAt,
};
const page: Deliverable = {
  id: 'dlv:task', rootId: 'dlv:task', botId: 'main', taskId: 'task', title: '工作报告', version: 1,
  createdAt: bot.createdAt, page: { content: '# 文档正文\n\n独立文档内容', simulated: false },
};
const user: ChatMessage = {
  id: 'user', botId: 'main', role: 'user', content: '写报告', taskId: 'task', createdAt: bot.createdAt,
};
const reply: ChatMessage = { ...user, id: 'reply', role: 'assistant', content: page.page!.content };
function render(pages: Deliverable[], messages = [user, reply], tasks = [task], extra: Partial<ChatMessagesProps> = {}) {
  const props: ChatMessagesProps = {
    bot, bots: [bot], chat: { bot, tasks, messages, pages }, taskSteps: {}, deltas: {},
    onDraft() {}, onOpenBot() {}, onOpenRoutines() {}, onRetry() {}, onResend() {}, onOpenModels() {},
    onOpenPage() {}, async onConfirmProposal() {}, async onDismissProposal() {}, onCancelTask() {}, ...extra,
  };
  return renderToStaticMarkup(createElement(ChatMessages, props));
}

describe('Page chat projection', () => {
  it('renders an explicit Page once without duplicated full body or legacy footer', () => {
    const html = render([page]);
    expect(html.match(/class="page-card"/gu)).toHaveLength(1);
    expect(html.match(/独立文档内容/gu)).toHaveLength(1);
    expect(html).not.toMatch(/deliverable-bar|继续修改|保存为成果/);
  });
  it('projects old saved results as Page cards but keeps unsaved heuristic replies ordinary', () => {
    const saved = { ...page, page: undefined, excluded: false };
    expect(render([], [user, reply], [task], { deliverables: { task: saved } })).toContain('class="page-card"');
    expect(render([], [user, reply], [task], { deliverables: { task: { ...saved, excluded: undefined } } }))
      .not.toContain('class="page-card"');
  });
  it('keeps group pages and unrelated results from the bot-wide index out of a private conversation', () => {
    const grouped = { ...page, id: 'group-page', taskId: 'group-task', groupId: 'group-id', title: '群里发布的报告' };
    const offscreen = { ...page, id: 'older-page', taskId: 'older-task', title: '未加载的历史报告' };
    const html = render([page], [user, reply], [task], { deliverables: { grouped, offscreen } });
    expect(html).not.toContain(grouped.title);
    expect(html).not.toContain(offscreen.title);
    expect(html.match(/class="page-card"/gu)).toHaveLength(1);
  });
  it('does not label an old saved reply as simulated when its Page generation method is unknown', () => {
    const html = render([{ ...page, page: undefined, excluded: false }]);
    expect(html).toContain('生成方式未记录');
    expect(html).not.toContain('message-simulated-badge');
  });
  it('points an older root entry at the latest version', () => {
    const latest = { ...page, id: 'dlv:next', taskId: 'next', version: 2 };
    const html = render([page, latest], [user, reply], [task, { ...task, taskId: 'next' }]);
    expect(html).toContain('下方已更新');
    expect(html).toContain('打开最新的工作报告');
  });
  it('keeps a persisted Page when the task failed before any assistant reply, without resend side effects', () => {
    const html = render([page], [user], [{ ...task, status: 'failed' }]);
    expect(html.match(/class="page-card"/gu)).toHaveLength(1);
    expect(html).toContain('文档已保存 · 回复失败');
    expect(html).not.toContain('>重新发送</button>');
  });
  it('projects a delegated child Page once in the parent chat', () => {
    const child = { ...task, taskId: 'child', botId: 'expert', parentTaskId: 'task', origin: 'delegation' as const };
    const html = render([{ ...page, taskId: 'child', botId: 'expert' }], [user, reply], [task], {
      chat: { bot, messages: [user, reply], tasks: [task], delegatedTasks: [child],
        pages: [{ ...page, taskId: 'child', botId: 'expert' }] },
    });
    expect(html.match(/class="page-card"/gu)).toHaveLength(1);
  });
  it('does not expose a handoff Page in the specialist private chat through the legacy map', () => {
    const child = { ...task, origin: 'delegation' as const, parentTaskId: 'parent' };
    expect(render([], [user, reply], [child], { deliverables: { task: page } })).not.toContain('class="page-card"');
  });
});

describe('Page send persistence', () => {
  const body: ChatRequest = { content: '解释第二段', requestId: 'request', pageReference: { id: page.id, version: 1 } };
  it('retains a validated Page reference across an uncertain send', () => {
    expect(readPendingSend(JSON.stringify({ fingerprint: 'page', id: 'request', body }))?.body).toEqual(body);
    const invalid = { ...body, pageReference: { id: page.id, version: 0 } };
    expect(readPendingSend(JSON.stringify({ fingerprint: 'page', id: 'request', body: invalid }))?.body).toBeUndefined();
  });
  it('does not settle a different current Page version as already sent', () => {
    expect(draftAlreadySent(body, { content: body.content, pageReference: { id: page.id, version: 2 } })).toBe(false);
    expect(draftAlreadySent(body, { content: body.content, pageReference: body.pageReference })).toBe(true);
  });
  it('resends with the original server snapshot rather than the current Stage reference', () => {
    expect(resendRequest(task)).toEqual({ content: task.prompt, requestId: 'resend:task', resendOf: 'task' });
  });
});
