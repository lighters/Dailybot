import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ActionProposal, BotDefinition, TaskRecord } from '../src/contracts/domain';
import { deliverableTitle, isDeliverable, type Deliverable } from '../src/contracts/deliverable';
import { DeliverableCard, pointsAtDraft } from '../web/src/Deliverable';
import { ResultsPanel } from '../web/src/ResultsPanel';
import { BotDetails } from '../web/src/BotDetails';
import { savable } from '../web/src/GroupConversation';

const bot = { botId: 'b', name: '助手', isMain: true } as BotDefinition;
function task(response: string, status: TaskRecord['status'] = 'succeeded'): TaskRecord {
  return {
    taskId: 't/1', runId: 'r', botId: 'b', revision: 1, prompt: '整理', botSnapshot: bot, history: [], status, response,
    phase: '完成', maxRequests: 12, delayMs: 0, createdAt: '2026-10-18T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z',
  };
}

const MINUTES = '# 周会纪要\n\n## 决策\n- 周一上线帮助页\n\n## 待办\n- 小李：截图（日期待核）';

describe('what counts as a deliverable', () => {
  it('treats structured or long replies as deliverables and chat replies as conversation', () => {
    expect(isDeliverable(MINUTES)).toBe(true);
    expect(isDeliverable('| 项目 | 负责人 |\n|---|---|\n| 帮助页 | 小李 |')).toBe(true);
    expect(isDeliverable('- 一\n- 二\n- 三')).toBe(true);
    expect(isDeliverable('长'.repeat(400))).toBe(true);
    expect(isDeliverable('你好！有什么可以帮你？')).toBe(false);
    expect(isDeliverable('- 一\n- 二')).toBe(false);
  });

  it('titles a deliverable by its first heading, else its first line', () => {
    expect(deliverableTitle(MINUTES)).toBe('周会纪要');
    expect(deliverableTitle('第一行说明\n- a\n- b\n- c')).toBe('第一行说明');
    expect(deliverableTitle(`${'很'.repeat(60)}\n- a`).length).toBeLessThanOrEqual(41);
  });
});

describe('result card in chat', () => {
  it('shows title, length, copy and download for a deliverable', () => {
    const html = renderToStaticMarkup(createElement(DeliverableCard, { task: task(MINUTES) }));
    expect(html).toContain('周会纪要');
    expect(html).toContain(`${MINUTES.length} 字`);
    expect(html).toContain('>复制<');
    expect(html).toContain('/api/tasks/t%2F1/artifact');
  });

  it('downloads the deliverable under its own name and keeps the work record separate', () => {
    const html = renderToStaticMarkup(createElement(DeliverableCard, { task: task(MINUTES) }));
    expect(html).toContain('download="周会纪要-20261018.md"');
    expect(html).toContain('/api/tasks/t%2F1/record');
    expect(html).toContain('导出工作记录');
  });

  // Direction C step 3, option 1 (docs/design/directions/c3-result-actions.html): two actions and 更多.
  const DELIVERABLE: Deliverable = { id: 'dlv:t/1', botId: 'b', taskId: 't/1', title: '周会纪要', version: 1, rootId: 'dlv:t/1',
    createdAt: '2026-10-18T00:00:00Z' };
  const ALL_ACTIONS = {
    onSchedule() {}, onRevise() {}, onReview() {}, onSaveToLibrary() {}, onSave: async () => {},
  };
  const card = (deliverable = DELIVERABLE) => renderToStaticMarkup(createElement(DeliverableCard, {
    task: task(MINUTES), deliverable, ...ALL_ACTIONS,
  }));
  const footer = (html: string) => html.slice(0, html.indexOf('role="menu"'));
  const menu = (html: string) => html.slice(html.indexOf('role="menu"'));

  it('keeps 复制 and 继续修改 in the footer and puts the rest under 更多', () => {
    const html = card();
    expect(footer(html)).toContain(`成果候选 · ${MINUTES.length} 字`);
    expect(footer(html)).toContain('>复制<');
    expect(footer(html)).toMatch(/class="[^"]*primary[^"]*"[^>]*>继续修改</u);
    expect(footer(html)).toMatch(/aria-haspopup="menu"[^>]*>更多/u);
    const moved = [
      '下载 Markdown', '下载文档（HTML，可打印成 PDF）', '存入资料', '按此方式定时做', '预览与版本', '导出工作记录',
    ];
    for (const action of moved) {
      expect(footer(html)).not.toContain(action);
      expect(menu(html)).toContain(action);
    }
    expect(html).toMatch(/<div[^>]*role="menu"[^>]*hidden/u);
  });

  it('offers 保存为成果 beside a candidate and 不算成果 only in the menu', () => {
    const candidate = card();
    expect(footer(candidate)).toContain('>保存为成果<');
    expect(menu(candidate)).toContain('不算成果');
    expect(candidate).not.toContain('取消成果');
    const saved = card({ ...DELIVERABLE, excluded: false });
    expect(footer(saved)).toContain(`成果 · ${MINUTES.length} 字`);
    expect(saved).not.toContain('保存为成果');
    expect(menu(saved)).toContain('不算成果');
  });

  it('names each action once', () => {
    const html = card();
    const actions = ['继续修改', '预览与版本', '存入资料', '按此方式定时做', '导出工作记录', '不算成果'];
    for (const action of actions) {
      expect(html.split(`>${action}<`).length - 1).toBe(1);
    }
  });

  it('shows no result card on a confirmation that a plan was saved', () => {
    // Found on real data: a saved-routine confirmation lists its schedule as bullets but already has a plan receipt.
    const confirmation = '已创建定时计划「会议准备」。\n\n- **时间**：工作日 18:45\n- **内容**：提醒准备议程\n- **方式**：在本聊天回复';
    const saved = { ...task(confirmation), routineResult: { action: 'create', routineId: 'r', summary: '已创建' } } as TaskRecord;
    expect(renderToStaticMarkup(createElement(DeliverableCard, { task: saved }))).toBe('');
  });

  // A skill draft or a role change keeps its text on the card, so the one-line reply under it is not a result.
  // Any other card (a hand-off, a memory) can come with a short answer worth keeping.
  it('offers nothing to save under a short reply to a draft card, but keeps it for a short answer with another card', () => {
    const card = (taskId: string, tool: ActionProposal['tool']) => ({
      proposalId: `p-${tool}`, runId: 'r', taskId, botId: 'b', tool, args: {}, instruction: '以后', summary: 's',
      status: 'pending' as const, createdAt: '2026-10-26T00:00:00Z', updatedAt: '2026-10-26T00:00:00Z',
    });
    const reply = task('已生成职责修改提议，点“更新职责”后生效。');
    const render = (pointsAt: boolean) =>
      renderToStaticMarkup(createElement(DeliverableCard, { task: reply, onSave: async () => {}, pointsAtDraft: pointsAt }));
    expect(pointsAtDraft([card(reply.taskId, 'update_profile')], reply.taskId)).toBe(true);
    expect(pointsAtDraft([card(reply.taskId, 'create_skill')], reply.taskId)).toBe(true);
    // A goal card's reply only says to press 创建目标; the goal is kept by the card, not as a result.
    expect(pointsAtDraft([card(reply.taskId, 'create_goal')], reply.taskId)).toBe(true);
    expect(pointsAtDraft([card(reply.taskId, 'delegate_to_bot'), card('other', 'create_skill')], reply.taskId)).toBe(false);
    expect(render(true)).toBe('');
    expect(render(false)).toContain('保存为成果');
  });

  it('shows nothing for a short chat reply or an unfinished task', () => {
    expect(renderToStaticMarkup(createElement(DeliverableCard, { task: task('你好！') }))).toBe('');
    expect(renderToStaticMarkup(createElement(DeliverableCard, { task: task(MINUTES, 'running') }))).toBe('');
  });
});

// Issue #71: the model stopped at the request's output cap; the reply and any result made from it are incomplete.
describe('a reply cut at the output cap', () => {
  const NOTICE = '回复在输出上限处被截断';
  const cutTask = (response: string) => ({ ...task(response), responseTruncated: true as const });
  const card = (record: TaskRecord) =>
    renderToStaticMarkup(createElement(DeliverableCard, { task: record, onSave: async () => {} }));

  it('says so on the result card and still offers 保存为成果', () => {
    const cut = card(cutTask(MINUTES));
    expect(cut).toContain(`成果候选 · ${MINUTES.length} 字`);
    expect(cut).toContain(NOTICE);
    expect(cut).toContain('>保存为成果<');
    expect(card(task(MINUTES))).not.toContain(NOTICE);
  });

  it('says so beside the save action of a short cut reply, which has no card of its own', () => {
    const short = card(cutTask('风险有两点：第一'));
    expect(short).toContain(NOTICE);
    expect(short).toContain('>保存为成果<');
  });

  // A history full of cut replies must not read every notice aloud as the chat loads: the note is plain text.
  it('is plain text, not a live region', () => {
    expect(card(cutTask(MINUTES))).not.toContain('role="status"');
    expect(card(cutTask('风险有两点：第一'))).not.toContain('role="status"');
  });

  it('marks the saved result in the results panel', () => {
    const listing = { id: 'dlv:t/1', botId: 'b', taskId: 't/1', title: '周会纪要', version: 1, rootId: 'dlv:t/1',
      createdAt: '2026-10-18T00:00:00Z', botName: '助手', excluded: false as const };
    const panel = (truncated?: true) => renderToStaticMarkup(createElement(ResultsPanel, {
      deliverables: [{ ...listing, ...(truncated ? { truncated } : {}) }], query: '', onQuery() {}, onOpen() {},
    }));
    expect(panel(true)).toContain('内容已截断，文档不完整');
    expect(panel()).not.toContain('内容已截断，文档不完整');
  });
});

describe('schedule from a result', () => {
  it('offers 按此方式定时做 on a result card when the chat can schedule', () => {
    const html = renderToStaticMarkup(createElement(DeliverableCard, { task: task(MINUTES), onSchedule() {} }));
    expect(html).toContain('按此方式定时做');
    expect(renderToStaticMarkup(createElement(DeliverableCard, { task: task(MINUTES) }))).not.toContain('按此方式定时做');
  });

  it('opens the routine form pre-filled from the result, with where results go and when it cannot run', () => {
    const draft = { name: '周会纪要', prompt: '把下面的会议记录整理成待办' };
    const props = {
      bot: { ...bot, status: 'active' as const }, tasks: [], onCancelTask() {}, routineDraft: draft,
    };
    const html = renderToStaticMarkup(createElement(BotDetails, props));
    expect(html).toContain('value="周会纪要"');
    expect(html).toContain('把下面的会议记录整理成待办</textarea>');
    expect(html).toContain('计划由这台电脑上的 Dailybot 执行，结果发回这个聊天');
    expect(html).toContain('电脑睡眠、关机或 Dailybot 没在运行时不会执行');
    expect(html).toContain('恢复后错过的只补跑一次');
  });

  it('shows which result the plan is bound to and lets the user choose frozen or latest material', () => {
    const draft = {
      name: '项目晨报', prompt: '把期限改为10月23日，其余保持上一版',
      source: { taskId: 't1', title: '项目晨报', createdAt: '2026-10-18T09:17:00Z', snapshotNotes: 2 },
    };
    const props = {
      bot: { ...bot, status: 'active' as const }, tasks: [], onCancelTask() {}, routineDraft: draft,
    };
    const html = renderToStaticMarkup(createElement(BotDetails, props));
    expect(html).toContain('基于成果《项目晨报》');
    expect(html).toContain('10月18日 17:17');
    expect(html).toContain('固定当时的 2 篇资料快照');
    expect(html).toContain('每次读取这个助手的最新资料');
    expect(html).toContain('name="routine-materials"');
  });
});

describe('routine entries bound to a result', () => {
  it('say which result and material mode each plan runs on', async () => {
    const { RoutineEntry } = await import('../web/src/BotDetails');
    const routine = {
      id: 'r1', name: '项目晨报', prompt: '重新生成晨报', paused: false, revision: 1,
      schedule: { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [1, 2, 3, 4, 5], times: ['09:00'] },
      source: { taskId: 't1', materials: 'snapshot' as const, title: '项目晨报' },
    };
    const html = renderToStaticMarkup(createElement(RoutineEntry, {
      routine, disabled: false, onToggle() {}, onEdit() {}, onDelete() {},
    }));
    expect(html).toContain('基于成果《项目晨报》');
    expect(html).toContain('固定当时的资料快照');
    const latest = renderToStaticMarkup(createElement(RoutineEntry, {
      routine: { ...routine, source: { ...routine.source, materials: 'latest' as const } },
      disabled: false, onToggle() {}, onEdit() {}, onDelete() {},
    }));
    expect(latest).toContain('每次读取最新资料');
  });
});

it('a short reply with a horizontal rule is a chat turn, while a real table is still a deliverable', () => {
  expect(isDeliverable('已生成待确认的记忆卡：\n\n---\n\n点确认后我会记住。')).toBe(false);
  expect(isDeliverable('| 名称 | 状态 |\n|---|---|\n| 晨报 | 运行中 |')).toBe(true);
  expect(isDeliverable('名称 | 状态\n--- | ---\n晨报 | 运行中')).toBe(true);
});

describe('a reply that only asked a question card', () => {
  it('offers no 保存为成果 in the chat or in a group', () => {
    const asked = { ...task('请在卡片里回答。'), questionId: 'question_1' };
    const onSave = async () => undefined;
    expect(renderToStaticMarkup(createElement(DeliverableCard, { task: asked, onSave }))).not.toContain('保存为成果');
    expect(renderToStaticMarkup(createElement(DeliverableCard, { task: task('请在卡片里回答。'), onSave }))).toContain('保存为成果');
    expect(savable({ ...asked, origin: 'group' })).toBe(false);
    expect(savable({ ...task('本周进展：发布排期已定。'), origin: 'group' })).toBe(true);
  });
});
