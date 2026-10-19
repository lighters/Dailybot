//! Menu bar entry: host state, version, logs, uninstalling the background service and quitting.
//! Quitting only closes the client; the launchd host keeps running Routines.

use std::fs;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use tauri::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{App, AppHandle, Manager, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::host::{probe_health, HostCli};
use crate::startup::{log_dir, payload_root};

const TRAY_ID: &str = "dailybot";
const HOST_REFRESH_INTERVAL: Duration = Duration::from_secs(15);
const OPEN_COMMAND: &str = "/usr/bin/open";

const MENU_STATUS: &str = "status";
const MENU_VERSION: &str = "version";
const MENU_OPEN: &str = "open";
const MENU_LOGS: &str = "logs";
const MENU_UNINSTALL: &str = "uninstall";
const MENU_QUIT: &str = "quit";

const TOOLTIP: &str = "Dailybot";
const VERSION_PREFIX: &str = "版本 ";
const OPEN_LABEL: &str = "打开 Dailybot";
const LOGS_LABEL: &str = "打开日志目录";
const UNINSTALL_LABEL: &str = "卸载后台服务…";
const QUIT_LABEL: &str = "退出";
const LOGS_FAILED: &str = "无法打开日志目录";
const UNINSTALL_TITLE: &str = "卸载后台服务";
const UNINSTALL_MESSAGE: &str = "卸载后宿主停止运行，Routine 也不再执行；数据与日志会保留。确定卸载并退出 Dailybot？";
const UNINSTALL_ACCEPT: &str = "卸载";
const UNINSTALL_CANCEL: &str = "取消";
const UNINSTALLED_PREFIX: &str = "后台服务已卸载。数据仍保留在：";

#[derive(Clone, Copy)]
pub enum HostLabel {
    Starting,
    Running,
    Stopped,
    Failed,
}

impl HostLabel {
    fn text(self) -> &'static str {
        match self {
            HostLabel::Starting => "宿主：启动中",
            HostLabel::Running => "宿主：运行中",
            HostLabel::Stopped => "宿主：已停止",
            HostLabel::Failed => "宿主：异常",
        }
    }
}

struct Tray {
    status: MenuItem<Wry>,
    watching: AtomicBool,
}

pub fn build(app: &App) -> tauri::Result<()> {
    let status = MenuItem::with_id(app, MENU_STATUS, HostLabel::Starting.text(), false, None::<&str>)?;
    let version_text = format!("{VERSION_PREFIX}{}", app.package_info().version);
    let version = MenuItem::with_id(app, MENU_VERSION, version_text, false, None::<&str>)?;
    let open = MenuItem::with_id(app, MENU_OPEN, OPEN_LABEL, true, None::<&str>)?;
    let logs = MenuItem::with_id(app, MENU_LOGS, LOGS_LABEL, true, None::<&str>)?;
    let uninstall = MenuItem::with_id(app, MENU_UNINSTALL, UNINSTALL_LABEL, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, MENU_QUIT, QUIT_LABEL, true, None::<&str>)?;
    let first_separator = PredefinedMenuItem::separator(app)?;
    let second_separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(
        app,
        &[
            &status,
            &version,
            &first_separator,
            &open,
            &logs,
            &second_separator,
            &uninstall,
            &quit,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip(TOOLTIP)
        .show_menu_on_left_click(true)
        .on_menu_event(handle_menu);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    app.manage(Tray {
        status,
        watching: AtomicBool::new(false),
    });
    Ok(())
}

pub fn set_host_label(app: &AppHandle, label: HostLabel) {
    if let Some(tray) = app.try_state::<Tray>() {
        let _ = tray.status.set_text(label.text());
    }
}

/// Keeps the status entry current once the host is up; started at most once per client run.
pub fn watch_host(app: &AppHandle, port: u16) {
    let Some(tray) = app.try_state::<Tray>() else {
        return;
    };
    if tray.watching.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || loop {
        let label = match probe_health(port) {
            Some(health) if health.ok => HostLabel::Running,
            Some(_) => HostLabel::Failed,
            None => HostLabel::Stopped,
        };
        set_host_label(&app, label);
        thread::sleep(HOST_REFRESH_INTERVAL);
    });
}

fn handle_menu(app: &AppHandle, event: MenuEvent) {
    match event.id().as_ref() {
        MENU_OPEN => crate::show_main_window(app),
        MENU_LOGS => open_logs(app),
        MENU_UNINSTALL => {
            let app = app.clone();
            thread::spawn(move || uninstall(&app));
        }
        MENU_QUIT => app.exit(0),
        _ => {}
    }
}

fn open_logs(app: &AppHandle) {
    let opened = log_dir(app).is_some_and(|dir| {
        // The service creates this directory on install; create it so the entry also works before that.
        fs::create_dir_all(&dir).is_ok() && Command::new(OPEN_COMMAND).arg(&dir).spawn().is_ok()
    });
    if !opened {
        app.dialog()
            .message(LOGS_FAILED)
            .kind(MessageDialogKind::Error)
            .show(|_| {});
    }
}

fn uninstall(app: &AppHandle) {
    let confirmed = app
        .dialog()
        .message(UNINSTALL_MESSAGE)
        .title(UNINSTALL_TITLE)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            UNINSTALL_ACCEPT.to_string(),
            UNINSTALL_CANCEL.to_string(),
        ))
        .blocking_show();
    if !confirmed {
        return;
    }
    let result =
        payload_root(app).and_then(|root| HostCli::bundled(&root).uninstall().map_err(|error| error.to_string()));
    match result {
        Ok(data_dir) => {
            app.dialog()
                .message(format!("{UNINSTALLED_PREFIX}{data_dir}"))
                .title(UNINSTALL_TITLE)
                .blocking_show();
            app.exit(0);
        }
        Err(error) => {
            app.dialog()
                .message(error)
                .title(UNINSTALL_TITLE)
                .kind(MessageDialogKind::Error)
                .blocking_show();
        }
    }
}
