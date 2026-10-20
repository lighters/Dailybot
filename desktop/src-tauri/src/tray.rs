//! Menu bar entry: host state, version, update status and checks, logs, uninstalling the background service
//! and quitting. The update entries are also in the app menu, since a menu bar icon can sit behind the notch.
//! Quitting only closes the client; the launchd host keeps running Routines.

use std::fs;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use tauri::image::Image;
use tauri::menu::{Menu, MenuEvent, MenuItem, MenuItemKind, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{include_image, App, AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::feed::{status_message, FeedError};
use crate::host::{probe_own_health, HostCli};
use crate::startup::{log_dir, payload_root};
use crate::{token, updater};

const TRAY_ID: &str = "dailybot";
/// Black on transparent: macOS tints a template image to match the menu bar.
const TRAY_ICON: Image<'static> = include_image!("icons/tray-template.png");
/// Right after "About Dailybot", where macOS apps put "Check for Updates…".
const APP_MENU_UPDATES_POSITION: usize = 1;
const HOST_REFRESH_INTERVAL: Duration = Duration::from_secs(15);
const OPEN_COMMAND: &str = "/usr/bin/open";

const MENU_STATUS: &str = "status";
const MENU_VERSION: &str = "version";
const MENU_UPDATE_STATUS: &str = "update-status";
const MENU_CHECK_UPDATES: &str = "check-updates";
const MENU_UPDATE_SETTINGS: &str = "update-settings";
const MENU_SETTINGS: &str = "settings";
const MENU_OPEN: &str = "open";
const MENU_LOGS: &str = "logs";
const MENU_UNINSTALL: &str = "uninstall";
const MENU_QUIT: &str = "quit";

const TOOLTIP: &str = "Dailybot";
const VERSION_PREFIX: &str = "版本 ";
const SETTINGS_WINDOW: &str = "settings";
const SETTINGS_PAGE: &str = "settings.html";
const SETTINGS_TITLE: &str = "更新设置";
const SETTINGS_WIDTH: f64 = 460.0;
const SETTINGS_HEIGHT: f64 = 380.0;
const UPDATE_CONFIGURED: &str = "自动更新：已设置令牌";
const CHECK_UPDATES_LABEL: &str = "检查更新";
const UPDATE_SETTINGS_LABEL: &str = "更新设置…";
const SETTINGS_LABEL: &str = "设置…";
const SETTINGS_SHORTCUT: &str = "CmdOrCtrl+,";
/// Opens the host page's own settings dialog; it follows the URL hash, so no IPC is needed.
const OPEN_WEB_SETTINGS: &str = "location.hash = '#settings/general'";
const OPEN_LABEL: &str = "打开 Dailybot";
const LOGS_LABEL: &str = "打开日志目录";
const UNINSTALL_LABEL: &str = "卸载后台服务…";
const QUIT_LABEL: &str = "退出";
const SETTINGS_FAILED: &str = "无法打开更新设置";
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
    update_status: MenuItem<Wry>,
    watching: AtomicBool,
}

pub fn build(app: &App) -> tauri::Result<()> {
    let status = MenuItem::with_id(app, MENU_STATUS, HostLabel::Starting.text(), false, None::<&str>)?;
    let version_text = format!("{VERSION_PREFIX}{}", app.package_info().version);
    let version = MenuItem::with_id(app, MENU_VERSION, version_text, false, None::<&str>)?;
    let update_status = MenuItem::with_id(app, MENU_UPDATE_STATUS, update_status_text(), false, None::<&str>)?;
    let check_updates = MenuItem::with_id(app, MENU_CHECK_UPDATES, CHECK_UPDATES_LABEL, true, None::<&str>)?;
    let update_settings = MenuItem::with_id(app, MENU_UPDATE_SETTINGS, UPDATE_SETTINGS_LABEL, true, None::<&str>)?;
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
            &update_status,
            &first_separator,
            &open,
            &logs,
            &check_updates,
            &update_settings,
            &second_separator,
            &uninstall,
            &quit,
        ],
    )?;
    // The tray's handler receives every menu event, so it also serves the app menu's update entries.
    TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .icon(TRAY_ICON)
        .icon_as_template(true)
        .tooltip(TOOLTIP)
        .show_menu_on_left_click(true)
        .on_menu_event(handle_menu)
        .build(app)?;
    app.manage(Tray {
        status,
        update_status,
        watching: AtomicBool::new(false),
    });
    Ok(())
}

/// The default macOS menu with 检查更新 and 更新设置… added to the Dailybot menu.
pub fn app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(app_submenu)) = menu.items()?.into_iter().next() {
        let check_updates = MenuItem::with_id(app, MENU_CHECK_UPDATES, CHECK_UPDATES_LABEL, true, None::<&str>)?;
        let update_settings = MenuItem::with_id(app, MENU_UPDATE_SETTINGS, UPDATE_SETTINGS_LABEL, true, None::<&str>)?;
        let settings = MenuItem::with_id(app, MENU_SETTINGS, SETTINGS_LABEL, true, Some(SETTINGS_SHORTCUT))?;
        app_submenu.insert_items(
            &[&check_updates, &update_settings, &settings],
            APP_MENU_UPDATES_POSITION,
        )?;
    }
    Ok(menu)
}

fn update_status_text() -> &'static str {
    if token::exists() {
        UPDATE_CONFIGURED
    } else {
        status_message(&FeedError::NoToken)
    }
}

/// After saving or clearing the token the line only states the token, so it must not stay clickable.
pub fn refresh_update_status(app: &AppHandle) {
    updater::forget_result_line(app);
    set_update_status(app, update_status_text(), false);
}

/// `actionable` turns the line into the "更新到 <版本>" entry that opens the update dialog.
pub fn set_update_status(app: &AppHandle, text: &str, actionable: bool) {
    if let Some(tray) = app.try_state::<Tray>() {
        let _ = tray.update_status.set_text(text);
        let _ = tray.update_status.set_enabled(actionable);
    }
}

pub fn set_host_label(app: &AppHandle, label: HostLabel) {
    if let Some(tray) = app.try_state::<Tray>() {
        let _ = tray.status.set_text(label.text());
    }
}

/// Keeps the status entry current once the host is up; started at most once per client run.
/// Another install's host on the port reads as stopped, never as ours running.
pub fn watch_host(app: &AppHandle, port: u16, instance: Option<String>) {
    let Some(tray) = app.try_state::<Tray>() else {
        return;
    };
    if tray.watching.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || loop {
        let label = match probe_own_health(port, instance.as_deref()) {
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
        MENU_UPDATE_STATUS => updater::open_prompt(app),
        MENU_CHECK_UPDATES => updater::check_now(app),
        MENU_UPDATE_SETTINGS => open_settings(app),
        MENU_SETTINGS => open_web_settings(app),
        MENU_UNINSTALL => {
            let app = app.clone();
            thread::spawn(move || uninstall(&app));
        }
        MENU_QUIT => app.exit(0),
        _ => {}
    }
}

fn open_web_settings(app: &AppHandle) {
    crate::show_main_window(app);
    let Some(window) = app.get_webview_window(crate::startup::MAIN_WINDOW) else {
        return;
    };
    // Before the host is up the window shows the local startup page, which has no settings.
    if window.url().is_ok_and(|url| crate::startup::is_host_page(&url)) {
        let _ = window.eval(OPEN_WEB_SETTINGS);
    }
}

pub fn open_settings(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let built = WebviewWindowBuilder::new(app, SETTINGS_WINDOW, WebviewUrl::App(SETTINGS_PAGE.into()))
        .title(SETTINGS_TITLE)
        .inner_size(SETTINGS_WIDTH, SETTINGS_HEIGHT)
        .resizable(false)
        .build();
    if built.is_err() {
        app.dialog()
            .message(SETTINGS_FAILED)
            .kind(MessageDialogKind::Error)
            .show(|_| {});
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
