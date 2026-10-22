import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  noticeMessage,
  recover,
  recoverAtStart,
  UPDATE_CONFIRM_TIMEOUT_MS,
  type RecoverHost,
  type Recovery,
  type RecoveryNotice,
  type Relauncher,
  type UpdateRoots,
} from '../desktop/electron/src/updates/recover';
import {
  readFailedVersion,
  readPending,
  readResult,
  recordFailedVersion,
  onStartup,
  snapshotDataDir,
  savePreviousApp,
  snapshotPath,
  UPDATE_SNAPSHOT_KEEP,
  writePending,
  type Pending,
} from '../desktop/electron/src/updates/state';

const TARGET = '0.20261019.2';
const PREVIOUS = '0.20261019.1';
const INCOMPLETE_PREFIX = '回退未完成。数据快照：';
const MARKER_UNREADABLE = '更新记录无法读取，已按未更新处理：';

interface Script {
  failStop?: boolean;
  health?: { ok: boolean; version: string } | null;
}

interface World {
  dir: string;
  dataDir: string;
  roots: UpdateRoots;
  log: string[];
  markerAtStop: Pending | null;
  host: RecoverHost;
  script: Script;
}

let sandbox = '';

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'dailybot-update-recover-'));
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

function phaseOnDisk(world: World): string {
  return readPending(world.roots.updatesRoot)?.phase ?? 'none';
}

let worlds = 0;

function makeWorld(script: Script = {}): World {
  const home = join(sandbox, `world-${worlds++}`);
  const dataDir = join(home, 'data dir');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'bots.sqlite'), 'v1 data');
  const bundle = join(home, 'Applications', 'Dailybot.app');
  mkdirSync(join(bundle, 'Contents'), { recursive: true });
  writeFileSync(join(bundle, 'Contents', 'version'), PREVIOUS);
  const roots: UpdateRoots = { updatesRoot: join(home, 'Dailybot Updates'), bundle, logDir: join(home, 'Logs') };
  const world: World = { dir: home, dataDir, roots, log: [], markerAtStop: null, script, host: null as never };
  world.host = {
    async bringUp() {
      world.log.push(`bring_up:${phaseOnDisk(world)}`);
      return { port: 4317, instance: 'ours' };
    },
    async waitHealthy(port, instance, timeoutMs) {
      expect(port).toBe(4317);
      expect(instance).toBe('ours');
      expect(timeoutMs).toBe(UPDATE_CONFIRM_TIMEOUT_MS);
      world.log.push(`wait_healthy:${phaseOnDisk(world)}`);
      return world.script.health ?? null;
    },
    async stop() {
      world.log.push(`stop:${phaseOnDisk(world)}`);
      world.markerAtStop = readPending(roots.updatesRoot);
      if (world.script.failStop) throw new Error('停止失败');
    },
  };
  return world;
}

/** A finished install of TARGET: snapshot, saved previous app, Installed marker, bundle already at TARGET. */
function installedWorld(script: Script = {}): World {
  const world = makeWorld();
  const { updatesRoot, bundle } = world.roots;
  const snapshot = snapshotDataDir(world.dataDir, updatesRoot, TARGET, 'T1');
  savePreviousApp(bundle, updatesRoot);
  writeFileSync(join(bundle, 'Contents', 'version'), TARGET);
  writePending(updatesRoot, {
    target: TARGET,
    previous: PREVIOUS,
    data_dir: world.dataDir,
    snapshot,
    phase: 'Installed',
    rolled_back: false,
    kept: null,
  });
  world.script = script;
  return world;
}

const ignore = (): void => undefined;

function run(world: World, running: string, now: string, notice: (n: RecoveryNotice) => void = ignore): Promise<Recovery> {
  return recover(world.host, world.roots, running, now, notice);
}

function marker(world: World): Pending | null {
  return readPending(world.roots.updatesRoot);
}

function snapshotsDir(world: World): string {
  return join(world.roots.updatesRoot, 'snapshots');
}

describe('update recovery at startup', () => {
  it('the confirm notice names the real timeout', () => {
    expect(noticeMessage('confirming')).toBe('正在确认新版本…（最多 60 秒）');
    expect(noticeMessage('confirming')).toContain(String(UPDATE_CONFIRM_TIMEOUT_MS / 1000));
    expect(noticeMessage('rollingBack')).toBe('更新失败，正在回退…');
  });

  it('startup says when it confirms and when it rolls back', async () => {
    const notices: RecoveryNotice[] = [];
    const record = (notice: RecoveryNotice): void => void notices.push(notice);
    const confirmed = installedWorld({ health: { ok: true, version: TARGET } });
    await run(confirmed, TARGET, 'T2', record);
    expect(notices).toEqual(['confirming']);
    notices.length = 0;
    const failing = installedWorld({});
    await run(failing, TARGET, 'T2', record);
    expect(notices).toEqual(['confirming', 'rollingBack']);
    notices.length = 0;
    await run(failing, PREVIOUS, 'T3', record);
    expect(notices).toEqual([]);
  });

  it('confirmed update is kept as a result to show', async () => {
    const world = installedWorld({ health: { ok: true, version: TARGET } });
    await run(world, TARGET, 'T2');
    expect(readResult(world.roots.updatesRoot)).toEqual({
      outcome: 'Updated',
      version: TARGET,
      message: `已更新到 ${TARGET}`,
    });
  });

  it('completed rollback is kept as a result to show', async () => {
    const world = installedWorld();
    await run(world, TARGET, 'T2');
    expect(readResult(world.roots.updatesRoot)).toBeNull();
    const outcome = await run(world, PREVIOUS, 'T3');
    if (outcome.kind !== 'continue' || outcome.message === null) throw new Error('the old app carries on with a message');
    const kept = readResult(world.roots.updatesRoot);
    expect(kept?.outcome).toBe('RolledBack');
    expect(kept?.version).toBe(TARGET);
    expect(kept?.message).toBe(outcome.message);
  });

  it('failed rollback is kept once, not on every halted start', async () => {
    const world = installedWorld({ failStop: true });
    const outcome = await run(world, TARGET, 'T2');
    if (outcome.kind !== 'halt') throw new Error('a failed rollback halts');
    const kept = readResult(world.roots.updatesRoot);
    expect(kept?.outcome).toBe('RollbackIncomplete');
    expect(kept?.message).toBe(outcome.message);
    rmSync(join(world.roots.updatesRoot, 'update-result.json'));
    await run(world, TARGET, 'T3');
    expect(readResult(world.roots.updatesRoot)).toBeNull();
  });

  it('startup without marker continues silently', async () => {
    const world = makeWorld();
    expect(await run(world, PREVIOUS, 'T2')).toEqual({ kind: 'continue', message: null });
    expect(world.log).toEqual([]);
  });

  it('confirm success clears the marker then prunes old snapshots', async () => {
    const world = installedWorld({ health: { ok: true, version: TARGET } });
    for (const stamp of ['T0a', 'T0b', 'T0c']) mkdirSync(join(snapshotsDir(world), `pre-0.20261018.0-${stamp}`), { recursive: true });
    const outcome = await run(world, TARGET, 'T2');
    expect(outcome).toEqual({ kind: 'continue', message: `已更新到 ${TARGET}` });
    expect(world.log).toEqual(['bring_up:Installed', 'wait_healthy:Installed']);
    expect(marker(world)).toBeNull();
    expect(readdirSync(snapshotsDir(world))).toHaveLength(UPDATE_SNAPSHOT_KEEP);
    expect(existsSync(snapshotPath(world.roots.updatesRoot, TARGET, 'T1'))).toBe(true);
  });

  it('confirm timeout restores data, swaps the app and marks rolled back before relaunch', async () => {
    const world = installedWorld();
    writeFileSync(join(world.dataDir, 'bots.sqlite'), 'migrated by the broken version');
    expect(await run(world, TARGET, 'T2')).toEqual({ kind: 'relaunch' });
    expect(world.log).toEqual(['bring_up:Installed', 'wait_healthy:Installed', 'stop:Installed']);
    const kept = join(world.roots.updatesRoot, 'failed-T2');
    const pending = marker(world);
    expect(pending?.rolled_back).toBe(true);
    expect(pending?.kept).toBe(kept);
    expect(readFileSync(join(world.dataDir, 'bots.sqlite'), 'utf8')).toBe('v1 data');
    expect(readFileSync(join(kept, 'bots.sqlite'), 'utf8')).toBe('migrated by the broken version');
    expect(readFileSync(join(world.roots.bundle, 'Contents', 'version'), 'utf8')).toBe(PREVIOUS);
  });

  it('rollback interrupted from the stop on halts the next start instead of confirming', async () => {
    const world = installedWorld();
    expect(await run(world, TARGET, 'T2')).toEqual({ kind: 'relaunch' });
    expect(world.markerAtStop?.rolled_back).toBe(true);
    expect(onStartup(world.markerAtStop, TARGET).kind).toBe('RollbackIncomplete');
  });

  it('confirm on a different version rolls back', async () => {
    const world = installedWorld({ health: { ok: true, version: '0.20261019.9' } });
    expect(await run(world, TARGET, 'T2')).toEqual({ kind: 'relaunch' });
  });

  it('failed rollback halts with locations and never reconfirms', async () => {
    const world = installedWorld({ failStop: true });
    const outcome = await run(world, TARGET, 'T2');
    if (outcome.kind !== 'halt') throw new Error('a failed rollback must not continue or relaunch');
    expect(outcome.message.startsWith(INCOMPLETE_PREFIX)).toBe(true);
    expect(outcome.message).toContain(snapshotPath(world.roots.updatesRoot, TARGET, 'T1'));
    expect(outcome.message).toContain(world.roots.logDir);
    expect(outcome.message).toContain(join(world.roots.updatesRoot, 'previous-app/Dailybot.app'));
    expect(marker(world)?.rolled_back).toBe(true);
    world.log.length = 0;
    expect((await run(world, TARGET, 'T3')).kind).toBe('halt');
    expect(world.log).toEqual([]);
  });

  it('old app after rollback clears the marker and reports failure', async () => {
    const world = installedWorld();
    await run(world, TARGET, 'T2');
    world.log.length = 0;
    const outcome = await run(world, PREVIOUS, 'T3');
    if (outcome.kind !== 'continue' || outcome.message === null) throw new Error('the old app carries on with a message');
    expect(outcome.message.startsWith(`更新失败，已回退到 ${PREVIOUS}`)).toBe(true);
    expect(outcome.message).toContain('failed-T2');
    expect(outcome.message).toContain(`。日志：${world.roots.logDir}`);
    expect(marker(world)).toBeNull();
    expect(world.log).toEqual([]);
  });

  it('rollback records the failed version and a later success clears it', async () => {
    const world = installedWorld();
    expect(await run(world, TARGET, 'T2')).toEqual({ kind: 'relaunch' });
    expect(readFailedVersion(world.roots.updatesRoot)).toBe(TARGET);
    await run(world, PREVIOUS, 'T3');
    expect(readFailedVersion(world.roots.updatesRoot)).toBe(TARGET);
    const retried = installedWorld({ health: { ok: true, version: TARGET } });
    recordFailedVersion(retried.roots.updatesRoot, TARGET);
    await run(retried, TARGET, 'T4');
    expect(readFailedVersion(retried.roots.updatesRoot)).toBeNull();
  });

  it('old app after rollback prunes old snapshots but keeps the restored one', async () => {
    const world = installedWorld();
    for (const stamp of ['T0a', 'T0b', 'T0c', 'T0d']) {
      mkdirSync(join(snapshotsDir(world), `pre-0.20261018.0-${stamp}`), { recursive: true });
    }
    await run(world, TARGET, 'T2');
    expect(readdirSync(snapshotsDir(world))).toHaveLength(5);
    await run(world, PREVIOUS, 'T3');
    expect(readdirSync(snapshotsDir(world))).toHaveLength(UPDATE_SNAPSHOT_KEEP);
    expect(existsSync(snapshotPath(world.roots.updatesRoot, TARGET, 'T1'))).toBe(true);
  });

  it('interrupted before install resumes the old version', async () => {
    const world = makeWorld();
    writePending(world.roots.updatesRoot, {
      target: TARGET,
      previous: PREVIOUS,
      data_dir: world.dataDir,
      snapshot: snapshotPath(world.roots.updatesRoot, TARGET, 'T1'),
      phase: 'Prepared',
      rolled_back: false,
      kept: null,
    });
    expect(await run(world, PREVIOUS, 'T2')).toEqual({ kind: 'continue', message: `上次更新没有完成，继续使用 ${PREVIOUS}` });
    expect(marker(world)).toBeNull();
  });

  it('an install that ShipIt never applied resumes the old version without restoring data', async () => {
    const world = makeWorld();
    const snapshot = snapshotDataDir(world.dataDir, world.roots.updatesRoot, TARGET, 'T1');
    writeFileSync(join(world.dataDir, 'bots.sqlite'), 'newer data');
    writePending(world.roots.updatesRoot, {
      target: TARGET,
      previous: PREVIOUS,
      data_dir: world.dataDir,
      snapshot,
      phase: 'Prepared',
      rolled_back: false,
      kept: null,
    });
    const outcome = await run(world, PREVIOUS, 'T2');
    expect(outcome).toEqual({ kind: 'continue', message: `上次更新没有完成，继续使用 ${PREVIOUS}` });
    expect(readFileSync(join(world.dataDir, 'bots.sqlite'), 'utf8')).toBe('newer data');
    expect(readdirSync(snapshotsDir(world))).toEqual([`pre-${TARGET}-T1`]);
    expect(world.log).toEqual([]);
  });

  it('unreadable marker continues and names the file', async () => {
    const world = makeWorld();
    mkdirSync(world.roots.updatesRoot, { recursive: true });
    const file = join(world.roots.updatesRoot, 'pending-update.json');
    writeFileSync(file, '{nope');
    expect(await run(world, PREVIOUS, 'T2')).toEqual({ kind: 'continue', message: `${MARKER_UNREADABLE}${file}` });
  });

  it('keeps going when the result record cannot be written', async () => {
    const world = installedWorld({ health: { ok: true, version: TARGET } });
    mkdirSync(join(world.roots.updatesRoot, 'update-result.json'));
    expect(await run(world, TARGET, 'T2')).toEqual({ kind: 'continue', message: `已更新到 ${TARGET}` });
    expect(marker(world)).toBeNull();
  });
});

describe('recoverAtStart', () => {
  function relauncher(calls: string[], openFails = false): Relauncher {
    return {
      releaseLock: () => void calls.push('releaseLock'),
      open: (bundle) => {
        calls.push(`open:${bundle}`);
        if (openFails) throw new Error('open failed');
      },
      exit: () => void calls.push('exit'),
    };
  }

  it('an unpackaged shell never reads or writes the update state', async () => {
    const world = makeWorld();
    mkdirSync(world.roots.updatesRoot, { recursive: true });
    const file = join(world.roots.updatesRoot, 'pending-update.json');
    writeFileSync(file, '{nope');
    const calls: string[] = [];
    expect(await recoverAtStart(null, world.host, PREVIOUS, 'T2', ignore, relauncher(calls))).toEqual({
      kind: 'continue',
      message: null,
    });
    expect(readdirSync(world.roots.updatesRoot)).toEqual(['pending-update.json']);
    expect(readFileSync(file, 'utf8')).toBe('{nope');
    expect(world.log).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('releases the single instance lock before opening the previous app', async () => {
    const world = installedWorld();
    const calls: string[] = [];
    const outcome = await recoverAtStart(world.roots, world.host, TARGET, 'T2', ignore, relauncher(calls));
    expect(outcome).toEqual({ kind: 'relaunch' });
    expect(calls).toEqual(['releaseLock', `open:${world.roots.bundle}`, 'exit']);
  });

  it('halts with a manual instruction when the previous app cannot be opened', async () => {
    const world = installedWorld();
    const calls: string[] = [];
    const outcome = await recoverAtStart(world.roots, world.host, TARGET, 'T2', ignore, relauncher(calls, true));
    expect(outcome).toEqual({ kind: 'halt', message: '已回退到上一版本，请手动重新打开 Dailybot' });
    expect(calls).toEqual(['releaseLock', `open:${world.roots.bundle}`]);
  });

  it('passes non-relaunch outcomes through without touching the relauncher', async () => {
    const world = makeWorld();
    const calls: string[] = [];
    expect(await recoverAtStart(world.roots, world.host, PREVIOUS, 'T2', ignore, relauncher(calls))).toEqual({
      kind: 'continue',
      message: null,
    });
    expect(calls).toEqual([]);
  });
});
