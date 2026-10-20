import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition } from '../src/contracts/domain';
import { BotDetails } from '../web/src/BotDetails';

const main: BotDefinition = {
  botId: 'main', ownerId: 'o', name: 'Daily', purpose: '工作伙伴', profileVersion: 1, status: 'active', pinned: false,
  hidden: false, isMain: true, color: '#168a83', createdAt: '2026-10-18T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z',
};
// Issue #1 (G7): the details panel mixed English section names into a Chinese interface.
const ENGLISH_LABELS = [
  'Assistant workspace', 'MAIN ASSISTANT', 'YOUR ASSISTANT', '>Details<', '>Library<', '>Computer<', 'Routines', 'Tasks', 'WELCOME',
];

describe('interface language', () => {
  it('names the details panel, tabs and sections in Chinese', () => {
    const html = renderToStaticMarkup(createElement(BotDetails, { bot: main, tasks: [], onClose() {} }));
    for (const label of ['助手详情', '主助手', '概览', '资料', '电脑', '例行任务', '能力']) expect(html).toContain(label);
    for (const label of ENGLISH_LABELS) expect(html).not.toContain(label);
    const specialistBot = { ...main, isMain: false };
    const specialist = renderToStaticMarkup(createElement(BotDetails, { bot: specialistBot, tasks: [], onClose() {} }));
    expect(specialist).toContain('专业助手');
  });
});

describe('division of work', () => {
  it('explains what the main assistant and a specialist each do, and what a specialist can see', () => {
    const mainHtml = renderToStaticMarkup(createElement(BotDetails, { bot: main, tasks: [], onClose() {} }));
    expect(mainHtml).toContain('接收你的目标，可以把明确的子任务交给专业助手');
    const specialistBot = { ...main, isMain: false };
    const specialist = renderToStaticMarkup(createElement(BotDetails, { bot: specialistBot, tasks: [], onClose() {} }));
    expect(specialist).toContain('只看到那次的目标和资料，不读你和主助手的聊天');
  });
});

describe('details tab chosen from the header', () => {
  it('opens on the tab the header entry asked for, and keeps its own choice when none is given', () => {
    const library = renderToStaticMarkup(createElement(BotDetails, { bot: main, tasks: [], onClose() {}, tab: 'Library' }));
    expect(library).toContain('<button aria-pressed="true">资料</button>');
    expect(library).not.toContain('例行任务');
    const own = renderToStaticMarkup(createElement(BotDetails, { bot: main, tasks: [], onClose() {} }));
    expect(own).toContain('<button aria-pressed="true">概览</button>');
  });
});
