//! Startup decisions and the wrapper around the bundled service CLI.
//! The launchd logic stays in the TypeScript CLI; this side only runs it and decides what to ask for.

use std::fmt;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use serde::Deserialize;

const NODE_BINARY: &str = "node/bin/node";
const SERVICE_BIN: &str = "dist/server/service/bin.js";
const DMG_MOUNT_PREFIX: &str = "/Volumes/";
const TRANSLOCATION_MARKER: &str = "AppTranslocation";
// A host started before releases carried a version reports none; the host itself treats that as a dev build.
const UNVERSIONED_HOST: &str = "dev";
const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(250);
const HEALTH_REQUEST_TIMEOUT: Duration = Duration::from_secs(2);
// HTTP/1.0 keeps the reply unchunked and closes the connection, so the body is everything after the headers.
const HEALTH_REQUEST: &[u8] = b"GET /api/health HTTP/1.0\r\nHost: 127.0.0.1\r\nAccept: application/json\r\n\r\n";
const HEADER_END: &str = "\r\n\r\n";
const STATUS_OK: &str = " 200 ";

const UNREADABLE_MESSAGE: &str = "后台服务程序返回了无法识别的结果";
const SPAWN_MESSAGE: &str = "无法运行应用内的后台服务程序，请重新安装 Dailybot";

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    App,
    Repo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServiceStatus {
    pub installed: bool,
    pub running: bool,
    pub data_dir: String,
    pub lan: bool,
    pub port: u16,
    pub source: Source,
    pub payload_root: Option<String>,
    pub health_ok: bool,
    pub version: Option<String>,
    /// Which install this service's host serves; absent from CLIs that predate it.
    pub instance: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostError {
    /// The CLI's own readable Chinese error, shown as is.
    Cli(String),
    Unreadable,
    Spawn,
}

impl fmt::Display for HostError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            HostError::Cli(message) => f.write_str(message),
            HostError::Unreadable => f.write_str(UNREADABLE_MESSAGE),
            HostError::Spawn => f.write_str(SPAWN_MESSAGE),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartupDecision {
    Ready,
    /// This app's own service definition is installed but stopped: start it rather than reinstall the same config.
    Start,
    Install {
        data_dir: Option<String>,
        lan: bool,
    },
    ConfirmTakeover {
        data_dir: String,
        lan: bool,
    },
    NeedsMove,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HealthSummary {
    pub ok: bool,
    pub version: String,
    /// Unfinished tasks; a host from before this field existed reports none, which means unknown, not zero.
    pub active_tasks: Option<u64>,
    /// Which install answered; absent from hosts that predate it.
    pub instance: Option<String>,
}

#[derive(Deserialize)]
struct Failure {
    error: String,
}

#[derive(Deserialize)]
struct StatusReply {
    status: RawStatus,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UninstallReply {
    data_dir: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawStatus {
    installed: bool,
    running: bool,
    data_dir: String,
    lan: bool,
    port: u16,
    source: Source,
    #[serde(default)]
    payload_root: Option<String>,
    version: Option<RawVersion>,
    health: Option<RawHealthOk>,
    #[serde(default)]
    instance: Option<String>,
}

#[derive(Deserialize)]
struct RawVersion {
    version: String,
}

#[derive(Deserialize)]
struct RawHealthOk {
    ok: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawHealth {
    ok: bool,
    version: Option<RawVersion>,
    #[serde(default)]
    active_tasks: Option<u64>,
    #[serde(default)]
    instance: Option<String>,
}

impl From<RawStatus> for ServiceStatus {
    fn from(raw: RawStatus) -> Self {
        ServiceStatus {
            installed: raw.installed,
            running: raw.running,
            data_dir: raw.data_dir,
            lan: raw.lan,
            port: raw.port,
            source: raw.source,
            payload_root: raw.payload_root,
            health_ok: raw.health.is_some_and(|health| health.ok),
            version: raw.version.map(|version| version.version),
            instance: raw.instance,
        }
    }
}

/// Reads a `--json` reply: `{"ok":true,...}` becomes `T`, `{"ok":false,"error":...}` becomes `HostError::Cli`.
fn parse_reply<T: DeserializeOwned>(json: &str) -> Result<T, HostError> {
    let value: serde_json::Value = serde_json::from_str(json.trim()).map_err(|_| HostError::Unreadable)?;
    match value.get("ok").and_then(serde_json::Value::as_bool) {
        Some(true) => serde_json::from_value(value).map_err(|_| HostError::Unreadable),
        Some(false) => {
            let failure: Failure = serde_json::from_value(value).map_err(|_| HostError::Unreadable)?;
            Err(HostError::Cli(failure.error))
        }
        None => Err(HostError::Unreadable),
    }
}

pub fn parse_status(json: &str) -> Result<ServiceStatus, HostError> {
    parse_reply::<StatusReply>(json).map(|reply| reply.status.into())
}

pub fn decide_startup(status: Option<&ServiceStatus>, payload_root: &Path) -> StartupDecision {
    // Running from the disk image or a translocated copy would point launchd at a path that disappears.
    let inside_dmg = payload_root.starts_with(DMG_MOUNT_PREFIX);
    if inside_dmg || payload_root.to_string_lossy().contains(TRANSLOCATION_MARKER) {
        return StartupDecision::NeedsMove;
    }
    let Some(status) = status.filter(|status| status.installed) else {
        return StartupDecision::Install {
            data_dir: None,
            lan: false,
        };
    };
    let data_dir = status.data_dir.clone();
    if status.source == Source::Repo {
        return StartupDecision::ConfirmTakeover {
            data_dir,
            lan: status.lan,
        };
    }
    let ours = status.payload_root.as_deref().map(Path::new) == Some(payload_root);
    if ours {
        return if status.running {
            StartupDecision::Ready
        } else {
            StartupDecision::Start
        };
    }
    StartupDecision::Install {
        data_dir: Some(data_dir),
        lan: status.lan,
    }
}

/// Polls until the host reports healthy; on timeout returns the last answer, if any, so callers can tell
/// "unhealthy" from "never answered".
pub fn wait_healthy(
    port: u16,
    timeout: Duration,
    probe: impl Fn(u16) -> Option<HealthSummary>,
) -> Option<HealthSummary> {
    let deadline = Instant::now() + timeout;
    let mut last = None;
    loop {
        if let Some(summary) = probe(port) {
            if summary.ok {
                return Some(summary);
            }
            last = Some(summary);
        }
        let now = Instant::now();
        if now >= deadline {
            return last;
        }
        thread::sleep(HEALTH_POLL_INTERVAL.min(deadline - now));
    }
}

fn parse_health_response(response: &str) -> Option<HealthSummary> {
    let (head, body) = response.split_once(HEADER_END)?;
    if !head.lines().next()?.contains(STATUS_OK) {
        return None;
    }
    let health: RawHealth = serde_json::from_str(body).ok()?;
    let version = health
        .version
        .map_or_else(|| UNVERSIONED_HOST.to_string(), |version| version.version);
    Some(HealthSummary {
        ok: health.ok,
        version,
        active_tasks: health.active_tasks,
        instance: health.instance,
    })
}

/// Ports are machine-wide, so the host on this install's port may be another macOS user's. A host is ours unless
/// both sides name an install and the names differ; a host or CLI from before instances existed is trusted as before.
pub fn same_install(found: Option<&str>, expected: Option<&str>) -> bool {
    match (found, expected) {
        (Some(found), Some(expected)) => found == expected,
        _ => true,
    }
}

/// Like `probe_health`, but another install's host counts as no answer, so it is never opened as ours.
pub fn probe_own_health(port: u16, expected: Option<&str>) -> Option<HealthSummary> {
    probe_health(port).filter(|summary| same_install(summary.instance.as_deref(), expected))
}

/// Asks the local host for `/api/health`; any connection or format problem counts as "no answer".
pub fn probe_health(port: u16) -> Option<HealthSummary> {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut stream = TcpStream::connect_timeout(&address, HEALTH_REQUEST_TIMEOUT).ok()?;
    stream.set_read_timeout(Some(HEALTH_REQUEST_TIMEOUT)).ok()?;
    stream.set_write_timeout(Some(HEALTH_REQUEST_TIMEOUT)).ok()?;
    stream.write_all(HEALTH_REQUEST).ok()?;
    let mut response = String::new();
    stream.read_to_string(&mut response).ok()?;
    parse_health_response(&response)
}

pub struct HostCli {
    pub node: PathBuf,
    pub bin: PathBuf,
}

impl HostCli {
    pub fn bundled(payload_root: &Path) -> Self {
        HostCli {
            node: payload_root.join(NODE_BINARY),
            bin: payload_root.join(SERVICE_BIN),
        }
    }

    pub fn status(&self) -> Result<ServiceStatus, HostError> {
        parse_status(&self.run(&["status"])?)
    }

    /// Never imports dev data: the client keeps whatever data directory the service already used.
    pub fn install(&self, data_dir: Option<&str>, lan: bool) -> Result<ServiceStatus, HostError> {
        let mut args = vec!["install", "--no-import"];
        if let Some(data_dir) = data_dir {
            args.extend(["--data-dir", data_dir]);
        }
        if lan {
            args.push("--lan");
        }
        parse_status(&self.run(&args)?)
    }

    pub fn start(&self) -> Result<ServiceStatus, HostError> {
        parse_status(&self.run(&["start"])?)
    }

    /// Waits for the service to exit (up to the definition's ExitTimeOut) and unloads it, so it stays stopped.
    pub fn stop(&self) -> Result<ServiceStatus, HostError> {
        parse_status(&self.run(&["stop"])?)
    }

    /// Returns the data directory the service used, which uninstall keeps.
    pub fn uninstall(&self) -> Result<String, HostError> {
        parse_reply::<UninstallReply>(&self.run(&["uninstall"])?).map(|reply| reply.data_dir)
    }

    fn run(&self, args: &[&str]) -> Result<String, HostError> {
        let output = Command::new(&self.node)
            .arg(&self.bin)
            .args(args)
            .arg("--json")
            .stdin(Stdio::null())
            .output()
            .map_err(|_| HostError::Spawn)?;
        // The CLI prints its JSON reply on stdout for success and failure alike, so the exit code adds nothing.
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAYLOAD: &str = "/Applications/Dailybot.app/Contents/Resources/host";
    const CUSTOM_DATA_DIR: &str = "/Users/x/Library/Application Support/Dailybot/personal env";

    fn status_json(source: &str, payload_root: &str, running: bool) -> String {
        format!(
            r#"{{"ok":true,"status":{{"installed":true,"running":{running},"pid":42,"lastExitCode":null,
            "port":4317,"dataDir":"{CUSTOM_DATA_DIR}","lan":true,"source":"{source}","payloadRoot":"{payload_root}",
            "version":{{"version":"0.20261019.0","commit":"abc1234","builtAt":"2026-10-19T00:00:00.000Z","dirty":false}},
            "builtVersion":null,"restartNeeded":false,
            "health":{{"ok":true,"reasons":[],"version":null,"schemaVersion":1,"uptimeSec":5,"activeTasks":0,
            "scheduler":{{"routineTickAt":null,"dispatcherTickAt":null}}}},
            "logs":{{"stdout":"/l/host.log","stderr":"/l/host.err.log"}},"problems":[]}}}}"#
        )
    }

    fn status(source: Source, payload_root: Option<&str>, running: bool) -> ServiceStatus {
        ServiceStatus {
            installed: true,
            running,
            data_dir: CUSTOM_DATA_DIR.to_string(),
            lan: true,
            port: 4317,
            source,
            payload_root: payload_root.map(str::to_string),
            health_ok: running,
            version: None,
            instance: None,
        }
    }

    #[test]
    fn parse_status_reads_cli_json() {
        let parsed = parse_status(&status_json("app", PAYLOAD, true)).expect("valid status");
        assert_eq!(
            parsed,
            ServiceStatus {
                installed: true,
                running: true,
                data_dir: CUSTOM_DATA_DIR.to_string(),
                lan: true,
                port: 4317,
                source: Source::App,
                payload_root: Some(PAYLOAD.to_string()),
                health_ok: true,
                version: Some("0.20261019.0".to_string()),
                instance: None,
            }
        );
    }

    #[test]
    fn parse_status_reads_a_service_that_is_not_installed() {
        let json = r#"{"ok":true,"status":{"installed":false,"running":false,"pid":null,"lastExitCode":null,
            "port":4317,"dataDir":"/d","lan":false,"source":"app","payloadRoot":null,"version":null,
            "builtVersion":null,"restartNeeded":false,"health":null,"logs":{"stdout":"a","stderr":"b"},"problems":[]}}"#;
        let parsed = parse_status(json).expect("valid status");
        assert!(!parsed.installed);
        assert_eq!(parsed.payload_root, None);
        assert!(!parsed.health_ok);
        assert_eq!(parsed.version, None);
    }

    #[test]
    fn cli_error_json_becomes_cli_error() {
        let parsed = parse_status(r#"{"ok":false,"error":"端口 4317 已被其他程序占用"}"#);
        assert_eq!(parsed, Err(HostError::Cli("端口 4317 已被其他程序占用".to_string())));
    }

    #[test]
    fn non_json_output_is_unreadable() {
        assert_eq!(parse_status("Segmentation fault"), Err(HostError::Unreadable));
    }

    #[test]
    fn decide_needs_move_inside_dmg_or_translocation() {
        let dmg = Path::new("/Volumes/Dailybot/Dailybot.app/Contents/Resources/host");
        let translocated =
            Path::new("/private/var/folders/xy/T/AppTranslocation/1234/d/Dailybot.app/Contents/Resources/host");
        let installed = status(Source::App, Some(PAYLOAD), true);
        assert_eq!(decide_startup(Some(&installed), dmg), StartupDecision::NeedsMove);
        assert_eq!(decide_startup(None, translocated), StartupDecision::NeedsMove);
    }

    #[test]
    fn decide_install_with_defaults_when_not_installed() {
        let mut missing = status(Source::App, None, false);
        missing.installed = false;
        let expected = StartupDecision::Install {
            data_dir: None,
            lan: false,
        };
        assert_eq!(decide_startup(Some(&missing), Path::new(PAYLOAD)), expected);
        assert_eq!(decide_startup(None, Path::new(PAYLOAD)), expected);
    }

    #[test]
    fn decide_takeover_keeps_custom_data_dir_with_spaces() {
        let repo = status(Source::Repo, Some("/Users/x/Dev/Dailybot"), true);
        assert_eq!(
            decide_startup(Some(&repo), Path::new(PAYLOAD)),
            StartupDecision::ConfirmTakeover {
                data_dir: CUSTOM_DATA_DIR.to_string(),
                lan: true
            },
        );
    }

    #[test]
    fn decide_ready_when_running_from_this_payload() {
        let running = status(Source::App, Some(PAYLOAD), true);
        assert_eq!(
            decide_startup(Some(&running), Path::new(PAYLOAD)),
            StartupDecision::Ready
        );
    }

    #[test]
    fn decide_start_when_this_payload_is_installed_but_stopped() {
        let stopped = status(Source::App, Some(PAYLOAD), false);
        assert_eq!(
            decide_startup(Some(&stopped), Path::new(PAYLOAD)),
            StartupDecision::Start
        );
    }

    #[test]
    fn decide_install_keeps_settings_when_another_app_copy_hosts() {
        let other = status(
            Source::App,
            Some("/Users/x/Downloads/Dailybot.app/Contents/Resources/host"),
            true,
        );
        assert_eq!(
            decide_startup(Some(&other), Path::new(PAYLOAD)),
            StartupDecision::Install {
                data_dir: Some(CUSTOM_DATA_DIR.to_string()),
                lan: true
            },
        );
    }

    #[test]
    fn wait_healthy_gives_up_after_timeout() {
        let started = std::time::Instant::now();
        let result = wait_healthy(4317, Duration::from_millis(200), |_| None);
        assert_eq!(result, None);
        assert!(started.elapsed() >= Duration::from_millis(200));
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn wait_healthy_returns_once_the_host_reports_ok() {
        let calls = std::cell::Cell::new(0);
        let result = wait_healthy(4317, Duration::from_secs(5), |port| {
            calls.set(calls.get() + 1);
            assert_eq!(port, 4317);
            let ok = calls.get() >= 2;
            Some(HealthSummary {
                ok,
                version: "dev".to_string(),
                active_tasks: None,
                instance: None,
            })
        });
        assert_eq!(
            result,
            Some(HealthSummary {
                ok: true,
                version: "dev".to_string(),
                active_tasks: None,
                instance: None,
            })
        );
        assert_eq!(calls.get(), 2);
    }

    #[test]
    fn health_response_reads_ok_and_version() {
        let response = "HTTP/1.0 200 OK\r\ncontent-type: application/json\r\n\r\n\
            {\"ok\":false,\"reasons\":[\"x\"],\"version\":{\"version\":\"0.20261019.1\"},\"activeTasks\":2}";
        let expected = HealthSummary {
            ok: false,
            version: "0.20261019.1".to_string(),
            active_tasks: Some(2),
            instance: None,
        };
        assert_eq!(parse_health_response(response), Some(expected));
    }

    #[test]
    fn health_response_without_version_reads_as_dev() {
        let response = "HTTP/1.0 200 OK\r\n\r\n{\"ok\":true,\"version\":null}";
        assert_eq!(
            parse_health_response(response),
            Some(HealthSummary {
                ok: true,
                version: "dev".to_string(),
                active_tasks: None,
                instance: None,
            })
        );
    }

    #[test]
    fn health_response_with_error_status_is_no_answer() {
        assert_eq!(
            parse_health_response("HTTP/1.0 503 Service Unavailable\r\n\r\n{\"ok\":true}"),
            None
        );
    }

    #[test]
    fn uninstall_reply_reads_the_kept_data_dir() {
        let json = r#"{"ok":true,"removed":true,"dataDir":"/d/personal env","logDir":"/l"}"#;
        let reply = parse_reply::<UninstallReply>(json).expect("valid reply");
        assert_eq!(reply.data_dir, "/d/personal env");
    }

    #[test]
    fn another_installs_host_is_not_ours_but_an_older_host_or_cli_still_is() {
        assert!(same_install(Some("abc"), Some("abc")));
        assert!(!same_install(Some("someone-else"), Some("abc")));
        assert!(same_install(None, Some("abc")));
        assert!(same_install(Some("abc"), None));
    }

    #[test]
    fn health_and_status_carry_the_install_instance() {
        let response = "HTTP/1.0 200 OK\r\n\r\n{\"ok\":true,\"version\":null,\"instance\":\"abc\"}";
        assert_eq!(
            parse_health_response(response).and_then(|h| h.instance),
            Some("abc".to_string())
        );
        let json = r#"{"ok":true,"status":{"installed":true,"running":true,"pid":1,"lastExitCode":null,
            "port":4319,"dataDir":"/d","instance":"abc","lan":false,"source":"app","payloadRoot":null,"version":null,
            "builtVersion":null,"restartNeeded":false,"health":null,"logs":{"stdout":"a","stderr":"b"},"problems":[]}}"#;
        let parsed = parse_status(json).expect("valid status");
        assert_eq!(parsed.instance.as_deref(), Some("abc"));
        assert_eq!(parsed.port, 4319);
    }

    #[test]
    fn waiting_for_our_host_ignores_another_installs_healthy_host() {
        let foreign = HealthSummary {
            ok: true,
            version: "dev".to_string(),
            active_tasks: None,
            instance: Some("someone-else".to_string()),
        };
        let result = wait_healthy(4317, Duration::from_millis(200), |_| {
            Some(foreign.clone()).filter(|summary| same_install(summary.instance.as_deref(), Some("ours")))
        });
        assert_eq!(result, None);
    }
}
