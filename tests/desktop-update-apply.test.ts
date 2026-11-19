import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyUpdate,
  type ApplyHost,
  type ApplyOutcome,
  type ApplyPlan,
  type DownloadEvent,
  type Updater,
} from '../desktop/electron/src/updates/apply';
import { ApplyProgress, menuStatusText, type ApplyProgressState, type Stage } from '../desktop/electron/src/updates/progress';
import { readPending, readResult, snapshotPath } from '../desktop/electron/src/updates/state';

const TARGET = '0.20261019.2';
const PREVIOUS = '0.20261019.1';
const NOW = 'T1';
const FAILED_PREFIX = '更新失败：';
const DOWNLOAD_FAILED = '下载更新失败';
const SIGNATURE_FAILED = '更新包签名校验未通过';
const SNAPSHOT_FAILED = '无法备份数据目录';
const INSTALL_FAILED = '无法替换应用';
const HOST_NOT_RESTARTED = '。后台服务没有重新启动：';
const VERSION_MISMATCH = '下载的版本与确认的版本不一致，请重新检查更新';

let sandbox = '';

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'dailybot-update-apply-'));
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

interface World {
  updatesRoot: string;
  dataDir: string;
  bundle: string;
  plan: ApplyPlan;
  steps: string[];
  stages: Stage[];
  states: ApplyProgressState[];
  progress: ApplyProgress;
}

function world(): World {
  const dataDir = join(sandbox, 'data dir');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'bots.sqlite'), 'v1 data');
  const bundle = join(sandbox, 'Applications', 'Dailybot.app');
  mkdirSync(join(bundle, 'Contents'), { recursive: true });
  writeFileSync(join(bundle, 'Contents', 'version'), PREVIOUS);
  const updatesRoot = join(sandbox, 'Dailybot Updates');
  const stages: Stage[] = [];
  const states: ApplyProgressState[] = [];
  const progress = new ApplyProgress((state) => {
    states.push(state);
    if (stages[stages.length - 1] !== state.stage) stages.push(state.stage);
  });
  progress.begin(TARGET);
  const plan: ApplyPlan = { target: TARGET, previous: PREVIOUS, dataDir, bundle, updatesRoot, now: NOW };
  return { updatesRoot, dataDir, bundle, plan, steps: [], stages, states, progress };
}

function phaseOnDisk(w: World): string {
  try {
    return readPending(w.updatesRoot)?.phase ?? 'none';
  } catch {
    return 'unreadable';
  }
}

interface FakeUpdater extends Updater {
  emit(event: DownloadEvent): void;
  finish(): void;
  fail(): void;
  aborts: number;
  started: Promise<void>;
  /** Resolves once quitAndInstall was called. */
  installing: Promise<void>;
}

interface UpdaterOptions {
  installError?: Error;
  /** A real abort rejects the download; a stuck one is covered by the leaveDownload test. */
  abortRejects?: boolean;
  /** The version the updater reports as downloaded; the accepted target unless set. */
  downloadedVersion?: string;
}

function fakeUpdater(w: World, options: UpdaterOptions = {}): FakeUpdater {
  let listener: (event: DownloadEvent) => void = () => undefined;
  let resolveDone: (downloaded: { version: string }) => void = () => undefined;
  let rejectDone: (error: Error) => void = () => undefined;
  let markStarted: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let markInstalling: () => void = () => undefined;
  const installing = new Promise<void>((resolve) => {
    markInstalling = resolve;
  });
  const fake: FakeUpdater = {
    aborts: 0,
    started,
    installing,
    emit: (event) => listener(event),
    finish: () => resolveDone({ version: options.downloadedVersion ?? TARGET }),
    fail: () => rejectDone(new Error('network')),
    download(onEvent) {
      w.steps.push(`download:${phaseOnDisk(w)}`);
      listener = onEvent;
      const done = new Promise<{ version: string }>((resolve, reject) => {
        resolveDone = resolve;
        rejectDone = reject;
      });
      markStarted();
      return {
        done,
        abort: () => {
          fake.aborts += 1;
          if (options.abortRejects !== false) rejectDone(new Error('aborted'));
        },
      };
    },
    quitAndInstall() {
      const snapshot = join(snapshotPath(w.updatesRoot, TARGET, NOW), 'bots.sqlite');
      expect(existsSync(snapshot), 'the data snapshot is taken before installing').toBe(true);
      const saved = join(w.updatesRoot, 'previous-app', 'Dailybot.app', 'Contents', 'version');
      expect(existsSync(saved), 'the previous app is saved before installing').toBe(true);
      w.steps.push(`install:${phaseOnDisk(w)}`);
      markInstalling();
      // Squirrel.Mac stages and verifies inside quitAndInstall and reports a failure afterwards; on success the app
      // quits, so the promise never settles.
      if (options.installError) return Promise.reject(options.installError);
      return new Promise<void>(() => undefined);
    },
  };
  return fake;
}

interface HostOptions {
  stopError?: Error;
  startError?: Error;
}

function fakeHost(w: World, options: HostOptions = {}): ApplyHost {
  return {
    async stop() {
      w.steps.push(`stop:${phaseOnDisk(w)}`);
      if (options.stopError) throw options.stopError;
    },
    async start() {
      w.steps.push(`start:${phaseOnDisk(w)}`);
      if (options.startError) throw options.startError;
    },
  };
}

/** Plays a download that delivers two chunks and the last byte, then ends well. */
async function completeDownload(updater: FakeUpdater): Promise<void> {
  await updater.started;
  updater.emit({ kind: 'chunk', bytes: 4, total: 8 });
  updater.emit({ kind: 'chunk', bytes: 4, total: 8 });
  updater.emit({ kind: 'received' });
  updater.finish();
}

async function run(w: World, updater: FakeUpdater, host: ApplyHost = fakeHost(w)): Promise<ApplyOutcome> {
  const outcome = applyUpdate(w.plan, updater, host, w.progress);
  await completeDownload(updater);
  return outcome;
}

/** Runs an update that installs: applyUpdate never returns then, because the app quits inside quitAndInstall. */
async function runUntilInstall(w: World, updater: FakeUpdater): Promise<{ outcome: Promise<ApplyOutcome> }> {
  const outcome = applyUpdate(w.plan, updater, fakeHost(w), w.progress);
  await completeDownload(updater);
  await updater.installing;
  // Wrapped: an async function returning the bare promise would wait for it.
  return { outcome };
}

describe('ApplyProgress', () => {
  function started(): { progress: ApplyProgress; texts: string[] } {
    const texts: string[] = [];
    const progress = new ApplyProgress((_state, text) => texts.push(text));
    progress.begin(TARGET);
    return { progress, texts };
  }

  it('can only be cancelled in the download stage', () => {
    const { progress } = started();
    expect(progress.snapshot()?.stage).toBe('prepare');
    expect(progress.snapshot()?.cancellable).toBe(false);
    progress.enter('download');
    expect(progress.snapshot()?.cancellable).toBe(true);
    for (const stage of ['verify', 'stopHost', 'backup', 'install', 'restart'] as const) {
      progress.enter(stage);
      expect(progress.snapshot()?.cancellable, `${stage} must not be cancellable`).toBe(false);
    }
  });

  it('shows the percent when the size is known and never goes above 100', () => {
    const { progress } = started();
    progress.enter('download');
    progress.downloaded(42, 100);
    expect(menuStatusText(progress.snapshot()!)).toBe('正在更新：下载 42%');
    progress.downloaded(80, 100);
    expect(menuStatusText(progress.snapshot()!)).toBe('正在更新：下载 100%');
  });

  it('shows megabytes when the size is unknown and treats a zero total as unknown', () => {
    const { progress } = started();
    progress.enter('download');
    progress.downloaded(3 * 1_048_576 + 524_288, null);
    expect(menuStatusText(progress.snapshot()!)).toBe('正在更新：下载 3.5 MB');
    progress.downloaded(1, 0);
    expect(progress.snapshot()?.total).toBeNull();
  });

  it('names the later stages on the tray', () => {
    const { progress, texts } = started();
    progress.enter('stopHost');
    expect(texts[texts.length - 1]).toBe('正在更新：停止后台服务');
    progress.enter('restart');
    expect(texts[texts.length - 1]).toBe('正在更新：重新启动');
  });

  it('ends the active update on an error or a cancel', () => {
    const { progress } = started();
    expect(progress.active()).toBe(true);
    progress.failed('更新失败：替换应用失败');
    expect(progress.active()).toBe(false);
    expect(progress.snapshot()?.error).toBe('更新失败：替换应用失败');
    const other = started().progress;
    other.markCancelled();
    expect(other.active()).toBe(false);
    expect(other.snapshot()?.cancelled).toBe(true);
  });

  it('serialises the fields the update page reads', () => {
    const { progress } = started();
    expect(progress.snapshot()).toEqual({
      version: TARGET,
      stage: 'prepare',
      received: 0,
      total: null,
      cancellable: false,
      error: null,
      cancelled: false,
    });
  });

  it('either accepts a cancel or lets the download leave, never both', () => {
    const accepted = started().progress;
    accepted.enter('download');
    expect(accepted.cancel()).toBe(true);
    expect(accepted.leaveDownload()).toBe(false);
    expect(accepted.snapshot()?.stage).toBe('download');

    const left = started().progress;
    left.enter('download');
    expect(left.leaveDownload()).toBe(true);
    expect(left.snapshot()?.stage).toBe('verify');
    expect(left.cancel()).toBe(false);
  });

  it('refuses a cancel outside the download stage and before an update began', () => {
    const idle = new ApplyProgress(() => undefined);
    expect(idle.cancel()).toBe(false);
    expect(idle.snapshot()).toBeNull();
    expect(idle.active()).toBe(false);
    const { progress } = started();
    expect(progress.cancel()).toBe(false);
  });
});

describe('applyUpdate', () => {
  it('runs the steps in order and leaves the marker at Prepared for quitAndInstall', async () => {
    const w = world();
    const { outcome } = await runUntilInstall(w, fakeUpdater(w));
    let settled = false;
    void outcome.then(() => {
      settled = true;
    });
    // One macrotask lets every pending promise step run; a settled outcome would be seen by then.
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled, 'the app quits inside quitAndInstall, so the update does not return').toBe(false);
    expect(w.steps).toEqual(['download:none', 'stop:Prepared', 'install:Prepared']);
    expect(readPending(w.updatesRoot)).toEqual({
      target: TARGET,
      previous: PREVIOUS,
      data_dir: w.dataDir,
      snapshot: snapshotPath(w.updatesRoot, TARGET, NOW),
      phase: 'Prepared',
      rolled_back: false,
      kept: null,
    });
    expect(readResult(w.updatesRoot)).toBeNull();
  });

  it('reports each stage in order', async () => {
    const w = world();
    await runUntilInstall(w, fakeUpdater(w));
    expect(w.stages).toEqual(['prepare', 'download', 'verify', 'stopHost', 'backup', 'install']);
    expect(w.progress.snapshot()?.received).toBe(8);
    expect(w.progress.snapshot()?.total).toBe(8);
  });

  it('reports chunks then verify, and does not abort a finished download', async () => {
    const w = world();
    const updater = fakeUpdater(w);
    await runUntilInstall(w, updater);
    expect(updater.aborts).toBe(0);
    const download = w.states.filter((state) => state.stage === 'download').map((state) => state.received);
    expect(download).toEqual([0, 4, 8]);
  });

  it('aborts and changes nothing when cancelled between chunks', async () => {
    const w = world();
    const updater = fakeUpdater(w);
    const host = fakeHost(w);
    const outcome = applyUpdate(w.plan, updater, host, w.progress);
    await updater.started;
    updater.emit({ kind: 'chunk', bytes: 4, total: 8 });
    expect(w.progress.cancel()).toBe(true);
    expect(await outcome).toEqual({ kind: 'cancelled' });
    expect(updater.aborts).toBe(1);
    expect(w.steps).toEqual(['download:none']);
    expect(w.stages).not.toContain('verify');
    expect(readPending(w.updatesRoot)).toBeNull();
    expect(existsSync(join(w.updatesRoot, 'snapshots'))).toBe(false);
    expect(existsSync(join(w.updatesRoot, 'previous-app'))).toBe(false);
    expect(readResult(w.updatesRoot)).toBeNull();
  });

  it('quitting during the download writes nothing and leaves the host running', async () => {
    const w = world();
    const hostCalls: string[] = [];
    const host: ApplyHost = {
      stop: async () => void hostCalls.push('stop'),
      start: async () => void hostCalls.push('start'),
    };
    const updater = fakeUpdater(w, { abortRejects: false });
    const outcome = applyUpdate(w.plan, updater, host, w.progress);
    await updater.started;
    updater.emit({ kind: 'chunk', bytes: 4, total: 8 });
    w.progress.cancel();
    updater.fail();
    expect(await outcome).toEqual({ kind: 'cancelled' });
    expect(existsSync(join(w.updatesRoot, 'pending-update.json'))).toBe(false);
    expect(hostCalls).toEqual([]);
    expect(readResult(w.updatesRoot)).toBeNull();
  });

  it('does not lose a cancel accepted as the last byte arrives', async () => {
    const w = world();
    const updater = fakeUpdater(w, { abortRejects: false });
    const outcome = applyUpdate(w.plan, updater, fakeHost(w), w.progress);
    await updater.started;
    w.progress.cancel();
    updater.emit({ kind: 'received' });
    updater.finish();
    expect(await outcome).toEqual({ kind: 'cancelled' });
    expect(updater.aborts).toBeGreaterThan(0);
    expect(w.stages).not.toContain('verify');
    expect(w.steps).toEqual(['download:none']);
    expect(readPending(w.updatesRoot)).toBeNull();
  });

  it('treats a failure after the last byte as a signature failure', async () => {
    const w = world();
    const updater = fakeUpdater(w);
    const outcome = applyUpdate(w.plan, updater, fakeHost(w), w.progress);
    await updater.started;
    updater.emit({ kind: 'received' });
    updater.fail();
    expect(await outcome).toEqual({ kind: 'failed', message: `${FAILED_PREFIX}${SIGNATURE_FAILED}` });
    expect(w.steps).toEqual(['download:none']);
  });

  it('treats a download that ends before the last byte as a download failure', async () => {
    const w = world();
    const updater = fakeUpdater(w);
    const outcome = applyUpdate(w.plan, updater, fakeHost(w), w.progress);
    await updater.started;
    updater.emit({ kind: 'chunk', bytes: 4, total: null });
    updater.fail();
    expect(await outcome).toEqual({ kind: 'failed', message: `${FAILED_PREFIX}${DOWNLOAD_FAILED}` });
    expect(readResult(w.updatesRoot)?.message).toBe(`${FAILED_PREFIX}${DOWNLOAD_FAILED}`);
    expect(readPending(w.updatesRoot)).toBeNull();
  });

  it('makes the failing stage the last one reported', async () => {
    const w = world();
    const outcome = await run(w, fakeUpdater(w, { installError: new Error('boom') }));
    expect(outcome.kind).toBe('failed');
    expect(w.stages[w.stages.length - 1]).toBe('install');
  });

  it('clears the marker and restarts the host when the snapshot fails', async () => {
    const w = world();
    rmSync(w.dataDir, { recursive: true });
    const outcome = await run(w, fakeUpdater(w));
    expect(outcome).toEqual({ kind: 'failed', message: `${FAILED_PREFIX}${SNAPSHOT_FAILED}` });
    expect(w.steps).toEqual(['download:none', 'stop:Prepared', 'start:none']);
    expect(readPending(w.updatesRoot)).toBeNull();
  });

  it('reports the host reason when stopping the host fails', async () => {
    const w = world();
    const outcome = await run(w, fakeUpdater(w), fakeHost(w, { stopError: new Error('停止失败') }));
    expect(outcome).toEqual({ kind: 'failed', message: `${FAILED_PREFIX}停止失败` });
    expect(w.steps).toEqual(['download:none', 'stop:Prepared', 'start:none']);
    expect(readPending(w.updatesRoot)).toBeNull();
  });

  it('restarts the host and keeps the snapshot when the updater reports an error after quitAndInstall', async () => {
    const w = world();
    const outcome = await run(w, fakeUpdater(w, { installError: new Error('code signature https://x?token=t') }));
    expect(outcome).toEqual({ kind: 'failed', message: `${FAILED_PREFIX}${INSTALL_FAILED}` });
    expect(w.steps).toEqual(['download:none', 'stop:Prepared', 'install:Prepared', 'start:none']);
    expect(readPending(w.updatesRoot)).toBeNull();
    expect(existsSync(join(snapshotPath(w.updatesRoot, TARGET, NOW), 'bots.sqlite'))).toBe(true);
  });

  it('keeps the snapshot and the running app when the install fails', async () => {
    const w = world();
    const outcome = await run(w, fakeUpdater(w, { installError: new Error('secret detail') }));
    expect(outcome).toEqual({ kind: 'failed', message: `${FAILED_PREFIX}${INSTALL_FAILED}` });
    expect(readPending(w.updatesRoot)).toBeNull();
    expect(existsSync(snapshotPath(w.updatesRoot, TARGET, NOW))).toBe(true);
    expect(w.steps[w.steps.length - 1]).toBe('start:none');
    expect(readFileSync(join(w.bundle, 'Contents', 'version'), 'utf8')).toBe(PREVIOUS);
  });

  it('says so when the host cannot be restarted after a failed step', async () => {
    const w = world();
    const host = fakeHost(w, { stopError: new Error('停止失败'), startError: new Error('端口被占用') });
    const outcome = await run(w, fakeUpdater(w), host);
    expect(outcome).toEqual({ kind: 'failed', message: `${FAILED_PREFIX}停止失败${HOST_NOT_RESTARTED}端口被占用` });
  });

  it('still returns the marker failure when the updates folder cannot be written', async () => {
    const w = world();
    writeFileSync(w.updatesRoot, 'a file where the folder should be');
    let hostCalls = 0;
    const host: ApplyHost = {
      stop: async () => void (hostCalls += 1),
      start: async () => void (hostCalls += 1),
    };
    const outcome = await run(w, fakeUpdater(w), host);
    expect(outcome).toEqual({ kind: 'failed', message: `${FAILED_PREFIX}无法写入更新记录` });
    expect(hostCalls).toBe(0);
  });

  it('fails before writing the marker when the downloaded version is not the accepted one', async () => {
    const w = world();
    let hostCalls = 0;
    const host: ApplyHost = {
      stop: async () => void (hostCalls += 1),
      start: async () => void (hostCalls += 1),
    };
    const outcome = await run(w, fakeUpdater(w, { downloadedVersion: '0.20261020.1' }), host);
    const message = `${FAILED_PREFIX}${VERSION_MISMATCH}`;
    expect(outcome).toEqual({ kind: 'failed', message });
    expect(hostCalls).toBe(0);
    expect(w.steps).toEqual(['download:none']);
    expect(readPending(w.updatesRoot)).toBeNull();
    expect(existsSync(join(w.updatesRoot, 'snapshots'))).toBe(false);
    expect(existsSync(join(w.updatesRoot, 'previous-app'))).toBe(false);
    expect(readResult(w.updatesRoot)).toEqual({ outcome: 'ApplyFailed', version: TARGET, message });
  });

  it('keeps an apply failure as a result to show', async () => {
    const w = world();
    const outcome = await run(w, fakeUpdater(w, { installError: new Error('x') }));
    if (outcome.kind !== 'failed') throw new Error('an install failure is a failure, not a cancel');
    expect(readResult(w.updatesRoot)).toEqual({ outcome: 'ApplyFailed', version: TARGET, message: outcome.message });
  });
});
