//! The update flow: check the private release feed, prompt, install behind a data snapshot, and on the next
//! start confirm the new version or roll back. The step order lives in `run_apply` and `recover`, which only
//! see the `Host` / `Package` seams and plain directories, so tests drive them without the live service.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use reqwest::header::{HeaderValue, ACCEPT, AUTHORIZATION};
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::{Error as UpdaterError, Update, Updater, UpdaterExt};
use time::OffsetDateTime;

use crate::feed::{latest_manifest_url, should_notify, status_message, FeedError};
use crate::host::{decide_startup, probe_own_health, wait_healthy, HealthSummary, HostCli, StartupDecision};
use crate::progress::{self, AppProgress, ProgressSink, Stage};
use crate::startup::{log_dir, payload_root};
use crate::update_state::{
    clear_failed_version, clear_pending, clear_result_if_shown, failed_version, marker_path, on_startup,
    prune_snapshots, read_pending, read_result, record_failed_version, restore_data_dir, restore_previous_app,
    save_previous_app, snapshot_data_dir, snapshot_path, write_pending, write_result, Outcome, Pending, Phase,
    StartupAction, UpdateResult, UPDATE_SNAPSHOT_KEEP,
};
use crate::{token, tray, update_prompt};

const UPDATE_CHECK_INTERVAL_MS: u64 = 6 * 60 * 60 * 1000;
const UPDATE_CONFIRM_TIMEOUT_MS: u64 = 60_000;
const UPDATES_DIR: &str = "Library/Application Support/Dailybot Updates";
const APP_EXTENSION: &str = "app";
const PREVIOUS_APP: &str = "previous-app/Dailybot.app";
const OPEN_COMMAND: &str = "/usr/bin/open";
const OPEN_NEW_INSTANCE: &str = "-n";
const OCTET_STREAM: &str = "application/octet-stream";
const BEARER_PREFIX: &str = "Bearer ";
const PARAGRAPH: &str = "\n\n";

const FAILED_PREFIX: &str = "更新失败：";
const DOWNLOAD_FAILED: &str = "下载更新失败";
const SIGNATURE_FAILED: &str = "更新包签名校验未通过";
/// How often a running download checks for a cancel.
const CANCEL_POLL_MS: u64 = 100;
const CONFIRMING_PREFIX: &str = "正在确认新版本…（最多 ";
const CONFIRMING_SUFFIX: &str = " 秒）";
const MS_PER_SECOND: u64 = 1000;
const ROLLING_BACK: &str = "更新失败，正在回退…";
const MARKER_FAILED: &str = "无法写入更新记录";
const SNAPSHOT_FAILED: &str = "无法备份数据目录";
const SAVE_APP_FAILED: &str = "无法保存当前版本的应用";
const HOST_NOT_RESTARTED: &str = "。后台服务没有重新启动：";
const UPDATED_PREFIX: &str = "已更新到 ";
const RESUMED_PREFIX: &str = "上次更新没有完成，继续使用 ";
const MARKER_UNREADABLE: &str = "更新记录无法读取，已按未更新处理：";
const ROLLED_BACK_PREFIX: &str = "更新失败，已回退到 ";
const KEPT_PREFIX: &str = "。出错时的数据保留在：";
const LOGS_PREFIX: &str = "。日志：";
const INCOMPLETE_PREFIX: &str = "回退未完成。数据快照：";
const MANUAL_PREFIX: &str = "。手动恢复：退出 Dailybot，用 ";
const MANUAL_MIDDLE: &str = " 替换当前应用，把数据快照复制回 ";
const MANUAL_SUFFIX: &str = "，再重新打开 Dailybot";
const NOTIFY_TITLE: &str = "Dailybot";
const AVAILABLE_PREFIX: &str = "更新到 ";
const FOUND_PREFIX: &str = "发现新版本 ";
const UP_TO_DATE: &str = "已是最新版本";
const CHECKING: &str = "正在检查更新…";
const CHECK_TITLE: &str = "检查更新";
const PROMPT_TITLE: &str = "更新 Dailybot";
const PROMPT_ACCEPT: &str = "立即更新";
const PROMPT_LATER: &str = "稍后";
const NOT_IN_BUNDLE: &str = "只有从“应用程序”打开的 Dailybot 才能更新";
const HOME_MISSING: &str = "找不到用户目录";
const STOP_INCOMPLETE: &str = "后台服务没有停止";
const NOT_OURS: &str = "后台服务没有由本应用托管";
const INSTALL_FAILED: &str = "无法替换应用";
const RELAUNCH_FAILED: &str = "已回退到上一版本，请手动重新打开 Dailybot";
const PROMPT_VERSION_PREFIX: &str = "Dailybot ";
const PROMPT_VERSION_SUFFIX: &str = " 已发布，可以立即更新。";
const ACTIVE_PREFIX: &str = "正在运行的 ";
const ACTIVE_SUFFIX: &str = " 个任务会在重启后从原处继续。";
const RESULT_TITLE: &str = "Dailybot 更新";
const UPDATED_LINE_PREFIX: &str = "已更新到 ";
const FAILED_LINE_PREFIX: &str = "更新到 ";
const ROLLED_BACK_LINE_SUFFIX: &str = " 失败，已回退";
const APPLY_FAILED_LINE_SUFFIX: &str = " 失败，点此重试";
const INCOMPLETE_LINE: &str = "回退未完成，见 Dailybot 窗口";
const PREVIOUSLY_FAILED: &str = "这个版本上次更新失败并已回退。可以再试一次；如果仍然失败，会再次回退到当前版本。";
const SKIPPED_SUFFIX: &str = " 上次更新失败，不再自动提示；可以用“检查更新”重试";

/// The service CLI and health probe, as the update steps need them.
trait Host {
    /// Returns once the host has exited, or fails if it is still running.
    fn stop(&self) -> Result<(), String>;
    fn start(&self) -> Result<(), String>;
    /// Installs or starts the service so it runs this app's payload; returns its port and install instance.
    fn bring_up(&self) -> Result<(u16, Option<String>), String>;
    /// Another install's host on the port counts as no answer.
    fn wait_healthy(&self, port: u16, instance: Option<&str>, timeout: Duration) -> Option<HealthSummary>;
}

/// The signed update package.
trait Package {
    /// Downloads and checks the signature, reporting chunks and the verify stage; a failure carries a readable
    /// Chinese reason. Returns `Cancelled` when the sink asks for it before the download finished.
    fn download(&self, progress: &dyn ProgressSink) -> Result<Vec<u8>, ApplyError>;
    fn install(&self, bytes: &[u8]) -> Result<(), String>;
}

#[derive(Debug, PartialEq, Eq)]
pub enum ApplyError {
    /// Stopped during the download: nothing on disk or in the service changed.
    Cancelled,
    Failed(String),
}

/// What the startup page says while the startup flow confirms or undoes an update.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecoveryNotice {
    Confirming,
    RollingBack,
}

impl RecoveryNotice {
    pub fn message(self) -> String {
        match self {
            RecoveryNotice::Confirming => format!(
                "{CONFIRMING_PREFIX}{}{CONFIRMING_SUFFIX}",
                UPDATE_CONFIRM_TIMEOUT_MS / MS_PER_SECOND
            ),
            RecoveryNotice::RollingBack => ROLLING_BACK.to_string(),
        }
    }
}

/// Where a failed apply is shown, so the user sees it once.
#[derive(Debug, PartialEq, Eq)]
enum FailureDisplay {
    /// The open update window shows it; the record is cleared as seen.
    Window,
    /// The recorded result's dialog, now or when the app next comes to the front.
    ResultDialog,
    /// Nothing was recorded, so a plain error dialog.
    ErrorDialog,
}

fn failure_display(window_visible: bool, recorded: bool) -> FailureDisplay {
    match (window_visible, recorded) {
        (true, _) => FailureDisplay::Window,
        (false, true) => FailureDisplay::ResultDialog,
        (false, false) => FailureDisplay::ErrorDialog,
    }
}

struct Roots {
    updates: PathBuf,
    bundle: PathBuf,
    logs: PathBuf,
}

struct Plan {
    target: String,
    previous: String,
    data_dir: PathBuf,
    /// Filesystem-safe, sortable timestamp used in snapshot and kept-data names.
    now: String,
}

/// What a found update leads to, given the version whose update was last rolled back.
#[derive(Debug, PartialEq, Eq)]
enum Offer {
    Prompt,
    /// Only a deliberate "检查更新" offers a version that already failed, and the prompt says so.
    Retry,
    /// Automatic checks stay quiet about it, so a broken release cannot loop the user through rollbacks.
    Skip,
}

fn offer(version: &str, failed: Option<&str>, manual: bool) -> Offer {
    match (failed == Some(version), manual) {
        (false, _) => Offer::Prompt,
        (true, true) => Offer::Retry,
        (true, false) => Offer::Skip,
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Recovery {
    /// Carry on with the normal startup, telling the user the message if there is one.
    Continue(Option<String>),
    /// The previous app is back in place: launch it and quit this one.
    Relaunch,
    /// Do not start the host; show the message instead.
    Halt(String),
}

fn failed(reason: &str) -> String {
    format!("{FAILED_PREFIX}{reason}")
}

/// Best effort: losing the record only loses the dialog; the notification and tray line still carry it.
fn keep_result(updates_root: &Path, outcome: Outcome, version: &str, message: &str) {
    let result = UpdateResult {
        outcome,
        version: version.to_string(),
        message: message.to_string(),
    };
    let _ = write_result(updates_root, &result);
}

/// The tray's short form of a result, and whether clicking it reopens the update prompt.
fn result_line(result: &UpdateResult) -> (String, bool) {
    let version = &result.version;
    match result.outcome {
        Outcome::Updated => (format!("{UPDATED_LINE_PREFIX}{version}"), false),
        Outcome::RolledBack => (format!("{FAILED_LINE_PREFIX}{version}{ROLLED_BACK_LINE_SUFFIX}"), false),
        Outcome::RollbackIncomplete => (INCOMPLETE_LINE.to_string(), false),
        Outcome::ApplyFailed => (format!("{FAILED_LINE_PREFIX}{version}{APPLY_FAILED_LINE_SUFFIX}"), true),
    }
}

/// A result's tray line, kept through automatic checks that find nothing new.
#[derive(Debug, Clone, PartialEq, Eq)]
struct KeptLine {
    text: String,
    /// The line offers "点此重试"; it is only clickable while `available` holds `version`.
    retry: bool,
    version: String,
}

#[derive(Debug, PartialEq, Eq)]
enum KeptLineUse {
    /// Show the kept line. With `backs_retry` the update just found is kept so its retry entry works.
    Show { backs_retry: bool },
    /// Drop the line; the check shows its own status.
    Drop,
}

/// The first automatic check runs seconds after start; it must not wipe the result line before anyone looks.
/// A manual check, a newly offered update and a token problem (which the user must act on) replace it.
/// `found` is the update the check found and whether its version is skipped as failed before.
fn kept_line_use(kept: &KeptLine, found: Option<(&str, bool)>, manual: bool, token_problem: bool) -> KeptLineUse {
    if manual || token_problem {
        return KeptLineUse::Drop;
    }
    match found {
        None => KeptLineUse::Show { backs_retry: false },
        Some((_, false)) => KeptLineUse::Drop,
        Some((version, true)) => KeptLineUse::Show {
            backs_retry: kept.retry && kept.version == version,
        },
    }
}

fn run_apply(
    host: &impl Host,
    package: &impl Package,
    roots: &Roots,
    plan: &Plan,
    progress: &dyn ProgressSink,
) -> Result<(), ApplyError> {
    let applied = apply_steps(host, package, roots, plan, progress);
    if let Err(ApplyError::Failed(message)) = &applied {
        keep_result(&roots.updates, Outcome::ApplyFailed, &plan.target, message);
    }
    applied
}

fn apply_steps(
    host: &impl Host,
    package: &impl Package,
    roots: &Roots,
    plan: &Plan,
    progress: &dyn ProgressSink,
) -> Result<(), ApplyError> {
    progress.stage(Stage::Download);
    let bytes = match package.download(progress) {
        Ok(bytes) => bytes,
        Err(ApplyError::Failed(reason)) => return Err(ApplyError::Failed(failed(&reason))),
        Err(cancelled) => return Err(cancelled),
    };
    let mut pending = Pending {
        target: plan.target.clone(),
        previous: plan.previous.clone(),
        data_dir: plan.data_dir.clone(),
        snapshot: snapshot_path(&roots.updates, &plan.target, &plan.now),
        phase: Phase::Prepared,
        rolled_back: false,
        kept: None,
    };
    write_pending(&roots.updates, &pending).map_err(|_| ApplyError::Failed(failed(MARKER_FAILED)))?;
    if let Err(reason) = replace_app(host, package, roots, plan, &bytes, progress) {
        // Should the marker survive, the old version finds it at Prepared and resumes, which is the same outcome.
        let _ = clear_pending(&roots.updates);
        return Err(ApplyError::Failed(match host.start() {
            Ok(()) => failed(&reason),
            Err(error) => format!("{}{HOST_NOT_RESTARTED}{error}", failed(&reason)),
        }));
    }
    pending.phase = Phase::Installed;
    // A marker left at Prepared still confirms, because the next start already runs the target version.
    let _ = write_pending(&roots.updates, &pending);
    progress.stage(Stage::Restart);
    Ok(())
}

fn replace_app(
    host: &impl Host,
    package: &impl Package,
    roots: &Roots,
    plan: &Plan,
    bytes: &[u8],
    progress: &dyn ProgressSink,
) -> Result<(), String> {
    progress.stage(Stage::StopHost);
    host.stop()?;
    progress.stage(Stage::Backup);
    snapshot_data_dir(&plan.data_dir, &roots.updates, &plan.target, &plan.now).map_err(|_| SNAPSHOT_FAILED)?;
    save_previous_app(&roots.bundle, &roots.updates).map_err(|_| SAVE_APP_FAILED)?;
    progress.stage(Stage::Install);
    package.install(bytes)
}

fn recover(host: &impl Host, roots: &Roots, running: &str, now: &str, notice: &dyn Fn(RecoveryNotice)) -> Recovery {
    let pending = match read_pending(&roots.updates) {
        Ok(pending) => pending,
        Err(_) => {
            let marker = marker_path(&roots.updates);
            return Recovery::Continue(Some(format!("{MARKER_UNREADABLE}{}", marker.display())));
        }
    };
    match on_startup(pending, running) {
        StartupAction::None => Recovery::Continue(None),
        StartupAction::ResumeOld(pending) => {
            // The host was at most stopped; the normal startup brings it back.
            let _ = clear_pending(&roots.updates);
            Recovery::Continue(Some(format!("{RESUMED_PREFIX}{}", pending.previous)))
        }
        StartupAction::Confirm(pending) => confirm(host, roots, pending, now, notice),
        StartupAction::Rollback(pending) => roll_back(host, roots, pending, now, notice),
        StartupAction::RolledBack(pending) => {
            // Pruning keeps whatever snapshot a marker that could not be cleared still names.
            let _ = clear_pending(&roots.updates);
            prune_snapshots(&roots.updates, UPDATE_SNAPSHOT_KEEP);
            let message = rolled_back_message(&pending, roots);
            keep_result(&roots.updates, Outcome::RolledBack, &pending.target, &message);
            Recovery::Continue(Some(message))
        }
        StartupAction::RollbackIncomplete(pending) => Recovery::Halt(incomplete_message(&pending, roots)),
    }
}

fn confirm(host: &impl Host, roots: &Roots, pending: Pending, now: &str, notice: &dyn Fn(RecoveryNotice)) -> Recovery {
    notice(RecoveryNotice::Confirming);
    let timeout = Duration::from_millis(UPDATE_CONFIRM_TIMEOUT_MS);
    let health = host
        .bring_up()
        .ok()
        .and_then(|(port, instance)| host.wait_healthy(port, instance.as_deref(), timeout));
    if !health.is_some_and(|health| health.ok && health.version == pending.target) {
        return roll_back(host, roots, pending, now, notice);
    }
    if failed_version(&roots.updates).as_deref() == Some(pending.target.as_str()) {
        let _ = clear_failed_version(&roots.updates);
    }
    let _ = clear_pending(&roots.updates);
    prune_snapshots(&roots.updates, UPDATE_SNAPSHOT_KEEP);
    let message = format!("{UPDATED_PREFIX}{}", pending.target);
    keep_result(&roots.updates, Outcome::Updated, &pending.target, &message);
    Recovery::Continue(Some(message))
}

/// Kept only here, where the rollback fails: every later start halts again and the window already says so.
fn roll_back(
    host: &impl Host,
    roots: &Roots,
    pending: Pending,
    now: &str,
    notice: &dyn Fn(RecoveryNotice),
) -> Recovery {
    notice(RecoveryNotice::RollingBack);
    let target = pending.target.clone();
    let recovery = roll_back_steps(host, roots, pending, now);
    if let Recovery::Halt(message) = &recovery {
        keep_result(&roots.updates, Outcome::RollbackIncomplete, &target, message);
    }
    recovery
}

/// `rolled_back` reaches the disk before anything is touched, so a rollback that fails or is killed part way
/// always lands in `RollbackIncomplete` on the next start, never in a second confirm on half-restored data.
fn roll_back_steps(host: &impl Host, roots: &Roots, mut pending: Pending, now: &str) -> Recovery {
    // Best effort: without the record the old app offers this version again, which is the behaviour before it.
    let _ = record_failed_version(&roots.updates, &pending.target);
    pending.rolled_back = true;
    if write_pending(&roots.updates, &pending).is_err() {
        return Recovery::Halt(incomplete_message(&pending, roots));
    }
    let restored = host
        .stop()
        .ok()
        .map(|()| restore_data_dir(&pending.data_dir, &pending.snapshot, &roots.updates, now));
    let data_back = match restored {
        Some(Ok(kept)) => {
            pending.kept = kept;
            true
        }
        Some(Err(error)) => {
            pending.kept = error.kept;
            false
        }
        None => false,
    };
    // Written again to record where the failed version's data was moved.
    let recorded = write_pending(&roots.updates, &pending).is_ok();
    if data_back && recorded && restore_previous_app(&roots.updates, &roots.bundle, now).is_ok() {
        Recovery::Relaunch
    } else {
        Recovery::Halt(incomplete_message(&pending, roots))
    }
}

fn kept_part(pending: &Pending) -> String {
    pending
        .kept
        .as_ref()
        .map(|kept| format!("{KEPT_PREFIX}{}", kept.display()))
        .unwrap_or_default()
}

fn rolled_back_message(pending: &Pending, roots: &Roots) -> String {
    format!(
        "{ROLLED_BACK_PREFIX}{}{}{LOGS_PREFIX}{}",
        pending.previous,
        kept_part(pending),
        roots.logs.display()
    )
}

fn incomplete_message(pending: &Pending, roots: &Roots) -> String {
    format!(
        "{INCOMPLETE_PREFIX}{}{}{LOGS_PREFIX}{}{MANUAL_PREFIX}{}{MANUAL_MIDDLE}{}{MANUAL_SUFFIX}",
        pending.snapshot.display(),
        kept_part(pending),
        roots.logs.display(),
        roots.updates.join(PREVIOUS_APP).display(),
        pending.data_dir.display()
    )
}

fn app_bundle(executable: &Path) -> Option<PathBuf> {
    executable
        .ancestors()
        .find(|path| path.extension().is_some_and(|extension| extension == APP_EXTENSION))
        .map(Path::to_path_buf)
}

fn classify_updater_error(error: &UpdaterError) -> FeedError {
    match error {
        UpdaterError::Serialization(_)
        | UpdaterError::Semver(_)
        | UpdaterError::UrlParse(_)
        | UpdaterError::TargetNotFound(_)
        | UpdaterError::TargetsNotFound(_) => FeedError::BadManifest,
        // A non-2xx manifest download is reported as "no release found" and is a connection-level failure here.
        _ => FeedError::Network,
    }
}

fn prompt_message(version: &str, notes: Option<&str>, active_tasks: Option<u64>, failed_before: bool) -> String {
    let mut message = format!("{PROMPT_VERSION_PREFIX}{version}{PROMPT_VERSION_SUFFIX}");
    if failed_before {
        message.push_str(PARAGRAPH);
        message.push_str(PREVIOUSLY_FAILED);
    }
    if let Some(notes) = notes.filter(|notes| !notes.trim().is_empty()) {
        message.push_str(PARAGRAPH);
        message.push_str(notes.trim());
    }
    // An old host reports no count; zero from it is not a promise, so only a positive count is mentioned.
    if let Some(count) = active_tasks.filter(|count| *count > 0) {
        message.push_str(PARAGRAPH);
        message.push_str(&format!("{ACTIVE_PREFIX}{count}{ACTIVE_SUFFIX}"));
    }
    message
}

pub enum CheckResult {
    Available(Box<Update>),
    UpToDate,
    Failed(FeedError),
}

/// Per-run update state: what was found, what was already notified, and whether the user said "later".
#[derive(Default)]
pub struct Updates {
    available: Mutex<Option<Update>>,
    last_error: Mutex<Option<FeedError>>,
    notified_version: Mutex<Option<String>>,
    dismissed: AtomicBool,
    prompting: AtomicBool,
    scheduled: AtomicBool,
    /// The last result's tray line, kept through automatic checks that find nothing new.
    result_line: Mutex<Option<KeptLine>>,
    showing_result: AtomicBool,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct CliHost {
    cli: HostCli,
    payload_root: PathBuf,
}

impl Host for CliHost {
    fn stop(&self) -> Result<(), String> {
        let status = self.cli.stop().map_err(|error| error.to_string())?;
        if status.running {
            return Err(STOP_INCOMPLETE.to_string());
        }
        Ok(())
    }

    fn start(&self) -> Result<(), String> {
        self.cli.start().map(|_| ()).map_err(|error| error.to_string())
    }

    fn bring_up(&self) -> Result<(u16, Option<String>), String> {
        let status = self.cli.status().map_err(|error| error.to_string())?;
        let serving = match decide_startup(Some(&status), &self.payload_root) {
            StartupDecision::Ready => status,
            StartupDecision::Start => self.cli.start().map_err(|error| error.to_string())?,
            StartupDecision::Install { data_dir, lan } => {
                let installed = self.cli.install(data_dir.as_deref(), lan);
                installed.map_err(|error| error.to_string())?
            }
            StartupDecision::ConfirmTakeover { .. } | StartupDecision::NeedsMove => {
                return Err(NOT_OURS.to_string());
            }
        };
        Ok((serving.port, serving.instance))
    }

    fn wait_healthy(&self, port: u16, instance: Option<&str>, timeout: Duration) -> Option<HealthSummary> {
        wait_healthy(port, timeout, |port| probe_own_health(port, instance))
    }
}

struct UpdatePackage(Update);

enum DownloadEvent {
    Chunk(u64, Option<u64>),
    /// All bytes are in; the plugin now checks the signature.
    Received,
    Done(Result<Vec<u8>, ()>),
}

/// Turns the download task's events into progress, and aborts the task on a cancel. A cancel is honoured up to
/// the moment `leave_download` hands over to the signature check; after that the page refuses it.
fn watch_download(
    events: &mpsc::Receiver<DownloadEvent>,
    abort: impl FnOnce(),
    progress: &dyn ProgressSink,
    poll: Duration,
) -> Result<Vec<u8>, ApplyError> {
    let mut verifying = false;
    loop {
        if !verifying && progress.cancel_requested() {
            abort();
            return Err(ApplyError::Cancelled);
        }
        match events.recv_timeout(poll) {
            Ok(DownloadEvent::Chunk(chunk, total)) => progress.downloaded(chunk, total),
            Ok(DownloadEvent::Received) => {
                if !progress.leave_download() {
                    abort();
                    return Err(ApplyError::Cancelled);
                }
                verifying = true;
            }
            Ok(DownloadEvent::Done(Ok(bytes))) => return Ok(bytes),
            Ok(DownloadEvent::Done(Err(()))) | Err(RecvTimeoutError::Disconnected) => {
                let reason = if verifying { SIGNATURE_FAILED } else { DOWNLOAD_FAILED };
                return Err(ApplyError::Failed(reason.to_string()));
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
}

impl Package for UpdatePackage {
    /// The download runs as a task this thread can abort; the plugin's callbacks arrive over a channel.
    fn download(&self, progress: &dyn ProgressSink) -> Result<Vec<u8>, ApplyError> {
        let (sender, events) = mpsc::channel();
        let update = self.0.clone();
        let task = tauri::async_runtime::spawn(async move {
            let chunks = sender.clone();
            let received = sender.clone();
            let result = update
                .download(
                    move |chunk, total| {
                        let _ = chunks.send(DownloadEvent::Chunk(chunk as u64, total));
                    },
                    move || {
                        let _ = received.send(DownloadEvent::Received);
                    },
                )
                .await;
            let _ = sender.send(DownloadEvent::Done(result.map_err(|_| ())));
        });
        watch_download(
            &events,
            || task.abort(),
            progress,
            Duration::from_millis(CANCEL_POLL_MS),
        )
    }

    fn install(&self, bytes: &[u8]) -> Result<(), String> {
        self.0.install(bytes).map_err(|_| INSTALL_FAILED.to_string())
    }
}

fn timestamp() -> String {
    let now = OffsetDateTime::now_utc();
    format!(
        "{:04}{:02}{:02}T{:02}{:02}{:02}Z",
        now.year(),
        u8::from(now.month()),
        now.day(),
        now.hour(),
        now.minute(),
        now.second()
    )
}

/// The one place the updates directory is derived, shared with the token file.
pub fn updates_dir() -> Option<PathBuf> {
    std::env::home_dir().map(|home| home.join(UPDATES_DIR))
}

fn updates_root() -> Result<PathBuf, String> {
    updates_dir().ok_or_else(|| HOME_MISSING.to_string())
}

fn last_failed_version() -> Option<String> {
    failed_version(&updates_root().ok()?)
}

fn roots(app: &AppHandle) -> Result<Roots, String> {
    let updates = updates_root()?;
    let executable = std::env::current_exe().map_err(|_| NOT_IN_BUNDLE.to_string())?;
    let bundle = app_bundle(&executable).ok_or_else(|| NOT_IN_BUNDLE.to_string())?;
    let logs = log_dir(app).ok_or_else(|| HOME_MISSING.to_string())?;
    Ok(Roots { updates, bundle, logs })
}

fn cli_host(payload_root: &Path) -> CliHost {
    CliHost {
        cli: HostCli::bundled(payload_root),
        payload_root: payload_root.to_path_buf(),
    }
}

fn notify(app: &AppHandle, body: &str) {
    // A notification is a courtesy; the tray line and dialogs carry the same state.
    let _ = app.notification().builder().title(NOTIFY_TITLE).body(body).show();
}

/// Runs first in the startup flow. `Ok(true)`: carry on; `Ok(false)`: the previous app is launching and this
/// one quits; `Err`: stop with the message instead of starting the host. `notice` tells the startup page that
/// an update is being confirmed or rolled back.
pub fn recover_at_start(app: &AppHandle, payload_root: &Path, notice: &dyn Fn(RecoveryNotice)) -> Result<bool, String> {
    // A build that is not inside an app bundle was never installed by the updater: nothing to recover.
    let Ok(roots) = roots(app) else {
        return Ok(true);
    };
    let running = app.package_info().version.to_string();
    let recovery = recover(&cli_host(payload_root), &roots, &running, &timestamp(), notice);
    if recovery != Recovery::Relaunch {
        // Also picks up a result an earlier run never got to show.
        show_result_line(app, &roots.updates);
        show_result_if_active(app);
    }
    match recovery {
        Recovery::Continue(message) => {
            if let Some(message) = message {
                notify(app, &message);
            }
            Ok(true)
        }
        Recovery::Halt(message) => Err(message),
        Recovery::Relaunch => {
            let launched = Command::new(OPEN_COMMAND)
                .arg(OPEN_NEW_INSTANCE)
                .arg(&roots.bundle)
                .spawn();
            if launched.is_err() {
                return Err(RELAUNCH_FAILED.to_string());
            }
            app.exit(0);
            Ok(false)
        }
    }
}

fn updater_for(app: &AppHandle, token: &str, manifest_url: &str) -> Result<Updater, FeedError> {
    let endpoint = Url::parse(manifest_url).map_err(|_| FeedError::BadManifest)?;
    let mut authorization =
        HeaderValue::from_str(&format!("{BEARER_PREFIX}{token}")).map_err(|_| FeedError::Unauthorized)?;
    authorization.set_sensitive(true);
    // octet-stream makes the asset API return the file itself; the cross-host redirect drops Authorization.
    app.updater_builder()
        .endpoints(vec![endpoint])
        .and_then(|builder| builder.header(AUTHORIZATION, authorization))
        .and_then(|builder| builder.header(ACCEPT, OCTET_STREAM))
        .and_then(|builder| builder.build())
        .map_err(|error| classify_updater_error(&error))
}

pub async fn check(app: &AppHandle, manual: bool) -> CheckResult {
    let Some(token) = token::load(manual) else {
        return CheckResult::Failed(FeedError::NoToken);
    };
    let manifest_url = match latest_manifest_url(&token).await {
        Ok(url) => url,
        Err(error) => return CheckResult::Failed(error),
    };
    let updater = match updater_for(app, &token, &manifest_url) {
        Ok(updater) => updater,
        Err(error) => return CheckResult::Failed(error),
    };
    match updater.check().await {
        Ok(Some(update)) => CheckResult::Available(Box::new(update)),
        Ok(None) => CheckResult::UpToDate,
        Err(error) => CheckResult::Failed(classify_updater_error(&error)),
    }
}

fn show_result_line(app: &AppHandle, updates_root: &Path) {
    let Some(result) = read_result(updates_root) else {
        return;
    };
    let (text, retry) = result_line(&result);
    let updates = app.state::<Updates>();
    // Restored at launch nothing is available yet; the entry becomes clickable once a check finds the version.
    let clickable = retry
        && lock(&updates.available)
            .as_ref()
            .is_some_and(|update| update.version == result.version);
    tray::set_update_status(app, &text, clickable);
    *lock(&updates.result_line) = Some(KeptLine {
        text,
        retry,
        version: result.version,
    });
}

/// Saving or clearing the token changes what the status line must say.
pub fn forget_result_line(app: &AppHandle) {
    if let Some(updates) = app.try_state::<Updates>() {
        *lock(&updates.result_line) = None;
    }
}

fn any_window_focused(app: &AppHandle) -> bool {
    app.webview_windows()
        .values()
        .any(|window| window.is_focused().unwrap_or(false))
}

/// Called when the app comes to the front. The result stays on disk until its dialog has been dismissed, so one
/// missed while the app was in the background, or closed, is shown on the next activation or launch.
pub fn show_result(app: &AppHandle) {
    // While the open update window tracks an update (running or failed), it shows that update's outcome; a
    // result waiting from before then shows on a later activation. After a cancel results show normally.
    if progress::window_tracks_update(app) {
        return;
    }
    let updates = app.state::<Updates>();
    if updates.showing_result.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        if let Ok(root) = updates_root() {
            if let Some(result) = read_result(&root) {
                let kind = match result.outcome {
                    Outcome::Updated => MessageDialogKind::Info,
                    _ => MessageDialogKind::Error,
                };
                app.dialog()
                    .message(&result.message)
                    .title(RESULT_TITLE)
                    .kind(kind)
                    .blocking_show();
                clear_result_if_shown(&root, &result);
            }
        }
        app.state::<Updates>().showing_result.store(false, Ordering::SeqCst);
    });
}

fn show_result_if_active(app: &AppHandle) {
    if any_window_focused(app) {
        show_result(app);
    }
}

/// Checks keep running during an update; they must not overwrite the line that shows its progress.
fn set_status(app: &AppHandle, text: &str, actionable: bool) {
    if !progress::active(app) {
        tray::set_update_status(app, text, actionable);
    }
}

/// Shows the kept result line instead of the check's own status when `kept_line_use` says so; returns whether
/// the found update must stay in `available` to back the line's retry entry, or None when nothing was shown.
fn show_kept_line(app: &AppHandle, found: Option<(&str, bool)>, manual: bool, token_problem: bool) -> Option<bool> {
    let updates = app.state::<Updates>();
    let mut kept = lock(&updates.result_line);
    let line = kept.as_ref()?;
    match kept_line_use(line, found, manual, token_problem) {
        KeptLineUse::Drop => {
            *kept = None;
            None
        }
        KeptLineUse::Show { backs_retry } => {
            set_status(app, &line.text, line.retry && backs_retry);
            Some(backs_retry)
        }
    }
}

/// Installs the update and restarts into it; returns only when the user cancelled the download or a step
/// failed and the old version is running again.
pub fn apply(app: &AppHandle, update: Update) -> Result<(), ApplyError> {
    // Failures before run_apply are recorded here, so every failed apply leaves a result to show.
    let early = |reason: String| {
        let message = failed(&reason);
        if let Ok(root) = updates_root() {
            keep_result(&root, Outcome::ApplyFailed, &update.version, &message);
        }
        ApplyError::Failed(message)
    };
    let roots = roots(app).map_err(early)?;
    let payload_root = payload_root(app).map_err(early)?;
    let host = cli_host(&payload_root);
    let status = host.cli.status().map_err(|error| early(error.to_string()))?;
    let plan = Plan {
        target: update.version.clone(),
        previous: app.package_info().version.to_string(),
        data_dir: PathBuf::from(status.data_dir),
        now: timestamp(),
    };
    run_apply(&host, &UpdatePackage(update), &roots, &plan, &AppProgress(app.clone()))?;
    app.restart()
}

/// Checks once at start and then every `UPDATE_CHECK_INTERVAL_MS`; later calls (startup retries) do nothing.
pub fn schedule(app: &AppHandle) {
    if app.state::<Updates>().scheduled.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || loop {
        refresh(&app, false);
        thread::sleep(Duration::from_millis(UPDATE_CHECK_INTERVAL_MS));
    });
}

/// The tray's "检查更新": also answers when there is nothing new, and prompts even after "稍后".
pub fn check_now(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || refresh(&app, true));
}

/// The tray's "更新到 <版本>" entry; while an update runs the same line reopens its progress window.
pub fn open_prompt(app: &AppHandle) {
    if progress::active(app) {
        progress::show_window(app);
        return;
    }
    let app = app.clone();
    thread::spawn(move || prompt(&app));
}

fn show_info(app: &AppHandle, message: &str) {
    app.dialog().message(message).title(CHECK_TITLE).blocking_show();
}

fn refresh(app: &AppHandle, manual: bool) {
    let updates = app.state::<Updates>();
    if manual {
        set_status(app, CHECKING, false);
    }
    match tauri::async_runtime::block_on(check(app, manual)) {
        CheckResult::Available(update) => {
            let version = update.version.clone();
            let skip = offer(&version, last_failed_version().as_deref(), manual) == Offer::Skip;
            if let Some(backs_retry) = show_kept_line(app, Some((&version, skip)), manual, false) {
                *lock(&updates.available) = if backs_retry { Some(*update) } else { None };
                return;
            }
            if skip {
                // A retry the user already asked for this run keeps its "更新到" entry; only the prompt is skipped.
                let retrying = lock(&updates.available)
                    .as_ref()
                    .is_some_and(|found| found.version == version);
                if !retrying {
                    *lock(&updates.available) = None;
                    *lock(&updates.last_error) = None;
                    set_status(app, &format!("{version}{SKIPPED_SUFFIX}"), false);
                }
                return;
            }
            *lock(&updates.available) = Some(*update);
            *lock(&updates.last_error) = None;
            set_status(app, &format!("{AVAILABLE_PREFIX}{version}"), true);
            let notified = lock(&updates.notified_version).replace(version.clone());
            if notified.as_deref() != Some(version.as_str()) {
                notify(app, &format!("{FOUND_PREFIX}{version}"));
            }
            if manual || !updates.dismissed.load(Ordering::SeqCst) {
                prompt(app);
            }
        }
        CheckResult::UpToDate => {
            *lock(&updates.available) = None;
            *lock(&updates.last_error) = None;
            if show_kept_line(app, None, manual, false).is_none() {
                set_status(app, UP_TO_DATE, false);
            }
            if manual {
                show_info(app, UP_TO_DATE);
            }
        }
        CheckResult::Failed(error) => {
            let message = status_message(&error);
            let available = lock(&updates.available).as_ref().map(|update| update.version.clone());
            let token_problem = matches!(error, FeedError::NoToken | FeedError::Unauthorized);
            // A failed re-check does not hide an update that was already found this run.
            match available {
                Some(version) => set_status(app, &format!("{AVAILABLE_PREFIX}{version}"), true),
                None if show_kept_line(app, None, manual, token_problem).is_some() => {}
                None => set_status(app, message, false),
            }
            let previous = lock(&updates.last_error).replace(error.clone());
            // A missing token is shown in the tray only; it is the normal state until the user sets one.
            if error != FeedError::NoToken && should_notify(previous.as_ref(), &error) {
                notify(app, message);
            }
            if manual {
                show_info(app, message);
            }
        }
    }
}

fn active_tasks(app: &AppHandle) -> Option<u64> {
    let root = payload_root(app).ok()?;
    let status = HostCli::bundled(&root).status().ok()?;
    probe_own_health(status.port, status.instance.as_deref())?.active_tasks
}

fn report_apply_failure(app: &AppHandle, label: &str, error: &str) {
    progress::failed(app, error);
    let root = updates_root().ok();
    let recorded = root.as_ref().and_then(|root| {
        show_result_line(app, root);
        read_result(root)
    });
    notify(app, error);
    match failure_display(progress::window_visible(app), recorded.is_some()) {
        FailureDisplay::Window => match (root, recorded) {
            (Some(root), Some(result)) => clear_result_if_shown(&root, &result),
            // Without a record no result line replaced the progress text on the tray.
            _ => tray::set_update_status(app, label, true),
        },
        FailureDisplay::ResultDialog => show_result(app),
        FailureDisplay::ErrorDialog => {
            // The record could not be written, so the dialog must not depend on it.
            tray::set_update_status(app, label, true);
            app.dialog()
                .message(error)
                .title(PROMPT_TITLE)
                .kind(MessageDialogKind::Error)
                .blocking_show();
        }
    }
}

fn prompt(app: &AppHandle) {
    let updates = app.state::<Updates>();
    let Some(update) = lock(&updates.available).clone() else {
        return;
    };
    if updates.prompting.swap(true, Ordering::SeqCst) {
        // A window, unlike the old app-modal dialog, can sit behind others: bring it back instead of doing nothing.
        update_prompt::focus(app);
        return;
    }
    let failed_before = last_failed_version().as_deref() == Some(update.version.as_str());
    let active = active_tasks(app);
    let current = app.package_info().version.to_string();
    let window = update_prompt::info(&update.version, &current, update.body.as_deref(), active, failed_before);
    let accepted = update_prompt::ask(app, window).unwrap_or_else(|| {
        app.dialog()
            .message(prompt_message(&update.version, update.body.as_deref(), active, failed_before))
            .title(PROMPT_TITLE)
            .buttons(MessageDialogButtons::OkCancelCustom(
                PROMPT_ACCEPT.to_string(),
                PROMPT_LATER.to_string(),
            ))
            .blocking_show()
    });
    if accepted {
        let label = format!("{AVAILABLE_PREFIX}{}", update.version);
        progress::begin(app, &update.version);
        match apply(app, update) {
            Ok(()) => {}
            Err(ApplyError::Cancelled) => {
                progress::cancelled(app);
                tray::set_update_status(app, &label, true);
            }
            Err(ApplyError::Failed(error)) => report_apply_failure(app, &label, &error),
        }
    } else {
        updates.dismissed.store(true, Ordering::SeqCst);
    }
    updates.prompting.store(false, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::progress::{ProgressSink, Stage};
    use crate::update_state::clear_result;
    use std::cell::{Cell, RefCell};
    use std::fs;
    use tempfile::TempDir;

    const TARGET: &str = "0.20261019.2";
    const PREVIOUS: &str = "0.20261019.1";

    #[derive(Default)]
    struct Script {
        fail_stop: bool,
        fail_install: bool,
        health: Option<HealthSummary>,
        /// The user presses cancel after this many downloaded chunks.
        cancel_after_chunk: Option<usize>,
    }

    struct Fake {
        roots: Roots,
        script: Script,
        log: RefCell<Vec<String>>,
        /// The marker on disk when the host was stopped: what a crash at that moment would leave behind.
        marker_at_stop: RefCell<Option<Pending>>,
        /// Progress as the update window would see it.
        events: RefCell<Vec<String>>,
        chunks: Cell<usize>,
    }

    impl Fake {
        fn record(&self, step: &str) {
            let phase = match read_pending(&self.roots.updates).unwrap() {
                Some(pending) => format!("{:?}", pending.phase),
                None => "none".to_string(),
            };
            self.log.borrow_mut().push(format!("{step}:{phase}"));
        }

        fn steps(&self) -> Vec<String> {
            self.log.borrow().clone()
        }
    }

    impl Host for Fake {
        fn stop(&self) -> Result<(), String> {
            self.record("stop");
            *self.marker_at_stop.borrow_mut() = read_pending(&self.roots.updates).unwrap();
            if self.script.fail_stop {
                return Err("停止失败".to_string());
            }
            Ok(())
        }

        fn start(&self) -> Result<(), String> {
            self.record("start");
            Ok(())
        }

        fn bring_up(&self) -> Result<(u16, Option<String>), String> {
            self.record("bring_up");
            Ok((4317, Some("ours".to_string())))
        }

        fn wait_healthy(&self, port: u16, instance: Option<&str>, timeout: Duration) -> Option<HealthSummary> {
            assert_eq!(port, 4317);
            assert_eq!(instance, Some("ours"));
            assert_eq!(timeout, Duration::from_millis(UPDATE_CONFIRM_TIMEOUT_MS));
            self.record("wait_healthy");
            self.script.health.clone()
        }
    }

    impl ProgressSink for Fake {
        fn stage(&self, stage: Stage) {
            self.events.borrow_mut().push(format!("{stage:?}"));
        }

        fn downloaded(&self, chunk: u64, total: Option<u64>) {
            self.chunks.set(self.chunks.get() + 1);
            self.events.borrow_mut().push(format!("chunk {chunk}/{total:?}"));
        }

        fn cancel_requested(&self) -> bool {
            self.script.cancel_after_chunk == Some(self.chunks.get())
        }

        fn leave_download(&self) -> bool {
            self.events.borrow_mut().push("Verify".to_string());
            true
        }
    }

    impl Package for Fake {
        fn download(&self, progress: &dyn ProgressSink) -> Result<Vec<u8>, ApplyError> {
            self.record("download");
            for _ in 0..2 {
                progress.downloaded(4, Some(8));
                if progress.cancel_requested() {
                    return Err(ApplyError::Cancelled);
                }
            }
            progress.leave_download();
            Ok(b"package".to_vec())
        }

        fn install(&self, bytes: &[u8]) -> Result<(), String> {
            assert_eq!(bytes, b"package");
            let snapshot = snapshot_path(&self.roots.updates, TARGET, "T1").join("bots.sqlite");
            let saved = self.roots.updates.join(PREVIOUS_APP).join("Contents/version");
            assert!(snapshot.exists(), "the data snapshot is taken before installing");
            assert!(saved.exists(), "the previous app is saved before installing");
            self.record("install");
            if self.script.fail_install {
                return Err("替换应用失败".to_string());
            }
            fs::write(self.roots.bundle.join("Contents/version"), TARGET).unwrap();
            Ok(())
        }
    }

    struct World {
        _dir: TempDir,
        data_dir: PathBuf,
        fake: Fake,
    }

    fn world(script: Script) -> World {
        let dir = tempfile::tempdir().unwrap();
        let data_dir = dir.path().join("data dir");
        fs::create_dir_all(&data_dir).unwrap();
        fs::write(data_dir.join("bots.sqlite"), "v1 data").unwrap();
        let bundle = dir.path().join("Applications/Dailybot.app");
        fs::create_dir_all(bundle.join("Contents")).unwrap();
        fs::write(bundle.join("Contents/version"), PREVIOUS).unwrap();
        let roots = Roots {
            updates: dir.path().join("Dailybot Updates"),
            bundle,
            logs: dir.path().join("Logs"),
        };
        let fake = Fake {
            roots,
            script,
            log: RefCell::new(Vec::new()),
            marker_at_stop: RefCell::new(None),
            events: RefCell::new(Vec::new()),
            chunks: Cell::new(0),
        };
        World {
            _dir: dir,
            data_dir,
            fake,
        }
    }

    fn plan(world: &World) -> Plan {
        Plan {
            target: TARGET.to_string(),
            previous: PREVIOUS.to_string(),
            data_dir: world.data_dir.clone(),
            now: "T1".to_string(),
        }
    }

    fn marker(world: &World) -> Option<Pending> {
        read_pending(&world.fake.roots.updates).unwrap()
    }

    /// Leaves the world as a finished install of TARGET would: snapshot, saved previous app, Installed marker.
    fn installed_world(script: Script) -> World {
        let mut world = world(Script::default());
        run_apply(&world.fake, &world.fake, &world.fake.roots, &plan(&world), &world.fake).unwrap();
        world.fake.log.borrow_mut().clear();
        world.fake.script = script;
        world
    }

    fn ignore(_: RecoveryNotice) {}

    fn healthy(version: &str) -> Option<HealthSummary> {
        Some(HealthSummary {
            ok: true,
            version: version.to_string(),
            active_tasks: None,
            instance: None,
        })
    }

    #[test]
    fn apply_runs_the_steps_in_order_and_leaves_an_installed_marker() {
        let world = world(Script::default());
        let result = run_apply(&world.fake, &world.fake, &world.fake.roots, &plan(&world), &world.fake);
        assert_eq!(result, Ok(()));
        assert_eq!(
            world.fake.steps(),
            vec!["download:none", "stop:Prepared", "install:Prepared"]
        );
        let pending = marker(&world).expect("marker kept for the next start");
        assert_eq!(pending.phase, Phase::Installed);
        assert_eq!(pending.target, TARGET);
        assert_eq!(pending.previous, PREVIOUS);
        assert_eq!(pending.data_dir, world.data_dir);
        assert_eq!(pending.snapshot, snapshot_path(&world.fake.roots.updates, TARGET, "T1"));
        assert!(!pending.rolled_back);
    }

    #[test]
    fn apply_reports_each_stage_in_order() {
        let world = world(Script::default());
        run_apply(&world.fake, &world.fake, &world.fake.roots, &plan(&world), &world.fake).unwrap();
        assert_eq!(
            *world.fake.events.borrow(),
            vec![
                "Download",
                "chunk 4/Some(8)",
                "chunk 4/Some(8)",
                "Verify",
                "StopHost",
                "Backup",
                "Install",
                "Restart"
            ]
        );
    }

    /// Drives the real download loop; the plugin's task is replaced by events already in the channel.
    #[derive(Default)]
    struct LoopSink {
        events: RefCell<Vec<String>>,
        chunks: Cell<usize>,
        cancel_after_chunk: Option<usize>,
        /// A cancel accepted just as the last byte arrived, before the loop handled `Received`.
        cancel_at_received: bool,
    }

    impl ProgressSink for LoopSink {
        fn stage(&self, stage: Stage) {
            self.events.borrow_mut().push(format!("{stage:?}"));
        }

        fn downloaded(&self, chunk: u64, total: Option<u64>) {
            self.chunks.set(self.chunks.get() + 1);
            self.events.borrow_mut().push(format!("chunk {chunk}/{total:?}"));
        }

        fn cancel_requested(&self) -> bool {
            self.cancel_after_chunk == Some(self.chunks.get())
        }

        fn leave_download(&self) -> bool {
            if self.cancel_at_received {
                return false;
            }
            self.events.borrow_mut().push("Verify".to_string());
            true
        }
    }

    fn watch(events: Vec<DownloadEvent>, sink: &LoopSink) -> (Result<Vec<u8>, ApplyError>, bool) {
        let (sender, receiver) = mpsc::channel();
        for event in events {
            sender.send(event).unwrap();
        }
        drop(sender);
        let aborted = Cell::new(false);
        let outcome = watch_download(&receiver, || aborted.set(true), sink, Duration::from_millis(1));
        (outcome, aborted.get())
    }

    #[test]
    fn download_loop_reports_chunks_then_verify_and_returns_the_bytes() {
        let sink = LoopSink::default();
        let events = vec![
            DownloadEvent::Chunk(4, Some(8)),
            DownloadEvent::Chunk(4, Some(8)),
            DownloadEvent::Received,
            DownloadEvent::Done(Ok(b"package".to_vec())),
        ];
        let (outcome, aborted) = watch(events, &sink);
        assert_eq!(outcome, Ok(b"package".to_vec()));
        assert!(!aborted);
        assert_eq!(
            *sink.events.borrow(),
            vec!["chunk 4/Some(8)", "chunk 4/Some(8)", "Verify"]
        );
    }

    #[test]
    fn download_loop_aborts_the_task_when_cancelled_between_chunks() {
        let sink = LoopSink {
            cancel_after_chunk: Some(1),
            ..LoopSink::default()
        };
        let events = vec![
            DownloadEvent::Chunk(4, Some(8)),
            DownloadEvent::Chunk(4, Some(8)),
            DownloadEvent::Received,
        ];
        let (outcome, aborted) = watch(events, &sink);
        assert_eq!(outcome, Err(ApplyError::Cancelled));
        assert!(aborted);
        assert_eq!(*sink.events.borrow(), vec!["chunk 4/Some(8)"]);
    }

    #[test]
    fn a_cancel_accepted_as_the_download_ends_is_not_lost() {
        let sink = LoopSink {
            cancel_at_received: true,
            ..LoopSink::default()
        };
        let events = vec![DownloadEvent::Received, DownloadEvent::Done(Ok(b"package".to_vec()))];
        let (outcome, aborted) = watch(events, &sink);
        assert_eq!(outcome, Err(ApplyError::Cancelled));
        assert!(aborted);
        assert!(!sink.events.borrow().contains(&"Verify".to_string()));
    }

    #[test]
    fn a_failure_after_the_last_byte_is_a_signature_failure() {
        let sink = LoopSink::default();
        let (outcome, _) = watch(vec![DownloadEvent::Received, DownloadEvent::Done(Err(()))], &sink);
        assert_eq!(outcome, Err(ApplyError::Failed(SIGNATURE_FAILED.to_string())));
    }

    #[test]
    fn a_task_that_ends_before_the_last_byte_is_a_download_failure() {
        let sink = LoopSink::default();
        let (outcome, _) = watch(vec![DownloadEvent::Chunk(4, None)], &sink);
        assert_eq!(outcome, Err(ApplyError::Failed(DOWNLOAD_FAILED.to_string())));
        let (failed, _) = watch(vec![DownloadEvent::Done(Err(()))], &LoopSink::default());
        assert_eq!(failed, Err(ApplyError::Failed(DOWNLOAD_FAILED.to_string())));
    }

    #[test]
    fn cancelling_during_the_download_changes_nothing() {
        let world = world(Script {
            cancel_after_chunk: Some(1),
            ..Script::default()
        });
        let outcome = run_apply(&world.fake, &world.fake, &world.fake.roots, &plan(&world), &world.fake);
        assert_eq!(outcome, Err(ApplyError::Cancelled));
        assert_eq!(world.fake.steps(), vec!["download:none"], "the host is never stopped");
        assert_eq!(*world.fake.events.borrow(), vec!["Download", "chunk 4/Some(8)"]);
        assert_eq!(marker(&world), None);
        assert!(!world.fake.roots.updates.join("snapshots").exists());
        assert!(!world.fake.roots.updates.join(PREVIOUS_APP).exists());
        assert_eq!(result(&world), None, "a cancel is not a failure to report");
    }

    #[test]
    fn a_failing_stage_is_the_last_one_reported() {
        let world = world(Script {
            fail_install: true,
            ..Script::default()
        });
        assert!(run_apply(&world.fake, &world.fake, &world.fake.roots, &plan(&world), &world.fake).is_err());
        assert_eq!(world.fake.events.borrow().last().map(String::as_str), Some("Install"));
    }

    #[test]
    fn a_failure_is_shown_in_exactly_one_place() {
        assert_eq!(failure_display(true, true), FailureDisplay::Window);
        assert_eq!(failure_display(true, false), FailureDisplay::Window);
        assert_eq!(failure_display(false, true), FailureDisplay::ResultDialog);
        assert_eq!(failure_display(false, false), FailureDisplay::ErrorDialog);
    }

    #[test]
    fn the_confirm_notice_names_the_real_timeout() {
        assert_eq!(RecoveryNotice::Confirming.message(), "正在确认新版本…（最多 60 秒）");
        assert!(RecoveryNotice::Confirming
            .message()
            .contains(&(UPDATE_CONFIRM_TIMEOUT_MS / MS_PER_SECOND).to_string()));
    }

    #[test]
    fn startup_says_when_it_confirms_and_when_it_rolls_back() {
        let notices = RefCell::new(Vec::new());
        let record = |notice| notices.borrow_mut().push(notice);
        let confirmed = installed_world(Script {
            health: healthy(TARGET),
            ..Script::default()
        });
        recover(&confirmed.fake, &confirmed.fake.roots, TARGET, "T2", &record);
        assert_eq!(*notices.borrow(), vec![RecoveryNotice::Confirming]);
        notices.borrow_mut().clear();
        let failing = installed_world(Script::default());
        recover(&failing.fake, &failing.fake.roots, TARGET, "T2", &record);
        assert_eq!(
            *notices.borrow(),
            vec![RecoveryNotice::Confirming, RecoveryNotice::RollingBack]
        );
        notices.borrow_mut().clear();
        recover(&failing.fake, &failing.fake.roots, PREVIOUS, "T3", &record);
        assert!(notices.borrow().is_empty(), "the old app only reports the result");
    }

    #[test]
    fn apply_failing_at_snapshot_clears_the_marker_and_restarts_the_host() {
        let world = world(Script::default());
        fs::remove_dir_all(&world.data_dir).unwrap();
        let result = run_apply(&world.fake, &world.fake, &world.fake.roots, &plan(&world), &world.fake);
        assert_eq!(
            result,
            Err(ApplyError::Failed(format!("{FAILED_PREFIX}{SNAPSHOT_FAILED}")))
        );
        assert_eq!(world.fake.steps(), vec!["download:none", "stop:Prepared", "start:none"]);
        assert_eq!(marker(&world), None);
    }

    #[test]
    fn apply_failing_to_stop_the_host_reports_the_cli_reason() {
        let world = world(Script {
            fail_stop: true,
            ..Script::default()
        });
        let result = run_apply(&world.fake, &world.fake, &world.fake.roots, &plan(&world), &world.fake);
        assert_eq!(result, Err(ApplyError::Failed(format!("{FAILED_PREFIX}停止失败"))));
        assert_eq!(world.fake.steps(), vec!["download:none", "stop:Prepared", "start:none"]);
        assert_eq!(marker(&world), None);
    }

    #[test]
    fn apply_failing_at_install_keeps_the_snapshot_and_the_running_app() {
        let world = world(Script {
            fail_install: true,
            ..Script::default()
        });
        let result = run_apply(&world.fake, &world.fake, &world.fake.roots, &plan(&world), &world.fake);
        assert_eq!(result, Err(ApplyError::Failed(format!("{FAILED_PREFIX}替换应用失败"))));
        assert_eq!(marker(&world), None);
        assert!(snapshot_path(&world.fake.roots.updates, TARGET, "T1").exists());
        assert_eq!(world.fake.steps().last().map(String::as_str), Some("start:none"));
    }

    fn result(world: &World) -> Option<UpdateResult> {
        read_result(&world.fake.roots.updates)
    }

    #[test]
    fn apply_failure_is_kept_as_a_result_to_show() {
        let world = world(Script {
            fail_install: true,
            ..Script::default()
        });
        let ApplyError::Failed(error) =
            run_apply(&world.fake, &world.fake, &world.fake.roots, &plan(&world), &world.fake).unwrap_err()
        else {
            panic!("an install failure is a failure, not a cancel");
        };
        let kept = result(&world).expect("the failure is kept until shown");
        assert_eq!(kept.outcome, Outcome::ApplyFailed);
        assert_eq!(kept.version, TARGET);
        assert_eq!(kept.message, error);
    }

    #[test]
    fn confirmed_update_is_kept_as_a_result_to_show() {
        let world = installed_world(Script {
            health: healthy(TARGET),
            ..Script::default()
        });
        recover(&world.fake, &world.fake.roots, TARGET, "T2", &ignore);
        let kept = result(&world).unwrap();
        assert_eq!(kept.outcome, Outcome::Updated);
        assert_eq!(kept.message, format!("{UPDATED_PREFIX}{TARGET}"));
    }

    #[test]
    fn completed_rollback_is_kept_as_a_result_to_show() {
        let world = installed_world(Script::default());
        recover(&world.fake, &world.fake.roots, TARGET, "T2", &ignore);
        assert_eq!(result(&world), None, "nothing to show until the old app is back");
        let Recovery::Continue(Some(message)) = recover(&world.fake, &world.fake.roots, PREVIOUS, "T3", &ignore) else {
            panic!("the old app carries on with a message");
        };
        let kept = result(&world).unwrap();
        assert_eq!(kept.outcome, Outcome::RolledBack);
        assert_eq!(kept.version, TARGET);
        assert_eq!(kept.message, message);
    }

    #[test]
    fn failed_rollback_is_kept_once_not_on_every_halted_start() {
        let world = installed_world(Script {
            fail_stop: true,
            ..Script::default()
        });
        let Recovery::Halt(message) = recover(&world.fake, &world.fake.roots, TARGET, "T2", &ignore) else {
            panic!("a failed rollback halts");
        };
        let kept = result(&world).unwrap();
        assert_eq!(kept.outcome, Outcome::RollbackIncomplete);
        assert_eq!(kept.message, message);
        clear_result(&world.fake.roots.updates).unwrap();
        recover(&world.fake, &world.fake.roots, TARGET, "T3", &ignore);
        assert_eq!(result(&world), None, "the window already shows the halt on every start");
    }

    #[test]
    fn tray_lines_for_results_are_short_and_only_a_failed_apply_offers_a_retry() {
        let line = |outcome| {
            result_line(&UpdateResult {
                outcome,
                version: TARGET.to_string(),
                message: "long message with paths".to_string(),
            })
        };
        assert_eq!(line(Outcome::Updated), (format!("已更新到 {TARGET}"), false));
        assert_eq!(
            line(Outcome::RolledBack),
            (format!("更新到 {TARGET} 失败，已回退"), false)
        );
        assert_eq!(
            line(Outcome::RollbackIncomplete),
            ("回退未完成，见 Dailybot 窗口".to_string(), false)
        );
        assert_eq!(
            line(Outcome::ApplyFailed),
            (format!("更新到 {TARGET} 失败，点此重试"), true)
        );
    }

    fn kept(retry: bool) -> KeptLine {
        KeptLine {
            text: "line".to_string(),
            retry,
            version: TARGET.to_string(),
        }
    }

    #[test]
    fn automatic_checks_keep_a_result_line_until_an_update_is_offered() {
        let line = kept(false);
        assert_eq!(
            kept_line_use(&line, None, false, false),
            KeptLineUse::Show { backs_retry: false }
        );
        assert_eq!(
            kept_line_use(&line, Some(("0.20261019.9", false)), false, false),
            KeptLineUse::Drop
        );
        assert_eq!(kept_line_use(&line, None, true, false), KeptLineUse::Drop);
    }

    #[test]
    fn token_problems_replace_a_kept_result_line() {
        assert_eq!(kept_line_use(&kept(true), None, false, true), KeptLineUse::Drop);
    }

    #[test]
    fn a_skipped_failed_version_backs_the_retry_entry_of_its_own_line() {
        assert_eq!(
            kept_line_use(&kept(true), Some((TARGET, true)), false, false),
            KeptLineUse::Show { backs_retry: true },
            "the found update is kept so 点此重试 still opens the prompt"
        );
        assert_eq!(
            kept_line_use(&kept(true), Some(("0.20261019.8", true)), false, false),
            KeptLineUse::Show { backs_retry: false }
        );
        assert_eq!(
            kept_line_use(&kept(false), Some((TARGET, true)), false, false),
            KeptLineUse::Show { backs_retry: false }
        );
        assert_eq!(
            kept_line_use(&kept(true), None, false, false),
            KeptLineUse::Show { backs_retry: false }
        );
    }

    #[test]
    fn startup_without_marker_continues_silently() {
        let world = world(Script::default());
        assert_eq!(
            recover(&world.fake, &world.fake.roots, PREVIOUS, "T2", &ignore),
            Recovery::Continue(None)
        );
        assert!(world.fake.steps().is_empty());
    }

    #[test]
    fn confirm_success_clears_the_marker_then_prunes_old_snapshots() {
        let world = installed_world(Script {
            health: healthy(TARGET),
            ..Script::default()
        });
        let snapshots = world.fake.roots.updates.join("snapshots");
        for stamp in ["T0a", "T0b", "T0c"] {
            fs::create_dir_all(snapshots.join(format!("pre-0.20261018.0-{stamp}"))).unwrap();
        }
        let outcome = recover(&world.fake, &world.fake.roots, TARGET, "T2", &ignore);
        assert_eq!(outcome, Recovery::Continue(Some(format!("{UPDATED_PREFIX}{TARGET}"))));
        assert_eq!(world.fake.steps(), vec!["bring_up:Installed", "wait_healthy:Installed"]);
        assert_eq!(marker(&world), None);
        assert_eq!(fs::read_dir(&snapshots).unwrap().count(), UPDATE_SNAPSHOT_KEEP);
        assert!(snapshot_path(&world.fake.roots.updates, TARGET, "T1").exists());
    }

    #[test]
    fn confirm_timeout_restores_data_swaps_the_app_and_marks_rolled_back_before_relaunch() {
        let world = installed_world(Script::default());
        fs::write(world.data_dir.join("bots.sqlite"), "migrated by the broken version").unwrap();
        let outcome = recover(&world.fake, &world.fake.roots, TARGET, "T2", &ignore);
        assert_eq!(outcome, Recovery::Relaunch);
        assert_eq!(
            world.fake.steps(),
            vec!["bring_up:Installed", "wait_healthy:Installed", "stop:Installed"]
        );
        let pending = marker(&world).expect("the old app reads the marker");
        assert!(pending.rolled_back);
        let kept = world.fake.roots.updates.join("failed-T2");
        assert_eq!(pending.kept, Some(kept.clone()));
        assert_eq!(
            fs::read_to_string(world.data_dir.join("bots.sqlite")).unwrap(),
            "v1 data"
        );
        assert_eq!(
            fs::read_to_string(kept.join("bots.sqlite")).unwrap(),
            "migrated by the broken version"
        );
        let version = fs::read_to_string(world.fake.roots.bundle.join("Contents/version")).unwrap();
        assert_eq!(version, PREVIOUS);
    }

    #[test]
    fn rollback_interrupted_from_the_stop_on_halts_the_next_start_instead_of_confirming() {
        let world = installed_world(Script::default());
        assert_eq!(
            recover(&world.fake, &world.fake.roots, TARGET, "T2", &ignore),
            Recovery::Relaunch
        );
        let on_disk = world
            .fake
            .marker_at_stop
            .borrow()
            .clone()
            .expect("marker exists during the rollback");
        assert!(on_disk.rolled_back, "rolled_back is on disk before the host is stopped");
        assert!(matches!(
            on_startup(Some(on_disk), TARGET),
            StartupAction::RollbackIncomplete(_)
        ));
    }

    #[test]
    fn confirm_on_a_different_version_rolls_back() {
        let world = installed_world(Script {
            health: healthy("0.20261019.9"),
            ..Script::default()
        });
        assert_eq!(
            recover(&world.fake, &world.fake.roots, TARGET, "T2", &ignore),
            Recovery::Relaunch
        );
    }

    #[test]
    fn failed_rollback_halts_with_locations_and_never_reconfirms() {
        let world = installed_world(Script {
            fail_stop: true,
            ..Script::default()
        });
        let Recovery::Halt(message) = recover(&world.fake, &world.fake.roots, TARGET, "T2", &ignore) else {
            panic!("a failed rollback must not continue or relaunch");
        };
        let snapshot = snapshot_path(&world.fake.roots.updates, TARGET, "T1");
        assert!(message.starts_with(INCOMPLETE_PREFIX));
        assert!(message.contains(&snapshot.display().to_string()));
        assert!(message.contains(&world.fake.roots.logs.display().to_string()));
        assert!(marker(&world).unwrap().rolled_back);
        world.fake.log.borrow_mut().clear();
        assert!(matches!(
            recover(&world.fake, &world.fake.roots, TARGET, "T3", &ignore),
            Recovery::Halt(_)
        ));
        assert!(
            world.fake.steps().is_empty(),
            "the next start does not touch the host again"
        );
    }

    #[test]
    fn old_app_after_rollback_clears_the_marker_and_reports_failure() {
        let world = installed_world(Script::default());
        recover(&world.fake, &world.fake.roots, TARGET, "T2", &ignore);
        world.fake.log.borrow_mut().clear();
        let Recovery::Continue(Some(message)) = recover(&world.fake, &world.fake.roots, PREVIOUS, "T3", &ignore) else {
            panic!("the old app carries on with a message");
        };
        assert!(message.starts_with(&format!("{ROLLED_BACK_PREFIX}{PREVIOUS}")));
        assert!(message.contains("failed-T2"));
        assert_eq!(marker(&world), None);
        assert!(world.fake.steps().is_empty());
    }

    #[test]
    fn rollback_records_the_failed_version_and_a_later_success_clears_it() {
        let world = installed_world(Script::default());
        assert_eq!(
            recover(&world.fake, &world.fake.roots, TARGET, "T2", &ignore),
            Recovery::Relaunch
        );
        assert_eq!(failed_version(&world.fake.roots.updates), Some(TARGET.to_string()));
        recover(&world.fake, &world.fake.roots, PREVIOUS, "T3", &ignore);
        assert_eq!(
            failed_version(&world.fake.roots.updates),
            Some(TARGET.to_string()),
            "the old app keeps the record so the next check skips the version"
        );
        let retried = installed_world(Script {
            health: healthy(TARGET),
            ..Script::default()
        });
        record_failed_version(&retried.fake.roots.updates, TARGET).unwrap();
        recover(&retried.fake, &retried.fake.roots, TARGET, "T4", &ignore);
        assert_eq!(failed_version(&retried.fake.roots.updates), None);
    }

    #[test]
    fn old_app_after_rollback_prunes_old_snapshots_but_keeps_the_restored_one() {
        let world = installed_world(Script::default());
        let snapshots = world.fake.roots.updates.join("snapshots");
        for stamp in ["T0a", "T0b", "T0c", "T0d"] {
            fs::create_dir_all(snapshots.join(format!("pre-0.20261018.0-{stamp}"))).unwrap();
        }
        recover(&world.fake, &world.fake.roots, TARGET, "T2", &ignore);
        assert_eq!(
            fs::read_dir(&snapshots).unwrap().count(),
            5,
            "nothing is pruned while the rollback is still pending"
        );
        recover(&world.fake, &world.fake.roots, PREVIOUS, "T3", &ignore);
        assert_eq!(fs::read_dir(&snapshots).unwrap().count(), UPDATE_SNAPSHOT_KEEP);
        assert!(snapshot_path(&world.fake.roots.updates, TARGET, "T1").exists());
    }

    #[test]
    fn a_failed_version_is_offered_again_only_on_a_manual_check() {
        assert_eq!(offer(TARGET, None, false), Offer::Prompt);
        assert_eq!(offer(TARGET, Some(PREVIOUS), false), Offer::Prompt);
        assert_eq!(offer(TARGET, Some(TARGET), false), Offer::Skip);
        assert_eq!(offer(TARGET, Some(TARGET), true), Offer::Retry);
        assert_eq!(offer("0.20261019.3", Some(TARGET), false), Offer::Prompt);
    }

    #[test]
    fn retry_prompt_says_the_version_failed_before() {
        assert!(prompt_message(TARGET, None, None, true).contains(PREVIOUSLY_FAILED));
        assert!(!prompt_message(TARGET, None, None, false).contains(PREVIOUSLY_FAILED));
    }

    #[test]
    fn interrupted_before_install_resumes_the_old_version() {
        let world = world(Script::default());
        let pending = Pending {
            target: TARGET.to_string(),
            previous: PREVIOUS.to_string(),
            data_dir: world.data_dir.clone(),
            snapshot: snapshot_path(&world.fake.roots.updates, TARGET, "T1"),
            phase: Phase::Prepared,
            rolled_back: false,
            kept: None,
        };
        write_pending(&world.fake.roots.updates, &pending).unwrap();
        let outcome = recover(&world.fake, &world.fake.roots, PREVIOUS, "T2", &ignore);
        assert_eq!(outcome, Recovery::Continue(Some(format!("{RESUMED_PREFIX}{PREVIOUS}"))));
        assert_eq!(marker(&world), None);
    }

    #[test]
    fn unreadable_marker_continues_and_names_the_file() {
        let world = world(Script::default());
        fs::create_dir_all(&world.fake.roots.updates).unwrap();
        fs::write(world.fake.roots.updates.join("pending-update.json"), "{nope").unwrap();
        let Recovery::Continue(Some(message)) = recover(&world.fake, &world.fake.roots, PREVIOUS, "T2", &ignore) else {
            panic!("an unreadable marker must not block startup");
        };
        assert!(message.starts_with(MARKER_UNREADABLE));
    }

    #[test]
    fn committed_updater_config_lets_the_plugin_start() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = conf["plugins"]["updater"].clone();
        let config: tauri_plugin_updater::Config = serde_json::from_value(updater).expect("plugin config parses");
        assert!(
            config.endpoints.is_empty(),
            "the endpoint comes from the release feed at runtime"
        );
    }

    #[test]
    fn app_bundle_is_the_enclosing_app_directory() {
        let exe = Path::new("/Applications/Dailybot.app/Contents/MacOS/dailybot-desktop");
        assert_eq!(app_bundle(exe), Some(PathBuf::from("/Applications/Dailybot.app")));
        assert_eq!(app_bundle(Path::new("/Users/x/target/debug/dailybot-desktop")), None);
    }

    #[test]
    fn updater_errors_are_reduced_to_feed_categories() {
        let bad_json = serde_json::from_str::<serde_json::Value>("{").unwrap_err();
        assert_eq!(
            classify_updater_error(&UpdaterError::Serialization(bad_json)),
            FeedError::BadManifest
        );
        assert_eq!(
            classify_updater_error(&UpdaterError::TargetNotFound("darwin-aarch64".into())),
            FeedError::BadManifest
        );
        assert_eq!(
            classify_updater_error(&UpdaterError::ReleaseNotFound),
            FeedError::Network
        );
    }

    #[test]
    fn prompt_mentions_running_tasks_only_when_some_are_known() {
        let notes = "修复登录\n详情：https://github.com/lighters/Dailybot/blob/v0.20261019.2/changes/x.html";
        let with_tasks = prompt_message(TARGET, Some(notes), Some(2), false);
        assert!(with_tasks.contains(TARGET));
        assert!(with_tasks.contains(notes));
        assert!(with_tasks.contains("正在运行的 2 个任务会在重启后从原处继续"));
        for unknown_or_none in [None, Some(0)] {
            assert!(!prompt_message(TARGET, Some(notes), unknown_or_none, false).contains("任务"));
        }
        assert!(prompt_message(TARGET, None, None, false).contains(TARGET));
    }
}
