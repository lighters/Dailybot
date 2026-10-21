import { expect, test } from 'vitest';
import { deliverableFileName, deliverableTitle } from '../src/contracts/deliverable.js';
import { attachment, deliverableDownload } from '../src/artifacts/chat-artifact.js';
import type { TaskRecord } from '../src/contracts/domain.js';

const LIVE_ROUTE = {
  tier: 'fast', policyVersion: 6, routedAt: '2026-10-20T03:00:00Z',
  candidates: [{ providerId: 'minimax-cn', modelId: 'MiniMax-M2.7-highspeed', subscription: false, crossTier: false }],
} as TaskRecord['modelRoute'];

test('a deliverable title drops markdown markers', () => {
  expect(deliverableTitle('**上海后天（10月22日）天气：**\n\n| 项目 | 详情 |')).toBe('上海后天（10月22日）天气：');
  expect(deliverableTitle('# `test`-蓝鲸周报-20261020\n正文')).toBe('test-蓝鲸周报-20261020');
});

test('a download is named after the title, version and date', () => {
  const day = new Date('2026-10-20T03:00:00Z');
  expect(deliverableFileName('test-蓝鲸周报-20261020', 1, day)).toBe('test-蓝鲸周报-20261020-20261020.md');
  expect(deliverableFileName('周报：本周进展/待办', 2, day)).toBe('周报 本周进展 待办-第2版-20261020.md');
  expect(deliverableFileName('', 1, day)).toBe('Dailybot 成果-20261020.md');
});

test('the download is the deliverable itself, not the work record', () => {
  const task = {
    taskId: 't1', status: 'succeeded', response: '# test-蓝鲸周报-20261020\n\n## 结论\n本周完成3项。',
    updatedAt: '2026-10-20T03:00:00Z', modelRoute: LIVE_ROUTE,
  } as TaskRecord;
  const file = deliverableDownload(task, 1);
  expect(file.fileName).toBe('test-蓝鲸周报-20261020-20261020.md');
  expect(file.content).toBe('# test-蓝鲸周报-20261020\n\n## 结论\n本周完成3项。\n');
  expect(file.content).not.toContain('任务ID');
});

test('a client that ignores the UTF-8 name still saves the file with its own extension', () => {
  expect(attachment('周报-20261020.md')).toContain('filename="dailybot-download.md"');
  expect(attachment('合同.pdf')).toContain('filename="dailybot-download.pdf"');
  expect(attachment('无扩展名')).toContain('filename="dailybot-download"');
});

test('a title cut inside an emoji still makes a valid download name', () => {
  const title = deliverableTitle(`# ${'a'.repeat(39)}😀😀`);
  const name = deliverableFileName(title, 1, new Date('2026-10-20T04:00:00Z'));
  expect(() => attachment(name)).not.toThrow();
});

test('a download made by the simulated provider says so', () => {
  const task = {
    taskId: 't2', status: 'succeeded', response: '# 周报\n\n正文', updatedAt: '2026-10-20T03:00:00Z',
  } as TaskRecord;
  expect(deliverableDownload(task, 1).content).toContain('模拟 Provider：未进行真实专业分析');
});
