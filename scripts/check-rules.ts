/** Repository rules from AGENTS.md "代码标准" that can be checked without extra dependencies. */
export const MAX_LINE_LENGTH = 140;

export interface SourceFile { path: string; content: string; changedLines: ReadonlySet<number> }
export type Rule = 'line-length' | 'no-any' | 'no-ts-suppression' | 'no-console-log' | 'no-focused-test';
export interface Violation { path: string; line: number; rule: Rule; message: string }

const LENGTH_CHECKED = /\.(?:ts|tsx|css|js|mjs)$/u;
const PRODUCT_SOURCE = /^(?:src|web\/src|desktop\/electron\/src)\/.+\.tsx?$/u;
const TEST_SOURCE = /^tests\/.+\.tsx?$/u;
// The server entry prints its listening address once; that is user-facing output, not debugging.
const CONSOLE_LOG_ALLOWED = new Set(['src/app/server.ts']);

const lineRules: { rule: Rule; applies: (path: string) => boolean; pattern: RegExp; message: string }[] = [
  { rule: 'no-any', applies: path => PRODUCT_SOURCE.test(path), pattern: /(?:[:<,|(]\s*|\bas\s+)any\b(?![\w$])/u,
    message: '产品代码不使用 any，在边界处显式收窄类型' },
  { rule: 'no-any', applies: path => PRODUCT_SOURCE.test(path), pattern: /\bas\s+unknown\s+as\b/u,
    message: '产品代码不使用 as unknown as 绕过类型检查' },
  { rule: 'no-ts-suppression', applies: path => PRODUCT_SOURCE.test(path), pattern: /@ts-(?:ignore|expect-error|nocheck)\b/u,
    message: '产品代码不使用 TypeScript 检查抑制注释' },
  { rule: 'no-console-log', applies: path => PRODUCT_SOURCE.test(path) && !CONSOLE_LOG_ALLOWED.has(path), pattern: /\bconsole\.log\s*\(/u,
    message: '产品代码不保留 console.log' },
  { rule: 'no-focused-test', applies: path => TEST_SOURCE.test(path), pattern: /\b(?:test|it|describe)\.(?:only|skip)\s*\(/u,
    message: '不提交 .only / .skip 测试' },
];

export function findViolations(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    const lines = file.content.split(/\r?\n/u);
    const active = lineRules.filter(rule => rule.applies(file.path));
    const checkLength = LENGTH_CHECKED.test(file.path);
    lines.forEach((text, index) => {
      const line = index + 1;
      if (checkLength && file.changedLines.has(line) && text.length > MAX_LINE_LENGTH) {
        violations.push({ path: file.path, line, rule: 'line-length', message: `改动行 ${text.length} 字符，超过 ${MAX_LINE_LENGTH}` });
      }
      for (const rule of active) {
        if (rule.pattern.test(text)) violations.push({ path: file.path, line, rule: rule.rule, message: rule.message });
      }
    });
  }
  return violations;
}

/** Parses `git diff --unified=0` output (with core.quotePath=false) into added line numbers per new path. */
export function parseAddedLines(diff: string): Map<string, Set<number>> {
  const added = new Map<string, Set<number>>();
  let current: Set<number> | undefined;
  let next = 0;
  for (const text of diff.split('\n')) {
    if (text.startsWith('+++ ')) {
      const target = text.slice(4);
      current = target === '/dev/null' ? undefined : new Set<number>();
      if (current) added.set(target.replace(/^b\//u, ''), current);
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(text);
    if (hunk) { next = Number(hunk[1]); continue; }
    if (current && text.startsWith('+')) current.add(next++);
  }
  for (const [path, lines] of added) if (lines.size === 0) added.delete(path);
  return added;
}
