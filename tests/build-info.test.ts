import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { BUILD_INFO_FILE, DEV_VERSION, readBuildInfo } from '../src/app/build-info.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-build-info-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test('readBuildInfo reads version written by the build', async () => {
  const info = { version: '0.20261019.0', commit: 'abc', builtAt: '2026-10-19T01:00:00.000Z', dirty: false };
  await writeFile(join(dir, BUILD_INFO_FILE), JSON.stringify(info));
  expect(readBuildInfo(dir)).toEqual(info);
});

test('readBuildInfo treats a file without version as dev', async () => {
  const old = { commit: 'abc', builtAt: '2026-10-19T01:00:00.000Z', dirty: false };
  await writeFile(join(dir, BUILD_INFO_FILE), JSON.stringify(old));
  expect(readBuildInfo(dir)).toEqual({ ...old, version: DEV_VERSION });
});
