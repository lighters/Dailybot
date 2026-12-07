import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const checkScript = resolve('scripts/check.ts');
const loader = createRequire(import.meta.url).resolve('tsx');
let repo: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
}

function write(path: string, value: string): void {
  const target = join(repo, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, value);
}

function check(base = 'HEAD') {
  const run = spawnSync(process.execPath, ['--import', loader, checkScript, '--style-only', '--base', base], {
    cwd: repo, encoding: 'utf8',
  });
  return { status: run.status, text: run.stdout + run.stderr };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'dailybot-repository-check-'));
  git('init', '--quiet');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@invalid.test');
  write('package.json', JSON.stringify({ dependencies: { example: '1.2.3-beta.2+build.5' } }));
  write('desktop/electron/app/package.json', '{}');
  write('.gitignore', 'outputs/\n');
  write('docs/operations/README.md', '# Records\n');
  write('docs/plans/README.md', '# Plans\n');
  git('add', '.');
  git('commit', '-qm', 'test: baseline');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

it('rejects unindexed new documents across worktree, index and branch, including renamed documents', () => {
  const base = git('rev-parse', 'HEAD');
  write('docs/operations/new record.md', 'new record');
  write('docs/plans/next.md', 'new plan');
  git('add', 'docs/plans/next.md');
  write('docs/operations/README.md', '# Records\n[wrong](../plans/new%20record.md)\n`[example](new%20record.md)`\n');
  const missing = check(base);
  expect(missing.status, missing.text).toBe(1);
  expect(missing.text).toContain('docs/operations/new record.md');
  expect(missing.text).toContain('docs/plans/next.md');
  write('docs/operations/README.md', '[record](<./new record.md#history>)\n');
  write('docs/plans/README.md', '[plan][Active Plan]\n\n[active plan]: ./next.md "Upcoming"\n');
  git('add', 'docs');
  git('commit', '-qm', 'docs: index new documents');
  expect(check(base).status).toBe(0);
  git('mv', 'docs/plans/next.md', 'docs/plans/later.md');
  expect(check(base).text).toContain('docs/plans/later.md');
});

it('keeps local acceptance outputs and the retired transfer directory out of public commits', () => {
  const output = 'outputs/reviewed/check.json';
  const transfer = 'docs/transfer-20261108/fixture.txt';
  write(output, '{}');
  expect(check().status).toBe(0);
  git('add', '-f', output);
  expect(check().text).toContain(output);
  write('.gitignore', 'outputs/*\n!outputs/reviewed/\noutputs/reviewed/*\n!outputs/reviewed/check.json\n');
  write(transfer, 'fixture');
  const blocked = check();
  expect(blocked.status).toBe(1);
  expect(blocked.text).toContain(output);
  expect(blocked.text).toContain(transfer);
});

it('rejects moving direct dependency versions and accepts exact versions including registry aliases', () => {
  write('package.json', JSON.stringify({ devDependencies: { ranged: '~1.0.0', tagged: 'latest', exact: '2.0.0-rc.0' } }));
  write('desktop/electron/app/package.json', JSON.stringify({ optionalDependencies: { desktop: 'npm:actual@^2.0.0' } }));
  const blocked = check();
  expect(blocked.status, blocked.text).toBe(1);
  for (const name of ['ranged', 'tagged', 'desktop']) expect(blocked.text).toContain(name);
  write('package.json', JSON.stringify({ dependencies: { aliased: 'npm:@scope/actual@1.2.3-alpha.3+g0' } }));
  write('desktop/electron/app/package.json', '{}');
  expect(check().status).toBe(0);
});

it('reports invalid subjects from new non-merge commits and accepts the documented types, scope and summary length', () => {
  const base = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-qm', 'feat: missing scope');
  const invalid = git('rev-parse', '--short', 'HEAD');
  git('commit', '--allow-empty', '-qm', `fix(web): ${'x'.repeat(73)}`);
  git('commit', '--allow-empty', '-qm', 'build(ci): invalid type');
  const blocked = check(base);
  expect(blocked.status, blocked.text).toBe(1);
  expect(blocked.text).toContain(invalid);
  expect(blocked.text.match(/\[commit-subject\]/gu)).toHaveLength(3);
  const acceptedBase = git('rev-parse', 'HEAD');
  const branch = git('branch', '--show-current');
  git('switch', '-qc', 'topic');
  git('commit', '--allow-empty', '-qm', 'docs: add an example');
  git('switch', '-q', branch);
  git('commit', '--allow-empty', '-qm', `chore(tools): ${'x'.repeat(72)}`);
  git('merge', '--no-ff', 'topic', '-qm', 'Merge topic');
  expect(check(acceptedBase).status).toBe(0);
});
