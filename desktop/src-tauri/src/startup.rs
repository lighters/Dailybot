//! The startup flow behind the bundled startup page: take over or install the host, wait for health,
//! then point the window at the host's own web UI.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager, State, Url};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::host::{
    decide_startup, probe_health, probe_own_health, same_install, wait_healthy, HealthSummary, HostCli, ServiceStatus,
    StartupDecision,
};
use crate::{tray, updater};

pub const MAIN_WINDOW: &str = "main";
const HOST_START_TIMEOUT_MS: u64 = 30_000;
const PAYLOAD_RESOURCE: &str = "host";
const LOG_DIR: &str = "Library/Logs/Dailybot";
const HOST_ORIGIN: &str = "http://127.0.0.1";
/// Debug builds only: attach to a host already running on this port instead of managing the launchd service.
/// `com.dailybot.host` is one label for the whole Mac, so acceptance runs use this to stay off the user's host.
#[cfg(debug_assertions)]
const ATTACH_PORT_ENV: &str = "DAILYBOT_CLIENT_ATTACH_PORT";

const CHECKING: &str = "正在检查后台服务…";
const INSTALLING: &str = "正在安装并启动后台服务…";
const STARTING: &str = "正在启动后台服务…";
const WAITING: &str = "正在等待宿主就绪…";
const NEEDS_MOVE: &str = "请先把 Dailybot 拖到“应用程序”再打开";
const TAKEOVER_TITLE: &str = "由客户端托管宿主";
const TAKEOVER_MESSAGE: &str = "后台服务目前由仓库托管。将改由客户端托管宿主，数据目录与局域网设置保持不变。";
const TAKEOVER_ACCEPT: &str = "由客户端托管";
const TAKEOVER_DECLINE: &str = "退出";
const NOT_READY: &str = "宿主在 30 秒内没有就绪";
const FOREIGN_HOST: &str =
    "这个端口上运行的是另一个 Dailybot（可能属于这台 Mac 上的其他用户），没有打开它。请重新运行安装，让 Dailybot 换一个端口。";
const UNHEALTHY: &str = "宿主已启动，但健康检查未通过";
const PAYLOAD_MISSING: &str = "找不到应用内的宿主文件，请重新安装 Dailybot";
const BAD_ADDRESS: &str = "宿主地址无效";
const WINDOW_MISSING: &str = "找不到 Dailybot 窗口";

/// What the startup page shows; serialized as `{ phase, message?, error?, logDir? }`.
#[derive(Clone, Serialize)]
#[serde(tag = "phase", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum StartupState {
    Starting {
        message: &'static str,
    },
    Failed {
        error: String,
        log_dir: String,
    },
    Blocked {
        message: &'static str,
    },
    /// An update is being confirmed or rolled back before the host may start.
    Updating {
        message: String,
    },
    Ready,
}

pub struct Startup {
    state: Mutex<StartupState>,
    busy: AtomicBool,
}

impl Default for Startup {
    fn default() -> Self {
        Startup {
            state: Mutex::new(StartupState::Starting { message: CHECKING }),
            busy: AtomicBool::new(false),
        }
    }
}

impl Startup {
    fn set(&self, next: StartupState) {
        if let Ok(mut state) = self.state.lock() {
            *state = next;
        }
    }

    fn get(&self) -> StartupState {
        match self.state.lock() {
            Ok(state) => state.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }
}

#[tauri::command]
pub fn host_state(startup: State<'_, Startup>) -> StartupState {
    startup.get()
}

#[tauri::command]
pub fn retry_startup(app: AppHandle) {
    begin(&app);
}

pub fn payload_root(app: &AppHandle) -> Result<PathBuf, String> {
    let root = app
        .path()
        .resource_dir()
        .map_err(|_| PAYLOAD_MISSING.to_string())?
        .join(PAYLOAD_RESOURCE);
    // The service CLI reports its payload root with symlinks resolved, so compare like with like.
    Ok(root.canonicalize().unwrap_or(root))
}

pub fn log_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().home_dir().ok().map(|home| home.join(LOG_DIR))
}

/// Starts the flow on a worker thread; a second call while one is running is ignored.
pub fn begin(app: &AppHandle) {
    if app.state::<Startup>().busy.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        let startup = app.state::<Startup>();
        if let Err(error) = run(&app, &startup) {
            let log_dir = log_dir(&app).map(|dir| dir.display().to_string()).unwrap_or_default();
            startup.set(StartupState::Failed { error, log_dir });
            tray::set_host_label(&app, tray::HostLabel::Failed);
        }
        startup.busy.store(false, Ordering::SeqCst);
    });
}

fn run(app: &AppHandle, startup: &Startup) -> Result<(), String> {
    #[cfg(debug_assertions)]
    if let Some(port) = std::env::var(ATTACH_PORT_ENV).ok().and_then(|value| value.parse().ok()) {
        // A debug attach names a host on purpose, so no install check.
        return connect(app, startup, port, None);
    }
    startup.set(StartupState::Starting { message: CHECKING });
    let root = payload_root(app)?;
    // An update left half done decides first whether the host may start at all.
    let notice = |notice: updater::RecoveryNotice| {
        startup.set(StartupState::Updating {
            message: notice.message(),
        })
    };
    if !updater::recover_at_start(app, &root, &notice)? {
        return Ok(());
    }
    startup.set(StartupState::Starting { message: CHECKING });
    updater::schedule(app);
    let cli = HostCli::bundled(&root);
    let status = cli.status().map_err(|error| error.to_string())?;
    let serving = match decide_startup(Some(&status), &root) {
        StartupDecision::Ready => status,
        StartupDecision::NeedsMove => {
            startup.set(StartupState::Blocked { message: NEEDS_MOVE });
            let label = if status.running {
                tray::HostLabel::Running
            } else {
                tray::HostLabel::Stopped
            };
            tray::set_host_label(app, label);
            return Ok(());
        }
        StartupDecision::ConfirmTakeover { data_dir, lan } => {
            if !confirm_takeover(app) {
                app.exit(0);
                return Ok(());
            }
            install(&cli, startup, Some(&data_dir), lan)?
        }
        StartupDecision::Install { data_dir, lan } => install(&cli, startup, data_dir.as_deref(), lan)?,
        StartupDecision::Start => {
            startup.set(StartupState::Starting { message: STARTING });
            cli.start().map_err(|error| error.to_string())?
        }
    };
    connect(app, startup, serving.port, serving.instance.as_deref())
}

fn connect(app: &AppHandle, startup: &Startup, port: u16, instance: Option<&str>) -> Result<(), String> {
    startup.set(StartupState::Starting { message: WAITING });
    let timeout = Duration::from_millis(HOST_START_TIMEOUT_MS);
    // Another install's host on this port is never opened: it counts as no answer.
    match wait_healthy(port, timeout, |port| probe_own_health(port, instance)) {
        Some(HealthSummary { ok: true, .. }) => {
            open_host(app, port)?;
            startup.set(StartupState::Ready);
            tray::watch_host(app, port, instance.map(str::to_string));
            crate::notifications::start(port, instance.map(str::to_string));
            Ok(())
        }
        Some(_) => Err(UNHEALTHY.to_string()),
        None if foreign_host(port, instance) => Err(FOREIGN_HOST.to_string()),
        None => Err(NOT_READY.to_string()),
    }
}

/// Whether the port answers, but as another install: told apart from a host that never came up.
fn foreign_host(port: u16, instance: Option<&str>) -> bool {
    probe_health(port).is_some_and(|health| !same_install(health.instance.as_deref(), instance))
}

fn install(cli: &HostCli, startup: &Startup, data_dir: Option<&str>, lan: bool) -> Result<ServiceStatus, String> {
    startup.set(StartupState::Starting { message: INSTALLING });
    cli.install(data_dir, lan).map_err(|error| error.to_string())
}

fn confirm_takeover(app: &AppHandle) -> bool {
    app.dialog()
        .message(TAKEOVER_MESSAGE)
        .title(TAKEOVER_TITLE)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            TAKEOVER_ACCEPT.to_string(),
            TAKEOVER_DECLINE.to_string(),
        ))
        .blocking_show()
}

// The query tells the page it sits under the hidden title bar, so it keeps the top band free for the window controls.
fn host_url(port: u16) -> Result<Url, String> {
    Url::parse(&format!("{HOST_ORIGIN}:{port}/?shell=desktop")).map_err(|_| BAD_ADDRESS.to_string())
}

pub fn is_host_page(url: &Url) -> bool {
    url.as_str().starts_with(HOST_ORIGIN)
}

fn open_host(app: &AppHandle, port: u16) -> Result<(), String> {
    let mut url = host_url(port)?;
    if let Some(fragment) = crate::notifications::take_pending_chat() {
        url.set_fragment(Some(&fragment));
    }
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| WINDOW_MISSING.to_string())?;
    window.navigate(url).map_err(|_| WINDOW_MISSING.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_url_marks_the_page_as_running_in_the_desktop_shell() {
        let url = host_url(4317).expect("valid port");
        assert_eq!(url.as_str(), "http://127.0.0.1:4317/?shell=desktop");
        assert!(is_host_page(&url));
        assert!(!is_host_page(
            &Url::parse("tauri://localhost/index.html").expect("valid url")
        ));
    }
}
