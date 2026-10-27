// File-system side of the update flow, ported from the removed Tauri shell's update_state.rs: data snapshots,
// the previous-app copy, the pending-update marker and the decision taken when the app starts after an update.
// File names and JSON fields must stay identical to the Tauri client so either can take over the other's records.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  type Dirent,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const UPDATE_SNAPSHOT_KEEP = 3;
/** Under the user's home: snapshots, the previous-app copy and the update markers live here. */
export const UPDATES_DIR = 'Library/Application Support/Dailybot Updates';
const MARKER_FILE = 'pending-update.json';
const FAILED_VERSION_FILE = 'failed-version';
const RESULT_FILE = 'update-result.json';
const SNAPSHOTS_DIR = 'snapshots';
const SNAPSHOT_PREFIX = 'pre-';
const PARTIAL_PREFIX = '.partial-';
const PREVIOUS_APP_DIR = 'previous-app';
const APP_BUNDLE = 'Dailybot.app';
const FAILED_PREFIX = 'failed-';
const RESTORING_INFIX = '.restoring-';
const ROLLBACK_INFIX = '.rollback-';
const REPLACED_INFIX = '.replaced-';
const SNAPSHOT_MODE = 0o700;
const PERMISSION_BITS = 0o7777;
const PHASES = ['Prepared', 'Installed'] as const;
const OUTCOMES = ['Updated', 'RolledBack', 'RollbackIncomplete', 'ApplyFailed'] as const;

export type Phase = (typeof PHASES)[number];
export type Outcome = (typeof OUTCOMES)[number];

export interface Pending {
  target: string;
  previous: string;
  data_dir: string;
  snapshot: string;
  phase: Phase;
  rolled_back: boolean;
  /** Where the rollback moved the data the failed version left behind; markers from before it existed have none. */
  kept: string | null;
}

/**
 * The last update outcome the user has not seen yet. Notifications may be turned off, so it is kept on disk
 * until a dialog has shown it; a newer outcome replaces an unseen older one.
 */
export interface UpdateResult {
  outcome: Outcome;
  version: string;
  message: string;
}

export type StartupAction =
  | { kind: 'None' }
  // RollbackIncomplete: the rollback ran but the new version is still the one running.
  | { kind: 'ResumeOld' | 'Confirm' | 'Rollback' | 'RolledBack' | 'RollbackIncomplete'; pending: Pending };

export class MarkerUnreadable extends Error {}

export class RestoreError extends Error {
  /** Where the user's moved-aside data lives, when it had already been moved. */
  constructor(
    message: string,
    readonly kept: string | null,
  ) {
    super(message);
  }
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function timestamp(now: Date): string {
  const date = `${String(now.getUTCFullYear()).padStart(4, '0')}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`;
  return `${date}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
}

export function onStartup(pending: Pending | null, running: string): StartupAction {
  if (pending === null) return { kind: 'None' };
  if (pending.rolled_back && running === pending.previous) return { kind: 'RolledBack', pending };
  if (pending.rolled_back && running === pending.target) return { kind: 'RollbackIncomplete', pending };
  if (pending.phase === 'Prepared' && running === pending.previous) return { kind: 'ResumeOld', pending };
  if (running === pending.target) return { kind: 'Confirm', pending };
  return { kind: 'Rollback', pending };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMissing(error: unknown): boolean {
  return isRecord(error) && error.code === 'ENOENT';
}

function oneOf<T extends string>(options: readonly T[], value: unknown): T | null {
  return options.find((option) => option === value) ?? null;
}

function parsePending(value: unknown): Pending | null {
  if (!isRecord(value)) return null;
  const { target, previous, data_dir, snapshot, rolled_back, kept } = value;
  const phase = oneOf(PHASES, value.phase);
  if (typeof target !== 'string' || typeof previous !== 'string' || typeof data_dir !== 'string') return null;
  if (typeof snapshot !== 'string' || typeof rolled_back !== 'boolean' || phase === null) return null;
  if (kept !== undefined && kept !== null && typeof kept !== 'string') return null;
  return { target, previous, data_dir, snapshot, phase, rolled_back, kept: kept ?? null };
}

function parseResult(value: unknown): UpdateResult | null {
  if (!isRecord(value)) return null;
  const outcome = oneOf(OUTCOMES, value.outcome);
  if (outcome === null || typeof value.version !== 'string' || typeof value.message !== 'string') return null;
  return { outcome, version: value.version, message: value.message };
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function readPending(root: string): Pending | null {
  let parsed: unknown;
  try {
    parsed = readJson(join(root, MARKER_FILE));
  } catch (error) {
    if (isMissing(error)) return null;
    if (error instanceof SyntaxError) throw new MarkerUnreadable('pending-update.json is not valid JSON');
    throw error;
  }
  const pending = parsePending(parsed);
  if (pending === null) throw new MarkerUnreadable('pending-update.json has missing or invalid fields');
  return pending;
}

/** Written to a temp file and renamed, so a crash never leaves a half-written file. */
function writeFileAtomic(root: string, name: string, content: string): void {
  mkdirSync(root, { recursive: true });
  const temp = join(root, `${name}.tmp`);
  writeFileSync(temp, content);
  renameSync(temp, join(root, name));
}

// Same layout as serde_json::to_vec_pretty: two-space indent, no trailing newline.
function writeJson(root: string, name: string, value: object): void {
  writeFileAtomic(root, name, JSON.stringify(value, null, 2));
}

export function writePending(root: string, pending: Pending): void {
  writeJson(root, MARKER_FILE, {
    target: pending.target,
    previous: pending.previous,
    data_dir: pending.data_dir,
    snapshot: pending.snapshot,
    phase: pending.phase,
    rolled_back: pending.rolled_back,
    kept: pending.kept,
  });
}

export function clearPending(root: string): void {
  rmSync(join(root, MARKER_FILE), { force: true });
}

export function keepResult(root: string, result: UpdateResult): void {
  writeJson(root, RESULT_FILE, { outcome: result.outcome, version: result.version, message: result.message });
}

/** An unreadable file only loses a message, so it reads as nothing to show. */
export function readResult(root: string): UpdateResult | null {
  try {
    return parseResult(readJson(join(root, RESULT_FILE)));
  } catch {
    return null;
  }
}

/** After a dialog showed `shown`: a newer result written meanwhile stays for the next activation. */
export function clearResultIfShown(root: string, shown: UpdateResult): void {
  const current = readResult(root);
  const same =
    current !== null &&
    current.outcome === shown.outcome &&
    current.version === shown.version &&
    current.message === shown.message;
  if (same) rmSync(join(root, RESULT_FILE), { force: true });
}

/** The version whose update was rolled back; automatic checks stop offering it until it succeeds. */
export function readFailedVersion(root: string): string | null {
  try {
    const version = readFileSync(join(root, FAILED_VERSION_FILE), 'utf8').trim();
    return version === '' ? null : version;
  } catch {
    return null;
  }
}

export function recordFailedVersion(root: string, version: string): void {
  writeFileAtomic(root, FAILED_VERSION_FILE, version);
}

export function clearFailedVersion(root: string): void {
  rmSync(join(root, FAILED_VERSION_FILE), { force: true });
}

/** Recursive copy that keeps permission bits and copies symlinks as symlinks (app bundles rely on them). */
function copyTree(source: string, destination: string): void {
  mkdirSync(destination);
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isSymbolicLink()) symlinkSync(readlinkSync(from), to);
    else if (entry.isDirectory()) copyTree(from, to);
    else copyFileSync(from, to);
  }
  // Set last so a read-only source directory can still be filled.
  chmodSync(destination, statSync(source).mode & PERMISSION_BITS);
}

function removeIfExists(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

function snapshotName(target: string, now: string): string {
  return `${SNAPSHOT_PREFIX}${target}-${now}`;
}

/** Where `snapshotDataDir` will put the snapshot, so the marker can name it before the copy starts. */
export function snapshotPath(root: string, target: string, now: string): string {
  return join(root, SNAPSHOTS_DIR, snapshotName(target, now));
}

/** `now` must be filesystem-safe and sortable (for example 20261019T143000Z). */
export function snapshotDataDir(dataDir: string, root: string, target: string, now: string): string {
  const snapshots = join(root, SNAPSHOTS_DIR);
  mkdirSync(snapshots, { recursive: true });
  const partial = join(snapshots, `${PARTIAL_PREFIX}${snapshotName(target, now)}`);
  removeIfExists(partial);
  copyTree(dataDir, partial);
  chmodSync(partial, SNAPSHOT_MODE);
  const finished = snapshotPath(root, target, now);
  renameSync(partial, finished);
  return finished;
}

function snapshotOrder(name: string): [string, string] {
  return [name.slice(name.lastIndexOf('-') + 1), name];
}

function compareSnapshotsNewestFirst(a: string, b: string): number {
  const [stampA, nameA] = snapshotOrder(a);
  const [stampB, nameB] = snapshotOrder(b);
  if (stampA !== stampB) return stampA < stampB ? 1 : -1;
  if (nameA !== nameB) return nameA < nameB ? 1 : -1;
  return 0;
}

/**
 * Best effort: a snapshot that cannot be removed is simply kept. The snapshot a marker on disk names is never
 * removed, and an unreadable marker stops pruning altogether, since it may name any of them.
 */
export function pruneSnapshots(root: string, keep: number): void {
  let pending: Pending | null;
  try {
    pending = readPending(root);
  } catch {
    return;
  }
  // Compared by name: the marker's path may be spelled differently (another home path, `..`, a symlink).
  const protectedName = pending === null ? null : basename(pending.snapshot);
  let entries: Dirent[];
  try {
    entries = readdirSync(join(root, SNAPSHOTS_DIR), { withFileTypes: true });
  } catch {
    return;
  }
  const names = entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(SNAPSHOT_PREFIX))
    .map((entry) => entry.name)
    .sort(compareSnapshotsNewestFirst);
  for (const name of names.slice(keep)) {
    if (name === protectedName) continue;
    try {
      rmSync(join(root, SNAPSHOTS_DIR, name), { recursive: true, force: true });
    } catch {
      // kept: a snapshot that cannot be removed only costs disk space
    }
  }
}

/**
 * Electron's fs presents an app bundle's app.asar as a directory; copying or removing a bundle must see the plain
 * file, or the copy recurses into the archive and fails. A no-op outside Electron (the unit tests).
 */
function withoutAsar<T>(action: () => T): T {
  const previous = process.noAsar;
  process.noAsar = true;
  try {
    return action();
  } finally {
    process.noAsar = previous;
  }
}

export function savePreviousApp(bundle: string, root: string): void {
  withoutAsar(() => copyPreviousApp(bundle, root));
}

function copyPreviousApp(bundle: string, root: string): void {
  const folder = join(root, PREVIOUS_APP_DIR);
  mkdirSync(folder, { recursive: true });
  const partial = join(folder, `${PARTIAL_PREFIX}${APP_BUNDLE}`);
  removeIfExists(partial);
  copyTree(bundle, partial);
  const saved = join(folder, APP_BUNDLE);
  removeIfExists(saved);
  renameSync(partial, saved);
}

function sibling(path: string, infix: string, now: string): string {
  return join(dirname(path), `.${basename(path)}${infix}${now}`);
}

function attempt(action: () => void): boolean {
  try {
    action();
    return true;
  } catch {
    return false;
  }
}

/**
 * Puts the saved previous app back at `bundle`. The copy lands in a temp sibling first and the swap is two
 * renames, so a failed copy leaves the current bundle untouched. The saved copy stays for a manual restore.
 */
export function restorePreviousApp(root: string, bundle: string, now: string): void {
  withoutAsar(() => swapInPreviousApp(root, bundle, now));
}

function swapInPreviousApp(root: string, bundle: string, now: string): void {
  const saved = join(root, PREVIOUS_APP_DIR, APP_BUNDLE);
  if (!existsSync(saved) || !statSync(saved).isDirectory()) {
    throw new Error('no saved previous app to restore');
  }
  const staging = sibling(bundle, ROLLBACK_INFIX, now);
  removeIfExists(staging);
  try {
    copyTree(saved, staging);
  } catch (error) {
    attempt(() => removeIfExists(staging));
    throw error;
  }
  const replaced = sibling(bundle, REPLACED_INFIX, now);
  try {
    renameSync(bundle, replaced);
  } catch (error) {
    attempt(() => removeIfExists(staging));
    throw error;
  }
  try {
    renameSync(staging, bundle);
  } catch (error) {
    attempt(() => renameSync(replaced, bundle));
    attempt(() => removeIfExists(staging));
    throw error;
  }
  // The swap already succeeded; a leftover hidden copy of the failed version only costs disk space.
  attempt(() => removeIfExists(replaced));
}

function errorCode(error: unknown): string {
  return isRecord(error) && typeof error.code === 'string' ? error.code : 'unknown error';
}

function restoreFailure(error: unknown, kept: string | null): RestoreError {
  return new RestoreError(`restore failed: ${errorCode(error)}`, kept);
}

/**
 * The snapshot is copied to a temp sibling first, so a failed copy never touches the live data dir.
 * The current dir moves to `<root>/failed-<now>` (returned) just before the swap.
 */
export function restoreDataDir(dataDir: string, snapshot: string, root: string, now: string): string | null {
  const staging = sibling(dataDir, RESTORING_INFIX, now);
  try {
    removeIfExists(staging);
    copyTree(snapshot, staging);
  } catch (error) {
    attempt(() => removeIfExists(staging));
    throw restoreFailure(error, null);
  }
  let kept: string | null = null;
  if (existsSync(dataDir)) {
    const aside = join(root, `${FAILED_PREFIX}${now}`);
    try {
      mkdirSync(root, { recursive: true });
      renameSync(dataDir, aside);
    } catch (error) {
      attempt(() => removeIfExists(staging));
      throw restoreFailure(error, null);
    }
    kept = aside;
  }
  try {
    renameSync(staging, dataDir);
  } catch (error) {
    const aside = kept;
    const back = aside !== null && attempt(() => renameSync(aside, dataDir));
    attempt(() => removeIfExists(staging));
    throw restoreFailure(error, back ? null : kept);
  }
  return kept;
}
