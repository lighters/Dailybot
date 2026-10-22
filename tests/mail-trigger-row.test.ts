import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RoutineEntry } from '../web/src/BotDetails';
import { MAIL_BUDGET_WAIT } from '../src/routines/triggers.js';

const PROMPT = '把新到的会议邮件整理成纪要';
describe('mail trigger · plan row', () => {
  const noop = () => undefined;
  const plan = {
    id: 'p', name: '会议纪要', prompt: PROMPT, paused: false, revision: 1, lastTaskId: 't',
    schedule: { kind: 'once' as const, at: '2026-10-23T01:00:00Z' },
    trigger: { source: 'imap' as const, mailbox: 'INBOX', to: '+minutes' },
  };
  const lastTask = { taskId: 't', botId: 'b', prompt: PROMPT, status: 'succeeded', createdAt: '2026-10-23T01:00:00Z' };

  it('says which mail it waits for, keeps its switch after a run, and is not read as a finished one-time plan', () => {
    const row = renderToStaticMarkup(createElement(RoutineEntry, {
      routine: { ...plan, mailStatus: { checkedAt: '2026-10-23T01:05:00Z' } }, lastTask,
      disabled: false, onToggle: noop, onEdit: noop, onDelete: noop,
    } as Parameters<typeof RoutineEntry>[0]));
    expect(row).toContain('等邮件：收件箱 · 收件人 +minutes');
    expect(row).toContain('上次检查');
    expect(row).toContain('role="switch"');
    expect(row).not.toContain('已完成');
  });

  it('shows a failed check as a passing note and a paused plan with its reason', () => {
    const failing = renderToStaticMarkup(createElement(RoutineEntry, {
      routine: { ...plan, mailStatus: { checkedAt: '2026-10-23T01:05:00Z', lastPollError: '这次没能检查邮箱，5 分钟后再试' } },
      disabled: false, onToggle: noop, onEdit: noop, onDelete: noop,
    } as Parameters<typeof RoutineEntry>[0]));
    expect(failing).toContain('这次没能检查邮箱');
    const paused = renderToStaticMarkup(createElement(RoutineEntry, {
      routine: { ...plan, paused: true, lastError: '邮箱文件夹「INBOX」已不再授权给这个助手，计划已暂停；重新授权后再恢复' },
      disabled: false, onToggle: noop, onEdit: noop, onDelete: noop,
    } as Parameters<typeof RoutineEntry>[0]));
    expect(paused).toContain('已不再授权');
    expect(paused).toContain('已暂停');
  });

  it('says the mail waits for budget, not that a missed run will be made up', () => {
    const row = renderToStaticMarkup(createElement(RoutineEntry, {
      routine: { ...plan, lastError: MAIL_BUDGET_WAIT }, disabled: false, onToggle: noop, onEdit: noop, onDelete: noop,
    } as Parameters<typeof RoutineEntry>[0]));
    expect(row).toContain(MAIL_BUDGET_WAIT);
    expect(row).not.toContain('补跑');
  });
});
