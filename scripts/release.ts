import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { type CleanupAction, type PublishProgress, type ReleaseState, cleanupActions } from './release/cleanup.js';
import { buildManifest } from './release/manifest.js';
import { changeEntries, releaseHighlights, releaseNotes } from './release/notes.js';
import { type ReleaseEnv, preflightProblems } from './release/preflight.js';
import { SIGNING_IDENTITY_NAME, findSigningIdentity } from './release/signing.js';
import { uploadEach } from './release/upload.js';
import { nextVersion } from './release/version.js';

const REPO = 'lighters/Dailybot';
const REPO_URL = `https://github.com/${REPO}`;
const KEYCHAIN_SERVICE = 'com.dailybot.release';
const KEYCHAIN_ACCOUNT = 'tauri-signing-key';
const CARGO_MANIFEST = 'desktop/src-tauri/Cargo.toml';
const BUNDLE_DIR = 'desktop/src-tauri/target/release/bundle';
const UPDATER_ARCHIVE = 'Dailybot.app.tar.gz';
const UPDATER_SIGNATURE = `${UPDATER_ARCHIVE}.sig`;
const MANIFEST_NAME = 'latest.json';
const TAURI_CONFIG = 'desktop/src-tauri/tauri.conf.json';
const AD_HOC_IDENTITY = '-';
const AD_HOC_WARNING =
  `未找到受信任的代码签名证书“${SIGNING_IDENTITY_NAME}”，改用 ad-hoc 签名；` +
  '每个新版本首次读取更新令牌时会再次弹出钥匙串授权（见 runbook“一次性设置：代码签名证书”）';
// rustup installs here without editing shell profiles, so children find cargo even when PATH lacks it.
const CARGO_BIN = join(homedir(), '.cargo', 'bin');
process.env.PATH = `${CARGO_BIN}:${process.env.PATH ?? ''}`;
const dmgName = (version: string): string => `Dailybot_${version}_aarch64.dmg`;
const dmgPath = (version: string): string => `${BUNDLE_DIR}/dmg/${dmgName(version)}`;
const archivePath = `${BUNDLE_DIR}/macos/${UPDATER_ARCHIVE}`;
const signaturePath = `${BUNDLE_DIR}/macos/${UPDATER_SIGNATURE}`;

interface ReleaseAsset {
  name: string;
  url: string;
}

interface ReleaseRecord {
  id: number;
  tag_name: string;
  draft: boolean;
  assets: ReleaseAsset[];
}

function capture(command: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync(command, args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

function succeeds(command: string, args: string[]): boolean {
  return spawnSync(command, args, { stdio: 'ignore' }).status === 0;
}

function runVisible(command: string, args: string[], env?: NodeJS.ProcessEnv): void {
  execFileSync(command, args, { stdio: 'inherit', env });
}

interface TauriConfig {
  bundle?: { createUpdaterArtifacts?: unknown };
  plugins?: { updater?: { pubkey?: unknown } };
}

// An unreadable config counts as "not configured", so preflight reports it instead of a stack trace.
function updaterConfigured(): boolean {
  let config: TauriConfig;
  try {
    config = JSON.parse(readFileSync(TAURI_CONFIG, 'utf8'));
  } catch {
    return false;
  }
  const pubkey = config.plugins?.updater?.pubkey;
  return typeof pubkey === 'string' && pubkey !== '' && config.bundle?.createUpdaterArtifacts === true;
}

function collectEnv(): ReleaseEnv {
  const remote = capture('git', ['ls-remote', 'origin', 'refs/heads/main']).split(/\s+/)[0] ?? '';
  return {
    branch: capture('git', ['rev-parse', '--abbrev-ref', 'HEAD']),
    dirty: capture('git', ['status', '--porcelain']) !== '',
    headSha: capture('git', ['rev-parse', 'HEAD']),
    remoteSha: remote,
    ghReady: succeeds('gh', ['auth', 'status']) && succeeds('gh', ['repo', 'view', REPO]),
    signingKeyPresent: succeeds('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT]),
    updaterConfigured: updaterConfigured(),
  };
}

function runChecks(): void {
  runVisible('pnpm', ['check']);
}

// The Tauri crate bundles desktop/payload/host as a resource, so its tests need the payload in place.
function runDesktopTests(): void {
  runVisible('cargo', ['test', '--manifest-path', CARGO_MANIFEST]);
}

function readSigningKey(): string {
  return capture('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w']);
}

function buildHost(version: string): void {
  const versioned = { ...process.env, DAILYBOT_VERSION: version };
  runVisible('pnpm', ['build'], versioned);
  runVisible('pnpm', ['payload'], versioned);
}

// Keychain access is granted to the app's designated requirement; a stable certificate keeps it across versions.
function appSigningIdentity(): string {
  const hash = findSigningIdentity(() => capture('security', ['find-identity', '-v', '-p', 'codesigning']));
  if (hash === null) {
    console.warn(AD_HOC_WARNING);
    return AD_HOC_IDENTITY;
  }
  console.log(`使用代码签名证书“${SIGNING_IDENTITY_NAME}”（${hash}）`);
  return hash;
}

function packageApp(version: string): void {
  // A stale updater archive from an earlier build would otherwise pass the artifact check.
  rmSync(BUNDLE_DIR, { recursive: true, force: true });
  const config = { version, bundle: { macOS: { signingIdentity: appSigningIdentity() } } };
  const signed = {
    ...process.env,
    TAURI_SIGNING_PRIVATE_KEY: readSigningKey(),
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '',
    // CI makes Tauri pass --skip-jenkins to bundle_dmg.sh; its Finder AppleScript can hang for half an hour.
    CI: 'true',
  };
  runVisible('pnpm', ['tauri', 'build', '--config', JSON.stringify(config)], signed);
}

// The change pages added since the last tag are what this release brings; the first release lists none.
function addedChangePages(): string[] {
  const lastTag = capture('git', ['tag', '--list', 'v0.*', '--sort=-v:refname']).split('\n')[0] ?? '';
  if (lastTag === '') return [];
  const added = capture('git', ['diff', '--name-only', '--diff-filter=A', `${lastTag}..HEAD`, '--', 'changes']);
  return added.split('\n').filter((line) => line !== '');
}

function findRelease(tag: string): ReleaseRecord {
  const releases: ReleaseRecord[] = JSON.parse(capture('gh', ['api', `repos/${REPO}/releases`]));
  const release = releases.find((item) => item.tag_name === tag);
  if (release === undefined) throw new Error(`找不到 Release ${tag}`);
  return release;
}

// --clobber replaces whatever a dropped attempt left behind under the same name.
function uploadAsset(tag: string, asset: string): boolean {
  const result = spawnSync('gh', ['release', 'upload', tag, '--repo', REPO, asset, '--clobber'], { stdio: 'inherit' });
  return result.status === 0;
}

function publish(version: string, tag: string, headSha: string, scratch: string, now: Date, progress: PublishProgress): void {
  const highlights = releaseHighlights(changeEntries(readFileSync('changes/index.html', 'utf8')), addedChangePages());
  const notes = releaseNotes(highlights, `${REPO_URL}/blob/${tag}/changes/index.html`);
  const notesFile = join(scratch, 'notes.md');
  writeFileSync(notesFile, notes);

  runVisible('git', ['tag', tag, headSha]);
  progress.tagCreated = true;
  runVisible('git', ['push', 'origin', `refs/tags/${tag}`]);
  progress.tagPushed = true;
  runVisible('gh', ['release', 'create', tag, '--repo', REPO, '--draft', '--title', tag, '--notes-file', notesFile]);
  progress.releaseCreated = true;
  uploadEach([dmgPath(version), archivePath, signaturePath], asset => uploadAsset(tag, asset));

  const archiveAsset = findRelease(tag).assets.find((asset) => asset.name === UPDATER_ARCHIVE);
  if (archiveAsset === undefined) throw new Error(`Release 中缺少 ${UPDATER_ARCHIVE}`);
  const manifestFile = join(scratch, MANIFEST_NAME);
  const manifest = buildManifest({
    version,
    notes,
    pubDate: now.toISOString(),
    assetApiUrl: archiveAsset.url,
    signature: readFileSync(signaturePath, 'utf8').trim(),
  });
  writeFileSync(manifestFile, manifest);
  uploadEach([manifestFile], asset => uploadAsset(tag, asset));
  runVisible('gh', ['release', 'edit', tag, '--repo', REPO, '--draft=false']);
}

function readReleaseState(tag: string): ReleaseState {
  try {
    const view: { isDraft: boolean } = JSON.parse(capture('gh', ['release', 'view', tag, '--repo', REPO, '--json', 'isDraft']));
    return view.isDraft ? 'draft' : 'published';
  } catch {
    return 'unknown';
  }
}

const CLEANUP_STEPS: Record<CleanupAction, { done: string; manual: (tag: string) => string; run: (tag: string) => boolean }> = {
  'delete-release': {
    done: '草稿 Release',
    manual: (tag) => `在 GitHub 上删除草稿 Release ${tag}`,
    run: (tag) => succeeds('gh', ['release', 'delete', tag, '--repo', REPO, '--yes']),
  },
  'delete-remote-tag': {
    done: '远端 tag',
    manual: (tag) => `运行 git push origin :refs/tags/${tag}`,
    run: (tag) => succeeds('git', ['push', 'origin', `:refs/tags/${tag}`]),
  },
  'delete-local-tag': {
    done: '本地 tag',
    manual: (tag) => `运行 git tag -d ${tag}`,
    run: (tag) => succeeds('git', ['tag', '-d', tag]),
  },
};

/** Returns true when the release turned out to be published, so the caller verifies instead of failing. */
function cleanupFailedRelease(tag: string, progress: PublishProgress): boolean {
  const state = progress.releaseCreated ? readReleaseState(tag) : 'unknown';
  const actions = cleanupActions(progress, state);
  if (progress.releaseCreated && state !== 'draft') {
    console.error(`Release ${tag} 状态为${state === 'published' ? '已发布' : '未知'}，未做任何删除，请手动核对`);
  }
  for (const action of actions) {
    const step = CLEANUP_STEPS[action];
    if (step.run(tag)) console.error(`已清理${step.done}`);
    else console.error(`清理${step.done}失败，请手动处理：${step.manual(tag)}`);
  }
  return state === 'published';
}

function verify(version: string, tag: string, headSha: string): string[] {
  const differences: string[] = [];
  const latest: ReleaseRecord = JSON.parse(capture('gh', ['api', `repos/${REPO}/releases/latest`]));
  if (latest.tag_name !== tag) differences.push(`最新 Release 是 ${latest.tag_name}，应为 ${tag}`);
  const names = latest.assets.map((asset) => asset.name);
  for (const expected of [dmgName(version), UPDATER_ARCHIVE, UPDATER_SIGNATURE, MANIFEST_NAME]) {
    if (!names.includes(expected)) differences.push(`Release 缺少资产 ${expected}`);
  }
  const remoteTag = capture('git', ['ls-remote', 'origin', `refs/tags/${tag}`]).split(/\s+/)[0] ?? '';
  if (remoteTag !== headSha) differences.push(`远端 tag 指向 ${remoteTag || '（不存在）'}，本地 HEAD 是 ${headSha}`);
  return differences;
}

function main(): void {
  const env = collectEnv();
  const problems = preflightProblems(env);
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  runChecks();

  const now = new Date();
  const version = nextVersion(now, capture('git', ['ls-remote', '--tags', '--refs', 'origin', 'v0.*']).split('\n').map(tagName));
  const tag = `v${version}`;
  console.log(`发布 ${tag}`);
  buildHost(version);
  runDesktopTests();
  packageApp(version);
  const missing = [dmgPath(version), archivePath, signaturePath].filter((path) => !existsSync(path));
  if (missing.length > 0) {
    console.error(`构建产物缺失，未做任何远端操作：\n${missing.join('\n')}`);
    process.exit(1);
  }

  const scratch = mkdtempSync(join(tmpdir(), 'dailybot-release-'));
  const progress: PublishProgress = { tagCreated: false, tagPushed: false, releaseCreated: false };
  let failed = false;
  try {
    publish(version, tag, env.headSha, scratch, now, progress);
  } catch (error) {
    console.error(`发布失败：${error instanceof Error ? error.message : String(error)}`);
    failed = !cleanupFailedRelease(tag, progress);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  // Exiting inside catch would skip finally and leave the scratch notes and manifest behind.
  if (failed) process.exit(1);

  const differences = verify(version, tag, env.headSha);
  if (differences.length > 0) {
    for (const difference of differences) console.error(difference);
    process.exit(1);
  }
  console.log(`已发布 ${REPO_URL}/releases/tag/${tag}`);
}

function tagName(line: string): string {
  return line.split('refs/tags/')[1] ?? '';
}

main();
