import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BotDefinition, ChatMessage, TaskRecord } from '../src/contracts/domain';
import type { Deliverable } from '../src/contracts/deliverable';
import { PageCompanion, pageCompanionFeedback } from '../web/src/GroupConversation';

const stamp = '2026-11-03T09:00:00Z';
const bot: BotDefinition = {
  botId: 'host', ownerId: 'owner', name: '主持', purpose: '协调', profileVersion: 1, status: 'active',
  pinned: false, hidden: false, isMain: true, color: '#168a83', createdAt: stamp, updatedAt: stamp,
};
const page: Deliverable = {
  id: 'page', rootId: 'root', taskId: 'original', botId: 'host', title: '不重复的文档标题', version: 1, createdAt: stamp,
  page: { content: '# 正文', simulated: false },
};
function task(id: string, extra: Partial<TaskRecord> = {}): TaskRecord {
  return {
    taskId: id, runId: id, botId: bot.botId, revision: 1, prompt: '解释结论', botSnapshot: bot, history: [],
    status: 'succeeded', phase: '完成', maxRequests: 3, delayMs: 0, createdAt: stamp, updatedAt: stamp,
    conversationId: 'host', pageReference: {
      id: page.id, rootId: page.rootId, version: 1, title: page.title, content: '# 正文', botId: 'host',
      taskId: page.taskId, action: 'read',
    }, ...extra,
  };
}
function message(id: string, taskId: string, role: ChatMessage['role'], content: string): ChatMessage {
  return { id, botId: 'host', taskId, role, content, createdAt: stamp };
}
const ask = message('ask', 'read', 'user', '解释结论');
const answer = message('answer', 'read', 'assistant', '结论来自第二节的成本核算。');

describe('Page companion real projection and rendering', () => {
  it('shows the latest bound user/assistant feedback, not unrelated Page or conversation history', () => {
    const tasks = [task('read'), task('other', { pageReference: undefined }),
      task('foreign', { botId: 'elsewhere', conversationId: 'pi-foreign' })];
    const messages = [ask, answer, message('unrelated', 'other', 'assistant', '别的文档内容'),
      message('foreign', 'foreign', 'user', '其他会话的秘密')];
    const feedback = pageCompanionFeedback(page, 'host', tasks, messages, []);
    expect(feedback).toMatchObject({ user: ask.content, reply: answer.content, speaker: '主持' });
    const html = renderToStaticMarkup(createElement(PageCompanion, { feedback }));
    expect(html).toContain(answer.content);
    expect(html).not.toMatch(/其他会话|别的文档|不重复的文档标题|textarea|<input|<button/);
    expect(pageCompanionFeedback(page, 'host', tasks, [], [])).toBeUndefined();
  });

  it('chooses the latest bound send even with identical timestamps and hides older successful feedback while running', () => {
    const newer = task('new', { status: 'running' });
    const feedback = pageCompanionFeedback(page, 'host', [newer, task('read')],
      [ask, answer, message('new-ask', 'new', 'user', '再解释一次')], []);
    expect(feedback).toMatchObject({ user: '再解释一次', status: '正在回复…' });
    expect(feedback?.reply).toBeUndefined();
  });

  it('maps group child author replies to the host user turn and reports published Page plus final reply failure separately', () => {
    const groupPage = { ...page, groupId: 'group', botId: 'writer' };
    const parent = task('read', { groupId: 'group', conversationId: undefined });
    const child = task('child', {
      parentTaskId: 'read', botId: 'writer', botSnapshot: { ...bot, botId: 'writer', name: '作者' },
      groupId: 'group', conversationId: 'group:group', origin: 'delegation', status: 'failed',
    });
    const newer = { ...groupPage, id: 'new-page', taskId: 'child', version: 2 };
    const feedback = pageCompanionFeedback(groupPage, 'group:group', [parent], [ask], [newer], [child]);
    expect(feedback).toMatchObject({ speaker: '作者', updated: true });
    expect(feedback?.status).toContain('文档已保存，回复失败');
    const replied = pageCompanionFeedback(groupPage, 'group:group', [parent],
      [ask, message('child-reply', 'child', 'assistant', '请确认希望保留哪一段。')], [], [{ ...child, status: 'succeeded' }]);
    expect(replied).toMatchObject({ speaker: '作者', reply: '请确认希望保留哪一段。' });
  });

  it('shows readable failure and cancellation and never leaks raw errors or recalled sends', () => {
    const failed = task('read', { status: 'failed', error: '/private/token=secret stack' });
    const feedback = pageCompanionFeedback(page, 'host', [failed], [ask], []);
    expect(feedback?.status).toContain('回复失败');
    expect(feedback?.status).not.toMatch(/secret|private|stack/);
    expect(pageCompanionFeedback(page, 'host', [failed], [{ ...ask, recalledAt: stamp }], [])).toBeUndefined();
    expect(pageCompanionFeedback(page, 'host', [task('read', { status: 'cancelled' })], [ask], [])?.status).toContain('已停止');
  });

  it('announces only a newer Page published by this send, without substituting full document content for the reply', () => {
    const newer = { ...page, id: 'new-page', taskId: 'read', version: 2, page: { ...page.page!, content: '# 长文秘密' } };
    const feedback = pageCompanionFeedback(page, 'host', [task('read')], [ask, answer], [newer]);
    const html = renderToStaticMarkup(createElement(PageCompanion, { feedback }));
    expect(html).toContain('文档已更新');
    expect(html).not.toContain('长文秘密');
    expect(pageCompanionFeedback(page, 'host', [task('read')], [ask], [{ ...newer, taskId: 'unrelated' }])?.updated).toBe(false);
  });
});
