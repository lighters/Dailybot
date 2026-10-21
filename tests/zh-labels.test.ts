import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition } from '../src/contracts/domain';
import { BotDetails, type AssistantSection } from '../web/src/BotDetails';
import { PANEL_SECTIONS } from '../web/src/panel';

const main: BotDefinition = {
  botId: 'main', ownerId: 'o', name: 'Daily', purpose: '工作伙伴', profileVersion: 1, status: 'active', pinned: false,
  hidden: false, isMain: true, color: '#168a83', createdAt: '2026-10-18T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z',
};
// Issue #1 (G7): the details panel mixed English section names into a Chinese interface.
const ENGLISH_LABELS = [
  'Assistant workspace', 'MAIN ASSISTANT', 'YOUR ASSISTANT', '>Details<', '>Library<', '>Computer<', 'Routines', 'Tasks', 'WELCOME',
];
const SECTIONS: AssistantSection[] = ['plans', 'library', 'assistant'];
const render = (bot: BotDefinition, section: AssistantSection) =>
  renderToStaticMarkup(createElement(BotDetails, { bot, tasks: [], section, onCancelTask() {} }));

describe('interface language', () => {
  it('names the panel sections and their content in Chinese', () => {
    expect(PANEL_SECTIONS.map(section => section.title)).toEqual(['成果', '计划', '资料', '助手详情']);
    const all = SECTIONS.map(section => render(main, section)).join('');
    for (const label of ['主助手', '电脑', '例行任务', '能力']) expect(all).toContain(label);
    for (const label of ENGLISH_LABELS) expect(all).not.toContain(label);
    expect(render({ ...main, isMain: false }, 'assistant')).toContain('专业助手');
  });
});

describe('division of work', () => {
  it('explains what the main assistant and a specialist each do, and what a specialist can see', () => {
    expect(render(main, 'assistant')).toContain('接收你的目标，可以把明确的子任务交给专业助手');
    expect(render({ ...main, isMain: false }, 'assistant')).toContain('只看到那次的目标和资料，不读你和主助手的聊天');
  });
});
