use crate::calendar_ics::parse_ics_resource;
use crate::calendar_store::CALENDARS_REL_PATH;
use crate::error::AppError;
use crate::frontmatter::parse_markdown_note;
use crate::models::{NoteDocument, NoteMeta};
use crate::sqlite_index::SqliteIndex;
use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, Debouncer};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::Emitter;
use unicode_normalization::UnicodeNormalization;

pub type RecommendedDebouncer = Debouncer<RecommendedWatcher>;

pub const DEFAULT_SUPPRESSION_WINDOW: Duration = Duration::from_millis(3000);
const MAX_KNOWN_HASHES: usize = 512;
pub const WATCHER_DEBOUNCE_DURATION: Duration = Duration::from_millis(300);
const FLOWNOTES_DIR: &str = ".flownotes";
const CALENDARS_SUBDIR: &str = "calendars";
const CALENDARS_FILE: &str = "calendars.json";
const TAGS_REL_PATH: &str = ".flownotes/tags.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VaultChangeKind {
    Created,
    Modified,
    Removed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultChangeEvent {
    pub kind: VaultChangeKind,
    pub rel_path: String,
    pub note_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CalendarChangeKind {
    Created,
    Modified,
    Removed,
    CalendarsUpdated,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarChangeEvent {
    pub kind: CalendarChangeKind,
    pub calendar_id: String,
    pub uid: Option<String>,
    pub rel_path: String,
}

/// Thread-safe tracker of Vault-relative paths recently modified by FlowNotes
/// itself so debounced filesystem echoes are suppressed without hiding external edits.
pub struct EchoSuppressor {
    window: Duration,
    recent: Mutex<HashMap<String, Instant>>,
    known_hashes: Mutex<HashMap<String, String>>,
}

impl Default for EchoSuppressor {
    fn default() -> Self {
        Self::new(DEFAULT_SUPPRESSION_WINDOW)
    }
}

impl EchoSuppressor {
    pub fn new(window: Duration) -> Self {
        Self {
            window,
            recent: Mutex::new(HashMap::new()),
            known_hashes: Mutex::new(HashMap::new()),
        }
    }

    fn normalize_key(rel_path: &str) -> String {
        let mut s = rel_path.replace('\\', "/");
        while let Some(rest) = s.strip_prefix("./").or_else(|| s.strip_prefix('/')) {
            s = rest.to_string();
        }
        let normalized: String = s.nfc().collect();
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            normalized.to_lowercase()
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            normalized
        }
    }

    fn lock_recent(&self) -> MutexGuard<'_, HashMap<String, Instant>> {
        self.recent.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn lock_known_hashes(&self) -> MutexGuard<'_, HashMap<String, String>> {
        self.known_hashes.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn mark_internal_write(&self, rel_path: &str) {
        let key = Self::normalize_key(rel_path);
        if key.is_empty() {
            return;
        }
        let now = Instant::now();
        let mut recent = self.lock_recent();
        recent.retain(|_, ts| now.saturating_duration_since(*ts) < self.window);
        recent.insert(key, now);
    }

    pub fn is_suppressed(&self, rel_path: &str) -> bool {
        let key = Self::normalize_key(rel_path);
        if key.is_empty() {
            return false;
        }
        let now = Instant::now();
        let mut recent = self.lock_recent();
        let Some(&ts) = recent.get(&key) else {
            return false;
        };
        if now.saturating_duration_since(ts) < self.window {
            true
        } else {
            recent.remove(&key);
            false
        }
    }

    pub fn record_known_hash(&self, rel_path: &str, sha256: &str) {
        let key = Self::normalize_key(rel_path);
        if key.is_empty() || sha256.is_empty() {
            return;
        }
        let mut hashes = self.lock_known_hashes();
        if !hashes.contains_key(&key) && hashes.len() >= MAX_KNOWN_HASHES {
            if let Some(evict) = hashes.keys().next().cloned() {
                hashes.remove(&evict);
            }
        }
        hashes.insert(key, sha256.to_string());
    }

    pub fn matches_known_hash(&self, rel_path: &str, sha256: &str) -> bool {
        let key = Self::normalize_key(rel_path);
        if key.is_empty() || sha256.is_empty() {
            return false;
        }
        self.lock_known_hashes()
            .get(&key)
            .is_some_and(|known| known == sha256)
    }

    pub fn forget_known_hash(&self, rel_path: &str) {
        let key = Self::normalize_key(rel_path);
        if key.is_empty() {
            return;
        }
        self.lock_known_hashes().remove(&key);
    }
}

pub(crate) fn file_mtime_ns(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos().min(i64::MAX as u128) as i64)
        .unwrap_or(0)
}

fn rel_path_from_abs(
    vault_path: &Path,
    vault_canon: Option<&Path>,
    abs_path: &Path,
) -> Option<String> {
    let relative = abs_path
        .strip_prefix(vault_path)
        .ok()
        .or_else(|| vault_canon.and_then(|vc| abs_path.strip_prefix(vc).ok()));

    let owned_canon;
    let relative = match relative {
        Some(rel) => rel,
        None => {
            if !abs_path.exists() {
                return None;
            }
            owned_canon = abs_path.canonicalize().ok()?;
            vault_canon?.strip_prefix_or_none(&owned_canon)?
        }
    };

    let mut parts = Vec::new();
    for component in relative.components() {
        if let Component::Normal(seg) = component {
            parts.push(seg.to_string_lossy().into_owned());
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/").nfc().collect())
    }
}

trait StripPrefixExt {
    fn strip_prefix_or_none<'a>(&self, child: &'a Path) -> Option<&'a Path>;
}

impl StripPrefixExt for Path {
    fn strip_prefix_or_none<'a>(&self, child: &'a Path) -> Option<&'a Path> {
        child.strip_prefix(self).ok()
    }
}

fn has_md_extension(rel_path: &str) -> bool {
    let bytes = rel_path.as_bytes();
    bytes.len() >= 3 && bytes[bytes.len() - 3..].eq_ignore_ascii_case(b".md")
}

fn has_ics_extension(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.len() >= 4 && bytes[bytes.len() - 4..].eq_ignore_ascii_case(b".ics")
}

fn parse_calendar_dir_rel_path(rel_path: &str) -> Option<String> {
    let mut parts = rel_path.split('/');
    let p0 = parts.next()?;
    let p1 = parts.next()?;
    let cal_id = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    if !p0.eq_ignore_ascii_case(FLOWNOTES_DIR)
        || !p1.eq_ignore_ascii_case(CALENDARS_SUBDIR)
        || cal_id.is_empty()
        || cal_id == "."
        || cal_id == ".."
        || cal_id.eq_ignore_ascii_case(CALENDARS_FILE)
        || has_ics_extension(cal_id)
    {
        return None;
    }
    Some(cal_id.to_string())
}

fn parse_calendar_ics_rel_path(rel_path: &str) -> Option<String> {
    let mut parts = rel_path.split('/');
    let p0 = parts.next()?;
    let p1 = parts.next()?;
    let cal_id = parts.next()?;
    let filename = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    if !p0.eq_ignore_ascii_case(FLOWNOTES_DIR)
        || !p1.eq_ignore_ascii_case(CALENDARS_SUBDIR)
        || cal_id.is_empty()
        || cal_id == "."
        || cal_id == ".."
        || filename.is_empty()
        || !has_ics_extension(filename)
    {
        return None;
    }
    Some(cal_id.to_string())
}

fn should_ignore_rel_path(rel_path: &str) -> bool {
    if rel_path.is_empty() {
        return true;
    }
    let mut segments = rel_path.split('/');
    let Some(first) = segments.next() else {
        return true;
    };

    if rel_path.split('/').any(|seg| seg.contains(".tmp.")) {
        return true;
    }
    if rel_path.rsplit('/').next() == Some(".DS_Store") {
        return true;
    }
    if first.eq_ignore_ascii_case(FLOWNOTES_DIR) {
        return rel_path != TAGS_REL_PATH
            && rel_path != CALENDARS_REL_PATH
            && parse_calendar_ics_rel_path(rel_path).is_none()
            && parse_calendar_dir_rel_path(rel_path).is_none();
    }

    false
}

/// Verifies that no path component strictly below `vault_path` is a symlink and that,
/// when the path exists, its canonical target stays inside `vault_canon`.
fn calendar_path_is_safe_within_vault(
    vault_path: &Path,
    vault_canon: Option<&Path>,
    rel_path: &str,
) -> bool {
    let mut cur = vault_path.to_path_buf();
    let mut exists = true;
    for seg in rel_path.split('/') {
        if seg.is_empty() {
            continue;
        }
        cur.push(seg);
        match fs::symlink_metadata(&cur) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return false;
                }
            }
            Err(err) if err.kind() == ErrorKind::NotFound => {
                exists = false;
                break;
            }
            Err(_) => return false,
        }
    }
    if exists {
        if let Some(vc) = vault_canon {
            match cur.canonicalize() {
                Ok(canon) if canon.starts_with(vc) => {}
                _ => return false,
            }
        }
    }
    true
}

enum CalendarRemovalTarget {
    DirPrefix(String),
    IcsFile { calendar_id: String, rel_path: String },
}

/// Re-reads a Markdown note from disk and upserts it into `idx`, preserving the
/// existing indexed `id` (or `id_hint` for a moved/renamed ID-less note) when an
/// external file lacks frontmatter `id`.
/// Returns `Ok(Some((note_id, existed_before)))` when indexed, or `Ok(None)` if absent.
pub(crate) fn index_note_from_disk_with_id_hint(
    vault_path: &Path,
    idx: &SqliteIndex,
    rel_path: &str,
    id_hint: Option<&str>,
) -> Result<Option<(String, bool)>, AppError> {
    let abs_path = vault_path.join(rel_path);
    if abs_path.is_dir() {
        return Ok(None);
    }
    let raw_bytes = match fs::read(&abs_path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(AppError::Io(err)),
    };

    let raw_text = String::from_utf8_lossy(&raw_bytes);
    let fallback_title = abs_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (mut fm, body, needs_id_write) = parse_markdown_note(&raw_text, &fallback_title);

    let existing_id = idx.get_id_by_rel_path(rel_path)?;
    let existed_before = existing_id.is_some();
    if needs_id_write {
        if let Some(prev_id) = existing_id
            .as_deref()
            .or(id_hint)
            .map(str::trim)
            .filter(|id| !id.is_empty())
        {
            fm.id = prev_id.to_string();
        }
    }

    let note_id = fm.id.clone();
    let doc = NoteDocument {
        content_hash: None,
        meta: NoteMeta {
            id: fm.id,
            rel_path: rel_path.to_string(),
            title: fm.title,
            icon: fm.icon,
            cover: fm.cover,
            tags: fm.tags,
            favorite: fm.favorite,
            full_width: fm.full_width,
            font_style: fm.font_style,
            created_at: fm.created_at,
            updated_at: fm.updated_at,
        },
        body,
    };
    let mtime_ns = file_mtime_ns(&abs_path);
    idx.upsert_note_with_mtime(&doc, mtime_ns)?;
    Ok(Some((note_id, existed_before)))
}

pub(crate) fn index_note_from_disk(
    vault_path: &Path,
    idx: &SqliteIndex,
    rel_path: &str,
) -> Result<Option<(String, bool)>, AppError> {
    index_note_from_disk_with_id_hint(vault_path, idx, rel_path, None)
}

fn handle_removed_note(idx: &SqliteIndex, rel_path: &str) -> Option<VaultChangeEvent> {
    let existing_id = idx.get_id_by_rel_path(rel_path).ok().flatten()?;
    if idx.remove_note_by_path(rel_path).is_ok() {
        Some(VaultChangeEvent {
            kind: VaultChangeKind::Removed,
            rel_path: rel_path.to_string(),
            note_id: Some(existing_id),
        })
    } else {
        None
    }
}

/// Processes a batch of raw filesystem paths into deduplicated `VaultChangeEvent`s and
/// `CalendarChangeEvent`s, ignoring temporary/internal paths and suppressed self-writes,
/// and keeping SQLite in sync.
pub fn process_fs_events_split(
    vault_path: &Path,
    paths: &[PathBuf],
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
) -> (Vec<VaultChangeEvent>, Vec<CalendarChangeEvent>) {
    let vault_canon = vault_path.canonicalize().ok();
    let mut seen = HashSet::new();
    let mut vault_events = Vec::new();
    let mut calendar_events = Vec::new();
    let mut cal_catalog_changed = false;
    let mut cal_removals: Vec<CalendarRemovalTarget> = Vec::new();
    let mut cal_upserts: Vec<(String, String, PathBuf)> = Vec::new();

    for path in paths {
        let Some(rel_path) = rel_path_from_abs(vault_path, vault_canon.as_deref(), path) else {
            continue;
        };
        if should_ignore_rel_path(&rel_path) || !seen.insert(rel_path.clone()) {
            continue;
        }
        if suppressor.is_suppressed(&rel_path) {
            continue;
        }

        let abs_path = vault_path.join(&rel_path);
        if rel_path == TAGS_REL_PATH {
            if abs_path.is_file() {
                vault_events.push(VaultChangeEvent {
                    kind: VaultChangeKind::Modified,
                    rel_path,
                    note_id: None,
                });
            }
            continue;
        }

        if rel_path == CALENDARS_REL_PATH {
            if !calendar_path_is_safe_within_vault(vault_path, vault_canon.as_deref(), &rel_path) {
                continue;
            }
            if let Ok(meta) = fs::symlink_metadata(&abs_path) {
                if meta.file_type().is_file() {
                    cal_catalog_changed = true;
                }
            }
            continue;
        }

        if parse_calendar_dir_rel_path(&rel_path).is_some() {
            if !calendar_path_is_safe_within_vault(vault_path, vault_canon.as_deref(), &rel_path) {
                continue;
            }
            if !abs_path.exists() {
                cal_removals.push(CalendarRemovalTarget::DirPrefix(rel_path));
            }
            continue;
        }

        if let Some(calendar_id) = parse_calendar_ics_rel_path(&rel_path) {
            if !calendar_path_is_safe_within_vault(vault_path, vault_canon.as_deref(), &rel_path) {
                continue;
            }
            match fs::symlink_metadata(&abs_path) {
                Ok(meta) if meta.file_type().is_file() => {
                    cal_upserts.push((calendar_id, rel_path, abs_path));
                }
                Ok(_) => continue,
                Err(err) if err.kind() == ErrorKind::NotFound => {
                    cal_removals.push(CalendarRemovalTarget::IcsFile {
                        calendar_id,
                        rel_path,
                    });
                }
                Err(_) => continue,
            }
            continue;
        }

        if !has_md_extension(&rel_path) {
            // External folder deletion or move-out may emit only the directory path.
            if !abs_path.exists() {
                let idx = index.lock().unwrap_or_else(|e| e.into_inner());
                if let Ok(removed) = idx.remove_notes_under_prefix(&rel_path) {
                    for (note_id, note_rel_path) in removed {
                        suppressor.forget_known_hash(&note_rel_path);
                        vault_events.push(VaultChangeEvent {
                            kind: VaultChangeKind::Removed,
                            rel_path: note_rel_path,
                            note_id: Some(note_id),
                        });
                    }
                }
            }
            continue;
        }

        if abs_path.is_dir() {
            continue;
        }

        let idx = index.lock().unwrap_or_else(|e| e.into_inner());
        if abs_path.is_file() {
            let disk_sha256 = match fs::read(&abs_path) {
                Ok(raw_bytes) => sync_protocol::sha256(&raw_bytes),
                Err(err) if err.kind() == ErrorKind::NotFound => {
                    suppressor.forget_known_hash(&rel_path);
                    if let Some(ev) = handle_removed_note(&idx, &rel_path) {
                        vault_events.push(ev);
                    }
                    continue;
                }
                Err(_) => continue,
            };
            let exists_in_index = idx.get_id_by_rel_path(&rel_path).ok().flatten().is_some();
            if exists_in_index && suppressor.matches_known_hash(&rel_path, &disk_sha256) {
                continue;
            }
            match index_note_from_disk(vault_path, &idx, &rel_path) {
                Ok(Some((note_id, existed_before))) => {
                    suppressor.record_known_hash(&rel_path, &disk_sha256);
                    let kind = if existed_before {
                        VaultChangeKind::Modified
                    } else {
                        VaultChangeKind::Created
                    };
                    vault_events.push(VaultChangeEvent {
                        kind,
                        rel_path,
                        note_id: Some(note_id),
                    });
                }
                Ok(None) => {
                    suppressor.forget_known_hash(&rel_path);
                    if let Some(ev) = handle_removed_note(&idx, &rel_path) {
                        vault_events.push(ev);
                    }
                }
                Err(_) => continue,
            }
        } else {
            suppressor.forget_known_hash(&rel_path);
            if let Some(ev) = handle_removed_note(&idx, &rel_path) {
                vault_events.push(ev);
            }
        }
    }

    // Apply calendar removals before upserts so external renames (e.g. a.ics -> z.ics)
    // within one debounced batch never collide as duplicate UIDs and drop the item.
    if !cal_removals.is_empty() || cal_catalog_changed || !cal_upserts.is_empty() {
        cal_upserts.sort_by(|a, b| a.1.cmp(&b.1));
        let idx = index.lock().unwrap_or_else(|e| e.into_inner());

        for target in cal_removals {
            match target {
                CalendarRemovalTarget::DirPrefix(dir_rel) => {
                    if let Ok(removed) = idx.remove_calendar_items_under_prefix(&dir_rel) {
                        for (calendar_id, uid, item_rel_path) in removed {
                            calendar_events.push(CalendarChangeEvent {
                                kind: CalendarChangeKind::Removed,
                                calendar_id,
                                uid: Some(uid),
                                rel_path: item_rel_path,
                            });
                        }
                    }
                }
                CalendarRemovalTarget::IcsFile {
                    calendar_id,
                    rel_path,
                } => {
                    if let Ok(Some(uid)) = idx.remove_calendar_item_by_rel_path(&rel_path) {
                        calendar_events.push(CalendarChangeEvent {
                            kind: CalendarChangeKind::Removed,
                            calendar_id,
                            uid: Some(uid),
                            rel_path,
                        });
                    }
                }
            }
        }

        if cal_catalog_changed {
            match idx.sync_calendars_catalog(vault_path) {
                Ok(()) => {
                    calendar_events.push(CalendarChangeEvent {
                        kind: CalendarChangeKind::CalendarsUpdated,
                        calendar_id: String::new(),
                        uid: None,
                        rel_path: CALENDARS_REL_PATH.to_string(),
                    });
                }
                Err(err) => {
                    eprintln!("No se pudo recargar {CALENDARS_REL_PATH}: {err}");
                }
            }
        }

        for (calendar_id, rel_path, abs_path) in cal_upserts {
            let raw = match fs::read_to_string(&abs_path) {
                Ok(raw) => raw,
                Err(_) => continue,
            };
            let resource = match parse_ics_resource(&raw) {
                Ok(res) => res,
                Err(_) => continue,
            };
            let existed_before = idx
                .get_calendar_item_uid_by_rel_path(&rel_path)
                .ok()
                .flatten()
                .is_some();
            let mtime_ns = file_mtime_ns(&abs_path);
            if let Ok(true) = idx.upsert_calendar_resource(
                &calendar_id,
                &rel_path,
                mtime_ns,
                &resource,
                &resource.master.body_md,
            ) {
                let kind = if existed_before {
                    CalendarChangeKind::Modified
                } else {
                    CalendarChangeKind::Created
                };
                calendar_events.push(CalendarChangeEvent {
                    kind,
                    calendar_id,
                    uid: Some(resource.uid),
                    rel_path,
                });
            }
        }
    }

    (vault_events, calendar_events)
}

/// Processes a batch of raw filesystem paths into deduplicated `VaultChangeEvent`s,
/// ignoring temporary/internal paths and suppressed self-writes, and syncing SQLite.
pub fn process_fs_events(
    vault_path: &Path,
    paths: &[PathBuf],
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
) -> Vec<VaultChangeEvent> {
    process_fs_events_split(vault_path, paths, index, suppressor).0
}

/// Starts a recursive debounced filesystem watcher for `vault_path`, emitting
/// `"vault://changed"` and `"calendar://changed"` to the Tauri frontend on external edits.
pub fn start_vault_watcher(
    vault_path: PathBuf,
    index: Arc<Mutex<SqliteIndex>>,
    suppressor: Arc<EchoSuppressor>,
    app_handle: tauri::AppHandle,
) -> Result<RecommendedDebouncer, AppError> {
    let vault_for_cb = vault_path.clone();
    let mut debouncer = new_debouncer(
        WATCHER_DEBOUNCE_DURATION,
        move |res: DebounceEventResult| {
            if let Ok(fs_events) = res {
                let paths: Vec<PathBuf> = fs_events.into_iter().map(|e| e.path).collect();
                let access = crate::sync::vault_lock(&vault_for_cb);
                let _guard = crate::lock_mutex(&access);
                let (vault_changes, calendar_changes) =
                    process_fs_events_split(&vault_for_cb, &paths, &index, &suppressor);
                if !vault_changes.is_empty() {
                    let _ = app_handle.emit("vault://changed", &vault_changes);
                }
                for cal_change in &calendar_changes {
                    let _ = app_handle.emit("calendar://changed", cal_change);
                }
            }
        },
    )
    .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))?;

    debouncer
        .watcher()
        .watch(&vault_path, RecursiveMode::Recursive)
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))?;

    Ok(debouncer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::frontmatter::serialize_markdown_note;
    use crate::models::{FontStyle, NoteDocument, NoteFrontmatter, NoteMeta};
    use crate::sqlite_index::SqliteIndex;
    use crate::vault::{index_db_path, init_or_load_vault};
    use std::fs;
    use std::path::Path;
    use std::sync::Mutex;
    use std::thread;
    use std::time::Duration;
    use tempfile::TempDir;

    fn write_note_file(vault: &Path, rel_path: &str, id: &str, title: &str, body: &str) {
        let fm = NoteFrontmatter {
            id: id.to_string(),
            title: title.to_string(),
            icon: None,
            cover: None,
            tags: Vec::new(),
            favorite: false,
            full_width: false,
            font_style: FontStyle::Sans,
            created_at: "2026-12-20T12:00:00Z".to_string(),
            updated_at: "2026-12-20T12:00:00Z".to_string(),
        };
        let raw = serialize_markdown_note(&fm, body).unwrap();
        let full = vault.join(rel_path);
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(full, raw).unwrap();
    }

    fn make_doc(rel_path: &str, id: &str, title: &str, body: &str) -> NoteDocument {
        NoteDocument {
            content_hash: None,
            meta: NoteMeta {
                id: id.to_string(),
                rel_path: rel_path.to_string(),
                title: title.to_string(),
                icon: None,
                cover: None,
                tags: Vec::new(),
                favorite: false,
                full_width: false,
                font_style: FontStyle::Sans,
                created_at: "2026-12-20T12:00:00Z".to_string(),
                updated_at: "2026-12-20T12:00:00Z".to_string(),
            },
            body: body.to_string(),
        }
    }

    #[test]
    fn echo_suppressor_ignores_internal_writes_and_passes_external_edits() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        init_or_load_vault(vault_dir.path(), app_data_dir.path()).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault_dir.path());
        let index = Mutex::new(SqliteIndex::open_or_rebuild(&db_path, vault_dir.path()).unwrap());
        let suppressor = EchoSuppressor::default();

        let clase_id = "01JCLASE000000000000000001";
        let tesis_id = "01JTESIS000000000000000002";
        write_note_file(
            vault_dir.path(),
            "Docencia/Clase.md",
            clase_id,
            "Clase",
            "Contenido interno",
        );
        write_note_file(
            vault_dir.path(),
            "Universidad/Tesis.md",
            tesis_id,
            "Tesis",
            "Borrador inicial",
        );
        {
            let idx = index.lock().unwrap();
            idx.upsert_note(&make_doc(
                "Docencia/Clase.md",
                clase_id,
                "Clase",
                "Contenido interno",
            ))
            .unwrap();
            idx.upsert_note(&make_doc(
                "Universidad/Tesis.md",
                tesis_id,
                "Tesis",
                "Borrador inicial",
            ))
            .unwrap();
        }

        // Internal write must be suppressed within the window (including normalized separators).
        suppressor.mark_internal_write("Docencia\\Clase.md");
        assert!(suppressor.is_suppressed("Docencia/Clase.md"));
        let suppressed_events = process_fs_events(
            vault_dir.path(),
            &[vault_dir.path().join("Docencia/Clase.md")],
            &index,
            &suppressor,
        );
        assert!(suppressed_events.is_empty());

        // Second echo for the same internal write still suppressed inside 1500ms window.
        thread::sleep(Duration::from_millis(50));
        let repeated_echo = process_fs_events(
            vault_dir.path(),
            &[vault_dir.path().join("Docencia/Clase.md")],
            &index,
            &suppressor,
        );
        assert!(repeated_echo.is_empty());

        // External edit to an unsuppressed note reindexes SQLite and emits Modified.
        write_note_file(
            vault_dir.path(),
            "Universidad/Tesis.md",
            tesis_id,
            "Tesis",
            "Borrador actualizado externamente palíndromo",
        );
        let events = process_fs_events(
            vault_dir.path(),
            &[vault_dir.path().join("Universidad/Tesis.md")],
            &index,
            &suppressor,
        );
        assert_eq!(
            events,
            vec![VaultChangeEvent {
                kind: VaultChangeKind::Modified,
                rel_path: "Universidad/Tesis.md".to_string(),
                note_id: Some(tesis_id.to_string()),
            }]
        );
        let hits = index.lock().unwrap().search_vault("palindromo", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].note_id, tesis_id);

        // Temporary files and internal history/trash paths are always ignored.
        let tmp_path = vault_dir.path().join("Universidad/Tesis.md.tmp.9999");
        let tmp_mid_path = vault_dir.path().join("Universidad/Borrador.tmp.md");
        let history_path = vault_dir
            .path()
            .join(".flownotes/history")
            .join(tesis_id)
            .join("snap.md");
        let trash_path = vault_dir.path().join(".flownotes/trash/item/Nota.md");
        let assets_path = vault_dir.path().join(".flownotes/assets/img-abc.png");
        fs::create_dir_all(history_path.parent().unwrap()).unwrap();
        fs::create_dir_all(trash_path.parent().unwrap()).unwrap();
        fs::write(&tmp_path, "temp").unwrap();
        fs::write(&tmp_mid_path, "temp").unwrap();
        fs::write(&history_path, "snap").unwrap();
        fs::write(&trash_path, "trashed").unwrap();
        fs::write(&assets_path, b"png").unwrap();

        let ignored = process_fs_events(
            vault_dir.path(),
            &[tmp_path, tmp_mid_path, history_path, trash_path, assets_path],
            &index,
            &suppressor,
        );
        assert!(ignored.is_empty());
    }

    #[test]
    fn suppressor_window_expires_and_process_fs_events_handles_created_removed_and_dedup() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        init_or_load_vault(vault_dir.path(), app_data_dir.path()).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault_dir.path());
        let index = Mutex::new(SqliteIndex::open_or_rebuild(&db_path, vault_dir.path()).unwrap());
        let suppressor = EchoSuppressor::new(Duration::from_millis(40));

        // Suppression expires after the configured window.
        suppressor.mark_internal_write("Expirable.md");
        assert!(suppressor.is_suppressed("Expirable.md"));
        thread::sleep(Duration::from_millis(60));
        assert!(!suppressor.is_suppressed("Expirable.md"));

        // External creation emits Created and deduplicates duplicate paths in one batch.
        let new_id = "01JNUEVA000000000000000003";
        write_note_file(
            vault_dir.path(),
            "Carpeta/Nueva.md",
            new_id,
            "Nueva",
            "Contenido recién llegado único",
        );
        let new_abs = vault_dir.path().join("Carpeta/Nueva.md");
        let created = process_fs_events(
            vault_dir.path(),
            &[new_abs.clone(), new_abs.clone()],
            &index,
            &suppressor,
        );
        assert_eq!(
            created,
            vec![VaultChangeEvent {
                kind: VaultChangeKind::Created,
                rel_path: "Carpeta/Nueva.md".to_string(),
                note_id: Some(new_id.to_string()),
            }]
        );
        assert_eq!(
            index
                .lock()
                .unwrap()
                .get_rel_path_by_id(new_id)
                .unwrap()
                .as_deref(),
            Some("Carpeta/Nueva.md")
        );

        // External note without frontmatter keeps a stable ULID across repeated edits.
        let ext_abs = vault_dir.path().join("Externa.md");
        fs::write(&ext_abs, "# Externa\n\nVersión 1").unwrap();
        let ext_created =
            process_fs_events(vault_dir.path(), &[ext_abs.clone()], &index, &suppressor);
        assert_eq!(ext_created.len(), 1);
        assert_eq!(ext_created[0].kind, VaultChangeKind::Created);
        let ext_id = ext_created[0].note_id.clone().unwrap();

        fs::write(&ext_abs, "# Externa\n\nVersión 2 actualizada").unwrap();
        let ext_modified =
            process_fs_events(vault_dir.path(), &[ext_abs.clone()], &index, &suppressor);
        assert_eq!(
            ext_modified,
            vec![VaultChangeEvent {
                kind: VaultChangeKind::Modified,
                rel_path: "Externa.md".to_string(),
                note_id: Some(ext_id),
            }]
        );

        // External removal removes the note from SQLite and emits Removed with previous note_id.
        fs::remove_file(&new_abs).unwrap();
        let removed = process_fs_events(vault_dir.path(), &[new_abs], &index, &suppressor);
        assert_eq!(
            removed,
            vec![VaultChangeEvent {
                kind: VaultChangeKind::Removed,
                rel_path: "Carpeta/Nueva.md".to_string(),
                note_id: Some(new_id.to_string()),
            }]
        );
        assert!(index
            .lock()
            .unwrap()
            .get_rel_path_by_id(new_id)
            .unwrap()
            .is_none());

        // Non-indexed nonexistent path and directory events emit nothing.
        let ghost = vault_dir.path().join("NoExiste.md");
        let dir_path = vault_dir.path().join("Carpeta");
        let empty = process_fs_events(vault_dir.path(), &[ghost, dir_path], &index, &suppressor);
        assert!(empty.is_empty());

        // External tags.json update is surfaced with note_id None; internal write is suppressed.
        let tags_abs = vault_dir.path().join(".flownotes/tags.json");
        let tags_ev = process_fs_events(vault_dir.path(), &[tags_abs.clone()], &index, &suppressor);
        assert_eq!(
            tags_ev,
            vec![VaultChangeEvent {
                kind: VaultChangeKind::Modified,
                rel_path: ".flownotes/tags.json".to_string(),
                note_id: None,
            }]
        );
        suppressor.mark_internal_write(".flownotes/tags.json");
        assert!(process_fs_events(vault_dir.path(), &[tags_abs], &index, &suppressor).is_empty());

        // VaultChangeEvent serializes with camelCase keys and lowercase kind.
        let json = serde_json::to_value(&removed[0]).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "kind": "removed",
                "relPath": "Carpeta/Nueva.md",
                "noteId": new_id,
            })
        );
    }

    #[test]
    fn external_folder_removal_clears_descendant_notes_without_touching_siblings() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        init_or_load_vault(vault_dir.path(), app_data_dir.path()).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault_dir.path());
        let index = Mutex::new(SqliteIndex::open_or_rebuild(&db_path, vault_dir.path()).unwrap());
        let suppressor = EchoSuppressor::default();

        let c1_id = "01JDOCENCIA000000000000001";
        let c2_id = "01JDOCENCIA000000000000002";
        let sib_id = "01JDOCENCIA200000000000003";
        write_note_file(
            vault_dir.path(),
            "Docencia/Clase.md",
            c1_id,
            "Clase",
            "Apunte de clase",
        );
        write_note_file(
            vault_dir.path(),
            "Docencia/Sub/Apunte.md",
            c2_id,
            "Apunte",
            "Apunte anidado",
        );
        write_note_file(
            vault_dir.path(),
            "Docencia 2/Otra.md",
            sib_id,
            "Otra",
            "Carpeta hermana intacta",
        );
        {
            let idx = index.lock().unwrap();
            idx.upsert_note(&make_doc(
                "Docencia/Clase.md",
                c1_id,
                "Clase",
                "Apunte de clase",
            ))
            .unwrap();
            idx.upsert_note(&make_doc(
                "Docencia/Sub/Apunte.md",
                c2_id,
                "Apunte",
                "Apunte anidado",
            ))
            .unwrap();
            idx.upsert_note(&make_doc(
                "Docencia 2/Otra.md",
                sib_id,
                "Otra",
                "Carpeta hermana intacta",
            ))
            .unwrap();
        }

        // Simulate macOS FSEvents emitting only the removed directory path.
        let docencia_abs = vault_dir.path().join("Docencia");
        fs::remove_dir_all(&docencia_abs).unwrap();
        let events = process_fs_events(vault_dir.path(), &[docencia_abs], &index, &suppressor);

        assert_eq!(
            events,
            vec![
                VaultChangeEvent {
                    kind: VaultChangeKind::Removed,
                    rel_path: "Docencia/Clase.md".to_string(),
                    note_id: Some(c1_id.to_string()),
                },
                VaultChangeEvent {
                    kind: VaultChangeKind::Removed,
                    rel_path: "Docencia/Sub/Apunte.md".to_string(),
                    note_id: Some(c2_id.to_string()),
                },
            ]
        );
        let idx = index.lock().unwrap();
        assert!(idx.get_rel_path_by_id(c1_id).unwrap().is_none());
        assert!(idx.get_rel_path_by_id(c2_id).unwrap().is_none());
        assert_eq!(
            idx.get_rel_path_by_id(sib_id).unwrap().as_deref(),
            Some("Docencia 2/Otra.md")
        );
    }

    #[test]
    fn watcher_allows_calendar_json_and_ics_and_ignores_tmp() {
        use crate::calendar_ics::{
            serialize_ics_resource, IcsDateTime, ParsedCalendarResource, ParsedComponent,
        };
        use crate::calendar_models::CalendarItemKind;
        use crate::calendar_store::init_or_load_calendars;
        use chrono::NaiveDate;

        assert!(!should_ignore_rel_path(".flownotes/calendars/calendars.json"));
        assert!(!should_ignore_rel_path(".flownotes/calendars/personal/ev-1@flownotes.local.ics"));
        assert!(should_ignore_rel_path(".flownotes/calendars/calendars.json.tmp.1234"));
        assert!(should_ignore_rel_path(".flownotes/calendars/personal/ev-1.ics.tmp.5678"));
        assert!(should_ignore_rel_path(".flownotes/calendars/personal/ev-1.tmp.ics"));
        assert!(should_ignore_rel_path(".flownotes/calendars/personal/.DS_Store"));
        assert!(should_ignore_rel_path(".flownotes/calendars/loose.ics"));
        assert!(should_ignore_rel_path(".flownotes/calendars/personal/nested/deep.ics"));
        assert!(should_ignore_rel_path(".flownotes/history/id/snap.md"));

        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();
        init_or_load_calendars(vault).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault);
        let index = Mutex::new(SqliteIndex::open_or_rebuild(&db_path, vault).unwrap());
        let suppressor = EchoSuppressor::default();

        // External calendars.json update emits CalendarsUpdated.
        let cal_json_abs = vault.join(".flownotes/calendars/calendars.json");
        let (vault_ev, cal_ev) =
            process_fs_events_split(vault, &[cal_json_abs.clone()], &index, &suppressor);
        assert!(vault_ev.is_empty());
        assert_eq!(
            cal_ev,
            vec![CalendarChangeEvent {
                kind: CalendarChangeKind::CalendarsUpdated,
                calendar_id: String::new(),
                uid: None,
                rel_path: ".flownotes/calendars/calendars.json".to_string(),
            }]
        );
        let serialized = serde_json::to_value(&cal_ev[0]).unwrap();
        assert_eq!(
            serialized,
            serde_json::json!({
                "kind": "calendarsUpdated",
                "calendarId": "",
                "uid": null,
                "relPath": ".flownotes/calendars/calendars.json",
            })
        );

        // External .ics creation, modification, tmp ignored, suppressed ignored, removal.
        let make_ev = |uid: &str, summary: &str| {
            let mut master = ParsedComponent::new_empty(CalendarItemKind::Vevent, uid.to_string());
            master.summary = summary.to_string();
            master.dtstart = Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 22).unwrap()));
            master.dtend = Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 23).unwrap()));
            ParsedCalendarResource {
                uid: uid.to_string(),
                master,
                overrides: Vec::new(),
                vtimezones: Vec::new(),
                extra_components: Vec::new(),
                cal_extra_props: Vec::new(),
            }
        };

        let rel = ".flownotes/calendars/docencia/ev-ext@flownotes.local.ics";
        let abs = vault.join(rel);
        fs::create_dir_all(vault.join(".flownotes/calendars/docencia")).unwrap();
        fs::write(&abs, serialize_ics_resource(&make_ev("ev-ext@flownotes.local", "Clase inicial")).unwrap()).unwrap();
        let tmp_abs = vault.join(".flownotes/calendars/docencia/ev-ext.ics.tmp.99");
        fs::write(&tmp_abs, "partial").unwrap();

        let (v1, c1) = process_fs_events_split(vault, &[abs.clone(), tmp_abs], &index, &suppressor);
        assert!(v1.is_empty());
        assert_eq!(
            c1,
            vec![CalendarChangeEvent {
                kind: CalendarChangeKind::Created,
                calendar_id: "docencia".to_string(),
                uid: Some("ev-ext@flownotes.local".to_string()),
                rel_path: rel.to_string(),
            }]
        );
        assert_eq!(
            index.lock().unwrap().search_calendar_items("inicial", 10).unwrap().len(),
            1
        );

        // Suppressed self-write is ignored.
        suppressor.mark_internal_write(rel);
        let (_, c_sup) = process_fs_events_split(vault, &[abs.clone()], &index, &suppressor);
        assert!(c_sup.is_empty());

        // External modification after unsuppressed path (use fresh suppressor) emits Modified.
        let fresh_sup = EchoSuppressor::default();
        fs::write(&abs, serialize_ics_resource(&make_ev("ev-ext@flownotes.local", "Clase editada")).unwrap()).unwrap();
        let (_, c2) = process_fs_events_split(vault, &[abs.clone()], &index, &fresh_sup);
        assert_eq!(
            c2,
            vec![CalendarChangeEvent {
                kind: CalendarChangeKind::Modified,
                calendar_id: "docencia".to_string(),
                uid: Some("ev-ext@flownotes.local".to_string()),
                rel_path: rel.to_string(),
            }]
        );
        assert_eq!(
            index.lock().unwrap().search_calendar_items("editada", 10).unwrap().len(),
            1
        );

        // Duplicate UID in a lexicographically later calendar path does not steal ownership or emit event.
        let dup_rel = ".flownotes/calendars/personal/ev-ext@flownotes.local.ics";
        let dup_abs = vault.join(dup_rel);
        fs::write(&dup_abs, serialize_ics_resource(&make_ev("ev-ext@flownotes.local", "Duplicado")).unwrap()).unwrap();
        let (_, c_dup) = process_fs_events_split(vault, &[dup_abs], &index, &fresh_sup);
        assert!(c_dup.is_empty());
        assert_eq!(
            index.lock().unwrap().get_calendar_item_location("ev-ext@flownotes.local").unwrap(),
            Some(("docencia".to_string(), rel.to_string()))
        );

        // External removal emits Removed and deletes from SQLite.
        fs::remove_file(&abs).unwrap();
        let (_, c3) = process_fs_events_split(vault, &[abs], &index, &fresh_sup);
        assert_eq!(
            c3,
            vec![CalendarChangeEvent {
                kind: CalendarChangeKind::Removed,
                calendar_id: "docencia".to_string(),
                uid: Some("ev-ext@flownotes.local".to_string()),
                rel_path: rel.to_string(),
            }]
        );
        assert!(index
            .lock()
            .unwrap()
            .get_calendar_item_location("ev-ext@flownotes.local")
            .unwrap()
            .is_none());
    }

    fn make_test_ics_event(uid: &str, summary: &str) -> String {
        use crate::calendar_ics::{
            serialize_ics_resource, IcsDateTime, ParsedCalendarResource, ParsedComponent,
        };
        use crate::calendar_models::CalendarItemKind;
        use chrono::NaiveDate;

        let mut master = ParsedComponent::new_empty(CalendarItemKind::Vevent, uid.to_string());
        master.summary = summary.to_string();
        master.dtstart = Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 22).unwrap()));
        master.dtend = Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 23).unwrap()));
        serialize_ics_resource(&ParsedCalendarResource {
            uid: uid.to_string(),
            master,
            overrides: Vec::new(),
            vtimezones: Vec::new(),
            extra_components: Vec::new(),
            cal_extra_props: Vec::new(),
        })
        .unwrap()
    }

    #[test]
    fn external_calendar_dir_deletion_clears_descendants_without_touching_siblings() {
        use crate::calendar_store::init_or_load_calendars;

        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();
        init_or_load_calendars(vault).unwrap();

        let doc_dir = vault.join(".flownotes/calendars/docencia");
        let sib_dir = vault.join(".flownotes/calendars/docencia2");
        fs::create_dir_all(&doc_dir).unwrap();
        fs::create_dir_all(&sib_dir).unwrap();
        fs::write(doc_dir.join("ev-1.ics"), make_test_ics_event("ev-1@flownotes.local", "Uno")).unwrap();
        fs::write(doc_dir.join("ev-2.ics"), make_test_ics_event("ev-2@flownotes.local", "Dos")).unwrap();
        fs::write(sib_dir.join("ev-3.ics"), make_test_ics_event("ev-3@flownotes.local", "Tres")).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault);
        let index = Mutex::new(SqliteIndex::open_or_rebuild(&db_path, vault).unwrap());
        let suppressor = EchoSuppressor::default();

        assert!(!should_ignore_rel_path(".flownotes/calendars/docencia"));
        assert!(should_ignore_rel_path(".flownotes/calendars/docencia/nested"));

        fs::remove_dir_all(&doc_dir).unwrap();
        let (vault_ev, cal_ev) =
            process_fs_events_split(vault, &[doc_dir], &index, &suppressor);
        assert!(vault_ev.is_empty());
        assert_eq!(
            cal_ev,
            vec![
                CalendarChangeEvent {
                    kind: CalendarChangeKind::Removed,
                    calendar_id: "docencia".to_string(),
                    uid: Some("ev-1@flownotes.local".to_string()),
                    rel_path: ".flownotes/calendars/docencia/ev-1.ics".to_string(),
                },
                CalendarChangeEvent {
                    kind: CalendarChangeKind::Removed,
                    calendar_id: "docencia".to_string(),
                    uid: Some("ev-2@flownotes.local".to_string()),
                    rel_path: ".flownotes/calendars/docencia/ev-2.ics".to_string(),
                },
            ]
        );

        let idx = index.lock().unwrap();
        assert!(idx.get_calendar_item_location("ev-1@flownotes.local").unwrap().is_none());
        assert!(idx.get_calendar_item_location("ev-2@flownotes.local").unwrap().is_none());
        assert!(idx.search_calendar_items("uno", 10).unwrap().is_empty());
        assert_eq!(
            idx.get_calendar_item_location("ev-3@flownotes.local").unwrap(),
            Some(("docencia2".to_string(), ".flownotes/calendars/docencia2/ev-3.ics".to_string()))
        );
    }

    #[test]
    fn external_rename_a_to_z_in_same_batch_preserves_item() {
        use crate::calendar_store::init_or_load_calendars;

        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();
        init_or_load_calendars(vault).unwrap();

        let uid = "rename-uid@flownotes.local";
        let a_rel = ".flownotes/calendars/docencia/a.ics";
        let z_rel = ".flownotes/calendars/docencia/z.ics";
        let a_abs = vault.join(a_rel);
        let z_abs = vault.join(z_rel);
        fs::create_dir_all(vault.join(".flownotes/calendars/docencia")).unwrap();
        fs::write(&a_abs, make_test_ics_event(uid, "Evento renombrado")).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault);
        let index = Mutex::new(SqliteIndex::open_or_rebuild(&db_path, vault).unwrap());
        let suppressor = EchoSuppressor::default();

        // Simulate external rename a.ics -> z.ics where the debounced batch lists [z.ics, a.ics].
        fs::rename(&a_abs, &z_abs).unwrap();
        let (_, cal_ev) =
            process_fs_events_split(vault, &[z_abs, a_abs], &index, &suppressor);

        assert_eq!(
            cal_ev,
            vec![
                CalendarChangeEvent {
                    kind: CalendarChangeKind::Removed,
                    calendar_id: "docencia".to_string(),
                    uid: Some(uid.to_string()),
                    rel_path: a_rel.to_string(),
                },
                CalendarChangeEvent {
                    kind: CalendarChangeKind::Created,
                    calendar_id: "docencia".to_string(),
                    uid: Some(uid.to_string()),
                    rel_path: z_rel.to_string(),
                },
            ]
        );
        let idx = index.lock().unwrap();
        assert_eq!(
            idx.get_calendar_item_location(uid).unwrap(),
            Some(("docencia".to_string(), z_rel.to_string()))
        );
        assert_eq!(idx.search_calendar_items("renombrado", 10).unwrap().len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn watcher_rejects_symlinks_inside_calendars_dir() {
        use crate::calendar_store::init_or_load_calendars;

        let vault_dir = TempDir::new().unwrap();
        let outside_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();
        init_or_load_calendars(vault).unwrap();

        let outside_ics = outside_dir.path().join("secret.ics");
        fs::write(&outside_ics, make_test_ics_event("sym-uid@outside", "Secreto externo")).unwrap();
        let outside_cal_dir = outside_dir.path().join("extcal");
        fs::create_dir_all(&outside_cal_dir).unwrap();
        fs::write(
            outside_cal_dir.join("dir.ics"),
            make_test_ics_event("sym-dir@outside", "Directorio externo"),
        )
        .unwrap();
        let outside_json = outside_dir.path().join("calendars.json");
        fs::write(&outside_json, fs::read(vault.join(".flownotes/calendars/calendars.json")).unwrap()).unwrap();

        let sym_ics = vault.join(".flownotes/calendars/personal/sym.ics");
        std::os::unix::fs::symlink(&outside_ics, &sym_ics).unwrap();
        let sym_dir_parent = vault.join(".flownotes/calendars/extcal");
        std::os::unix::fs::symlink(&outside_cal_dir, &sym_dir_parent).unwrap();
        let sym_dir_ics = sym_dir_parent.join("dir.ics");
        let cal_json = vault.join(".flownotes/calendars/calendars.json");
        fs::remove_file(&cal_json).unwrap();
        std::os::unix::fs::symlink(&outside_json, &cal_json).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault);
        let index = Mutex::new(SqliteIndex::open_or_rebuild(&db_path, vault).unwrap());
        let suppressor = EchoSuppressor::default();

        let (_, cal_ev) = process_fs_events_split(
            vault,
            &[sym_ics, sym_dir_ics, cal_json],
            &index,
            &suppressor,
        );
        assert!(cal_ev.is_empty());
        let idx = index.lock().unwrap();
        assert!(idx.get_calendar_item_location("sym-uid@outside").unwrap().is_none());
        assert!(idx.get_calendar_item_location("sym-dir@outside").unwrap().is_none());
    }

    #[test]
    fn malformed_calendars_json_watcher_keeps_rows_and_emits_no_event() {
        use crate::calendar_store::init_or_load_calendars;
        use rusqlite::Connection;

        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();
        init_or_load_calendars(vault).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault);
        let index = Mutex::new(SqliteIndex::open_or_rebuild(&db_path, vault).unwrap());
        let suppressor = EchoSuppressor::default();

        let cal_json = vault.join(".flownotes/calendars/calendars.json");
        fs::write(&cal_json, "{ truncated").unwrap();
        let (_, cal_ev) = process_fs_events_split(vault, &[cal_json], &index, &suppressor);
        assert!(cal_ev.is_empty());

        let conn = Connection::open(&db_path).unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM calendars", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn echo_suppressor_matches_nfc_and_nfd_paths() {
        let suppressor = EchoSuppressor::default();
        suppressor.mark_internal_write("Sin t\u{00ed}tulo.md");
        assert!(suppressor.is_suppressed("Sin ti\u{0301}tulo.md"));

        suppressor.record_known_hash("Sin t\u{00ed}tulo.md", "abc123");
        assert!(suppressor.matches_known_hash("Sin ti\u{0301}tulo.md", "abc123"));
        suppressor.forget_known_hash("Sin ti\u{0301}tulo.md");
        assert!(!suppressor.matches_known_hash("Sin t\u{00ed}tulo.md", "abc123"));
    }

    #[test]
    fn known_hash_skips_unchanged_echo_after_window_expires_but_emits_real_edit() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        init_or_load_vault(vault_dir.path(), app_data_dir.path()).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault_dir.path());
        let index = Mutex::new(SqliteIndex::open_or_rebuild(&db_path, vault_dir.path()).unwrap());
        let suppressor = EchoSuppressor::new(Duration::from_millis(20));

        let note_id = "01JKNOWNHASH00000000000001";
        let rel = "Sin título.md";
        write_note_file(vault_dir.path(), rel, note_id, "Sin título", "Texto inicial");
        let abs = vault_dir.path().join(rel);
        let initial_bytes = fs::read(&abs).unwrap();
        let initial_hash = sync_protocol::sha256(&initial_bytes);
        {
            let idx = index.lock().unwrap();
            idx.upsert_note(&make_doc(rel, note_id, "Sin título", "Texto inicial"))
                .unwrap();
        }
        suppressor.record_known_hash(rel, &initial_hash);

        // Even after the timed window expires, identical bytes produce no event.
        thread::sleep(Duration::from_millis(40));
        let unchanged = process_fs_events(vault_dir.path(), &[abs.clone()], &index, &suppressor);
        assert!(unchanged.is_empty());

        // Real external modification changes bytes and still emits Modified.
        write_note_file(
            vault_dir.path(),
            rel,
            note_id,
            "Sin título",
            "Texto cambiado afuera",
        );
        let changed = process_fs_events(vault_dir.path(), &[abs], &index, &suppressor);
        assert_eq!(
            changed,
            vec![VaultChangeEvent {
                kind: VaultChangeKind::Modified,
                rel_path: rel.to_string(),
                note_id: Some(note_id.to_string()),
            }]
        );
    }
}
