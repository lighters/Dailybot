import { describe, expect, it } from 'vitest';
import { capabilityList, linkNeedsWeb } from '../web/src/capability-view';

function states(list: ReturnType<typeof capabilityList>) {
  return Object.fromEntries(list.map(item => [item.label, item.state]));
}

describe('capability list', () => {
  it('says what a Bot can do now, what needs turning on, and what is not connected', () => {
    const off = states(capabilityList({ web: false, webSearch: 'unconfigured', isMain: false }));
    expect(off).toMatchObject({
      '整理、写作和总结': 'available',
      '读取你给出的网页': 'off',
      '搜索网页': 'missing',
      '例行任务': 'available',
      '日历、文档、邮件等工作应用': 'missing',
      '操作电脑和浏览器': 'missing',
    });
    expect(off['交给专业 Bot']).toBeUndefined();

    const on = states(capabilityList({ web: true, webSearch: 'configured', isMain: true }));
    expect(on['读取你给出的网页']).toBe('available');
    expect(on['搜索网页']).toBe('available');
    expect(on['交给专业 Bot']).toBe('available');
    expect(states(capabilityList({ web: false, webSearch: 'configured', isMain: false }))['搜索网页']).toBe('off');
  });
});

describe('link hint', () => {
  it('flags a message with a link only when the Bot cannot read web pages', () => {
    expect(linkNeedsWeb('帮我总结 https://example.com/report', false)).toBe(true);
    expect(linkNeedsWeb('帮我总结 https://example.com/report', true)).toBe(false);
    expect(linkNeedsWeb('帮我总结这段文字', false)).toBe(false);
  });
});
