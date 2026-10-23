import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { constants, existsSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LoginSession } from '../../src/connectors/framework/login.js';

const [dir, mode] = process.argv.slice(2);
if (!dir || !['stat', 'read', 'close', 'fifo'].includes(mode ?? '')) throw new Error('Invalid fault scenario');
const qrFile = join(dir, 'login-qr.png');
const program = fileURLToPath(new URL('./connector-program.mjs', import.meta.url));
const originalOpen = fs.open;
let session: LoginSession | undefined;
let discarded = false;
let completed = false;
let injected = false;
let nonBlocking = false;

function ioFault(): never {
  throw Object.assign(new Error('SYNTHETIC_QR_IO_FAULT'), { code: 'EIO' });
}

fs.open = async (...args: Parameters<typeof fs.open>) => {
  const [file, flags] = args;
  if (file !== qrFile || injected) return originalOpen(...args);
  injected = true;
  if (mode === 'fifo') {
    rmSync(qrFile);
    execFileSync('mkfifo', [qrFile]);
    nonBlocking = typeof flags === 'number' && (flags & constants.O_NONBLOCK) !== 0;
    // Without this flag the actual open would occupy a libuv thread indefinitely. Fail before blocking the worker.
    if (!nonBlocking) {
      setImmediate(() => session?.stop('cancel'));
      ioFault();
    }
  }
  const handle = await originalOpen(...args);
  if (mode === 'stat') handle.stat = async () => ioFault();
  if (mode === 'read') handle.read = async () => ioFault();
  if (mode === 'close') {
    const close = handle.close.bind(handle);
    handle.close = async () => {
      await close();
      ioFault();
    };
  }
  if (mode === 'fifo') setImmediate(() => session?.stop('cancel'));
  return handle;
};
syncBuiltinESMExports();
const { LoginSession: Login } = await import('../../src/connectors/framework/login.js');

process.on('exit', () => {
  session?.stop('cancel');
  rmSync(qrFile, { force: true });
});
session = new Login({
  target: { command: process.execPath, cwd: dir, env: { HOME: dir, PATH: process.env.PATH ?? '/usr/bin:/bin' } },
  args: [program, 'login', qrFile],
  qrFile,
  complete: async () => { completed = true; },
  discard: async () => { discarded = true; },
  pollMs: 10,
});
await session.finished;
const pid = Number(await fs.readFile(join(dir, 'login.pid'), 'utf8'));
const alive = () => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const deadline = Date.now() + 5000;
while (alive() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
fs.open = originalOpen;
syncBuiltinESMExports();
process.send?.({ ...session.view(), injected, nonBlocking, discarded, completed, childAlive: alive(), qrExists: existsSync(qrFile) });
process.disconnect?.();
