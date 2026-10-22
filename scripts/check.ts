import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { findViolations, parseAddedLines, type SourceFile } from './check-rules.js';

const USAGE = '用法：pnpm check [--base <git-ref>] [--style-only]';
const SCANNED_ROOTS = ['src', 'web/src', 'desktop/electron/src', 'tests', 'scripts'];
const TEXT_SOURCE = /\.(?:ts|tsx|css|js|mjs)$/u;

function parseArgs(argv: string[]): { base: string; styleOnly: boolean } {
  let base = 'HEAD';
  let styleOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--style-only') styleOnly = true;
    else if (arg === '--base' && argv[i + 1]) base = argv[++i];
    else throw new Error(`未知参数 ${arg}\n${USAGE}`);
  }
  return { base, styleOnly };
}

function git(args: string[]): string {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function nulList(output: string): string[] {
  return output.split('\0').filter(Boolean);
}

function collectSources(base: string): SourceFile[] {
  const changed = parseAddedLines(git(['diff', '--unified=0', '--no-color', '--no-ext-diff', base, '--']));
  const untracked = new Set(nulList(git(['ls-files', '-z', '--others', '--exclude-standard'])));
  const paths = new Set([...nulList(git(['ls-files', '-z', '--', ...SCANNED_ROOTS])), ...untracked, ...changed.keys()]);
  const files: SourceFile[] = [];
  for (const path of [...paths].sort()) {
    if (!TEXT_SOURCE.test(path) || !existsSync(path) || !statSync(path).isFile()) continue;
    const content = readFileSync(path, 'utf8');
    const changedLines = untracked.has(path)
      ? new Set(content.split(/\r?\n/u).map((_, index) => index + 1))
      : changed.get(path) ?? new Set<number>();
    files.push({ path, content, changedLines });
  }
  return files;
}

function run(script: string): boolean {
  console.log(`\n▶ pnpm ${script}`);
  return spawnSync('pnpm', [script], { stdio: 'inherit' }).status === 0;
}

const { base, styleOnly } = parseArgs(process.argv.slice(2));
const violations = findViolations(collectSources(base));
for (const v of violations) console.log(`${v.path}:${v.line}  [${v.rule}] ${v.message}`);
console.log(violations.length ? `\n✗ 代码规则：${violations.length} 处问题（对比 ${base}）` : `✓ 代码规则通过（对比 ${base}）`);
if (violations.length) process.exit(1);
if (!styleOnly) {
  for (const script of ['typecheck', 'test', 'build', 'desktop:build']) {
    if (!run(script)) {
      console.log(`\n✗ pnpm ${script} 失败`);
      process.exit(1);
    }
  }
  console.log('\n✓ pnpm check 全部通过');
}
