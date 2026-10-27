import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { savePreviousApp, timestamp } from '../desktop/electron/src/updates/state.js';
import {
  BRIDGE_ARCHIVE,
  BRIDGE_MANIFEST,
  BRIDGE_SIGNATURE,
  LATEST_MAC,
  expectedAssets,
  releaseOptions,
  type ReleaseOptions,
  latestMacFiles,
  latestMacMatches,
  macZipName,
  withoutUnpublishedFiles,
} from './release/bridge.js';
import { type CleanupAction, type PublishProgress, type ReleaseState, cleanupActions } from './release/cleanup.js';
import {
  APP_ID,
  INSTALLED_APP,
  INSTALL_HEALTH_TIMEOUT_MS,
  INSTALL_POLL_MS,
  QUIT_TIMEOUT_MS,
  installedBuildMatches,
  localInstallProblems,
  parseServiceStatus,
  updatesRoot,
  type InstallTarget,
} from './release/install.js';
import { buildManifest } from './release/manifest.js';
import { changeEntries, releaseHighlights, releaseNotes } from './release/notes.js';
import { type ReleaseEnv, preflightProblems } from './release/preflight.js';
import { SIGNING_IDENTITY_NAME, findCertificateExpiry, findSigningIdentity } from './release/signing.js';
import { uploadEach } from './release/upload.js';
import { nextVersion } from './release/version.js';
import { missingPayloadParts } from './payload.js';

const REPO = 'lighters/Dailybot';
const REPO_URL = `https://github.com/${REPO}`;
const KEYCHAIN_SERVICE = 'com.dailybot.release';
const KEYCHAIN_ACCOUNT = 'tauri-signing-key';
// electron-builder.yml lives in desktop/ and resolves its directories from there.
const BUILDER_PROJECT_DIR = 'desktop';
const DIST_DIR = 'desktop/electron/dist';
const APP_PARENT_DIR = `${DIST_DIR}/mac-arm64`;
const APP_BUNDLE = 'Dailybot.app';
const PACKAGED_HOST = join(APP_PARENT_DIR, APP_BUNDLE, 'Contents', 'Resources', 'host');
const archivePath = join(DIST_DIR, BRIDGE_ARCHIVE);
const signaturePath = join(DIST_DIR, BRIDGE_SIGNATURE);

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

function signingIdentity(): string | null {
  return findSigningIdentity(() => capture('security', ['find-identity', '-v', '-p', 'codesigning']));
}

// The expiry must come from the certificate that signs the app, so it is matched by the identity's hash.
function signingCertificateExpiry(identityHash: string | null): Date | null {
  if (identityHash === null) return null;
  const listPems = (): string => capture('security', ['find-certificate', '-a', '-c', SIGNING_IDENTITY_NAME, '-p']);
  return findCertificateExpiry(identityHash, listPems);
}

function collectEnv(now: Date, options: ReleaseOptions): ReleaseEnv {
  const remote = capture('git', ['ls-remote', 'origin', 'refs/heads/main']).split(/\s+/)[0] ?? '';
  const identity = signingIdentity();
  return {
    branch: capture('git', ['rev-parse', '--abbrev-ref', 'HEAD']),
    dirty: capture('git', ['status', '--porcelain']) !== '',
    headSha: capture('git', ['rev-parse', 'HEAD']),
    remoteSha: remote,
    ghReady: succeeds('gh', ['auth', 'status']) && succeeds('gh', ['repo', 'view', REPO]),
    signingKeyPresent: succeeds('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT]),
    bridge: options.bridge,
    local: options.local,
    signingIdentity: identity,
    certificateExpiry: signingCertificateExpiry(identity),
    now,
  };
}

function runChecks(): void {
  runVisible('pnpm', ['check']);
}

function readSigningKey(): string {
  return capture('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w']);
}

function buildHost(version: string): void {
  const versioned = { ...process.env, DAILYBOT_VERSION: version };
  runVisible('pnpm', ['build'], versioned);
  runVisible('pnpm', ['payload'], versioned);
}

// Squirrel.Mac accepts an update only when it carries the installed app's designated requirement, so every
// release is signed with the same certificate; preflight already stopped the release if it is missing.
function packageApp(version: string, identity: string, notesFile: string, options: ReleaseOptions): void {
  // A stale artifact from an earlier build would otherwise pass the artifact check.
  rmSync(DIST_DIR, { recursive: true, force: true });
  console.log(`使用代码签名证书“${SIGNING_IDENTITY_NAME}”（${identity}）`);
  runVisible('pnpm', ['desktop:build']);
  // A local install only needs the signed bundle; --dir skips the zip, DMG and block maps.
  const unpackedOnly = options.local ? ['--dir'] : [];
  runVisible('pnpm', [
    'exec',
    'electron-builder',
    '--projectDir',
    BUILDER_PROJECT_DIR,
    '--mac',
    '--arm64',
    ...unpackedOnly,
    '--publish',
    'never',
    `-c.extraMetadata.version=${version}`,
    `-c.mac.identity=${identity}`,
    // The private GitHub provider of electron-updater never reads the Release body; latest-mac.yml carries the notes.
    `-c.releaseInfo.releaseNotesFile=${notesFile}`,
  ]);
}

// Installed Tauri clients expect Dailybot.app/ at the archive root and a minisign signature beside it.
function packageBridge(): void {
  runVisible('tar', ['-czf', archivePath, '-C', APP_PARENT_DIR, APP_BUNDLE], { ...process.env, COPYFILE_DISABLE: '1' });
  const signer = { ...process.env, TAURI_SIGNING_PRIVATE_KEY: readSigningKey(), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' };
  runVisible('pnpm', ['exec', 'tauri', 'signer', 'sign', archivePath], signer);
}

function composeNotes(tag: string): string {
  const highlights = releaseHighlights(changeEntries(readFileSync('changes/index.html', 'utf8')), addedChangePages());
  return releaseNotes(highlights, `${REPO_URL}/blob/${tag}/changes/index.html`);
}

// latest.json is written into the scratch directory after upload, because it points at the uploaded archive's API URL.
function builtAssets(version: string, options: ReleaseOptions): string[] {
  return expectedAssets(version, options)
    .filter(name => name !== BRIDGE_MANIFEST)
    .map(name => join(DIST_DIR, name));
}

function zipSha512(version: string): string {
  return createHash('sha512').update(readFileSync(join(DIST_DIR, macZipName(version)))).digest('base64');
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

interface PublishInput {
  version: string;
  tag: string;
  headSha: string;
  notes: string;
  notesFile: string;
  options: ReleaseOptions;
  scratch: string;
  now: Date;
}

function publish(input: PublishInput, progress: PublishProgress): void {
  const { version, tag, headSha, notes, notesFile, scratch, now } = input;
  runVisible('git', ['tag', tag, headSha]);
  progress.tagCreated = true;
  runVisible('git', ['push', 'origin', `refs/tags/${tag}`]);
  progress.tagPushed = true;
  runVisible('gh', ['release', 'create', tag, '--repo', REPO, '--draft', '--title', tag, '--notes-file', notesFile]);
  progress.releaseCreated = true;
  uploadEach(builtAssets(version, input.options), asset => uploadAsset(tag, asset));

  if (input.options.bridge) {
    const archiveAsset = findRelease(tag).assets.find((asset) => asset.name === BRIDGE_ARCHIVE);
    if (archiveAsset === undefined) throw new Error(`Release 中缺少 ${BRIDGE_ARCHIVE}`);
    const manifestFile = join(scratch, BRIDGE_MANIFEST);
    const manifest = buildManifest({
      version,
      notes,
      pubDate: now.toISOString(),
      assetApiUrl: archiveAsset.url,
      signature: readFileSync(signaturePath, 'utf8').trim(),
    });
    writeFileSync(manifestFile, manifest);
    uploadEach([manifestFile], asset => uploadAsset(tag, asset));
  }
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

function verify(input: PublishInput): string[] {
  const { version, tag, headSha, scratch } = input;
  const differences: string[] = [];
  const latest: ReleaseRecord = JSON.parse(capture('gh', ['api', `repos/${REPO}/releases/latest`]));
  if (latest.tag_name !== tag) differences.push(`最新 Release 是 ${latest.tag_name}，应为 ${tag}`);
  const names = latest.assets.map((asset) => asset.name);
  for (const expected of expectedAssets(version, input.options)) {
    if (!names.includes(expected)) differences.push(`Release 缺少资产 ${expected}`);
  }
  if (names.includes(LATEST_MAC)) {
    const download = ['release', 'download', tag, '--repo', REPO, '--pattern', LATEST_MAC, '--dir', scratch];
    if (!succeeds('gh', download)) differences.push(`无法下载 ${LATEST_MAC}`);
    else {
      const published = readFileSync(join(scratch, LATEST_MAC), 'utf8');
      if (!latestMacMatches(published, version, zipSha512(version))) {
        differences.push(`${LATEST_MAC} 的版本或 ${macZipName(version)} 的 sha512 与本次构建不符`);
      }
      // Each listed file must be on the release, or every client's check fails with ERR_UPDATER_ASSET_NOT_FOUND.
      for (const file of latestMacFiles(published).filter(file => !names.includes(file))) {
        differences.push(`${LATEST_MAC} 列出的 ${file} 不在 Release 里，客户端会无法更新`);
      }
    }
  }
  const remoteTag = capture('git', ['ls-remote', 'origin', `refs/tags/${tag}`]).split(/\s+/)[0] ?? '';
  if (remoteTag !== headSha) differences.push(`远端 tag 指向 ${remoteTag || '（不存在）'}，本地 HEAD 是 ${headSha}`);
  return differences;
}

function serviceCli(...args: string[]): string {
  return capture(process.execPath, ['--import', 'tsx', 'scripts/service.ts', ...args]);
}

function serviceStatus(): InstallTarget {
  return parseServiceStatus(serviceCli('status', '--json'));
}

function clientRunning(): boolean {
  return capture('osascript', ['-e', `application id "${APP_ID}" is running`]) === 'true';
}

async function waitUntil(condition: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) return false;
    await new Promise(resolve => setTimeout(resolve, INSTALL_POLL_MS));
  }
  return true;
}

/**
 * Replaces the installed client with the bundle just built, the way the desktop updater would: host idle, client
 * quit, service stopped, the old bundle saved where the updater keeps its rollback copy, then a staged copy swapped
 * in. The client starts its own host on launch; the install counts only once that host answers with this build.
 */
async function installLocally(input: PublishInput): Promise<boolean> {
  const problems = localInstallProblems(serviceStatus());
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    return false;
  }
  if (clientRunning()) {
    runVisible('osascript', ['-e', `tell application id "${APP_ID}" to quit`]);
    if (!(await waitUntil(() => !clientRunning(), QUIT_TIMEOUT_MS))) {
      console.error('Dailybot 客户端没有退出，未改动已安装的应用');
      return false;
    }
  }
  serviceCli('stop');
  const saved = join(updatesRoot(homedir()), 'previous-app', APP_BUNDLE);
  savePreviousApp(INSTALLED_APP, updatesRoot(homedir()));
  console.log(`已备份当前应用到 ${saved}`);
  // ditto keeps the signature, extended attributes and symlinks the way Finder would; the swap is a rename.
  const staging = join(dirname(INSTALLED_APP), `.${APP_BUNDLE}.local-${timestamp(input.now)}`);
  rmSync(staging, { recursive: true, force: true });
  runVisible('ditto', [join(APP_PARENT_DIR, APP_BUNDLE), staging]);
  rmSync(INSTALLED_APP, { recursive: true, force: true });
  renameSync(staging, INSTALLED_APP);
  serviceCli('start');
  runVisible('open', ['-a', INSTALLED_APP]);
  const healthy = await waitUntil(() => {
    const status = serviceStatus();
    return status.healthy && installedBuildMatches(status.version, input.version, input.headSha);
  }, INSTALL_HEALTH_TIMEOUT_MS);
  if (!healthy) {
    console.error(`宿主没有在 ${INSTALL_HEALTH_TIMEOUT_MS / 1000} 秒内以 ${input.version} 报告健康。`);
    console.error(`回退：退出 Dailybot，用 ${saved} 替换 ${INSTALLED_APP}，再打开 Dailybot`);
    return false;
  }
  console.log(`已安装 ${input.version}（${input.headSha.slice(0, 7)}）到 ${INSTALLED_APP}，宿主健康；未打 tag、未上传`);
  return true;
}

/** Builds, publishes and verifies the release; returns false when it failed and the caller should exit non-zero. */
async function release(input: PublishInput, identity: string): Promise<boolean> {
  writeFileSync(input.notesFile, input.notes);
  buildHost(input.version);
  packageApp(input.version, identity, input.notesFile, input.options);
  if (input.options.bridge) packageBridge();
  const missing = input.options.local ? [] : builtAssets(input.version, input.options).filter((path) => !existsSync(path));
  // electron-builder can drop files from extraResources without an error; an app whose host cannot start must not ship.
  missing.push(...missingPayloadParts(PACKAGED_HOST, existsSync).map((part) => join(PACKAGED_HOST, part)));
  if (missing.length > 0) {
    console.error(`构建产物缺失，未做任何远端操作：\n${missing.join('\n')}`);
    return false;
  }
  if (input.options.local) return installLocally(input);
  // latest-mac.yml must name only what this release uploads; see withoutUnpublishedFiles.
  const latestMacPath = join(DIST_DIR, LATEST_MAC);
  const uploaded = builtAssets(input.version, input.options).map(path => basename(path));
  writeFileSync(latestMacPath, withoutUnpublishedFiles(readFileSync(latestMacPath, 'utf8'), uploaded));

  const progress: PublishProgress = { tagCreated: false, tagPushed: false, releaseCreated: false };
  try {
    publish(input, progress);
  } catch (error) {
    console.error(`发布失败：${error instanceof Error ? error.message : String(error)}`);
    if (!cleanupFailedRelease(input.tag, progress)) return false;
  }

  const differences = verify(input);
  for (const difference of differences) console.error(difference);
  return differences.length === 0;
}

async function main(): Promise<void> {
  const now = new Date();
  let options: ReleaseOptions;
  try {
    options = releaseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  const env = collectEnv(now, options);
  const problems = preflightProblems(env);
  // A null identity is already among the problems; checking it here also narrows the type for packaging.
  if (problems.length > 0 || env.signingIdentity === null) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  runChecks();

  const version = nextVersion(now, capture('git', ['ls-remote', '--tags', '--refs', 'origin', 'v0.*']).split('\n').map(tagName));
  const tag = `v${version}`;
  console.log(options.local ? `本地安装 ${version}（不打 tag、不上传）` : `发布 ${tag}`);
  // Notes are needed before packaging, because electron-builder writes them into latest-mac.yml.
  const notes = composeNotes(tag);
  const scratch = mkdtempSync(join(tmpdir(), 'dailybot-release-'));
  const input: PublishInput = {
    version,
    tag,
    headSha: env.headSha,
    notes,
    notesFile: join(scratch, 'notes.md'),
    options,
    scratch,
    now,
  };
  let succeeded = false;
  try {
    succeeded = await release(input, env.signingIdentity);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  // Exiting inside try would skip finally and leave the scratch notes, manifest and latest-mac.yml behind.
  if (!succeeded) process.exit(1);
  if (!options.local) console.log(`已发布 ${REPO_URL}/releases/tag/${tag}`);
}

function tagName(line: string): string {
  return line.split('refs/tags/')[1] ?? '';
}

await main();
