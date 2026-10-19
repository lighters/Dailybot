import { expect, test } from 'vitest';
import { expectedSha256, nodeArchiveName } from '../scripts/payload.js';

const SHASUMS = [
  `${'a'.repeat(64)}  node-v24.19.0-darwin-x64.tar.gz`,
  `${'b'.repeat(64)}  node-v24.19.0-darwin-arm64.tar.gz`,
].join('\n');

test('nodeArchiveName builds the darwin-arm64 archive name', () => {
  expect(nodeArchiveName('24.19.0')).toBe('node-v24.19.0-darwin-arm64.tar.gz');
});

test('expectedSha256 finds the matching line', () => {
  expect(expectedSha256(SHASUMS, 'node-v24.19.0-darwin-arm64.tar.gz')).toBe('b'.repeat(64));
});

test('expectedSha256 rejects a missing file name', () => {
  expect(() => expectedSha256(SHASUMS, 'node-v24.19.0-linux-x64.tar.gz')).toThrow(
    'SHASUMS256.txt 中没有 node-v24.19.0-linux-x64.tar.gz',
  );
});
