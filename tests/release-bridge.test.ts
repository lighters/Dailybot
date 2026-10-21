import { expect, test } from 'vitest';
import { BRIDGE_END, bridgeActive, expectedAssets, latestMacMatches } from '../scripts/release/bridge.js';

const VERSION = '0.20261021.3';
const ZIP_SHA512 = 'q1w2e3r4t5y6u7i8o9p0+/ZIPSHA==';
const DMG_SHA512 = 'a1s2d3f4g5h6j7k8l9+/DMGSHA==';

function latestMac(version: string, zipSha512: string): string {
  return [
    `version: ${version}`,
    'files:',
    `  - url: Dailybot-${version}-arm64-mac.zip`,
    `    sha512: ${zipSha512}`,
    '    size: 104857600',
    `  - url: Dailybot-${version}-arm64.dmg`,
    `    sha512: ${DMG_SHA512}`,
    '    size: 110100480',
    `path: Dailybot-${version}-arm64-mac.zip`,
    `sha512: ${zipSha512}`,
    "releaseDate: '2026-10-21T04:00:00.000Z'",
    'releaseNotes: |-',
    '  本次更新',
    '  · 这一版没有新的功能，只有修复和整理。',
    '',
  ].join('\n');
}

test('the bridge runs through 2026-11-04 Shanghai time and stops on 11-05', () => {
  expect(BRIDGE_END).toBe('2026-11-04');
  expect(bridgeActive(new Date('2026-11-04T15:59:00Z'))).toBe(true);
  expect(bridgeActive(new Date('2026-11-04T16:00:00Z'))).toBe(false);
});

test('expectedAssets lists the Electron assets and, during the bridge, the Tauri updater assets', () => {
  const electron = [
    `Dailybot-${VERSION}-arm64.dmg`,
    `Dailybot-${VERSION}-arm64-mac.zip`,
    `Dailybot-${VERSION}-arm64-mac.zip.blockmap`,
    'latest-mac.yml',
  ];
  expect(expectedAssets(VERSION, false)).toEqual(electron);
  expect(expectedAssets(VERSION, true)).toEqual([...electron, 'Dailybot.app.tar.gz', 'Dailybot.app.tar.gz.sig', 'latest.json']);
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
