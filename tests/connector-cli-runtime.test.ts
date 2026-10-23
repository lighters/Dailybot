import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveWecomCli } from '../src/connectors/framework/cli-runtime.js';
import type { ProcessTarget } from '../src/connectors/framework/process.js';

let dir: string;
let target: ProcessTarget;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-cli-runtime-'));
  await mkdir(join(dir, 'bin'));
  target = {
    command: 'wecom-cli',
    cwd: dir,
    env: { PATH: join(dir, 'bin'), HOME: dir, WECOM_CLI_CONFIG_DIR: dir },
  };
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function program(output: string, exitCode = 0): Promise<string> {
  const path = join(dir, 'bin', 'wecom-cli');
  const source = [
    '#!/usr/bin/env node',
    "const fs = require('node:fs');",
    "fs.writeFileSync(process.env.HOME + '/probe.json', JSON.stringify({args:process.argv.slice(2),env:process.env}));",
    `process.stdout.write(${JSON.stringify(output)});`,
    `process.exitCode = ${exitCode};`,
  ].join('\n');
  await writeFile(path, source, { mode: 0o700 });
  return path;
}

describe('WeCom CLI dependency resolution', () => {
  it('resolves an absolute executable and probes only its version in the private environment', async () => {
    const path = await program('wecom-cli 1.3.4 (wecom build)\n');
    const resolved = await resolveWecomCli(target);
    expect(resolved.target.command).toBe(path);
    expect(resolved.version).toBe('1.3.4');
    expect(resolved.target.env.PATH.split(':')[0]).toBe(dirname(process.execPath));
    const probe = JSON.parse(await readFile(join(dir, 'probe.json'), 'utf8'));
    expect(probe.args).toEqual(['--version']);
    expect(probe.env.HOME).toBe(dir);
    expect(probe.env.WECOM_CLI_CONFIG_DIR).toBe(dir);
    expect(probe.env).not.toHaveProperty('USER');
    expect(target.command).toBe('wecom-cli');
  });

  it('preserves an explicit path and accepts a newer stable version', async () => {
    const path = await program('wecom-cli 1.10.0\n');
    target.command = path;
    expect(await resolveWecomCli(target)).toMatchObject({ target: { command: path }, version: '1.10.0' });
  });

  it('does not silently replace a missing explicitly selected executable', async () => {
    target.command = join(dir, 'missing');
    await expect(resolveWecomCli(target)).rejects.toMatchObject({ kind: 'unavailable', message: expect.stringContaining('安装') });
  });

  it('rejects an old dependency before any login and offers a fixed upgrade version', async () => {
    await program('wecom-cli 1.3.3\n');
    await expect(resolveWecomCli(target)).rejects.toMatchObject({
      kind: 'unavailable', message: expect.stringContaining('1.3.4'),
    });
  });

  it.each(['wecom-cli 1.3.4-beta.1', 'unrelated 9.0.0', 'unparseable secret-token'])(
    'rejects unsupported version output without exposing it: %s', async output => {
      await program(output);
      await expect(resolveWecomCli(target)).rejects.toMatchObject({
        kind: 'unavailable', message: '无法确认企业微信连接组件版本，请安装官方 wecom-cli 1.3.4 或更新的稳定版本',
      });
    },
  );

  it('rejects a failed version command even when stdout resembles a supported version', async () => {
    await program('wecom-cli 1.3.4', 1);
    await expect(resolveWecomCli(target)).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('rejects relative custom paths instead of looking them up in the current directory', async () => {
    target.command = './wecom-cli';
    await expect(resolveWecomCli(target)).rejects.toMatchObject({ kind: 'invalid' });
  });
});
