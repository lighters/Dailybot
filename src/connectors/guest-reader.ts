import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError } from '../contracts/domain.js';
import { guestDocument, READER_SWITCH, type GuestExcerpt, type GuestReader } from '../contracts/feishu-guest.js';

const NODE_IN_CLIENT = '/Dailybot.app/Contents/Resources/host/node/bin/node';

/** Only the paired app can act as the reader. Never discover a browser via user input or PATH. */
export function readerExecutable(node: string) {
  if (node.endsWith(NODE_IN_CLIENT)) return node.slice(0, -NODE_IN_CLIENT.length) + '/Dailybot.app/Contents/MacOS/Dailybot';
}

export function singleReader(read: GuestReader): GuestReader {
  let reading = false;
  return async url => {
    if (!guestDocument(url)) throw new AppError('仅支持公开飞书文档', 400);
    if (reading) throw new AppError('正在读取另一篇文档，请稍后再试。', 429);
    reading = true;
    try { return await read(url); } finally { reading = false; }
  };
}

export function desktopReader(signal: AbortSignal) {
  const executable = readerExecutable(process.execPath);
  if (!executable || !existsSync(executable)) return;
  return singleReader(async url => {
    const dir = await mkdtemp(join(await realpath(tmpdir()), 'dailybot-guest-'));
    try {
      return await new Promise<GuestExcerpt>((resolve, reject) => {
        const child = execFile(executable, [READER_SWITCH, '--user-data-dir=' + dir, '--lang=zh-CN'], {
          cwd: dir, env: { HOME: dir, TMPDIR: dir, LANG: 'zh_CN.UTF-8' }, signal,
          timeout: 24000, maxBuffer: 128 * 1024, killSignal: 'SIGKILL',
        }, (error, output) => {
          if (error) return reject(error);
          try { resolve(JSON.parse(output)); } catch { reject(new Error('无正文')); }
        });
        // The link belongs to this single request. It never goes on the command line or in a persisted profile.
        child.stdin?.on('error', () => child.kill()).end(url);
      });
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 2 });
    }
  });
}
