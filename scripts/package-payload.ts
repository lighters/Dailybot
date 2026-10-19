import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NODE_RUNTIME_VERSION, expectedSha256, nodeArchiveName } from './payload.js';

const NODE_DIST_URL = `https://nodejs.org/dist/v${NODE_RUNTIME_VERSION}`;
const root = resolve('.');
const cacheDir = join(root, 'desktop', '.cache');
const payloadDir = join(root, 'desktop', 'payload');
const hostDir = join(payloadDir, 'host');
const stagingDir = join(payloadDir, 'host.tmp');

async function download(url: string, target: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`下载失败（HTTP ${response.status}）：${url}`);
  writeFileSync(target, Buffer.from(await response.arrayBuffer()));
}

const sha256 = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

async function fetchNodeArchive(): Promise<string> {
  const archiveName = nodeArchiveName(NODE_RUNTIME_VERSION);
  const archive = join(cacheDir, archiveName);
  const shasums = join(cacheDir, `SHASUMS256-${NODE_RUNTIME_VERSION}.txt`);
  mkdirSync(cacheDir, { recursive: true });
  if (!existsSync(shasums)) await download(`${NODE_DIST_URL}/SHASUMS256.txt`, shasums);
  if (!existsSync(archive)) await download(`${NODE_DIST_URL}/${archiveName}`, archive);
  const expected = expectedSha256(readFileSync(shasums, 'utf8'), archiveName);
  if (sha256(archive) !== expected) {
    rmSync(archive, { force: true });
    rmSync(shasums, { force: true });
    throw new Error(`${archiveName} 的 sha256 校验不一致，已删除缓存文件，请重试。`);
  }
  return archive;
}

function extractNodeBinary(archive: string, targetDir: string): void {
  const member = `${nodeArchiveName(NODE_RUNTIME_VERSION).replace(/\.tar\.gz$/, '')}/bin/node`;
  mkdirSync(join(targetDir, 'node'), { recursive: true });
  execFileSync('tar', ['-xzf', archive, '-C', join(targetDir, 'node'), '--strip-components=1', member]);
}

function installProductionDependencies(targetDir: string): void {
  cpSync(join(root, 'package.json'), join(targetDir, 'package.json'));
  cpSync(join(root, 'pnpm-lock.yaml'), join(targetDir, 'pnpm-lock.yaml'));
  execFileSync(
    'pnpm',
    ['install', '--prod', '--frozen-lockfile', '--ignore-scripts', '--config.node-linker=hoisted'],
    { cwd: targetDir, stdio: 'inherit' },
  );
}

async function main(): Promise<void> {
  if (!existsSync(join(root, 'dist', 'server'))) {
    throw new Error('找不到 dist/，请先运行 pnpm build。');
  }
  const archive = await fetchNodeArchive();
  rmSync(stagingDir, { recursive: true, force: true });
  mkdirSync(stagingDir, { recursive: true });
  extractNodeBinary(archive, stagingDir);
  cpSync(join(root, 'dist'), join(stagingDir, 'dist'), { recursive: true });
  installProductionDependencies(stagingDir);
  rmSync(hostDir, { recursive: true, force: true });
  renameSync(stagingDir, hostDir);
  console.log(`宿主载荷已生成：${hostDir}`);
}

main().catch((error: unknown) => {
  rmSync(stagingDir, { recursive: true, force: true });
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
