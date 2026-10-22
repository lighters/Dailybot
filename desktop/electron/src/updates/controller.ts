// The update flow on the running app: check the release feed, keep the status line, prompt, apply and report.
// Ported from refresh/prompt/report_apply_failure/show_result in the removed Tauri shell's updater.rs; windows, tray
// and dialogs sit behind the UpdateUi port.
import { hostErrorText } from '../host';
import { applyUpdate, type ApplyHost, type ApplyOutcome, type ApplyPlan, type Updater } from './apply';
import { classifyUpdaterError, shouldNotify, statusMessage, type FeedError } from './feed';
import { failureDisplay, keptLineUse, offer, promptInfo, resultLine, type KeptLine, type PromptInfo } from './policy';
import type { ApplyProgress, ApplyProgressState } from './progress';
import type { UpdateRoots } from './recover';
import { clearResultIfShown, keepResult, readFailedVersion, readResult, timestamp, type UpdateResult } from './state';

export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

const AVAILABLE_PREFIX = '更新到 ';
const FOUND_PREFIX = '发现新版本 ';
const UP_TO_DATE = '已是最新版本';
const CHECKING = '正在检查更新…';
const CHECK_TITLE = '检查更新';
const PROMPT_TITLE = '更新 Dailybot';
const RESULT_TITLE = 'Dailybot 更新';
const SKIPPED_SUFFIX = ' 上次更新失败，不再自动提示；可以用“检查更新”重试';
const TOKEN_SET = '自动更新：已设置令牌';
const FAILED_PREFIX = '更新失败：';
// Log lines carry the category and status code only: the updater's own message may hold URLs or the token.
const CHECK_FAILED_LOG = 'update check failed: ';
const SCHEDULED_CHECK_FAILED_LOG = 'scheduled update check stopped with an unexpected error';

export interface AvailableUpdate {
  version: string;
  notes: string | null;
}

export interface UpdateFeed {
  /** Resolves to null when the running version is the latest. */
  check(token: string): Promise<AvailableUpdate | null>;
}

export interface UpdateUi {
  setStatus(text: string, actionable: boolean): void;
  notify(text: string): void;
  ask(info: PromptInfo): Promise<boolean>;
  info(title: string, text: string): void;
  error(title: string, text: string): Promise<void>;
  /** Brings the open update prompt to the front. */
  focusPrompt(): void;
  showProgress(): void;
  progressVisible(): boolean;
}

export interface ControllerDeps {
  feed: UpdateFeed;
  updater: Updater;
  host: ApplyHost;
  ui: UpdateUi;
  progress: ApplyProgress;
  roots: UpdateRoots;
  current: string;
  loadToken(): string | null;
  activeTasks(): Promise<number | null>;
  dataDir(): Promise<string>;
  now(): Date;
  log(line: string): void;
}

type CheckResult =
  | { kind: 'available'; update: AvailableUpdate }
  | { kind: 'upToDate' }
  | { kind: 'failed'; error: FeedError };

/** Per-run update state: what was found, what was already notified, and whether the user said "later". */
export class UpdateController {
  private available: AvailableUpdate | null = null;
  private lastError: FeedError | null = null;
  private notifiedVersion: string | null = null;
  private dismissed = false;
  private prompting = false;
  private scheduled = false;
  /** The last result's tray line, kept through automatic checks that find nothing new. */
  private keptLine: KeptLine | null = null;
  private showingResult = false;
  /** Download chunks arrive many times a second; the status line is only written when its text changes. */
  private progressText: string | null = null;

  constructor(private readonly deps: ControllerDeps) {}

  /** Checks once now and then every UPDATE_CHECK_INTERVAL_MS after each check ends; later calls do nothing. */
  schedule(setTimer: (fn: () => void, ms: number) => void): void {
    if (this.scheduled) return;
    this.scheduled = true;
    const run = (): void => {
      this.refresh(false)
        .catch(() => this.deps.log(SCHEDULED_CHECK_FAILED_LOG))
        .finally(() => setTimer(run, UPDATE_CHECK_INTERVAL_MS));
    };
    run();
  }

  /** `manual` is the tray's "检查更新": it also answers when there is nothing new, and prompts even after "稍后". */
  async refresh(manual: boolean): Promise<void> {
    // A check during an install could replace the release it downloads; "检查更新" then answers with the window.
    if (this.deps.progress.active()) {
      if (manual) this.deps.ui.showProgress();
      return;
    }
    if (manual) this.setStatus(CHECKING, false);
    const result = await this.check();
    if (result.kind === 'available') await this.found(result.update, manual);
    else if (result.kind === 'upToDate') this.upToDate(manual);
    else this.checkFailed(result.error, manual);
  }

  /** The tray's "更新到 <版本>" entry; while an update runs the same line reopens its progress window. */
  async openPrompt(): Promise<void> {
    if (this.deps.progress.active()) {
      this.deps.ui.showProgress();
      return;
    }
    await this.prompt();
  }

  /** The progress page's cancel button. */
  cancel(): boolean {
    return this.deps.progress.cancel();
  }

  /** The ApplyProgress change listener: mirrors a running update's stage on the status line. */
  progressChanged(state: ApplyProgressState, trayText: string): void {
    // A failed or cancelled update leaves the line to the result or the retry entry written after it.
    if (state.error !== null || state.cancelled) return;
    if (trayText === this.progressText) return;
    this.progressText = trayText;
    this.deps.ui.setStatus(trayText, true);
  }

  /**
   * Called when the app comes to the front. The result stays on disk until its dialog has been shown, so one
   * missed while the app was in the background, or closed, is shown on the next activation or launch.
   */
  async showResult(): Promise<void> {
    // While the open update window tracks an update (running or failed), it shows that update's outcome.
    if (this.windowTracksUpdate() || this.showingResult) return;
    this.showingResult = true;
    try {
      const result = readResult(this.deps.roots.updatesRoot);
      if (result === null) return;
      if (result.outcome === 'Updated') this.deps.ui.info(RESULT_TITLE, result.message);
      else await this.deps.ui.error(RESULT_TITLE, result.message);
      this.clearResultBestEffort(result);
    } finally {
      this.showingResult = false;
    }
  }

  /**
   * Puts the waiting result's short line on the status line (also used at launch) and returns the result.
   * Restored at launch nothing is available yet; the entry becomes clickable once a check finds the version.
   */
  showResultLine(): UpdateResult | null {
    const result = readResult(this.deps.roots.updatesRoot);
    if (result === null) return null;
    const { text, retry } = resultLine(result);
    const clickable = retry && this.available?.version === result.version;
    this.deps.ui.setStatus(text, clickable);
    this.keptLine = { text, retry, version: result.version };
    return result;
  }

  /** After saving or clearing the token the line only states the token, so it must not stay clickable. */
  refreshTokenStatus(): void {
    this.keptLine = null;
    const text = this.deps.loadToken() === null ? statusMessage('noToken') : TOKEN_SET;
    this.deps.ui.setStatus(text, false);
  }

  private async check(): Promise<CheckResult> {
    const token = this.deps.loadToken();
    if (token === null) return { kind: 'failed', error: 'noToken' };
    try {
      const update = await this.deps.feed.check(token);
      return update === null ? { kind: 'upToDate' } : { kind: 'available', update };
    } catch (error) {
      const { category, status } = classifyUpdaterError(error);
      this.deps.log(`${CHECK_FAILED_LOG}${category}${status === null ? '' : ` (HTTP ${status})`}`);
      return { kind: 'failed', error: category };
    }
  }

  private async found(update: AvailableUpdate, manual: boolean): Promise<void> {
    const { version } = update;
    const skip = offer(version, readFailedVersion(this.deps.roots.updatesRoot), manual) === 'skip';
    const backsRetry = this.showKeptLine({ version, skipped: skip }, manual, false);
    if (backsRetry !== null) {
      this.available = backsRetry ? update : null;
      return;
    }
    if (skip) {
      // A retry the user already asked for this run keeps its "更新到" entry; only the prompt is skipped.
      if (this.available?.version !== version) {
        this.available = null;
        this.lastError = null;
        this.setStatus(`${version}${SKIPPED_SUFFIX}`, false);
      }
      return;
    }
    this.available = update;
    this.lastError = null;
    this.setStatus(`${AVAILABLE_PREFIX}${version}`, true);
    if (this.notifiedVersion !== version) this.deps.ui.notify(`${FOUND_PREFIX}${version}`);
    this.notifiedVersion = version;
    if (manual || !this.dismissed) await this.prompt();
  }

  private upToDate(manual: boolean): void {
    this.available = null;
    this.lastError = null;
    if (this.showKeptLine(null, manual, false) === null) this.setStatus(UP_TO_DATE, false);
    if (manual) this.deps.ui.info(CHECK_TITLE, UP_TO_DATE);
  }

  private checkFailed(error: FeedError, manual: boolean): void {
    const message = statusMessage(error);
    const tokenProblem = error === 'noToken' || error === 'unauthorized';
    // A failed re-check does not hide an update that was already found this run.
    if (this.available !== null) this.setStatus(`${AVAILABLE_PREFIX}${this.available.version}`, true);
    else if (this.showKeptLine(null, manual, tokenProblem) === null) this.setStatus(message, false);
    const previous = this.lastError;
    this.lastError = error;
    // A missing token is shown on the status line only; it is the normal state until the user sets one.
    if (error !== 'noToken' && shouldNotify(previous, error)) this.deps.ui.notify(message);
    if (manual) this.deps.ui.info(CHECK_TITLE, message);
  }

  /** A check that was already running when an update began must not overwrite the line that shows its progress. */
  private setStatus(text: string, actionable: boolean): void {
    if (!this.deps.progress.active()) this.deps.ui.setStatus(text, actionable);
  }

  /**
   * Shows the kept result line instead of the check's own status when keptLineUse says so; returns whether the
   * found update must stay available to back the line's retry entry, or null when nothing was shown.
   */
  private showKeptLine(
    found: { version: string; skipped: boolean } | null,
    manual: boolean,
    tokenProblem: boolean,
  ): boolean | null {
    const line = this.keptLine;
    if (line === null) return null;
    const use = keptLineUse(line, found, manual, tokenProblem);
    if (use.kind === 'drop') {
      this.keptLine = null;
      return null;
    }
    this.setStatus(line.text, line.retry && use.backsRetry);
    return use.backsRetry;
  }

  private async prompt(): Promise<void> {
    const update = this.available;
    if (update === null) return;
    if (this.prompting) {
      // A window, unlike an app-modal dialog, can sit behind others: bring it back instead of doing nothing.
      this.deps.ui.focusPrompt();
      return;
    }
    this.prompting = true;
    try {
      const failedBefore = readFailedVersion(this.deps.roots.updatesRoot) === update.version;
      const active = await this.deps.activeTasks();
      const info = promptInfo(update.version, this.deps.current, update.notes, active, failedBefore);
      if (await this.deps.ui.ask(info)) await this.accept(update);
      else this.dismissed = true;
    } finally {
      this.prompting = false;
    }
  }

  private async accept(update: AvailableUpdate): Promise<void> {
    const label = `${AVAILABLE_PREFIX}${update.version}`;
    this.progressText = null;
    this.deps.progress.begin(update.version);
    this.deps.ui.showProgress();
    const outcome = await this.apply(update);
    if (outcome.kind === 'cancelled') {
      this.deps.progress.markCancelled();
      this.deps.ui.setStatus(label, true);
    } else if (outcome.kind === 'failed') {
      await this.reportApplyFailure(label, outcome.message);
    }
  }

  /** An accepted update that installs does not return here: the app quits inside quitAndInstall. */
  private async apply(update: AvailableUpdate): Promise<ApplyOutcome> {
    const { roots } = this.deps;
    let dataDir: string;
    try {
      dataDir = await this.deps.dataDir();
    } catch (error) {
      // Failures before applyUpdate are recorded here, so every failed apply leaves a result to show.
      const message = `${FAILED_PREFIX}${hostErrorText(error)}`;
      try {
        keepResult(roots.updatesRoot, { outcome: 'ApplyFailed', version: update.version, message });
      } catch {
        // best effort, as in Rust: the error dialog below does not depend on the record
      }
      return { kind: 'failed', message };
    }
    const plan: ApplyPlan = {
      target: update.version,
      previous: this.deps.current,
      dataDir,
      bundle: roots.bundle,
      updatesRoot: roots.updatesRoot,
      now: timestamp(this.deps.now()),
    };
    return applyUpdate(plan, this.deps.updater, this.deps.host, this.deps.progress);
  }

  private async reportApplyFailure(label: string, error: string): Promise<void> {
    const { ui } = this.deps;
    this.deps.progress.failed(error);
    const recorded = this.showResultLine();
    ui.notify(error);
    const display = failureDisplay(ui.progressVisible(), recorded !== null);
    if (display === 'window') {
      // Without a record no result line replaced the progress text on the status line.
      if (recorded === null) ui.setStatus(label, true);
      else this.clearResultBestEffort(recorded);
    } else if (display === 'resultDialog') {
      await this.showResult();
    } else {
      // The record could not be written, so the dialog must not depend on it.
      ui.setStatus(label, true);
      await ui.error(PROMPT_TITLE, error);
    }
  }

  private windowTracksUpdate(): boolean {
    const state = this.deps.progress.snapshot();
    return this.deps.ui.progressVisible() && state !== null && !state.cancelled;
  }

  private clearResultBestEffort(shown: UpdateResult): void {
    try {
      clearResultIfShown(this.deps.roots.updatesRoot, shown);
    } catch {
      // ignored as in Rust: a result left on disk is only shown once more on the next activation
    }
  }
}
