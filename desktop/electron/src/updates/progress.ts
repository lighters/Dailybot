// Progress of an update the user accepted: the stage, download counters and whether it may still be cancelled.
// Cancelling is only possible while downloading: once the host is stopped, stopping half way would leave
// service, app and data out of step.

export type Stage = 'prepare' | 'download' | 'verify' | 'stopHost' | 'backup' | 'install' | 'restart';

/** Serialized for the update page as-is. */
export interface ApplyProgressState {
  version: string;
  stage: Stage;
  received: number;
  total: number | null;
  cancellable: boolean;
  error: string | null;
  cancelled: boolean;
}

const BYTES_PER_MB = 1_048_576;
const PERCENT = 100;
const STATUS_PREFIX = '正在更新：';
const DOWNLOAD_LABEL = '下载';

const STAGE_LABELS: Record<Exclude<Stage, 'download'>, string> = {
  prepare: '准备',
  verify: '校验签名',
  stopHost: '停止后台服务',
  backup: '备份数据',
  install: '安装新版本',
  restart: '重新启动',
};

export function menuStatusText(state: ApplyProgressState): string {
  if (state.stage !== 'download') return `${STATUS_PREFIX}${STAGE_LABELS[state.stage]}`;
  const amount =
    state.total === null
      ? `${(state.received / BYTES_PER_MB).toFixed(1)} MB`
      : `${Math.min(PERCENT, Math.floor((state.received * PERCENT) / state.total))}%`;
  return `${STATUS_PREFIX}${DOWNLOAD_LABEL} ${amount}`;
}

/**
 * The main process is single threaded and `cancel` and `leaveDownload` are synchronous, so reading and writing
 * the one state object here is the lock: a cancel is either seen by `leaveDownload` or refused, never accepted
 * and lost. Do not put an await between the check and the set in either of them.
 */
export class ApplyProgress {
  private state: ApplyProgressState | null = null;
  private cancelRequested = false;
  private cancelListener: (() => void) | null = null;

  constructor(private readonly onChange: (state: ApplyProgressState, statusText: string) => void) {}

  begin(version: string): void {
    this.cancelRequested = false;
    this.state = {
      version,
      stage: 'prepare',
      received: 0,
      total: null,
      cancellable: false,
      error: null,
      cancelled: false,
    };
    this.publish();
  }

  enter(stage: Stage): void {
    if (this.state === null) return;
    this.state = { ...this.state, stage, cancellable: stage === 'download' };
    this.publish();
  }

  downloaded(chunk: number, total: number | null): void {
    if (this.state === null) return;
    const known = total !== null && total > 0 ? total : null;
    this.state = { ...this.state, received: this.state.received + chunk, total: known };
    this.publish();
  }

  /** The page's cancel button; accepted only in the download stage while the update is still running. */
  cancel(): boolean {
    const accepted = this.state !== null && this.state.cancellable && this.active();
    if (!accepted) return false;
    this.cancelRequested = true;
    this.cancelListener?.();
    return true;
  }

  /** Called when the last byte arrived: ends the cancellable part, or returns false when a cancel was accepted first. */
  leaveDownload(): boolean {
    if (this.state === null) return true;
    if (this.cancelRequested) return false;
    this.enter('verify');
    return true;
  }

  /** Whether a cancel was accepted since `begin`. */
  cancelAccepted(): boolean {
    return this.cancelRequested;
  }

  /** Runs `listener` when a cancel is accepted; returns the function that stops listening. */
  onCancel(listener: () => void): () => void {
    this.cancelListener = listener;
    return () => {
      if (this.cancelListener === listener) this.cancelListener = null;
    };
  }

  failed(error: string): void {
    if (this.state === null) return;
    this.state = { ...this.state, error };
    this.publish();
  }

  markCancelled(): void {
    if (this.state === null) return;
    this.state = { ...this.state, cancelled: true };
    this.publish();
  }

  /** While an update is running, the menu reopens its progress window. */
  active(): boolean {
    return this.state !== null && this.state.error === null && !this.state.cancelled;
  }

  snapshot(): ApplyProgressState | null {
    return this.state === null ? null : { ...this.state };
  }

  private publish(): void {
    if (this.state !== null) this.onChange({ ...this.state }, menuStatusText(this.state));
  }
}
