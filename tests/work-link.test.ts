import { describe, expect, it, vi } from 'vitest';
import { APP_RESOURCE_LIMIT } from '../src/contracts/app-source';
import { MESSAGE_MAX } from '../src/contracts/domain';
import { RESOURCE_INPUT_CHARACTERS, workLink } from '../src/contracts/work-link';

const repo = 'https://gitee.com/acme/project-1.2';
const issue = repo + '/issues/I82XY';
const pr = repo + '/pulls/123';
const doc = 'https://doc.weixin.qq.com/doc/doc_1';
const sheet = 'https://doc.weixin.qq.com/sheet/S2_5-e';
const token = 'abcXYZ123'.repeat(3);
const feishu = `https://team.feishu.cn/docx/${token}`;
const lark = `https://team.larksuite.com/docx/${token}`;

describe('work links in a draft', () => {
  it.each([
    [repo, 'repo'], [repo + '.git', 'repo'], [issue, 'issue'], [pr, 'pr'],
  ])('keeps the Gitee destination for %s but identifies the entire repository', (url, kind) => {
    const parsed = workLink(`请分析${url}/?from=share&next=private#note_1。`);
    expect(parsed).toEqual({ connectorId: 'gitee', kind, resource: 'acme/project-1.2', url: url.replace(/\.git$/u, '') });
    expect(workLink(parsed!.url)).toEqual(parsed);
  });

  it.each([
    [doc, 'doc', 'page:doc_1'], [sheet, 'sheet', 'page:S2_5-e'],
  ])('omits the sharing code and location from %s', (url, kind, resource) => {
    const parsed = workLink(`请看（${url}/?scode=private#tab=1），给个摘要。`);
    expect(parsed).toEqual({ connectorId: 'wecom', kind, resource, url });
    expect(workLink(parsed!.url)).toEqual(parsed);
  });

  it.each([[feishu, 'feishu.cn'], [lark, 'larksuite.com']])('keeps the service domain of %s', (url, domain) => {
    const source = url.replace('team.', 'TEAM.');
    const parsed = workLink(`看看[计划](${source}/?from=copy#section)有没有变化`);
    expect(parsed).toEqual({ connectorId: 'feishu', kind: 'doc', resource: 'page:' + token, url, domain });
    expect(workLink(parsed!.url)).toEqual(parsed);
  });

  it.each([
    `请读${issue}，再总结`, `进展：${issue}？`, `看这里:${issue}。`,
    `“${issue}”`, `查「${issue}」`, `【${issue}】`, `请看"${issue}"`, `'${issue}'`,
    `请阅读\n<${issue}>。`, `[详情](${issue})`, `[详情](${issue} "备注")`, `**${issue}**`, '`' + issue + '`',
    `Please review (${issue}).`, `${issue}\n列出阻塞`,
  ])('recognizes a bounded link in %s', text => {
    expect(workLink(text)?.url).toBe(issue);
  });

  it('never visits a link or infers a grant from a bare identifier', () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('unexpected network'); });
    try {
      for (const url of [repo, doc, sheet, feishu, lark]) expect(workLink(url)).toBeDefined();
      for (const value of ['', 'acme/project', 'page:doc_1', 'oc_1', token, 'gitee.com/acme/project']) {
        expect(workLink(value)).toBeUndefined();
      }
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      fetcher.mockRestore();
    }
  });

  it('does not pick a winner among repeated, unrelated, embedded or misleading destinations', () => {
    for (const value of [
      `${issue} ${issue}`, `${repo}，${pr}`, `${pr}\n${doc}`, `${lark}。http://test.example`,
      `https://other.example?a=${doc}`, `${issue}?return=${feishu}`, `ftp://example.com ${repo}`,
      `[${repo}](https://other.example)`, `[${repo}](/local)`, `prefix${repo}`, `user@${repo}`,
      `redirect=${doc}`, `javascript:${repo}`, `//other.example/path/${repo}`, `${doc} //other.example`,
      `"${repo}".example`, `"${repo}"/issues/I12`,
    ]) expect(workLink(value), value).toBeUndefined();
  });

  it('refuses malformed, unsupported and non-canonical targets without falling back to a shorter valid URL', () => {
    for (const value of [
      'https://gitee.com/acme/..', 'https://gitee.com/a/../acme/project', 'https://gitee.com/a/%2e%2e/acme/project',
      'https://gitee.com/acme\\project', 'https://gitee.com/acme%2Fproject/foo',
      repo + '/.', repo + '/..', repo + '/tree/main', repo + '/issues/new', repo + '/pulls/01', repo + '.git/issues/I2',
      repo + '.git.git', issue + '/extra', pr + '/files', pr + 'xyz', repo + '%2Fsecret', doc + '/other',
      'https://doc.weixin.qq.com/doc/a1_x', 'https://doc.weixin.qq.com/doc/b1_x', 'https://doc.weixin.qq.com/sheet/s3_x',
      'https://drive.weixin.qq.com/s?k=private', 'https://doc.weixin.qq.com/doc/../sheet/a',
      feishu.replace('/docx/', '/wiki/'), feishu.replace('/docx/', '/other/../docx/'),
      feishu.replace('/docx/', '/other/%2E./docx/'), feishu + '/x', feishu + 'x', lark.slice(0, -1),
      'https://applink.feishu.cn/client/chat/open?openChatId=oc_1',
    ]) expect(workLink(value), value).toBeUndefined();
  });

  it('matches literal service hosts before URL parsing can rewrite them', () => {
    for (const url of [repo, doc, feishu, lark]) {
      const { hostname } = new URL(url);
      for (const replacement of [
        hostname + '.example', hostname + '@example.com', 'user:pass@' + hostname, '@' + hostname,
        hostname + ':443', hostname + ':8999', hostname + '\\', hostname.replace('.', '%2e'), hostname.replace('.', '..'),
      ]) expect(workLink(url.replace(hostname, replacement)), replacement).toBeUndefined();
      expect(workLink(url.replace('https:', 'http:'))).toBeUndefined();
    }
    expect(workLink(feishu.replace('team.', 'not'))).toBeUndefined();
    expect(workLink(lark.replace('k', 'K'))).toBeUndefined();
  });

  it('bounds the original URL including its query, saved resource and draft before offering a suggestion', () => {
    const link = (doc + '?share=').padEnd(RESOURCE_INPUT_CHARACTERS, 's');
    const name = repo.padEnd('https://gitee.com/'.length + APP_RESOURCE_LIMIT, 'x');
    const file = 'https://doc.weixin.qq.com/doc/' + 'w'.repeat(APP_RESOURCE_LIMIT - 'page:'.length);
    const draft = issue.padStart(MESSAGE_MAX, '看');
    expect(workLink('看' + draft)).toBeUndefined();
    expect(workLink((doc + '?').padEnd(RESOURCE_INPUT_CHARACTERS + 1, '!'))).toBeUndefined();
    for (const value of [link, name, file, draft]) {
      expect(workLink(value)).toBeDefined();
      expect(workLink(value + 'x')).toBeUndefined();
    }
  });
});
