//! Delivers plan results from the local host as macOS notifications. The host keeps the facts (pending, sent,
//! failed, seen); this side reports the permission, claims, posts and answers. The host hands a claim out once,
//! so a crash between posting and answering can lose the answer but never repeats a notification.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use std::thread;
use std::time::Duration;

use serde::Deserialize;
use tauri::{AppHandle, Manager};

use crate::startup::{is_host_page, MAIN_WINDOW};

/// How long a finished plan waits at most before its notification appears.
const POLL_INTERVAL: Duration = Duration::from_secs(5);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const HEADER_END: &str = "\r\n\r\n";
const STATUS_OK: &str = " 200 ";
const CLIENT_PATH: &str = "/api/notifications/client";
const CLAIM_PATH: &str = "/api/notifications/claim";
const ACK_PATH: &str = "/api/notifications/ack";
const PERMISSION_DENIED: &str = "permission-denied";
const SYSTEM_ERROR: &str = "system-error";

static STARTED: AtomicBool = AtomicBool::new(false);
/// A click that launched the client arrives before the host page is loaded; its chat opens with the page.
static PENDING_CHAT: Mutex<Option<String>> = Mutex::new(None);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Permission {
    Granted,
    Denied,
    NotDetermined,
    /// A build without a bundle identifier (the unbundled dev binary) cannot use UserNotifications.
    Unsupported,
}

impl Permission {
    fn wire(self) -> &'static str {
        match self {
            Permission::Granted => "granted",
            Permission::Denied => "denied",
            Permission::NotDetermined => "not-determined",
            Permission::Unsupported => "unsupported",
        }
    }
}

/// One notification to show; a summary stands for several records (`ids`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub ids: Vec<String>,
    pub title: String,
    pub body: String,
    pub bot_id: Option<String>,
}

#[derive(Deserialize)]
struct Report {
    pending: u32,
}

#[derive(Deserialize)]
struct Claim {
    items: Vec<Item>,
}

#[derive(Debug, PartialEq, Eq)]
enum Step {
    Wait,
    /// macOS asks the user once; claiming waits for the answer so a slow answer cannot make a claim look lost.
    AskPermission,
    Deliver,
}

fn next_step(permission: Permission, pending: u32) -> Step {
    match (permission, pending) {
        (_, 0) | (Permission::Unsupported, _) => Step::Wait,
        (Permission::NotDetermined, _) => Step::AskPermission,
        (Permission::Granted | Permission::Denied, _) => Step::Deliver,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Posted {
    Accepted,
    Refused,
    /// macOS never answered; the host marks the claim unknown instead of the client guessing.
    NoAnswer,
}

fn ack_body(ids: &[String], permission: Permission, posted: Option<Posted>) -> Option<String> {
    let (result, reason) = match (permission, posted) {
        (Permission::Denied, _) => ("failed", Some(PERMISSION_DENIED)),
        (_, Some(Posted::Accepted)) => ("sent", None),
        (_, Some(Posted::Refused)) => ("failed", Some(SYSTEM_ERROR)),
        (_, Some(Posted::NoAnswer) | None) => return None,
    };
    let mut body = serde_json::json!({ "ids": ids, "result": result });
    if let Some(reason) = reason {
        body["reason"] = reason.into();
    }
    Some(body.to_string())
}

/// The page opens the chat itself when its hash changes, as ⌘, opens Settings; the remote page gets no IPC.
fn open_chat_script(bot_id: &str) -> Option<String> {
    if bot_id.is_empty() {
        return None;
    }
    let literal = serde_json::to_string(bot_id).ok()?;
    Some(format!("location.hash = '#open/' + encodeURIComponent({literal})"))
}

/// A click on a notification: bring the window forward and, for a single plan result, open its chat.
pub fn open_chat(app: &AppHandle, bot_id: &str) {
    let handle = app.clone();
    let script = open_chat_script(bot_id);
    let bot_id = bot_id.to_string();
    let _ = app.run_on_main_thread(move || {
        crate::show_main_window(&handle);
        let Some(window) = handle.get_webview_window(MAIN_WINDOW) else {
            return;
        };
        let Some(script) = script else {
            return;
        };
        if window.url().is_ok_and(|url| is_host_page(&url)) {
            let _ = window.eval(&script);
        } else {
            *PENDING_CHAT.lock().unwrap_or_else(PoisonError::into_inner) = Some(bot_id);
        }
    });
}

/// The fragment the host page opens with, when a click arrived before it was loaded.
pub fn take_pending_chat() -> Option<String> {
    PENDING_CHAT
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
        .map(|bot_id| format!("open/{bot_id}"))
}

/// Starts delivering once the host is up; at most once per client run. Each round first checks that the host on the
/// port is still this install's, so another macOS user's notifications are never claimed or shown here.
pub fn start(port: u16, instance: Option<String>) {
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    thread::spawn(move || loop {
        if crate::host::probe_own_health(port, instance.as_deref()).is_some() {
            deliver_round(port);
        }
        thread::sleep(POLL_INTERVAL);
    });
}

fn deliver_round(port: u16) {
    let Some(permission) = system::permission() else {
        return;
    };
    let report = serde_json::json!({ "permission": permission.wire() }).to_string();
    let Some(pending) = call(port, "PUT", CLIENT_PATH, &report)
        .and_then(|body| serde_json::from_str::<Report>(&body).ok())
        .map(|report| report.pending)
    else {
        return;
    };
    match next_step(permission, pending) {
        Step::Wait => {}
        Step::AskPermission => system::request_permission(),
        Step::Deliver => {
            let Some(claim) =
                call(port, "POST", CLAIM_PATH, "{}").and_then(|body| serde_json::from_str::<Claim>(&body).ok())
            else {
                return;
            };
            for item in claim.items {
                let posted = (permission == Permission::Granted).then(|| system::post(&item));
                if let Some(body) = ack_body(&item.ids, permission, posted) {
                    let _ = call(port, "POST", ACK_PATH, &body);
                }
            }
        }
    }
}

fn request_text(port: u16, method: &str, path: &str, body: &str) -> String {
    // HTTP/1.0 keeps the reply unchunked and closes the connection. Fastify accepts the client's own origin.
    format!(
        "{method} {path} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )
}

fn response_body(response: &str) -> Option<String> {
    let (head, body) = response.split_once(HEADER_END)?;
    head.lines().next()?.contains(STATUS_OK).then(|| body.to_string())
}

/// Any connection or status problem counts as "no answer"; the next round tries again.
fn call(port: u16, method: &str, path: &str, body: &str) -> Option<String> {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut stream = TcpStream::connect_timeout(&address, REQUEST_TIMEOUT).ok()?;
    stream.set_read_timeout(Some(REQUEST_TIMEOUT)).ok()?;
    stream.set_write_timeout(Some(REQUEST_TIMEOUT)).ok()?;
    stream
        .write_all(request_text(port, method, path, body).as_bytes())
        .ok()?;
    let mut response = String::new();
    stream.read_to_string(&mut response).ok()?;
    response_body(&response)
}

#[cfg(target_os = "macos")]
use crate::user_notifications as system;

#[cfg(not(target_os = "macos"))]
mod system {
    use super::{Item, Permission, Posted};

    pub fn permission() -> Option<Permission> {
        Some(Permission::Unsupported)
    }

    pub fn request_permission() {}

    pub fn post(_item: &Item) -> Posted {
        Posted::Refused
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_pending_or_no_support_means_no_claim() {
        assert_eq!(next_step(Permission::Granted, 0), Step::Wait);
        assert_eq!(next_step(Permission::Unsupported, 3), Step::Wait);
    }

    #[test]
    fn an_undecided_permission_is_asked_before_anything_is_claimed() {
        assert_eq!(next_step(Permission::NotDetermined, 1), Step::AskPermission);
    }

    #[test]
    fn granted_and_denied_both_claim_so_the_host_records_the_outcome() {
        assert_eq!(next_step(Permission::Granted, 2), Step::Deliver);
        assert_eq!(next_step(Permission::Denied, 2), Step::Deliver);
    }

    #[test]
    fn answers_say_what_macos_did() {
        let ids = vec!["routine:t1".to_string()];
        assert_eq!(
            ack_body(&ids, Permission::Granted, Some(Posted::Accepted)).as_deref(),
            Some(r#"{"ids":["routine:t1"],"result":"sent"}"#)
        );
        assert_eq!(
            ack_body(&ids, Permission::Granted, Some(Posted::Refused)).as_deref(),
            Some(r#"{"ids":["routine:t1"],"reason":"system-error","result":"failed"}"#)
        );
        assert_eq!(
            ack_body(&ids, Permission::Denied, None).as_deref(),
            Some(r#"{"ids":["routine:t1"],"reason":"permission-denied","result":"failed"}"#)
        );
        assert_eq!(ack_body(&ids, Permission::Granted, Some(Posted::NoAnswer)), None);
    }

    #[test]
    fn claim_items_read_single_results_and_summaries() {
        let claim: Claim = serde_json::from_str(
            r#"{"items":[{"id":"routine:t1","ids":["routine:t1"],"title":"下班助手 · 下班提醒","body":"该下班了",
            "botId":"b1"},{"id":"group:a","ids":["a","b"],"title":"Dailybot","body":"有 4 条计划结果"}]}"#,
        )
        .expect("claim");
        assert_eq!(claim.items[0].bot_id.as_deref(), Some("b1"));
        assert_eq!(claim.items[1].bot_id, None);
        assert_eq!(claim.items[1].ids.len(), 2);
    }

    #[test]
    fn clicking_opens_the_chat_through_the_page_hash() {
        assert_eq!(
            open_chat_script("b1").as_deref(),
            Some(r#"location.hash = '#open/' + encodeURIComponent("b1")"#)
        );
        // A crafted id stays a string literal.
        assert_eq!(
            open_chat_script("x');alert(1);('").as_deref(),
            Some(r#"location.hash = '#open/' + encodeURIComponent("x');alert(1);('")"#)
        );
        assert_eq!(open_chat_script(""), None);
    }

    #[test]
    fn a_click_before_the_page_loaded_opens_its_chat_once_with_the_page() {
        *PENDING_CHAT.lock().unwrap_or_else(PoisonError::into_inner) = Some("b1".to_string());
        assert_eq!(take_pending_chat().as_deref(), Some("open/b1"));
        assert_eq!(take_pending_chat(), None);
    }

    #[test]
    fn requests_carry_the_client_origin_and_length() {
        let text = request_text(4317, "PUT", CLIENT_PATH, r#"{"permission":"granted"}"#);
        assert!(text.starts_with("PUT /api/notifications/client HTTP/1.0\r\nHost: 127.0.0.1:4317\r\n"));
        assert!(text.contains("Origin: http://127.0.0.1:4317\r\n"));
        assert!(text.ends_with("Content-Length: 24\r\n\r\n{\"permission\":\"granted\"}"));
    }

    #[test]
    fn only_a_200_answer_has_a_body() {
        assert_eq!(
            response_body("HTTP/1.1 200 OK\r\ncontent-type: x\r\n\r\n{\"pending\":1}").as_deref(),
            Some("{\"pending\":1}")
        );
        assert_eq!(response_body("HTTP/1.1 403 Forbidden\r\n\r\n{}"), None);
        assert_eq!(response_body("garbage"), None);
    }
}
