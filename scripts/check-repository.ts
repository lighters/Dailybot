import { existsSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';

const INDEXED_DOCUMENT = /^(docs\/(?:operations|plans|iterations))\/.+\.md$/u;
const NUMBER = '(?:0|[1-9][0-9]*)';
const PRERELEASE = '(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)';
const EXACT_VERSION = new RegExp(
  `^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-${PRERELEASE}(?:\\.${PRERELEASE})*)?(?:\\+[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*)?$`, 'u',
);
const MANIFESTS = ['package.json', 'desktop/electron/app/package.json'];

function pinnedDependencies(): string[] {
  const issues: string[] = [];
  for (const file of MANIFESTS) {
    if (!existsSync(file)) continue;
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      for (const [name, spec] of Object.entries(manifest[section] ?? {})) {
        const version = typeof spec === 'string' && spec.replace(/^npm:(?:@[^@/\s]+\/)?[^@/\s]+@/u, '');
        if (!version || !EXACT_VERSION.test(version)) {
          issues.push(`${file}  [exact-dependency] ${section}.${name} 需要固定的 npm 版本`);
        }
      }
    }
  }
  return issues;
}

function indexedPaths(index: string): Set<string> {
  const targets = new Set<string>();
  if (!existsSync(index)) return targets;
  let markdown = readFileSync(index, 'utf8')
    .replace(/<!--[\s\S]*?(?:-->|$)/gu, '')
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))/gmu, '')
    .replace(/(`+)[^\n]*?\1/gu, '');
  const destinations: string[] = [];
  const definitions = new Map<string, string>();
  const key = (label: string) => label.trim().replace(/\s+/gu, ' ').toLowerCase();
  const reference = /^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]+)>|([^\s]+))[^\n]*$/gmu;
  markdown = markdown.replace(reference, (_, label: string, angle: string, bare: string) => {
    if (!definitions.has(key(label))) definitions.set(key(label), angle ?? bare);
    return '';
  });
  const inline = /(?<!!)\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+["'][^\n]*?["'])?\s*\)/gu;
  markdown = markdown.replace(inline, (_, angle: string, bare: string) => {
    destinations.push(angle ?? bare);
    return '';
  });
  for (const match of markdown.matchAll(/(?<!!)\[([^\]\n]+)\](?:\[([^\]\n]*)\])?/gu)) {
    const path = definitions.get(key(match[2] || match[1]));
    if (path) destinations.push(path);
  }
  for (const match of markdown.matchAll(/<a\s+[^>]*?\bhref=["']([^"']+)["']/giu)) destinations.push(match[1]);
  for (const destination of destinations) {
    if (/^(?:[a-z][\w+.-]*:|\/\/)/iu.test(destination)) continue;
    const target = URL.parse(destination, `https://repository.invalid/${index}`);
    if (target?.origin !== 'https://repository.invalid') continue;
    try {
      targets.add(decodeURIComponent(target.pathname.slice(1)));
    } catch {
      // A malformed percent escape cannot identify a repository path.
    }
  }
  return targets;
}

export function repositoryViolations(added: Iterable<string>): string[] {
  const issues = pinnedDependencies();
  const indexes = new Map<string, Set<string>>();
  for (const path of new Set(added)) {
    if (path.startsWith('outputs/') || path.startsWith('docs/transfer-20261108/')) {
      issues.push(`${path}  [local-evidence] 本机验收与迁移副本只保存在本地`);
      continue;
    }
    const directory = INDEXED_DOCUMENT.exec(path)?.[1];
    if (!directory) continue;
    const index = posix.join(directory, 'README.md');
    if (path === index) continue;
    if (!indexes.has(index)) indexes.set(index, indexedPaths(index));
    if (!indexes.get(index)?.has(path)) issues.push(`${path}  [doc-index] 在 ${index} 添加文档链接`);
  }
  return issues;
}
