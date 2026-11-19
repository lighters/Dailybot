import { expect, test } from 'vitest';
import { findViolations, MAX_LINE_LENGTH, parseAddedLines, type SourceFile } from '../scripts/check-rules.js';

const file = (path: string, lines: string[], changed: number[] = []): SourceFile =>
  ({ path, content: lines.join('\n'), changedLines: new Set(changed) });
const rules = (files: SourceFile[]) => findViolations(files).map(v => `${v.rule}@${v.path}:${v.line}`);

test('long lines fail only when they were changed', () => {
  const long = 'x'.repeat(MAX_LINE_LENGTH + 1);
  expect(rules([file('src/a.ts', [long, long], [2])])).toEqual(['line-length@src/a.ts:2']);
  expect(rules([file('web/src/styles.css', [long], [1])])).toEqual(['line-length@web/src/styles.css:1']);
  expect(rules([file('scripts/e2e/host.mts', [long, long], [2])])).toEqual(['line-length@scripts/e2e/host.mts:2']);
  expect(rules([file('docs/a.md', [long], [1])])).toEqual([]);
  expect(rules([file('src/a.ts', ['x'.repeat(MAX_LINE_LENGTH)], [1])])).toEqual([]);
});

test('any and type suppressions are rejected anywhere in product sources', () => {
  const violations = rules([file('src/a.ts', [
    'let a: any = 1;',
    'const b = value as any;',
    'const c: Array<any> = [];',
    'const d = x as unknown as Bot;',
    '// @ts-ignore',
    '// @ts-expect-error',
    "const text = '用 any 方式都可以';",
    'const company = 1;',
  ])]);
  expect(violations).toEqual([
    'no-any@src/a.ts:1', 'no-any@src/a.ts:2', 'no-any@src/a.ts:3', 'no-any@src/a.ts:4',
    'no-ts-suppression@src/a.ts:5', 'no-ts-suppression@src/a.ts:6',
  ]);
  expect(rules([file('tests/a.test.ts', ['const r: any = 1;'])])).toEqual([]);
});

test('console.log is rejected in src except the server entry banner', () => {
  expect(rules([file('src/tasks/a.ts', ['console.log(1);', 'console.error(2);'])])).toEqual(['no-console-log@src/tasks/a.ts:1']);
  expect(rules([file('src/app/server.ts', ['console.log("Dailybot");'])])).toEqual([]);
  expect(rules([file('web/src/App.tsx', ['console.log(1);'])])).toEqual(['no-console-log@web/src/App.tsx:1']);
});

test('reading a whole record kind and filtering it in code is flagged in product code', () => {
  const lines = [
    "const mine = this.store.list<Task>('task').filter(t => t.botId === id);",
    "const mine = this.store.listWhere<Task>('task', { botId: id });",
    "const all = this.store.list<Task>('task');",
  ];
  expect(rules([file('src/tasks/a.ts', lines, [1, 2, 3])])).toEqual(['no-list-filter@src/tasks/a.ts:1']);
  // Only new and changed lines: older code is cleaned up on its own, not in whatever commit touches the file.
  expect(rules([file('src/tasks/a.ts', lines, [2])])).toEqual([]);
  expect(rules([file('tests/a.test.ts', [lines[0]], [1])])).toEqual([]);
});

test('focused and skipped tests are rejected in tests', () => {
  // Built from parts so this file does not trip the rule it tests.
  const call = (target: string, modifier: string) => `${target}.${modifier}("x", () => {});`;
  const lines = [call('test', 'only'), call('it', 'skip'), call('describe', 'only'), 'test("ok", () => {});'];
  expect(rules([file('tests/a.test.ts', lines)])).toEqual([
    'no-focused-test@tests/a.test.ts:1', 'no-focused-test@tests/a.test.ts:2', 'no-focused-test@tests/a.test.ts:3',
  ]);
});

test('parseAddedLines maps unified=0 hunks to new-file line numbers', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -3,0 +4,2 @@ export',
    '+one',
    '+two',
    '@@ -10 +12 @@',
    '-old',
    '+new',
    'diff --git a/src/gone.ts b/src/gone.ts',
    '--- a/src/gone.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-bye',
    'diff --git a/web/src/资料 面板.tsx b/web/src/资料 面板.tsx',
    '+++ b/web/src/资料 面板.tsx',
    '@@ -0,0 +1 @@',
    '+x',
  ].join('\n');
  const added = parseAddedLines(diff);
  expect([...added.get('src/a.ts')!]).toEqual([4, 5, 12]);
  expect(added.has('src/gone.ts')).toBe(false);
  expect([...added.get('web/src/资料 面板.tsx')!]).toEqual([1]);
});

test('a numeric limit in a tool schema line is flagged anywhere in tool/runtime/connector files', () => {
  const lines = [
    'query: Type.String({ maxLength: 200 }),',
    'query: Type.String({ minLength: 1, maxLength: QUERY_MAX }),',
    'page: Type.Integer({ minimum: 1, maximum: PAGE_MAX }),',
  ];
  // Lower bounds such as minLength: 1 are structure, not a limit that can drift from a guard.
  expect(rules([file('src/tools/a.ts', lines)])).toEqual(['no-literal-limit@src/tools/a.ts:1']);
  expect(rules([file('src/runtime/a.ts', lines)])).toEqual(['no-literal-limit@src/runtime/a.ts:1']);
  expect(rules([file('src/connectors/a.ts', lines)])).toEqual(['no-literal-limit@src/connectors/a.ts:1']);
  expect(rules([file('src/api/routes.ts', [lines[0]])])).toEqual([]);
});

test('applies product source rules to the desktop shell', () => {
  expect(rules([file('desktop/electron/src/x.ts', ['const a: any = 1;'])])).toEqual(['no-any@desktop/electron/src/x.ts:1']);
});

test('checks the native JSX tag and its actual settings class only on changed lines', () => {
  const path = 'web/src/Settings.tsx';
  const lines = [
    'const view = <>',
    '  <button',
    '    title="settings-button"',
    '    onClick={click}',
    '    className={`settings-button ${kind}`}>保存</button>',
    '  <SettingsButton className="settings-button" />',
    '  <button title="settings-button" className="settings-button-menu" />',
    '  <button className={active ? "primary settings-button" : "link"} />',
    '</>;',
  ];
  expect(rules([file(path, lines, [5, 6, 7, 8])])).toEqual([`settings-button@${path}:5`, `settings-button@${path}:8`]);
  expect(rules([file(path, lines, [2])])).toEqual([`settings-button@${path}:2`]);
  expect(rules([file(path, lines, [3, 4])])).toEqual([]);
  expect(rules([file('tests/ui.tsx', lines, [2, 5, 8])])).toEqual([]);
});

test('checks changed row font sizes against the product token values across multiline CSS', () => {
  const path = 'web/src/skills.css';
  const tokens = file('web/src/styles.css', [':root{', '  --font-body:14px;', '  --font-test:18px;', '}']);
  const lines = [
    '@media(max-width:800px){',
    '  .settings-row-text',
    '  small {',
    '    color: red;',
    '    font-size:',
    '      14px;',
    '  }',
    '  .panel-row-title{font-size:18px}',
    '  .settings-row small{font-size:15px}',
    '  .settings-row small{font-size:var(--font-body)}',
    '  .hero small{font-size:14px}',
    '  /* .settings-row{font-size:14px} */',
    '  .settings-row::before{content:"font-size:14px"}',
    '}',
  ];
  expect(rules([tokens, file(path, lines, [6, 8, 9, 10, 11, 12, 13])])).toEqual([
    `settings-row-font@${path}:6`, `settings-row-font@${path}:8`,
  ]);
  expect(rules([tokens, file(path, lines, [4])])).toEqual([]);
  expect(rules([tokens, file(path, lines, [2])])).toEqual([`settings-row-font@${path}:2`]);
});
