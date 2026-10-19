//! The read-only GitHub token that lets the client find and download releases of the private repository.
//! It lives in a 0600 file in the updates directory, the same protection as the model keys in credentials.json.
//! The Keychain is not used: without an Apple team ID its "Always Allow" is tied to each build, so every update
//! asked again. Versions before that kept the token there; it is moved to the file once, on an actual update
//! check, which is the only moment a Keychain prompt is acceptable. Nothing here logs, returns or prefills it.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use security_framework::item::{ItemClass, ItemSearchOptions};
use security_framework::os::macos::passwords::find_generic_password;
use tauri::AppHandle;

use crate::{tray, updater};

const TOKEN_FILE: &str = "github-release-token";
/// Present when reading or migrating the Keychain item failed; automatic checks then leave the Keychain alone.
const LEGACY_FAILED_FILE: &str = "keychain-token-failed";
const TEMP_SUFFIX: &str = ".tmp";
const DIR_MODE: u32 = 0o700;
const FILE_MODE: u32 = 0o600;
const KEYCHAIN_SERVICE: &str = "com.dailybot.desktop";
const KEYCHAIN_ACCOUNT: &str = "github-release-token";
const EMPTY_TOKEN: &str = "令牌不能为空";
const SAVE_FAILED: &str = "无法写入令牌文件，令牌没有保存";

/// Where versions before the file kept the token.
trait LegacyStore {
    /// Must not prompt: only the item's attributes are looked at.
    fn present(&self) -> bool;
    /// May show a Keychain prompt.
    fn read(&self) -> Option<String>;
    fn delete(&self);
}

struct Keychain;

impl Keychain {
    fn query() -> ItemSearchOptions {
        let mut query = ItemSearchOptions::new();
        query
            .class(ItemClass::generic_password())
            .service(KEYCHAIN_SERVICE)
            .account(KEYCHAIN_ACCOUNT)
            // Never raise an unlock dialog for a locked keychain.
            .skip_authenticated_items(true);
        query
    }
}

impl LegacyStore for Keychain {
    fn present(&self) -> bool {
        Keychain::query()
            .load_attributes(true)
            .search()
            .is_ok_and(|found| !found.is_empty())
    }

    fn read(&self) -> Option<String> {
        let (password, _) = find_generic_password(None, KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT).ok()?;
        let token = String::from_utf8(password.to_owned()).ok()?;
        normalize(&token).ok().map(str::to_string)
    }

    fn delete(&self) {
        // Best effort: an item left behind is only read again if the file goes missing.
        let _ = Keychain::query().delete();
    }
}

/// Pasted tokens often carry a trailing newline; an all-blank paste is rejected.
pub fn normalize(input: &str) -> Result<&str, &'static str> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        Err(EMPTY_TOKEN)
    } else {
        Ok(trimmed)
    }
}

/// Covers a run in which even the failure marker cannot be written.
static LEGACY_FAILED_THIS_RUN: AtomicBool = AtomicBool::new(false);

fn token_path() -> Option<PathBuf> {
    updater::updates_dir().map(|dir| dir.join(TOKEN_FILE))
}

fn read_file(path: &Path) -> Option<String> {
    let contents = fs::read_to_string(path).ok()?;
    // Best effort: a file loosened by hand is tightened again.
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(FILE_MODE));
    normalize(&contents).ok().map(str::to_string)
}

fn legacy_marker(path: &Path) -> PathBuf {
    path.with_file_name(LEGACY_FAILED_FILE)
}

fn legacy_failed(path: &Path, this_run: &AtomicBool) -> bool {
    this_run.load(Ordering::SeqCst) || legacy_marker(path).exists()
}

fn note_legacy_failure(path: &Path, this_run: &AtomicBool) {
    this_run.store(true, Ordering::SeqCst);
    let marker = legacy_marker(path);
    let _ = marker
        .parent()
        .map_or(Ok(()), fs::create_dir_all)
        .and_then(|()| fs::write(&marker, ""));
}

fn forget_legacy_failure(path: &Path, this_run: &AtomicBool) {
    this_run.store(false, Ordering::SeqCst);
    let _ = fs::remove_file(legacy_marker(path));
}

/// Written to a 0600 temp file and renamed, so neither a crash nor an old file's mode exposes the token.
fn write_file(path: &Path, token: &str) -> io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
    fs::create_dir_all(dir)?;
    fs::set_permissions(dir, fs::Permissions::from_mode(DIR_MODE))?;
    let mut temp_name = path.as_os_str().to_os_string();
    temp_name.push(TEMP_SUFFIX);
    let temp = PathBuf::from(temp_name);
    match fs::remove_file(&temp) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(FILE_MODE)
        .open(&temp)?;
    file.write_all(token.as_bytes())?;
    file.sync_all()?;
    fs::rename(&temp, path)
}

/// A Keychain item whose read already failed does not count: checks would only fail with "not set" anyway.
fn exists_in(path: &Path, legacy: &impl LegacyStore, this_run: &AtomicBool) -> bool {
    read_file(path).is_some() || (legacy.present() && !legacy_failed(path, this_run))
}

/// A declined or unmigratable Keychain read is remembered, so only a manual check prompts again.
fn load_from(path: &Path, legacy: &impl LegacyStore, this_run: &AtomicBool, manual: bool) -> Option<String> {
    if let Some(token) = read_file(path) {
        return Some(token);
    }
    if !legacy.present() || (!manual && legacy_failed(path, this_run)) {
        return None;
    }
    let Some(token) = legacy.read() else {
        note_legacy_failure(path, this_run);
        return None;
    };
    // The item is deleted only once the file holds the token; otherwise a manual check tries again.
    if write_file(path, &token).is_ok() {
        legacy.delete();
        forget_legacy_failure(path, this_run);
    } else {
        note_legacy_failure(path, this_run);
    }
    Some(token)
}

fn save_to(path: &Path, token: &str, legacy: &impl LegacyStore, this_run: &AtomicBool) -> Result<(), String> {
    let token = normalize(token)?;
    write_file(path, token).map_err(|_| SAVE_FAILED.to_string())?;
    // A stale Keychain token would otherwise come back if the file were removed by hand.
    legacy.delete();
    forget_legacy_failure(path, this_run);
    Ok(())
}

fn clear_in(path: &Path, legacy: &impl LegacyStore, this_run: &AtomicBool) {
    // A missing file already means "cleared"; any other failure leaves the status showing the token as set.
    let _ = fs::remove_file(path);
    legacy.delete();
    forget_legacy_failure(path, this_run);
}

pub fn exists() -> bool {
    token_path().is_some_and(|path| exists_in(&path, &Keychain, &LEGACY_FAILED_THIS_RUN))
}

/// Only an actual update check calls this; `manual` is a deliberate "检查更新".
pub fn load(manual: bool) -> Option<String> {
    load_from(&token_path()?, &Keychain, &LEGACY_FAILED_THIS_RUN, manual)
}

pub fn save(token: &str) -> Result<(), String> {
    let path = token_path().ok_or(SAVE_FAILED)?;
    save_to(&path, token, &Keychain, &LEGACY_FAILED_THIS_RUN)
}

pub fn clear() {
    if let Some(path) = token_path() {
        clear_in(&path, &Keychain, &LEGACY_FAILED_THIS_RUN);
    }
}

#[tauri::command]
pub fn token_configured() -> bool {
    exists()
}

#[tauri::command]
pub fn save_token(app: AppHandle, token: String) -> Result<bool, String> {
    save(&token)?;
    tray::refresh_update_status(&app);
    Ok(true)
}

#[tauri::command]
pub fn clear_token(app: AppHandle) -> bool {
    clear();
    tray::refresh_update_status(&app);
    exists()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::AtomicBool;
    use tempfile::TempDir;

    #[derive(Default)]
    struct FakeKeychain {
        token: RefCell<Option<String>>,
        reads: Cell<u32>,
        declines: bool,
    }

    impl FakeKeychain {
        fn holding(token: &str) -> Self {
            let keychain = FakeKeychain::default();
            *keychain.token.borrow_mut() = Some(token.to_string());
            keychain
        }
    }

    impl LegacyStore for FakeKeychain {
        fn present(&self) -> bool {
            self.token.borrow().is_some()
        }

        fn read(&self) -> Option<String> {
            self.reads.set(self.reads.get() + 1);
            if self.declines {
                return None;
            }
            self.token.borrow().clone()
        }

        fn delete(&self) {
            *self.token.borrow_mut() = None;
        }
    }

    fn token_file(dir: &TempDir) -> PathBuf {
        dir.path().join("Dailybot Updates").join("github-release-token")
    }

    fn mode(path: &Path) -> u32 {
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn saved_token_is_trimmed_private_and_loads_back() {
        let dir = tempfile::tempdir().unwrap();
        let run = AtomicBool::new(false);
        let path = token_file(&dir);
        let keychain = FakeKeychain::default();
        save_to(&path, "  ghp_example\n", &keychain, &run).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "ghp_example");
        assert_eq!(mode(&path), 0o600);
        assert_eq!(mode(path.parent().unwrap()), 0o700);
        assert_eq!(
            fs::read_dir(path.parent().unwrap()).unwrap().count(),
            1,
            "no temp file is left"
        );
        assert_eq!(
            load_from(&path, &keychain, &run, false),
            Some("ghp_example".to_string())
        );
        assert!(exists_in(&path, &keychain, &run));
    }

    #[test]
    fn saving_replaces_an_old_file_and_retires_the_keychain_item() {
        let dir = tempfile::tempdir().unwrap();
        let run = AtomicBool::new(false);
        let path = token_file(&dir);
        let keychain = FakeKeychain::holding("ghp_old_keychain");
        save_to(&path, "ghp_first", &keychain, &run).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        save_to(&path, "ghp_second", &keychain, &run).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "ghp_second");
        assert_eq!(mode(&path), 0o600);
        assert!(!keychain.present());
        assert_eq!(keychain.reads.get(), 0);
    }

    #[test]
    fn blank_input_is_rejected_without_touching_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let run = AtomicBool::new(false);
        let path = token_file(&dir);
        assert_eq!(
            save_to(&path, " \n", &FakeKeychain::default(), &run),
            Err(EMPTY_TOKEN.to_string())
        );
        assert!(!path.exists());
    }

    #[test]
    fn missing_or_blank_file_without_keychain_item_means_not_set() {
        let dir = tempfile::tempdir().unwrap();
        let run = AtomicBool::new(false);
        let path = token_file(&dir);
        let keychain = FakeKeychain::default();
        assert!(!exists_in(&path, &keychain, &run));
        assert_eq!(load_from(&path, &keychain, &run, false), None);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, " \n").unwrap();
        assert!(!exists_in(&path, &keychain, &run));
        assert_eq!(load_from(&path, &keychain, &run, false), None);
    }

    #[test]
    fn keychain_item_counts_as_set_without_reading_it() {
        let dir = tempfile::tempdir().unwrap();
        let run = AtomicBool::new(false);
        let keychain = FakeKeychain::holding("ghp_keychain");
        assert!(exists_in(&token_file(&dir), &keychain, &run));
        assert_eq!(keychain.reads.get(), 0);
    }

    #[test]
    fn first_load_migrates_the_keychain_item_once() {
        let dir = tempfile::tempdir().unwrap();
        let run = AtomicBool::new(false);
        let path = token_file(&dir);
        let keychain = FakeKeychain::holding("ghp_keychain");
        assert_eq!(
            load_from(&path, &keychain, &run, false),
            Some("ghp_keychain".to_string())
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "ghp_keychain");
        assert_eq!(mode(&path), 0o600);
        assert!(
            !keychain.present(),
            "the keychain item is deleted after the file is written"
        );
        assert_eq!(
            load_from(&path, &keychain, &run, false),
            Some("ghp_keychain".to_string())
        );
        assert_eq!(keychain.reads.get(), 1);
    }

    #[test]
    fn failed_migration_uses_the_keychain_token_and_keeps_the_item() {
        let dir = tempfile::tempdir().unwrap();
        let run = AtomicBool::new(false);
        // A plain file where the directory should be makes the write fail.
        let blocked = dir.path().join("Dailybot Updates");
        fs::write(&blocked, "not a directory").unwrap();
        let path = blocked.join("github-release-token");
        let keychain = FakeKeychain::holding("ghp_keychain");
        assert_eq!(
            load_from(&path, &keychain, &run, false),
            Some("ghp_keychain".to_string())
        );
        assert!(keychain.present(), "kept so the next check retries the migration");
    }

    #[test]
    fn a_declined_keychain_read_is_not_retried_by_automatic_checks() {
        let dir = tempfile::tempdir().unwrap();
        let run = AtomicBool::new(false);
        let path = token_file(&dir);
        let keychain = FakeKeychain {
            declines: true,
            ..FakeKeychain::holding("ghp_keychain")
        };
        assert!(exists_in(&path, &keychain, &AtomicBool::new(false)));
        assert_eq!(load_from(&path, &keychain, &run, false), None);
        assert_eq!(load_from(&path, &keychain, &run, false), None);
        assert_eq!(keychain.reads.get(), 1, "one prompt, not one per check");
        let next_launch = AtomicBool::new(false);
        assert_eq!(load_from(&path, &keychain, &next_launch, false), None);
        assert_eq!(keychain.reads.get(), 1, "remembered across launches");
        assert!(
            !exists_in(&path, &keychain, &next_launch),
            "the tray says not set instead of set-but-failing"
        );
        assert_eq!(load_from(&path, &keychain, &next_launch, true), None);
        assert_eq!(keychain.reads.get(), 2, "a manual check asks again");
    }

    #[test]
    fn a_migration_that_cannot_write_the_file_is_retried_only_manually_in_this_run() {
        let dir = tempfile::tempdir().unwrap();
        let run = AtomicBool::new(false);
        let blocked = dir.path().join("Dailybot Updates");
        fs::write(&blocked, "not a directory").unwrap();
        let path = blocked.join("github-release-token");
        let keychain = FakeKeychain::holding("ghp_keychain");
        assert_eq!(
            load_from(&path, &keychain, &run, false),
            Some("ghp_keychain".to_string())
        );
        assert_eq!(load_from(&path, &keychain, &run, false), None);
        assert_eq!(keychain.reads.get(), 1);
        assert_eq!(
            load_from(&path, &keychain, &run, true),
            Some("ghp_keychain".to_string())
        );
        assert_eq!(keychain.reads.get(), 2);
    }

    #[test]
    fn saving_forgets_an_earlier_keychain_failure() {
        let dir = tempfile::tempdir().unwrap();
        let run = AtomicBool::new(false);
        let path = token_file(&dir);
        let keychain = FakeKeychain {
            declines: true,
            ..FakeKeychain::holding("ghp_keychain")
        };
        load_from(&path, &keychain, &run, false);
        save_to(&path, "ghp_new", &keychain, &run).unwrap();
        assert!(!run.load(std::sync::atomic::Ordering::SeqCst));
        assert!(!path.with_file_name(LEGACY_FAILED_FILE).exists());
        assert_eq!(load_from(&path, &keychain, &run, false), Some("ghp_new".to_string()));
    }

    #[test]
    fn existing_loose_modes_are_tightened() {
        let dir = tempfile::tempdir().unwrap();
        let run = AtomicBool::new(false);
        let path = token_file(&dir);
        let folder = path.parent().unwrap();
        fs::create_dir_all(folder).unwrap();
        fs::set_permissions(folder, fs::Permissions::from_mode(0o755)).unwrap();
        let stale_temp = folder.join("github-release-token.tmp");
        fs::write(&stale_temp, "old").unwrap();
        fs::set_permissions(&stale_temp, fs::Permissions::from_mode(0o644)).unwrap();
        save_to(&path, "ghp_example", &FakeKeychain::default(), &run).unwrap();
        assert_eq!(mode(folder), 0o700);
        assert_eq!(mode(&path), 0o600);
        assert!(!stale_temp.exists());
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(
            load_from(&path, &FakeKeychain::default(), &run, false),
            Some("ghp_example".to_string())
        );
        assert_eq!(mode(&path), 0o600, "reading tightens a file loosened by hand");
    }

    #[test]
    fn clearing_removes_the_file_and_the_keychain_item() {
        let dir = tempfile::tempdir().unwrap();
        let run = AtomicBool::new(false);
        let path = token_file(&dir);
        let keychain = FakeKeychain::default();
        save_to(&path, "ghp_example", &keychain, &run).unwrap();
        *keychain.token.borrow_mut() = Some("ghp_keychain".to_string());
        clear_in(&path, &keychain, &run);
        assert!(!path.exists());
        assert!(!keychain.present());
        assert!(!exists_in(&path, &keychain, &run));
        clear_in(&path, &keychain, &run);
    }

    #[test]
    fn normalize_trims_pasted_whitespace() {
        assert_eq!(normalize("  ghp_example\n"), Ok("ghp_example"));
    }

    #[test]
    fn normalize_rejects_blank_input() {
        assert_eq!(normalize(" \n\t"), Err(EMPTY_TOKEN));
    }
}
