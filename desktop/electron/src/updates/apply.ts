// The accepted update's steps, ported from apply_steps/replace_app/watch_download in updater.rs. Download and
// install go through the injected Updater port (the electron-updater adapter lives elsewhere).
import type { ApplyProgress } from './progress';
import {
  clearPending,
  keepResult,
  savePreviousApp,
  snapshotDataDir,
  snapshotPath,
  writePending,
  type Pending,
} from './state';

const FAILED_PREFIX = '更新失败：';
const DOWNLOAD_FAILED = '下载更新失败';
const SIGNATURE_FAILED = '更新包签名校验未通过';
const MARKER_FAILED = '无法写入更新记录';
const SNAPSHOT_FAILED = '无法备份数据目录';
const SAVE_APP_FAILED = '无法保存当前版本的应用';
const INSTALL_FAILED = '无法替换应用';
const HOST_NOT_RESTARTED = '。后台服务没有重新启动：';
const VERSION_MISMATCH = '下载的版本与确认的版本不一致，请重新检查更新';

export type DownloadEvent = { kind: 'chunk'; bytes: number; total: number | null } | { kind: 'received' };

export interface Updater {
  /** `done` resolves to the version the updater actually downloaded, which may differ from the accepted one. */
  download(onEvent: (event: DownloadEvent) => void): { done: Promise<{ version: string }>; abort(): void };
  /**
   * Squirrel.Mac stages and verifies the update inside this call. Rejects when the updater reports an error after
   * it; on success the app quits, so the promise never settles.
   */
  quitAndInstall(): Promise<void>;
}

export interface ApplyHost {
  stop(): Promise<void>;
  start(): Promise<void>;
}

export interface ApplyPlan {
  target: string;
  previous: string;
  dataDir: string;
  bundle: string;
  updatesRoot: string;
  now: string;
}

export type ApplyOutcome = { kind: 'installing' } | { kind: 'cancelled' } | { kind: 'failed'; message: string };

/** A step failed with a reason that is already safe to show. */
class StepFailed extends Error {}

function failure(reason: string): string {
  return `${FAILED_PREFIX}${reason}`;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type DownloadResult = { kind: 'downloaded'; version: string } | ApplyOutcome;

/** Resolves to the downloaded version when the download completed and the bytes passed the signature check. */
async function download(updater: Updater, progress: ApplyProgress): Promise<DownloadResult> {
  progress.enter('download');
  let verifying = false;
  let leftAfterCancel = false;
  const leave = (): boolean => {
    if (verifying) return true;
    if (!progress.leaveDownload()) {
      leftAfterCancel = true;
      return false;
    }
    verifying = true;
    return true;
  };
  const task = updater.download((event) => {
    if (event.kind === 'chunk') progress.downloaded(event.bytes, event.total);
    else if (!leave()) task.abort();
  });
  const stopListening = progress.onCancel(() => task.abort());
  let version: string;
  try {
    ({ version } = await task.done);
  } catch {
    if (progress.cancelAccepted() || leftAfterCancel) return { kind: 'cancelled' };
    return { kind: 'failed', message: failure(verifying ? SIGNATURE_FAILED : DOWNLOAD_FAILED) };
  } finally {
    stopListening();
  }
  // An updater that never reported the last byte still has to leave the cancellable stage here.
  if (!leave() || progress.cancelAccepted()) {
    task.abort();
    return { kind: 'cancelled' };
  }
  return { kind: 'downloaded', version };
}

async function replaceApp(plan: ApplyPlan, updater: Updater, host: ApplyHost, progress: ApplyProgress): Promise<void> {
  progress.enter('stopHost');
  await host.stop().catch((error: unknown) => {
    throw new StepFailed(reasonOf(error));
  });
  progress.enter('backup');
  try {
    snapshotDataDir(plan.dataDir, plan.updatesRoot, plan.target, plan.now);
  } catch {
    throw new StepFailed(SNAPSHOT_FAILED);
  }
  try {
    savePreviousApp(plan.bundle, plan.updatesRoot);
  } catch {
    throw new StepFailed(SAVE_APP_FAILED);
  }
  progress.enter('install');
  try {
    await updater.quitAndInstall();
  } catch {
    throw new StepFailed(INSTALL_FAILED);
  }
}

async function failAfterDownload(reason: string, plan: ApplyPlan, host: ApplyHost): Promise<string> {
  // Should the marker survive, the old version finds it at Prepared and resumes, which is the same outcome.
  try {
    clearPending(plan.updatesRoot);
  } catch {
    // kept: the Prepared marker resumes the old version
  }
  try {
    await host.start();
    return failure(reason);
  } catch (error) {
    return `${failure(reason)}${HOST_NOT_RESTARTED}${reasonOf(error)}`;
  }
}

async function installSteps(
  plan: ApplyPlan,
  updater: Updater,
  host: ApplyHost,
  progress: ApplyProgress,
): Promise<ApplyOutcome> {
  const pending: Pending = {
    target: plan.target,
    previous: plan.previous,
    data_dir: plan.dataDir,
    snapshot: snapshotPath(plan.updatesRoot, plan.target, plan.now),
    phase: 'Prepared',
    rolled_back: false,
    kept: null,
  };
  try {
    writePending(plan.updatesRoot, pending);
  } catch {
    return { kind: 'failed', message: failure(MARKER_FAILED) };
  }
  try {
    await replaceApp(plan, updater, host, progress);
  } catch (error) {
    const reason = error instanceof StepFailed ? error.message : reasonOf(error);
    return { kind: 'failed', message: await failAfterDownload(reason, plan, host) };
  }
  // The marker stays Prepared: the app quits inside quitAndInstall, and the next start decides from the version
  // it runs (ResumeOld, Confirm or Rollback), so there is no process left to write Installed. Only an Updater
  // that resolves instead of quitting reaches this line.
  progress.enter('restart');
  return { kind: 'installing' };
}

/**
 * Does not return once quitAndInstall succeeds, because the app quits; `cancelled` and `failed` leave the old
 * version running. `installing` is returned only by an Updater whose quitAndInstall resolves.
 */
export async function applyUpdate(
  plan: ApplyPlan,
  updater: Updater,
  host: ApplyHost,
  progress: ApplyProgress,
): Promise<ApplyOutcome> {
  const downloaded = await download(updater, progress);
  let outcome: ApplyOutcome;
  if (downloaded.kind !== 'downloaded') outcome = downloaded;
  // The marker names plan.target; a release published after the check must not be installed under that name.
  else if (downloaded.version !== plan.target) outcome = { kind: 'failed', message: failure(VERSION_MISMATCH) };
  else outcome = await installSteps(plan, updater, host, progress);
  if (outcome.kind === 'failed') {
    try {
      keepResult(plan.updatesRoot, { outcome: 'ApplyFailed', version: plan.target, message: outcome.message });
    } catch {
      // best effort, as in Rust: the outcome still reaches the page, and the raw fs error carries a local path
    }
  }
  return outcome;
}
