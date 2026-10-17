import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition } from '../src/contracts/domain';
import { BotDetails } from '../web/src/BotDetails';
import { Onboarding } from '../web/src/Onboarding';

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
    const html = renderToStaticMarkup(createElement(BotDetails, { bot: main, tasks: [], onClose() {}, onUpdated() {} }));
    for (const label of ['助手详情', '主助手', '概览', '资料', '运行设备', '例行任务', '工作记录']) expect(html).toContain(label);
    for (const label of ENGLISH_LABELS) expect(html).not.toContain(label);
    const specialistBot = { ...main, isMain: false };
    const specialist = renderToStaticMarkup(createElement(BotDetails, { bot: specialistBot, tasks: [], onClose() {}, onUpdated() {} }));
    expect(specialist).toContain('专业助手');
  });

  it('welcomes in Chinese', () => {
    const html = renderToStaticMarkup(createElement(Onboarding, { onCreate() {}, onConnect() {}, onDismiss() {} }));
    expect(html).toContain('欢迎使用 Dailybot');
    expect(html).not.toContain('WELCOME');
  });
});
