import { expect, test } from 'vitest';
import { versionLabels } from '../web/src/ResultsPanel';

// Two replies can continue the same version, so a root can hold two "第 2 版" made in the same minute.
test('版本选项在同一分钟的两个分支上仍能区分，其余只写版本和时间', () => {
  const labels = versionLabels([
    { id: 'a', version: 1, createdAt: '2026-10-21T15:00:05.000Z' },
    { id: 'b', version: 2, createdAt: '2026-10-21T15:01:10.000Z' },
    { id: 'c', version: 2, createdAt: '2026-10-21T15:01:40.000Z' },
    { id: 'd', version: 3, createdAt: '2026-10-21T15:05:00.000Z' },
    { id: 'e', version: 3, createdAt: '2026-10-21T15:05:00.000Z' },
  ]);
  expect(labels.get('a')).toBe('第 1 版 · 10/21 23:00');
  expect(labels.get('b')).toBe('第 2 版 · 10/21 23:01:10');
  expect(labels.get('c')).toBe('第 2 版 · 10/21 23:01:40');
  expect(new Set(labels.values()).size).toBe(5);
});
