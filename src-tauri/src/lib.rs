pub mod atomic_fs;
pub mod backup;
pub mod calendar_alarms;
pub mod calendar_ics;
pub mod calendar_models;
pub mod calendar_store;
pub mod error;
pub mod frontmatter;
pub mod fs_ops;
pub mod history;
pub mod models;
pub mod sqlite_index;
pub mod sync;
pub mod trash;
pub mod vault;
pub mod watcher;

use crate::calendar_ics::{
    apply_recurrence_mutation, compute_overdue_summary, expand_occurrences,
    find_active_todo_occurrence, format_rrule_spec, normalize_priority, parse_datetime_input,
    parse_rrule_spec, serialize_ics_bundle, serialize_ics_resource, ComponentPatch, IcsDateTime,
    ParsedCalendarResource, ParsedComponent, RecurrenceMutationResult,
};
use crate::calendar_models::{
    CalendarConfigState, CalendarDef, CalendarItemDetail, CalendarItemKind, CalendarItemSummary,
    CalendarOccurrence, CalendarSearchHit, CreateCalendarInput, CreateCalendarItemInput,
    DeleteCalendarTarget, ImportIcsResult, NoteCalendarLinks, NoteTaskSyncPatch, RecurrenceScope,
    TaskCompletionResult, TaskListItem, UpdateCalendarInput, UpdateCalendarItemInput,
    UpdateCalendarPreferencesInput,
};
use crate::error::AppError;
use crate::models::{
    AppConfig, BacklinkHit, HistorySnapshotMeta, MoveResult, NoteDocument, NoteMeta,
    RenameResult, SaveNoteInput, SearchHit, TagDef, ThemeMode, TrashEntry,
    TrashKind, TreeNode, VaultSummary,
};
use crate::sqlite_index::SqliteIndex;
use crate::watcher::{EchoSuppressor, RecommendedDebouncer};
use chrono::{DateTime, Duration, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{Emitter, Manager, State};
use ulid::Ulid;
use walkdir::WalkDir;

const MAX_RECENT_VAULTS: usize = 10;
const FLOWNOTES_DIR: &str = ".flownotes";
const TAGS_REL_PATH: &str = ".flownotes/tags.json";
const DEFAULT_OVERDUE_LOOKBACK_DAYS: u32 = 90;

struct AlarmTaskGuard(tokio::task::AbortHandle);

impl Drop for AlarmTaskGuard {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub struct ActiveVault {
    pub vault_path: PathBuf,
    pub index: Arc<Mutex<SqliteIndex>>,
    pub suppressor: Arc<EchoSuppressor>,
    _watcher_guard: Option<RecommendedDebouncer>,
    _alarm_guard: Option<AlarmTaskGuard>,
}

pub struct AppState {
    pub app_data_dir: PathBuf,
    pub active: Arc<Mutex<Option<ActiveVault>>>,
}

fn lock_mutex<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

async fn run_blocking<T, F>(f: F) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, AppError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))?
}

fn active_handles(
    state: &AppState,
) -> Result<(PathBuf, Arc<Mutex<SqliteIndex>>, Arc<EchoSuppressor>), AppError> {
    let guard = lock_mutex(&state.active);
    let active = guard.as_ref().ok_or(AppError::VaultNotSelected)?;
    Ok((
        active.vault_path.clone(),
        Arc::clone(&active.index),
        Arc::clone(&active.suppressor),
    ))
}

pub(crate) fn resolve_backups_dir(app_data_dir: &Path, vault_path: &Path, cfg: &AppConfig) -> PathBuf {
    if let Some(custom) = cfg.backups_dir.as_deref().map(str::trim) {
        if !custom.is_empty() {
            return PathBuf::from(custom);
        }
    }
    let normalized = vault_path
        .canonicalize()
        .unwrap_or_else(|_| vault_path.to_path_buf());
    let raw_name = normalized
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("vault");
    let mut slug: String = raw_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    while slug.contains("--") {
        slug = slug.replace("--", "-");
    }
    let slug = slug.trim_matches('-');
    let slug = if slug.is_empty() { "vault" } else { slug };

    let mut hasher = Sha256::new();
    hasher.update(normalized.to_string_lossy().as_bytes());
    let digest = hasher.finalize();
    let mut short_hash = String::with_capacity(8);
    for byte in &digest[..4] {
        use std::fmt::Write;
        let _ = write!(&mut short_hash, "{byte:02x}");
    }
    app_data_dir
        .join("backups")
        .join(format!("{slug}-{short_hash}"))
}

fn validate_backup_retention_days(days: u32) -> Result<u32, AppError> {
    if !(7..=30).contains(&days) {
        return Err(AppError::InvalidInput(
            "La retención de respaldos debe estar entre 7 y 30 días".to_string(),
        ));
    }
    Ok(days)
}

fn verify_internal_dir_within_vault(vault_canon: &Path, candidate: &Path) -> Result<(), AppError> {
    let mut cur = candidate;
    loop {
        if let Ok(meta) = std::fs::symlink_metadata(cur) {
            if meta.file_type().is_symlink() {
                let canon = cur.canonicalize().map_err(|_| {
                    AppError::InvalidInput("El directorio de assets escapa del Vault".to_string())
                })?;
                if !canon.starts_with(vault_canon) {
                    return Err(AppError::InvalidInput(
                        "El directorio de assets escapa del Vault".to_string(),
                    ));
                }
            } else if cur.exists() {
                let canon = cur.canonicalize()?;
                if !canon.starts_with(vault_canon) {
                    return Err(AppError::InvalidInput(
                        "El directorio de assets escapa del Vault".to_string(),
                    ));
                }
                break;
            }
        }
        if cur == vault_canon {
            break;
        }
        let Some(parent) = cur.parent() else {
            return Err(AppError::InvalidInput(
                "El directorio de assets escapa del Vault".to_string(),
            ));
        };
        cur = parent;
    }
    Ok(())
}

fn grant_vault_asset_scope(app_handle: &tauri::AppHandle, vault_canon: &Path) -> Result<(), AppError> {
    let flownotes_dir = vault_canon.join(FLOWNOTES_DIR);
    let assets_dir = flownotes_dir.join("assets");
    verify_internal_dir_within_vault(vault_canon, &flownotes_dir)?;
    verify_internal_dir_within_vault(vault_canon, &assets_dir)?;
    std::fs::create_dir_all(&assets_dir)?;
    let assets_canon = assets_dir.canonicalize()?;
    if !assets_canon.starts_with(vault_canon) {
        return Err(AppError::InvalidInput(
            "El directorio de assets escapa del Vault".to_string(),
        ));
    }
    // Note: Do NOT call `forbid_directory` on a previously active Vault's assets dir.
    // In Tauri v2, `forbidden_patterns` is append-only and permanently overrides
    // `allowed_patterns` with no unforbid API, which would break switching back to Vault A.
    app_handle
        .asset_protocol_scope()
        .allow_directory(&assets_canon, true)
        .map_err(|err| AppError::Io(std::io::Error::other(err.to_string())))?;
    Ok(())
}

fn reconcile_tree_ids_from_index(
    nodes: &mut [TreeNode],
    idx: &SqliteIndex,
) -> Result<(), AppError> {
    for node in nodes.iter_mut() {
        if node.is_folder {
            reconcile_tree_ids_from_index(&mut node.children, idx)?;
        } else if let Some(indexed_id) = idx.get_id_by_rel_path(&node.rel_path)? {
            node.id = Some(indexed_id);
        }
    }
    Ok(())
}

fn get_vault_tree_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
) -> Result<Vec<TreeNode>, AppError> {
    let mut tree = fs_ops::build_vault_tree(vault_path)?;
    let idx = lock_mutex(index);
    reconcile_tree_ids_from_index(&mut tree, &idx)?;
    Ok(tree)
}

fn init_vault_and_index(
    vault_path: &Path,
    app_data_dir: &Path,
) -> Result<(PathBuf, VaultSummary, Arc<Mutex<SqliteIndex>>, Arc<EchoSuppressor>), AppError> {
    let recovered_sync_write = sync::recover_on_open(app_data_dir, vault_path).unwrap_or(false);
    let mut summary = vault::init_or_load_vault(vault_path, app_data_dir)?;
    let canon_path = vault_path
        .canonicalize()
        .unwrap_or_else(|_| vault_path.to_path_buf());
    summary.path = canon_path.to_string_lossy().into_owned();
    calendar_store::init_or_load_calendars(&canon_path)?;
    let db_path = vault::index_db_path(app_data_dir, &canon_path);
    let index = Arc::new(Mutex::new(SqliteIndex::open_or_rebuild(
        &db_path,
        &canon_path,
    )?));
    if recovered_sync_write {
        summary.note_count = lock_mutex(&index).reindex_all(&canon_path)?;
    }
    lock_mutex(&index).reindex_all_calendars(&canon_path)?;
    let suppressor = Arc::new(EchoSuppressor::default());
    Ok((canon_path, summary, index, suppressor))
}

fn spawn_alarm_for_active(
    active_arc: &Arc<Mutex<Option<ActiveVault>>>,
    app_handle: tauri::AppHandle,
    expected_vault_path: &Path,
) {
    let abort_handle = calendar_alarms::spawn_alarm_scheduler(app_handle, Arc::clone(active_arc));
    let mut guard = lock_mutex(active_arc);
    if let Some(active) = guard.as_mut() {
        if active.vault_path == expected_vault_path {
            active._alarm_guard = Some(AlarmTaskGuard(abort_handle));
            return;
        }
    }
    abort_handle.abort();
}

fn swap_active_vault(
    active_arc: &Arc<Mutex<Option<ActiveVault>>>,
    vault_path: PathBuf,
    index: Arc<Mutex<SqliteIndex>>,
    suppressor: Arc<EchoSuppressor>,
    app_handle: tauri::AppHandle,
) -> Result<(), AppError> {
    let is_same_vault = lock_mutex(active_arc)
        .as_ref()
        .map(|cur| cur.vault_path == vault_path)
        .unwrap_or(false);

    if !is_same_vault {
        // Start the new watcher before replacing the previous ActiveVault so failures
        // leave the previously healthy Vault, watcher, and alarm scheduler untouched.
        let watcher_guard = watcher::start_vault_watcher(
            vault_path.clone(),
            Arc::clone(&index),
            Arc::clone(&suppressor),
            app_handle.clone(),
        )?;
        let expected_path = vault_path.clone();
        let prev = lock_mutex(active_arc).replace(ActiveVault {
            vault_path,
            index,
            suppressor,
            _watcher_guard: Some(watcher_guard),
            _alarm_guard: None,
        });
        drop(prev);
        spawn_alarm_for_active(active_arc, app_handle, &expected_path);
        return Ok(());
    }

    // Re-selecting the same vault: stop its old watcher first to avoid overlap,
    // restoring ActiveVault (and its existing alarm scheduler) if starting the replacement fails.
    let mut prev = lock_mutex(active_arc).take();
    if let Some(ref mut old) = prev {
        old._watcher_guard.take();
    }
    match watcher::start_vault_watcher(
        vault_path.clone(),
        Arc::clone(&index),
        Arc::clone(&suppressor),
        app_handle.clone(),
    ) {
        Ok(watcher_guard) => {
            let expected_path = vault_path.clone();
            *lock_mutex(active_arc) = Some(ActiveVault {
                vault_path,
                index,
                suppressor,
                _watcher_guard: Some(watcher_guard),
                _alarm_guard: None,
            });
            drop(prev);
            spawn_alarm_for_active(active_arc, app_handle, &expected_path);
            Ok(())
        }
        Err(err) => {
            *lock_mutex(active_arc) = prev;
            Err(err)
        }
    }
}

fn normalize_preview_rel(vault_path: &Path, rel_path: &str) -> Option<(String, PathBuf)> {
    let raw = Path::new(rel_path);
    if raw.is_absolute() || rel_path.starts_with('/') || rel_path.starts_with('\\') {
        return None;
    }
    let mut parts = Vec::new();
    for seg in rel_path.split(['/', '\\']) {
        match seg {
            "" | "." => continue,
            ".." => return None,
            other => parts.push(other),
        }
    }
    if parts.is_empty() || parts[0].eq_ignore_ascii_case(FLOWNOTES_DIR) {
        return None;
    }
    let mut abs = vault_path.to_path_buf();
    for part in &parts {
        abs.push(part);
    }
    Some((parts.join("/"), abs))
}

fn collect_md_rel_paths(vault_path: &Path, target_rel: &str) -> Vec<String> {
    let Some((norm, abs)) = normalize_preview_rel(vault_path, target_rel) else {
        return Vec::new();
    };
    if !abs.exists() {
        return Vec::new();
    }
    if abs.is_file() {
        let bytes = norm.as_bytes();
        return if bytes.len() >= 3 && bytes[bytes.len() - 3..].eq_ignore_ascii_case(b".md") {
            vec![norm]
        } else {
            Vec::new()
        };
    }
    WalkDir::new(&abs)
        .into_iter()
        .filter_entry(|entry| {
            entry.depth() == 0 || entry.file_name().to_str() != Some(FLOWNOTES_DIR)
        })
        .filter_map(Result::ok)
        .filter(|entry| {
            if !entry.file_type().is_file() {
                return false;
            }
            let Some(name) = entry.file_name().to_str() else {
                return false;
            };
            !name.contains(".tmp.")
                && entry
                    .path()
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("md"))
                    .unwrap_or(false)
        })
        .filter_map(|entry| {
            let rel = entry.path().strip_prefix(vault_path).ok()?;
            let mut parts = Vec::new();
            for component in rel.components() {
                if let Component::Normal(seg) = component {
                    parts.push(seg.to_string_lossy().into_owned());
                }
            }
            if parts.is_empty() {
                None
            } else {
                Some(parts.join("/"))
            }
        })
        .collect()
}

fn collect_existing_ids(
    index: &Mutex<SqliteIndex>,
    old_md_paths: &[String],
) -> Result<HashMap<String, String>, AppError> {
    let mut ids = HashMap::new();
    let idx = lock_mutex(index);
    for rel in old_md_paths {
        if let Some(id) = idx.get_id_by_rel_path(rel)? {
            ids.insert(rel.clone(), id);
        }
    }
    Ok(ids)
}

fn build_id_hints_for_move(
    is_folder: bool,
    old_root_norm: &str,
    new_root_rel: &str,
    old_md_paths: &[String],
    old_ids: &HashMap<String, String>,
) -> HashMap<String, String> {
    let mut hints = HashMap::new();
    if is_folder {
        let old_prefix = format!("{old_root_norm}/");
        for old_rel in old_md_paths {
            if let (Some(sub), Some(old_id)) =
                (old_rel.strip_prefix(&old_prefix), old_ids.get(old_rel))
            {
                hints.insert(format!("{new_root_rel}/{sub}"), old_id.clone());
            }
        }
    } else if let Some(old_id) = old_ids.get(old_root_norm) {
        hints.insert(new_root_rel.to_string(), old_id.clone());
    }
    hints
}

fn sync_moved_paths_in_index(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
    old_md_paths: &[String],
    new_md_paths: &[String],
    id_hints_by_new: &HashMap<String, String>,
    rewritten_notes: &[String],
) -> Result<(), AppError> {
    for rel in new_md_paths {
        suppressor.mark_internal_write(rel);
    }
    for rel in rewritten_notes {
        suppressor.mark_internal_write(rel);
    }

    let new_set: HashSet<&str> = new_md_paths.iter().map(String::as_str).collect();
    let idx = lock_mutex(index);
    for rel in new_md_paths {
        let hint = id_hints_by_new.get(rel).map(String::as_str);
        let _ = watcher::index_note_from_disk_with_id_hint(vault_path, &idx, rel, hint)?;
    }
    for old_rel in old_md_paths {
        if !new_set.contains(old_rel.as_str()) {
            idx.remove_note_by_path(old_rel)?;
        }
    }
    for rel in rewritten_notes {
        let _ = watcher::index_note_from_disk(vault_path, &idx, rel)?;
    }
    Ok(())
}

fn rename_node_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
    rel_path: &str,
    new_name: &str,
    update_links: bool,
) -> Result<RenameResult, AppError> {
    let old_norm = normalize_preview_rel(vault_path, rel_path)
        .map(|(n, _)| n)
        .unwrap_or_else(|| rel_path.replace('\\', "/"));
    let old_md_paths = collect_md_rel_paths(vault_path, rel_path);
    let old_ids = collect_existing_ids(index, &old_md_paths)?;
    let single_existing_id = old_ids.get(&old_norm).map(String::as_str);

    let mut mark_pre_write = |rel: &str| suppressor.mark_internal_write(rel);
    mark_pre_write(&old_norm);
    for rel in &old_md_paths {
        mark_pre_write(rel);
    }

    let mut result = fs_ops::rename_node_with_hooks(
        vault_path,
        rel_path,
        new_name,
        update_links,
        single_existing_id,
        &mut mark_pre_write,
    )?;
    mark_pre_write(&result.updated_rel_path);
    if old_norm != result.updated_rel_path {
        suppressor.forget_known_hash(&old_norm);
    }
    if let Some(ref hash) = result.updated_content_hash {
        suppressor.record_known_hash(&result.updated_rel_path, hash);
    }
    let new_md_paths = if result.node.is_folder {
        collect_md_rel_paths(vault_path, &result.updated_rel_path)
    } else {
        vec![result.updated_rel_path.clone()]
    };
    let id_hints_by_new = build_id_hints_for_move(
        result.node.is_folder,
        &old_norm,
        &result.updated_rel_path,
        &old_md_paths,
        &old_ids,
    );
    sync_moved_paths_in_index(
        vault_path,
        index,
        suppressor,
        &old_md_paths,
        &new_md_paths,
        &id_hints_by_new,
        &result.rewritten_notes,
    )?;
    reconcile_tree_ids_from_index(std::slice::from_mut(&mut result.node), &lock_mutex(index))?;

    Ok(result)
}

fn move_node_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
    rel_path: &str,
    new_parent_rel_path: &str,
    update_links: bool,
) -> Result<MoveResult, AppError> {
    let old_norm = normalize_preview_rel(vault_path, rel_path)
        .map(|(n, _)| n)
        .unwrap_or_else(|| rel_path.replace('\\', "/"));
    let old_md_paths = collect_md_rel_paths(vault_path, rel_path);
    let old_ids = collect_existing_ids(index, &old_md_paths)?;

    let mut mark_pre_write = |rel: &str| suppressor.mark_internal_write(rel);
    mark_pre_write(&old_norm);
    for rel in &old_md_paths {
        mark_pre_write(rel);
    }

    let mut result = fs_ops::move_node_with_hook(
        vault_path,
        rel_path,
        new_parent_rel_path,
        update_links,
        &mut mark_pre_write,
    )?;
    mark_pre_write(&result.node.rel_path);
    let new_md_paths = if result.node.is_folder {
        collect_md_rel_paths(vault_path, &result.node.rel_path)
    } else {
        vec![result.node.rel_path.clone()]
    };
    let id_hints_by_new = build_id_hints_for_move(
        result.node.is_folder,
        &old_norm,
        &result.node.rel_path,
        &old_md_paths,
        &old_ids,
    );
    sync_moved_paths_in_index(
        vault_path,
        index,
        suppressor,
        &old_md_paths,
        &new_md_paths,
        &id_hints_by_new,
        &result.rewritten_notes,
    )?;
    reconcile_tree_ids_from_index(std::slice::from_mut(&mut result.node), &lock_mutex(index))?;

    Ok(result)
}

#[tauri::command]
fn health_check() -> &'static str {
    "ok"
}

#[tauri::command]
fn desktop_platform() -> &'static str {
    std::env::consts::OS
}

#[tauri::command]
fn get_app_config(state: State<'_, AppState>) -> Result<AppConfig, AppError> {
    vault::load_app_config(&state.app_data_dir)
}

#[tauri::command]
fn update_app_config(
    state: State<'_, AppState>,
    theme: Option<ThemeMode>,
    sidebar_collapsed: Option<bool>,
    backup_retention_days: Option<u32>,
    backups_dir: Option<String>,
) -> Result<AppConfig, AppError> {
    let mut cfg = vault::load_app_config(&state.app_data_dir)?;
    if let Some(t) = theme {
        cfg.theme = t;
    }
    if let Some(collapsed) = sidebar_collapsed {
        cfg.sidebar_collapsed = collapsed;
    }
    if let Some(days) = backup_retention_days {
        cfg.backup_retention_days = validate_backup_retention_days(days)?;
    }
    if let Some(dir) = backups_dir {
        let trimmed = dir.trim();
        cfg.backups_dir = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    vault::save_app_config(&state.app_data_dir, &cfg)?;
    Ok(cfg)
}

#[tauri::command]
async fn select_or_create_vault(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<VaultSummary, AppError> {
    let app_data_dir = state.app_data_dir.clone();
    let active_arc = Arc::clone(&state.active);
    run_blocking(move || {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err(AppError::InvalidInput(
                "La ruta del Vault no puede estar vacía".to_string(),
            ));
        }
        let raw_path = PathBuf::from(trimmed);
        let (vault_path, summary, index, suppressor) =
            init_vault_and_index(&raw_path, &app_data_dir)?;

        grant_vault_asset_scope(&app_handle, &vault_path)?;
        swap_active_vault(
            &active_arc,
            vault_path.clone(),
            index,
            suppressor,
            app_handle,
        )?;

        let mut cfg = vault::load_app_config(&app_data_dir)?;
        cfg.active_vault_path = Some(summary.path.clone());
        cfg.recent_vaults.retain(|p| p != &summary.path);
        cfg.recent_vaults.insert(0, summary.path.clone());
        cfg.recent_vaults.truncate(MAX_RECENT_VAULTS);
        vault::save_app_config(&app_data_dir, &cfg)?;

        Ok(summary)
    })
    .await
}

#[tauri::command]
async fn get_vault_tree(state: State<'_, AppState>) -> Result<Vec<TreeNode>, AppError> {
    let (vault_path, index, _) = active_handles(&state)?;
    run_blocking(move || {
        let access = sync::vault_lock(&vault_path);
        let _guard = lock_mutex(&access);
        get_vault_tree_impl(&vault_path, &index)
    })
    .await
}

#[tauri::command]
async fn search_vault(
    state: State<'_, AppState>,
    query: String,
    limit: usize,
) -> Result<Vec<SearchHit>, AppError> {
    let (_, index, _) = active_handles(&state)?;
    run_blocking(move || {
        let idx = lock_mutex(&index);
        idx.search_vault(&query, limit)
    })
    .await
}

#[tauri::command]
async fn read_note(state: State<'_, AppState>, note_id: String) -> Result<NoteDocument, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        let rel_path = {
            let idx = lock_mutex(&index);
            idx.get_rel_path_by_id(&note_id)?
        }
        .ok_or_else(|| AppError::NotFound(note_id))?;
        let doc = fs_ops::read_note_by_rel_path(&vault_path, &rel_path)?;
        if let Some(ref hash) = doc.content_hash {
            suppressor.record_known_hash(&doc.meta.rel_path, hash);
        }
        Ok(doc)
    })
    .await
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveNoteResult {
    pub note: NoteDocument,
    pub calendar_sync_patches: Vec<NoteTaskSyncPatch>,
    #[serde(default)]
    pub calendar_changed: bool,
}

fn resolve_display_tz(cfg: &CalendarConfigState) -> Tz {
    cfg.display_timezone
        .as_deref()
        .or(Some(cfg.default_timezone.as_str()))
        .and_then(|s| s.parse::<Tz>().ok())
        .unwrap_or(chrono_tz::UTC)
}

fn resolve_default_tz_name(cfg: &CalendarConfigState) -> String {
    if cfg.default_timezone.parse::<Tz>().is_ok() {
        cfg.default_timezone.clone()
    } else {
        "UTC".to_string()
    }
}

fn resolve_local_datetime_in_tz(tz: Tz, ndt: NaiveDateTime) -> DateTime<Tz> {
    tz.from_local_datetime(&ndt)
        .earliest()
        .or_else(|| tz.from_local_datetime(&ndt).latest())
        .unwrap_or_else(|| {
            let shifted = ndt + Duration::hours(1);
            tz.from_local_datetime(&shifted)
                .earliest()
                .unwrap_or_else(|| ndt.and_utc().with_timezone(&tz))
        })
}

fn parse_range_bound_utc(raw: &str, tz: Tz, is_end: bool) -> Result<i64, AppError> {
    let dt = parse_datetime_input(raw, Some(tz.name()), false)?;
    if is_end {
        if let IcsDateTime::Date(d) = dt {
            let eod = d
                .and_hms_opt(23, 59, 59)
                .ok_or_else(|| AppError::InvalidInput(format!("Fecha fuera de rango: {raw}")))?;
            return Ok(resolve_local_datetime_in_tz(tz, eod).timestamp());
        }
    }
    Ok(dt.to_utc_secs(tz))
}

fn parse_now_utc(now_iso: &str) -> Result<i64, AppError> {
    if let Ok(dt) = DateTime::parse_from_rfc3339(now_iso.trim()) {
        return Ok(dt.timestamp());
    }
    let parsed = parse_datetime_input(now_iso, Some("UTC"), false)?;
    Ok(parsed.to_utc_secs(chrono_tz::UTC))
}

fn write_ics_in_place_atomic(
    vault_path: &Path,
    rel_path: &str,
    resource: &ParsedCalendarResource,
    suppressor: &EchoSuppressor,
) -> Result<(), AppError> {
    let abs_path = vault_path.join(rel_path);
    let calendars_root = vault_path.join(FLOWNOTES_DIR).join("calendars");
    trash::verify_within_dir(
        vault_path,
        &abs_path,
        "El archivo de calendario escapa del Vault",
    )?;
    trash::verify_within_dir(
        &calendars_root,
        &abs_path,
        "El archivo de calendario escapa de .flownotes/calendars",
    )?;
    let serialized = serialize_ics_resource(resource)?;
    suppressor.mark_internal_write(rel_path);
    atomic_fs::write_atomic(&abs_path, serialized.as_bytes())
}

fn upsert_calendar_file_to_index(
    vault_path: &Path,
    idx: &SqliteIndex,
    calendar_id: &str,
    rel_path: &str,
    resource: &ParsedCalendarResource,
) -> Result<(), AppError> {
    let mtime_ns = watcher::file_mtime_ns(&vault_path.join(rel_path));
    idx.upsert_calendar_resource(
        calendar_id,
        rel_path,
        mtime_ns,
        resource,
        &resource.master.body_md,
    )?;
    Ok(())
}

fn ensure_calendar_exists(vault_path: &Path, calendar_id: &str) -> Result<CalendarConfigState, AppError> {
    let cfg = calendar_store::init_or_load_calendars(vault_path)?;
    if !cfg.calendars.iter().any(|c| c.id == calendar_id) {
        return Err(AppError::NotFound(format!(
            "Calendario no encontrado: {calendar_id}"
        )));
    }
    Ok(cfg)
}

fn build_item_summary(
    resource: &ParsedCalendarResource,
    calendar_id: &str,
    display_tz: Tz,
    overdue_occurrence_start: Option<String>,
    missed_count: u32,
) -> CalendarItemSummary {
    let m = &resource.master;
    let all_day = m
        .dtstart
        .as_ref()
        .or(m.due.as_ref())
        .map(IcsDateTime::is_all_day)
        .unwrap_or(false);
    let timezone = m
        .dtstart
        .as_ref()
        .or(m.due.as_ref())
        .and_then(IcsDateTime::tzid)
        .map(str::to_string);
    CalendarItemSummary {
        uid: resource.uid.clone(),
        calendar_id: calendar_id.to_string(),
        kind: m.kind,
        summary: m.summary.clone(),
        dtstart: m.dtstart.as_ref().map(|dt| dt.to_iso_string(display_tz)),
        dtend: m.dtend.as_ref().map(|dt| dt.to_iso_string(display_tz)),
        due: m.due.as_ref().map(|dt| dt.to_iso_string(display_tz)),
        all_day,
        timezone,
        status: m.status.clone(),
        priority: m.priority,
        is_recurring: m.rrule.is_some() || !m.rdates.is_empty(),
        related_to_uid: m.related_to_uid.clone(),
        source_note_id: m.source_note_id.clone(),
        categories: m.categories.clone(),
        color_override: m.color_override.clone(),
        overdue_occurrence_start,
        missed_count,
    }
}

fn build_override_occurrence(
    ov: &ParsedComponent,
    calendar_id: &str,
    display_tz: Tz,
) -> CalendarOccurrence {
    let rec_id = ov.recurrence_id.as_ref();
    let anchor = ov.dtstart.as_ref().or(ov.due.as_ref()).or(rec_id);
    let all_day = anchor.map(IcsDateTime::is_all_day).unwrap_or(false);
    let start_iso = anchor
        .map(|dt| dt.to_iso_string(display_tz))
        .unwrap_or_default();
    let occ_start = rec_id
        .or(anchor)
        .map(IcsDateTime::to_occurrence_start_iso)
        .unwrap_or_default();
    let timezone = anchor.and_then(IcsDateTime::tzid).map(str::to_string);
    CalendarOccurrence {
        uid: ov.uid.clone(),
        calendar_id: calendar_id.to_string(),
        kind: ov.kind,
        summary: ov.summary.clone(),
        description: ov.description.clone(),
        location: ov.location.clone(),
        url: ov.url.clone(),
        occurrence_start: occ_start,
        start: start_iso,
        end: ov.dtend.as_ref().map(|dt| dt.to_iso_string(display_tz)),
        due: ov.due.as_ref().map(|dt| dt.to_iso_string(display_tz)),
        all_day,
        timezone,
        status: ov.status.clone(),
        priority: ov.priority,
        percent_complete: ov.percent_complete,
        is_recurring: true,
        is_override: true,
        related_to_uid: ov.related_to_uid.clone(),
        source_note_id: ov.source_note_id.clone(),
        categories: ov.categories.clone(),
        color_override: ov.color_override.clone(),
        transp: ov.transp.clone(),
        completed_at: ov
            .completed
            .map(|c| c.to_rfc3339_opts(SecondsFormat::Secs, true)),
        alarms: ov.alarms.clone(),
    }
}

fn build_item_detail(
    vault_path: &Path,
    idx: &SqliteIndex,
    resource: &ParsedCalendarResource,
    calendar_id: &str,
    display_tz: Tz,
) -> Result<CalendarItemDetail, AppError> {
    let m = &resource.master;
    let all_day = m
        .dtstart
        .as_ref()
        .or(m.due.as_ref())
        .map(IcsDateTime::is_all_day)
        .unwrap_or(false);
    let timezone = m
        .dtstart
        .as_ref()
        .or(m.due.as_ref())
        .and_then(IcsDateTime::tzid)
        .map(str::to_string);

    let child_paths = idx.list_child_task_paths(&resource.uid)?;
    let mut child_tasks = Vec::with_capacity(child_paths.len());
    for (child_cal_id, child_rel) in child_paths {
        if let Ok(child_res) = calendar_store::read_ics_resource(vault_path, &child_rel) {
            child_tasks.push(build_item_summary(&child_res, &child_cal_id, display_tz, None, 0));
        }
    }

    let linked_notes = idx.get_linked_notes_for_calendar_item(&resource.uid)?;
    let overrides = resource
        .overrides
        .iter()
        .map(|ov| build_override_occurrence(ov, calendar_id, display_tz))
        .collect();

    let content_hash = idx.get_calendar_item_location(&resource.uid)?
        .and_then(|(_, path)| sync::inventory::safe_path(vault_path, &path).ok())
        .and_then(|path| sync::journal::hash_file(&path).ok().map(|(hash, _)| hash));

    Ok(CalendarItemDetail {
        content_hash,
        uid: resource.uid.clone(),
        calendar_id: calendar_id.to_string(),
        kind: m.kind,
        summary: m.summary.clone(),
        description: m.description.clone(),
        body_md: m.body_md.clone(),
        desc_conflict: m.desc_conflict,
        location: m.location.clone(),
        url: m.url.clone(),
        dtstart: m.dtstart.as_ref().map(|dt| dt.to_iso_string(display_tz)),
        dtend: m.dtend.as_ref().map(|dt| dt.to_iso_string(display_tz)),
        due: m.due.as_ref().map(|dt| dt.to_iso_string(display_tz)),
        duration: m.duration.clone(),
        all_day,
        timezone,
        status: m.status.clone(),
        transp: m.transp.clone(),
        priority: m.priority,
        percent_complete: m.percent_complete,
        completed_at: m
            .completed
            .map(|c| c.to_rfc3339_opts(SecondsFormat::Secs, true)),
        sequence: m.sequence,
        recurrence: m.rrule.as_deref().map(parse_rrule_spec),
        rdates: m.rdates.iter().map(IcsDateTime::to_occurrence_start_iso).collect(),
        exdates: m.exdates.iter().map(IcsDateTime::to_occurrence_start_iso).collect(),
        related_to_uid: m.related_to_uid.clone(),
        source_note_id: m.source_note_id.clone(),
        categories: m.categories.clone(),
        color_override: m.color_override.clone(),
        alarms: m.alarms.clone(),
        overrides,
        child_tasks,
        linked_notes,
    })
}

fn is_resource_recurring(resource: &ParsedCalendarResource) -> bool {
    resource.master.rrule.is_some() || !resource.master.rdates.is_empty()
}

fn recurring_todo_status_snapshot(
    resource: &ParsedCalendarResource,
    now_utc_secs: i64,
) -> Result<(bool, Option<String>), AppError> {
    let active = find_active_todo_occurrence(resource, now_utc_secs, DEFAULT_OVERDUE_LOOKBACK_DAYS)?;
    match active {
        Some((occ_start, _)) => Ok((false, Some(occ_start))),
        None => Ok((true, None)),
    }
}

fn latest_completed_override_iso(resource: &ParsedCalendarResource) -> Option<String> {
    let fallback_tz = resource
        .master
        .dtstart
        .as_ref()
        .or(resource.master.due.as_ref())
        .and_then(IcsDateTime::tzid)
        .and_then(|s| s.parse::<Tz>().ok())
        .unwrap_or(chrono_tz::UTC);
    resource
        .overrides
        .iter()
        .filter(|ov| ov.status.eq_ignore_ascii_case("COMPLETED"))
        .filter_map(|ov| {
            let rec = ov.recurrence_id.as_ref()?;
            Some((rec.to_utc_secs(fallback_tz), rec.to_occurrence_start_iso()))
        })
        .max_by_key(|(ts, _)| *ts)
        .map(|(_, iso)| iso)
}

fn patch_source_note_task_line(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
    note_id: &str,
    uid: &str,
    new_uid: Option<&str>,
    new_summary: Option<&str>,
    new_checked: Option<bool>,
) -> Result<Option<(String, String)>, AppError> {
    let rel_path = {
        let idx = lock_mutex(index);
        idx.get_rel_path_by_id(note_id)?
    };
    let Some(rel_path) = rel_path else {
        return Ok(None);
    };
    let abs_path = vault_path.join(&rel_path);
    if !abs_path.is_file() {
        return Ok(None);
    }

    let raw = std::fs::read_to_string(&abs_path)?;
    let fallback_title = abs_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (fm, body, _) = frontmatter::parse_markdown_note(&raw, &fallback_title);
    let Some(patched_body) =
        calendar_store::patch_markdown_task_line(&body, uid, new_uid, new_summary, new_checked)
    else {
        return Ok(None);
    };

    let serialized = frontmatter::serialize_markdown_note(&fm, &patched_body)?;
    let new_hash = sync_protocol::sha256(serialized.as_bytes());
    suppressor.mark_internal_write(&rel_path);
    atomic_fs::write_atomic(&abs_path, serialized.as_bytes())?;
    suppressor.mark_internal_write(&rel_path);
    suppressor.record_known_hash(&rel_path, &new_hash);

    let idx = lock_mutex(index);
    let _ = watcher::index_note_from_disk(vault_path, &idx, &rel_path)?;
    Ok(Some((rel_path, new_hash)))
}

#[allow(clippy::too_many_arguments)]
fn try_patch_source_note(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
    note_id: String,
    uid: String,
    new_uid: Option<String>,
    summary_to_write: Option<&str>,
    checked_to_write: Option<bool>,
    patch_summary: String,
    patch_checked: bool,
) -> Option<NoteTaskSyncPatch> {
    match patch_source_note_task_line(
        vault_path,
        index,
        suppressor,
        &note_id,
        &uid,
        new_uid.as_deref(),
        summary_to_write,
        checked_to_write,
    ) {
        Ok(Some((_, note_content_hash))) => Some(NoteTaskSyncPatch {
            note_id,
            uid,
            new_uid,
            summary: patch_summary,
            checked: patch_checked,
            note_content_hash: Some(note_content_hash),
        }),
        Ok(None) => None,
        Err(err) => {
            eprintln!(
                "No se pudo sincronizar la tarea '{uid}' con la nota origen '{note_id}': {err}"
            );
            None
        }
    }
}

fn sync_note_calendar_markers(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
    note_id: &str,
    prev_body: &str,
    curr_body: &str,
    now_utc: DateTime<Utc>,
) -> Result<(Vec<NoteTaskSyncPatch>, bool), AppError> {
    let mut changed = false;
    let prev_markers = calendar_store::scan_markdown_calendar_markers(prev_body);
    let prev_checked_map: HashMap<String, bool> = prev_markers
        .tasks
        .into_iter()
        .map(|t| (t.uid, t.checked))
        .collect();
    let curr_markers = calendar_store::scan_markdown_calendar_markers(curr_body);

    let mut present_uids: HashSet<String> = HashSet::new();
    let mut patches: Vec<NoteTaskSyncPatch> = Vec::new();
    let now_secs = now_utc.timestamp();

    // 1. Sync <!-- fn-cal:<uid> --> checklist lines (only when owned by this note).
    for task in curr_markers.tasks {
        if !present_uids.insert(task.uid.clone()) {
            continue;
        }
        let loc = lock_mutex(index).get_calendar_item_location(&task.uid)?;
        let Some((cal_id, rel_path)) = loc else {
            continue;
        };
        let Ok(mut resource) = calendar_store::read_ics_resource(vault_path, &rel_path) else {
            continue;
        };
        if resource.master.kind != CalendarItemKind::Vtodo {
            continue;
        }
        // Review Focus #3: NEVER mutate a VTODO owned by another note (or detached).
        if resource.master.source_note_id.as_deref() != Some(note_id) {
            continue;
        }

        let mut modified = false;
        let trimmed_text = task.text.trim();
        if !trimmed_text.is_empty() && trimmed_text != resource.master.summary.trim() {
            let patch = ComponentPatch {
                summary: Some(trimmed_text.to_string()),
                ..Default::default()
            };
            if let RecurrenceMutationResult::UpdateSingle(updated) =
                apply_recurrence_mutation(&resource, RecurrenceScope::All, None, patch, "")?
            {
                resource = updated;
                modified = true;
            }
        }

        let is_recurring = is_resource_recurring(&resource);
        if task.checked {
            if is_recurring {
                if let Some((active_occ, _)) = find_active_todo_occurrence(
                    &resource,
                    now_secs,
                    DEFAULT_OVERDUE_LOOKBACK_DAYS,
                )? {
                    let patch = ComponentPatch {
                        status: Some("COMPLETED".to_string()),
                        completed: Some(Some(now_utc)),
                        percent_complete: Some(Some(100)),
                        ..Default::default()
                    };
                    if let RecurrenceMutationResult::UpdateSingle(updated) =
                        apply_recurrence_mutation(
                            &resource,
                            RecurrenceScope::This,
                            Some(&active_occ),
                            patch,
                            "",
                        )?
                    {
                        resource = updated;
                        modified = true;
                    }
                }
                let (all_done, _) = recurring_todo_status_snapshot(&resource, now_secs)?;
                if !all_done {
                    patches.push(NoteTaskSyncPatch {
                        note_id: note_id.to_string(),
                        uid: task.uid.clone(),
                        new_uid: None,
                        summary: resource.master.summary.clone(),
                        checked: false,
                        note_content_hash: None,
                    });
                }
            } else if !resource.master.status.eq_ignore_ascii_case("COMPLETED") {
                let patch = ComponentPatch {
                    status: Some("COMPLETED".to_string()),
                    completed: Some(Some(now_utc)),
                    percent_complete: Some(Some(100)),
                    ..Default::default()
                };
                if let RecurrenceMutationResult::UpdateSingle(updated) =
                    apply_recurrence_mutation(&resource, RecurrenceScope::All, None, patch, "")?
                {
                    resource = updated;
                    modified = true;
                }
            }
        } else if is_recurring {
            // Only reopen a recurring occurrence when the checkbox transitioned from [x] -> [ ].
            if prev_checked_map.get(&task.uid).copied() == Some(true) {
                let reopen_patch = ComponentPatch {
                    status: Some("NEEDS-ACTION".to_string()),
                    completed: Some(None),
                    percent_complete: Some(Some(0)),
                    ..Default::default()
                };
                if let Some(last_occ) = latest_completed_override_iso(&resource) {
                    if let RecurrenceMutationResult::UpdateSingle(updated) =
                        apply_recurrence_mutation(
                            &resource,
                            RecurrenceScope::This,
                            Some(&last_occ),
                            reopen_patch,
                            "",
                        )?
                    {
                        resource = updated;
                        modified = true;
                    }
                } else if resource.master.status.eq_ignore_ascii_case("COMPLETED") {
                    if let RecurrenceMutationResult::UpdateSingle(updated) =
                        apply_recurrence_mutation(
                            &resource,
                            RecurrenceScope::All,
                            None,
                            reopen_patch,
                            "",
                        )?
                    {
                        resource = updated;
                        modified = true;
                    }
                }
            }
        } else if resource.master.status.eq_ignore_ascii_case("COMPLETED") {
            let patch = ComponentPatch {
                status: Some("NEEDS-ACTION".to_string()),
                completed: Some(None),
                percent_complete: Some(Some(0)),
                ..Default::default()
            };
            if let RecurrenceMutationResult::UpdateSingle(updated) =
                apply_recurrence_mutation(&resource, RecurrenceScope::All, None, patch, "")?
            {
                resource = updated;
                modified = true;
            }
        }

        if modified {
            changed = true;
            write_ics_in_place_atomic(vault_path, &rel_path, &resource, suppressor)?;
            let idx = lock_mutex(index);
            upsert_calendar_file_to_index(vault_path, &idx, &cal_id, &rel_path, &resource)?;
        }
    }

    // 2. Detach X-FLOWNOTES-SOURCE-NOTE-ID for owned VTODOs whose line was removed (never delete .ics).
    let owned_uids = lock_mutex(index).list_source_task_uids_for_note(note_id)?;
    for uid in owned_uids {
        if present_uids.contains(&uid) {
            continue;
        }
        let loc = lock_mutex(index).get_calendar_item_location(&uid)?;
        let Some((cal_id, rel_path)) = loc else {
            continue;
        };
        let Ok(resource) = calendar_store::read_ics_resource(vault_path, &rel_path) else {
            continue;
        };
        if resource.master.source_note_id.as_deref() != Some(note_id) {
            continue;
        }
        let patch = ComponentPatch {
            source_note_id: Some(None),
            ..Default::default()
        };
        if let RecurrenceMutationResult::UpdateSingle(updated) =
            apply_recurrence_mutation(&resource, RecurrenceScope::All, None, patch, "")?
        {
            changed = true;
            write_ics_in_place_atomic(vault_path, &rel_path, &updated, suppressor)?;
            let idx = lock_mutex(index);
            upsert_calendar_file_to_index(vault_path, &idx, &cal_id, &rel_path, &updated)?;
        }
    }

    // 3. Sync <!-- fn-event:<uid> --> embeds into VEVENT X-FLOWNOTES-NOTE-IDS and SQLite embed role.
    let curr_events: HashSet<String> = curr_markers.event_embeds.into_iter().collect();
    let prev_events = lock_mutex(index).list_embedded_event_uids_for_note(note_id)?;

    for uid in &curr_events {
        let loc = lock_mutex(index).get_calendar_item_location(uid)?;
        let Some((cal_id, rel_path)) = loc else {
            continue;
        };
        let Ok(resource) = calendar_store::read_ics_resource(vault_path, &rel_path) else {
            continue;
        };
        if resource.master.kind != CalendarItemKind::Vevent {
            continue;
        }
        if resource.master.note_ids.iter().any(|id| id == note_id) {
            continue;
        }
        let mut next_ids = resource.master.note_ids.clone();
        next_ids.push(note_id.to_string());
        let patch = ComponentPatch {
            note_ids: Some(next_ids),
            ..Default::default()
        };
        if let RecurrenceMutationResult::UpdateSingle(updated) =
            apply_recurrence_mutation(&resource, RecurrenceScope::All, None, patch, "")?
        {
            changed = true;
            write_ics_in_place_atomic(vault_path, &rel_path, &updated, suppressor)?;
            let idx = lock_mutex(index);
            upsert_calendar_file_to_index(vault_path, &idx, &cal_id, &rel_path, &updated)?;
        }
    }

    for uid in prev_events {
        if curr_events.contains(&uid) {
            continue;
        }
        let loc = lock_mutex(index).get_calendar_item_location(&uid)?;
        let Some((cal_id, rel_path)) = loc else {
            continue;
        };
        let Ok(resource) = calendar_store::read_ics_resource(vault_path, &rel_path) else {
            continue;
        };
        if resource.master.kind != CalendarItemKind::Vevent {
            continue;
        }
        if !resource.master.note_ids.iter().any(|id| id == note_id) {
            continue;
        }
        let next_ids: Vec<String> = resource
            .master
            .note_ids
            .iter()
            .filter(|id| id.as_str() != note_id)
            .cloned()
            .collect();
        let patch = ComponentPatch {
            note_ids: Some(next_ids),
            ..Default::default()
        };
        if let RecurrenceMutationResult::UpdateSingle(updated) =
            apply_recurrence_mutation(&resource, RecurrenceScope::All, None, patch, "")?
        {
            changed = true;
            write_ics_in_place_atomic(vault_path, &rel_path, &updated, suppressor)?;
            let idx = lock_mutex(index);
            upsert_calendar_file_to_index(vault_path, &idx, &cal_id, &rel_path, &updated)?;
        }
    }

    Ok((patches, changed))
}

fn save_note_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
    input: &SaveNoteInput,
    now_utc: DateTime<Utc>,
) -> Result<SaveNoteResult, AppError> {
    let current_rel_path = {
        let idx = lock_mutex(index);
        idx.get_rel_path_by_id(&input.note_id)?
    }
    .unwrap_or_else(|| input.rel_path.clone());

    let (prev_title, prev_body) = std::fs::read_to_string(vault_path.join(&current_rel_path))
        .ok()
        .map(|raw| {
            let (meta, body, _) = frontmatter::parse_markdown_note(&raw, "");
            (meta.title, body)
        })
        .unwrap_or_default();

    let mut mark_pre_write = |rel: &str| suppressor.mark_internal_write(rel);
    let (mut doc, rewritten_notes) =
        fs_ops::save_note_to_disk_with_hook(vault_path, &current_rel_path, input, &mut mark_pre_write)?;
    // Re-mark after completion so the full suppression window covers post-write echoes.
    mark_pre_write(&current_rel_path);
    mark_pre_write(&doc.meta.rel_path);
    if current_rel_path != doc.meta.rel_path {
        suppressor.forget_known_hash(&current_rel_path);
    }
    if let Some(ref hash) = doc.content_hash {
        suppressor.record_known_hash(&doc.meta.rel_path, hash);
    }
    for rel in &rewritten_notes {
        mark_pre_write(rel);
    }

    let mtime_ns = watcher::file_mtime_ns(&vault_path.join(&doc.meta.rel_path));
    {
        let idx = lock_mutex(index);
        idx.upsert_note_with_mtime(&doc, mtime_ns)?;
        for rel in &rewritten_notes {
            let _ = watcher::index_note_from_disk(vault_path, &idx, rel)?;
        }
    }

    let (calendar_sync_patches, calendar_changed) = sync_note_calendar_markers(
        vault_path,
        index,
        suppressor,
        &doc.meta.id,
        &prev_body,
        &doc.body,
        now_utc,
    )?;

    // Mirror recurring-task uncheck patches back onto disk and returned NoteDocument so
    // disk, SQLite, and UI stay consistent immediately.
    let mut patched_body = doc.body.clone();
    let mut body_changed = false;
    for patch in &calendar_sync_patches {
        if patch.new_uid.is_none() {
            if let Some(next) = calendar_store::patch_markdown_task_line(
                &patched_body,
                &patch.uid,
                None,
                None,
                Some(patch.checked),
            ) {
                patched_body = next;
                body_changed = true;
            }
        }
    }
    if body_changed {
        let abs_path = vault_path.join(&doc.meta.rel_path);
        if let Ok(raw) = std::fs::read_to_string(&abs_path) {
            let fallback_title = abs_path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            let (fm, _, _) = frontmatter::parse_markdown_note(&raw, &fallback_title);
            let serialized = frontmatter::serialize_markdown_note(&fm, &patched_body)?;
            let new_hash = sync_protocol::sha256(serialized.as_bytes());
            suppressor.mark_internal_write(&doc.meta.rel_path);
            atomic_fs::write_atomic(&abs_path, serialized.as_bytes())?;
            suppressor.mark_internal_write(&doc.meta.rel_path);
            suppressor.record_known_hash(&doc.meta.rel_path, &new_hash);
            doc.body = patched_body;
            doc.content_hash = Some(new_hash);
            let updated_mtime = watcher::file_mtime_ns(&abs_path);
            lock_mutex(index).upsert_note_with_mtime(&doc, updated_mtime)?;
        }
    }

    let calendar_changed = calendar_changed
        || (prev_title != doc.meta.title
            && !lock_mutex(index)
                .list_source_task_uids_for_note(&doc.meta.id)?
                .is_empty());
    Ok(SaveNoteResult {
        note: doc,
        calendar_sync_patches,
        calendar_changed,
    })
}

fn list_calendar_occurrences_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    range_start: &str,
    range_end: &str,
    calendar_ids: Option<&[String]>,
) -> Result<Vec<CalendarOccurrence>, AppError> {
    let cfg = calendar_store::init_or_load_calendars(vault_path)?;
    let display_tz = resolve_display_tz(&cfg);
    let start_utc = parse_range_bound_utc(range_start, display_tz, false)?;
    let end_utc = parse_range_bound_utc(range_end, display_tz, true)?;

    let paths =
        lock_mutex(index).list_calendar_item_rel_paths_for_range(calendar_ids, start_utc, end_utc)?;
    let mut all_occs = Vec::new();
    for (cal_id, rel_path) in paths {
        let resource = match calendar_store::read_ics_resource(vault_path, &rel_path) {
            Ok(res) => res,
            Err(err) => {
                eprintln!("No se pudo leer '{rel_path}': {err}");
                continue;
            }
        };
        match expand_occurrences(&resource, &cal_id, start_utc, end_utc, display_tz) {
            Ok(mut occs) => all_occs.append(&mut occs),
            Err(err) => eprintln!("No se pudo expandir '{rel_path}': {err}"),
        }
    }

    all_occs.sort_by(|a, b| {
        a.start
            .cmp(&b.start)
            .then_with(|| a.uid.cmp(&b.uid))
            .then_with(|| a.occurrence_start.cmp(&b.occurrence_start))
    });
    Ok(all_occs)
}

fn list_unscheduled_tasks_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    calendar_ids: Option<&[String]>,
) -> Result<Vec<CalendarItemSummary>, AppError> {
    let cfg = calendar_store::init_or_load_calendars(vault_path)?;
    let display_tz = resolve_display_tz(&cfg);
    let paths = lock_mutex(index).list_unscheduled_task_paths(calendar_ids)?;
    let mut items = Vec::with_capacity(paths.len());
    for (cal_id, rel_path) in paths {
        if let Ok(res) = calendar_store::read_ics_resource(vault_path, &rel_path) {
            items.push(build_item_summary(&res, &cal_id, display_tz, None, 0));
        }
    }
    Ok(items)
}

fn list_overdue_tasks_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    now_iso: &str,
    calendar_ids: Option<&[String]>,
    lookback_days: Option<u32>,
) -> Result<Vec<CalendarItemSummary>, AppError> {
    let cfg = calendar_store::init_or_load_calendars(vault_path)?;
    let display_tz = resolve_display_tz(&cfg);
    let now_utc = parse_now_utc(now_iso)?;
    let lookback = lookback_days.unwrap_or(DEFAULT_OVERDUE_LOOKBACK_DAYS);

    let paths = lock_mutex(index).list_overdue_task_paths(calendar_ids, now_utc)?;
    let mut items = Vec::new();
    for (cal_id, rel_path) in paths {
        let resource = match calendar_store::read_ics_resource(vault_path, &rel_path) {
            Ok(res) => res,
            Err(err) => {
                eprintln!("No se pudo leer '{rel_path}': {err}");
                continue;
            }
        };
        if let Some((oldest_occ, missed_count)) =
            compute_overdue_summary(&resource, now_utc, lookback, display_tz)?
        {
            items.push(build_item_summary(
                &resource,
                &cal_id,
                display_tz,
                Some(oldest_occ),
                missed_count,
            ));
        }
    }
    Ok(items)
}

fn list_all_tasks_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    now_iso: &str,
    calendar_ids: Option<&[String]>,
    include_completed: bool,
    lookback_days: Option<u32>,
) -> Result<Vec<TaskListItem>, AppError> {
    let tz = resolve_display_tz(&calendar_store::init_or_load_calendars(vault_path)?);
    let now = parse_now_utc(now_iso)?;
    let days = lookback_days.unwrap_or(DEFAULT_OVERDUE_LOOKBACK_DAYS);
    let rows = lock_mutex(index).list_all_task_paths(calendar_ids, include_completed)?;
    let mut items = Vec::with_capacity(rows.len());
    for row in rows {
        let resource = match calendar_store::read_ics_resource(vault_path, &row.rel_path) {
            Ok(resource) => resource,
            Err(err) => {
                eprintln!("No se pudo leer '{}': {err}", row.rel_path);
                continue;
            }
        };
        let (oldest, missed) = compute_overdue_summary(&resource, now, days, tz)
            .unwrap_or_else(|err| {
                eprintln!(
                    "No se pudo calcular el vencimiento de {}: {err}",
                    resource.uid
                );
                None
            })
            .map_or((None, 0), |(start, count)| (Some(start), count));
        let mut base = build_item_summary(&resource, &row.calendar_id, tz, oldest, missed);
        let mut active_occurrence_start = None;
        let mut component = &resource.master;
        if base.is_recurring {
            match calendar_ics::active_todo_detail(&resource, now, days, tz) {
                Ok(Some((occ, _))) => {
                    component = resource
                        .overrides
                        .iter()
                        .find(|ov| {
                            ov.recurrence_id.as_ref().is_some_and(|id| {
                                id.to_occurrence_start_iso() == occ.occurrence_start
                            })
                        })
                        .unwrap_or(component);
                    base.dtstart = Some(occ.start);
                    base.due = occ.due;
                    base.dtend = occ.end;
                    base.status = occ.status;
                    base.priority = occ.priority;
                    base.summary = occ.summary;
                    base.all_day = occ.all_day;
                    active_occurrence_start = Some(occ.occurrence_start);
                }
                Ok(None) => {
                    if let Some(last) = latest_completed_override_iso(&resource) {
                        base.status = "COMPLETED".into();
                        active_occurrence_start = Some(last.clone());
                        component = resource
                            .overrides
                            .iter()
                            .find(|ov| {
                                ov.recurrence_id
                                    .as_ref()
                                    .is_some_and(|id| id.to_occurrence_start_iso() == last)
                            })
                            .unwrap_or(component);
                    }
                }
                Err(err) => eprintln!("No se pudo expandir {}: {err}", resource.uid),
            }
        }
        if !include_completed && matches!(base.status.as_str(), "COMPLETED" | "CANCELLED") {
            continue;
        }
        let (total, completed) = calendar_store::count_markdown_subtasks(&component.body_md);
        items.push(TaskListItem {
            base,
            active_occurrence_start,
            description: component.description.clone(),
            url: component.url.clone(),
            location: component.location.clone(),
            duration: component.duration.clone(),
            percent_complete: component.percent_complete,
            completed_at: component
                .completed
                .map(|d| d.to_rfc3339_opts(SecondsFormat::Secs, true)),
            parent_summary: row.parent_summary,
            source_note_title: row.source_note_title,
            subtasks_total: total + row.child_count,
            subtasks_completed: completed + row.completed_count,
        });
    }
    Ok(items)
}

fn get_calendar_item_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    uid: &str,
) -> Result<CalendarItemDetail, AppError> {
    let cfg = calendar_store::init_or_load_calendars(vault_path)?;
    let display_tz = resolve_display_tz(&cfg);
    let idx = lock_mutex(index);
    let (cal_id, rel_path) = idx
        .get_calendar_item_location(uid)?
        .ok_or_else(|| AppError::NotFound(format!("Elemento de calendario no encontrado: {uid}")))?;
    let resource = calendar_store::read_ics_resource(vault_path, &rel_path)?;
    build_item_detail(vault_path, &idx, &resource, &cal_id, display_tz)
}

fn create_calendar_item_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
    input: &CreateCalendarItemInput,
    now_utc: DateTime<Utc>,
) -> Result<CalendarItemDetail, AppError> {
    let cfg = ensure_calendar_exists(vault_path, &input.calendar_id)?;
    let display_tz = resolve_display_tz(&cfg);
    let default_tz = resolve_default_tz_name(&cfg);
    let eff_tz = input
        .timezone
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&default_tz);

    let uid = format!("{}@flownotes.local", Ulid::new());
    let mut master = ParsedComponent::new_empty(input.kind, uid.clone());
    master.summary = input.summary.trim().to_string();
    let description = input.description.clone().unwrap_or_default();
    master.body_md = input
        .body_md
        .clone()
        .unwrap_or_else(|| description.clone());
    master.description = description;
    master.location = input.location.clone().filter(|s| !s.trim().is_empty());
    master.url = input.url.clone().filter(|s| !s.trim().is_empty());
    master.duration = input.duration.clone().filter(|s| !s.trim().is_empty());
    master.dtstart = match input.dtstart.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => Some(parse_datetime_input(s, Some(eff_tz), input.all_day)?),
        None => None,
    };
    master.dtend = match input.dtend.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => Some(parse_datetime_input(s, Some(eff_tz), input.all_day)?),
        None => None,
    };
    master.due = match input.due.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => Some(parse_datetime_input(s, Some(eff_tz), input.all_day)?),
        None => None,
    };
    if let Some(ref st) = input.status {
        let upper = st.trim().to_ascii_uppercase();
        if !upper.is_empty() {
            master.status = upper;
        }
    }
    if master.kind == CalendarItemKind::Vtodo && master.status == "COMPLETED" {
        master.completed = Some(now_utc);
        master.percent_complete = Some(100);
    }
    master.transp = input.transp.clone().filter(|s| !s.trim().is_empty());
    master.priority = normalize_priority(input.priority.unwrap_or(0));
    master.rrule = input
        .recurrence
        .as_ref()
        .map(format_rrule_spec)
        .filter(|s| !s.is_empty());
    master.related_to_uid = input
        .related_to_uid
        .clone()
        .filter(|s| !s.trim().is_empty());
    master.source_note_id = input
        .source_note_id
        .clone()
        .filter(|s| !s.trim().is_empty());
    master.note_ids = input.linked_note_ids.clone().unwrap_or_default();
    master.categories = input.categories.clone().unwrap_or_default();
    master.color_override = input
        .color_override
        .clone()
        .filter(|s| !s.trim().is_empty());
    master.alarms = input.alarms.clone().unwrap_or_default();
    master.created = Some(now_utc);
    master.last_modified = Some(now_utc);
    master.dtstamp = Some(now_utc);

    calendar_ics::normalize_component(&mut master);

    let resource = ParsedCalendarResource {
        uid,
        master,
        overrides: Vec::new(),
        vtimezones: Vec::new(),
        extra_components: Vec::new(),
        cal_extra_props: Vec::new(),
    };

    let rel_path =
        calendar_store::write_ics_resource(vault_path, &input.calendar_id, &resource, suppressor)?;
    let idx = lock_mutex(index);
    upsert_calendar_file_to_index(vault_path, &idx, &input.calendar_id, &rel_path, &resource)?;
    build_item_detail(vault_path, &idx, &resource, &input.calendar_id, display_tz)
}

fn parse_opt_opt_datetime(
    field: &Option<Option<String>>,
    eff_tz: Option<&str>,
    all_day: bool,
) -> Result<Option<Option<IcsDateTime>>, AppError> {
    match field {
        None => Ok(None),
        Some(None) => Ok(Some(None)),
        Some(Some(raw)) if raw.trim().is_empty() => Ok(Some(None)),
        Some(Some(raw)) => Ok(Some(Some(parse_datetime_input(raw, eff_tz, all_day)?))),
    }
}

fn update_calendar_item_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
    input: &UpdateCalendarItemInput,
    now_utc: DateTime<Utc>,
) -> Result<(CalendarItemDetail, Option<NoteTaskSyncPatch>), AppError> {
    let (old_cal_id, old_rel_path) = lock_mutex(index)
        .get_calendar_item_location(&input.uid)?
        .ok_or_else(|| {
            AppError::NotFound(format!("Elemento de calendario no encontrado: {}", input.uid))
        })?;
    let existing = calendar_store::read_ics_resource(vault_path, &old_rel_path)?;
    let target_cal_id = input
        .calendar_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&old_cal_id)
        .to_string();
    let cfg = ensure_calendar_exists(vault_path, &target_cal_id)?;
    let display_tz = resolve_display_tz(&cfg);
    let default_tz = resolve_default_tz_name(&cfg);

    let effective_all_day = input.all_day.unwrap_or_else(|| {
        existing
            .master
            .dtstart
            .as_ref()
            .or(existing.master.due.as_ref())
            .map(IcsDateTime::is_all_day)
            .unwrap_or(false)
    });
    let effective_tz: Option<String> = match &input.timezone {
        Some(None) => None,
        Some(Some(tz)) if tz.trim().is_empty() => None,
        Some(Some(tz)) => Some(tz.trim().to_string()),
        None => existing
            .master
            .dtstart
            .as_ref()
            .or(existing.master.due.as_ref())
            .and_then(IcsDateTime::tzid)
            .map(str::to_string)
            .or(Some(default_tz)),
    };
    let eff_tz_ref = effective_tz.as_deref();

    let completed_patch = match &input.completed_at {
        None => None,
        Some(None) => Some(None),
        Some(Some(raw)) if raw.trim().is_empty() => Some(None),
        Some(Some(raw)) => {
            let parsed = DateTime::parse_from_rfc3339(raw.trim()).map_err(|_| {
                AppError::InvalidInput(format!("Timestamp completedAt inválido: {raw}"))
            })?;
            Some(Some(parsed.with_timezone(&Utc)))
        }
    };

    let patch = ComponentPatch {
        shift_days: input.shift_days,
        summary: input.summary.as_ref().map(|s| s.trim().to_string()),
        description: input.description.clone(),
        body_md: input.body_md.clone(),
        location: input.location.clone(),
        url: input.url.clone(),
        dtstart: parse_opt_opt_datetime(&input.dtstart, eff_tz_ref, effective_all_day)?,
        dtend: parse_opt_opt_datetime(&input.dtend, eff_tz_ref, effective_all_day)?,
        due: parse_opt_opt_datetime(&input.due, eff_tz_ref, effective_all_day)?,
        duration: input.duration.clone(),
        status: input.status.clone(),
        transp: input.transp.clone(),
        priority: input.priority,
        percent_complete: input.percent_complete,
        completed: completed_patch,
        rrule: input
            .recurrence
            .as_ref()
            .map(|opt| opt.as_ref().map(format_rrule_spec).filter(|s| !s.is_empty())),
        related_to_uid: input.related_to_uid.clone(),
        source_note_id: input.source_note_id.clone(),
        note_ids: input.linked_note_ids.clone(),
        categories: input.categories.clone(),
        color_override: input.color_override.clone(),
        alarms: input.alarms.clone(),
        delete: false,
    };

    let scope = input.scope.unwrap_or(RecurrenceScope::All);
    let was_recurring = is_resource_recurring(&existing);
    let new_uid = format!("{}@flownotes.local", Ulid::new());
    let mutation = apply_recurrence_mutation(
        &existing,
        scope,
        input.occurrence_start.as_deref(),
        patch,
        &new_uid,
    )?;

    match mutation {
        RecurrenceMutationResult::UpdateSingle(updated) => {
            let moving_calendar = target_cal_id != old_cal_id;
            if moving_calendar {
                suppressor.mark_internal_write(&old_rel_path);
                let new_rel_path = calendar_store::write_ics_resource(
                    vault_path,
                    &target_cal_id,
                    &updated,
                    suppressor,
                )?;
                if new_rel_path != old_rel_path {
                    if let Err(err) = std::fs::remove_file(vault_path.join(&old_rel_path)) {
                        let _ = std::fs::remove_file(vault_path.join(&new_rel_path));
                        return Err(AppError::Io(err));
                    }
                }
                let idx = lock_mutex(index);
                // Remove old rel_path BEFORE upserting so lexicographic duplicate-UID protection
                // does not treat an intentional cross-calendar move as a collision.
                idx.remove_calendar_item_by_rel_path(&old_rel_path)?;
                upsert_calendar_file_to_index(
                    vault_path,
                    &idx,
                    &target_cal_id,
                    &new_rel_path,
                    &updated,
                )?;
            } else {
                write_ics_in_place_atomic(vault_path, &old_rel_path, &updated, suppressor)?;
                let idx = lock_mutex(index);
                upsert_calendar_file_to_index(
                    vault_path,
                    &idx,
                    &old_cal_id,
                    &old_rel_path,
                    &updated,
                )?;
            }

            let mut sync_patch = None;
            let summary_changed =
                input.summary.is_some() && (scope == RecurrenceScope::All || !was_recurring);
            let status_changed = input.status.is_some();
            if updated.master.kind == CalendarItemKind::Vtodo
                && (summary_changed || status_changed)
            {
                if let Some(note_id) = updated.master.source_note_id.clone() {
                    let checked = if is_resource_recurring(&updated) {
                        recurring_todo_status_snapshot(&updated, now_utc.timestamp())?.0
                    } else {
                        updated.master.status.eq_ignore_ascii_case("COMPLETED")
                    };
                    sync_patch = try_patch_source_note(
                        vault_path,
                        index,
                        suppressor,
                        note_id,
                        updated.uid.clone(),
                        None,
                        summary_changed.then_some(updated.master.summary.as_str()),
                        status_changed.then_some(checked),
                        updated.master.summary.clone(),
                        checked,
                    );
                }
            }

            let detail = {
                let idx = lock_mutex(index);
                build_item_detail(vault_path, &idx, &updated, &target_cal_id, display_tz)?
            };
            Ok((detail, sync_patch))
        }
        RecurrenceMutationResult::Split {
            mut truncated_master,
            new_series,
        } => {
            let old_source_note = if existing.master.kind == CalendarItemKind::Vtodo {
                existing.master.source_note_id.clone()
            } else {
                None
            };
            let migrated_note_id = if old_source_note.is_some()
                && new_series.master.source_note_id == old_source_note
            {
                truncated_master.master.source_note_id = None;
                new_series.master.source_note_id.clone()
            } else {
                None
            };

            write_ics_in_place_atomic(vault_path, &old_rel_path, &truncated_master, suppressor)?;
            let new_rel_path = calendar_store::write_ics_resource(
                vault_path,
                &target_cal_id,
                &new_series,
                suppressor,
            )?;
            {
                let idx = lock_mutex(index);
                upsert_calendar_file_to_index(
                    vault_path,
                    &idx,
                    &old_cal_id,
                    &old_rel_path,
                    &truncated_master,
                )?;
                upsert_calendar_file_to_index(
                    vault_path,
                    &idx,
                    &target_cal_id,
                    &new_rel_path,
                    &new_series,
                )?;
            }

            let mut sync_patch = None;
            if let Some(note_id) = migrated_note_id {
                let checked = if is_resource_recurring(&new_series) {
                    recurring_todo_status_snapshot(&new_series, now_utc.timestamp())?.0
                } else {
                    new_series.master.status.eq_ignore_ascii_case("COMPLETED")
                };
                sync_patch = try_patch_source_note(
                    vault_path,
                    index,
                    suppressor,
                    note_id,
                    existing.uid.clone(),
                    Some(new_series.uid.clone()),
                    Some(&new_series.master.summary),
                    Some(checked),
                    new_series.master.summary.clone(),
                    checked,
                );
            }

            let detail = {
                let idx = lock_mutex(index);
                build_item_detail(vault_path, &idx, &new_series, &target_cal_id, display_tz)?
            };
            Ok((detail, sync_patch))
        }
        RecurrenceMutationResult::Deleted => Err(AppError::InvalidInput(
            "No se puede eliminar un elemento mediante update_calendar_item".to_string(),
        )),
    }
}

fn toggle_task_completion_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
    uid: &str,
    occurrence_start: Option<&str>,
    completed: bool,
    now_utc: DateTime<Utc>,
) -> Result<TaskCompletionResult, AppError> {
    let (cal_id, rel_path) = lock_mutex(index)
        .get_calendar_item_location(uid)?
        .ok_or_else(|| AppError::NotFound(format!("Tarea no encontrada: {uid}")))?;
    let resource = calendar_store::read_ics_resource(vault_path, &rel_path)?;
    if resource.master.kind != CalendarItemKind::Vtodo {
        return Err(AppError::InvalidInput(
            "Solo las tareas VTODO pueden marcarse como completadas".to_string(),
        ));
    }

    let cfg = calendar_store::init_or_load_calendars(vault_path)?;
    let display_tz = resolve_display_tz(&cfg);
    let is_recurring = is_resource_recurring(&resource);
    let now_secs = now_utc.timestamp();

    let (scope, target_occ) = if !is_recurring {
        (RecurrenceScope::All, None)
    } else if let Some(occ) = occurrence_start.map(str::trim).filter(|s| !s.is_empty()) {
        (RecurrenceScope::This, Some(occ.to_string()))
    } else if completed {
        match find_active_todo_occurrence(&resource, now_secs, DEFAULT_OVERDUE_LOOKBACK_DAYS)? {
            Some((occ, _)) => (RecurrenceScope::This, Some(occ)),
            None => {
                // Safe no-op: do not mark master.status = COMPLETED when no active occurrence is found.
                let item = {
                    let idx = lock_mutex(index);
                    build_item_detail(vault_path, &idx, &resource, &cal_id, display_tz)?
                };
                return Ok(TaskCompletionResult {
                    item,
                    note_patch: None,
                    next_occurrence_start: None,
                });
            }
        }
    } else {
        match latest_completed_override_iso(&resource) {
            Some(occ) => (RecurrenceScope::This, Some(occ)),
            None if resource.master.status.eq_ignore_ascii_case("COMPLETED") => {
                (RecurrenceScope::All, None)
            }
            None => {
                let (_, next_occurrence_start) =
                    recurring_todo_status_snapshot(&resource, now_secs)?;
                let item = {
                    let idx = lock_mutex(index);
                    build_item_detail(vault_path, &idx, &resource, &cal_id, display_tz)?
                };
                return Ok(TaskCompletionResult {
                    item,
                    note_patch: None,
                    next_occurrence_start,
                });
            }
        }
    };

    let patch = if completed {
        ComponentPatch {
            status: Some("COMPLETED".to_string()),
            completed: Some(Some(now_utc)),
            percent_complete: Some(Some(100)),
            ..Default::default()
        }
    } else {
        ComponentPatch {
            status: Some("NEEDS-ACTION".to_string()),
            completed: Some(None),
            percent_complete: Some(Some(0)),
            ..Default::default()
        }
    };

    let updated = match apply_recurrence_mutation(
        &resource,
        scope,
        target_occ.as_deref(),
        patch,
        "",
    )? {
        RecurrenceMutationResult::UpdateSingle(res) => res,
        _ => {
            return Err(AppError::InvalidInput(
                "Operación inesperada al completar la tarea".to_string(),
            ));
        }
    };

    write_ics_in_place_atomic(vault_path, &rel_path, &updated, suppressor)?;
    {
        let idx = lock_mutex(index);
        upsert_calendar_file_to_index(vault_path, &idx, &cal_id, &rel_path, &updated)?;
    }

    let (note_checked, next_occurrence_start) = if is_recurring {
        recurring_todo_status_snapshot(&updated, now_secs)?
    } else {
        (updated.master.status.eq_ignore_ascii_case("COMPLETED"), None)
    };

    let note_patch = if let Some(note_id) = updated.master.source_note_id.clone() {
        try_patch_source_note(
            vault_path,
            index,
            suppressor,
            note_id,
            updated.uid.clone(),
            None,
            None,
            Some(note_checked),
            updated.master.summary.clone(),
            note_checked,
        )
    } else {
        None
    };

    let item = {
        let idx = lock_mutex(index);
        build_item_detail(vault_path, &idx, &updated, &cal_id, display_tz)?
    };
    Ok(TaskCompletionResult {
        item,
        note_patch,
        next_occurrence_start,
    })
}

fn delete_calendar_item_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
    uid: &str,
    scope: Option<RecurrenceScope>,
    occurrence_start: Option<&str>,
) -> Result<(), AppError> {
    let (cal_id, rel_path) = lock_mutex(index)
        .get_calendar_item_location(uid)?
        .ok_or_else(|| AppError::NotFound(format!("Elemento de calendario no encontrado: {uid}")))?;
    let resource = calendar_store::read_ics_resource(vault_path, &rel_path)?;
    let effective_scope = scope.unwrap_or(RecurrenceScope::All);

    if effective_scope == RecurrenceScope::All || !is_resource_recurring(&resource) {
        let _ = move_to_trash_impl(
            vault_path,
            index,
            suppressor,
            TrashKind::CalendarItem,
            &rel_path,
        )?;
        return Ok(());
    }

    let mutation = apply_recurrence_mutation(
        &resource,
        effective_scope,
        occurrence_start,
        ComponentPatch {
            delete: true,
            ..Default::default()
        },
        "",
    )?;
    match mutation {
        RecurrenceMutationResult::UpdateSingle(updated) => {
            write_ics_in_place_atomic(vault_path, &rel_path, &updated, suppressor)?;
            let idx = lock_mutex(index);
            upsert_calendar_file_to_index(vault_path, &idx, &cal_id, &rel_path, &updated)?;
        }
        RecurrenceMutationResult::Deleted => {
            let _ = move_to_trash_impl(
                vault_path,
                index,
                suppressor,
                TrashKind::CalendarItem,
                &rel_path,
            )?;
        }
        RecurrenceMutationResult::Split { .. } => {}
    }
    Ok(())
}

fn import_ics_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
    calendar_id: &str,
    ics_content: &str,
) -> Result<ImportIcsResult, AppError> {
    ensure_calendar_exists(vault_path, calendar_id)?;
    let existing_owners = lock_mutex(index).list_all_calendar_owners()?;
    let (result, written) = calendar_store::import_ics_into_calendar(
        vault_path,
        calendar_id,
        ics_content,
        &existing_owners,
        suppressor,
    )?;
    let idx = lock_mutex(index);
    for (_uid, rel_path) in written {
        if let Ok(res) = calendar_store::read_ics_resource(vault_path, &rel_path) {
            upsert_calendar_file_to_index(vault_path, &idx, calendar_id, &rel_path, &res)?;
        }
    }
    Ok(result)
}

fn export_ics_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    calendar_id: Option<&str>,
    uid: Option<&str>,
) -> Result<String, AppError> {
    let mut paths: Vec<String> = {
        let idx = lock_mutex(index);
        if let Some(target_uid) = uid.map(str::trim).filter(|s| !s.is_empty()) {
            let (_, rel_path) = idx.get_calendar_item_location(target_uid)?.ok_or_else(|| {
                AppError::NotFound(format!("Elemento de calendario no encontrado: {target_uid}"))
            })?;
            vec![rel_path]
        } else {
            let owners = idx.list_all_calendar_owners()?;
            owners
                .into_values()
                .filter(|(owner_cal, _)| {
                    calendar_id
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|cid| owner_cal == cid)
                        .unwrap_or(true)
                })
                .map(|(_, rel_path)| rel_path)
                .collect()
        }
    };
    paths.sort();

    let mut resources = Vec::with_capacity(paths.len());
    for rel_path in paths {
        if let Ok(res) = calendar_store::read_ics_resource(vault_path, &rel_path) {
            resources.push(res);
        }
    }
    serialize_ics_bundle(&resources)
}

fn get_note_calendar_items_impl(
    index: &Mutex<SqliteIndex>,
    note_id: &str,
) -> Result<NoteCalendarLinks, AppError> {
    let rows = lock_mutex(index).get_note_calendar_link_rows(note_id)?;
    let mut tasks = Vec::new();
    let mut events = Vec::new();
    let mut linked = Vec::new();
    let mut primary_uids = HashSet::new();

    for (role, summary) in rows {
        match role.as_str() {
            "source" => {
                if primary_uids.insert(summary.uid.clone()) {
                    tasks.push(summary);
                }
            }
            "embed" => {
                if primary_uids.insert(summary.uid.clone()) {
                    events.push(summary);
                }
            }
            _ => {
                if primary_uids.insert(summary.uid.clone()) {
                    linked.push(summary);
                }
            }
        }
    }

    Ok(NoteCalendarLinks {
        note_id: note_id.to_string(),
        tasks,
        events,
        linked,
    })
}

#[tauri::command]
async fn save_note(
    state: State<'_, AppState>,
    input: SaveNoteInput,
) -> Result<SaveNoteResult, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    let app_data_dir = state.app_data_dir.clone();
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        let result = match save_note_impl(&vault_path, &index, &suppressor, &input, Utc::now()) {
            Ok(result) => result,
            Err(error) if matches!(&error, AppError::InvalidInput(code) if code == "stale_content") ||
                (input.expected_content_hash.is_some() && matches!(&error, AppError::NotFound(_))) => {
                let folder = app_data_dir.join("editor-recovery");
                std::fs::create_dir_all(&folder)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o700))?;
                }
                atomic_fs::write_atomic(&folder.join(format!("{}.json", Ulid::new())), &serde_json::to_vec(&input)?)?;
                return Err(AppError::InvalidInput("stale_content".into()));
            }
            Err(error) => return Err(error),
        };
        let doc = &result.note;

        let disk_path = vault_path.join(&doc.meta.rel_path);
        match std::fs::read_to_string(&disk_path) {
            Ok(raw_md) => {
                if let Err(err) = history::maybe_record_snapshot(
                    &vault_path,
                    &doc.meta.id,
                    &raw_md,
                    input.force_snapshot,
                    Utc::now().timestamp_millis(),
                ) {
                    eprintln!(
                        "No se pudo guardar snapshot de historial para {}: {err}",
                        doc.meta.id
                    );
                }
            }
            Err(err) => {
                eprintln!(
                    "No se pudo leer {} para snapshot de historial: {err}",
                    doc.meta.rel_path
                );
            }
        }
        Ok(result)
    })
    .await
}

#[tauri::command]
async fn list_calendars(state: State<'_, AppState>) -> Result<CalendarConfigState, AppError> {
    let (vault_path, index, _) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        let cfg = calendar_store::init_or_load_calendars(&vault_path)?;
        let _ = lock_mutex(&index).sync_calendars_catalog(&vault_path);
        Ok(cfg)
    })
    .await
}

#[tauri::command]
async fn update_calendar_preferences(
    state: State<'_, AppState>,
    input: UpdateCalendarPreferencesInput,
) -> Result<CalendarConfigState, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        let cfg = calendar_store::update_calendar_preferences(&vault_path, &input, &suppressor)?;
        lock_mutex(&index).sync_calendars_catalog(&vault_path)?;
        Ok(cfg)
    })
    .await
}

#[tauri::command]
async fn create_calendar(
    state: State<'_, AppState>,
    input: CreateCalendarInput,
) -> Result<CalendarDef, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        let cal = calendar_store::create_calendar(&vault_path, &input, &suppressor)?;
        lock_mutex(&index).sync_calendars_catalog(&vault_path)?;
        Ok(cal)
    })
    .await
}

#[tauri::command]
async fn update_calendar(
    state: State<'_, AppState>,
    input: UpdateCalendarInput,
) -> Result<CalendarDef, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        let cal = calendar_store::update_calendar(&vault_path, &input, &suppressor)?;
        lock_mutex(&index).sync_calendars_catalog(&vault_path)?;
        Ok(cal)
    })
    .await
}

#[tauri::command]
async fn delete_calendar(
    state: State<'_, AppState>,
    calendar_id: String,
    target: DeleteCalendarTarget,
) -> Result<CalendarConfigState, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        let cfg = calendar_store::delete_calendar(&vault_path, &calendar_id, target, &suppressor)?;
        lock_mutex(&index).reindex_all_calendars(&vault_path)?;
        Ok(cfg)
    })
    .await
}

#[tauri::command]
async fn list_calendar_occurrences(
    state: State<'_, AppState>,
    range_start: String,
    range_end: String,
    calendar_ids: Option<Vec<String>>,
) -> Result<Vec<CalendarOccurrence>, AppError> {
    let (vault_path, index, _) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        list_calendar_occurrences_impl(
            &vault_path,
            &index,
            &range_start,
            &range_end,
            calendar_ids.as_deref(),
        )
    })
    .await
}

#[tauri::command]
async fn list_unscheduled_tasks(
    state: State<'_, AppState>,
    calendar_ids: Option<Vec<String>>,
) -> Result<Vec<CalendarItemSummary>, AppError> {
    let (vault_path, index, _) = active_handles(&state)?;
    run_blocking(move || list_unscheduled_tasks_impl(&vault_path, &index, calendar_ids.as_deref()))
        .await
}

#[tauri::command]
async fn list_all_tasks(
    state: State<'_, AppState>,
    now_iso: String,
    calendar_ids: Option<Vec<String>>,
    include_completed: bool,
    lookback_days: Option<u32>,
) -> Result<Vec<TaskListItem>, AppError> {
    let (vault, index, _) = active_handles(&state)?;
    run_blocking(move || {
        list_all_tasks_impl(
            &vault,
            &index,
            &now_iso,
            calendar_ids.as_deref(),
            include_completed,
            lookback_days,
        )
    })
    .await
}

#[tauri::command]
async fn list_overdue_tasks(
    state: State<'_, AppState>,
    now_iso: String,
    calendar_ids: Option<Vec<String>>,
    lookback_days: Option<u32>,
) -> Result<Vec<CalendarItemSummary>, AppError> {
    let (vault_path, index, _) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        list_overdue_tasks_impl(
            &vault_path,
            &index,
            &now_iso,
            calendar_ids.as_deref(),
            lookback_days,
        )
    })
    .await
}

#[tauri::command]
async fn get_calendar_item(
    state: State<'_, AppState>,
    uid: String,
) -> Result<CalendarItemDetail, AppError> {
    let (vault_path, index, _) = active_handles(&state)?;
    run_blocking(move || {
        let access = sync::vault_lock(&vault_path);
        let _guard = lock_mutex(&access);
        get_calendar_item_impl(&vault_path, &index, &uid)
    })
    .await
}

#[tauri::command]
async fn create_calendar_item(
    state: State<'_, AppState>,
    input: CreateCalendarItemInput,
) -> Result<CalendarItemDetail, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        create_calendar_item_impl(&vault_path, &index, &suppressor, &input, Utc::now())
    })
    .await
}

fn verify_calendar_revision(vault_path: &Path, index: &Mutex<SqliteIndex>, uid: &str, expected: Option<&str>) -> Result<(), AppError> {
    let Some(expected) = expected else { return Ok(()); };
    let (_, path) = lock_mutex(index).get_calendar_item_location(uid)?
        .ok_or_else(|| AppError::InvalidInput("stale_content".into()))?;
    let path = sync::inventory::safe_path(vault_path, &path)?;
    let (actual, _) = sync::journal::hash_file(&path)?;
    if actual != expected { return Err(AppError::InvalidInput("stale_content".into())); }
    Ok(())
}

#[tauri::command]
async fn update_calendar_item(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    input: UpdateCalendarItemInput,
) -> Result<CalendarItemDetail, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        verify_calendar_revision(&vault_path, &index, &input.uid, input.expected_content_hash.as_deref())?;
        let (detail, sync_patch) =
            update_calendar_item_impl(&vault_path, &index, &suppressor, &input, Utc::now())?;
        if let Some(patch) = sync_patch {
            let _ = app_handle.emit("calendar://note-task-synced", &patch);
        }
        Ok(detail)
    })
    .await
}

#[tauri::command]
async fn toggle_task_completion(
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
    uid: String,
    occurrence_start: Option<String>,
    completed: bool,
    expected_content_hash: Option<String>,
) -> Result<TaskCompletionResult, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        verify_calendar_revision(&vault_path, &index, &uid, expected_content_hash.as_deref())?;
        let res = toggle_task_completion_impl(
            &vault_path,
            &index,
            &suppressor,
            &uid,
            occurrence_start.as_deref(),
            completed,
            Utc::now(),
        )?;
        if let Some(ref patch) = res.note_patch {
            let _ = app_handle.emit("calendar://note-task-synced", patch);
        }
        Ok(res)
    })
    .await
}

#[tauri::command]
async fn delete_calendar_item(
    state: State<'_, AppState>,
    uid: String,
    scope: Option<RecurrenceScope>,
    occurrence_start: Option<String>,
    expected_content_hash: Option<String>,
) -> Result<(), AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        verify_calendar_revision(&vault_path, &index, &uid, expected_content_hash.as_deref())?;
        delete_calendar_item_impl(
            &vault_path,
            &index,
            &suppressor,
            &uid,
            scope,
            occurrence_start.as_deref(),
        )
    })
    .await
}

#[tauri::command]
async fn import_ics(
    state: State<'_, AppState>,
    calendar_id: String,
    ics_content: String,
) -> Result<ImportIcsResult, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        import_ics_impl(&vault_path, &index, &suppressor, &calendar_id, &ics_content)
    })
    .await
}

#[tauri::command]
async fn export_ics(
    state: State<'_, AppState>,
    calendar_id: Option<String>,
    uid: Option<String>,
) -> Result<String, AppError> {
    let (vault_path, index, _) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        export_ics_impl(
            &vault_path,
            &index,
            calendar_id.as_deref(),
            uid.as_deref(),
        )
    })
    .await
}

#[tauri::command]
async fn search_calendar_items(
    state: State<'_, AppState>,
    query: String,
    limit: usize,
) -> Result<Vec<CalendarSearchHit>, AppError> {
    let (_, index, _) = active_handles(&state)?;
    run_blocking(move || lock_mutex(&index).search_calendar_items(&query, limit)).await
}

#[tauri::command]
async fn get_note_calendar_items(
    state: State<'_, AppState>,
    note_id: String,
) -> Result<NoteCalendarLinks, AppError> {
    let (_, index, _) = active_handles(&state)?;
    run_blocking(move || get_note_calendar_items_impl(&index, &note_id)).await
}

#[tauri::command]
async fn create_note(
    state: State<'_, AppState>,
    parent_rel_path: String,
    title: String,
) -> Result<NoteDocument, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        let mut mark_pre_write = |rel: &str| suppressor.mark_internal_write(rel);
        let doc = fs_ops::create_note_with_hook(
            &vault_path,
            &parent_rel_path,
            &title,
            &mut mark_pre_write,
        )?;
        mark_pre_write(&doc.meta.rel_path);
        if let Some(ref hash) = doc.content_hash {
            suppressor.record_known_hash(&doc.meta.rel_path, hash);
        }
        let mtime_ns = watcher::file_mtime_ns(&vault_path.join(&doc.meta.rel_path));
        lock_mutex(&index).upsert_note_with_mtime(&doc, mtime_ns)?;
        Ok(doc)
    })
    .await
}

#[tauri::command]
fn create_folder(
    state: State<'_, AppState>,
    parent_rel_path: String,
    name: String,
) -> Result<TreeNode, AppError> {
    let (vault_path, _, suppressor) = active_handles(&state)?;
    let mut mark_pre_write = |rel: &str| suppressor.mark_internal_write(rel);
    let node = fs_ops::create_folder_with_hook(
        &vault_path,
        &parent_rel_path,
        &name,
        &mut mark_pre_write,
    )?;
    mark_pre_write(&node.rel_path);
    Ok(node)
}

#[tauri::command]
async fn rename_node(
    state: State<'_, AppState>,
    rel_path: String,
    new_name: String,
    update_links: bool,
) -> Result<RenameResult, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        rename_node_impl(
            &vault_path,
            &index,
            &suppressor,
            &rel_path,
            &new_name,
            update_links,
        )
    })
    .await
}

#[tauri::command]
async fn move_node(
    state: State<'_, AppState>,
    rel_path: String,
    new_parent_rel_path: String,
    update_links: bool,
) -> Result<MoveResult, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        move_node_impl(
            &vault_path,
            &index,
            &suppressor,
            &rel_path,
            &new_parent_rel_path,
            update_links,
        )
    })
    .await
}

#[tauri::command]
async fn save_asset(
    state: State<'_, AppState>,
    filename: String,
    bytes: Vec<u8>,
) -> Result<String, AppError> {
    let (vault_path, _, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        let mut mark_pre_write = |rel: &str| suppressor.mark_internal_write(rel);
        let rel_path =
            fs_ops::save_asset_with_hook(&vault_path, &filename, &bytes, &mut mark_pre_write)?;
        mark_pre_write(&rel_path);
        Ok(rel_path)
    })
    .await
}

#[tauri::command]
fn get_backlinks(
    state: State<'_, AppState>,
    note_id: String,
) -> Result<Vec<BacklinkHit>, AppError> {
    let (_, index, _) = active_handles(&state)?;
    let idx = lock_mutex(&index);
    idx.get_backlinks(&note_id)
}

#[tauri::command]
fn list_recent_notes(
    state: State<'_, AppState>,
    limit: usize,
) -> Result<Vec<NoteMeta>, AppError> {
    let (_, index, _) = active_handles(&state)?;
    let idx = lock_mutex(&index);
    idx.list_recent_notes(limit)
}

#[tauri::command]
fn list_favorites(state: State<'_, AppState>) -> Result<Vec<NoteMeta>, AppError> {
    let (_, index, _) = active_handles(&state)?;
    let idx = lock_mutex(&index);
    idx.list_favorites()
}

#[tauri::command]
fn list_tags(state: State<'_, AppState>) -> Result<Vec<TagDef>, AppError> {
    let (vault_path, _, _) = active_handles(&state)?;
    vault::read_tags(&vault_path)
}

#[tauri::command]
fn save_tags(state: State<'_, AppState>, tags: Vec<TagDef>) -> Result<(), AppError> {
    let (vault_path, _, suppressor) = active_handles(&state)?;
    suppressor.mark_internal_write(TAGS_REL_PATH);
    vault::write_tags(&vault_path, &tags)
}

fn move_to_trash_impl(
    vault_path: &Path,
    index: &Mutex<SqliteIndex>,
    suppressor: &EchoSuppressor,
    kind: TrashKind,
    target_id_or_path: &str,
) -> Result<TrashEntry, AppError> {
    let resolved_target = if kind == TrashKind::Note {
        lock_mutex(index)
            .get_rel_path_by_id(target_id_or_path)?
            .unwrap_or_else(|| target_id_or_path.to_string())
    } else {
        target_id_or_path.to_string()
    };

    let mut mark_pre_write = |rel: &str| suppressor.mark_internal_write(rel);
    let (entry, affected_md_paths) =
        trash::move_to_trash_with_hook(vault_path, kind, &resolved_target, &mut mark_pre_write)?;
    mark_pre_write(&entry.original_rel_path);
    for rel in &affected_md_paths {
        mark_pre_write(rel);
    }

    match kind {
        TrashKind::Note => {
            lock_mutex(index).remove_note_by_path(&entry.original_rel_path)?;
        }
        TrashKind::Folder => {
            lock_mutex(index).remove_notes_under_prefix(&entry.original_rel_path)?;
        }
        TrashKind::AgendaItem => {}
        TrashKind::CalendarItem => {
            lock_mutex(index).remove_calendar_item_by_rel_path(&entry.original_rel_path)?;
        }
    }
    Ok(entry)
}

#[tauri::command]
async fn move_to_trash(
    state: State<'_, AppState>,
    kind: TrashKind,
    target_id_or_path: String,
) -> Result<TrashEntry, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        move_to_trash_impl(&vault_path, &index, &suppressor, kind, &target_id_or_path)
    })
    .await
}

#[tauri::command]
async fn list_trash(state: State<'_, AppState>) -> Result<Vec<TrashEntry>, AppError> {
    let (vault_path, _, _) = active_handles(&state)?;
    run_blocking(move || trash::list_trash(&vault_path)).await
}

#[tauri::command]
async fn restore_trash_entry(
    state: State<'_, AppState>,
    trash_id: String,
) -> Result<String, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        let mut mark_pre_write = |rel: &str| suppressor.mark_internal_write(rel);
        let (restored_rel, kind, restored_md_paths) =
            trash::restore_trash_entry_with_hook(&vault_path, &trash_id, &mut mark_pre_write)?;
        mark_pre_write(&restored_rel);
        for rel in &restored_md_paths {
            mark_pre_write(rel);
        }

        if matches!(kind, TrashKind::Note | TrashKind::Folder) {
            let idx = lock_mutex(&index);
            for rel in &restored_md_paths {
                let _ = watcher::index_note_from_disk(&vault_path, &idx, rel)?;
            }
        } else if kind == TrashKind::CalendarItem {
            if let Some(cal_id) = restored_rel.split('/').nth(2) {
                if let Ok(res) = calendar_store::read_ics_resource(&vault_path, &restored_rel) {
                    let idx = lock_mutex(&index);
                    upsert_calendar_file_to_index(&vault_path, &idx, cal_id, &restored_rel, &res)?;
                }
            }
        }
        Ok(restored_rel)
    })
    .await
}

#[tauri::command]
async fn purge_trash_entry(state: State<'_, AppState>, trash_id: String) -> Result<(), AppError> {
    let (vault_path, _, _) = active_handles(&state)?;
    run_blocking(move || trash::purge_trash_entry(&vault_path, &trash_id)).await
}

#[tauri::command]
async fn list_note_history(
    state: State<'_, AppState>,
    note_id: String,
) -> Result<Vec<HistorySnapshotMeta>, AppError> {
    let (vault_path, _, _) = active_handles(&state)?;
    run_blocking(move || history::list_note_history(&vault_path, &note_id)).await
}

#[tauri::command]
async fn read_history_snapshot(
    state: State<'_, AppState>,
    note_id: String,
    snapshot_id: String,
) -> Result<String, AppError> {
    let (vault_path, _, _) = active_handles(&state)?;
    run_blocking(move || history::read_history_snapshot(&vault_path, &note_id, &snapshot_id)).await
}

#[tauri::command]
async fn restore_note_history(
    state: State<'_, AppState>,
    note_id: String,
    snapshot_id: String,
) -> Result<NoteDocument, AppError> {
    let (vault_path, index, suppressor) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        let current_rel_path = {
            let idx = lock_mutex(&index);
            idx.get_rel_path_by_id(&note_id)?
        }
        .ok_or_else(|| AppError::NotFound(note_id.clone()))?;

        let mut mark_pre_write = |rel: &str| suppressor.mark_internal_write(rel);
        let doc = history::restore_note_history_with_hook(
            &vault_path,
            &note_id,
            &current_rel_path,
            &snapshot_id,
            &mut mark_pre_write,
        )?;
        mark_pre_write(&doc.meta.rel_path);
        if let Some(ref hash) = doc.content_hash {
            suppressor.record_known_hash(&doc.meta.rel_path, hash);
        }

        let mtime_ns = watcher::file_mtime_ns(&vault_path.join(&doc.meta.rel_path));
        lock_mutex(&index).upsert_note_with_mtime(&doc, mtime_ns)?;
        Ok(doc)
    })
    .await
}

#[tauri::command]
async fn export_vault_zip(
    state: State<'_, AppState>,
    dest_path: String,
) -> Result<u64, AppError> {
    let (vault_path, _, _) = active_handles(&state)?;
    run_blocking(move || {
        let vault_access = sync::vault_lock(&vault_path);
        let _vault_guard = lock_mutex(&vault_access);
        backup::export_vault_zip(&vault_path, Path::new(&dest_path))
    })
    .await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&app_data_dir)?;

            let initial_active = vault::load_app_config(&app_data_dir)
                .ok()
                .and_then(|cfg| cfg.active_vault_path)
                .and_then(|p| {
                    let raw_path = PathBuf::from(p);
                    if !raw_path.is_dir() {
                        return None;
                    }
                    let (vault_path, _, index, suppressor) =
                        init_vault_and_index(&raw_path, &app_data_dir).ok()?;
                    grant_vault_asset_scope(app.handle(), &vault_path).ok()?;
                    let watcher_guard = watcher::start_vault_watcher(
                        vault_path.clone(),
                        Arc::clone(&index),
                        Arc::clone(&suppressor),
                        app.handle().clone(),
                    )
                    .ok()?;
                    Some(ActiveVault {
                        vault_path,
                        index,
                        suppressor,
                        _watcher_guard: Some(watcher_guard),
                        _alarm_guard: None,
                    })
                });

            let initial_vault_path = initial_active.as_ref().map(|a| a.vault_path.clone());
            let active_arc = Arc::new(Mutex::new(initial_active));
            app.manage(sync::SyncManager::default());
            app.manage(AppState {
                app_data_dir: app_data_dir.clone(),
                active: Arc::clone(&active_arc),
            });
            sync::SyncManager::start(app.handle().clone());
            if let Some(vault_path) = initial_vault_path {
                spawn_alarm_for_active(&active_arc, app.handle().clone(), &vault_path);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                sync::SyncManager::on_focus(window.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            health_check,
            desktop_platform,
            get_app_config,
            update_app_config,
            select_or_create_vault,
            get_vault_tree,
            search_vault,
            read_note,
            save_note,
            create_note,
            create_folder,
            rename_node,
            move_node,
            save_asset,
            get_backlinks,
            list_recent_notes,
            list_favorites,
            list_tags,
            save_tags,
            move_to_trash,
            list_trash,
            restore_trash_entry,
            purge_trash_entry,
            list_note_history,
            read_history_snapshot,
            restore_note_history,
            export_vault_zip,
            list_calendars,
            update_calendar_preferences,
            create_calendar,
            update_calendar,
            delete_calendar,
            list_calendar_occurrences,
            list_unscheduled_tasks,
            list_overdue_tasks,
            list_all_tasks,
            get_calendar_item,
            create_calendar_item,
            update_calendar_item,
            toggle_task_completion,
            delete_calendar_item,
            import_ics,
            export_ics,
            search_calendar_items,
            get_note_calendar_items,
            sync::commands::sync_status,
            sync::commands::sync_check_server,
            sync::commands::sync_preview,
            sync::commands::sync_prepare_initial,
            sync::commands::sync_confirm_initial,
            sync::commands::sync_join,
            sync::commands::sync_enable_password_access,
            sync::commands::sync_change_server,
            sync::commands::sync_create_pairing,
            sync::commands::sync_now,
            sync::commands::sync_pause,
            sync::commands::sync_resume,
            sync::commands::sync_disconnect,
            sync::commands::sync_conflicts,
            sync::commands::sync_conflict_details,
            sync::commands::sync_resolve_conflict,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    #[test]
    fn health_check_returns_ok() {
        assert_eq!(health_check(), "ok");
    }

    #[test]
    fn renaming_and_moving_idless_notes_preserves_existing_sqlite_note_id() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        vault::init_or_load_vault(vault, app_data_dir.path()).unwrap();

        let db_path = vault::index_db_path(app_data_dir.path(), vault);
        let index = Mutex::new(SqliteIndex::open_or_rebuild(&db_path, vault).unwrap());
        let suppressor = EchoSuppressor::default();

        // Create an ID-less external note inside Origen/ and an ID-less standalone note,
        // plus a note referencing Origen/SinId so we verify backlinks stay intact.
        fs::create_dir_all(vault.join("Origen")).unwrap();
        fs::create_dir_all(vault.join("Destino")).unwrap();
        fs::write(vault.join("Origen/SinId.md"), "# SinId\n\nApunte externo").unwrap();
        fs::write(vault.join("Suelta.md"), "# Suelta\n\nOtra nota sin id").unwrap();
        fs::write(
            vault.join("Indice.md"),
            "# Indice\n\nVer [[Origen/SinId]] y [[Suelta]].",
        )
        .unwrap();

        index.lock().unwrap().reindex_all(vault).unwrap();
        let orig_child_id = index
            .lock()
            .unwrap()
            .get_id_by_rel_path("Origen/SinId.md")
            .unwrap()
            .unwrap();
        let orig_single_id = index
            .lock()
            .unwrap()
            .get_id_by_rel_path("Suelta.md")
            .unwrap()
            .unwrap();

        // Rename single ID-less note directly.
        let renamed_single = rename_node_impl(
            vault,
            &index,
            &suppressor,
            "Suelta.md",
            "Suelta Renombrada",
            true,
        )
        .unwrap();
        assert_eq!(renamed_single.updated_rel_path, "Suelta Renombrada.md");
        assert_eq!(renamed_single.node.id.as_deref(), Some(orig_single_id.as_str()));
        assert_eq!(
            index
                .lock()
                .unwrap()
                .get_rel_path_by_id(&orig_single_id)
                .unwrap()
                .as_deref(),
            Some("Suelta Renombrada.md")
        );
        assert!(index
            .lock()
            .unwrap()
            .get_id_by_rel_path("Suelta.md")
            .unwrap()
            .is_none());

        // Rename folder containing ID-less note.
        let renamed_folder =
            rename_node_impl(vault, &index, &suppressor, "Origen", "Curso", true).unwrap();
        assert_eq!(renamed_folder.updated_rel_path, "Curso");
        assert_eq!(
            index
                .lock()
                .unwrap()
                .get_rel_path_by_id(&orig_child_id)
                .unwrap()
                .as_deref(),
            Some("Curso/SinId.md")
        );
        assert!(index
            .lock()
            .unwrap()
            .get_id_by_rel_path("Origen/SinId.md")
            .unwrap()
            .is_none());
        assert_eq!(
            index
                .lock()
                .unwrap()
                .get_backlinks(&orig_child_id)
                .unwrap()
                .len(),
            1
        );

        // Move folder containing ID-less note.
        let moved_folder =
            move_node_impl(vault, &index, &suppressor, "Curso", "Destino", true).unwrap();
        assert_eq!(moved_folder.node.rel_path, "Destino/Curso");
        assert_eq!(
            index
                .lock()
                .unwrap()
                .get_rel_path_by_id(&orig_child_id)
                .unwrap()
                .as_deref(),
            Some("Destino/Curso/SinId.md")
        );
        assert!(index
            .lock()
            .unwrap()
            .get_id_by_rel_path("Curso/SinId.md")
            .unwrap()
            .is_none());
        assert_eq!(
            index
                .lock()
                .unwrap()
                .get_backlinks(&orig_child_id)
                .unwrap()
                .len(),
            1
        );

        // Move a truly ID-less single note (which stays ID-less on disk) into Destino/.
        fs::write(vault.join("OtraSinId.md"), "# OtraSinId\n\nSin frontmatter").unwrap();
        let otra_id = watcher::index_note_from_disk(
            vault,
            &index.lock().unwrap(),
            "OtraSinId.md",
        )
        .unwrap()
        .unwrap()
        .0;
        let moved_single = move_node_impl(
            vault,
            &index,
            &suppressor,
            "OtraSinId.md",
            "Destino",
            true,
        )
        .unwrap();
        assert_eq!(moved_single.node.rel_path, "Destino/OtraSinId.md");
        assert_eq!(moved_single.node.id.as_deref(), Some(otra_id.as_str()));
        assert_eq!(
            index
                .lock()
                .unwrap()
                .get_rel_path_by_id(&otra_id)
                .unwrap()
                .as_deref(),
            Some("Destino/OtraSinId.md")
        );
        assert!(index
            .lock()
            .unwrap()
            .get_id_by_rel_path("OtraSinId.md")
            .unwrap()
            .is_none());
        // Verify Suelta Renombrada backlink stayed intact across rename + move.
        let moved_suelta = move_node_impl(
            vault,
            &index,
            &suppressor,
            "Suelta Renombrada.md",
            "Destino",
            true,
        )
        .unwrap();
        assert_eq!(moved_suelta.node.rel_path, "Destino/Suelta Renombrada.md");
        assert_eq!(
            index
                .lock()
                .unwrap()
                .get_backlinks(&orig_single_id)
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn move_to_trash_accepts_note_id_and_rel_path() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        vault::init_or_load_vault(vault, app_data_dir.path()).unwrap();

        let db_path = vault::index_db_path(app_data_dir.path(), vault);
        let index = Mutex::new(SqliteIndex::open_or_rebuild(&db_path, vault).unwrap());
        let suppressor = EchoSuppressor::default();

        fs::create_dir_all(vault.join("Docencia")).unwrap();
        let doc_by_id = fs_ops::create_note(vault, "Docencia", "PorId").unwrap();
        let doc_by_path = fs_ops::create_note(vault, "Docencia", "PorRuta").unwrap();
        {
            let idx = index.lock().unwrap();
            idx.upsert_note(&doc_by_id).unwrap();
            idx.upsert_note(&doc_by_path).unwrap();
        }

        // Delete using note_id (ULID).
        let entry_id = move_to_trash_impl(
            vault,
            &index,
            &suppressor,
            TrashKind::Note,
            &doc_by_id.meta.id,
        )
        .unwrap();
        assert_eq!(entry_id.original_rel_path, doc_by_id.meta.rel_path);
        assert!(!vault.join(&doc_by_id.meta.rel_path).exists());
        assert!(index
            .lock()
            .unwrap()
            .get_rel_path_by_id(&doc_by_id.meta.id)
            .unwrap()
            .is_none());
        assert!(suppressor.is_suppressed(&doc_by_id.meta.rel_path));

        // Delete using Vault-relative path.
        let entry_path = move_to_trash_impl(
            vault,
            &index,
            &suppressor,
            TrashKind::Note,
            &doc_by_path.meta.rel_path,
        )
        .unwrap();
        assert_eq!(entry_path.original_rel_path, doc_by_path.meta.rel_path);
        assert!(!vault.join(&doc_by_path.meta.rel_path).exists());
        assert!(index
            .lock()
            .unwrap()
            .get_id_by_rel_path(&doc_by_path.meta.rel_path)
            .unwrap()
            .is_none());
        assert!(suppressor.is_suppressed(&doc_by_path.meta.rel_path));
    }

    #[test]
    fn get_vault_tree_reconciles_external_idless_notes_with_sqlite_ids() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        vault::init_or_load_vault(vault, app_data_dir.path()).unwrap();

        fs::create_dir_all(vault.join("Externas")).unwrap();
        fs::write(
            vault.join("Externas/SinFrontmatter.md"),
            "# SinFrontmatter\n\nCuerpo externo",
        )
        .unwrap();

        let db_path = vault::index_db_path(app_data_dir.path(), vault);
        let index = Mutex::new(SqliteIndex::open_or_rebuild(&db_path, vault).unwrap());
        let expected_id = index
            .lock()
            .unwrap()
            .get_id_by_rel_path("Externas/SinFrontmatter.md")
            .unwrap()
            .unwrap();

        let tree = get_vault_tree_impl(vault, &index).unwrap();
        let folder = tree.iter().find(|n| n.name == "Externas").unwrap();
        let note_node = folder
            .children
            .iter()
            .find(|n| n.rel_path == "Externas/SinFrontmatter.md")
            .unwrap();
        assert_eq!(note_node.id.as_deref(), Some(expected_id.as_str()));

        // Verify read_note path resolution succeeds using the tree node's ID.
        let resolved_rel = index
            .lock()
            .unwrap()
            .get_rel_path_by_id(note_node.id.as_deref().unwrap())
            .unwrap()
            .unwrap();
        let doc = fs_ops::read_note_by_rel_path(vault, &resolved_rel).unwrap();
        assert!(doc.body.contains("Cuerpo externo"));
    }

    #[test]
    fn backup_retention_days_enforces_7_to_30_range() {
        assert!(validate_backup_retention_days(0).is_err());
        assert!(validate_backup_retention_days(6).is_err());
        assert_eq!(validate_backup_retention_days(7).unwrap(), 7);
        assert_eq!(validate_backup_retention_days(14).unwrap(), 14);
        assert_eq!(validate_backup_retention_days(30).unwrap(), 30);
        assert!(validate_backup_retention_days(31).is_err());
    }

    fn setup_calendar_test_env() -> (TempDir, TempDir, Mutex<SqliteIndex>, EchoSuppressor) {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        vault::init_or_load_vault(vault, app_data_dir.path()).unwrap();
        calendar_store::init_or_load_calendars(vault).unwrap();
        let suppressor = EchoSuppressor::default();
        calendar_store::create_calendar(
            vault,
            &calendar_models::CreateCalendarInput {
                name: "Docencia".to_string(),
                color: "blue".to_string(),
                description: None,
            },
            &suppressor,
        )
        .unwrap();
        let db_path = vault::index_db_path(app_data_dir.path(), vault);
        let index = Mutex::new(SqliteIndex::open_or_rebuild(&db_path, vault).unwrap());
        (vault_dir, app_data_dir, index, suppressor)
    }

    #[test]
    fn task_catalog_combines_file_and_index_details() {
        let (vault_dir, _app_data, index, suppressor) = setup_calendar_test_env();
        let vault = vault_dir.path();
        let now = "2026-12-22T12:00:00Z";
        let note = fs_ops::create_note(vault, "", "Curso").unwrap();
        lock_mutex(&index).upsert_note(&note).unwrap();
        let create = |properties: serde_json::Value| {
            let input = serde_json::from_value(properties).unwrap();
            create_calendar_item_impl(vault, &index, &suppressor, &input, Utc::now()).unwrap()
        };
        let parent = create(
            serde_json::json!({"kind":"vtodo","calendarId":"personal","summary":"Preparar",
            "sourceNoteId":note.meta.id, "bodyMd":"- [ ] uno\n- [X] dos\n~~~md\n- [x] ejemplo\n~~~"}),
        );
        let child = create(
            serde_json::json!({"kind":"vtodo","calendarId":"personal","summary":"Leer","relatedToUid":parent.uid}),
        );
        toggle_task_completion_impl(
            vault,
            &index,
            &suppressor,
            &child.uid,
            None,
            true,
            Utc::now(),
        )
        .unwrap();
        let series = create(
            serde_json::json!({"kind":"vtodo","calendarId":"personal","summary":"Diaria","allDay":true,
            "dtstart":"2026-12-19","due":"2026-12-19","recurrence":{"frequency":"DAILY","interval":1}}),
        );
        let tasks = list_all_tasks_impl(vault, &index, now, None, true, None).unwrap();
        let row = |uid: &str| tasks.iter().find(|t| t.base.uid == uid).unwrap();
        assert_eq!(row(&parent.uid).source_note_title.as_deref(), Some("Curso"));
        assert_eq!(
            (
                row(&parent.uid).subtasks_completed,
                row(&parent.uid).subtasks_total
            ),
            (2, 3)
        );
        assert!(row(&parent.uid).base.due.is_none());
        assert_eq!(row(&child.uid).parent_summary.as_deref(), Some("Preparar"));
        assert_eq!(row(&child.uid).base.status, "COMPLETED");
        assert!(row(&series.uid).base.missed_count >= 2);
        assert_eq!(
            list_all_tasks_impl(vault, &index, now, None, false, None)
                .unwrap()
                .len(),
            2
        );
        assert!(
            list_all_tasks_impl(vault, &index, now, Some(&[]), true, None)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn catalog_tracks_sparse_recurrences_and_completed_capture() {
        let (dir, _data, index, suppressor) = setup_calendar_test_env();
        let vault = dir.path();
        let now = DateTime::parse_from_rfc3339("2026-12-22T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let create = |properties| {
            create_calendar_item_impl(
                vault,
                &index,
                &suppressor,
                &serde_json::from_value(properties).unwrap(),
                now,
            )
            .unwrap()
        };
        let done = create(
            serde_json::json!({"calendarId":"personal","kind":"vtodo","status":"COMPLETED","summary":"Archivada"}),
        );
        assert_eq!(done.percent_complete, Some(100));
        assert!(done.completed_at.is_some());
        let task = create(
            serde_json::json!({"calendarId":"personal","kind":"vtodo","summary":"Bienal",
            "allDay":true,"dtstart":"2026-12-22","due":"2026-12-23","recurrence":{"frequency":"YEARLY","interval":2}}),
        );
        toggle_task_completion_impl(
            vault,
            &index,
            &suppressor,
            &task.uid,
            Some("2026-12-22"),
            true,
            now,
        )
        .unwrap();
        let rows =
            list_all_tasks_impl(vault, &index, &now.to_rfc3339(), None, false, None).unwrap();
        let row = rows.iter().find(|row| row.base.uid == task.uid).unwrap();
        assert_eq!(row.active_occurrence_start.as_deref(), Some("2028-12-22"));
        let patch = serde_json::from_value(serde_json::json!({
            "uid":task.uid,"scope":"all","occurrenceStart":"2028-12-22","shiftDays":1
        }))
        .unwrap();
        let (shifted, _) =
            update_calendar_item_impl(vault, &index, &suppressor, &patch, now).unwrap();
        assert_eq!(shifted.dtstart.as_deref(), Some("2026-12-23"));
        assert_eq!(shifted.due.as_deref(), Some("2026-12-24"));
    }

    fn make_save_input(doc: &NoteDocument, body: String) -> SaveNoteInput {
        SaveNoteInput {
            expected_content_hash: None,
            note_id: doc.meta.id.clone(),
            rel_path: doc.meta.rel_path.clone(),
            title: doc.meta.title.clone(),
            icon: doc.meta.icon.clone(),
            cover: doc.meta.cover.clone(),
            tags: doc.meta.tags.clone(),
            favorite: doc.meta.favorite,
            full_width: doc.meta.full_width,
            font_style: doc.meta.font_style,
            body,
            force_snapshot: false,
        }
    }

    fn write_and_index_ics(
        vault: &Path,
        index: &Mutex<SqliteIndex>,
        suppressor: &EchoSuppressor,
        calendar_id: &str,
        resource: &calendar_ics::ParsedCalendarResource,
    ) -> String {
        let rel = calendar_store::write_ics_resource(vault, calendar_id, resource, suppressor).unwrap();
        index
            .lock()
            .unwrap()
            .upsert_calendar_resource(calendar_id, &rel, 1, resource, &resource.master.body_md)
            .unwrap();
        rel
    }

    #[test]
    fn save_note_ignores_fn_cal_owned_by_another_note() {
        let (vault_dir, _app_data, index, suppressor) = setup_calendar_test_env();
        let vault = vault_dir.path();
        let now = DateTime::parse_from_rfc3339("2026-12-22T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        let owner_note = fs_ops::create_note(vault, "", "Nota Origen").unwrap();
        let other_note = fs_ops::create_note(vault, "", "Nota Ajena").unwrap();
        {
            let idx = index.lock().unwrap();
            idx.upsert_note(&owner_note).unwrap();
            idx.upsert_note(&other_note).unwrap();
        }

        let mut master = calendar_ics::ParsedComponent::new_empty(
            calendar_models::CalendarItemKind::Vtodo,
            "owned-task@fn".to_string(),
        );
        master.summary = "Tarea original".to_string();
        master.status = "NEEDS-ACTION".to_string();
        master.source_note_id = Some(owner_note.meta.id.clone());
        let rel = write_and_index_ics(
            vault,
            &index,
            &suppressor,
            "personal",
            &calendar_ics::ParsedCalendarResource {
                uid: master.uid.clone(),
                master,
                overrides: Vec::new(),
                vtimezones: Vec::new(),
                extra_components: Vec::new(),
                cal_extra_props: Vec::new(),
            },
        );

        let forged_body = "- [x] Título alterado por intrusa <!-- fn-cal:owned-task@fn -->\n".to_string();
        let result = save_note_impl(
            vault,
            &index,
            &suppressor,
            &make_save_input(&other_note, forged_body),
            now,
        )
        .unwrap();
        assert!(result.calendar_sync_patches.is_empty());

        let reloaded = calendar_store::read_ics_resource(vault, &rel).unwrap();
        assert_eq!(reloaded.master.summary, "Tarea original");
        assert_eq!(reloaded.master.status, "NEEDS-ACTION");
        assert_eq!(
            reloaded.master.source_note_id.as_deref(),
            Some(owner_note.meta.id.as_str())
        );
    }

    #[test]
    fn save_note_detaches_source_note_id_without_deleting_ics_when_line_removed() {
        let (vault_dir, _app_data, index, suppressor) = setup_calendar_test_env();
        let vault = vault_dir.path();
        let now = DateTime::parse_from_rfc3339("2026-12-22T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        let note = fs_ops::create_note(vault, "", "Nota Tareas").unwrap();
        index.lock().unwrap().upsert_note(&note).unwrap();

        let mut master = calendar_ics::ParsedComponent::new_empty(
            calendar_models::CalendarItemKind::Vtodo,
            "detach-task@fn".to_string(),
        );
        master.summary = "Conservar en calendario".to_string();
        master.status = "NEEDS-ACTION".to_string();
        master.source_note_id = Some(note.meta.id.clone());
        let rel = write_and_index_ics(
            vault,
            &index,
            &suppressor,
            "personal",
            &calendar_ics::ParsedCalendarResource {
                uid: master.uid.clone(),
                master,
                overrides: Vec::new(),
                vtimezones: Vec::new(),
                extra_components: Vec::new(),
                cal_extra_props: Vec::new(),
            },
        );

        let saved = save_note_impl(
            vault,
            &index,
            &suppressor,
            &make_save_input(&note, "# Sin tareas vinculadas\n".to_string()),
            now,
        )
        .unwrap();

        assert!(saved.calendar_changed);
        assert!(vault.join(&rel).is_file());
        let reloaded = calendar_store::read_ics_resource(vault, &rel).unwrap();
        assert_eq!(reloaded.master.summary, "Conservar en calendario");
        assert!(reloaded.master.source_note_id.is_none());
        assert!(index
            .lock()
            .unwrap()
            .list_source_task_uids_for_note(&note.meta.id)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn save_note_recurring_check_returns_uncheck_patch_when_future_occurrences_remain() {
        let (vault_dir, _app_data, index, suppressor) = setup_calendar_test_env();
        let vault = vault_dir.path();
        let now = DateTime::parse_from_rfc3339("2026-12-22T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        let note = fs_ops::create_note(vault, "", "Rutina").unwrap();
        index.lock().unwrap().upsert_note(&note).unwrap();

        let mut master = calendar_ics::ParsedComponent::new_empty(
            calendar_models::CalendarItemKind::Vtodo,
            "recur-task@fn".to_string(),
        );
        master.summary = "Revisar correo".to_string();
        master.status = "NEEDS-ACTION".to_string();
        master.dtstart = Some(calendar_ics::IcsDateTime::Date(
            chrono::NaiveDate::from_ymd_opt(2026, 12, 22).unwrap(),
        ));
        master.due = Some(calendar_ics::IcsDateTime::Date(
            chrono::NaiveDate::from_ymd_opt(2026, 12, 22).unwrap(),
        ));
        master.rrule = Some("FREQ=DAILY;COUNT=3".to_string());
        master.source_note_id = Some(note.meta.id.clone());
        let rel = write_and_index_ics(
            vault,
            &index,
            &suppressor,
            "personal",
            &calendar_ics::ParsedCalendarResource {
                uid: master.uid.clone(),
                master,
                overrides: Vec::new(),
                vtimezones: Vec::new(),
                extra_components: Vec::new(),
                cal_extra_props: Vec::new(),
            },
        );

        let body = "- [x] Revisar correo diario <!-- fn-cal:recur-task@fn -->\n".to_string();
        let result = save_note_impl(
            vault,
            &index,
            &suppressor,
            &make_save_input(&note, body),
            now,
        )
        .unwrap();

        assert_eq!(result.calendar_sync_patches.len(), 1);
        let patch = &result.calendar_sync_patches[0];
        assert_eq!(patch.note_id, note.meta.id);
        assert_eq!(patch.uid, "recur-task@fn");
        assert!(!patch.checked);
        assert_eq!(patch.summary, "Revisar correo diario");
        assert!(result.note.body.contains("- [ ] Revisar correo diario <!-- fn-cal:recur-task@fn -->"));

        let reloaded = calendar_store::read_ics_resource(vault, &rel).unwrap();
        assert_eq!(reloaded.master.summary, "Revisar correo diario");
        assert_eq!(reloaded.overrides.len(), 1);
        assert_eq!(reloaded.overrides[0].status, "COMPLETED");
        let on_disk = fs::read_to_string(vault.join(&result.note.meta.rel_path)).unwrap();
        assert!(on_disk.contains("- [ ] Revisar correo diario <!-- fn-cal:recur-task@fn -->"));
    }

    #[test]
    fn save_note_syncs_fn_event_embeds_into_vevent_note_ids() {
        let (vault_dir, _app_data, index, suppressor) = setup_calendar_test_env();
        let vault = vault_dir.path();
        let now = DateTime::parse_from_rfc3339("2026-12-22T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        let note = fs_ops::create_note(vault, "", "Minuta").unwrap();
        index.lock().unwrap().upsert_note(&note).unwrap();

        let mut ev = calendar_ics::ParsedComponent::new_empty(
            calendar_models::CalendarItemKind::Vevent,
            "embed-ev@fn".to_string(),
        );
        ev.summary = "Reunión semanal".to_string();
        ev.dtstart = Some(calendar_ics::IcsDateTime::Date(
            chrono::NaiveDate::from_ymd_opt(2026, 12, 22).unwrap(),
        ));
        ev.dtend = Some(calendar_ics::IcsDateTime::Date(
            chrono::NaiveDate::from_ymd_opt(2026, 12, 23).unwrap(),
        ));
        let rel = write_and_index_ics(
            vault,
            &index,
            &suppressor,
            "docencia",
            &calendar_ics::ParsedCalendarResource {
                uid: ev.uid.clone(),
                master: ev,
                overrides: Vec::new(),
                vtimezones: Vec::new(),
                extra_components: Vec::new(),
                cal_extra_props: Vec::new(),
            },
        );

        let _ = save_note_impl(
            vault,
            &index,
            &suppressor,
            &make_save_input(&note, "# Minuta\n\n<!-- fn-event:embed-ev@fn -->\n".to_string()),
            now,
        )
        .unwrap();

        let with_embed = calendar_store::read_ics_resource(vault, &rel).unwrap();
        assert!(with_embed.master.note_ids.contains(&note.meta.id));
        let links = index
            .lock()
            .unwrap()
            .get_note_calendar_link_rows(&note.meta.id)
            .unwrap();
        assert!(links
            .iter()
            .any(|(role, item)| role == "embed" && item.uid == "embed-ev@fn"));

        // Removing the embed block removes note_id from VEVENT and embed row from SQLite.
        let _ = save_note_impl(
            vault,
            &index,
            &suppressor,
            &make_save_input(&note, "# Minuta sin embed\n".to_string()),
            now,
        )
        .unwrap();

        let without_embed = calendar_store::read_ics_resource(vault, &rel).unwrap();
        assert!(!without_embed.master.note_ids.contains(&note.meta.id));
        let links_after = index
            .lock()
            .unwrap()
            .get_note_calendar_link_rows(&note.meta.id)
            .unwrap();
        assert!(links_after.is_empty());
    }

    #[test]
    fn following_split_migrates_source_note_id_and_rewrites_fn_cal_marker() {
        let (vault_dir, _app_data, index, suppressor) = setup_calendar_test_env();
        let vault = vault_dir.path();
        let now = DateTime::parse_from_rfc3339("2026-12-22T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        let note = fs_ops::create_note(vault, "", "Plan Semanal").unwrap();
        index.lock().unwrap().upsert_note(&note).unwrap();

        let mut master = calendar_ics::ParsedComponent::new_empty(
            calendar_models::CalendarItemKind::Vtodo,
            "old-series@fn".to_string(),
        );
        master.summary = "Clase original".to_string();
        master.status = "NEEDS-ACTION".to_string();
        master.dtstart = Some(calendar_ics::IcsDateTime::Date(
            chrono::NaiveDate::from_ymd_opt(2026, 12, 20).unwrap(),
        ));
        master.due = Some(calendar_ics::IcsDateTime::Date(
            chrono::NaiveDate::from_ymd_opt(2026, 12, 20).unwrap(),
        ));
        master.rrule = Some("FREQ=DAILY;COUNT=5".to_string());
        master.source_note_id = Some(note.meta.id.clone());
        let old_rel = write_and_index_ics(
            vault,
            &index,
            &suppressor,
            "docencia",
            &calendar_ics::ParsedCalendarResource {
                uid: master.uid.clone(),
                master,
                overrides: Vec::new(),
                vtimezones: Vec::new(),
                extra_components: Vec::new(),
                cal_extra_props: Vec::new(),
            },
        );

        let saved = save_note_impl(
            vault,
            &index,
            &suppressor,
            &make_save_input(
                &note,
                "- [ ] Clase original <!-- fn-cal:old-series@fn -->\n".to_string(),
            ),
            now,
        )
        .unwrap();

        let (new_detail, sync_patch) = update_calendar_item_impl(
            vault,
            &index,
            &suppressor,
            &UpdateCalendarItemInput {
                expected_content_hash: None,
                shift_days: None,
                uid: "old-series@fn".to_string(),
                calendar_id: None,
                scope: Some(calendar_models::RecurrenceScope::Following),
                occurrence_start: Some("2026-12-22".to_string()),
                summary: Some("Clase actualizada".to_string()),
                description: None,
                body_md: None,
                location: None,
                url: None,
                dtstart: None,
                dtend: None,
                due: None,
                duration: None,
                all_day: None,
                timezone: None,
                status: None,
                transp: None,
                priority: None,
                percent_complete: None,
                completed_at: None,
                recurrence: None,
                related_to_uid: None,
                source_note_id: None,
                linked_note_ids: None,
                categories: None,
                color_override: None,
                alarms: None,
            },
            now,
        )
        .unwrap();

        assert_ne!(new_detail.uid, "old-series@fn");
        let patch = sync_patch.expect("expected sync patch with newUid");
        assert_eq!(patch.note_id, note.meta.id);
        assert_eq!(patch.uid, "old-series@fn");
        assert_eq!(patch.new_uid.as_deref(), Some(new_detail.uid.as_str()));
        assert_eq!(patch.summary, "Clase actualizada");

        let old_reloaded = calendar_store::read_ics_resource(vault, &old_rel).unwrap();
        assert!(old_reloaded.master.source_note_id.is_none());

        let (_, new_rel) = index
            .lock()
            .unwrap()
            .get_calendar_item_location(&new_detail.uid)
            .unwrap()
            .unwrap();
        let new_reloaded = calendar_store::read_ics_resource(vault, &new_rel).unwrap();
        assert_eq!(
            new_reloaded.master.source_note_id.as_deref(),
            Some(note.meta.id.as_str())
        );

        let note_on_disk = fs::read_to_string(vault.join(&saved.note.meta.rel_path)).unwrap();
        let expected_marker = format!(
            "- [ ] Clase actualizada <!-- fn-cal:{} -->",
            new_detail.uid
        );
        assert!(note_on_disk.contains(&expected_marker));
        assert!(suppressor.is_suppressed(&saved.note.meta.rel_path));
    }

    #[test]
    fn toggle_task_completion_from_calendar_keeps_md_unchecked_for_recurring_with_future() {
        let (vault_dir, _app_data, index, suppressor) = setup_calendar_test_env();
        let vault = vault_dir.path();
        let now = DateTime::parse_from_rfc3339("2026-12-22T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        let note = fs_ops::create_note(vault, "", "Checklist").unwrap();
        index.lock().unwrap().upsert_note(&note).unwrap();

        let mut master = calendar_ics::ParsedComponent::new_empty(
            calendar_models::CalendarItemKind::Vtodo,
            "toggle-rec@fn".to_string(),
        );
        master.summary = "Respaldo diario".to_string();
        master.status = "NEEDS-ACTION".to_string();
        master.dtstart = Some(calendar_ics::IcsDateTime::Date(
            chrono::NaiveDate::from_ymd_opt(2026, 12, 22).unwrap(),
        ));
        master.due = Some(calendar_ics::IcsDateTime::Date(
            chrono::NaiveDate::from_ymd_opt(2026, 12, 22).unwrap(),
        ));
        master.rrule = Some("FREQ=DAILY;COUNT=2".to_string());
        master.source_note_id = Some(note.meta.id.clone());
        let _ = write_and_index_ics(
            vault,
            &index,
            &suppressor,
            "personal",
            &calendar_ics::ParsedCalendarResource {
                uid: master.uid.clone(),
                master,
                overrides: Vec::new(),
                vtimezones: Vec::new(),
                extra_components: Vec::new(),
                cal_extra_props: Vec::new(),
            },
        );

        let saved = save_note_impl(
            vault,
            &index,
            &suppressor,
            &make_save_input(
                &note,
                "- [ ] Respaldo diario <!-- fn-cal:toggle-rec@fn -->\n".to_string(),
            ),
            now,
        )
        .unwrap();

        // Completing occurrence 1 leaves occurrence 2 pending -> .md stays unchecked (no redundant patch).
        let first_res = toggle_task_completion_impl(
            vault,
            &index,
            &suppressor,
            "toggle-rec@fn",
            Some("2026-12-22"),
            true,
            now,
        )
        .unwrap();
        assert_eq!(first_res.next_occurrence_start.as_deref(), Some("2026-12-23"));
        assert!(first_res.note_patch.is_none());
        let disk_1 = fs::read_to_string(vault.join(&saved.note.meta.rel_path)).unwrap();
        assert!(disk_1.contains("- [ ] Respaldo diario <!-- fn-cal:toggle-rec@fn -->"));

        // Completing occurrence 2 leaves NO pending occurrences -> .md becomes checked.
        let second_res = toggle_task_completion_impl(
            vault,
            &index,
            &suppressor,
            "toggle-rec@fn",
            Some("2026-12-23"),
            true,
            now,
        )
        .unwrap();
        assert!(second_res.next_occurrence_start.is_none());
        let patch_2 = second_res.note_patch.unwrap();
        assert!(patch_2.checked);
        let disk_2 = fs::read_to_string(vault.join(&saved.note.meta.rel_path)).unwrap();
        assert!(disk_2.contains("- [x] Respaldo diario <!-- fn-cal:toggle-rec@fn -->"));
        assert!(suppressor.is_suppressed(&saved.note.meta.rel_path));
    }

    #[test]
    fn toggle_task_completion_recurring_without_active_occurrence_is_noop() {
        let (vault_dir, _app_data, index, suppressor) = setup_calendar_test_env();
        let vault = vault_dir.path();
        let now = DateTime::parse_from_rfc3339("2026-12-22T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        let mut master = calendar_ics::ParsedComponent::new_empty(
            calendar_models::CalendarItemKind::Vtodo,
            "done-rec@fn".to_string(),
        );
        master.summary = "Serie agotada".to_string();
        master.status = "NEEDS-ACTION".to_string();
        master.sequence = 3;
        master.dtstart = Some(calendar_ics::IcsDateTime::Date(
            chrono::NaiveDate::from_ymd_opt(2026, 12, 22).unwrap(),
        ));
        master.due = Some(calendar_ics::IcsDateTime::Date(
            chrono::NaiveDate::from_ymd_opt(2026, 12, 22).unwrap(),
        ));
        master.rrule = Some("FREQ=DAILY;COUNT=1".to_string());

        let mut ov = master.clone();
        ov.rrule = None;
        ov.recurrence_id = master.dtstart.clone();
        ov.status = "COMPLETED".to_string();
        ov.completed = Some(now);
        ov.percent_complete = Some(100);

        let rel = write_and_index_ics(
            vault,
            &index,
            &suppressor,
            "personal",
            &calendar_ics::ParsedCalendarResource {
                uid: master.uid.clone(),
                master,
                overrides: vec![ov],
                vtimezones: Vec::new(),
                extra_components: Vec::new(),
                cal_extra_props: Vec::new(),
            },
        );

        let res = toggle_task_completion_impl(
            vault,
            &index,
            &suppressor,
            "done-rec@fn",
            None,
            true,
            now,
        )
        .unwrap();
        assert!(res.note_patch.is_none());
        assert!(res.next_occurrence_start.is_none());
        assert_eq!(res.item.status, "NEEDS-ACTION");

        let reloaded = calendar_store::read_ics_resource(vault, &rel).unwrap();
        assert_eq!(reloaded.master.status, "NEEDS-ACTION");
        assert_eq!(reloaded.master.sequence, 3);
    }

    #[test]
    fn calendar_sync_returns_no_patch_when_source_note_deleted_or_marker_missing() {
        let (vault_dir, _app_data, index, suppressor) = setup_calendar_test_env();
        let vault = vault_dir.path();
        let now = DateTime::parse_from_rfc3339("2026-12-22T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        let note_no_marker = fs_ops::create_note(vault, "", "Sin Marcador").unwrap();
        let note_deleted = fs_ops::create_note(vault, "", "Nota Borrada").unwrap();
        {
            let idx = index.lock().unwrap();
            idx.upsert_note(&note_no_marker).unwrap();
            idx.upsert_note(&note_deleted).unwrap();
        }

        let mut task_a = calendar_ics::ParsedComponent::new_empty(
            calendar_models::CalendarItemKind::Vtodo,
            "no-marker@fn".to_string(),
        );
        task_a.summary = "Tarea sin línea".to_string();
        task_a.status = "NEEDS-ACTION".to_string();
        task_a.source_note_id = Some(note_no_marker.meta.id.clone());
        let rel_a = write_and_index_ics(
            vault,
            &index,
            &suppressor,
            "personal",
            &calendar_ics::ParsedCalendarResource {
                uid: task_a.uid.clone(),
                master: task_a,
                overrides: Vec::new(),
                vtimezones: Vec::new(),
                extra_components: Vec::new(),
                cal_extra_props: Vec::new(),
            },
        );

        let mut task_b = calendar_ics::ParsedComponent::new_empty(
            calendar_models::CalendarItemKind::Vtodo,
            "deleted-note@fn".to_string(),
        );
        task_b.summary = "Tarea huérfana".to_string();
        task_b.status = "NEEDS-ACTION".to_string();
        task_b.source_note_id = Some(note_deleted.meta.id.clone());
        let rel_b = write_and_index_ics(
            vault,
            &index,
            &suppressor,
            "personal",
            &calendar_ics::ParsedCalendarResource {
                uid: task_b.uid.clone(),
                master: task_b,
                overrides: Vec::new(),
                vtimezones: Vec::new(),
                extra_components: Vec::new(),
                cal_extra_props: Vec::new(),
            },
        );

        // Remove the source note file from disk before updating task_b.
        fs::remove_file(vault.join(&note_deleted.meta.rel_path)).unwrap();

        let toggle_res = toggle_task_completion_impl(
            vault,
            &index,
            &suppressor,
            "no-marker@fn",
            None,
            true,
            now,
        )
        .unwrap();
        assert!(toggle_res.note_patch.is_none());
        assert_eq!(
            calendar_store::read_ics_resource(vault, &rel_a)
                .unwrap()
                .master
                .status,
            "COMPLETED"
        );

        let (updated_b, sync_patch_b) = update_calendar_item_impl(
            vault,
            &index,
            &suppressor,
            &UpdateCalendarItemInput {
                expected_content_hash: None,
                shift_days: None,
                uid: "deleted-note@fn".to_string(),
                calendar_id: None,
                scope: Some(calendar_models::RecurrenceScope::All),
                occurrence_start: None,
                summary: Some("Tarea huérfana editada".to_string()),
                description: None,
                body_md: None,
                location: None,
                url: None,
                dtstart: None,
                dtend: None,
                due: None,
                duration: None,
                all_day: None,
                timezone: None,
                status: None,
                transp: None,
                priority: None,
                percent_complete: None,
                completed_at: None,
                recurrence: None,
                related_to_uid: None,
                source_note_id: None,
                linked_note_ids: None,
                categories: None,
                color_override: None,
                alarms: None,
            },
            now,
        )
        .unwrap();
        assert!(sync_patch_b.is_none());
        assert_eq!(updated_b.summary, "Tarea huérfana editada");
        assert_eq!(
            calendar_store::read_ics_resource(vault, &rel_b)
                .unwrap()
                .master
                .summary,
            "Tarea huérfana editada"
        );
    }

    #[cfg(unix)]
    #[test]
    fn cross_calendar_move_aborts_and_rolls_back_when_old_file_removal_fails() {
        use std::os::unix::fs::PermissionsExt;

        let (vault_dir, _app_data, index, suppressor) = setup_calendar_test_env();
        let vault = vault_dir.path();
        let now = DateTime::parse_from_rfc3339("2026-12-22T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        let mut ev = calendar_ics::ParsedComponent::new_empty(
            calendar_models::CalendarItemKind::Vevent,
            "move-fail@fn".to_string(),
        );
        ev.summary = "Mover protegido".to_string();
        ev.dtstart = Some(calendar_ics::IcsDateTime::Date(
            chrono::NaiveDate::from_ymd_opt(2026, 12, 22).unwrap(),
        ));
        ev.dtend = Some(calendar_ics::IcsDateTime::Date(
            chrono::NaiveDate::from_ymd_opt(2026, 12, 23).unwrap(),
        ));
        let old_rel = write_and_index_ics(
            vault,
            &index,
            &suppressor,
            "personal",
            &calendar_ics::ParsedCalendarResource {
                uid: ev.uid.clone(),
                master: ev,
                overrides: Vec::new(),
                vtimezones: Vec::new(),
                extra_components: Vec::new(),
                cal_extra_props: Vec::new(),
            },
        );

        let old_dir = vault.join(".flownotes/calendars/personal");
        let orig_perms = fs::metadata(&old_dir).unwrap().permissions();
        let mut readonly = orig_perms.clone();
        readonly.set_mode(0o555);
        fs::set_permissions(&old_dir, readonly).unwrap();

        let move_res = update_calendar_item_impl(
            vault,
            &index,
            &suppressor,
            &UpdateCalendarItemInput {
                expected_content_hash: None,
                shift_days: None,
                uid: "move-fail@fn".to_string(),
                calendar_id: Some("docencia".to_string()),
                scope: Some(calendar_models::RecurrenceScope::All),
                occurrence_start: None,
                summary: None,
                description: None,
                body_md: None,
                location: None,
                url: None,
                dtstart: None,
                dtend: None,
                due: None,
                duration: None,
                all_day: None,
                timezone: None,
                status: None,
                transp: None,
                priority: None,
                percent_complete: None,
                completed_at: None,
                recurrence: None,
                related_to_uid: None,
                source_note_id: None,
                linked_note_ids: None,
                categories: None,
                color_override: None,
                alarms: None,
            },
            now,
        );

        // Restore directory permissions before assertions so TempDir cleanup always succeeds.
        fs::set_permissions(&old_dir, orig_perms).unwrap();

        // Non-root runs must fail cleanly, roll back destination copy, and keep SQLite pointing to old_rel.
        assert!(move_res.is_err());
        assert!(!vault
            .join(".flownotes/calendars/docencia/move-fail@fn.ics")
            .exists());
        assert!(vault.join(&old_rel).is_file());
        assert_eq!(
            index
                .lock()
                .unwrap()
                .get_calendar_item_location("move-fail@fn")
                .unwrap(),
            Some(("personal".to_string(), old_rel))
        );
    }

    #[test]
    fn create_recurring_all_day_vtodo_without_dtstart_normalizes_returned_and_indexed_dtstart() {
        let (vault_dir, app_data, index, suppressor) = setup_calendar_test_env();
        let vault = vault_dir.path();
        let now = DateTime::parse_from_rfc3339("2026-12-22T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        let detail = create_calendar_item_impl(
            vault,
            &index,
            &suppressor,
            &CreateCalendarItemInput {
                calendar_id: "personal".to_string(),
                kind: calendar_models::CalendarItemKind::Vtodo,
                summary: "Revisión mensual".to_string(),
                description: None,
                body_md: None,
                location: None,
                url: None,
                dtstart: None,
                dtend: None,
                due: Some("2026-12-22".to_string()),
                duration: None,
                all_day: true,
                timezone: Some("America/Guatemala".to_string()),
                status: Some("NEEDS-ACTION".to_string()),
                transp: None,
                priority: Some(3),
                recurrence: Some(calendar_models::RecurrenceSpec {
                    frequency: "MONTHLY".to_string(),
                    interval: 1,
                    days_of_week: Vec::new(),
                    until: None,
                    count: Some(3),
                    raw_rrule: None,
                }),
                related_to_uid: None,
                source_note_id: None,
                linked_note_ids: None,
                categories: None,
                color_override: None,
                alarms: None,
            },
            now,
        )
        .unwrap();

        assert_eq!(detail.dtstart.as_deref(), Some("2026-12-22"));
        assert_eq!(detail.due.as_deref(), Some("2026-12-22"));

        let db_path = crate::vault::index_db_path(app_data.path(), vault);
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        let (dtstart_utc, due_utc): (Option<i64>, Option<i64>) = conn
            .query_row(
                "SELECT dtstart_utc, due_utc FROM calendar_items WHERE uid = ?1",
                [&detail.uid],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert!(dtstart_utc.is_some());
        assert_eq!(dtstart_utc, due_utc);
    }
}
