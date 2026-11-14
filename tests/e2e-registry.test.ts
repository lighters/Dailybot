import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { expect, test } from 'vitest';

const LIST_TIMEOUT_MS = 10_000;

test('the runner advertises every existing E2E scenario exactly once with no orphan recipes', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/e2e/run.mts'], {
    encoding: 'utf8', timeout: LIST_TIMEOUT_MS,
  });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(2);
  const listing = result.stderr.split('\n').find(line => line.includes('已知脚本：'));
  expect(listing).toBeDefined();
  const advertised = listing!.split('已知脚本：')[1].split('、');
  const files = readdirSync('scripts/e2e').filter(name => /^e2e(?:-.*)?\.mjs$/u.test(name)).sort();
  expect(advertised.length).toBe(new Set(advertised).size);
  expect(advertised.sort()).toEqual(files);
});
