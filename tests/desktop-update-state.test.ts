import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MarkerUnreadable,
  RestoreError,
  UPDATE_SNAPSHOT_KEEP,
  clearFailedVersion,
  clearPending,
  clearResultIfShown,
  keepResult,
  onStartup,
  pruneSnapshots,
  readFailedVersion,
  readPending,
  readResult,
  recordFailedVersion,
  restoreDataDir,
  restorePreviousApp,
  savePreviousApp,
  snapshotDataDir,
  snapshotPath,
  timestamp,
  writePending,
  type Pending,
  type Phase,
  type UpdateResult,
} from '../desktop/electron/src/updates/state';

let sandbox = '';

beforeEach(() => {
  // Leave room for the socket inside updates/snapshots under the long per-user macOS temporary path.
  sandbox = mkdtempSync(join(tmpdir(), 'db-up-'));
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

function pending(phase: Phase, rolledBack: boolean): Pending {
  return {
    target: '0.20261019.2',
    previous: '0.20261019.1',
    data_dir: '/data',
    snapshot: '/snap',
    phase,
    rolled_back: rolledBack,
    kept: null,
  };
}

function makeData(root: string): string {
  const data = join(root, 'data');
  mkdirSync(join(data, 'my folder'), { recursive: true });
  writeFileSync(join(data, 'credentials.json'), 'secret');
  chmodSync(join(data, 'credentials.json'), 0o600);
  writeFileSync(join(data, 'my folder', 'a b.txt'), 'x');
  return data;
}

function makeSnapshots(root: string, names: string[]): void {
  for (const name of names) {
    mkdirSync(join(root, 'snapshots', name), { recursive: true });
  }
}

describe('update state', () => {
  it('copies the data dir into the snapshot and keeps file modes', () => {
    const data = makeData(sandbox);
    const root = join(sandbox, 'updates');
    const snap = snapshotDataDir(data, root, '0.20261019.2', '20261019T143000Z');
    expect(snap).toBe(join(root, 'snapshots/pre-0.20261019.2-20261019T143000Z'));
    expect(readFileSync(join(snap, 'credentials.json'), 'utf8')).toBe('secret');
    expect(mode(join(snap, 'credentials.json'))).toBe(0o600);
    expect(readFileSync(join(snap, 'my folder/a b.txt'), 'utf8')).toBe('x');
    expect(mode(snap)).toBe(0o700);
  });

  it('never treats an interrupted snapshot as complete or prunes it', () => {
    const root = join(sandbox, 'updates');
    const partial = join(root, 'snapshots/.partial-pre-0.1.0-20261019T143000Z');
    mkdirSync(partial, { recursive: true });
    makeSnapshots(root, ['pre-0.1.0-20261019T100000Z', 'pre-0.1.0-20261019T110000Z']);
    pruneSnapshots(root, 1);
    expect(existsSync(partial)).toBe(true);
    expect(existsSync(join(root, 'snapshots/pre-0.1.0-20261019T100000Z'))).toBe(false);
    expect(existsSync(join(root, 'snapshots/pre-0.1.0-20261019T110000Z'))).toBe(true);
  });

  it('replaces a stale partial copy when snapshotting', () => {
    const data = makeData(sandbox);
    const root = join(sandbox, 'updates');
    mkdirSync(join(root, 'snapshots/.partial-pre-1.0.0-T1/junk'), { recursive: true });
    const snap = snapshotDataDir(data, root, '1.0.0', 'T1');
    expect(existsSync(join(snap, 'junk'))).toBe(false);
    expect(existsSync(join(root, 'snapshots/.partial-pre-1.0.0-T1'))).toBe(false);
  });

  it('keeps the three newest of five snapshots and leaves other folders alone', () => {
    const root = join(sandbox, 'updates');
    const stamps = ['01', '02', '03', '04', '05'].map((hour) => `pre-0.1.0-202610190${hour}0000Z`);
    makeSnapshots(root, [...stamps, 'other']);
    pruneSnapshots(root, UPDATE_SNAPSHOT_KEEP);
    expect(readdirSync(join(root, 'snapshots')).sort()).toEqual(['other', ...stamps.slice(2)]);
  });

  it('never prunes the snapshot the marker names', () => {
    const root = join(sandbox, 'updates');
    makeSnapshots(root, ['pre-0.1.0-T1', 'pre-0.1.0-T2', 'pre-0.1.0-T3']);
    writePending(root, { ...pending('Installed', true), snapshot: join(root, 'snapshots/pre-0.1.0-T1') });
    pruneSnapshots(root, 1);
    expect(existsSync(join(root, 'snapshots/pre-0.1.0-T1'))).toBe(true);
    expect(existsSync(join(root, 'snapshots/pre-0.1.0-T2'))).toBe(false);
    expect(existsSync(join(root, 'snapshots/pre-0.1.0-T3'))).toBe(true);
  });

  it('protects the marker snapshot even when its path is spelled with dot-dot', () => {
    const root = join(sandbox, 'updates');
    makeSnapshots(root, ['pre-0.1.0-T1', 'pre-0.1.0-T2', 'pre-0.1.0-T3']);
    const spelled = `${root}/snapshots/../snapshots/pre-0.1.0-T1`;
    writePending(root, { ...pending('Installed', true), snapshot: spelled });
    pruneSnapshots(root, 1);
    expect(existsSync(join(root, 'snapshots/pre-0.1.0-T1'))).toBe(true);
    expect(existsSync(join(root, 'snapshots/pre-0.1.0-T2'))).toBe(false);
  });

  it('removes nothing while the marker is unreadable', () => {
    const root = join(sandbox, 'updates');
    makeSnapshots(root, ['pre-0.1.0-T1', 'pre-0.1.0-T2']);
    writeFileSync(join(root, 'pending-update.json'), '{nope');
    pruneSnapshots(root, 1);
    expect(existsSync(join(root, 'snapshots/pre-0.1.0-T1'))).toBe(true);
    expect(existsSync(join(root, 'snapshots/pre-0.1.0-T2'))).toBe(true);
  });

  it('removes nothing and does not throw when the marker cannot be read at all', () => {
    const root = join(sandbox, 'updates');
    makeSnapshots(root, ['pre-0.1.0-T1', 'pre-0.1.0-T2']);
    mkdirSync(join(root, 'pending-update.json'));
    expect(() => pruneSnapshots(root, 1)).not.toThrow();
    expect(existsSync(join(root, 'snapshots/pre-0.1.0-T1'))).toBe(true);
  });

  it('round-trips an update result and reads a missing one as null', () => {
    const root = join(sandbox, 'updates');
    expect(readResult(root)).toBeNull();
    const result: UpdateResult = {
      outcome: 'RolledBack',
      version: '0.20261019.4',
      message: '更新失败，已回退到 0.20261019.3',
    };
    keepResult(root, result);
    expect(readResult(root)).toEqual(result);
    expect(readFileSync(join(root, 'update-result.json'), 'utf8')).toBe(JSON.stringify(result, null, 2));
  });

  it('clears a shown result only when it is identical and keeps a newer one', () => {
    const shown: UpdateResult = { outcome: 'Updated', version: '0.20261019.3', message: '已更新到 0.20261019.3' };
    const newer: UpdateResult = {
      outcome: 'ApplyFailed',
      version: '0.20261019.4',
      message: '更新失败：下载更新失败或签名校验未通过',
    };
    keepResult(sandbox, newer);
    clearResultIfShown(sandbox, shown);
    expect(readResult(sandbox)).toEqual(newer);
    clearResultIfShown(sandbox, newer);
    expect(readResult(sandbox)).toBeNull();
    clearResultIfShown(sandbox, newer);
  });

  it('reads a corrupt update result as nothing to show', () => {
    writeFileSync(join(sandbox, 'update-result.json'), '{nope');
    expect(readResult(sandbox)).toBeNull();
    writeFileSync(join(sandbox, 'update-result.json'), '{"outcome":"Bogus","version":"1","message":"m"}');
    expect(readResult(sandbox)).toBeNull();
  });

  it('records, replaces and clears the failed version', () => {
    const root = join(sandbox, 'updates');
    expect(readFailedVersion(root)).toBeNull();
    recordFailedVersion(root, '0.20261019.2');
    expect(readFailedVersion(root)).toBe('0.20261019.2');
    recordFailedVersion(root, '0.20261019.3');
    expect(readFailedVersion(root)).toBe('0.20261019.3');
    clearFailedVersion(root);
    clearFailedVersion(root);
    expect(readFailedVersion(root)).toBeNull();
  });

  it('moves the current data aside and swaps the snapshot in on restore', () => {
    const data = makeData(sandbox);
    const root = join(sandbox, 'updates');
    const snap = snapshotDataDir(data, root, '1.0.0', 'T1');
    writeFileSync(join(data, 'credentials.json'), 'broken');
    const kept = restoreDataDir(data, snap, root, 'T2');
    expect(kept).toBe(join(root, 'failed-T2'));
    expect(readFileSync(join(root, 'failed-T2/credentials.json'), 'utf8')).toBe('broken');
    expect(readFileSync(join(data, 'credentials.json'), 'utf8')).toBe('secret');
    expect(mode(join(data, 'credentials.json'))).toBe(0o600);
    expect(existsSync(join(sandbox, '.data.restoring-T2'))).toBe(false);
  });

  it('leaves live data untouched when the restore copy fails', async () => {
    const data = makeData(sandbox);
    const root = join(sandbox, 'updates');
    const snap = snapshotDataDir(data, root, '1.0.0', 'T1');
    writeFileSync(join(data, 'credentials.json'), 'live');
    // A socket cannot be copied; unlike chmod 000 this also fails when the tests run as root.
    const server = createServer();
    const socketPath = join(snap, 'sock');
    await once(server.listen(socketPath), 'listening');
    let failure: unknown;
    try {
      restoreDataDir(data, snap, root, 'T2');
    } catch (error) {
      failure = error;
    }
    await new Promise((resolve) => server.close(resolve));
    expect(failure).toBeInstanceOf(RestoreError);
    expect((failure as RestoreError).kept).toBeNull();
    expect(readFileSync(join(data, 'credentials.json'), 'utf8')).toBe('live');
    expect(existsSync(join(sandbox, '.data.restoring-T2'))).toBe(false);
    expect(existsSync(join(root, 'failed-T2'))).toBe(false);
  });

  it('returns null when there is no current data dir to move aside', () => {
    const data = makeData(sandbox);
    const root = join(sandbox, 'updates');
    const snap = snapshotDataDir(data, root, '1.0.0', 'T1');
    rmSync(data, { recursive: true });
    expect(restoreDataDir(data, snap, root, 'T2')).toBeNull();
    expect(existsSync(join(data, 'credentials.json'))).toBe(true);
    expect(existsSync(join(root, 'failed-T2'))).toBe(false);
  });

  it('saves the previous app with symlinks and exec bits and replaces an older copy', () => {
    const app = join(sandbox, 'Dailybot.app');
    mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
    const exe = join(app, 'Contents/MacOS/dailybot');
    writeFileSync(exe, 'bin');
    chmodSync(exe, 0o755);
    symlinkSync('MacOS/dailybot', join(app, 'Contents/link'));
    const root = join(sandbox, 'updates');
    mkdirSync(join(root, 'previous-app/Dailybot.app'), { recursive: true });
    writeFileSync(join(root, 'previous-app/Dailybot.app/old'), 'old');
    savePreviousApp(app, root);
    const saved = join(root, 'previous-app/Dailybot.app');
    expect(existsSync(join(saved, 'old'))).toBe(false);
    expect(mode(join(saved, 'Contents/MacOS/dailybot'))).toBe(0o755);
    const link = join(saved, 'Contents/link');
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe('MacOS/dailybot');
  });

  it('does nothing at startup without a marker', () => {
    expect(onStartup(null, '0.20261019.1')).toEqual({ kind: 'None' });
  });

  it('resumes the old version when the update was interrupted before install', () => {
    const marker = pending('Prepared', false);
    expect(onStartup(marker, '0.20261019.1')).toEqual({ kind: 'ResumeOld', pending: marker });
  });

  it('confirms the update when the target version is running', () => {
    const marker = pending('Installed', false);
    expect(onStartup(marker, '0.20261019.2')).toEqual({ kind: 'Confirm', pending: marker });
  });

  it('rolls back when an unexpected version is running', () => {
    const marker = pending('Installed', false);
    expect(onStartup(marker, '0.20261019.9')).toEqual({ kind: 'Rollback', pending: marker });
  });

  it('reports a finished rollback when the previous version is running again', () => {
    const marker = pending('Installed', true);
    expect(onStartup(marker, '0.20261019.1')).toEqual({ kind: 'RolledBack', pending: marker });
  });

  it('reports an incomplete rollback when the target version still runs', () => {
    const marker = pending('Installed', true);
    expect(onStartup(marker, '0.20261019.2')).toEqual({ kind: 'RollbackIncomplete', pending: marker });
  });

  it('reads a marker written before kept existed as null', () => {
    const old = '{"target":"2","previous":"1","data_dir":"/d","snapshot":"/s","phase":"Installed","rolled_back":false}';
    writeFileSync(join(sandbox, 'pending-update.json'), old);
    expect(readPending(sandbox)?.kept).toBeNull();
  });

  it('names the snapshot that snapshotDataDir will create', () => {
    const data = makeData(sandbox);
    const root = join(sandbox, 'updates');
    const planned = snapshotPath(root, '1.0.0', 'T1');
    expect(snapshotDataDir(data, root, '1.0.0', 'T1')).toBe(planned);
  });

  it('swaps the saved previous app into place and leaves no temp siblings', () => {
    const root = join(sandbox, 'updates');
    const saved = join(root, 'previous-app/Dailybot.app/Contents/MacOS');
    mkdirSync(saved, { recursive: true });
    writeFileSync(join(saved, 'dailybot'), 'old');
    chmodSync(join(saved, 'dailybot'), 0o755);
    const bundle = join(sandbox, 'Applications/Dailybot.app');
    mkdirSync(join(bundle, 'Contents/MacOS'), { recursive: true });
    writeFileSync(join(bundle, 'Contents/MacOS/dailybot'), 'new');
    restorePreviousApp(root, bundle, 'T3');
    const exe = join(bundle, 'Contents/MacOS/dailybot');
    expect(readFileSync(exe, 'utf8')).toBe('old');
    expect(mode(exe)).toBe(0o755);
    expect(existsSync(join(root, 'previous-app/Dailybot.app'))).toBe(true);
    expect(readdirSync(join(sandbox, 'Applications'))).toEqual(['Dailybot.app']);
  });

  it('leaves the bundle alone when no previous app was saved', () => {
    const bundle = join(sandbox, 'Dailybot.app');
    mkdirSync(bundle, { recursive: true });
    writeFileSync(join(bundle, 'marker'), 'new');
    expect(() => restorePreviousApp(join(sandbox, 'updates'), bundle, 'T3')).toThrow();
    expect(readFileSync(join(bundle, 'marker'), 'utf8')).toBe('new');
  });

  it('round-trips the marker through JSON and clears it', () => {
    const marker = pending('Installed', true);
    expect(readPending(sandbox)).toBeNull();
    writePending(sandbox, marker);
    expect(readPending(sandbox)).toEqual(marker);
    clearPending(sandbox);
    clearPending(sandbox);
    expect(readPending(sandbox)).toBeNull();
  });

  it('reports a corrupt or malformed marker as unreadable', () => {
    writeFileSync(join(sandbox, 'pending-update.json'), '{nope');
    expect(() => readPending(sandbox)).toThrow(MarkerUnreadable);
    writeFileSync(join(sandbox, 'pending-update.json'), JSON.stringify({ ...pending('Installed', false), phase: 'Other' }));
    expect(() => readPending(sandbox)).toThrow(MarkerUnreadable);
    writeFileSync(join(sandbox, 'pending-update.json'), JSON.stringify({ ...pending('Installed', false), rolled_back: 'no' }));
    expect(() => readPending(sandbox)).toThrow(MarkerUnreadable);
  });

  it('formats the timestamp as UTC YYYYMMDDTHHMMSSZ', () => {
    expect(timestamp(new Date('2026-10-19T14:30:00Z'))).toBe('20261019T143000Z');
    expect(timestamp(new Date('2026-01-02T03:04:05Z'))).toBe('20260102T030405Z');
  });

  it('writes the marker as two-space pretty JSON with no trailing newline in field order', () => {
    const marker = pending('Prepared', false);
    writePending(sandbox, marker);
    const text = readFileSync(join(sandbox, 'pending-update.json'), 'utf8');
    expect(text).toBe(JSON.stringify(marker, null, 2));
    expect(existsSync(join(sandbox, 'pending-update.json.tmp'))).toBe(false);
  });

  it('reads a marker written by the Tauri client unchanged', () => {
    writeFileSync(
      join(sandbox, 'pending-update.json'),
      JSON.stringify(
        {
          target: '0.20261021.5',
          previous: '0.20261021.4',
          data_dir: '/Users/m/Library/Application Support/Dailybot',
          snapshot: `${sandbox}/snapshots/pre-0.20261021.5-20261021T090000Z`,
          phase: 'Installed',
          rolled_back: false,
          kept: null,
        },
        null,
        2,
      ),
    );
    expect(onStartup(readPending(sandbox), '0.20261021.5')).toMatchObject({ kind: 'Confirm' });
    const marker = readPending(sandbox);
    if (marker === null) throw new Error('marker should exist');
    writePending(sandbox, marker);
    const written = JSON.parse(readFileSync(join(sandbox, 'pending-update.json'), 'utf8'));
    expect(Object.keys(written)).toEqual(['target', 'previous', 'data_dir', 'snapshot', 'phase', 'rolled_back', 'kept']);
  });
});
