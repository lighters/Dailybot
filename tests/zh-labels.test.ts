import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition } from '../src/contracts/domain';
import { BotDetails } from '../web/src/BotDetails';
import { PANEL_SECTIONS } from '../web/src/panel';

const main: BotDefinition = {
  botId: 'main', ownerId: 'o', name: 'Daily', purpose: '工作伙伴', profileVersion: 1, status: 'active', pinned: false,
  hidden: false, isMain: true, color: '#168a83', createdAt: '2026-10-18T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z',
};
// Issue #1 (G7): the details panel mixed English section names into a Chinese interface.
const ENGLISH_LABELS = [
  'Assistant workspace', 'MAIN ASSISTANT', 'YOUR ASSISTANT', '>Details<', '>Library<', '>Computer<', 'Routines', 'Tasks', 'WELCOME',
];
const render = (bot: BotDefinition) => renderToStaticMarkup(createElement(BotDetails, { bot, tasks: [], onCancelTask() {} }));

describe('interface language', () => {
  it('names the panel sections and the assistant page in Chinese', () => {
    expect(PANEL_SECTIONS.map(section => section.title)).toEqual(['助手详情', '群聊详情', '成果', '待处理', '目标']);
    const html = render(main);
    for (const label of ['主助手', '计划', '资料', '能力', '电脑', '最近运行']) expect(html).toContain(label);
    for (const label of ENGLISH_LABELS) expect(html).not.toContain(label);
    expect(render({ ...main, isMain: false })).toContain('专业助手');
  });
});

describe('division of work', () => {
  it('explains what the main assistant and a specialist each do, and what a specialist can see', () => {
    expect(render(main)).toContain('接收你的目标，可以把明确的子任务交给专业助手');
    expect(render({ ...main, isMain: false })).toContain('只看到那次的目标和资料，不读你和主助手的聊天');
  });
});
