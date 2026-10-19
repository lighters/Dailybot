//! The read-only GitHub token that lets the client find and download releases of the private repository.
//! It lives only in the macOS Keychain; nothing here logs, returns or prefills its value.

use keyring::Entry;
use security_framework::item::{ItemClass, ItemSearchOptions};
use tauri::AppHandle;

use crate::tray;

const SERVICE: &str = "com.dailybot.desktop";
const ACCOUNT: &str = "github-release-token";
const EMPTY_TOKEN: &str = "令牌不能为空";
const SAVE_FAILED: &str = "无法写入钥匙串，令牌没有保存";

fn entry() -> Option<Entry> {
    Entry::new(SERVICE, ACCOUNT).ok()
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

/// Asks for the item's attributes only. Reading the secret needs Keychain authorization, which is bound to the
/// app's signature and so is asked again after every ad-hoc signed build; showing "令牌已设置" must not prompt.
/// Skipping authentication UI also keeps a locked keychain from raising an unlock dialog; any search error
/// reads as "not set".
pub fn exists() -> bool {
    ItemSearchOptions::new()
        .class(ItemClass::generic_password())
        .service(SERVICE)
        .account(ACCOUNT)
        .load_attributes(true)
        .skip_authenticated_items(true)
        .search()
        .is_ok_and(|found| !found.is_empty())
}

/// Reads the secret; only an actual update check calls this.
pub fn load() -> Option<String> {
    entry()?.get_password().ok().filter(|token| !token.is_empty())
}

pub fn save(token: &str) -> Result<(), String> {
    let token = normalize(token)?;
    let entry = entry().ok_or(SAVE_FAILED)?;
    entry.set_password(token).map_err(|_| SAVE_FAILED.to_string())
}

pub fn clear() {
    if let Some(entry) = entry() {
        // A missing item already means "cleared"; any other failure leaves the status line showing the token as set.
        let _ = entry.delete_credential();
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

    #[test]
    fn normalize_trims_pasted_whitespace() {
        assert_eq!(normalize("  ghp_example\n"), Ok("ghp_example"));
    }

    #[test]
    fn normalize_rejects_blank_input() {
        assert_eq!(normalize(" \n\t"), Err(EMPTY_TOKEN));
    }
}
