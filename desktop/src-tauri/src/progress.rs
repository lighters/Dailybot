//! Progress of an update the user accepted: the stage, download counters and whether it may still be cancelled.
//! The small "update" window polls it and the tray mirrors it. Cancelling is only possible while downloading:
//! once the host is stopped, stopping half way would leave service, app and data out of step.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::tray;

pub const UPDATE_WINDOW: &str = "update";
const UPDATE_PAGE: &str = "update.html";
const WINDOW_TITLE: &str = "更新 Dailybot";
const WINDOW_WIDTH: f64 = 440.0;
const WINDOW_HEIGHT: f64 = 400.0;
const BYTES_PER_MB: f64 = 1_048_576.0;
const TRAY_PREFIX: &str = "正在更新：";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    /// Before the download: finding the app bundle and the service. Not a listed step, so a failure here does
    /// not mark the download as failed.
    Prepare,
    Download,
    Verify,
    StopHost,
    Backup,
    Install,
    Restart,
}

impl Stage {
    fn tray_label(self) -> &'static str {
        match self {
            Stage::Prepare => "准备",
            Stage::Download => "下载",
            Stage::Verify => "校验签名",
            Stage::StopHost => "停止后台服务",
            Stage::Backup => "备份数据",
            Stage::Install => "安装新版本",
            Stage::Restart => "重新启动",
        }
    }
}

/// What the update steps report; the app updates the window state and tray, tests record the sequence.
pub trait ProgressSink {
    fn stage(&self, stage: Stage);
    /// One downloaded chunk; `total` is the Content-Length when the server sent one.
    fn downloaded(&self, chunk: u64, total: Option<u64>);
    /// Only ever true while downloading.
    fn cancel_requested(&self) -> bool;
    /// Ends the cancellable part and enters `Verify`, atomically with accepting a cancel: false when a cancel
    /// was accepted first, which the caller must honour since nothing has been written yet.
    fn leave_download(&self) -> bool;
}

/// Serialized for the update page as `{ version, stage, received, total, cancellable, error, cancelled }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyProgress {
    version: String,
    stage: Stage,
    received: u64,
    total: Option<u64>,
    cancellable: bool,
    error: Option<String>,
    cancelled: bool,
}

impl ApplyProgress {
    fn new(version: &str) -> Self {
        ApplyProgress {
            version: version.to_string(),
            stage: Stage::Prepare,
            received: 0,
            total: None,
            cancellable: false,
            error: None,
            cancelled: false,
        }
    }

    fn enter(&mut self, stage: Stage) {
        self.stage = stage;
        self.cancellable = stage == Stage::Download;
    }

    fn add_chunk(&mut self, chunk: u64, total: Option<u64>) {
        self.received += chunk;
        self.total = total.filter(|total| *total > 0);
    }

    fn active(&self) -> bool {
        self.error.is_none() && !self.cancelled
    }

    fn percent(&self) -> Option<u64> {
        self.total.map(|total| (self.received * 100 / total).min(100))
    }

    fn tray_text(&self) -> String {
        if self.stage != Stage::Download {
            return format!("{TRAY_PREFIX}{}", self.stage.tray_label());
        }
        let amount = match self.percent() {
            Some(percent) => format!("{percent}%"),
            None => format!("{:.1} MB", self.received as f64 / BYTES_PER_MB),
        };
        format!("{TRAY_PREFIX}{} {amount}", Stage::Download.tray_label())
    }
}

#[derive(Default)]
pub struct Progress {
    state: Mutex<Option<ApplyProgress>>,
    cancel: AtomicBool,
    tray_text: Mutex<String>,
}

fn with_state<T>(app: &AppHandle, change: impl FnOnce(&mut ApplyProgress) -> T) -> Option<T> {
    let progress = app.try_state::<Progress>()?;
    let mut state = progress.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    state.as_mut().map(change)
}

/// Mirrors the stage on the tray line, which reopens this window; written only when the text changes, since
/// download chunks arrive many times a second.
fn mirror_on_tray(app: &AppHandle, state: &ApplyProgress) {
    let Some(progress) = app.try_state::<Progress>() else {
        return;
    };
    let text = state.tray_text();
    let mut last = progress
        .tray_text
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if *last != text {
        tray::set_update_status(app, &text, true);
        *last = text;
    }
}

pub struct AppProgress(pub AppHandle);

impl ProgressSink for AppProgress {
    fn stage(&self, stage: Stage) {
        if let Some(state) = with_state(&self.0, |state| {
            state.enter(stage);
            state.clone()
        }) {
            mirror_on_tray(&self.0, &state);
        }
    }

    fn downloaded(&self, chunk: u64, total: Option<u64>) {
        if let Some(state) = with_state(&self.0, |state| {
            state.add_chunk(chunk, total);
            state.clone()
        }) {
            mirror_on_tray(&self.0, &state);
        }
    }

    fn cancel_requested(&self) -> bool {
        let cancellable = with_state(&self.0, |state| state.cancellable).unwrap_or(false);
        cancellable && self.0.state::<Progress>().cancel.load(Ordering::SeqCst)
    }

    fn leave_download(&self) -> bool {
        let progress = self.0.state::<Progress>();
        // Same lock as cancel_update: a cancel is either seen here or refused there, never accepted and lost.
        let entered = with_state(&self.0, |state| {
            if progress.cancel.load(Ordering::SeqCst) {
                return None;
            }
            state.enter(Stage::Verify);
            Some(state.clone())
        });
        match entered {
            Some(Some(state)) => {
                mirror_on_tray(&self.0, &state);
                true
            }
            Some(None) => false,
            None => true,
        }
    }
}

/// Starts tracking an accepted update and opens the window.
pub fn begin(app: &AppHandle, version: &str) {
    let progress = app.state::<Progress>();
    progress.cancel.store(false, Ordering::SeqCst);
    progress
        .tray_text
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clear();
    let state = ApplyProgress::new(version);
    mirror_on_tray(app, &state);
    *progress.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(state);
    show_window(app);
}

pub fn failed(app: &AppHandle, message: &str) {
    with_state(app, |state| state.error = Some(message.to_string()));
}

pub fn cancelled(app: &AppHandle) {
    with_state(app, |state| state.cancelled = true);
}

/// An update is running: the tray line reopens this window instead of the update prompt.
pub fn active(app: &AppHandle) -> bool {
    with_state(app, |state| state.active()).unwrap_or(false)
}

/// The visible window follows an update that is running or failed, so it is where that outcome is shown.
pub fn window_tracks_update(app: &AppHandle) -> bool {
    window_visible(app) && with_state(app, |state| !state.cancelled).unwrap_or(false)
}

/// Whether the user can see an error shown in the window; otherwise a dialog has to show it.
pub fn window_visible(app: &AppHandle) -> bool {
    app.get_webview_window(UPDATE_WINDOW)
        .is_some_and(|window| window.is_visible().unwrap_or(false))
}

pub fn show_window(app: &AppHandle) {
    let handle = app.clone();
    // Windows are created on the main thread; the update itself runs on a worker thread.
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window(UPDATE_WINDOW) {
            let _ = window.show();
            let _ = window.set_focus();
            return;
        }
        // Without the window the tray line and the result dialog still carry the progress and outcome.
        let _ = WebviewWindowBuilder::new(&handle, UPDATE_WINDOW, WebviewUrl::App(UPDATE_PAGE.into()))
            .title(WINDOW_TITLE)
            .inner_size(WINDOW_WIDTH, WINDOW_HEIGHT)
            .resizable(false)
            .build();
    });
}

#[tauri::command]
pub fn update_progress(progress: State<'_, Progress>) -> Option<ApplyProgress> {
    progress
        .state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/// Returns whether the cancel was accepted; after the download it is refused.
#[tauri::command]
pub fn cancel_update(progress: State<'_, Progress>) -> bool {
    let state = progress.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let accepted = state.as_ref().is_some_and(|state| state.cancellable && state.active());
    if accepted {
        progress.cancel.store(true, Ordering::SeqCst);
    }
    accepted
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_download_stage_can_be_cancelled() {
        let mut state = ApplyProgress::new("0.20261020.2");
        assert_eq!(state.stage, Stage::Prepare);
        assert!(!state.cancellable);
        state.enter(Stage::Download);
        assert!(state.cancellable);
        for stage in [
            Stage::Verify,
            Stage::StopHost,
            Stage::Backup,
            Stage::Install,
            Stage::Restart,
        ] {
            state.enter(stage);
            assert!(!state.cancellable, "{stage:?} must not be cancellable");
        }
    }

    #[test]
    fn download_progress_shows_percent_when_the_size_is_known() {
        let mut state = ApplyProgress::new("0.20261020.2");
        state.enter(Stage::Download);
        state.add_chunk(42, Some(100));
        assert_eq!(state.tray_text(), "正在更新：下载 42%");
        state.add_chunk(80, Some(100));
        assert_eq!(state.tray_text(), "正在更新：下载 100%", "never above 100%");
    }

    #[test]
    fn download_progress_shows_bytes_when_the_size_is_unknown() {
        let mut state = ApplyProgress::new("0.20261020.2");
        state.enter(Stage::Download);
        state.add_chunk(3 * 1_048_576 + 524_288, None);
        assert_eq!(state.tray_text(), "正在更新：下载 3.5 MB");
        state.add_chunk(1, Some(0));
        assert_eq!(state.total, None, "a zero Content-Length counts as unknown");
    }

    #[test]
    fn later_stages_show_their_name_on_the_tray() {
        let mut state = ApplyProgress::new("0.20261020.2");
        state.enter(Stage::StopHost);
        assert_eq!(state.tray_text(), "正在更新：停止后台服务");
        state.enter(Stage::Restart);
        assert_eq!(state.tray_text(), "正在更新：重新启动");
    }

    #[test]
    fn errors_and_cancels_end_the_active_update() {
        let mut state = ApplyProgress::new("0.20261020.2");
        assert!(state.active());
        state.error = Some("更新失败：替换应用失败".to_string());
        assert!(!state.active());
        let mut cancelled = ApplyProgress::new("0.20261020.2");
        cancelled.cancelled = true;
        assert!(!cancelled.active());
    }

    #[test]
    fn the_page_receives_camel_case_fields() {
        let json = serde_json::to_value(ApplyProgress::new("0.20261020.2")).unwrap();
        assert_eq!(json["stage"], "prepare");
        assert_eq!(json["cancellable"], false);
        assert!(json["total"].is_null());
    }
}
