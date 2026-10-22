import { shanghaiDate } from './version.js';

// Installed Tauri clients read only latest.json and minisign signatures; the bridge lets them update into Electron.
export const BRIDGE_END = '2026-11-04';
export const BRIDGE_ARCHIVE = 'Dailybot.app.tar.gz';
export const BRIDGE_SIGNATURE = `${BRIDGE_ARCHIVE}.sig`;
export const BRIDGE_MANIFEST = 'latest.json';
export const LATEST_MAC = 'latest-mac.yml';

// electron-builder's default mac artifact names; the first Mac build confirms them.
const dmgName = (version: string): string => `Dailybot-${version}-arm64.dmg`;
export const macZipName = (version: string): string => `Dailybot-${version}-arm64-mac.zip`;

/** True through BRIDGE_END in Shanghai time, the same calendar the release version uses. */
export function bridgeActive(now: Date): boolean {
  return shanghaiDate(now) <= BRIDGE_END;
}

export function expectedAssets(version: string, bridge: boolean): string[] {
  const zip = macZipName(version);
  const electron = [dmgName(version), zip, `${zip}.blockmap`, LATEST_MAC];
  return bridge ? [...electron, BRIDGE_ARCHIVE, BRIDGE_SIGNATURE, BRIDGE_MANIFEST] : electron;
}

function scalar(raw: string): string {
  const value = raw.trim();
  const quoted = /^(['"])(.*)\1$/.exec(value);
  return quoted ? quoted[2]! : value;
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
    const url = /^\s+-\s+url:(.*)$/.exec(line);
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
