import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildManifest } from './release/manifest.js';
import { latestChangesPage, releaseNotes } from './release/notes.js';
import { type ReleaseEnv, preflightProblems } from './release/preflight.js';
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
const NOTES_FALLBACK_COUNT = 20;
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

function collectEnv(): ReleaseEnv {
  const remote = capture('git', ['ls-remote', 'origin', 'refs/heads/main']).split(/\s+/)[0] ?? '';
  return {
    branch: capture('git', ['rev-parse', '--abbrev-ref', 'HEAD']),
    dirty: capture('git', ['status', '--porcelain']) !== '',
    headSha: capture('git', ['rev-parse', 'HEAD']),
    remoteSha: remote,
    ghReady: succeeds('gh', ['auth', 'status']) && succeeds('gh', ['repo', 'view', REPO]),
    signingKeyPresent: succeeds('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT]),
  };
}

function runChecks(): void {
  runVisible('pnpm', ['check']);
  runVisible('cargo', ['test', '--manifest-path', CARGO_MANIFEST]);
}

function readSigningKey(): string {
  return capture('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w']);
}

function build(version: string): void {
  const versioned = { ...process.env, DAILYBOT_VERSION: version };
  runVisible('pnpm', ['build'], versioned);
  runVisible('pnpm', ['payload'], versioned);
  const signed = { ...process.env, TAURI_SIGNING_PRIVATE_KEY: readSigningKey() };
  runVisible('pnpm', ['tauri', 'build', '--config', JSON.stringify({ version })], signed);
}

function commitSubjects(): string[] {
  const lastTag = capture('git', ['tag', '--list', 'v0.*', '--sort=-v:refname']).split('\n')[0] ?? '';
  const range = lastTag === '' ? ['-n', String(NOTES_FALLBACK_COUNT)] : [`${lastTag}..HEAD`];
  return capture('git', ['log', ...range, '--pretty=%s']).split('\n').filter((line) => line !== '');
}

function findRelease(tag: string): ReleaseRecord {
  const releases: ReleaseRecord[] = JSON.parse(capture('gh', ['api', `repos/${REPO}/releases`]));
  const release = releases.find((item) => item.tag_name === tag);
  if (release === undefined) throw new Error(`找不到 Release ${tag}`);
  return release;
}

function publish(version: string, tag: string, scratch: string, now: Date): void {
  const page = latestChangesPage(readdirSync('changes'), now);
  const notes = releaseNotes(commitSubjects(), page === null ? null : `${REPO_URL}/blob/${tag}/${page}`);
  const notesFile = join(scratch, 'notes.md');
  writeFileSync(notesFile, notes);

  runVisible('git', ['tag', tag]);
  runVisible('git', ['push', 'origin', `refs/tags/${tag}`]);
  runVisible('gh', ['release', 'create', tag, '--repo', REPO, '--draft', '--title', tag, '--notes-file', notesFile]);
  runVisible('gh', ['release', 'upload', tag, '--repo', REPO, dmgPath(version), archivePath, signaturePath]);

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
  runVisible('gh', ['release', 'upload', tag, '--repo', REPO, manifestFile]);
  runVisible('gh', ['release', 'edit', tag, '--repo', REPO, '--draft=false']);
}

/** Only used before the release is made public; a published release is never deleted. */
function cleanupFailedRelease(tag: string): void {
  succeeds('gh', ['release', 'delete', tag, '--repo', REPO, '--yes']);
  succeeds('git', ['push', 'origin', `:refs/tags/${tag}`]);
  succeeds('git', ['tag', '-d', tag]);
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
  build(version);

  const scratch = mkdtempSync(join(tmpdir(), 'dailybot-release-'));
  try {
    publish(version, tag, scratch, now);
  } catch (error) {
    cleanupFailedRelease(tag);
    console.error(`发布失败，已清理草稿 Release 和 tag：${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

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
