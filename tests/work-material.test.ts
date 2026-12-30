import { expect, it } from 'vitest';
import { articleLink, materialDraft, materialScope, materialSections, workMaterial } from '../src/contracts/work-material.js';
import { workLink } from '../src/contracts/work-link.js';
import { withoutFencedCode } from '../src/contracts/markdown-lines.js';

const publicPage = 'https://work.weixin.qq.com/nl/index/updates';
const article = 'https://www.feishu.cn/hc/zh-CN/articles/1234-查看版本';

it('recognizes official articles without making a grant or retaining a query', () => {
  expect(articleLink('帮我看' + publicPage + '?ref=secret，摘要')).toEqual({
    connectorId: 'wecom', kind: 'article', url: publicPage,
  });
  expect(articleLink(article)).toEqual({ connectorId: 'feishu', kind: 'article', url: encodeURI(article) });
  expect(articleLink(encodeURI(article))?.url).toBe(encodeURI(article));
  expect(workLink(publicPage)).toBeUndefined();
  for (const text of [publicPage + '/a', publicPage + ' ' + article, publicPage.replace('.com', '.com.other'),
    article.replace('www', 'tenant'), article + '%2fabc', article + '%3Fref', article + '%00', article + '%ZZ']) {
    expect(articleLink(text)).toBeUndefined();
  }
});

it('replaces only the same link after explicit confirmation, retaining the surrounding request', () => {
  const url = 'https://doc.weixin.qq.com/doc/w3_weekly';
  const link = workLink(url)!;
  const question = '请对照' + url + '?scode=secret#part，核对期限。';
  expect(materialDraft(question, link, '上期纪要')).toBe('请对照附件《上期纪要》，核对期限。');
  expect(materialDraft(url, link, '上期纪要')).toContain('注明出处');
  expect(materialDraft(url + '2', link, '上期纪要')).toBeUndefined();
  expect(materialDraft(question + url, link, '上期纪要')).toBeUndefined();
  expect(materialDraft(article, articleLink(article)!, '版本')).not.toContain('https');
});

it('recognizes only Gitee Markdown at a known ref and binds an exact section to the attachment', () => {
  const url = 'https://gitee.com/acme/docs/blob/' + 'a'.repeat(40) + '/meetings/2026-12-21.md';
  const link = articleLink('会议纪要 ' + url + '?from=secret')!;
  expect(link).toMatchObject({ url, connectorId: 'gitee', ref: 'a'.repeat(40), path: 'meetings/2026-12-21.md' });
  expect(workLink(url)).toBeUndefined();
  expect(materialDraft(url + '?from=secret', link, '纪要')).not.toContain('secret');
  const base = 'https://gitee.com/acme/docs/blob/';
  expect(articleLink(base + 'main/会议.md')?.url).toBe(base + 'main/' + encodeURIComponent('会议.md'));
  for (const bad of ['main/a%2Fb.md', 'main/%2e%2e/b.md', 'master/a/./b.md', 'dev/topic/a.md', 'main/.env',
    'main/a.txt', 'main/.git/a.md', 'main/log.md/a.js', 'main/a.md%3Fshare', 'main/ab%00.md', 'main/.hidden.md']) {
    expect(articleLink(base + bad)).toBeUndefined();
  }
  const body = '# 发布周会\n## 出席者\n不应外传\n## 结论\n每周会议\n~~~\n## 非章节\n~~~\n### 下周\n验证结果\n## 附录\n其他';
  const record = { url, title: '周会', capturedAt: new Date().toISOString(), truncated: false, body };
  const sections = materialSections(record);
  expect(sections.map(section => section.title)).toEqual(['出席者', '结论', '附录']);
  const file = workMaterial(link, '纪要', record, 1);
  expect(file.content).toContain('## 结论\n每周会议');
  expect(file.content).toContain('### 下周\n验证结果');
  expect(file.content).not.toMatch(/出席者|不应外传|附录/u);
  expect(materialScope(file.content)).toEqual({ scope: '公开章节', partial: false });
  expect(() => workMaterial(link, '纪要', record, 4)).toThrow();
  expect(materialSections({ ...record, truncated: true })).toEqual([]);
  for (const prefix of ['- ', '1. ', '  * ', '23) ']) {
    const indent = ' '.repeat(prefix.length);
    const body = '## 结论\n' + prefix + '~~~text\n' + indent + '示例\n' + indent + '~~~\n\n## 名单\n不应附带';
    expect(workMaterial(link, '纪要', { ...record, body }, 0).content).not.toContain('不应附带');
    const masked = withoutFencedCode(body);
    expect(masked).not.toContain('示例');
    expect(masked.indexOf('## 名单')).toBe(body.indexOf('## 名单'));
  }
  for (const heading of [' ## 名单', '  ## 名单', '   # 名单', '##\t名单', '名单\n---', '名单\n===']) {
    const example = { ...record, body: '  ## 结论\n发布已通过\n\n' + heading + '\n请排除名单' };
    const file = workMaterial(link, '纪要', example, 0);
    expect(file.content).toContain('发布已通过');
    expect(file.content).not.toContain('名单');
  }
});

it('distinguishes an unverified excerpt from a captured public record without granting access', () => {
  const link = workLink('https://team.feishu.cn/docx/' + 'D'.repeat(27) + '?from=secret')!;
  const material = workMaterial(link, '本期 / 纪要', '  小林周五交稿。\n复核人待定  ');
  expect(material.fileName).not.toContain('/');
  expect(material.content).toContain('手动摘录');
  expect(material.content).toContain(link.url);
  expect(material.content).toContain('小林周五交稿。\n复核人待定');
  expect(material.content).not.toContain('secret');
  expect(() => workMaterial(link, '空', '   ')).toThrow();
  expect(() => workMaterial(link, '空', '\u0005\u0006')).toThrow();
  expect(workMaterial(link, '例会', '核对\u0005时间').content).toContain('核对 时间');
  expect(() => workMaterial(link, '过长', '字'.repeat(12000))).toThrow();
  const issue = workLink('https://gitee.com/acme/widgets/issues/I987')!;
  const record = {
    url: issue.url, state: 'open', body: '等待联调', title: '联调事项',
    capturedAt: '2026-12-30T11:00:00.000Z', truncated: true,
  };
  const saved = workMaterial(issue, '联调', record);
  expect(saved.content).toContain('公开快照');
  expect(saved.content).toContain('open');
  expect(saved.content).toContain('截断');
  expect(saved.content).toContain(record.capturedAt);
  expect(() => workMaterial(link, '错源', record)).toThrow();
});
