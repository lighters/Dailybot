import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(), spawnSync: vi.fn() }));
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const scratchDirectories = new Set<string>();
  return {
    ...actual,
    existsSync: vi.fn(actual.existsSync),
    readFileSync: vi.fn(actual.readFileSync),
    writeFileSync: vi.fn(actual.writeFileSync),
    mkdtempSync: vi.fn((prefix: string) => {
      const directory = actual.mkdtempSync(prefix);
      scratchDirectories.add(directory);
      return directory;
    }),
    rmSync: vi.fn((path: Parameters<typeof actual.rmSync>[0], options?: Parameters<typeof actual.rmSync>[1]) => {
      const directory = String(path);
      if (directory === 'desktop/electron/dist') return;
      if (!scratchDirectories.has(directory)) throw new Error(`Unexpected deletion: ${directory}`);
      actual.rmSync(path, options);
      scratchDirectories.delete(directory);
    }),
  };
});
vi.mock('../scripts/release/signing.js', () => ({
  SIGNING_IDENTITY_NAME: 'Dailybot Local Signing',
  findSigningIdentity: () => 'synthetic-signing-identity',
  findCertificateExpiry: () => new Date('2030-01-01T00:00:00Z'),
  certificateExpiresSoon: () => false,
}));

const SOURCE_SHA = 'a'.repeat(40);
const PUBLIC_SHA = 'b'.repeat(40);
const OTHER_SHA = 'c'.repeat(40);
const PUBLIC_REPO = 'lighters/Dailybot-Releases';
const DAY = '20261113';
const VERSION = `0.${DAY}.8`;
const TAG = `v${VERSION}`;
const ZIP = `Dailybot-${VERSION}-arm64-mac.zip`;
const DMG = 'Dailybot-mac-arm64.dmg';
const INSTALLED = '/Applications/Dailybot.app';
const CANDIDATE = 'desktop/electron/dist/mac-arm64/Dailybot.app';
const CHANNEL = `${CANDIDATE}/Contents/Resources/app-update.yml`;
const zipBytes = Buffer.from('synthetic zip');
let visibility: string;
let remoteSha: string;
let headSha: string;
let buildSha: string;
let sourceTagSha: string;
let publicTagSha: string;
let publicDefaultSha: string;
let sourceUrl: string;
let sourceTags: string[];
let publicTags: string[];
let privateAfterUpload: boolean;
let missingDmg: boolean;
let failUpload: boolean;
let driftDuringBuild: 'head' | 'remote' | null;
let localVersion: string;
let localFailure: 'signature' | 'identity' | 'newer client' | 'bundle version' | 'config' | null;
let virtualFiles: Map<string, string>;
let originalArgv: string[];

function commandCalls(): string[][] {
  return [...vi.mocked(execFileSync).mock.calls, ...vi.mocked(spawnSync).mock.calls]
    .map(([command, args]) => [String(command), ...(args as string[])]);
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-13T06:00:00Z'));
  originalArgv = process.argv;
  process.argv = ['node', 'scripts/release.ts'];
  visibility = 'public';
  remoteSha = SOURCE_SHA;
  headSha = SOURCE_SHA;
  buildSha = SOURCE_SHA;
  sourceTagSha = SOURCE_SHA;
  publicTagSha = PUBLIC_SHA;
  publicDefaultSha = PUBLIC_SHA;
  sourceUrl = 'https://github.com/lighters/Dailybot.git';
  sourceTags = [`v0.${DAY}.4`];
  publicTags = [`v0.${DAY}.7`];
  privateAfterUpload = false;
  missingDmg = false;
  failUpload = false;
  driftDuringBuild = null;
  localVersion = `0.${DAY}.7`;
  localFailure = null;
  virtualFiles = new Map();
  virtualFiles.set(CHANNEL, [
    'provider: github', 'owner: lighters', 'repo: Dailybot-Releases', 'private: false',
    'updaterCacheDirName: dailybot-desktop-updater',
  ].join('\n'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('release stopped'); });
  vi.mocked(existsSync).mockImplementation(path => !(missingDmg && String(path).endsWith(DMG)));
  vi.mocked(readFileSync).mockImplementation((path, options) => {
    const file = String(path);
    if (file === CHANNEL) return localFailure === 'config' ? '' : virtualFiles.get(file)!;
    if (file.endsWith('build-info.json')) {
      return JSON.stringify({ version: VERSION, commit: buildSha, dirty: false, builtAt: new Date().toISOString() });
    }
    if (file === 'changes/index.html') return '<html></html>';
    if (file.endsWith(ZIP)) return zipBytes;
    if (file.endsWith('latest-mac.yml')) {
      return virtualFiles.get(file) ?? `version: ${VERSION}\nfiles:\n  - url: ${ZIP}\n    sha512: synthetic\n  - url: ${DMG}\n`;
    }
    throw new Error(`Unexpected file read: ${file} ${String(options)}`);
  });
  vi.mocked(writeFileSync).mockImplementation((path, data) => {
    virtualFiles.set(String(path), String(data));
  });
  // Avoid invoking any real executable, including signing, git, gh, build and application controls.
  vi.mocked(execFileSync).mockImplementation((command, args) => {
    const call = [String(command), ...(args as string[])].join(' ');
    if (call === 'git ls-remote origin refs/heads/main') return `${remoteSha}\trefs/heads/main`;
    if (call === 'git rev-parse --abbrev-ref HEAD') return 'main';
    if (call === 'git rev-parse HEAD') return headSha;
    if (call === 'git status --porcelain') return '';
    if (call.startsWith('git remote get-url')) return sourceUrl;
    if (call.startsWith('git ls-remote --tags --refs origin')) {
      return sourceTags.map(tag => `${SOURCE_SHA}\trefs/tags/${tag}`).join('\n');
    }
    if (call.startsWith('git ls-remote origin refs/tags/')) return `${sourceTagSha}\trefs/tags/${TAG}`;
    if (call.startsWith('git tag --list')) return '';
    if (call.startsWith('gh api') && call.includes('/git/matching-refs/tags/')) {
      return publicTags.map(tag => `refs/tags/${tag}`).join('\n');
    }
    if (call === `gh api repos/${PUBLIC_REPO}`) return JSON.stringify({ visibility, default_branch: 'main' });
    if (call === `gh api repos/${PUBLIC_REPO}/git/ref/heads/main`) {
      return JSON.stringify({ object: { sha: publicDefaultSha } });
    }
    if (call === `gh api repos/${PUBLIC_REPO}/git/ref/tags/${TAG}`) {
      return JSON.stringify({ object: { sha: publicTagSha } });
    }
    if (call === `gh api repos/${PUBLIC_REPO}/releases/latest`) {
      return JSON.stringify({ tag_name: TAG, assets: [DMG, ZIP, `${ZIP}.blockmap`, 'latest-mac.yml'].map(name => ({ name })) });
    }
    if (call.startsWith('gh release view')) return JSON.stringify({ isDraft: true });
    if (call === 'pnpm build') {
      if (driftDuringBuild === 'head') headSha = OTHER_SHA;
      if (driftDuringBuild === 'remote') remoteSha = OTHER_SHA;
      if (localFailure === 'newer client') localVersion = VERSION;
      return '';
    }
    if (call.startsWith('/usr/bin/plutil -extract CFBundleShortVersionString ')) {
      if (call.endsWith(`${CANDIDATE}/Contents/Info.plist`)) return localFailure === 'bundle version' ? localVersion : VERSION;
      if (call.includes('/previous-app/')) return `0.${DAY}.6`;
      if (call.endsWith(`${INSTALLED}/Contents/Info.plist`)) return localVersion;
    }
    if (call.endsWith('scripts/service.ts status --json')) {
      // Exercise the real local checks but stop before any client or service mutation.
      const status = { installed: true, source: 'app', health: { ok: true, activeTasks: 1 } };
      return JSON.stringify({ ok: true, status });
    }
    if (call.startsWith('pnpm ') || call.startsWith('git tag ') || call.startsWith('git push ') || call.startsWith('gh release ')) {
      return '';
    }
    throw new Error(`Unexpected executable: ${call}`);
  });
  vi.mocked(spawnSync).mockImplementation((command, args) => {
    const call = [String(command), ...(args as string[])].join(' ');
    if (command === '/usr/bin/codesign') {
      const check = call.includes(' -R ') ? 'identity' : 'signature';
      return { status: localFailure === check ? 1 : 0 } as ReturnType<typeof spawnSync>;
    }
    if (privateAfterUpload && call.startsWith('gh release upload')) visibility = 'private';
    return { status: failUpload && call.startsWith('gh release upload') ? 1 : 0 } as ReturnType<typeof spawnSync>;
  });
});

afterEach(() => {
  process.argv = originalArgv;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function mockPublishedDownload(): void {
  vi.mocked(spawnSync).mockImplementation((command, args) => {
    const values = args as string[];
    if (command === 'gh' && values[1] === 'download') {
      const directory = values[values.indexOf('--dir') + 1]!;
      virtualFiles.set(`${directory}/latest-mac.yml`, virtualFiles.get('desktop/electron/dist/latest-mac.yml')!);
    }
    return { status: 0 } as ReturnType<typeof spawnSync>;
  });
}

test('publishes installers and updater files publicly while source tags remain on private origin', async () => {
  // Verification reads the published metadata; provide the actual hash for the synthetic archive.
  const { createHash } = await import('node:crypto');
  const sha = createHash('sha512').update(zipBytes).digest('base64');
  virtualFiles.set('desktop/electron/dist/latest-mac.yml',
    `version: ${VERSION}\nfiles:\n  - url: ${ZIP}\n    sha512: ${sha}\n  - url: ${DMG}\n`);
  mockPublishedDownload();
  await import('../scripts/release.js');
  const calls = commandCalls();
  expect(calls).toContainEqual(['gh', 'repo', 'view', PUBLIC_REPO]);
  expect(calls).toContainEqual(['git', 'tag', TAG, SOURCE_SHA]);
  expect(calls).toContainEqual(['git', 'push', 'origin', `refs/tags/${TAG}`]);
  const create = calls.find(call => call[0] === 'gh' && call[1] === 'release' && call[2] === 'create')!;
  expect(create).toContain(PUBLIC_REPO);
  expect(create[create.indexOf('--target') + 1]).toBe(PUBLIC_SHA);
  expect(create).not.toContain(SOURCE_SHA);
  const uploaded = calls.filter(call => call[1] === 'release' && call[2] === 'upload');
  expect(uploaded.map(call => call[6])).toEqual(
    [DMG, ZIP, `${ZIP}.blockmap`, 'latest-mac.yml'].map(name => `desktop/electron/dist/${name}`),
  );
  expect(uploaded.every(call => call.includes(PUBLIC_REPO))).toBe(true);
  const packaging = calls.find(call => call.includes('electron-builder'))!;
  expect(packaging[packaging.indexOf('--mac') + 1]).toBe('--arm64');
  expect(calls.some(call => call[0] === '/usr/bin/plutil' || call[0] === '/usr/bin/codesign')).toBe(false);
  expect(packaging).toContain(`-c.dmg.artifactName=${DMG}`);
  expect(packaging).toContain('-c.publish.repo=Dailybot-Releases');
  expect(packaging).toContain('-c.publish.private=false');
  const notes = [...virtualFiles.entries()].find(([path]) => path.endsWith('/notes.md'))![1];
  expect(notes).toContain(`https://github.com/${PUBLIC_REPO}/releases/tag/${TAG}`);
  expect(notes).not.toContain('Dailybot/blob/');
});

test('refuses a private distribution repository before building or tagging', async () => {
  visibility = 'private';
  await expect(import('../scripts/release.js')).rejects.toThrow();
  expect(commandCalls().some(call => call[0] === 'pnpm' || call.includes('create') || call[1] === 'push')).toBe(false);
});

test('local builds use the ZIP target for signed update metadata without uploading, then enforce the idle check', async () => {
  process.argv.push('--local');
  await expect(import('../scripts/release.js')).rejects.toThrow('release stopped');
  const calls = commandCalls();
  const packaging = calls.find(call => call.includes('electron-builder'))!;
  expect(packaging.slice(packaging.indexOf('--mac'), packaging.indexOf('--publish') + 2))
    .toEqual(['--mac', 'zip', '--arm64', '--publish', 'never']);
  expect(packaging).toContain(`-c.extraMetadata.version=${VERSION}`);
  expect(calls).toContainEqual(['/usr/bin/codesign', '--verify', '--deep', '--strict', CANDIDATE]);
  expect(calls).toContainEqual([
    '/usr/bin/codesign', '--verify', '-R', '=identifier "com.dailybot.desktop" and certificate leaf = H"synthetic-signing-identity"',
    INSTALLED, CANDIDATE,
  ]);
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('1 项任务'));
  expect(calls.some(call => call[0] === 'gh' || call[1] === 'push' || (call[1] === 'tag' && !call.includes('--list')))).toBe(false);
  expect(calls.some(call => call.includes('stop') || call[0] === 'ditto' || call[0] === 'osascript')).toBe(false);
});

test.each([
  ['config', 'app-update.yml'], ['signature', '签名'], ['identity', '签名'],
  ['newer client', '版本未递增'], ['bundle version', '版本不一致'],
] as const)('local mode aborts for %s before touching the service', async (problem, reason) => {
  process.argv.push('--local');
  localFailure = problem;
  await expect(import('../scripts/release.js')).rejects.toThrow(reason);
  expect(commandCalls().some(call => call.includes('scripts/service.ts') || call[0] === 'osascript' || call[0] === 'ditto')).toBe(false);
});

test.each(['head', 'build', 'remote'] as const)('refuses a changed %s SHA before creating source tags', async kind => {
  driftDuringBuild = kind === 'build' ? null : kind;
  buildSha = kind === 'build' ? OTHER_SHA : SOURCE_SHA;
  await expect(import('../scripts/release.js')).rejects.toThrow();
  expect(commandCalls().some(call => call[1] === 'push' || call.includes('create'))).toBe(false);
});

test.each([
  { source: 9, published: 7, next: 10 },
  { source: 4, published: 11, next: 12 },
])('version selection advances past source $source and public $published tags', async ({ source, published, next }) => {
  sourceTags = [`v0.${DAY}.${source}`];
  publicTags = [`v0.${DAY}.${published}`];
  await expect(import('../scripts/release.js')).rejects.toThrow('release stopped');
  expect(console.log).toHaveBeenCalledWith(`发布 v0.${DAY}.${next}`);
  expect(commandCalls().some(call => call[1] === 'push')).toBe(false);
});

test('validates the pushed private source tag before creating the public release', async () => {
  sourceTagSha = OTHER_SHA;
  await expect(import('../scripts/release.js')).rejects.toThrow();
  expect(commandCalls()).toContainEqual(['git', 'push', 'origin', `refs/tags/${TAG}`]);
  expect(commandCalls().some(call => call.includes('create'))).toBe(false);
});

test('refuses a source origin that points at the public distribution repository', async () => {
  sourceUrl = `https://github.com/${PUBLIC_REPO}.git`;
  await expect(import('../scripts/release.js')).rejects.toThrow('origin 必须指向源码仓库');
  expect(commandCalls().some(call => call[0] === 'pnpm' || call[1] === 'push')).toBe(false);
});

test('refuses invalid public default branch refs before building or creating tags', async () => {
  publicDefaultSha = 'invalid';
  await expect(import('../scripts/release.js')).rejects.toThrow('公开发行仓库的 Git 引用无效');
  expect(commandCalls().some(call => call[0] === 'pnpm' || call[1] === 'push')).toBe(false);
});

test('refuses to publish if the distribution repository becomes private during upload', async () => {
  privateAfterUpload = true;
  await expect(import('../scripts/release.js')).rejects.toThrow('release stopped');
  const calls = commandCalls();
  expect(calls.some(call => call.includes('--draft=false'))).toBe(false);
  expect(calls).toContainEqual(['gh', 'release', 'delete', TAG, '--repo', PUBLIC_REPO, '--yes']);
});

test('a missing default DMG stops publication before creating source tags', async () => {
  missingDmg = true;
  await expect(import('../scripts/release.js')).rejects.toThrow('release stopped');
  expect(commandCalls().some(call => call[1] === 'push' || call.includes('create'))).toBe(false);
});

test('verification rejects a public release tag pointing at a different commit', async () => {
  publicTagSha = OTHER_SHA;
  mockPublishedDownload();
  await expect(import('../scripts/release.js')).rejects.toThrow('release stopped');
  expect(console.error).toHaveBeenCalledWith('公开发行 tag 与本次冻结的公开默认分支提交不符');
});

test('failed uploads delete the public draft and clean source tags only from private origin', async () => {
  failUpload = true;
  await expect(import('../scripts/release.js')).rejects.toThrow();
  const calls = commandCalls();
  expect(calls).toContainEqual(['gh', 'release', 'delete', TAG, '--repo', PUBLIC_REPO, '--yes']);
  expect(calls).toContainEqual(['git', 'push', 'origin', `:refs/tags/${TAG}`]);
  expect(calls).toContainEqual(['git', 'tag', '-d', TAG]);
});
