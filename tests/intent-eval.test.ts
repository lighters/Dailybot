import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';

test('the offline CLI stays alive while a delegated task waits for the next dispatch tick', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-cli-intent-'));
  try {
    const cases: { id: string }[] = JSON.parse(readFileSync('tests/fixtures/intent-cases.json', 'utf8'));
    const index = cases.findIndex(item => item.id === 'exec-delegate');
    expect(index).toBeGreaterThanOrEqual(0);
    const run = spawnSync(process.execPath, [
      '--import', 'tsx', 'scripts/intent-eval.ts', dir, '--limit', String(index + 2),
    ], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, HOME: dir } });
    expect(run.error).toBeUndefined();
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.trim(), 'A clean exit must include the complete report').not.toBe('');
    const report = JSON.parse(run.stdout);
    expect(report.live).toBe(false);
    expect(report.sampleResults).toHaveLength(index + 2);
    expect(report.sampleResults[index]).toMatchObject({ id: 'exec-delegate', status: 'succeeded' });
    expect(report.sampleResults[index + 1].id).toBe(cases[index + 1].id);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 35_000);
