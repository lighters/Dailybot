import { MAC_DMG_NAME } from '../../src/contracts/release.js';
import { shanghaiDate } from './version.js';

// Installed Tauri clients read only latest.json and minisign signatures; the bridge lets them update into Electron.
export const BRIDGE_END = '2026-11-04';
export const BRIDGE_ARCHIVE = 'Dailybot.app.tar.gz';
export const BRIDGE_SIGNATURE = `${BRIDGE_ARCHIVE}.sig`;
export const BRIDGE_MANIFEST = 'latest.json';
export const LATEST_MAC = 'latest-mac.yml';

// The updater ZIP remains versioned; the DMG uses the shared stable download name.
export const macZipName = (version: string): string => `Dailybot-${version}-arm64-mac.zip`;

/** True through BRIDGE_END in Shanghai time, the same calendar the release version uses. */
export function bridgeActive(now: Date): boolean {
  return shanghaiDate(now) <= BRIDGE_END;
}

/** Public releases include first-install and updater artifacts; the Tauri bridge remains opt-in. */
export interface ReleaseOptions {
  dmg: boolean;
  bridge: boolean;
  /** Build, sign and install into /Applications on this Mac only: no tag, no GitHub release, nothing uploaded. */
  local: boolean;
}

const RELEASE_FLAGS: Record<string, keyof ReleaseOptions> = { '--dmg': 'dmg', '--bridge': 'bridge', '--local': 'local' };
export const LOCAL_EXCLUSIVE = '--local 只装到这台 Mac，不能与 --dmg、--bridge 同时使用';

export function releaseOptions(argv: readonly string[]): ReleaseOptions {
  const options: ReleaseOptions = { dmg: false, bridge: false, local: false };
  for (const arg of argv) {
    const flag = RELEASE_FLAGS[arg];
    if (flag === undefined) throw new Error(`未知参数 ${arg}（可用：--dmg、--bridge、--local）`);
    options[flag] = true;
  }
  if (options.local && (options.dmg || options.bridge)) throw new Error(LOCAL_EXCLUSIVE);
  if (!options.local) options.dmg = true;
  return options;
}

export function expectedAssets(version: string, options: ReleaseOptions): string[] {
  if (options.local) return [];
  const zip = macZipName(version);
  const update = [MAC_DMG_NAME, zip, `${zip}.blockmap`, LATEST_MAC];
  return options.bridge ? [...update, BRIDGE_ARCHIVE, BRIDGE_SIGNATURE, BRIDGE_MANIFEST] : update;
}

function scalar(raw: string): string {
  const value = raw.trim();
  const quoted = /^(['"])(.*)\1$/.exec(value);
  return quoted ? quoted[2]! : value;
}

const FILE_URL = /^\s+-\s+url:(.*)$/;

/** The files latest-mac.yml lists; electron-updater looks each one up on the release and fails if any is missing. */
export function latestMacFiles(yaml: string): string[] {
  return yaml.split('\n').flatMap(line => {
    const url = FILE_URL.exec(line);
    return url ? [scalar(url[1]!)] : [];
  });
}

/**
 * electron-builder lists every artifact it built, including a DMG this release may not upload. Each `files` entry
 * that is not uploaded is removed with its indented lines; everything else is kept byte for byte.
 */
export function withoutUnpublishedFiles(yaml: string, uploaded: readonly string[]): string {
  let dropping = false;
  return yaml
    .split('\n')
    .filter(line => {
      const url = FILE_URL.exec(line);
      if (url) dropping = !uploaded.includes(scalar(url[1]!));
      else if (!/^\s/.test(line)) dropping = false;
      return !dropping;
    })
    .join('\n');
}

/**
 * Checks the published latest-mac.yml against this release: its top-level version and the sha512 (base64) of the
 * `.zip` entry under `files`, which is what electron-updater downloads and verifies on macOS.
 */
export function latestMacMatches(yaml: string, version: string, zipSha512: string): boolean {
  const lines = yaml.split('\n');
  const versionLine = lines.map(line => /^version:(.*)$/.exec(line)?.[1]).find(value => value !== undefined);
  if (versionLine === undefined || scalar(versionLine) !== version) return false;
  const zip = macZipName(version);
  let inZipEntry = false;
  for (const line of lines) {
    const url = FILE_URL.exec(line);
    if (url) {
      inZipEntry = scalar(url[1]!) === zip;
      continue;
    }
    if (/^\S/.test(line)) inZipEntry = false;
    const sha512 = /^\s+sha512:(.*)$/.exec(line);
    if (inZipEntry && sha512) return scalar(sha512[1]!) === zipSha512;
  }
  return false;
}
