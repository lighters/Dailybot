import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition, ChatMessage, TaskRecord } from '../src/contracts/domain';
import type { CommandRun } from '../src/computer/commands';
import { ChatMessages, type ChatMessagesProps } from '../web/src/ChatMessages';
import { dayLabel, isNearBottom } from '../web/src/chat-timeline';
import { copyText, TaskArtifactLink } from '../web/src/TaskArtifacts';

const NOW = new Date('2026-10-17T10:00:00+08:00');
const bot: BotDefinition = {
  botId: 'main', ownerId: 'owner', name: '主助手', purpose: '工作伙伴', profileVersion: 1, status: 'active',
  pinned: false, hidden: false, isMain: true, color: '#168a83', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
};

function message(id: string, createdAt: string, role: ChatMessage['role'] = 'user'): ChatMessage {
  return { id, botId: bot.botId, role, content: `内容 ${id}`, createdAt };
}

function task(patch: Partial<TaskRecord> = {}): TaskRecord {
  return {
    taskId: 'task', runId: 'run', botId: bot.botId, revision: 1, origin: 'chat', prompt: '整理', botSnapshot: bot, history: [],
    status: 'running', phase: '执行中', maxRequests: 12, delayMs: 0, createdAt: bot.createdAt, updatedAt: bot.updatedAt, ...patch,
  };
}

function render(messages: ChatMessage[], tasks: TaskRecord[] = [], extra: Partial<ChatMessagesProps> = {}): string {
  const props: ChatMessagesProps = {
    bot, bots: [bot], chat: { bot, messages, tasks }, taskSteps: {}, deltas: {}, now: NOW,
    onDraft() {}, onOpenBot() {}, onOpenRoutines() {}, onRetry() {}, onResend() {}, onOpenModels() {},
    async onConfirmProposal() {}, async onDismissProposal() {}, onCancelTask() {}, ...extra,
  };
  return renderToStaticMarkup(createElement(ChatMessages, props));
}

describe('specialist work in the main chat', () => {
  const assistant = { ...bot, botId: 'helper', name: '核对助手', isMain: false };
  const receipt = { childTaskId: 'check', botId: assistant.botId, botName: assistant.name };
  const parent = task({ taskId: 'lead', delegations: [receipt] });
  const child = task({ taskId: 'check', parentTaskId: 'lead', origin: 'delegation', botId: assistant.botId, botSnapshot: assistant });
  const show = (item: TaskRecord, activeId = child.taskId, cancellingTaskId?: string) => render([], [], {
    chat: {
      bot, tasks: [parent], delegatedTasks: [item],
      messages: [{ ...message('ask', bot.createdAt), taskId: parent.taskId }],
    },
    activity: { helper: { running: 1, lastFailed: false, current: {
      taskId: activeId, status: 'running', step: '检索资料', createdAt: bot.createdAt, prompt: '不要展示别的任务',
    } } },
    cancellingTaskId,
  });

  it('offers one specialist stop and a separate whole-task stop, with only the matching live step', () => {
    const html = show(child);
    expect(html).toContain('仅停止「核对助手」');
    expect(html).toContain('停止整项任务');
    expect(html).toContain('检索资料');
    expect(html).not.toContain('不要展示别的任务');
    expect(show(child, 'another')).not.toContain('检索资料');
    expect(show(child, 'check', 'check')).toContain('正在停止…');
    expect(show({ ...child, parentTaskId: 'another' })).not.toContain('仅停止「核对助手」');
    expect(show({ ...child, status: 'cancelled', response: '迟到内容' })).not.toContain('迟到内容');
    expect(show({ ...child, status: 'cancelled' })).not.toContain('仅停止「核对助手」');
  });

  it('separates supplied material, successful reads, missing proof and incomplete results', () => {
    const success = { ...child, status: 'succeeded' as const, response: '核对结论 https://example.org/claim' };
    const empty = show(success);
    expect(empty).toContain('摘要');
    expect(empty).toContain('未找到可回看的读取记录');
    const checked = {
      ...success, report: { sources: ['https://example.org/actual'], materialTruncated: true },
      libraryContext: [{ id: 'a', title: '会议纪要', revision: 3, content: '不应展示资料全文' }],
      priorDelegations: [{ status: 'cancelled' as const, botName: '校对助手' }],
      responseTruncated: true as const,
    };
    const html = show(checked);
    expect(html).toContain('会议纪要');
    expect(html).toContain('href="https://example.org/actual"');
    expect(html).not.toContain('不应展示资料全文');
    expect(html).toContain('回复未完整生成');
    expect(html).toContain('交办材料有截断');
    expect(html).toContain('校对助手未完成');
    expect(html).not.toContain('仅停止「核对助手」');
  });

  it('keeps refused work visible when the lead still gave a final reply, without showing internal errors', () => {
    const html = render([], [], { chat: {
      bot, messages: [{ ...message('asked', bot.createdAt), taskId: parent.taskId }],
      tasks: [{
        ...parent, status: 'succeeded',
        plannedDelegations: [receipt, { botId: 'other', botName: '纪要助手' }],
        delegationRefusals: [{ botId: 'other', reason: 'INTERNAL_PROVIDER_DETAIL' }],
      }],
      delegatedTasks: [{ ...child, status: 'succeeded', response: '已有结果' }],
    } });
    expect(html).toContain('未能交办');
    expect(html).toContain('纪要助手');
    expect(html).not.toContain('INTERNAL_PROVIDER_DETAIL');
    expect(html).not.toContain('停止整项任务');
  });
});

describe('chat day labels', () => {
  it('names today, yesterday and older days by the Shanghai calendar day', () => {
    expect(dayLabel('2026-10-17T00:30:00+08:00', NOW)).toBe('今天');
    // 2026-10-16T23:30+08:00 is still 15:30 UTC on the 16th: it is yesterday in Shanghai.
    expect(dayLabel('2026-10-16T15:30:00Z', NOW)).toBe('昨天');
    expect(dayLabel('2026-10-16T16:30:00Z', NOW)).toBe('今天');
    expect(dayLabel('2026-10-03T09:00:00+08:00', NOW)).toBe('10月3日');
    expect(dayLabel('2025-12-31T09:00:00+08:00', NOW)).toBe('2025年12月31日');
  });

  it('shows Shanghai clock times on both sides of midnight even with a hidden system entry', () => {
    const html = render([
      message('a', '2026-10-15T15:59:00Z'),
      message('b', '2026-10-15T16:00:00Z', 'system'),
      message('c', '2026-10-15T16:01:00Z', 'assistant'),
    ]);
    expect(html.match(/role="separator"/gu)).toHaveLength(2);
    expect(html).toContain('23:59</time>');
    expect(html).toContain('00:01</time>');
    expect(html).not.toContain('内容 b');
  });

  it('inserts one divider before the first message of each day', () => {
    const html = render([
      message('a', '2026-10-15T09:00:00+08:00'),
      message('b', '2026-10-15T18:00:00+08:00', 'assistant'),
      message('c', '2026-10-16T09:00:00+08:00'),
      message('d', '2026-10-17T08:00:00+08:00'),
    ]);
    expect(html.match(/role="separator"/g)).toHaveLength(3);
    expect(html.indexOf('10月15日')).toBeLessThan(html.indexOf('内容 a'));
    expect(html.indexOf('昨天')).toBeLessThan(html.indexOf('内容 c'));
    expect(html.indexOf('今天')).toBeLessThan(html.indexOf('内容 d'));
  });
});

describe('chat scrolling', () => {
  it('follows new content only when the reader is near the bottom', () => {
    expect(isNearBottom({ scrollHeight: 1000, scrollTop: 900, clientHeight: 100 })).toBe(true);
    expect(isNearBottom({ scrollHeight: 1000, scrollTop: 830, clientHeight: 100 })).toBe(true);
    expect(isNearBottom({ scrollHeight: 1000, scrollTop: 500, clientHeight: 100 })).toBe(false);
  });
});

describe('running task controls', () => {
  // Direction C step 2 (presence): the avatar ring says the assistant is working; each task's own row in the chat
  // carries its status and its stop button, so there is no band above the input any more.
  it('each running or queued task has its own status row and stop button in the chat', () => {
    const tasks = [
      task({ taskId: 'running', prompt: '根据今天的项目更新生成晨报', createdAt: '2026-10-17T09:59:48+08:00' }),
      task({ taskId: 'queued', status: 'queued', prompt: '整理周会纪要', createdAt: '2026-10-17T09:59:58+08:00' }),
      task({ taskId: 'done', status: 'succeeded' }),
    ];
    const html = render([message('a', '2026-10-17T09:00:00+08:00')], tasks);
    expect(html.match(/aria-label="停止这项任务"/g)).toHaveLength(2);
    expect(html).toContain('正在处理');
    expect(html).toContain('等待开始');
    expect(html).toContain('新消息会另开任务，可能先完成');
    expect(html).not.toContain('等前面的任务完成');
    expect(html).toContain('整理周会纪要');
    expect(html.match(/>改这次</gu)).toHaveLength(2);
    expect(html.match(/>另开一件</gu)).toHaveLength(2);
    expect(html).not.toContain('status-band');
  });

  it('only redirects eligible tasks, and shows what became of the old version', () => {
    const prior = { ...message('a', bot.createdAt), taskId: 'old' };
    const updated = { ...message('b', bot.createdAt), taskId: 'next' };
    const html = render([prior, updated], [
      task({ taskId: 'old', status: 'cancelled', supersededBy: 'next' }),
      task({ taskId: 'next', steerFrom: 'old', revision: 2, status: 'queued', waitingForStop: true }),
      task({ taskId: 'scheduled', origin: 'routine' }),
      task({ taskId: 'changed', actionStarted: true }),
    ]);
    expect(html).not.toContain('改这次');
    expect(html).toContain('新版要求已收到');
    expect(html).toContain('第 2 版');
    expect(html).toContain('正在停止原任务');
    expect(html).not.toContain('重新发送');
  });

  it('shows which task is being stopped and disables its button meanwhile', () => {
    const html = render([message('a', '2026-10-17T09:00:00+08:00')], [task({ taskId: 'running' })], { cancellingTaskId: 'running' });
    expect(html).toMatch(/<button[^>]*disabled[^>]*>正在停止…<\/button>/u);
  });
});

describe('command cards of a handed-off task', () => {
  const research: BotDefinition = { ...bot, botId: 'research', name: '研究', isMain: false };
  const command: CommandRun = {
    id: 'cmd', taskId: 'child', runId: 'child', botId: research.botId, origin: 'delegation', command: 'curl -sI https://example.com',
    cwd: '/tmp', reason: '核对来源', status: 'pending_approval', output: '', outputTruncated: false,
    createdAt: '2026-10-17T09:59:50+08:00', updatedAt: '2026-10-17T09:59:50+08:00',
  };
  const child = task({ taskId: 'child', botId: research.botId, botSnapshot: research, parentTaskId: 'parent', origin: 'delegation' });

  it('names the assistant whose task asked to run the command, not the chat it shows in', () => {
    for (const status of ['running', 'succeeded'] as const) {
      const parent = task({ taskId: 'parent', status, createdAt: '2026-10-17T09:59:40+08:00' });
      const messages = [
        { ...message('ask', '2026-10-17T09:59:40+08:00'), taskId: 'parent' },
        ...(status === 'succeeded' ? [{ ...message('reply', '2026-10-17T09:59:59+08:00', 'assistant'), taskId: 'parent' }] : []),
      ];
      const html = render(messages, [parent], {
        chat: { bot, messages, tasks: [parent], delegatedTasks: [child], commands: [command] },
      });
      expect(html).toContain('研究 想在你的电脑上运行命令');
      expect(html).not.toContain('主助手 想在你的电脑上运行命令');
    }
  });

  it('in the specialist chat the card is not offered again: it is decided in the chat that handed the work over', () => {
    const running = { ...child, status: 'running' as const };
    const messages = [{ ...message('handed', '2026-10-17T09:59:45+08:00'), botId: research.botId, taskId: 'child' }];
    const html = render(messages, [running], {
      bot: research, bots: [bot, research], chat: { bot: research, messages, tasks: [running], commands: [command] },
    });
    expect(html).not.toContain('允许一次');
    expect(html).toContain('这条命令在「主助手」的聊天里确认');
    const approved = render(messages, [running], {
      bot: research, bots: [bot, research],
      chat: { bot: research, messages, tasks: [running], commands: [{ ...command, status: 'running' }] },
    });
    expect(approved).toContain('这条命令在「主助手」的聊天里查看或停止');
    expect(approved).not.toContain('class="command-card');
  });
});

describe('result copy action', () => {
  it('offers copy next to the download only for saved successful results', () => {
    const html = renderToStaticMarkup(createElement(TaskArtifactLink, { task: task({ status: 'succeeded', response: '结论' }) }));
    expect(html).toContain('复制全文');
    expect(html).toContain('下载成果 Markdown');
    expect(renderToStaticMarkup(createElement(TaskArtifactLink, { task: task({ response: '部分' }) }))).toBe('');
  });
});

describe('failed hand-off in the specialist chat', () => {
  // #66: the hand-off's prompt is only its objective; resending repeats the message the assistant was handed, memo too.
  it('counts a resend of the handed message, memo included, as sending it again', () => {
    const handed = '列出风险\n\n纪要如下：周一上线，小李负责。';
    const failed = task({ taskId: 'child', status: 'failed', origin: 'delegation', parentTaskId: 'parent', prompt: '列出风险' });
    const resent = task({ taskId: 'resent', status: 'succeeded', prompt: handed, createdAt: '2026-10-17T09:59:00+08:00' });
    const messages = [{ ...message('handed', '2026-10-17T09:00:00+08:00'), content: handed, taskId: 'child' }];
    const html = render(messages, [failed, resent]);
    expect(html).toContain('这次没有完成，已重新发送。');
    expect(html).not.toContain('编辑后重发');
  });
});

describe('result copy fallback', () => {
  it('reports copied text and turns a denied or missing clipboard into a failed state', async () => {
    const written: string[] = [];
    await expect(copyText({ async writeText(value) { written.push(value); } }, '纪要')).resolves.toBe('copied');
    expect(written).toEqual(['纪要']);
    await expect(copyText({ async writeText() { throw new Error('NotAllowedError'); } }, '纪要')).resolves.toBe('failed');
    await expect(copyText(undefined, '纪要')).resolves.toBe('failed');
  });
});

describe('stopped task feedback', () => {
  it('says a cancelled task was stopped under its message when no reply was saved', () => {
    const asked = { ...message('a', '2026-10-17T09:00:00+08:00'), taskId: 'stopped' };
    const html = render([asked], [task({ taskId: 'stopped', status: 'cancelled' })]);
    expect(html).toContain('已停止');
    const replied = render(
      [asked, { ...message('b', '2026-10-17T09:01:00+08:00', 'assistant'), taskId: 'stopped' }],
      [task({ taskId: 'stopped', status: 'cancelled' })],
    );
    expect(replied).not.toContain('已停止');
  });
});

describe('failed task recovery in chat', () => {
  const asked = { ...message('a', '2026-10-17T09:00:00+08:00'), taskId: 'failed', content: '整理会议纪要' };
  const failed = task({ taskId: 'failed', status: 'failed', prompt: '整理会议纪要', error: '所有可用模型暂时不可用，请检查模型连接' });

  it('explains a failed reply under the message and offers resend, edit and model settings', () => {
    const html = render([asked], [failed]);
    expect(html).toContain('已连接的模型都没能完成这次回复');
    expect(html).toContain('重新发送');
    expect(html).toContain('编辑后重发');
    expect(html).toContain('检查模型连接');
    expect(html).toContain('role="status"');
  });

  it('shows no recovery card once a reply was saved or for routine receipts', () => {
    const replied = render([asked, { ...message('b', '2026-10-17T09:01:00+08:00', 'assistant'), taskId: 'failed' }], [failed]);
    expect(replied).not.toContain('重新发送');
    const routine = render([asked], [{ ...failed, routineResult: { summary: '已保存计划' } } as TaskRecord]);
    expect(routine).not.toContain('重新发送');
    expect(routine).not.toContain('已交给');
  });
});

describe('failed task after a resend', () => {
  it('keeps the failed task actionable when a template is used for a different resource or a new account', () => {
    const prompt = '整理本周工作';
    const asked = { ...message('a', '2026-10-17T09:00:00+08:00'), taskId: 'failed', content: prompt };
    const appSource = { connectorId: 'gitee', resource: 'acme/widgets', revision: 1 };
    const failed = task({ taskId: 'failed', status: 'failed', prompt, appSource, createdAt: '2026-10-17T01:00:00Z' });
    const later = task({ taskId: 'again', status: 'succeeded', prompt, createdAt: '2026-10-17T01:05:00Z' });
    for (const source of [undefined, { ...appSource, resource: 'acme/docs' }, { ...appSource, revision: 2 }]) {
      const html = render([asked], [failed, { ...later, appSource: source }]);
      expect(html).toContain('编辑后重发');
      expect(html).not.toContain('已重新发送');
      expect(html).toContain('acme/widgets');
      expect(html).toContain('仅限读取');
    }
    expect(render([asked], [failed, { ...later, appSource, resendOf: failed.taskId }])).toContain('已重新发送');
    expect(render([asked], [failed, { ...later, appSource, resendOf: 'unrelated' }])).toContain('编辑后重发');
  });

  it('replaces the resend buttons once the same request was sent again', () => {
    const asked = { ...message('a', '2026-10-17T09:00:00+08:00'), taskId: 'failed', content: '整理会议纪要' };
    const failed = task({ taskId: 'failed', status: 'failed', prompt: '整理会议纪要', createdAt: '2026-10-17T01:00:00Z' });
    const again = task({ taskId: 'again', status: 'succeeded', prompt: '整理会议纪要', createdAt: '2026-10-17T01:05:00Z' });
    const html = render([asked], [failed, again]);
    expect(html).toContain('已重新发送');
    expect(html).not.toContain('编辑后重发');
    const other = task({ taskId: 'other', status: 'succeeded', prompt: '别的事', createdAt: '2026-10-17T01:05:00Z' });
    expect(render([asked], [failed, other])).toContain('编辑后重发');
    // A plan's next run carries the same words but was not sent by the user: the older failure just says it did not
    // finish, and only the newest failure keeps the buttons.
    const nextRun = task({ taskId: 'next', status: 'succeeded', prompt: '整理会议纪要', createdAt: '2026-10-17T02:00:00Z', origin: 'routine' });
    const planned = render([asked], [failed, nextRun]);
    expect(planned).toContain('这次没有完成。');
    expect(planned).not.toContain('已重新发送');
    expect(planned).not.toContain('编辑后重发');
  });
});

describe('failed reply after a saved operation', () => {
  const asked = { ...message('a', '2026-10-17T09:00:00+08:00'), taskId: 'failed', content: '创建一个会议助手' };
  const failed = task({ taskId: 'failed', status: 'failed', prompt: '创建一个会议助手', error: '模型调用预算已用完' });

  it('does not offer to send a creation again once the Bot exists, and links to it instead', () => {
    const created: BotDefinition = { ...bot, botId: 'new', name: '会议助手', isMain: false };
    const props: ChatMessagesProps = {
      bot, bots: [bot, created], chat: { bot, messages: [asked], tasks: [{ ...failed, createdBotId: 'new' }] },
      taskSteps: {}, deltas: {}, now: NOW,
      onDraft() {}, onOpenBot() {}, onOpenRoutines() {}, onRetry() {}, onResend() {},
      onOpenModels() {}, async onConfirmProposal() {}, async onDismissProposal() {}, onCancelTask() {},
    };
    const html = renderToStaticMarkup(createElement(ChatMessages, props));
    expect(html).not.toContain('重新发送');
    expect(html).not.toContain('编辑后重发');
    expect(html).toContain('会议助手');
    // Names sit in 「」 like everywhere else in the chat, not padded with spaces.
    expect(html).toContain('「会议助手」已创建');
    expect(html).toContain('打开「会议助手」的聊天');
    // A reply that did create it links the same way.
    const reply = { ...message('r', '2026-10-17T09:01:00+08:00'), role: 'assistant' as const, taskId: 'made', content: '已创建' };
    const made = task({ taskId: 'made', status: 'succeeded', prompt: '创建一个会议助手', createdBotId: 'new' });
    const linked = renderToStaticMarkup(createElement(ChatMessages, { ...props, chat: { bot, messages: [reply], tasks: [made] } }));
    expect(linked).toContain('打开「会议助手」的聊天');
  });

  it('does not offer to delegate again once the sub-task was handed over', () => {
    const delegated = { ...failed, delegationResult: { childTaskId: 'child', botId: 'pro', botName: '研究助手' } };
    const html = render([asked], [delegated]);
    expect(html).not.toContain('重新发送');
    expect(html).not.toContain('编辑后重发');
    expect(html).toContain('已交给');
    expect(html).toContain('研究助手');
  });
});

// 2026-10-27: a chat loads its latest page; the reader can ask for earlier messages up to the API's most.
describe('earlier messages', () => {
  const page = (count: number) => Array.from({ length: count }, (_, index) =>
    ({ ...message(`m${index}`, '2026-10-17T09:00:00+08:00'), content: `第 ${index} 条` }));
  const withMore = (count: number, extra: Partial<ChatMessagesProps>) => renderToStaticMarkup(createElement(ChatMessages, {
    bot, bots: [bot], chat: { bot, messages: page(count), tasks: [], hasMore: true }, taskSteps: {}, deltas: {}, now: NOW,
    onDraft() {}, onOpenBot() {}, onOpenRoutines() {}, onRetry() {}, onResend() {}, onOpenModels() {},
    async onConfirmProposal() {}, async onDismissProposal() {}, onCancelTask() {}, ...extra,
  }));

  it('offers to show earlier messages while more can be loaded, and says where it stops after that', () => {
    const more = withMore(200, { onShowEarlier() {} });
    expect(more).toContain('>显示更早的消息<');
    expect(more).toContain('已显示最近 200 条');
    const limit = withMore(1000, { onShowEarlier() {} });
    expect(limit).not.toContain('显示更早的消息');
    expect(limit).toContain('仅显示最近 1000 条消息');
    expect(render([message('a', '2026-10-17T09:00:00+08:00')], [], { onShowEarlier() {} })).not.toContain('显示更早的消息');
  });
});
