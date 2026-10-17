import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface HostLock {
  release(): void;
}

const LOCK_FILE = 'host-lock.sqlite';
const NOOP_LOCK: HostLock = { release() {} };

/** An OS-backed SQLite exclusive lock survives no process: SIGKILL releases it automatically. */
export function tryAcquireHostLock(dataDir: string): HostLock | undefined {
  // Nothing to protect in a directory that does not exist; the caller creates it before locking.
  if (!existsSync(dataDir)) return NOOP_LOCK;
  const lock = new DatabaseSync(join(dataDir, LOCK_FILE));
  try {
    lock.exec('PRAGMA journal_mode=DELETE; PRAGMA busy_timeout=0; BEGIN EXCLUSIVE;');
  } catch {
    lock.close();
    return undefined;
  }
  return {
    release() {
      lock.exec('ROLLBACK');
      lock.close();
    },
  };
}
