import { expect, test } from 'vitest';
import { DOWNLOAD_URL, MAC_DMG_NAME } from '../src/contracts/release.js';
import {
  BRIDGE_END,
  LOCAL_EXCLUSIVE,
  bridgeActive,
  expectedAssets,
  latestMacFiles,
  latestMacMatches,
  releaseOptions,
  withoutUnpublishedFiles,
} from '../scripts/release/bridge.js';

const VERSION = '0.20261021.3';
const ZIP_SHA512 = 'q1w2e3r4t5y6u7i8o9p0+/ZIPSHA==';
const DMG_SHA512 = 'a1s2d3f4g5h6j7k8l9+/DMGSHA==';

// The layout of the latest-mac.yml electron-builder 26.17.0 wrote for a `--publish never` build of 0.20261021.99 on
// the Mac (2026-10-21), with the version and the zip sha512 as parameters.
function latestMac(version: string, zipSha512: string): string {
  return [
    `version: ${version}`,
    'files:',
    `  - url: Dailybot-${version}-arm64-mac.zip`,
    `    sha512: ${zipSha512}`,
    '    size: 163692773',
    `  - url: Dailybot-${version}-arm64.dmg`,
    `    sha512: ${DMG_SHA512}`,
    '    size: 169768665',
    `path: Dailybot-${version}-arm64-mac.zip`,
    `sha512: ${zipSha512}`,
    'releaseNotes: |',
    '  本次更新',
    '  · 验收构建：只用于 Mac 上的发布构建检查。',
    `  完整更新记录：https://github.com/lighters/Dailybot/blob/v${version}/changes/index.html`,
    "releaseDate: '2026-10-21T15:35:00.937Z'",
    '',
  ].join('\n');
}

test('the bridge runs through 2026-11-04 Shanghai time and stops on 11-05', () => {
  expect(BRIDGE_END).toBe('2026-11-04');
  expect(bridgeActive(new Date('2026-11-04T15:59:00Z'))).toBe(true);
  expect(bridgeActive(new Date('2026-11-04T16:00:00Z'))).toBe(false);
});

test('public releases always include the fixed DMG download and versioned updater files', () => {
  const update = [`Dailybot-${VERSION}-arm64-mac.zip`, `Dailybot-${VERSION}-arm64-mac.zip.blockmap`, 'latest-mac.yml'];
  const bridge = ['Dailybot.app.tar.gz', 'Dailybot.app.tar.gz.sig', 'latest.json'];
  expect(expectedAssets(VERSION, releaseOptions([]))).toEqual([MAC_DMG_NAME, ...update]);
  expect(expectedAssets(VERSION, releaseOptions(['--dmg']))).toEqual([MAC_DMG_NAME, ...update]);
  expect(expectedAssets(VERSION, releaseOptions(['--bridge']))).toEqual([MAC_DMG_NAME, ...update, ...bridge]);
  expect(expectedAssets(VERSION, { dmg: false, bridge: false, local: false })).toEqual([MAC_DMG_NAME, ...update]);
  expect(expectedAssets(VERSION, releaseOptions(['--local']))).toEqual([]);
  expect(DOWNLOAD_URL).toBe('https://github.com/lighters/Dailybot-Releases/releases/latest/download/Dailybot-mac-arm64.dmg');
  expect(expectedAssets('0.20261113.9', releaseOptions([]))[0]).toBe(MAC_DMG_NAME);
});

test('releaseOptions reads --dmg, --bridge and --local and refuses anything else', () => {
  expect(releaseOptions([])).toEqual({ dmg: true, bridge: false, local: false });
  expect(releaseOptions(['--dmg'])).toEqual({ dmg: true, bridge: false, local: false });
  expect(releaseOptions(['--bridge', '--dmg'])).toEqual({ dmg: true, bridge: true, local: false });
  expect(releaseOptions(['--local'])).toEqual({ dmg: false, bridge: false, local: true });
  expect(() => releaseOptions(['--dmgs'])).toThrow('未知参数 --dmgs（可用：--dmg、--bridge、--local）');
});

test('a local install cannot also upload the DMG or the Tauri bridge', () => {
  expect(() => releaseOptions(['--local', '--dmg'])).toThrow(LOCAL_EXCLUSIVE);
  expect(() => releaseOptions(['--bridge', '--local'])).toThrow(LOCAL_EXCLUSIVE);
  expect(LOCAL_EXCLUSIVE).toBe('--local 只装到这台 Mac，不能与 --dmg、--bridge 同时使用');
});

test('latestMacMatches accepts the version and zip sha512 electron-builder wrote', () => {
  expect(latestMacMatches(latestMac(VERSION, ZIP_SHA512), VERSION, ZIP_SHA512)).toBe(true);
  expect(latestMacMatches(latestMac(VERSION, `'${ZIP_SHA512}'`).replace(`version: ${VERSION}`, `version: '${VERSION}'`),
    VERSION, ZIP_SHA512)).toBe(true);
});

test('latestMacMatches rejects another version or another zip sha512', () => {
  expect(latestMacMatches(latestMac('0.20261021.2', ZIP_SHA512), VERSION, ZIP_SHA512)).toBe(false);
  expect(latestMacMatches(latestMac(VERSION, ZIP_SHA512), VERSION, DMG_SHA512)).toBe(false);
  expect(latestMacMatches(latestMac(VERSION, 'other=='), VERSION, ZIP_SHA512)).toBe(false);
});

test('latestMacMatches rejects a file without the zip entry', () => {
  expect(latestMacMatches(`version: ${VERSION}\nfiles:\n  - url: Dailybot-${VERSION}-arm64.dmg\n    sha512: ${ZIP_SHA512}\n`,
    VERSION, ZIP_SHA512)).toBe(false);
});

// 2026-10-23: releases without --dmg kept the DMG in latest-mac.yml; electron-updater's private GitHub provider
// resolves every listed file to an asset and failed with ERR_UPDATER_ASSET_NOT_FOUND, so no client could update.
test('withoutUnpublishedFiles drops the files entries that are not uploaded and keeps the zip entry as written', () => {
  const zip = `Dailybot-${VERSION}-arm64-mac.zip`;
  const yaml = latestMac(VERSION, ZIP_SHA512);
  const trimmed = withoutUnpublishedFiles(yaml, [zip, `${zip}.blockmap`, 'latest-mac.yml']);
  expect(latestMacFiles(trimmed)).toEqual([zip]);
  expect(trimmed).toBe(yaml.replace(/  - url: [^\n]+\.dmg\n    sha512: [^\n]+\n    size: \d+\n/u, ''));
  expect(latestMacMatches(trimmed, VERSION, ZIP_SHA512)).toBe(true);
  expect(withoutUnpublishedFiles(yaml, [zip, `Dailybot-${VERSION}-arm64.dmg`])).toBe(yaml);
});

test('latestMacFiles lists every file a client will look for on the release', () => {
  expect(latestMacFiles(latestMac(VERSION, ZIP_SHA512))).toEqual([
    `Dailybot-${VERSION}-arm64-mac.zip`,
    `Dailybot-${VERSION}-arm64.dmg`,
  ]);
});
