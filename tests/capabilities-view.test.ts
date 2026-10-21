import { describe, expect, it } from 'vitest';
import { capabilityList, linkNeedsWeb } from '../web/src/capability-view';

function states(list: ReturnType<typeof capabilityList>) {
  return Object.fromEntries(list.map(item => [item.label, item.state]));
}

describe('capability list', () => {
  it('says what a Bot can do now, what needs turning on, and what is not connected', () => {
    const exa = { state: 'available' as const, name: 'Exa 公共搜索（免费，境外服务，需要能访问外网）' };
    const off = states(capabilityList({ web: false, webSearch: exa, isMain: false }));
    expect(off).toMatchObject({
      '整理、写作和总结': 'available',
      '读取你给出的网页': 'off',
      '搜索网页': 'off',
      '例行任务': 'available',
      '日历、文档、邮件': 'missing',
      '操作电脑和浏览器': 'missing',
    });
    expect(off['交给专业 Bot']).toBeUndefined();

    const on = capabilityList({ web: true, webSearch: exa, isMain: true });
    expect(states(on)['读取你给出的网页']).toBe('available');
    expect(states(on)['搜索网页']).toBe('available');
    expect(on.find(item => item.label === '搜索网页')?.note).toBe('使用 Exa 公共搜索（免费，境外服务，需要能访问外网）');
    expect(states(on)['交给专业 Bot']).toBe('available');

    const failed = capabilityList({ web: true, webSearch: { ...exa, lastFailed: true }, isMain: false });
    expect(failed.find(item => item.label === '搜索网页')?.note).toBe(
      '使用 Exa 公共搜索（免费，境外服务，需要能访问外网）（上次搜索没有成功）'
    );

    const none = capabilityList({ web: true, webSearch: { state: 'unavailable' }, isMain: false });
    expect(none.find(item => item.label === '搜索网页')).toEqual({
      label: '搜索网页',
      state: 'missing',
      note: '在设置 → 连接 → 联网搜索里连接一个搜索服务',
    });
  });
});

describe('link hint', () => {
  it('flags a message with a link only when the Bot cannot read web pages', () => {
    expect(linkNeedsWeb('帮我总结 https://example.com/report', false)).toBe(true);
    expect(linkNeedsWeb('帮我总结 https://example.com/report', true)).toBe(false);
    expect(linkNeedsWeb('帮我总结这段文字', false)).toBe(false);
  });
});
