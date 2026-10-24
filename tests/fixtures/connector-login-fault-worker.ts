import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { constants, existsSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LoginSession } from '../../src/connectors/framework/login.js';

const MODES = ['lstat', 'open', 'stat', 'read', 'close', 'fifo', 'late'];
const [dir, mode] = process.argv.slice(2);
if (!dir || !MODES.includes(mode ?? '')) throw new Error('Invalid fault scenario');
const qrFile = join(dir, 'login-qr.png');
const program = fileURLToPath(new URL('./connector-program.mjs', import.meta.url));
const originalOpen = fs.open;
const originalLstat = fs.lstat;
let session: LoginSession | undefined;
let discarded = false;
let completed = false;
let injected = false;
let nonBlocking = false;
// 'late': the QR handle is opened, then held back until the login has ended and is discarding; the read finishes late.
let releaseLateOpen: () => void = () => undefined;
const lateOpen = new Promise<void>(resolve => { releaseLateOpen = resolve; });
let lateReadClosed: () => void = () => undefined;
const lateRead = new Promise<void>(resolve => { lateReadClosed = resolve; });

function ioFault(): never {
  throw Object.assign(new Error('SYNTHETIC_QR_IO_FAULT'), { code: 'EIO' });
}

// lstat is overloaded (bigint variants), so a plain assignment of one signature does not type-check; the behaviour is
// the original's, except for one injected fault once the program has actually written the QR.
Object.assign(fs, {
  lstat: async (...args: Parameters<typeof fs.lstat>) => {
    const info = await originalLstat(...args);
    if (mode !== 'lstat' || args[0] !== qrFile || injected) return info;
    injected = true;
    ioFault();
  },
});
fs.open = async (...args: Parameters<typeof fs.open>) => {
  const [file, flags] = args;
  if (file !== qrFile || injected) return originalOpen(...args);
  injected = true;
  if (mode === 'open') ioFault();
  if (mode === 'late') {
    const handle = await originalOpen(...args);
    const close = handle.close.bind(handle);
    handle.close = async () => {
      await close();
      lateReadClosed();
    };
    setImmediate(() => session?.stop('cancel'));
    await lateOpen;
    return handle;
  }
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
  discard: async () => {
    if (mode === 'late') {
      // The session is cleaning up: let the held-back read finish now, before the session records its final state.
      releaseLateOpen();
      await lateRead;
      // The read's result is applied (or not) in the microtasks after its close; a macrotask turn lets them all run.
      await new Promise(resolve => setImmediate(resolve));
    }
    discarded = true;
  },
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
Object.assign(fs, { lstat: originalLstat });
syncBuiltinESMExports();
process.send?.({ ...session.view(), injected, nonBlocking, discarded, completed, childAlive: alive(), qrExists: existsSync(qrFile) });
process.disconnect?.();
