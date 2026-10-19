//! File-system side of the update flow: data snapshots, the previous-app copy, the pending-update marker
//! and the decision taken when the app starts after an update. No Tauri dependency, so it is testable alone.

use std::fs;
use std::io;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const UPDATE_SNAPSHOT_KEEP: usize = 3;
const MARKER_FILE: &str = "pending-update.json";
const FAILED_VERSION_FILE: &str = "failed-version";
const RESULT_FILE: &str = "update-result.json";
const SNAPSHOTS_DIR: &str = "snapshots";
const SNAPSHOT_PREFIX: &str = "pre-";
const PARTIAL_PREFIX: &str = ".partial-";
const PREVIOUS_APP_DIR: &str = "previous-app";
const APP_BUNDLE: &str = "Dailybot.app";
const FAILED_PREFIX: &str = "failed-";
const RESTORING_INFIX: &str = ".restoring-";
const ROLLBACK_INFIX: &str = ".rollback-";
const REPLACED_INFIX: &str = ".replaced-";
const SNAPSHOT_MODE: u32 = 0o700;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Phase {
    Prepared,
    Installed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pending {
    pub target: String,
    pub previous: String,
    pub data_dir: PathBuf,
    pub snapshot: PathBuf,
    pub phase: Phase,
    pub rolled_back: bool,
    /// Where the rollback moved the data the failed version left behind; markers from before it existed have none.
    #[serde(default)]
    pub kept: Option<PathBuf>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum StartupAction {
    None,
    Confirm(Pending),
    ResumeOld(Pending),
    Rollback(Pending),
    RolledBack(Pending),
    /// The rollback ran but the new version is still the one running: the previous app never took over.
    RollbackIncomplete(Pending),
}

pub fn on_startup(pending: Option<Pending>, running_version: &str) -> StartupAction {
    let Some(pending) = pending else {
        return StartupAction::None;
    };
    if pending.rolled_back && running_version == pending.previous {
        StartupAction::RolledBack(pending)
    } else if pending.rolled_back && running_version == pending.target {
        StartupAction::RollbackIncomplete(pending)
    } else if pending.phase == Phase::Prepared && running_version == pending.previous {
        StartupAction::ResumeOld(pending)
    } else if running_version == pending.target {
        StartupAction::Confirm(pending)
    } else {
        StartupAction::Rollback(pending)
    }
}

pub fn marker_path(updates_root: &Path) -> PathBuf {
    updates_root.join(MARKER_FILE)
}

pub fn read_pending(updates_root: &Path) -> io::Result<Option<Pending>> {
    match fs::read(marker_path(updates_root)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Written to a temp file and renamed, so a crash never leaves a half-written file.
fn write_json(updates_root: &Path, name: &str, value: &impl Serialize) -> io::Result<()> {
    fs::create_dir_all(updates_root)?;
    let bytes = serde_json::to_vec_pretty(value).map_err(io::Error::other)?;
    let temp = updates_root.join(format!("{name}.tmp"));
    fs::write(&temp, bytes)?;
    fs::rename(temp, updates_root.join(name))
}

fn remove_file_if_exists(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

pub fn write_pending(updates_root: &Path, pending: &Pending) -> io::Result<()> {
    write_json(updates_root, MARKER_FILE, pending)
}

pub fn clear_pending(updates_root: &Path) -> io::Result<()> {
    remove_file_if_exists(&marker_path(updates_root))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Outcome {
    Updated,
    RolledBack,
    RollbackIncomplete,
    ApplyFailed,
}

/// The last update outcome the user has not seen yet. Notifications may be turned off, so it is kept on disk
/// until a dialog has shown it; a newer outcome replaces an unseen older one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateResult {
    pub outcome: Outcome,
    pub version: String,
    pub message: String,
}

pub fn write_result(updates_root: &Path, result: &UpdateResult) -> io::Result<()> {
    write_json(updates_root, RESULT_FILE, result)
}

/// An unreadable file only loses a message, so it reads as nothing to show.
pub fn read_result(updates_root: &Path) -> Option<UpdateResult> {
    let bytes = fs::read(updates_root.join(RESULT_FILE)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn clear_result(updates_root: &Path) -> io::Result<()> {
    remove_file_if_exists(&updates_root.join(RESULT_FILE))
}

/// After a dialog showed `shown`: a newer result written meanwhile stays for the next activation.
pub fn clear_result_if_shown(updates_root: &Path, shown: &UpdateResult) {
    if read_result(updates_root).as_ref() == Some(shown) {
        let _ = clear_result(updates_root);
    }
}

/// The version whose update was rolled back; automatic checks stop offering it until it succeeds.
pub fn failed_version(updates_root: &Path) -> Option<String> {
    let version = fs::read_to_string(updates_root.join(FAILED_VERSION_FILE)).ok()?;
    Some(version.trim().to_string()).filter(|version| !version.is_empty())
}

pub fn record_failed_version(updates_root: &Path, version: &str) -> io::Result<()> {
    fs::create_dir_all(updates_root)?;
    let temp = updates_root.join(format!("{FAILED_VERSION_FILE}.tmp"));
    fs::write(&temp, version)?;
    fs::rename(temp, updates_root.join(FAILED_VERSION_FILE))
}

pub fn clear_failed_version(updates_root: &Path) -> io::Result<()> {
    remove_file_if_exists(&updates_root.join(FAILED_VERSION_FILE))
}

/// Recursive copy that keeps permission bits and copies symlinks as symlinks (app bundles rely on them).
fn copy_tree(source: &Path, destination: &Path) -> io::Result<()> {
    fs::create_dir(destination)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let target = destination.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            symlink(fs::read_link(entry.path())?, &target)?;
        } else if kind.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), &target)?;
        }
    }
    let mode = fs::metadata(source)?.permissions().mode();
    fs::set_permissions(destination, fs::Permissions::from_mode(mode))
}

fn remove_if_exists(path: &Path) -> io::Result<()> {
    match fs::remove_dir_all(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

fn snapshot_name(target: &str, now: &str) -> String {
    format!("{SNAPSHOT_PREFIX}{target}-{now}")
}

/// Where `snapshot_data_dir` will put the snapshot, so the marker can name it before the copy starts.
pub fn snapshot_path(updates_root: &Path, target: &str, now: &str) -> PathBuf {
    updates_root.join(SNAPSHOTS_DIR).join(snapshot_name(target, now))
}

/// `now` must be filesystem-safe and sortable (for example 20261019T143000Z).
pub fn snapshot_data_dir(data_dir: &Path, updates_root: &Path, target: &str, now: &str) -> io::Result<PathBuf> {
    let snapshots = updates_root.join(SNAPSHOTS_DIR);
    fs::create_dir_all(&snapshots)?;
    let partial = snapshots.join(format!("{PARTIAL_PREFIX}{}", snapshot_name(target, now)));
    remove_if_exists(&partial)?;
    copy_tree(data_dir, &partial)?;
    fs::set_permissions(&partial, fs::Permissions::from_mode(SNAPSHOT_MODE))?;
    let finished = snapshot_path(updates_root, target, now);
    fs::rename(partial, &finished)?;
    Ok(finished)
}

fn snapshot_order(name: &str) -> (&str, &str) {
    (name.rsplit('-').next().unwrap_or(name), name)
}

/// Best effort: a snapshot that cannot be removed is simply kept. The snapshot a marker on disk names is never
/// removed, and an unreadable marker stops pruning altogether, since it may name any of them.
pub fn prune_snapshots(updates_root: &Path, keep: usize) {
    let Ok(pending) = read_pending(updates_root) else {
        return;
    };
    // Compared by name: the marker's path may be spelled differently (another home path, `..`, a symlink).
    let protected = pending.and_then(|pending| pending.snapshot.file_name().map(|name| name.to_os_string()));
    let Ok(entries) = fs::read_dir(updates_root.join(SNAPSHOTS_DIR)) else {
        return;
    };
    let mut snapshots: Vec<(String, PathBuf)> = entries
        .flatten()
        .filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false))
        .filter_map(|entry| Some((entry.file_name().into_string().ok()?, entry.path())))
        .filter(|(name, _)| name.starts_with(SNAPSHOT_PREFIX))
        .collect();
    snapshots.sort_by(|a, b| snapshot_order(&b.0).cmp(&snapshot_order(&a.0)));
    for (_, path) in snapshots.into_iter().skip(keep) {
        if protected.as_deref() == path.file_name() {
            continue;
        }
        let _ = fs::remove_dir_all(path);
    }
}

pub fn save_previous_app(app_path: &Path, updates_root: &Path) -> io::Result<()> {
    let folder = updates_root.join(PREVIOUS_APP_DIR);
    fs::create_dir_all(&folder)?;
    let partial = folder.join(format!("{PARTIAL_PREFIX}{APP_BUNDLE}"));
    remove_if_exists(&partial)?;
    copy_tree(app_path, &partial)?;
    let saved = folder.join(APP_BUNDLE);
    remove_if_exists(&saved)?;
    fs::rename(partial, saved)
}

fn sibling(path: &Path, infix: &str, now: &str) -> PathBuf {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    path.with_file_name(format!(".{name}{infix}{now}"))
}

/// Puts the saved previous app back at `bundle`. The copy lands in a temp sibling first and the swap is two
/// renames, so a failed copy leaves the current bundle untouched. The saved copy stays for a manual restore.
pub fn restore_previous_app(updates_root: &Path, bundle: &Path, now: &str) -> io::Result<()> {
    let saved = updates_root.join(PREVIOUS_APP_DIR).join(APP_BUNDLE);
    if !saved.is_dir() {
        return Err(io::Error::from(io::ErrorKind::NotFound));
    }
    let staging = sibling(bundle, ROLLBACK_INFIX, now);
    remove_if_exists(&staging)?;
    if let Err(error) = copy_tree(&saved, &staging) {
        let _ = remove_if_exists(&staging);
        return Err(error);
    }
    let replaced = sibling(bundle, REPLACED_INFIX, now);
    if let Err(error) = fs::rename(bundle, &replaced) {
        let _ = remove_if_exists(&staging);
        return Err(error);
    }
    if let Err(error) = fs::rename(&staging, bundle) {
        let _ = fs::rename(&replaced, bundle);
        let _ = remove_if_exists(&staging);
        return Err(error);
    }
    // The swap already succeeded; a leftover hidden copy of the failed version only costs disk space.
    let _ = remove_if_exists(&replaced);
    Ok(())
}

#[derive(Debug)]
pub struct RestoreError {
    pub source: io::Error,
    /// Where the user's moved-aside data lives, when it had already been moved.
    pub kept: Option<PathBuf>,
}

impl std::fmt::Display for RestoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "restore failed: {}", self.source)
    }
}

impl std::error::Error for RestoreError {}

fn restore_failure(source: io::Error) -> RestoreError {
    RestoreError { source, kept: None }
}

/// The snapshot is copied to a temp sibling first, so a failed copy never touches the live data dir.
/// The current dir moves to `<updates_root>/failed-<now>` (returned) just before the swap.
pub fn restore_data_dir(
    data_dir: &Path,
    snapshot: &Path,
    updates_root: &Path,
    now: &str,
) -> Result<Option<PathBuf>, RestoreError> {
    let staging = sibling(data_dir, RESTORING_INFIX, now);
    remove_if_exists(&staging).map_err(restore_failure)?;
    if let Err(source) = copy_tree(snapshot, &staging) {
        let _ = remove_if_exists(&staging);
        return Err(restore_failure(source));
    }
    let mut kept = None;
    if data_dir.exists() {
        let aside = updates_root.join(format!("{FAILED_PREFIX}{now}"));
        fs::create_dir_all(updates_root)
            .and_then(|()| fs::rename(data_dir, &aside))
            .map_err(restore_failure)?;
        kept = Some(aside);
    }
    if let Err(source) = fs::rename(&staging, data_dir) {
        let back = kept.as_ref().is_some_and(|aside| fs::rename(aside, data_dir).is_ok());
        let _ = remove_if_exists(&staging);
        return Err(RestoreError {
            source,
            kept: if back { None } else { kept },
        });
    }
    Ok(kept)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static COUNTER: AtomicU32 = AtomicU32::new(0);

    struct Sandbox(PathBuf);

    impl Sandbox {
        fn new() -> Self {
            let id = COUNTER.fetch_add(1, Ordering::SeqCst);
            let path = std::env::temp_dir().join(format!("dailybot-update-state-{}-{id}", std::process::id()));
            fs::create_dir_all(&path).unwrap();
            Sandbox(path)
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn mode(path: &Path) -> u32 {
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    fn pending(phase: Phase, rolled_back: bool) -> Pending {
        Pending {
            target: "0.20261019.2".into(),
            previous: "0.20261019.1".into(),
            data_dir: PathBuf::from("/data"),
            snapshot: PathBuf::from("/snap"),
            phase,
            rolled_back,
            kept: None,
        }
    }

    fn make_data(root: &Path) -> PathBuf {
        let data = root.join("data");
        fs::create_dir_all(data.join("my folder")).unwrap();
        fs::write(data.join("credentials.json"), "secret").unwrap();
        fs::set_permissions(data.join("credentials.json"), fs::Permissions::from_mode(0o600)).unwrap();
        fs::write(data.join("my folder").join("a b.txt"), "x").unwrap();
        data
    }

    #[test]
    fn snapshot_copies_everything_and_keeps_modes() {
        let sandbox = Sandbox::new();
        let data = make_data(&sandbox.0);
        let root = sandbox.0.join("updates");
        let snap = snapshot_data_dir(&data, &root, "0.20261019.2", "20261019T143000Z").unwrap();
        assert_eq!(snap, root.join("snapshots/pre-0.20261019.2-20261019T143000Z"));
        assert_eq!(fs::read_to_string(snap.join("credentials.json")).unwrap(), "secret");
        assert_eq!(mode(&snap.join("credentials.json")), 0o600);
        assert_eq!(fs::read_to_string(snap.join("my folder/a b.txt")).unwrap(), "x");
        assert_eq!(mode(&snap), 0o700);
    }

    #[test]
    fn interrupted_snapshot_is_never_picked_up_as_complete() {
        let sandbox = Sandbox::new();
        let root = sandbox.0.join("updates");
        let partial = root.join("snapshots/.partial-pre-0.1.0-20261019T143000Z");
        fs::create_dir_all(&partial).unwrap();
        for name in ["pre-0.1.0-20261019T100000Z", "pre-0.1.0-20261019T110000Z"] {
            fs::create_dir_all(root.join("snapshots").join(name)).unwrap();
        }
        prune_snapshots(&root, 1);
        assert!(partial.exists(), "partial dirs are not snapshots and are left alone");
        assert!(!root.join("snapshots/pre-0.1.0-20261019T100000Z").exists());
        assert!(root.join("snapshots/pre-0.1.0-20261019T110000Z").exists());
    }

    #[test]
    fn snapshot_replaces_a_stale_partial_copy() {
        let sandbox = Sandbox::new();
        let data = make_data(&sandbox.0);
        let root = sandbox.0.join("updates");
        let stale = root.join("snapshots/.partial-pre-1.0.0-T1/junk");
        fs::create_dir_all(&stale).unwrap();
        let snap = snapshot_data_dir(&data, &root, "1.0.0", "T1").unwrap();
        assert!(!snap.join("junk").exists());
        assert!(!root.join("snapshots/.partial-pre-1.0.0-T1").exists());
    }

    #[test]
    fn prune_keeps_three_newest() {
        let sandbox = Sandbox::new();
        let root = sandbox.0.join("updates");
        let names = [
            "20261019T010000Z",
            "20261019T020000Z",
            "20261019T030000Z",
            "20261019T040000Z",
            "20261019T050000Z",
        ];
        for name in names {
            fs::create_dir_all(root.join("snapshots").join(format!("pre-0.1.0-{name}"))).unwrap();
        }
        fs::create_dir_all(root.join("snapshots/other")).unwrap();
        prune_snapshots(&root, UPDATE_SNAPSHOT_KEEP);
        let mut left: Vec<String> = fs::read_dir(root.join("snapshots"))
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(
            left,
            vec![
                "other",
                "pre-0.1.0-20261019T030000Z",
                "pre-0.1.0-20261019T040000Z",
                "pre-0.1.0-20261019T050000Z"
            ]
        );
    }

    #[test]
    fn prune_never_removes_the_snapshot_the_marker_names() {
        let sandbox = Sandbox::new();
        let root = sandbox.0.join("updates");
        for stamp in ["T1", "T2", "T3"] {
            fs::create_dir_all(root.join(format!("snapshots/pre-0.1.0-{stamp}"))).unwrap();
        }
        let mut marker = pending(Phase::Installed, true);
        marker.snapshot = root.join("snapshots/pre-0.1.0-T1");
        write_pending(&root, &marker).unwrap();
        prune_snapshots(&root, 1);
        assert!(root.join("snapshots/pre-0.1.0-T1").exists());
        assert!(!root.join("snapshots/pre-0.1.0-T2").exists());
        assert!(root.join("snapshots/pre-0.1.0-T3").exists());
    }

    #[test]
    fn prune_protects_the_marker_snapshot_even_when_its_path_is_spelled_differently() {
        let sandbox = Sandbox::new();
        let root = sandbox.0.join("updates");
        for stamp in ["T1", "T2", "T3"] {
            fs::create_dir_all(root.join(format!("snapshots/pre-0.1.0-{stamp}"))).unwrap();
        }
        let mut marker = pending(Phase::Installed, true);
        marker.snapshot = root.join("snapshots/../snapshots/pre-0.1.0-T1");
        write_pending(&root, &marker).unwrap();
        prune_snapshots(&root, 1);
        assert!(root.join("snapshots/pre-0.1.0-T1").exists());
        assert!(!root.join("snapshots/pre-0.1.0-T2").exists());
    }

    #[test]
    fn prune_removes_nothing_while_the_marker_is_unreadable() {
        let sandbox = Sandbox::new();
        let root = sandbox.0.join("updates");
        for stamp in ["T1", "T2"] {
            fs::create_dir_all(root.join(format!("snapshots/pre-0.1.0-{stamp}"))).unwrap();
        }
        fs::write(root.join("pending-update.json"), "{nope").unwrap();
        prune_snapshots(&root, 1);
        assert!(root.join("snapshots/pre-0.1.0-T1").exists());
    }

    #[test]
    fn update_result_roundtrips_and_clears() {
        let sandbox = Sandbox::new();
        let root = sandbox.0.join("updates");
        assert_eq!(read_result(&root), None);
        let result = UpdateResult {
            outcome: Outcome::RolledBack,
            version: "0.20261019.4".into(),
            message: "更新失败，已回退到 0.20261019.3".into(),
        };
        write_result(&root, &result).unwrap();
        assert_eq!(read_result(&root), Some(result));
        clear_result(&root).unwrap();
        clear_result(&root).unwrap();
        assert_eq!(read_result(&root), None);
    }

    #[test]
    fn clearing_a_shown_result_keeps_a_newer_one() {
        let sandbox = Sandbox::new();
        let shown = UpdateResult {
            outcome: Outcome::Updated,
            version: "0.20261019.3".into(),
            message: "已更新到 0.20261019.3".into(),
        };
        let newer = UpdateResult {
            outcome: Outcome::ApplyFailed,
            version: "0.20261019.4".into(),
            message: "更新失败：下载更新失败或签名校验未通过".into(),
        };
        write_result(&sandbox.0, &newer).unwrap();
        clear_result_if_shown(&sandbox.0, &shown);
        assert_eq!(read_result(&sandbox.0), Some(newer.clone()));
        clear_result_if_shown(&sandbox.0, &newer);
        assert_eq!(read_result(&sandbox.0), None);
    }

    #[test]
    fn corrupt_update_result_reads_as_none() {
        let sandbox = Sandbox::new();
        fs::write(sandbox.0.join("update-result.json"), "{nope").unwrap();
        assert_eq!(read_result(&sandbox.0), None);
    }

    #[test]
    fn failed_version_roundtrips_and_clears() {
        let sandbox = Sandbox::new();
        let root = sandbox.0.join("updates");
        assert_eq!(failed_version(&root), None);
        record_failed_version(&root, "0.20261019.2").unwrap();
        assert_eq!(failed_version(&root), Some("0.20261019.2".to_string()));
        record_failed_version(&root, "0.20261019.3").unwrap();
        assert_eq!(failed_version(&root), Some("0.20261019.3".to_string()));
        clear_failed_version(&root).unwrap();
        clear_failed_version(&root).unwrap();
        assert_eq!(failed_version(&root), None);
    }

    #[test]
    fn restore_moves_current_into_updates_root_then_swaps_in_snapshot() {
        let sandbox = Sandbox::new();
        let data = make_data(&sandbox.0);
        let root = sandbox.0.join("updates");
        let snap = snapshot_data_dir(&data, &root, "1.0.0", "T1").unwrap();
        fs::write(data.join("credentials.json"), "broken").unwrap();
        let kept = restore_data_dir(&data, &snap, &root, "T2").unwrap().unwrap();
        assert_eq!(kept, root.join("failed-T2"));
        assert_eq!(fs::read_to_string(kept.join("credentials.json")).unwrap(), "broken");
        assert_eq!(fs::read_to_string(data.join("credentials.json")).unwrap(), "secret");
        assert_eq!(mode(&data.join("credentials.json")), 0o600);
        assert!(!sandbox.0.join(".data.restoring-T2").exists());
    }

    #[test]
    fn restore_copy_failure_leaves_live_data_untouched() {
        let sandbox = Sandbox::new();
        let data = make_data(&sandbox.0);
        let root = sandbox.0.join("updates");
        let snap = snapshot_data_dir(&data, &root, "1.0.0", "T1").unwrap();
        fs::write(data.join("credentials.json"), "live").unwrap();
        let locked = snap.join("credentials.json");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
        let result = restore_data_dir(&data, &snap, &root, "T2");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o600)).unwrap();
        let error = result.unwrap_err();
        assert!(error.kept.is_none());
        assert_eq!(fs::read_to_string(data.join("credentials.json")).unwrap(), "live");
        assert!(!sandbox.0.join(".data.restoring-T2").exists());
        assert!(!root.join("failed-T2").exists());
    }

    #[test]
    fn restore_without_current_dir_returns_none() {
        let sandbox = Sandbox::new();
        let data = make_data(&sandbox.0);
        let root = sandbox.0.join("updates");
        let snap = snapshot_data_dir(&data, &root, "1.0.0", "T1").unwrap();
        fs::remove_dir_all(&data).unwrap();
        assert_eq!(restore_data_dir(&data, &snap, &root, "T2").unwrap(), None);
        assert!(data.join("credentials.json").exists());
        assert!(!root.join("failed-T2").exists());
    }

    #[test]
    fn save_previous_app_keeps_symlinks_and_exec_bits_and_replaces_old_copy() {
        let sandbox = Sandbox::new();
        let app = sandbox.0.join("Dailybot.app");
        fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        let exe = app.join("Contents/MacOS/dailybot");
        fs::write(&exe, "bin").unwrap();
        fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();
        symlink("MacOS/dailybot", app.join("Contents/link")).unwrap();
        let root = sandbox.0.join("updates");
        fs::create_dir_all(root.join("previous-app/Dailybot.app")).unwrap();
        fs::write(root.join("previous-app/Dailybot.app/old"), "old").unwrap();
        save_previous_app(&app, &root).unwrap();
        let saved = root.join("previous-app/Dailybot.app");
        assert!(!saved.join("old").exists());
        assert_eq!(mode(&saved.join("Contents/MacOS/dailybot")), 0o755);
        let link = saved.join("Contents/link");
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_link(&link).unwrap(), PathBuf::from("MacOS/dailybot"));
    }

    #[test]
    fn startup_without_marker_does_nothing() {
        assert_eq!(on_startup(None, "0.20261019.1"), StartupAction::None);
    }

    #[test]
    fn startup_interrupted_before_install_resumes_old() {
        let marker = pending(Phase::Prepared, false);
        assert_eq!(
            on_startup(Some(marker.clone()), "0.20261019.1"),
            StartupAction::ResumeOld(marker)
        );
    }

    #[test]
    fn startup_on_target_version_confirms() {
        let marker = pending(Phase::Installed, false);
        assert_eq!(
            on_startup(Some(marker.clone()), "0.20261019.2"),
            StartupAction::Confirm(marker)
        );
    }

    #[test]
    fn startup_on_unexpected_version_rolls_back() {
        let marker = pending(Phase::Installed, false);
        assert_eq!(
            on_startup(Some(marker.clone()), "0.20261019.9"),
            StartupAction::Rollback(marker)
        );
    }

    #[test]
    fn startup_after_rollback_reports_rollback() {
        let marker = pending(Phase::Installed, true);
        assert_eq!(
            on_startup(Some(marker.clone()), "0.20261019.1"),
            StartupAction::RolledBack(marker)
        );
    }

    #[test]
    fn startup_after_rollback_still_on_target_is_incomplete() {
        let marker = pending(Phase::Installed, true);
        assert_eq!(
            on_startup(Some(marker.clone()), "0.20261019.2"),
            StartupAction::RollbackIncomplete(marker)
        );
    }

    #[test]
    fn marker_written_before_kept_existed_reads_as_none() {
        let sandbox = Sandbox::new();
        let old =
            r#"{"target":"2","previous":"1","data_dir":"/d","snapshot":"/s","phase":"Installed","rolled_back":false}"#;
        fs::write(sandbox.0.join("pending-update.json"), old).unwrap();
        assert_eq!(read_pending(&sandbox.0).unwrap().unwrap().kept, None);
    }

    #[test]
    fn snapshot_path_names_the_snapshot_that_snapshot_data_dir_creates() {
        let sandbox = Sandbox::new();
        let data = make_data(&sandbox.0);
        let root = sandbox.0.join("updates");
        let planned = snapshot_path(&root, "1.0.0", "T1");
        assert_eq!(snapshot_data_dir(&data, &root, "1.0.0", "T1").unwrap(), planned);
    }

    #[test]
    fn restore_previous_app_swaps_the_saved_copy_into_place() {
        let sandbox = Sandbox::new();
        let root = sandbox.0.join("updates");
        let saved = root.join("previous-app/Dailybot.app/Contents/MacOS");
        fs::create_dir_all(&saved).unwrap();
        fs::write(saved.join("dailybot"), "old").unwrap();
        fs::set_permissions(saved.join("dailybot"), fs::Permissions::from_mode(0o755)).unwrap();
        let bundle = sandbox.0.join("Applications/Dailybot.app");
        fs::create_dir_all(bundle.join("Contents/MacOS")).unwrap();
        fs::write(bundle.join("Contents/MacOS/dailybot"), "new").unwrap();
        restore_previous_app(&root, &bundle, "T3").unwrap();
        let exe = bundle.join("Contents/MacOS/dailybot");
        assert_eq!(fs::read_to_string(&exe).unwrap(), "old");
        assert_eq!(mode(&exe), 0o755);
        assert!(
            root.join("previous-app/Dailybot.app").exists(),
            "the saved copy stays for a later manual restore"
        );
        let left: Vec<_> = fs::read_dir(sandbox.0.join("Applications")).unwrap().collect();
        assert_eq!(left.len(), 1, "no temp siblings are left next to the bundle");
    }

    #[test]
    fn restore_previous_app_without_a_saved_copy_leaves_the_bundle_alone() {
        let sandbox = Sandbox::new();
        let bundle = sandbox.0.join("Dailybot.app");
        fs::create_dir_all(&bundle).unwrap();
        fs::write(bundle.join("marker"), "new").unwrap();
        assert!(restore_previous_app(&sandbox.0.join("updates"), &bundle, "T3").is_err());
        assert_eq!(fs::read_to_string(bundle.join("marker")).unwrap(), "new");
    }

    #[test]
    fn marker_roundtrips_through_json() {
        let sandbox = Sandbox::new();
        let marker = pending(Phase::Installed, true);
        assert_eq!(read_pending(&sandbox.0).unwrap(), None);
        write_pending(&sandbox.0, &marker).unwrap();
        assert_eq!(read_pending(&sandbox.0).unwrap(), Some(marker));
        clear_pending(&sandbox.0).unwrap();
        clear_pending(&sandbox.0).unwrap();
        assert_eq!(read_pending(&sandbox.0).unwrap(), None);
    }

    #[test]
    fn corrupt_marker_reports_invalid_data() {
        let sandbox = Sandbox::new();
        fs::write(sandbox.0.join("pending-update.json"), "{nope").unwrap();
        assert_eq!(read_pending(&sandbox.0).unwrap_err().kind(), io::ErrorKind::InvalidData);
    }
}
