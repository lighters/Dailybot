// Startup confirmation and rollback of an installed update, ported from recover/confirm/roll_back in
// the removed Tauri shell's updater.rs. Records written by the Tauri client are taken over unchanged.
import { join } from 'node:path';
import {
  RestoreError,
  UPDATE_SNAPSHOT_KEEP,
  clearFailedVersion,
  clearPending,
  keepResult,
  onStartup,
  pruneSnapshots,
  readFailedVersion,
  readPending,
  recordFailedVersion,
  restoreDataDir,
  restorePreviousApp,
  writePending,
  type Outcome,
  type Pending,
} from './state';

export const UPDATE_CONFIRM_TIMEOUT_MS = 60_000;
const MS_PER_SECOND = 1000;
const MARKER_FILE = 'pending-update.json';
const PREVIOUS_APP = 'previous-app/Dailybot.app';
const CONFIRMING_PREFIX = '正在确认新版本…（最多 ';
const CONFIRMING_SUFFIX = ' 秒）';
const ROLLING_BACK = '更新失败，正在回退…';
const UPDATED_PREFIX = '已更新到 ';
const RESUMED_PREFIX = '上次更新没有完成，继续使用 ';
const MARKER_UNREADABLE = '更新记录无法读取，已按未更新处理：';
const ROLLED_BACK_PREFIX = '更新失败，已回退到 ';
const KEPT_PREFIX = '。出错时的数据保留在：';
const LOGS_PREFIX = '。日志：';
const INCOMPLETE_PREFIX = '回退未完成。数据快照：';
const MANUAL_PREFIX = '。手动恢复：退出 Dailybot，用 ';
const MANUAL_MIDDLE = ' 替换当前应用，把数据快照复制回 ';
const MANUAL_SUFFIX = '，再重新打开 Dailybot';
const RELAUNCH_FAILED = '已回退到上一版本，请手动重新打开 Dailybot';

export interface RecoverHost {
  /** Installs or starts the service so it runs this app's payload. */
  bringUp(): Promise<{ port: number; instance: string | null }>;
  /** Another install's host on the port counts as no answer (null). */
  waitHealthy(port: number, instance: string | null, timeoutMs: number): Promise<{ ok: boolean; version: string } | null>;
  /** Resolves once the host has exited; rejects if it is still running. */
  stop(): Promise<void>;
}

export interface Relauncher {
  releaseLock(): void;
  open(bundle: string): void;
  exit(): void;
}

export interface UpdateRoots {
  updatesRoot: string;
  bundle: string;
  logDir: string;
}

export type RecoveryNotice = 'confirming' | 'rollingBack';

export type Recovery =
  | { kind: 'continue'; message: string | null }
  | { kind: 'relaunch' }
  /** Do not start the host; show the message instead. */
  | { kind: 'halt'; message: string };

type Notice = (notice: RecoveryNotice) => void;

export function noticeMessage(notice: RecoveryNotice): string {
  if (notice === 'confirming') return `${CONFIRMING_PREFIX}${UPDATE_CONFIRM_TIMEOUT_MS / MS_PER_SECOND}${CONFIRMING_SUFFIX}`;
  return ROLLING_BACK;
}

/** Best effort: losing the record only loses the dialog; the notification and menu status still carry it. */
function keepResultBestEffort(roots: UpdateRoots, outcome: Outcome, version: string, message: string): void {
  try {
    keepResult(roots.updatesRoot, { outcome, version, message });
  } catch {
    // ignored: see above
  }
}

function clearPendingBestEffort(roots: UpdateRoots): void {
  try {
    clearPending(roots.updatesRoot);
  } catch {
    // ignored: a marker that stays is read again next start, and pruning keeps the snapshot it names
  }
}

function keptPart(pending: Pending): string {
  return pending.kept === null ? '' : `${KEPT_PREFIX}${pending.kept}`;
}

function rolledBackMessage(pending: Pending, roots: UpdateRoots): string {
  return `${ROLLED_BACK_PREFIX}${pending.previous}${keptPart(pending)}${LOGS_PREFIX}${roots.logDir}`;
}

function incompleteMessage(pending: Pending, roots: UpdateRoots): string {
  const previousApp = join(roots.updatesRoot, PREVIOUS_APP);
  return (
    `${INCOMPLETE_PREFIX}${pending.snapshot}${keptPart(pending)}${LOGS_PREFIX}${roots.logDir}` +
    `${MANUAL_PREFIX}${previousApp}${MANUAL_MIDDLE}${pending.data_dir}${MANUAL_SUFFIX}`
  );
}

async function healthOfNewVersion(host: RecoverHost): Promise<{ ok: boolean; version: string } | null> {
  try {
    const { port, instance } = await host.bringUp();
    return await host.waitHealthy(port, instance, UPDATE_CONFIRM_TIMEOUT_MS);
  } catch {
    // no answer: the new version cannot be confirmed, so it is rolled back
    return null;
  }
}

async function confirm(host: RecoverHost, roots: UpdateRoots, pending: Pending, now: string, notice: Notice): Promise<Recovery> {
  notice('confirming');
  const health = await healthOfNewVersion(host);
  if (health === null || !health.ok || health.version !== pending.target) {
    return rollBack(host, roots, pending, now, notice);
  }
  if (readFailedVersion(roots.updatesRoot) === pending.target) {
    try {
      clearFailedVersion(roots.updatesRoot);
    } catch {
      // ignored: the old record only makes the next automatic check skip a version that now works
    }
  }
  clearPendingBestEffort(roots);
  pruneSnapshots(roots.updatesRoot, UPDATE_SNAPSHOT_KEEP);
  const message = `${UPDATED_PREFIX}${pending.target}`;
  keepResultBestEffort(roots, 'Updated', pending.target, message);
  return { kind: 'continue', message };
}

/** Kept only here, where the rollback fails: every later start halts again and the window already says so. */
async function rollBack(host: RecoverHost, roots: UpdateRoots, pending: Pending, now: string, notice: Notice): Promise<Recovery> {
  notice('rollingBack');
  const recovery = await rollBackSteps(host, roots, pending, now);
  if (recovery.kind === 'halt') keepResultBestEffort(roots, 'RollbackIncomplete', pending.target, recovery.message);
  return recovery;
}

type DataRestore = { restored: boolean; kept: string | null };

async function restoreData(host: RecoverHost, roots: UpdateRoots, pending: Pending, now: string): Promise<DataRestore> {
  try {
    await host.stop();
  } catch {
    return { restored: false, kept: pending.kept };
  }
  try {
    return { restored: true, kept: restoreDataDir(pending.data_dir, pending.snapshot, roots.updatesRoot, now) };
  } catch (error) {
    return { restored: false, kept: error instanceof RestoreError ? error.kept : pending.kept };
  }
}

function writePendingOk(roots: UpdateRoots, pending: Pending): boolean {
  try {
    writePending(roots.updatesRoot, pending);
    return true;
  } catch {
    return false;
  }
}

function restorePreviousAppOk(roots: UpdateRoots, now: string): boolean {
  try {
    restorePreviousApp(roots.updatesRoot, roots.bundle, now);
    return true;
  } catch {
    return false;
  }
}

/**
 * `rolled_back` reaches the disk before anything is touched, so a rollback that fails or is killed part way
 * always lands in `RollbackIncomplete` on the next start, never in a second confirm on half-restored data.
 */
async function rollBackSteps(host: RecoverHost, roots: UpdateRoots, original: Pending, now: string): Promise<Recovery> {
  try {
    recordFailedVersion(roots.updatesRoot, original.target);
  } catch {
    // best effort: without the record the old app offers this version again, which is the behaviour before it
  }
  const pending: Pending = { ...original, rolled_back: true };
  if (!writePendingOk(roots, pending)) return { kind: 'halt', message: incompleteMessage(pending, roots) };
  const data = await restoreData(host, roots, pending, now);
  pending.kept = data.kept;
  // Written again to record where the failed version's data was moved.
  const recorded = writePendingOk(roots, pending);
  if (data.restored && recorded && restorePreviousAppOk(roots, now)) return { kind: 'relaunch' };
  return { kind: 'halt', message: incompleteMessage(pending, roots) };
}

function unreadableMarker(roots: UpdateRoots): Recovery {
  return { kind: 'continue', message: `${MARKER_UNREADABLE}${join(roots.updatesRoot, MARKER_FILE)}` };
}

export async function recover(host: RecoverHost, roots: UpdateRoots, running: string, now: string, notice: Notice): Promise<Recovery> {
  let pending: Pending | null;
  try {
    pending = readPending(roots.updatesRoot);
  } catch {
    return unreadableMarker(roots);
  }
  const action = onStartup(pending, running);
  switch (action.kind) {
    case 'None':
      return { kind: 'continue', message: null };
    case 'ResumeOld':
      // The host was at most stopped; the normal startup brings it back.
      clearPendingBestEffort(roots);
      return { kind: 'continue', message: `${RESUMED_PREFIX}${action.pending.previous}` };
    case 'Confirm':
      return confirm(host, roots, action.pending, now, notice);
    case 'Rollback':
      return rollBack(host, roots, action.pending, now, notice);
    case 'RolledBack': {
      // Pruning keeps whatever snapshot a marker that could not be cleared still names.
      clearPendingBestEffort(roots);
      pruneSnapshots(roots.updatesRoot, UPDATE_SNAPSHOT_KEEP);
      const message = rolledBackMessage(action.pending, roots);
      keepResultBestEffort(roots, 'RolledBack', action.pending.target, message);
      return { kind: 'continue', message };
    }
    case 'RollbackIncomplete':
      return { kind: 'halt', message: incompleteMessage(action.pending, roots) };
  }
}

/** Shell entry. A null `roots` is a build outside an app bundle: it was never installed by the updater. */
export async function recoverAtStart(
  roots: UpdateRoots | null,
  host: RecoverHost,
  running: string,
  now: string,
  notice: Notice,
  relauncher: Relauncher,
): Promise<Recovery> {
  if (roots === null) return { kind: 'continue', message: null };
  const recovery = await recover(host, roots, running, now, notice);
  if (recovery.kind !== 'relaunch') return recovery;
  // The lock goes first: the previous app is a new instance and would otherwise quit at once.
  relauncher.releaseLock();
  try {
    relauncher.open(roots.bundle);
  } catch {
    return { kind: 'halt', message: RELAUNCH_FAILED };
  }
  relauncher.exit();
  return recovery;
}
