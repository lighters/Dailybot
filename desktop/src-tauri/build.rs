// Declaring the app's commands makes them subject to capabilities, so only the bundled startup page may call them.
const COMMANDS: &[&str] = &["host_state", "retry_startup"];

fn main() {
    let manifest = tauri_build::AppManifest::new().commands(COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).expect("tauri-build failed");
}
