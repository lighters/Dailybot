// The remote host page has no IPC. The few client actions it may ask for are plain links with this scheme:
// the main window's navigation hook runs the action and cancels the navigation. Every action is one the menu
// bar already offers, so a link can never do more than a click in the menu could.

use tauri::Url;

const SCHEME: &str = "dailybot-client";

#[derive(Debug, PartialEq, Eq)]
pub enum ClientAction {
    CheckUpdates,
    UpdateSettings,
}

pub fn client_action(url: &Url) -> Option<ClientAction> {
    if url.scheme() != SCHEME {
        return None;
    }
    match url.host_str() {
        Some("check-updates") => Some(ClientAction::CheckUpdates),
        Some("update-settings") => Some(ClientAction::UpdateSettings),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn action(raw: &str) -> Option<ClientAction> {
        client_action(&Url::parse(raw).expect("valid url"))
    }

    #[test]
    fn client_links_name_only_the_menu_actions() {
        assert_eq!(
            action("dailybot-client://check-updates"),
            Some(ClientAction::CheckUpdates)
        );
        assert_eq!(
            action("dailybot-client://update-settings"),
            Some(ClientAction::UpdateSettings)
        );
        assert_eq!(action("dailybot-client://uninstall"), None);
        assert_eq!(action("http://127.0.0.1:4317/#settings/updates"), None);
        assert_eq!(action("https://check-updates/"), None);
    }
}
