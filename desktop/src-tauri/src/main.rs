mod feed;
mod host;
mod startup;
mod token;
mod tray;
#[allow(dead_code)] // wired into the updater in the next task
mod update_state;

use std::process::ExitCode;

use tauri::{AppHandle, Manager, RunEvent, WindowEvent};

const LAUNCH_FAILED: &str = "Dailybot 无法启动";

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(startup::MAIN_WINDOW) {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn main() -> ExitCode {
    let built = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(startup::Startup::default())
        .invoke_handler(tauri::generate_handler![
            startup::host_state,
            startup::retry_startup,
            token::token_configured,
            token::save_token,
            token::clear_token
        ])
        .setup(|app| {
            tray::build(app)?;
            startup::begin(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing only hides the window: the client stays in the menu bar and the host keeps running.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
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
