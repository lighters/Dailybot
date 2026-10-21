mod client_links;
mod feed;
mod host;
mod notifications;
mod progress;
mod startup;
#[cfg(target_os = "macos")]
mod titlebar;
mod token;
mod tray;
mod update_prompt;
mod update_state;
mod updater;
#[cfg(target_os = "macos")]
mod user_notifications;

use std::process::ExitCode;

use tauri::{AppHandle, Manager, RunEvent, WebviewWindowBuilder, WindowEvent};

use client_links::{client_action, ClientAction};

const LAUNCH_FAILED: &str = "Dailybot 无法启动";

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(startup::MAIN_WINDOW) {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

// The main window is built here rather than from the config alone so its navigation hook can answer the
// host page's client links (see client_links.rs) without giving the remote page any IPC.
fn build_main_window(app: &AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == startup::MAIN_WINDOW)
        .cloned()
        .ok_or(tauri::Error::WindowNotFound)?;
    let handle = app.clone();
    WebviewWindowBuilder::from_config(app, &config)?
        .on_navigation(move |url| match client_action(url) {
            Some(ClientAction::CheckUpdates) => {
                updater::check_now(&handle);
                false
            }
            Some(ClientAction::UpdateSettings) => {
                tray::open_settings(&handle);
                false
            }
            Some(ClientAction::NotificationSettings) => {
                client_links::open_notification_settings();
                false
            }
            None => true,
        })
        .build()
}

fn main() -> ExitCode {
    let built = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(startup::Startup::default())
        .manage(updater::Updates::default())
        .manage(progress::Progress::default())
        .manage(update_prompt::UpdatePrompt::default())
        .menu(tray::app_menu)
        .invoke_handler(tauri::generate_handler![
            startup::host_state,
            startup::retry_startup,
            token::token_configured,
            token::save_token,
            token::clear_token,
            progress::update_progress,
            progress::cancel_update,
            update_prompt::update_prompt,
            update_prompt::answer_update_prompt,
            update_prompt::open_update_notes
        ])
        .setup(|app| {
            #[cfg(target_os = "macos")]
            user_notifications::install(app.handle());
            tray::build(app)?;
            let window = build_main_window(app.handle())?;
            #[cfg(target_os = "macos")]
            titlebar::install_drag_strip(&window);
            startup::begin(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing only hides the window: the client stays in the menu bar and the host keeps running.
            match event {
                // The update prompt is the exception: closing it answers "稍后" and the window goes away.
                WindowEvent::CloseRequested { .. } if window.label() == update_prompt::PROMPT_WINDOW => {
                    update_prompt::answer(window.app_handle(), false);
                }
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = window.hide();
                }
                // Notifications may be off, so an update result waits for the app to come to the front.
                WindowEvent::Focused(true) => updater::show_result(window.app_handle()),
                _ => {}
            }
        })
        .build(tauri::generate_context!());
    let app = match built {
        Ok(app) => app,
        Err(error) => {
            eprintln!("{LAUNCH_FAILED}：{error}");
            return ExitCode::FAILURE;
        }
    };
    app.run(|app, event| {
        if let RunEvent::Reopen { .. } = event {
            show_main_window(app);
        }
    });
    ExitCode::SUCCESS
}
