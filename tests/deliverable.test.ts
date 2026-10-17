import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition, TaskRecord } from '../src/contracts/domain';
import { DeliverableCard, deliverableTitle, isDeliverable } from '../web/src/Deliverable';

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
    expect(html).toContain('复制全文');
    expect(html).toContain('/api/tasks/t%2F1/artifact');
  });

  it('shows no result card on a confirmation that a plan was saved', () => {
    // Found on real data: a saved-routine confirmation lists its schedule as bullets but already has a plan receipt.
    const confirmation = '已创建定时计划「会议准备」。\n\n- **时间**：工作日 18:45\n- **内容**：提醒准备议程\n- **方式**：在本聊天回复';
    const saved = { ...task(confirmation), routineResult: { action: 'create', routineId: 'r', summary: '已创建' } } as TaskRecord;
    expect(renderToStaticMarkup(createElement(DeliverableCard, { task: saved }))).toBe('');
  });

  it('shows nothing for a short chat reply or an unfinished task', () => {
    expect(renderToStaticMarkup(createElement(DeliverableCard, { task: task('你好！') }))).toBe('');
    expect(renderToStaticMarkup(createElement(DeliverableCard, { task: task(MINUTES, 'running') }))).toBe('');
  });
});
