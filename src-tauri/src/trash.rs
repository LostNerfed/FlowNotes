use crate::atomic_fs::{resolve_unique_path, write_atomic};
use crate::calendar_ics::{parse_ics_resource, regenerate_resource_uid, serialize_ics_resource};
use crate::calendar_store;
use crate::error::AppError;
use crate::frontmatter::parse_markdown_note;
use crate::models::{TrashEntry, TrashKind};
use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use ulid::Ulid;
use walkdir::WalkDir;

const FLOWNOTES_DIR: &str = ".flownotes";
const TRASH_DIR: &str = ".flownotes/trash";
const AGENDA_DIR: &str = ".flownotes/agenda";
const CALENDARS_DIR: &str = ".flownotes/calendars";
const METADATA_FILE: &str = "metadata.json";
const PAYLOAD_DIR: &str = "payload";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RelScope {
    NoteOrFolder,
    Agenda,
    Calendar,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrashMetadata {
    #[serde(flatten)]
    entry: TrashEntry,
    #[serde(default)]
    payload_name: String,
}

fn now_rfc3339() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn is_tmp_name(name: &str) -> bool {
    name.contains(".tmp.")
}

fn is_markdown_path(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if is_tmp_name(name) {
        return false;
    }
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("md"))
        .unwrap_or(false)
}

fn is_json_name(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("json"))
        .unwrap_or(false)
}

fn is_ics_name(name: &str) -> bool {
    !is_tmp_name(name)
        && Path::new(name)
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("ics"))
            .unwrap_or(false)
}

fn is_windows_drive_prefix(seg: &str) -> bool {
    let bytes = seg.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

pub(crate) fn verify_within_dir(root: &Path, candidate: &Path, msg: &str) -> Result<(), AppError> {
    if !root.exists() {
        return Ok(());
    }
    let root_canon = root.canonicalize()?;
    let mut cur = candidate;
    loop {
        if let Ok(meta) = fs::symlink_metadata(cur) {
            if meta.file_type().is_symlink() {
                let canon = cur
                    .canonicalize()
                    .map_err(|_| AppError::InvalidInput(msg.to_string()))?;
                if !canon.starts_with(&root_canon) {
                    return Err(AppError::InvalidInput(msg.to_string()));
                }
            } else if cur.exists() {
                let canon = cur.canonicalize()?;
                if !canon.starts_with(&root_canon) {
                    return Err(AppError::InvalidInput(msg.to_string()));
                }
                break;
            }
        }
        if cur == root {
            break;
        }
        let Some(parent) = cur.parent() else {
            return Err(AppError::InvalidInput(msg.to_string()));
        };
        cur = parent;
    }
    Ok(())
}

fn verify_trash_dir_within_vault(vault_path: &Path, candidate: &Path) -> Result<(), AppError> {
    let flownotes_dir = vault_path.join(FLOWNOTES_DIR);
    let trash_root = vault_path.join(TRASH_DIR);
    verify_within_dir(
        vault_path,
        &flownotes_dir,
        "La entrada de papelera escapa del Vault",
    )?;
    verify_within_dir(
        vault_path,
        &trash_root,
        "La entrada de papelera escapa del Vault",
    )?;
    verify_within_dir(
        vault_path,
        candidate,
        "La entrada de papelera escapa del Vault",
    )?;
    verify_within_dir(
        &trash_root,
        candidate,
        "La entrada de papelera escapa del directorio permitido",
    )?;
    Ok(())
}

pub(crate) fn validate_single_name(raw: &str, label: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('\0')
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || is_windows_drive_prefix(trimmed)
    {
        return Err(AppError::InvalidInput(format!("{label} inválido: {raw}")));
    }
    let mut comps = Path::new(trimmed).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => Ok(trimmed.to_string()),
        _ => Err(AppError::InvalidInput(format!("{label} inválido: {raw}"))),
    }
}

fn resolve_trash_dir(vault_path: &Path, trash_id: &str) -> Result<(String, PathBuf), AppError> {
    let clean_id = validate_single_name(trash_id, "ID de papelera")?;
    let trash_root = vault_path.join(TRASH_DIR);
    let item_dir = trash_root.join(&clean_id);
    verify_trash_dir_within_vault(vault_path, &item_dir)?;
    Ok((clean_id, item_dir))
}

fn resolve_safe_vault_rel(
    vault_path: &Path,
    rel_path: &str,
    scope: RelScope,
) -> Result<(String, PathBuf), AppError> {
    if rel_path.contains('\0') {
        return Err(AppError::InvalidInput(format!("Ruta inválida: {rel_path}")));
    }
    let raw_path = Path::new(rel_path);
    if raw_path.is_absolute()
        || rel_path.starts_with('/')
        || rel_path.starts_with('\\')
        || raw_path
            .components()
            .any(|c| matches!(c, Component::Prefix(_) | Component::RootDir | Component::ParentDir))
    {
        return Err(AppError::InvalidInput(format!("Ruta inválida: {rel_path}")));
    }

    let mut parts: Vec<&str> = Vec::new();
    for seg in rel_path.split(['/', '\\']) {
        match seg {
            "" | "." => continue,
            ".." => return Err(AppError::InvalidInput(format!("Ruta inválida: {rel_path}"))),
            other if parts.is_empty() && is_windows_drive_prefix(other) => {
                return Err(AppError::InvalidInput(format!("Ruta inválida: {rel_path}")));
            }
            other => parts.push(other),
        }
    }

    if parts.is_empty() {
        return Err(AppError::InvalidInput(
            "La ruta no puede estar vacía".to_string(),
        ));
    }

    if parts[0].eq_ignore_ascii_case(FLOWNOTES_DIR) {
        match scope {
            RelScope::NoteOrFolder => {
                return Err(AppError::InvalidInput(
                    "No se permite acceder a la carpeta interna .flownotes".to_string(),
                ));
            }
            RelScope::Agenda => {
                let valid_agenda = parts.len() == 3
                    && parts[1].eq_ignore_ascii_case("agenda")
                    && is_json_name(parts[2]);
                if !valid_agenda {
                    return Err(AppError::InvalidInput(
                        "Ruta de elemento de agenda inválida".to_string(),
                    ));
                }
            }
            RelScope::Calendar => {
                let valid_cal = parts.len() == 4
                    && parts[1].eq_ignore_ascii_case("calendars")
                    && validate_single_name(parts[2], "ID de calendario").is_ok()
                    && !parts[2].eq_ignore_ascii_case("calendars.json")
                    && is_ics_name(parts[3]);
                if !valid_cal {
                    return Err(AppError::InvalidInput(
                        "Ruta de elemento de calendario inválida".to_string(),
                    ));
                }
            }
        }
    } else if scope == RelScope::Agenda {
        return Err(AppError::InvalidInput(
            "Ruta de elemento de agenda inválida".to_string(),
        ));
    } else if scope == RelScope::Calendar {
        return Err(AppError::InvalidInput(
            "Ruta de elemento de calendario inválida".to_string(),
        ));
    }

    let norm = parts.join("/");
    let mut abs = vault_path.to_path_buf();
    for part in &parts {
        abs.push(part);
    }
    if scope == RelScope::Calendar {
        let flownotes_dir = vault_path.join(FLOWNOTES_DIR);
        let calendars_root = vault_path.join(CALENDARS_DIR);
        let cal_dir = calendars_root.join(parts[2]);
        verify_within_dir(vault_path, &flownotes_dir, "La ruta escapa del Vault")?;
        verify_within_dir(vault_path, &calendars_root, "La ruta escapa del Vault")?;
        verify_within_dir(&calendars_root, &cal_dir, "La ruta escapa del directorio de calendarios")?;
        verify_within_dir(&cal_dir, &abs, "La ruta escapa del directorio del calendario")?;
    } else {
        verify_within_dir(vault_path, &abs, "La ruta escapa del Vault")?;
    }
    Ok((norm, abs))
}

fn resolve_agenda_target(vault_path: &Path, target: &str) -> Result<(String, PathBuf), AppError> {
    let trimmed = target.trim();
    if trimmed.contains('/') || trimmed.contains('\\') {
        resolve_safe_vault_rel(vault_path, trimmed, RelScope::Agenda)
    } else {
        let clean = validate_single_name(trimmed, "ID de agenda")?;
        let filename = if is_json_name(&clean) {
            clean
        } else {
            format!("{clean}.json")
        };
        let rel = format!("{AGENDA_DIR}/{filename}");
        resolve_safe_vault_rel(vault_path, &rel, RelScope::Agenda)
    }
}

fn collect_md_subpaths(root_abs: &Path) -> Vec<String> {
    WalkDir::new(root_abs)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file() && is_markdown_path(entry.path()))
        .filter_map(|entry| {
            let rel = entry.path().strip_prefix(root_abs).ok()?;
            let mut parts = Vec::new();
            for comp in rel.components() {
                if let Component::Normal(seg) = comp {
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

fn read_display_name(kind: TrashKind, abs_path: &Path) -> String {
    let fallback = match kind {
        TrashKind::Folder => abs_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Carpeta".to_string()),
        TrashKind::Note | TrashKind::AgendaItem => abs_path
            .file_stem()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Sin título".to_string()),
        TrashKind::CalendarItem => abs_path
            .file_stem()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Sin título".to_string()),
    };

    match kind {
        TrashKind::Folder => fallback,
        TrashKind::Note => match fs::read_to_string(abs_path) {
            Ok(raw) => parse_markdown_note(&raw, &fallback).0.title,
            Err(_) => fallback,
        },
        TrashKind::AgendaItem => fs::read(abs_path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
            .and_then(|v| {
                v.get("title")
                    .and_then(|t| t.as_str())
                    .map(str::trim)
                    .filter(|t| !t.is_empty())
                    .map(str::to_string)
            })
            .unwrap_or(fallback),
        TrashKind::CalendarItem => fs::read_to_string(abs_path)
            .ok()
            .and_then(|raw| parse_ics_resource(&raw).ok())
            .map(|res| res.master.summary.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or(fallback),
    }
}

fn resolve_payload_name(trash_dir: &Path, metadata: &TrashMetadata) -> Result<String, AppError> {
    if !metadata.payload_name.trim().is_empty() {
        return validate_single_name(&metadata.payload_name, "Nombre de archivo en papelera");
    }
    let payload_dir = trash_dir.join(PAYLOAD_DIR);
    for entry in fs::read_dir(&payload_dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !is_tmp_name(&name) {
            return validate_single_name(&name, "Nombre de archivo en papelera");
        }
    }
    Err(AppError::NotFound(
        "No se encontró el contenido en la entrada de papelera".to_string(),
    ))
}

fn split_stem_and_ext(kind: TrashKind, payload_name: &str) -> (String, String) {
    if kind == TrashKind::Folder {
        return (payload_name.to_string(), String::new());
    }
    let path = Path::new(payload_name);
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| payload_name.to_string());
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().into_owned())
        .unwrap_or_default();
    (stem, ext)
}

fn rel_path_from_abs(vault_path: &Path, abs_path: &Path) -> Result<String, AppError> {
    let relative = abs_path.strip_prefix(vault_path).map_err(|_| {
        AppError::InvalidInput("La ruta restaurada está fuera del Vault".to_string())
    })?;
    let mut parts = Vec::new();
    for component in relative.components() {
        if let Component::Normal(seg) = component {
            parts.push(seg.to_string_lossy().into_owned());
        }
    }
    Ok(parts.join("/"))
}

/// Moves a note, folder, or agenda item into `.flownotes/trash/<id>/` with metadata.
pub fn move_to_trash(
    vault_path: &Path,
    kind: TrashKind,
    target_rel_path: &str,
) -> Result<TrashEntry, AppError> {
    let (entry, _) = move_to_trash_with_hook(vault_path, kind, target_rel_path, &mut |_| {})?;
    Ok(entry)
}

/// Same as `move_to_trash`, invoking `before_write` with every affected Vault-relative
/// path before moving the entry and returning `(entry, affected_md_rel_paths)`.
pub fn move_to_trash_with_hook(
    vault_path: &Path,
    kind: TrashKind,
    target_rel_path: &str,
    before_write: &mut dyn FnMut(&str),
) -> Result<(TrashEntry, Vec<String>), AppError> {
    let (norm_rel, src_abs) = match kind {
        TrashKind::Note | TrashKind::Folder => {
            resolve_safe_vault_rel(vault_path, target_rel_path, RelScope::NoteOrFolder)?
        }
        TrashKind::AgendaItem => resolve_agenda_target(vault_path, target_rel_path)?,
        TrashKind::CalendarItem => {
            resolve_safe_vault_rel(vault_path, target_rel_path, RelScope::Calendar)?
        }
    };

    if !src_abs.exists() {
        return Err(AppError::NotFound(norm_rel));
    }

    match kind {
        TrashKind::Note => {
            if !src_abs.is_file() || !is_markdown_path(&src_abs) {
                return Err(AppError::InvalidInput(
                    "Solo se pueden enviar notas Markdown (.md) a la papelera".to_string(),
                ));
            }
        }
        TrashKind::Folder => {
            if !src_abs.is_dir() {
                return Err(AppError::InvalidInput(format!(
                    "La ruta no es una carpeta: {norm_rel}"
                )));
            }
        }
        TrashKind::AgendaItem => {
            if !src_abs.is_file() {
                return Err(AppError::InvalidInput(format!(
                    "El elemento de agenda no es un archivo: {norm_rel}"
                )));
            }
        }
        TrashKind::CalendarItem => {
            let name = src_abs
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            if !src_abs.is_file() || !is_ics_name(&name) {
                return Err(AppError::InvalidInput(format!(
                    "El elemento de calendario no es un archivo .ics válido: {norm_rel}"
                )));
            }
        }
    }

    let affected_md_paths = match kind {
        TrashKind::Note => vec![norm_rel.clone()],
        TrashKind::Folder => collect_md_subpaths(&src_abs)
            .into_iter()
            .map(|sub| format!("{norm_rel}/{sub}"))
            .collect(),
        TrashKind::AgendaItem | TrashKind::CalendarItem => Vec::new(),
    };

    let payload_name = src_abs
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| AppError::InvalidInput("Nombre de archivo inválido".to_string()))?;
    let name = read_display_name(kind, &src_abs);

    let entry = TrashEntry {
        id: Ulid::new().to_string(),
        kind,
        name,
        original_rel_path: norm_rel.clone(),
        deleted_at: now_rfc3339(),
    };
    let metadata = TrashMetadata {
        entry: entry.clone(),
        payload_name: payload_name.clone(),
    };

    let trash_item_dir = vault_path.join(TRASH_DIR).join(&entry.id);
    let payload_dir = trash_item_dir.join(PAYLOAD_DIR);
    verify_trash_dir_within_vault(vault_path, &payload_dir)?;
    fs::create_dir_all(&payload_dir)?;
    verify_trash_dir_within_vault(vault_path, &payload_dir)?;

    let meta_bytes = serde_json::to_vec_pretty(&metadata)?;
    if let Err(err) = write_atomic(&trash_item_dir.join(METADATA_FILE), &meta_bytes) {
        let _ = fs::remove_dir_all(&trash_item_dir);
        return Err(err);
    }

    before_write(&norm_rel);
    for rel in &affected_md_paths {
        before_write(rel);
    }

    let dest_abs = payload_dir.join(&payload_name);
    if let Err(err) = fs::rename(&src_abs, &dest_abs) {
        let _ = fs::remove_dir_all(&trash_item_dir);
        return Err(AppError::Io(err));
    }

    Ok((entry, affected_md_paths))
}

/// Lists all valid entries in `.flownotes/trash/`, ordered newest first.
pub fn list_trash(vault_path: &Path) -> Result<Vec<TrashEntry>, AppError> {
    let trash_root = vault_path.join(TRASH_DIR);
    verify_trash_dir_within_vault(vault_path, &trash_root)?;
    if !trash_root.exists() {
        return Ok(Vec::new());
    }

    let mut entries = Vec::new();
    for dir_entry in fs::read_dir(&trash_root)? {
        let dir_entry = dir_entry?;
        let file_name = dir_entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        if is_tmp_name(name) || !dir_entry.file_type()?.is_dir() {
            continue;
        }
        let meta_path = dir_entry.path().join(METADATA_FILE);
        let Ok(bytes) = fs::read(&meta_path) else {
            continue;
        };
        let Ok(metadata) = serde_json::from_slice::<TrashMetadata>(&bytes) else {
            continue;
        };
        entries.push(metadata.entry);
    }

    entries.sort_by(|a, b| {
        b.deleted_at
            .cmp(&a.deleted_at)
            .then_with(|| b.id.cmp(&a.id))
    });
    Ok(entries)
}

/// Restores a trashed entry to its original path (recreating missing parent directories
/// and appending ` (2)` on collision), returning the restored Vault-relative path.
pub fn restore_trash_entry(vault_path: &Path, trash_id: &str) -> Result<String, AppError> {
    let (restored_rel, _, _) = restore_trash_entry_with_hook(vault_path, trash_id, &mut |_| {})?;
    Ok(restored_rel)
}

/// Same as `restore_trash_entry`, invoking `before_write` with every restored relative
/// path before moving it back and returning `(restored_rel, kind, restored_md_rel_paths)`.
pub fn restore_trash_entry_with_hook(
    vault_path: &Path,
    trash_id: &str,
    before_write: &mut dyn FnMut(&str),
) -> Result<(String, TrashKind, Vec<String>), AppError> {
    let (clean_id, trash_dir) = resolve_trash_dir(vault_path, trash_id)?;
    if !trash_dir.is_dir() {
        return Err(AppError::NotFound(clean_id));
    }

    let meta_bytes = fs::read(trash_dir.join(METADATA_FILE))?;
    let metadata: TrashMetadata = serde_json::from_slice(&meta_bytes)?;
    let entry = metadata.entry.clone();
    if entry.kind == TrashKind::CalendarItem {
        let existing_uids = collect_active_calendar_uids(vault_path);
        let restored_rel =
            restore_calendar_item_with_hook(vault_path, &entry, &existing_uids, before_write)?;
        return Ok((restored_rel, TrashKind::CalendarItem, Vec::new()));
    }
    let payload_name = resolve_payload_name(&trash_dir, &metadata)?;
    let payload_abs = trash_dir.join(PAYLOAD_DIR).join(&payload_name);
    if !payload_abs.exists() {
        return Err(AppError::NotFound(payload_name));
    }

    let scope = match entry.kind {
        TrashKind::AgendaItem => RelScope::Agenda,
        TrashKind::CalendarItem => RelScope::Calendar,
        TrashKind::Note | TrashKind::Folder => RelScope::NoteOrFolder,
    };
    let (_, orig_abs) = resolve_safe_vault_rel(vault_path, &entry.original_rel_path, scope)?;
    let parent_abs = orig_abs.parent().unwrap_or(vault_path);
    if parent_abs.exists() && !parent_abs.is_dir() {
        return Err(AppError::InvalidInput(
            "La ruta padre de destino existe y no es una carpeta".to_string(),
        ));
    }
    verify_within_dir(vault_path, parent_abs, "La ruta destino escapa del Vault")?;
    fs::create_dir_all(parent_abs)?;
    verify_within_dir(vault_path, parent_abs, "La ruta destino escapa del Vault")?;

    let (base_stem, ext) = split_stem_and_ext(entry.kind, &payload_name);
    let target_abs = resolve_unique_path(parent_abs, &base_stem, &ext, None);
    let restored_rel = rel_path_from_abs(vault_path, &target_abs)?;

    let restored_md_paths = match entry.kind {
        TrashKind::Note => vec![restored_rel.clone()],
        TrashKind::Folder => collect_md_subpaths(&payload_abs)
            .into_iter()
            .map(|sub| format!("{restored_rel}/{sub}"))
            .collect(),
        TrashKind::AgendaItem | TrashKind::CalendarItem => Vec::new(),
    };

    before_write(&restored_rel);
    for rel in &restored_md_paths {
        before_write(rel);
    }

    fs::rename(&payload_abs, &target_abs)?;
    if let Err(err) = fs::remove_dir_all(&trash_dir) {
        eprintln!("No se pudo limpiar la carpeta de papelera {clean_id}: {err}");
    }

    Ok((restored_rel, entry.kind, restored_md_paths))
}

fn collect_active_calendar_uids(vault_path: &Path) -> HashSet<String> {
    let mut uids = HashSet::new();
    let calendars_root = vault_path.join(CALENDARS_DIR);
    if verify_within_dir(vault_path, &calendars_root, "escape").is_err() || !calendars_root.is_dir() {
        return uids;
    }
    let Ok(cal_dirs) = fs::read_dir(&calendars_root) else {
        return uids;
    };
    for cal_entry in cal_dirs.filter_map(Result::ok) {
        if !cal_entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let cal_path = cal_entry.path();
        if verify_within_dir(&calendars_root, &cal_path, "escape").is_err() {
            continue;
        }
        let Ok(files) = fs::read_dir(&cal_path) else {
            continue;
        };
        for file_entry in files.filter_map(Result::ok) {
            let name = file_entry.file_name().to_string_lossy().into_owned();
            if !is_ics_name(&name) {
                continue;
            }
            let file_path = file_entry.path();
            if verify_within_dir(&cal_path, &file_path, "escape").is_err() {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&file_path) {
                if let Ok(res) = parse_ics_resource(&raw) {
                    uids.insert(res.uid);
                }
            }
        }
    }
    uids
}

/// Restores a trashed calendar item into its original calendar (or the default calendar
/// if the original no longer exists). When `uid` is already present in `existing_uids`
/// (or its target filename already exists), regenerates a fresh `UID` inside the `.ics`
/// and writes `<new-safe-uid>.ics` instead of creating a duplicate `UID`.
pub fn restore_calendar_item(
    vault_path: &Path,
    entry: &TrashEntry,
    existing_uids: &HashSet<String>,
) -> Result<String, AppError> {
    restore_calendar_item_with_hook(vault_path, entry, existing_uids, &mut |_| {})
}

/// Same as `restore_calendar_item`, invoking `before_write` with the restored
/// Vault-relative path immediately before writing the `.ics` file atomically.
pub fn restore_calendar_item_with_hook(
    vault_path: &Path,
    entry: &TrashEntry,
    existing_uids: &HashSet<String>,
    before_write: &mut dyn FnMut(&str),
) -> Result<String, AppError> {
    if entry.kind != TrashKind::CalendarItem {
        return Err(AppError::InvalidInput(
            "La entrada de papelera no es un elemento de calendario".to_string(),
        ));
    }
    let (clean_id, trash_dir) = resolve_trash_dir(vault_path, &entry.id)?;
    if !trash_dir.is_dir() {
        return Err(AppError::NotFound(clean_id));
    }

    let meta_bytes = fs::read(trash_dir.join(METADATA_FILE))?;
    let metadata: TrashMetadata = serde_json::from_slice(&meta_bytes)?;
    if metadata.entry.kind != TrashKind::CalendarItem {
        return Err(AppError::InvalidInput(
            "La entrada de papelera no es un elemento de calendario".to_string(),
        ));
    }

    let payload_name = resolve_payload_name(&trash_dir, &metadata)?;
    let payload_abs = trash_dir.join(PAYLOAD_DIR).join(&payload_name);
    verify_trash_dir_within_vault(vault_path, &payload_abs)?;
    if !payload_abs.is_file() {
        return Err(AppError::NotFound(payload_name));
    }

    let (norm_orig, _) = resolve_safe_vault_rel(
        vault_path,
        &metadata.entry.original_rel_path,
        RelScope::Calendar,
    )?;
    let orig_cal_id = norm_orig
        .split('/')
        .nth(2)
        .ok_or_else(|| AppError::InvalidInput("Ruta original de calendario inválida".to_string()))?;

    let cfg = calendar_store::init_or_load_calendars(vault_path)?;
    let dest_cal_id = if cfg.calendars.iter().any(|c| c.id == orig_cal_id) {
        orig_cal_id.to_string()
    } else {
        cfg.calendars
            .iter()
            .find(|c| c.is_default)
            .or_else(|| cfg.calendars.first())
            .map(|c| c.id.clone())
            .ok_or_else(|| {
                AppError::InvalidInput(
                    "No hay calendarios disponibles para restaurar el elemento".to_string(),
                )
            })?
    };

    let raw_bytes = fs::read(&payload_abs)?;
    let raw_text = String::from_utf8_lossy(&raw_bytes);
    let resource = parse_ics_resource(&raw_text)?;

    let safe_stem = calendar_store::sanitize_uid_filename(&resource.uid);
    let initial_rel = format!("{CALENDARS_DIR}/{dest_cal_id}/{safe_stem}.ics");
    let (_, initial_abs) = resolve_safe_vault_rel(vault_path, &initial_rel, RelScope::Calendar)?;

    let (restored_rel, restored_abs, bytes_to_write) =
        if existing_uids.contains(&resource.uid) || initial_abs.exists() {
            let mut next_uid;
            let mut next_rel;
            let next_abs;
            loop {
                next_uid = format!("{}@flownotes.local", Ulid::new());
                if existing_uids.contains(&next_uid) {
                    continue;
                }
                let stem = calendar_store::sanitize_uid_filename(&next_uid);
                next_rel = format!("{CALENDARS_DIR}/{dest_cal_id}/{stem}.ics");
                let (norm, abs) = resolve_safe_vault_rel(vault_path, &next_rel, RelScope::Calendar)?;
                if !abs.exists() {
                    next_rel = norm;
                    next_abs = abs;
                    break;
                }
            }
            let cloned = regenerate_resource_uid(&resource, &next_uid);
            let serialized = serialize_ics_resource(&cloned)?;
            (next_rel, next_abs, serialized.into_bytes())
        } else {
            (initial_rel, initial_abs, raw_bytes)
        };

    before_write(&restored_rel);
    write_atomic(&restored_abs, &bytes_to_write)?;
    if let Err(err) = fs::remove_dir_all(&trash_dir) {
        eprintln!("No se pudo limpiar la carpeta de papelera {clean_id}: {err}");
    }

    Ok(restored_rel)
}

/// Permanently deletes an entry from `.flownotes/trash/<id>/`.
pub fn purge_trash_entry(vault_path: &Path, trash_id: &str) -> Result<(), AppError> {
    let (clean_id, trash_dir) = resolve_trash_dir(vault_path, trash_id)?;
    if !trash_dir.exists() {
        return Err(AppError::NotFound(clean_id));
    }
    if !trash_dir.is_dir() || fs::symlink_metadata(&trash_dir)?.file_type().is_symlink() {
        return Err(AppError::InvalidInput(format!(
            "Entrada de papelera inválida: {clean_id}"
        )));
    }
    fs::remove_dir_all(&trash_dir)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::TrashKind;
    use std::collections::HashSet;
use std::fs;
    use tempfile::TempDir;

    #[test]
    fn restore_recreates_missing_parent_folder_and_avoids_overwrite_collision() {
        let vault_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        let carpeta = vault.join("CarpetaA");
        fs::create_dir_all(&carpeta).unwrap();
        fs::write(carpeta.join("Apunte.md"), "# Original\n\nContenido original").unwrap();

        let entry = move_to_trash(vault, TrashKind::Note, "CarpetaA/Apunte.md").unwrap();
        assert_eq!(entry.kind, TrashKind::Note);
        assert_eq!(entry.original_rel_path, "CarpetaA/Apunte.md");
        assert!(!carpeta.join("Apunte.md").exists());

        let listed = list_trash(vault).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, entry.id);

        // Delete parent folder completely, then create a new folder + conflicting note.
        fs::remove_dir_all(&carpeta).unwrap();
        fs::create_dir_all(&carpeta).unwrap();
        fs::write(carpeta.join("Apunte.md"), "# Nuevo\n\nNo sobrescribir").unwrap();

        let restored_rel = restore_trash_entry(vault, &entry.id).unwrap();
        assert_eq!(restored_rel, "CarpetaA/Apunte (2).md");
        assert_eq!(
            fs::read_to_string(vault.join("CarpetaA/Apunte.md")).unwrap(),
            "# Nuevo\n\nNo sobrescribir"
        );
        assert_eq!(
            fs::read_to_string(vault.join("CarpetaA/Apunte (2).md")).unwrap(),
            "# Original\n\nContenido original"
        );
        assert!(list_trash(vault).unwrap().is_empty());

        // Also verify restoring when parent folder is completely absent recreates it.
        let entry2 = move_to_trash(vault, TrashKind::Note, "CarpetaA/Apunte (2).md").unwrap();
        fs::remove_dir_all(&carpeta).unwrap();
        let restored_rel2 = restore_trash_entry(vault, &entry2.id).unwrap();
        assert_eq!(restored_rel2, "CarpetaA/Apunte (2).md");
        assert!(vault.join("CarpetaA/Apunte (2).md").is_file());
    }

    #[test]
    fn move_folder_agenda_purge_and_reject_traversal() {
        let vault_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        fs::create_dir_all(vault.join("Curso/Sub")).unwrap();
        fs::write(vault.join("Curso/Sub/Clase.md"), "# Clase\n").unwrap();
        fs::create_dir_all(vault.join(".flownotes/agenda")).unwrap();
        fs::write(
            vault.join(".flownotes/agenda/ag_1.json"),
            r#"{"id":"ag_1","title":"Entrega 1"}"#,
        )
        .unwrap();

        // Reject traversal and .flownotes access for Note/Folder.
        assert!(move_to_trash(vault, TrashKind::Note, "../fuera.md").is_err());
        assert!(move_to_trash(vault, TrashKind::Folder, ".flownotes").is_err());
        assert!(restore_trash_entry(vault, "../escape").is_err());
        assert!(purge_trash_entry(vault, "../escape").is_err());

        // Move and restore folder with collision avoidance.
        let folder_entry = move_to_trash(vault, TrashKind::Folder, "Curso").unwrap();
        assert_eq!(folder_entry.kind, TrashKind::Folder);
        assert!(!vault.join("Curso").exists());
        fs::create_dir_all(vault.join("Curso")).unwrap();
        let restored_folder = restore_trash_entry(vault, &folder_entry.id).unwrap();
        assert_eq!(restored_folder, "Curso (2)");
        assert!(vault.join("Curso (2)/Sub/Clase.md").is_file());

        // Move and purge agenda item by ID.
        let ag_entry = move_to_trash(vault, TrashKind::AgendaItem, "ag_1").unwrap();
        assert_eq!(ag_entry.name, "Entrega 1");
        assert!(!vault.join(".flownotes/agenda/ag_1.json").exists());
        purge_trash_entry(vault, &ag_entry.id).unwrap();
        assert!(list_trash(vault).unwrap().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_escape_outside_vault() {
        let vault_dir = TempDir::new().unwrap();
        let outside_dir = TempDir::new().unwrap();
        let outside_file = outside_dir.path().join("secreto.md");
        fs::write(&outside_file, "# Secreto").unwrap();

        let link_path = vault_dir.path().join("link.md");
        std::os::unix::fs::symlink(&outside_file, &link_path).unwrap();

        assert!(move_to_trash(vault_dir.path(), TrashKind::Note, "link.md").is_err());
        assert!(outside_file.exists());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinked_flownotes_or_trash_dir_escaping_vault() {
        let vault_dir = TempDir::new().unwrap();
        let outside_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        fs::write(vault.join("Nota.md"), "# Nota").unwrap();
        let outside_entry = outside_dir.path().join("trash-1");
        fs::create_dir_all(&outside_entry).unwrap();

        std::os::unix::fs::symlink(outside_dir.path(), vault.join(".flownotes")).unwrap();
        assert!(move_to_trash(vault, TrashKind::Note, "Nota.md").is_err());
        assert!(list_trash(vault).is_err());
        assert!(purge_trash_entry(vault, "trash-1").is_err());
        assert!(outside_entry.exists());

        fs::remove_file(vault.join(".flownotes")).unwrap();
        fs::create_dir_all(vault.join(".flownotes")).unwrap();
        std::os::unix::fs::symlink(outside_dir.path(), vault.join(".flownotes/trash")).unwrap();
        assert!(move_to_trash(vault, TrashKind::Note, "Nota.md").is_err());
        assert!(list_trash(vault).is_err());
        assert!(purge_trash_entry(vault, "trash-1").is_err());
        assert!(outside_entry.exists());
        assert!(vault.join("Nota.md").exists());
    }

    #[test]
    fn trash_restore_calendar_item_falls_back_to_default_and_regenerates_uid_on_collision() {
        let vault_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        let cfg = crate::calendar_store::init_or_load_calendars(vault).unwrap();
        assert_eq!(cfg.calendars[0].id, "personal");

        let uid = "evt-recur@flownotes.local";
        let rel = format!(".flownotes/calendars/docencia/{uid}.ics");
        let abs = vault.join(&rel);
        fs::create_dir_all(abs.parent().unwrap()).unwrap();
        let ics = [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//FlowNotes//Calendar 1.0//ES",
            "CALSCALE:GREGORIAN",
            "BEGIN:VEVENT",
            "UID:evt-recur@flownotes.local",
            "DTSTAMP:20261220T120000Z",
            "DTSTART:20261222T150000Z",
            "DTEND:20261222T160000Z",
            "SUMMARY:Clase de Cálculo",
            "RRULE:FREQ=WEEKLY",
            "END:VEVENT",
            "BEGIN:VEVENT",
            "UID:evt-recur@flownotes.local",
            "RECURRENCE-ID:20261229T150000Z",
            "DTSTAMP:20261220T120000Z",
            "DTSTART:20261229T170000Z",
            "DTEND:20261229T180000Z",
            "SUMMARY:Clase reprogramada",
            "END:VEVENT",
            "END:VCALENDAR",
            "",
        ]
        .join("\r\n");
        fs::write(&abs, &ics).unwrap();

        // Case 0: original calendar still exists -> restored to original calendar keeping UID.
        let orig_entry = move_to_trash(vault, TrashKind::CalendarItem, &rel).unwrap();
        assert_eq!(orig_entry.kind, TrashKind::CalendarItem);
        assert_eq!(orig_entry.name, "Clase de Cálculo");
        assert!(!abs.exists());
        let restored_orig = restore_calendar_item(vault, &orig_entry, &HashSet::new()).unwrap();
        assert_eq!(restored_orig, format!(".flownotes/calendars/personal/{uid}.ics"));
        assert!(vault.join(&restored_orig).is_file());

        // Reject traversal and non-.ics paths for CalendarItem.
        assert!(move_to_trash(vault, TrashKind::CalendarItem, ".flownotes/calendars/calendars.json").is_err());
        assert!(move_to_trash(vault, TrashKind::CalendarItem, ".flownotes/calendars/docencia/../../escape.ics").is_err());

        let entry = move_to_trash(vault, TrashKind::CalendarItem, &restored_orig).unwrap();
        assert_eq!(entry.kind, TrashKind::CalendarItem);
        assert_eq!(entry.name, "Clase de Cálculo");
        assert!(!vault.join(&restored_orig).exists());

        // Remove original calendar "docencia" so restore must fall back to default "personal".
        let mut updated_cfg = cfg.clone();
        updated_cfg.calendars.retain(|c| c.id != "docencia");
        fs::write(
            vault.join(crate::calendar_store::CALENDARS_REL_PATH),
            serde_json::to_vec_pretty(&updated_cfg).unwrap(),
        )
        .unwrap();
        let _ = fs::remove_dir_all(vault.join(".flownotes/calendars/docencia"));

        // Case 1: no collision -> restored to default calendar preserving original UID.
        let restored_rel = restore_calendar_item(vault, &entry, &HashSet::new()).unwrap();
        assert_eq!(restored_rel, format!(".flownotes/calendars/personal/{uid}.ics"));
        let restored_res = crate::calendar_store::read_ics_resource(vault, &restored_rel).unwrap();
        assert_eq!(restored_res.uid, uid);

        // Case 2: UID collides with an existing active item -> fresh UID inside .ics and filename.
        let entry2 = move_to_trash(vault, TrashKind::CalendarItem, &restored_rel).unwrap();
        let conflicting_abs = vault.join(&restored_rel);
        fs::write(&conflicting_abs, &ics).unwrap();
        let mut existing_uids = HashSet::new();
        existing_uids.insert(uid.to_string());

        let restored_rel2 = restore_calendar_item(vault, &entry2, &existing_uids).unwrap();
        assert!(restored_rel2.starts_with(".flownotes/calendars/personal/"));
        assert_ne!(restored_rel2, restored_rel);
        assert!(!restored_rel2.contains(" (2)"));
        let restored_res2 = crate::calendar_store::read_ics_resource(vault, &restored_rel2).unwrap();
        assert_ne!(restored_res2.uid, uid);
        assert_eq!(restored_res2.master.uid, restored_res2.uid);
        assert_eq!(restored_res2.overrides[0].uid, restored_res2.uid);
        assert_eq!(
            restored_res2.master.imported_from_uid.as_deref(),
            Some(uid)
        );
        assert_eq!(
            restored_rel2,
            format!(
                ".flownotes/calendars/personal/{}.ics",
                crate::calendar_store::sanitize_uid_filename(&restored_res2.uid)
            )
        );
        // Existing conflicting file was never overwritten.
        assert_eq!(
            crate::calendar_store::read_ics_resource(vault, &restored_rel)
                .unwrap()
                .uid,
            uid
        );
    }
}
