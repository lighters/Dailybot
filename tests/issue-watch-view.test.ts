import { expect, test } from 'vitest';
import { issueInDraft, issueNumber, issueChangeLabel, issueSummary } from '../web/src/issue-watch';
import type { IssueWatchStatus } from '../src/contracts/issue-watch';

const repo = 'acme/widgets';
const source = { connectorId: 'gitee', resource: repo, revision: 2 };
const url = 'https://gitee.com/acme/widgets/issues/I987';
const watch = { number: 'I987' };
const first: IssueWatchStatus = { checkedAt: '2026-12-13T01:10:00.000Z', baseline: 'open', state: 'open' };

test('a draft can prefill a watch only from one matching Gitee issue', () => {
  expect(issueInDraft(`请跟进 ${url}?ref=demo#top。`, source)).toEqual(watch);
  expect(issueInDraft(url, { ...source, connectorId: 'github' })).toBeUndefined();
  expect(issueInDraft(url, { ...source, resource: 'acme/other' })).toBeUndefined();
  expect(issueInDraft(url, null)).toBeUndefined();
  for (const value of ['问题 I987', url + ' ' + url, url.replace('/issues/I987', '/pulls/3'), url + 'x'.repeat(80)]) {
    expect(issueInDraft(value, source)).toBeUndefined();
  }
});

test('the watch field keeps only a valid number and requires the exact selected repository', () => {
  for (const value of [' I987 ', '#I987', url, url + '/?ref=demo#location']) expect(issueNumber(value, repo)).toBe('I987');
  for (const value of ['', '#', 'I', 'issue', '42', 'I-3', 'I1 I2', 'I' + '9'.repeat(64), url + '/files',
    url.replace('widgets', 'docs'), url.replace('gitee.com', 'example.com'), url + '?k=' + 'x'.repeat(512)]) {
    expect(issueNumber(value, repo)).toBeUndefined();
  }
});

test('watch receipts distinguish a starting state, a preview and a completed transition', () => {
  expect(issueSummary(watch)).toContain('首次');
  expect(issueSummary(watch, first)).toContain('#I987 · 待处理');
  expect(issueSummary(watch, { ...first, state: 'closed' })).toContain('待处理 → 已关闭');
  expect(issueChangeLabel({ ...watch, from: 'progressing', to: 'rejected' })).toBe('#I987 · 进行中 → 已拒绝');
});
