import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/contracts/domain.js';
import type { ConnectorFetch } from '../src/connectors/framework/http.js';
import {
  installWecomCli, managedWecomCliPath, officialWecomCliRelease, type WecomCliRelease,
} from '../src/connectors/framework/wecom-install.js';

const URL = 'https://registry.npmjs.org/@wecom/cli-test/-/cli-test-1.3.4.tgz';
const CLI_CONTENT = '#!/bin/sh\nprintf "wecom-cli 1.3.4\\n"\n';

let dir: string;
let program: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-wecom-install-test-'));
  program = managedWecomCliPath(join(dir, 'connector-state'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function archive(member = 'package/bin/wecom-cli') {
  const file = join(dir, 'fixture.tgz');
  const binary = join(dir, member);
  await mkdir(dirname(binary), { recursive: true });
  await writeFile(binary, CLI_CONTENT);
  await writeFile(join(dir, 'package', 'package.json'), '{}');
  execFileSync('/usr/bin/tar', ['-czf', file, '-C', dir, member, 'package/package.json']);
  const bytes = Uint8Array.from(await readFile(file));
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  return { bytes, release: { url: URL, integrity } satisfies WecomCliRelease };
}

const installFailed = { statusCode: 502, message: expect.stringMatching(/企业微信连接组件/u) };

describe('managed enterprise WeChat CLI installer', () => {
  it.each(['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'])('pins the official %s release', (target) => {
    const [platform, arch] = target.split('-');
    expect(officialWecomCliRelease(platform, arch)).toMatchObject({
      url: `https://registry.npmjs.org/@wecom/cli-${target}/-/cli-${target}-1.3.4.tgz`,
      integrity: expect.stringMatching(/^sha512-[A-Za-z0-9+/]{86}==$/u),
    });
  });

  it('does not select a managed release on an unsupported host', () => {
    expect(officialWecomCliRelease('win32', 'x64')).toBeUndefined();
    expect(officialWecomCliRelease('linux', 'ppc64')).toBeUndefined();
  });

  it('publishes only the verified executable inside connector state', async () => {
    const { bytes, release } = await archive();
    const fetcher: ConnectorFetch = async (url, init) => {
      expect(url).toBe(URL);
      expect(init).toMatchObject({ redirect: 'error', signal: expect.any(AbortSignal) });
      return new Response(bytes);
    };
    await installWecomCli(program, release, fetcher, new AbortController().signal);

    expect(program).toBe(join(dir, 'connector-state', 'managed-programs', 'wecom-cli', '1.3.4', 'wecom-cli'));
    expect((await stat(program)).mode & 0o777).toBe(0o700);
    expect(execFileSync(program, { encoding: 'utf8' }).trim()).toBe('wecom-cli 1.3.4');
    expect(await readdir(dirname(program))).toEqual(['wecom-cli']);
  });

  it('preserves an existing executable and removes staging if the archive fails integrity', async () => {
    const { bytes, release } = await archive();
    await mkdir(dirname(program), { recursive: true });
    await writeFile(program, 'previous executable', { mode: 0o700 });
    bytes[0] ^= 0x01;

    const operation = installWecomCli(program, release, async () => new Response(bytes), new AbortController().signal);
    await expect(operation).rejects.toBeInstanceOf(AppError);
    await expect(operation).rejects.toMatchObject(installFailed);
    expect(await readFile(program, 'utf8')).toBe('previous executable');
    expect(await readdir(dirname(program))).toEqual(['wecom-cli']);
  });

  it('cleans up a verified archive when the fixed executable entry is missing', async () => {
    const { bytes, release } = await archive('package/bin/other');
    const operation = installWecomCli(program, release, async () => new Response(bytes), new AbortController().signal);

    await expect(operation).rejects.toMatchObject(installFailed);
    expect(await readdir(dirname(program))).toEqual([]);
  });

  it('rejects an oversized streamed response without trusting a content length header', async () => {
    const { release } = await archive();
    const oversized = new Uint8Array(16 * 1024 * 1024 + 1);
    const operation = installWecomCli(program, release, async () => new Response(oversized), new AbortController().signal);

    await expect(operation).rejects.toMatchObject(installFailed);
    expect(await readdir(dirname(program))).toEqual([]);
  });

  it('cleans up an interrupted download and can install on retry', async () => {
    const { bytes, release } = await archive();
    const controller = new AbortController();
    let source!: ReadableStreamDefaultController<Uint8Array>;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(handle) {
        source = handle;
        source.enqueue(bytes.subarray(0, 10));
      },
      cancel() { cancelled = true; },
    });
    const operation = installWecomCli(program, release, async () => new Response(stream), controller.signal);
    const rejected = vi.fn();
    const settled = operation.catch(rejected);
    try {
      const scratch = join(dirname(program), '.install-wecom-cli.tgz');
      await vi.waitFor(async () => expect((await stat(scratch)).size).toBeGreaterThan(0));
      controller.abort(new Error('private upstream text'));
      await vi.waitFor(() => expect(rejected).toHaveBeenCalledWith(expect.objectContaining(installFailed)));
    } finally {
      if (!cancelled) source.close();
      await settled;
    }
    expect(await readdir(dirname(program))).toEqual([]);
    await installWecomCli(program, release, async () => new Response(bytes), new AbortController().signal);
    expect(await readFile(program, 'utf8')).toBe(CLI_CONTENT);
  });
});
