//! The read-only GitHub token that lets the client find and download releases of the private repository.
//! It lives in a 0600 file in the updates directory, the same protection as the model keys in credentials.json.
//! The Keychain is not used: without an Apple team ID its "Always Allow" is tied to each build, so every update
//! asked again. Versions before that kept the token there; it is moved to the file once, on an actual update
//! check, which is the only moment a Keychain prompt is acceptable. Nothing here logs, returns or prefills it.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use security_framework::item::{ItemClass, ItemSearchOptions};
use security_framework::os::macos::passwords::find_generic_password;
use tauri::AppHandle;

use crate::tray;
use crate::updater::UPDATES_DIR;

const TOKEN_FILE: &str = "github-release-token";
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

fn token_path() -> Option<PathBuf> {
    std::env::home_dir().map(|home| home.join(UPDATES_DIR).join(TOKEN_FILE))
}

fn read_file(path: &Path) -> Option<String> {
    let contents = fs::read_to_string(path).ok()?;
    normalize(&contents).ok().map(str::to_string)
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

fn exists_in(path: &Path, legacy: &impl LegacyStore) -> bool {
    read_file(path).is_some() || legacy.present()
}

fn load_from(path: &Path, legacy: &impl LegacyStore) -> Option<String> {
    if let Some(token) = read_file(path) {
        return Some(token);
    }
    let token = legacy.read()?;
    // The item is deleted only once the file holds the token; otherwise the next check tries again.
    if write_file(path, &token).is_ok() {
        legacy.delete();
    }
    Some(token)
}

fn save_to(path: &Path, token: &str, legacy: &impl LegacyStore) -> Result<(), String> {
    let token = normalize(token)?;
    write_file(path, token).map_err(|_| SAVE_FAILED.to_string())?;
    // A stale Keychain token would otherwise come back if the file were removed by hand.
    legacy.delete();
    Ok(())
}

fn clear_in(path: &Path, legacy: &impl LegacyStore) {
    // A missing file already means "cleared"; any other failure leaves the status showing the token as set.
    let _ = fs::remove_file(path);
    legacy.delete();
}

pub fn exists() -> bool {
    token_path().is_some_and(|path| exists_in(&path, &Keychain))
}

/// Only an actual update check calls this.
pub fn load() -> Option<String> {
    load_from(&token_path()?, &Keychain)
}

pub fn save(token: &str) -> Result<(), String> {
    let path = token_path().ok_or(SAVE_FAILED)?;
    save_to(&path, token, &Keychain)
}

pub fn clear() {
    if let Some(path) = token_path() {
        clear_in(&path, &Keychain);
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
    use tempfile::TempDir;

    #[derive(Default)]
    struct FakeKeychain {
        token: RefCell<Option<String>>,
        reads: Cell<u32>,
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
        let path = token_file(&dir);
        let keychain = FakeKeychain::default();
        save_to(&path, "  ghp_example\n", &keychain).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "ghp_example");
        assert_eq!(mode(&path), 0o600);
        assert_eq!(mode(path.parent().unwrap()), 0o700);
        assert_eq!(
            fs::read_dir(path.parent().unwrap()).unwrap().count(),
            1,
            "no temp file is left"
        );
        assert_eq!(load_from(&path, &keychain), Some("ghp_example".to_string()));
        assert!(exists_in(&path, &keychain));
    }

    #[test]
    fn saving_replaces_an_old_file_and_retires_the_keychain_item() {
        let dir = tempfile::tempdir().unwrap();
        let path = token_file(&dir);
        let keychain = FakeKeychain::holding("ghp_old_keychain");
        save_to(&path, "ghp_first", &keychain).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        save_to(&path, "ghp_second", &keychain).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "ghp_second");
        assert_eq!(mode(&path), 0o600);
        assert!(!keychain.present());
        assert_eq!(keychain.reads.get(), 0);
    }

    #[test]
    fn blank_input_is_rejected_without_touching_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = token_file(&dir);
        assert_eq!(
            save_to(&path, " \n", &FakeKeychain::default()),
            Err(EMPTY_TOKEN.to_string())
        );
        assert!(!path.exists());
    }

    #[test]
    fn missing_or_blank_file_without_keychain_item_means_not_set() {
        let dir = tempfile::tempdir().unwrap();
        let path = token_file(&dir);
        let keychain = FakeKeychain::default();
        assert!(!exists_in(&path, &keychain));
        assert_eq!(load_from(&path, &keychain), None);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, " \n").unwrap();
        assert!(!exists_in(&path, &keychain));
        assert_eq!(load_from(&path, &keychain), None);
    }

    #[test]
    fn keychain_item_counts_as_set_without_reading_it() {
        let dir = tempfile::tempdir().unwrap();
        let keychain = FakeKeychain::holding("ghp_keychain");
        assert!(exists_in(&token_file(&dir), &keychain));
        assert_eq!(keychain.reads.get(), 0);
    }

    #[test]
    fn first_load_migrates_the_keychain_item_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = token_file(&dir);
        let keychain = FakeKeychain::holding("ghp_keychain");
        assert_eq!(load_from(&path, &keychain), Some("ghp_keychain".to_string()));
        assert_eq!(fs::read_to_string(&path).unwrap(), "ghp_keychain");
        assert_eq!(mode(&path), 0o600);
        assert!(
            !keychain.present(),
            "the keychain item is deleted after the file is written"
        );
        assert_eq!(load_from(&path, &keychain), Some("ghp_keychain".to_string()));
        assert_eq!(keychain.reads.get(), 1);
    }

    #[test]
    fn failed_migration_uses_the_keychain_token_and_keeps_the_item() {
        let dir = tempfile::tempdir().unwrap();
        // A plain file where the directory should be makes the write fail.
        let blocked = dir.path().join("Dailybot Updates");
        fs::write(&blocked, "not a directory").unwrap();
        let path = blocked.join("github-release-token");
        let keychain = FakeKeychain::holding("ghp_keychain");
        assert_eq!(load_from(&path, &keychain), Some("ghp_keychain".to_string()));
        assert!(keychain.present(), "kept so the next check retries the migration");
    }

    #[test]
    fn clearing_removes_the_file_and_the_keychain_item() {
        let dir = tempfile::tempdir().unwrap();
        let path = token_file(&dir);
        let keychain = FakeKeychain::default();
        save_to(&path, "ghp_example", &keychain).unwrap();
        *keychain.token.borrow_mut() = Some("ghp_keychain".to_string());
        clear_in(&path, &keychain);
        assert!(!path.exists());
        assert!(!keychain.present());
        assert!(!exists_in(&path, &keychain));
        clear_in(&path, &keychain);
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
