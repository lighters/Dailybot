//! The "更新 Dailybot" prompt as a bundled local window instead of a native dialog, so the release notes read as a
//! list and the buttons follow the app's tokens. The updater's worker thread waits here for the answer; closing the
//! window counts as "稍后". If the window cannot be built the caller falls back to the native dialog, so an update
//! is never unreachable.

use std::process::Command;
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use tauri::{AppHandle, Manager, State, Url, WebviewUrl, WebviewWindowBuilder};

pub const PROMPT_WINDOW: &str = "update-prompt";
const PROMPT_PAGE: &str = "prompt.html";
const WINDOW_TITLE: &str = "更新 Dailybot";
const WINDOW_WIDTH: f64 = 480.0;
const WINDOW_HEIGHT: f64 = 440.0;
const BULLET: &str = "· ";
const TITLE_SEPARATOR: char = '：';
const CHANGES_LINK_LABEL: &str = "完整更新记录：";
// Only the repository's own pages open from the window: the release body is not covered by the update signature.
const NOTES_HOST: &str = "github.com";
const NOTES_PATH_PREFIX: &str = "/lighters/Dailybot/";
const OPEN_COMMAND: &str = "/usr/bin/open";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Highlight {
    pub title: String,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptInfo {
    pub version: String,
    pub current: String,
    pub highlights: Vec<Highlight>,
    pub changes_url: Option<String>,
    /// Only a positive count from the host; an old host reports none and zero from it is no promise.
    pub active_tasks: Option<u64>,
    pub failed_before: bool,
}

#[derive(Default)]
pub struct UpdatePrompt {
    info: Mutex<Option<PromptInfo>>,
    answer: Mutex<Option<Sender<bool>>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Reads the plain-text notes `scripts/release/notes.ts` writes: "· 标题：说明" lines and the changes link.
/// Lines in any other shape (older releases listed commit subjects) are left out rather than shown raw.
pub fn read_notes(body: Option<&str>) -> (Vec<Highlight>, Option<String>) {
    let mut highlights = Vec::new();
    let mut link = None;
    for line in body.unwrap_or_default().lines().map(str::trim) {
        if let Some(item) = line.strip_prefix(BULLET) {
            let (title, summary) = item.split_once(TITLE_SEPARATOR).unwrap_or((item, ""));
            highlights.push(Highlight {
                title: title.trim().to_string(),
                summary: summary.trim().to_string(),
            });
        } else if let Some(url) = line.strip_prefix(CHANGES_LINK_LABEL) {
            link = own_page(url.trim());
        }
    }
    (highlights, link)
}

/// The parsed path has its dot segments resolved, so `/lighters/Dailybot/../../x` is judged as `/x`.
fn own_page(url: &str) -> Option<String> {
    let parsed = Url::parse(url).ok()?;
    let own = parsed.scheme() == "https"
        && parsed.host_str() == Some(NOTES_HOST)
        && parsed.path().starts_with(NOTES_PATH_PREFIX)
        && parsed.query().is_none()
        && parsed.fragment().is_none();
    own.then(|| parsed.to_string())
}

pub fn info(version: &str, current: &str, notes: Option<&str>, active_tasks: Option<u64>, failed_before: bool) -> PromptInfo {
    let (highlights, changes_url) = read_notes(notes);
    PromptInfo {
        version: version.to_string(),
        current: current.to_string(),
        highlights,
        changes_url,
        active_tasks: active_tasks.filter(|count| *count > 0),
        failed_before,
    }
}

/// Shows the window and blocks the calling worker thread until the user answers. None when the window could not be
/// built, so the caller asks with the native dialog instead.
pub fn ask(app: &AppHandle, prompt: PromptInfo) -> Option<bool> {
    let state = app.state::<UpdatePrompt>();
    let (answer, answered) = mpsc::channel();
    *lock(&state.info) = Some(prompt);
    *lock(&state.answer) = Some(answer);
    let (built, shown) = mpsc::channel();
    let handle = app.clone();
    // Windows are created on the main thread; the updater asks from a worker thread.
    let scheduled = app.run_on_main_thread(move || {
        let result = match handle.get_webview_window(PROMPT_WINDOW) {
            Some(window) => window.show().and_then(|()| window.set_focus()),
            None => WebviewWindowBuilder::new(&handle, PROMPT_WINDOW, WebviewUrl::App(PROMPT_PAGE.into()))
                .title(WINDOW_TITLE)
                .inner_size(WINDOW_WIDTH, WINDOW_HEIGHT)
                .resizable(false)
                .minimizable(false)
                .maximizable(false)
                .build()
                .map(|_| ()),
        };
        let _ = built.send(result.is_ok());
    });
    let accepted = if scheduled.is_ok() && shown.recv().unwrap_or(false) {
        answered.recv().ok()
    } else {
        None
    };
    *lock(&state.info) = None;
    *lock(&state.answer) = None;
    close(app);
    accepted
}

/// Brings an open prompt to the front; the tray's update entry lands here while the prompt is waiting.
pub fn focus(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window(PROMPT_WINDOW) {
            let _ = window.show();
            let _ = window.set_focus();
        }
    });
}

/// The page's buttons and the window's close button both end up here; only the first answer counts.
pub fn answer(app: &AppHandle, accept: bool) {
    if let Some(answer) = lock(&app.state::<UpdatePrompt>().answer).take() {
        let _ = answer.send(accept);
    }
}

fn close(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window(PROMPT_WINDOW) {
            let _ = window.destroy();
        }
    });
}

#[tauri::command]
pub fn update_prompt(prompt: State<'_, UpdatePrompt>) -> Option<PromptInfo> {
    lock(&prompt.info).clone()
}

#[tauri::command]
pub fn answer_update_prompt(app: AppHandle, accept: bool) {
    answer(&app, accept);
}

/// Opens the link that came with the release, never a URL from the page.
#[tauri::command]
pub fn open_update_notes(prompt: State<'_, UpdatePrompt>) {
    if let Some(url) = lock(&prompt.info).as_ref().and_then(|info| info.changes_url.clone()) {
        // `open` returns at once; waiting on it in a thread keeps it from lingering as a zombie.
        std::thread::spawn(move || Command::new(OPEN_COMMAND).arg(url).status());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOTES: &str = "本次更新\n· 顶栏只留助手身份：点名字打开一页式的助手详情。\n· 只有标题\n\
        完整更新记录：https://github.com/lighters/Dailybot/blob/v0.20261021.4/changes/index.html\n";

    #[test]
    fn notes_become_titled_highlights_and_the_changes_link() {
        let (highlights, link) = read_notes(Some(NOTES));
        assert_eq!(
            highlights,
            vec![
                Highlight { title: "顶栏只留助手身份".into(), summary: "点名字打开一页式的助手详情。".into() },
                Highlight { title: "只有标题".into(), summary: String::new() },
            ]
        );
        assert_eq!(link.as_deref(), Some("https://github.com/lighters/Dailybot/blob/v0.20261021.4/changes/index.html"));
    }

    #[test]
    fn older_markdown_notes_show_no_commit_subjects_and_no_foreign_link() {
        let old = "## 本次更新\n\n- feat(web): something\n\n完整更新记录：[https://evil.example/x](https://evil.example/x)\n";
        assert_eq!(read_notes(Some(old)), (Vec::new(), None));
        for foreign in [
            "https://github.com/lighters/Dailybot.evil.com/x",
            "https://github.com/lighters/Dailybot/../../attacker/x",
            "http://github.com/lighters/Dailybot/x",
            "https://github.com/lighters/Dailybot/x?next=https://evil.example",
        ] {
            assert_eq!(read_notes(Some(&format!("{CHANGES_LINK_LABEL}{foreign}"))).1, None, "{foreign}");
        }
        assert_eq!(read_notes(None), (Vec::new(), None));
    }

    #[test]
    fn only_a_positive_task_count_is_mentioned() {
        assert_eq!(info("2", "1", Some(NOTES), Some(2), false).active_tasks, Some(2));
        for unknown_or_none in [None, Some(0)] {
            assert_eq!(info("2", "1", None, unknown_or_none, true).active_tasks, None);
        }
        assert!(info("2", "1", None, None, true).failed_before);
    }
}
