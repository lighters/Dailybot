import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { renameSync } from 'node:fs';
import { chmod, mkdir, open, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { AppError } from '../../contracts/domain.js';
import type { ConnectorFetch } from './http.js';

export const WECOM_CLI_VERSION = '1.3.4';

export interface WecomCliRelease {
  url: string;
  integrity: string;
}

const RELEASE_INTEGRITIES: Readonly<Partial<Record<string, string>>> = {
  'darwin-arm64': 'sha512-mktTGWYWqwE5exPs/vdiYcwas77G7DPEhAmj1Hl0LqQHUp6tfwplSfJQ/TaESZvmKtoqDglrywtIQeJ0ksFsWA==',
  'darwin-x64': 'sha512-w9TuS95c06uyqbylxNjBCtC3GvR/6Vf6WK1zvsIcif7ivUq6Gu5scssagbD6rBWwhQUJ6o2MQKufpa439mL8bg==',
  'linux-arm64': 'sha512-BUvkJCMiM6aImK1MGjA6TuNslfay9eg/cOrmmvg3RLAlB9xTQUfqdq9YQxFog04wEpnlZSsgNXq6bWQaIvwX9w==',
  'linux-x64': 'sha512-Mguwa8AqwTM5hqKZXBs7lwMJ7AZLCJpu+usuHdQLQV9bzF3gM9e70khKHAQCS7focgMHvT/+mW++S7JvXKdL6Q==',
};
const INSTALL_TIMEOUT_MS = 45_000;
const ARCHIVE_LIMIT_BYTES = 16 * 1024 * 1024;
const PROGRAM_LIMIT_BYTES = 32 * 1024 * 1024;
const PROGRAM_MODE = 0o700;
const TAR = '/usr/bin/tar';
const PROGRAM_ENTRY = 'package/bin/wecom-cli';
const INSTALL_FAILURE = '企业微信连接组件安装失败，请检查网络后重试';

const runTar = promisify(execFile);

export function officialWecomCliRelease(platform: string = process.platform, arch: string = process.arch): WecomCliRelease | undefined {
  const target = `${platform}-${arch}`;
  const integrity = RELEASE_INTEGRITIES[target];
  if (!integrity) return undefined;
  const packageName = `cli-${target}`;
  return { url: `https://registry.npmjs.org/@wecom/${packageName}/-/${packageName}-${WECOM_CLI_VERSION}.tgz`, integrity };
}

export function managedWecomCliPath(stateDir: string): string {
  return join(stateDir, 'managed-programs', 'wecom-cli', WECOM_CLI_VERSION, 'wecom-cli');
}

export async function installWecomCli(
  program: string, release: WecomCliRelease, fetcher: ConnectorFetch, signal: AbortSignal
): Promise<void> {
  const parent = dirname(program);
  const staged = join(parent, '.install-wecom-cli');
  const archive = `${staged}.tgz`;
  const controller = new AbortController();
  const operationSignal = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(INSTALL_TIMEOUT_MS)]);

  try {
    operationSignal.throwIfAborted();
    if (new URL(release.url).protocol !== 'https:') throw new Error(INSTALL_FAILURE);
    await mkdir(parent, { recursive: true, mode: PROGRAM_MODE });
    // The host serializes installation. A retry can reclaim scratch files left by a hard exit.
    await rm(archive, { force: true });
    await rm(staged, { force: true });
    const response = await fetcher(release.url, { redirect: 'error', signal: operationSignal });
    const declaredBytes = Number(response.headers.get('content-length'));
    if (response.status !== 200 || !response.body || declaredBytes > ARCHIVE_LIMIT_BYTES) throw new Error(INSTALL_FAILURE);

    let receivedBytes = 0;
    const hash = createHash('sha512');
    const reader = response.body.getReader();
    // Cancel the reader itself so a stalled read settles before the host drains its HTTP requests.
    const cancelRead = (): void => { void reader.cancel().catch(() => undefined); };
    operationSignal.addEventListener('abort', cancelRead, { once: true });
    let file: Awaited<ReturnType<typeof open>> | undefined;
    try {
      file = await open(archive, 'wx', 0o600);
      for (;;) {
        operationSignal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        receivedBytes += value.byteLength;
        if (receivedBytes > ARCHIVE_LIMIT_BYTES) throw new Error(INSTALL_FAILURE);
        hash.update(value);
        await file.writeFile(value);
      }
      operationSignal.throwIfAborted();
    } finally {
      operationSignal.removeEventListener('abort', cancelRead);
      cancelRead();
      reader.releaseLock();
      await file?.close();
    }
    if (`sha512-${hash.digest('base64')}` !== release.integrity) throw new Error(INSTALL_FAILURE);

    operationSignal.throwIfAborted();
    const { stdout } = await runTar(TAR, ['-xOf', archive, PROGRAM_ENTRY], {
      encoding: 'buffer',
      maxBuffer: PROGRAM_LIMIT_BYTES,
      signal: operationSignal,
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    });
    if (!stdout.length) throw new Error(INSTALL_FAILURE);
    await writeFile(staged, stdout, { flag: 'wx', mode: PROGRAM_MODE, signal: operationSignal });
    await chmod(staged, PROGRAM_MODE);
    await rm(archive);
    // Keep cancellation and the final atomic publish in the same turn.
    operationSignal.throwIfAborted();
    renameSync(staged, program);
  } catch {
    controller.abort();
    await Promise.allSettled([rm(archive, { force: true }), rm(staged, { force: true })]);
    throw new AppError(INSTALL_FAILURE, 502);
  }
}
