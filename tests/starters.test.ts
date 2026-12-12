import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition } from '../src/contracts/domain';
import { ChatMessages, type ChatMessagesProps } from '../web/src/ChatMessages';
import { firstPlaceholder, startersFor, withAppMaterial, workExamples } from '../web/src/starters';

function bot(patch: Partial<BotDefinition> = {}): BotDefinition {
  return {
    botId: 'b', ownerId: 'o', name: '助手', purpose: '根据用户任务提供工作协助', profileVersion: 1, status: 'active',
    pinned: false, hidden: false, isMain: false, color: '#168a83', createdAt: '2026-10-18T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z',
    ...patch,
  };
}

describe('starter tasks', () => {
  it('match the Bot role from its name or purpose', () => {
    expect(startersFor(bot({ name: '会议助手', purpose: '帮助准备会议、整理纪要和行动项' })).map(s => s.label))
      .toEqual(['整理会议纪要', '准备一场会议', '写会后跟进']);
    expect(startersFor(bot({ name: '研究助手', purpose: '整理项目资料、提取来源与待核问题' }))[0].label).toBe('整理一份资料');
    expect(startersFor(bot({ name: 'Daily', isMain: true }))[0].label).toBe('准备会前简报');
    expect(startersFor(bot()).map(s => s.label)).toContain('交代一件事');
  });

  it('give every starter a concrete input to fill in', () => {
    for (const role of [bot({ name: '会议助手' }), bot({ name: '研究助手' }), bot({ isMain: true }), bot()]) {
      for (const starter of startersFor(role)) expect(firstPlaceholder(starter.draft)).toBeDefined();
    }
  });

  it('replaces only unedited onboarding fields when an application supplies the source', () => {
    for (const { request, field } of workExamples) {
      const draft = `${request}\n\n${field}`;
      expect(firstPlaceholder(draft)).toEqual([request.length + 2, draft.length]);
      expect(withAppMaterial(draft)).toBe(request);
      expect(withAppMaterial(draft + ' 补充背景')).toBe(draft + ' 补充背景');
      expect(withAppMaterial(request + '\n\n我的材料')).toBe(request + '\n\n我的材料');
    }
  });

  it('locate the first placeholder so it can be selected and replaced', () => {
    const text = '整理成待办：\n\n【粘贴会议记录】\n其他【补充】';
    const range = firstPlaceholder(text);
    expect(range).toBeDefined();
    expect(text.slice(range![0], range![1])).toBe('【粘贴会议记录】');
    expect(firstPlaceholder('没有占位')).toBeUndefined();
  });
});

describe('welcome starters', () => {
  function render(target: BotDefinition, extra: Partial<ChatMessagesProps> = {}): string {
    const props: ChatMessagesProps = {
      bot: target, bots: [target], chat: { bot: target, messages: [], tasks: [] }, taskSteps: {}, deltas: {},
      onDraft() {}, onOpenBot() {}, onOpenRoutines() {}, onRetry() {}, onResend() {},
      onOpenModels() {}, async onConfirmProposal() {}, async onDismissProposal() {}, onCancelTask() {}, ...extra,
    };
    return renderToStaticMarkup(createElement(ChatMessages, props));
  }

  it('introduces the assistant by name in the chat instead of a modal', () => {
    expect(render(bot({ name: 'Daily', isMain: true }))).toContain('今天，想推进哪件事？');
  });

  it('shows the onboarding welcome only for the main assistant while unconfigured, and never offers a fake simulation mode', () => {
    const daily = bot({ name: 'Daily', isMain: true });
    const onboarding = render(daily, { mode: 'unconfigured', onSkipOnboarding() {} });
    expect(onboarding).toContain('让 Daily 开始为你工作');
    expect(onboarding).toMatch(/<button[^>]*>连接模型服务<\/button>/u);
    expect(onboarding).toMatch(/<button[^>]*>稍后设置<\/button>/u);
    expect(onboarding).not.toContain('先用模拟模式看看');
    const unavailable = render(daily, {
      mode: 'unavailable',
      availability: { mode: 'unavailable', canRun: false, reason: '模型服务超时' },
    });
    expect(unavailable).toContain('connect-card-unavailable');
    expect(unavailable).toMatch(/<button[^>]*>检查模型服务<\/button>/u);
    for (const html of [
      render(daily, { mode: 'live' }),
      // Unknown until /api/status answers: a connected user must not see the onboarding card flash.
      render(daily, { mode: '' }),
      render(daily, { mode: 'simulation' }),
      render(daily, { mode: 'unconfigured', onboardingSkipped: true }),
      render(bot({ name: '会议助手' }), { mode: 'unconfigured' }),
    ]) expect(html).not.toContain('让 Daily 开始为你工作');
  });

  it('shows role starters and keeps assistant creation in the rail', () => {
    const meeting = render(bot({ name: '会议助手', purpose: '帮助准备会议、整理纪要和行动项' }));
    expect(meeting).toContain('整理会议纪要');
    expect(meeting).not.toContain('创建专属助手');
    expect(render(bot({ name: 'Daily', isMain: true }))).not.toContain('创建专属助手');
    expect(startersFor(bot({ isMain: true })).map(s => s.label))
      .toEqual(['准备会前简报', '整理会议纪要', '跟进未完成的行动项']);
  });
});

describe('placeholder detection', () => {
  it('only treats the starter templates’ own fields as unfilled, not ordinary 【】 text', () => {
    expect(firstPlaceholder('请总结【项目周报】里的三个重点')).toBeUndefined();
    expect(firstPlaceholder('把下面的会议记录整理成待办。\n\n【粘贴会议记录】')).toBeDefined();
    expect(firstPlaceholder('主题：【会议主题】')).toEqual([3, 9]);
  });
});
