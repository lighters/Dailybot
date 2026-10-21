// Declaring the app's commands makes them subject to capabilities, so only the bundled local pages may call them.
const COMMANDS: &[&str] = &[
    "host_state",
    "retry_startup",
    "token_configured",
    "save_token",
    "clear_token",
    "update_progress",
    "cancel_update",
    "update_prompt",
    "answer_update_prompt",
    "open_update_notes",
];

fn main() {
    let manifest = tauri_build::AppManifest::new().commands(COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).expect("tauri-build failed");
}
