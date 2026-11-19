import ts from 'typescript';
import { declarations, TOKENS_SOURCE } from './sync-tokens.js';

/** Repository rules from AGENTS.md "代码标准" that can be checked without extra dependencies. */
export const MAX_LINE_LENGTH = 140;

export interface SourceFile { path: string; content: string; changedLines: ReadonlySet<number> }
export type Rule = 'line-length' | 'no-any' | 'no-ts-suppression' | 'no-console-log' | 'no-focused-test' | 'no-list-filter'
  | 'no-literal-limit' | 'settings-button' | 'settings-row-font';
export interface Violation { path: string; line: number; rule: Rule; message: string }

export const CHECKED_SOURCE = /\.(?:ts|tsx|mts|css|js|mjs)$/u;
const PRODUCT_SOURCE = /^(?:src|web\/src|desktop\/electron\/src)\/.+\.tsx?$/u;
const TEST_SOURCE = /^tests\/.+\.tsx?$/u;
// Where model tool schemas are declared; their limits must be the constants the guards check.
const TOOL_SCHEMA_SOURCE = /^src\/(?:tools|runtime|connectors)\/.+\.ts$/u;
// The server entry prints its listening address once; that is user-facing output, not debugging.
const CONSOLE_LOG_ALLOWED = new Set(['src/app/server.ts']);

// changedOnly: a rule added after code already broke it checks new and changed lines, like the line length.
const lineRules: { rule: Rule; applies: (path: string) => boolean; pattern: RegExp; message: string; changedOnly?: true }[] = [
  { rule: 'no-any', applies: path => PRODUCT_SOURCE.test(path), pattern: /(?:[:<,|(]\s*|\bas\s+)any\b(?![\w$])/u,
    message: '产品代码不使用 any，在边界处显式收窄类型' },
  { rule: 'no-any', applies: path => PRODUCT_SOURCE.test(path), pattern: /\bas\s+unknown\s+as\b/u,
    message: '产品代码不使用 as unknown as 绕过类型检查' },
  { rule: 'no-ts-suppression', applies: path => PRODUCT_SOURCE.test(path), pattern: /@ts-(?:ignore|expect-error|nocheck)\b/u,
    message: '产品代码不使用 TypeScript 检查抑制注释' },
  { rule: 'no-console-log', applies: path => PRODUCT_SOURCE.test(path) && !CONSOLE_LOG_ALLOWED.has(path), pattern: /\bconsole\.log\s*\(/u,
    message: '产品代码不保留 console.log' },
  // Recurring (lessons-learned 按 Bot 或状态取记录用 listWhere): a whole kind parsed only to keep a few records.
  { rule: 'no-list-filter', applies: path => PRODUCT_SOURCE.test(path), pattern: /\.list<[^>]+>\([^)]*\)\s*\.filter\(/u,
    message: '按 Bot、状态或父任务读取用 listWhere，按 id 前缀用 listByIdPrefix；确实要全表时先读一次再在循环外过滤',
    changedOnly: true },
  // Recurring (lessons-learned 工具参数 schema 引用守卫用的常量): a schema limit typed as a number drifts from its guard.
  { rule: 'no-literal-limit', applies: path => TOOL_SCHEMA_SOURCE.test(path),
    pattern: /\b(?:maxLength|maximum|maxItems):\s*\d/u,
    message: '工具 schema 的长度和数量上限引用守卫导出的常量，不要另写数字' },
  { rule: 'no-focused-test', applies: path => TEST_SOURCE.test(path), pattern: /\b(?:test|it|describe)\.(?:only|skip)\s*\(/u,
    message: '不提交 .only / .skip 测试' },
];

function checkSettingsButtons(file: SourceFile, violations: Violation[]): void {
  const source = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  const lineAt = (position: number) => source.getLineAndCharacterOfPosition(position).line + 1;
  const visit = (node: ts.Node): void => {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(source) === 'button') {
      const attr = node.attributes.properties.find((prop): prop is ts.JsxAttribute =>
        ts.isJsxAttribute(prop) && prop.name.getText(source) === 'className');
      if (attr?.initializer) {
        const literal = (part: ts.Node): void => {
          if (ts.isStringLiteralLike(part) || ts.isTemplateHead(part) || ts.isTemplateMiddle(part) || ts.isTemplateTail(part)) {
            const match = /(?:^|\s)(settings-button)(?=\s|$)/u.exec(part.text);
            if (!match) return;
            const offset = match.index + match[0].indexOf('settings-button');
            const lines = [
              lineAt(part.getStart(source) + 1 + offset), lineAt(attr.getStart(source)), lineAt(node.tagName.getStart(source)),
            ];
            const line = lines.find(number => file.changedLines.has(number));
            if (line) violations.push({ path: file.path, line, rule: 'settings-button', message: '设置动作使用现有 SettingsButton' });
          } else if (ts.isConditionalExpression(part)) {
            literal(part.whenTrue);
            literal(part.whenFalse);
          } else {
            ts.forEachChild(part, literal);
          }
        };
        literal(attr.initializer);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

const ROW_SELECTOR = /\.(?:settings-(?:switch-)?row|panel-row)(?:-[\w-]+)?(?![\w-])/u;

function checkRowFonts(file: SourceFile, tokens: ReadonlyMap<string, string>, violations: Violation[]): void {
  // Preserve offsets and newlines while hiding braces, declarations and selectors quoted as content or comments.
  const css = file.content.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gu,
    masked => masked.replace(/[^\n]/gu, ' '));
  const lineAt = (position: number) => css.slice(0, position).split('\n').length;
  const rowSelectors: (number | undefined)[] = [];
  for (const block of css.matchAll(/([^;{}]*)([;{}])/gu)) {
    const [, text, delimiter] = block;
    if (delimiter === '{') {
      const selector = ROW_SELECTOR.exec(text);
      rowSelectors.push(selector ? lineAt(block.index + selector.index) : rowSelectors.at(-1));
      continue;
    }
    const row = rowSelectors.at(-1);
    const font = row && /^\s*(font-size)\s*:\s*(\d+(?:\.\d+)?px)\s*(?:!important\s*)?$/iu.exec(text);
    if (font) {
      const token = tokens.get(font[2]);
      const lines = [lineAt(block.index + text.indexOf(font[2])), lineAt(block.index + text.indexOf(font[1])), row];
      const line = lines.find(number => file.changedLines.has(number));
      if (line && token) violations.push({ path: file.path, line, rule: 'settings-row-font', message: `设置行字号使用 var(${token})` });
    }
    if (delimiter === '}') rowSelectors.pop();
  }
}

export function findViolations(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  const css = files.find(file => file.path === TOKENS_SOURCE)?.content;
  const sizes = new Map<string, string>();
  if (css?.includes(':root{')) {
    for (const [name, value] of declarations(css, ':root{')) {
      if (name.startsWith('--font-') && value.endsWith('px')) sizes.set(value, name);
    }
  }
  for (const file of files) {
    if (file.changedLines.size && file.path.startsWith('web/src/')) {
      if (file.path.endsWith('.tsx') && file.content.includes('settings-button')) checkSettingsButtons(file, violations);
      if (file.path.endsWith('.css') && sizes.size) checkRowFonts(file, sizes, violations);
    }
    const lines = file.content.split(/\r?\n/u);
    const active = lineRules.filter(rule => rule.applies(file.path));
    const checkLength = CHECKED_SOURCE.test(file.path);
    lines.forEach((text, index) => {
      const line = index + 1;
      if (checkLength && file.changedLines.has(line) && text.length > MAX_LINE_LENGTH) {
        violations.push({ path: file.path, line, rule: 'line-length', message: `改动行 ${text.length} 字符，超过 ${MAX_LINE_LENGTH}` });
      }
      for (const rule of active) {
        if (rule.changedOnly && !file.changedLines.has(line)) continue;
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
