import { describe, expect, it } from 'vitest';
import { workSkills } from '../web/src/plugin-market';
import { workExamples } from '../web/src/starters';
import { taskFits, taskDraft } from '../web/src/work-setup';

describe('use a work example or skill with one app source', () => {
  it('offers sources that fit the job, never a send-only WeCom session', () => {
    const apps = ['wecom', 'feishu', 'gitee', 'github', 'wecom-dayuan', 'imap'];
    for (const item of [...workExamples, ...workSkills]) {
      expect(item.kind).toBeTruthy();
      expect(apps.filter(id => taskFits(item.kind, id))).toHaveLength(2);
      expect(taskFits(item.kind, 'wecom', 'chat:one')).toBe(false);
      expect(taskFits(item.kind, 'wecom', 'account:contacts')).toBe(false);
    }
    expect(taskFits('chat', 'wecom')).toBe(false);
    expect(taskFits('chat', 'wecom-dayuan', '项目群')).toBe(true);
    expect(taskFits('chat', 'feishu', 'chat:oc_ab')).toBe(true);
    expect(taskFits('chat', 'feishu', 'page:one')).toBe(false);
    expect(taskFits('meeting', 'feishu', 'chat:oc_ab')).toBe(false);
    expect(taskFits('meeting', 'feishu', 'page:one')).toBe(true);
    expect(taskFits('meeting', 'wecom', 'account:meetings')).toBe(true);
    expect(taskFits('meeting', 'wecom', 'account:calendar')).toBe(false);
    expect(taskFits('prep', 'wecom', 'account:calendar')).toBe(true);
    expect(taskFits('prep', 'wecom', 'page:two')).toBe(true);
    expect(taskFits('development', 'gitee', 'my/repo')).toBe(true);
    expect(taskFits('development', 'github', 'my/repo')).toBe(true);
    expect(taskFits('development', 'feishu', 'page:two')).toBe(false);
    expect(taskFits('chat', 'constructor')).toBe(false);
  });

  it('fills a material field or adds a request without replacing edits or repeating it', () => {
    for (const { request, field } of workExamples) {
      expect(taskDraft('', request)).toBe(request);
      expect(taskDraft(`${request}\n\n${field}`, request)).toBe(request);
      const edited = '按小组排序，保留原话。';
      const result = taskDraft(edited, request);
      expect(result).toBe(`${edited}\n\n${request}`);
      expect(taskDraft(result, request)).toBe(result);
      expect(taskDraft(`${request}\n\n${field} 已编辑`, request)).toContain(`${field} 已编辑`);
    }
  });
});
