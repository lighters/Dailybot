import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BUILD_INFO_FILE, DEV_VERSION, type BuildInfo } from '../src/app/build-info.js';

const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8' }).trim();

const info: BuildInfo = {
  version: process.env.DAILYBOT_VERSION ?? DEV_VERSION,
  commit: git('rev-parse', 'HEAD'),
  builtAt: new Date().toISOString(),
  dirty: git('status', '--porcelain') !== '',
};
const distDir = resolve('dist');
mkdirSync(distDir, { recursive: true });
writeFileSync(join(distDir, BUILD_INFO_FILE), `${JSON.stringify(info, null, 2)}\n`);
