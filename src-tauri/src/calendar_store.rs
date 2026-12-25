use crate::atomic_fs::write_atomic;
use crate::calendar_ics::{
    compute_desc_hash, parse_ics_bundle, parse_ics_resource, regenerate_resource_uid,
    serialize_ics_resource, ParsedCalendarResource, ParsedComponent,
};
use crate::calendar_models::{
    CalendarConfigState, CalendarDef, CreateCalendarInput, DeleteCalendarTarget, ImportIcsResult,
    UpdateCalendarInput, UpdateCalendarPreferencesInput, WeekStart,
};
use crate::error::AppError;
use crate::fs_ops::extract_wikilinks;
use crate::models::TrashKind;
use crate::trash::{self, validate_single_name, verify_within_dir};
use crate::watcher::EchoSuppressor;
use chrono_tz::Tz;
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;
use ulid::Ulid;

const FLOWNOTES_DIR: &str = ".flownotes";
const CALENDARS_SUBDIR: &str = "calendars";
const CALENDARS_DIR_REL: &str = ".flownotes/calendars";
const CALENDARS_FILE: &str = "calendars.json";
const MAX_UID_STEM_BYTES: usize = 180;
const INVALID_UID_CHARS: [char; 9] = ['/', '\\', ':', '*', '?', '"', '<', '>', '|'];

pub const CALENDARS_REL_PATH: &str = ".flownotes/calendars/calendars.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownTaskMarker {
    pub line_index: usize,
    pub checked: bool,
    pub text: String,
    pub uid: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownCalendarMarkers {
    pub tasks: Vec<MarkdownTaskMarker>,
    pub event_embeds: Vec<String>,
}

fn sha256_short_hex(input: &str, hex_len: usize) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex.truncate(hex_len);
    hex
}

fn is_tmp_name(name: &str) -> bool {
    name.contains(".tmp.")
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

fn validate_calendar_id(calendar_id: &str) -> Result<String, AppError> {
    let clean = validate_single_name(calendar_id, "ID de calendario")?;
    if clean.eq_ignore_ascii_case(CALENDARS_FILE)
        || is_tmp_name(&clean)
        || clean.chars().any(|c| INVALID_UID_CHARS.contains(&c) || c.is_control())
    {
        return Err(AppError::InvalidInput(format!(
            "ID de calendario inválido: {calendar_id}"
        )));
    }
    Ok(clean)
}

fn verify_calendars_root_within_vault(vault_path: &Path) -> Result<PathBuf, AppError> {
    let flownotes_dir = vault_path.join(FLOWNOTES_DIR);
    let calendars_root = flownotes_dir.join(CALENDARS_SUBDIR);
    verify_within_dir(
        vault_path,
        &flownotes_dir,
        "El directorio de calendarios escapa del Vault",
    )?;
    verify_within_dir(
        vault_path,
        &calendars_root,
        "El directorio de calendarios escapa del Vault",
    )?;
    Ok(calendars_root)
}

fn verify_calendar_dir_within_vault(
    vault_path: &Path,
    cal_id: &str,
) -> Result<PathBuf, AppError> {
    let calendars_root = verify_calendars_root_within_vault(vault_path)?;
    let cal_dir = calendars_root.join(cal_id);
    verify_within_dir(
        vault_path,
        &cal_dir,
        "El directorio de calendario escapa del Vault",
    )?;
    verify_within_dir(
        &calendars_root,
        &cal_dir,
        "El directorio de calendario escapa de .flownotes/calendars",
    )?;
    Ok(cal_dir)
}

fn verify_calendar_file_within_vault(
    vault_path: &Path,
    cal_id: &str,
    filename: &str,
) -> Result<PathBuf, AppError> {
    let cal_dir = verify_calendar_dir_within_vault(vault_path, cal_id)?;
    let file_path = cal_dir.join(filename);
    verify_within_dir(
        vault_path,
        &file_path,
        "El archivo de calendario escapa del Vault",
    )?;
    verify_within_dir(
        &cal_dir,
        &file_path,
        "El archivo de calendario escapa del directorio del calendario",
    )?;
    Ok(file_path)
}

fn resolve_ics_rel_path(vault_path: &Path, rel_path: &str) -> Result<(String, String, PathBuf), AppError> {
    if rel_path.contains('\0') {
        return Err(AppError::InvalidInput(format!("Ruta .ics inválida: {rel_path}")));
    }
    let raw_path = Path::new(rel_path);
    if raw_path.is_absolute()
        || rel_path.starts_with('/')
        || rel_path.starts_with('\\')
        || raw_path
            .components()
            .any(|c| matches!(c, Component::Prefix(_) | Component::RootDir | Component::ParentDir))
    {
        return Err(AppError::InvalidInput(format!("Ruta .ics inválida: {rel_path}")));
    }

    let mut parts: Vec<&str> = Vec::new();
    for seg in rel_path.split(['/', '\\']) {
        match seg {
            "" | "." => continue,
            ".." => return Err(AppError::InvalidInput(format!("Ruta .ics inválida: {rel_path}"))),
            other if parts.is_empty() && is_windows_drive_prefix(other) => {
                return Err(AppError::InvalidInput(format!("Ruta .ics inválida: {rel_path}")));
            }
            other => parts.push(other),
        }
    }

    if parts.len() != 4
        || !parts[0].eq_ignore_ascii_case(FLOWNOTES_DIR)
        || !parts[1].eq_ignore_ascii_case(CALENDARS_SUBDIR)
    {
        return Err(AppError::InvalidInput(format!(
            "Ruta de recurso .ics inválida: {rel_path}"
        )));
    }

    let cal_id = validate_calendar_id(parts[2])?;
    let filename = validate_single_name(parts[3], "Nombre de archivo .ics")?;
    if !is_ics_name(&filename) {
        return Err(AppError::InvalidInput(format!(
            "El archivo no es un recurso .ics válido: {filename}"
        )));
    }

    let abs_path = verify_calendar_file_within_vault(vault_path, &cal_id, &filename)?;
    let norm = format!("{CALENDARS_DIR_REL}/{cal_id}/{filename}");
    Ok((norm, cal_id, abs_path))
}

fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// Converts an arbitrary RFC 5545 `UID` into a single, traversal-safe filename stem.
/// Replaces `/ \ : * ? " < > |` and control characters with `_`, neutralizes `..` and
/// leading/trailing dots/spaces, and appends a short SHA-256 suffix whenever the UID
/// required sanitization so distinct raw UIDs cannot collide on disk.
pub fn sanitize_uid_filename(uid: &str) -> String {
    let trimmed = uid.trim();
    let mut modified = trimmed.len() != uid.len();

    let mut cleaned = String::with_capacity(trimmed.len());
    for ch in trimmed.chars() {
        if INVALID_UID_CHARS.contains(&ch) || ch.is_control() {
            cleaned.push('_');
            modified = true;
        } else {
            cleaned.push(ch);
        }
    }

    while cleaned.contains("..") {
        cleaned = cleaned.replace("..", "__");
        modified = true;
    }

    if cleaned.starts_with('.') {
        let mut chars: Vec<char> = cleaned.chars().collect();
        for ch in &mut chars {
            if *ch == '.' {
                *ch = '_';
            } else {
                break;
            }
        }
        cleaned = chars.into_iter().collect();
        modified = true;
    }

    let trimmed_end = cleaned.trim_end_matches(|c: char| c.is_whitespace() || c == '.');
    if trimmed_end.len() != cleaned.len() {
        cleaned = trimmed_end.to_string();
        modified = true;
    }

    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        cleaned = "uid".to_string();
        modified = true;
    }

    if cleaned.len() > MAX_UID_STEM_BYTES {
        cleaned = truncate_utf8_bytes(&cleaned, MAX_UID_STEM_BYTES).to_string();
        modified = true;
    }

    if modified {
        let suffix = sha256_short_hex(uid, 8);
        format!("{cleaned}-{suffix}")
    } else {
        cleaned
    }
}

fn detect_system_timezone() -> String {
    iana_time_zone::get_timezone()
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|tz| !tz.is_empty() && tz.parse::<Tz>().is_ok())
        .unwrap_or_else(|| "UTC".to_string())
}

fn validate_iana_timezone(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.parse::<Tz>().is_err() {
        return Err(AppError::InvalidInput(format!(
            "Zona horaria IANA inválida: {raw}"
        )));
    }
    Ok(trimmed.to_string())
}

fn default_calendar_config() -> CalendarConfigState {
    CalendarConfigState {
        version: 1,
        default_timezone: detect_system_timezone(),
        display_timezone: None,
        week_starts_on: WeekStart::Monday,
        calendars: vec![CalendarDef {
            id: "personal".to_string(),
            name: "Personal".to_string(),
            color: "green".to_string(),
            visible: true,
            is_default: true,
            description: String::new(),
            sort_order: 0,
            caldav: None,
        }],
    }
}

fn write_calendar_config_internal(
    vault_path: &Path,
    cfg: &CalendarConfigState,
    suppressor: Option<&EchoSuppressor>,
) -> Result<(), AppError> {
    let calendars_root = verify_calendars_root_within_vault(vault_path)?;
    let config_abs = calendars_root.join(CALENDARS_FILE);
    verify_within_dir(
        vault_path,
        &config_abs,
        "El archivo calendars.json escapa del Vault",
    )?;
    let bytes = serde_json::to_vec_pretty(cfg)?;
    if let Some(sup) = suppressor {
        sup.mark_internal_write(CALENDARS_REL_PATH);
    }
    write_atomic(&config_abs, &bytes)?;
    Ok(())
}

/// Loads `.flownotes/calendars/calendars.json`, or seeds the default catalog
/// (`Personal`, `Docencia`, `Estudio`) with the OS IANA timezone if absent.
pub fn init_or_load_calendars(vault_path: &Path) -> Result<CalendarConfigState, AppError> {
    let calendars_root = verify_calendars_root_within_vault(vault_path)?;
    let config_abs = calendars_root.join(CALENDARS_FILE);
    verify_within_dir(
        vault_path,
        &config_abs,
        "El archivo calendars.json escapa del Vault",
    )?;

    if config_abs.is_file() {
        let bytes = fs::read(&config_abs)?;
        let cfg: CalendarConfigState = serde_json::from_slice(&bytes)?;
        return Ok(cfg);
    }

    let cfg = default_calendar_config();
    for cal in &cfg.calendars {
        let cal_dir = verify_calendar_dir_within_vault(vault_path, &cal.id)?;
        fs::create_dir_all(&cal_dir)?;
    }
    write_calendar_config_internal(vault_path, &cfg, None)?;
    Ok(cfg)
}

/// Persists `calendars.json` atomically after marking its Vault-relative path in `suppressor`.
pub fn save_calendar_config(
    vault_path: &Path,
    cfg: &CalendarConfigState,
    suppressor: &EchoSuppressor,
) -> Result<(), AppError> {
    write_calendar_config_internal(vault_path, cfg, Some(suppressor))
}

/// Updates calendar timezone / week-start preferences and persists `calendars.json` atomically.
pub fn update_calendar_preferences(
    vault_path: &Path,
    input: &UpdateCalendarPreferencesInput,
    suppressor: &EchoSuppressor,
) -> Result<CalendarConfigState, AppError> {
    let mut cfg = init_or_load_calendars(vault_path)?;

    if let Some(ref raw_tz) = input.default_timezone {
        cfg.default_timezone = validate_iana_timezone(raw_tz)?;
    }
    if let Some(ref display_opt) = input.display_timezone {
        cfg.display_timezone = match display_opt {
            None => None,
            Some(raw_tz) if raw_tz.trim().is_empty() => None,
            Some(raw_tz) => Some(validate_iana_timezone(raw_tz)?),
        };
    }
    if let Some(week_start) = input.week_starts_on {
        cfg.week_starts_on = week_start;
    }

    save_calendar_config(vault_path, &cfg, suppressor)?;
    Ok(cfg)
}

fn slugify_calendar_id(name: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = true;
    for ch in name.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash {
            slug.push('-');
            prev_dash = true;
        }
    }
    let slug = slug.trim_matches('-');
    if slug.is_empty() || slug.eq_ignore_ascii_case(CALENDARS_FILE) {
        "calendario".to_string()
    } else {
        slug.to_string()
    }
}

fn unique_calendar_id(existing: &[CalendarDef], name: &str) -> String {
    let base = slugify_calendar_id(name);
    let ids: HashSet<&str> = existing.iter().map(|c| c.id.as_str()).collect();
    if !ids.contains(base.as_str()) {
        return base;
    }
    let mut n = 2usize;
    loop {
        let candidate = format!("{base}-{n}");
        if !ids.contains(candidate.as_str()) {
            return candidate;
        }
        n += 1;
    }
}

/// Creates a new calendar in `calendars.json` and ensures its directory exists.
pub fn create_calendar(
    vault_path: &Path,
    input: &CreateCalendarInput,
    suppressor: &EchoSuppressor,
) -> Result<CalendarDef, AppError> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::InvalidInput(
            "El nombre del calendario no puede estar vacío".to_string(),
        ));
    }
    let color = input.color.trim();
    if color.is_empty() {
        return Err(AppError::InvalidInput(
            "El color del calendario no puede estar vacío".to_string(),
        ));
    }

    let mut cfg = init_or_load_calendars(vault_path)?;
    let id = unique_calendar_id(&cfg.calendars, name);
    let id = validate_calendar_id(&id)?;
    let sort_order = cfg
        .calendars
        .iter()
        .map(|c| c.sort_order)
        .max()
        .map(|m| m + 1)
        .unwrap_or(0);

    let cal = CalendarDef {
        id: id.clone(),
        name: name.to_string(),
        color: color.to_string(),
        visible: true,
        is_default: cfg.calendars.is_empty(),
        description: input.description.clone().unwrap_or_default(),
        sort_order,
        caldav: None,
    };

    let cal_dir = verify_calendar_dir_within_vault(vault_path, &id)?;
    fs::create_dir_all(&cal_dir)?;

    cfg.calendars.push(cal.clone());
    save_calendar_config(vault_path, &cfg, suppressor)?;
    Ok(cal)
}

/// Updates an existing calendar's metadata and default flag in `calendars.json`.
pub fn update_calendar(
    vault_path: &Path,
    input: &UpdateCalendarInput,
    suppressor: &EchoSuppressor,
) -> Result<CalendarDef, AppError> {
    let mut cfg = init_or_load_calendars(vault_path)?;
    let Some(pos) = cfg.calendars.iter().position(|c| c.id == input.id) else {
        return Err(AppError::NotFound(format!(
            "Calendario no encontrado: {}",
            input.id
        )));
    };

    if let Some(ref raw_name) = input.name {
        let name = raw_name.trim();
        if name.is_empty() {
            return Err(AppError::InvalidInput(
                "El nombre del calendario no puede estar vacío".to_string(),
            ));
        }
        cfg.calendars[pos].name = name.to_string();
    }
    if let Some(ref raw_color) = input.color {
        let color = raw_color.trim();
        if color.is_empty() {
            return Err(AppError::InvalidInput(
                "El color del calendario no puede estar vacío".to_string(),
            ));
        }
        cfg.calendars[pos].color = color.to_string();
    }
    if let Some(visible) = input.visible {
        cfg.calendars[pos].visible = visible;
    }
    if let Some(ref desc) = input.description {
        cfg.calendars[pos].description = desc.clone();
    }
    if let Some(sort_order) = input.sort_order {
        cfg.calendars[pos].sort_order = sort_order;
    }
    if let Some(is_default) = input.is_default {
        if is_default {
            for (idx, cal) in cfg.calendars.iter_mut().enumerate() {
                cal.is_default = idx == pos;
            }
        } else if cfg.calendars[pos].is_default
            && !cfg.calendars.iter().enumerate().any(|(i, c)| i != pos && c.is_default)
        {
            return Err(AppError::InvalidInput(
                "Debe existir siempre un calendario por defecto".to_string(),
            ));
        } else {
            cfg.calendars[pos].is_default = false;
        }
    }

    let updated = cfg.calendars[pos].clone();
    save_calendar_config(vault_path, &cfg, suppressor)?;
    Ok(updated)
}

fn collect_calendar_ics_filenames(vault_path: &Path, cal_id: &str) -> Result<Vec<String>, AppError> {
    let cal_dir = verify_calendar_dir_within_vault(vault_path, cal_id)?;
    if !cal_dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut names = Vec::new();
    for entry in fs::read_dir(&cal_dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !is_ics_name(&name) {
            continue;
        }
        let abs = verify_calendar_file_within_vault(vault_path, cal_id, &name)?;
        if abs.is_file() {
            names.push(name);
        }
    }
    names.sort();
    Ok(names)
}

/// Deletes a calendar, rejecting deletion of the last remaining calendar.
/// Moves all `.ics` resources either to another calendar (`MoveTo`) or to Trash (`Trash`).
pub fn delete_calendar(
    vault_path: &Path,
    calendar_id: &str,
    target: DeleteCalendarTarget,
    suppressor: &EchoSuppressor,
) -> Result<CalendarConfigState, AppError> {
    let clean_id = validate_calendar_id(calendar_id)?;
    let mut cfg = init_or_load_calendars(vault_path)?;
    let Some(pos) = cfg.calendars.iter().position(|c| c.id == clean_id) else {
        return Err(AppError::NotFound(format!(
            "Calendario no encontrado: {calendar_id}"
        )));
    };
    if cfg.calendars.len() <= 1 {
        return Err(AppError::InvalidInput(
            "No se puede eliminar el último calendario".to_string(),
        ));
    }

    let files = collect_calendar_ics_filenames(vault_path, &clean_id)?;
    let promoted_target_id = match target {
        DeleteCalendarTarget::MoveTo {
            calendar_id: target_id,
        } => {
            let clean_target = validate_calendar_id(&target_id)?;
            if clean_target == clean_id {
                return Err(AppError::InvalidInput(
                    "El calendario destino no puede ser el mismo que se elimina".to_string(),
                ));
            }
            if !cfg.calendars.iter().any(|c| c.id == clean_target) {
                return Err(AppError::NotFound(format!(
                    "Calendario destino no encontrado: {target_id}"
                )));
            }
            let target_dir = verify_calendar_dir_within_vault(vault_path, &clean_target)?;
            fs::create_dir_all(&target_dir)?;

            let mut planned_moves = Vec::with_capacity(files.len());
            for name in files {
                let old_rel = format!("{CALENDARS_DIR_REL}/{clean_id}/{name}");
                let new_rel = format!("{CALENDARS_DIR_REL}/{clean_target}/{name}");
                let src_abs = verify_calendar_file_within_vault(vault_path, &clean_id, &name)?;
                let dst_abs = verify_calendar_file_within_vault(vault_path, &clean_target, &name)?;
                if dst_abs.exists() {
                    return Err(AppError::InvalidInput(format!(
                        "Conflicto de archivo al mover {old_rel} a {new_rel}"
                    )));
                }
                planned_moves.push((old_rel, new_rel, src_abs, dst_abs));
            }
            for (old_rel, new_rel, src_abs, dst_abs) in planned_moves {
                suppressor.mark_internal_write(&old_rel);
                suppressor.mark_internal_write(&new_rel);
                fs::rename(&src_abs, &dst_abs)?;
            }
            Some(clean_target)
        }
        DeleteCalendarTarget::Trash => {
            for name in files {
                let rel = format!("{CALENDARS_DIR_REL}/{clean_id}/{name}");
                let mut mark = |r: &str| suppressor.mark_internal_write(r);
                trash::move_to_trash_with_hook(vault_path, TrashKind::CalendarItem, &rel, &mut mark)?;
            }
            None
        }
    };

    let cal_dir = verify_calendar_dir_within_vault(vault_path, &clean_id)?;
    if cal_dir.is_dir() {
        let _ = fs::remove_dir(&cal_dir);
    }

    let removed_was_default = cfg.calendars.remove(pos).is_default;
    if removed_was_default || !cfg.calendars.iter().any(|c| c.is_default) {
        if let Some(target_id) = promoted_target_id {
            if let Some(target_cal) = cfg.calendars.iter_mut().find(|c| c.id == target_id) {
                target_cal.is_default = true;
            } else if let Some(first) = cfg.calendars.first_mut() {
                first.is_default = true;
            }
        } else if let Some(first) = cfg.calendars.first_mut() {
            first.is_default = true;
        }
    }

    save_calendar_config(vault_path, &cfg, suppressor)?;
    Ok(cfg)
}

fn write_ics_at_rel_path(
    vault_path: &Path,
    rel_path: &str,
    resource: &ParsedCalendarResource,
    suppressor: &EchoSuppressor,
) -> Result<String, AppError> {
    let (norm_rel, _cal_id, abs_path) = resolve_ics_rel_path(vault_path, rel_path)?;
    let ics_text = serialize_ics_resource(resource)?;
    suppressor.mark_internal_write(&norm_rel);
    write_atomic(&abs_path, ics_text.as_bytes())?;
    Ok(norm_rel)
}

/// Atomically writes a single-UID `.ics` resource into `.flownotes/calendars/<calendar_id>/<safe-uid>.ics`,
/// marking the Vault-relative path in `suppressor` before writing. Returns the Vault-relative path.
pub fn write_ics_resource(
    vault_path: &Path,
    calendar_id: &str,
    resource: &ParsedCalendarResource,
    suppressor: &EchoSuppressor,
) -> Result<String, AppError> {
    let clean_cal_id = validate_calendar_id(calendar_id)?;
    if resource.uid.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "El recurso .ics no tiene un UID válido".to_string(),
        ));
    }
    let safe_stem = sanitize_uid_filename(&resource.uid);
    let filename = format!("{safe_stem}.ics");
    let rel_path = format!("{CALENDARS_DIR_REL}/{clean_cal_id}/{filename}");
    write_ics_at_rel_path(vault_path, &rel_path, resource, suppressor)
}

/// Reads and parses a single-UID `.ics` resource from a validated Vault-relative path under `.flownotes/calendars/`.
pub fn read_ics_resource(
    vault_path: &Path,
    rel_path: &str,
) -> Result<ParsedCalendarResource, AppError> {
    let (norm_rel, _cal_id, abs_path) = resolve_ics_rel_path(vault_path, rel_path)?;
    if !abs_path.is_file() {
        return Err(AppError::NotFound(norm_rel));
    }
    let raw = fs::read_to_string(&abs_path)?;
    parse_ics_resource(&raw)
}

fn generate_unique_uid(taken_uids: &mut HashSet<String>) -> String {
    loop {
        let candidate = format!("{}@flownotes.local", Ulid::new());
        if taken_uids.insert(candidate.clone()) {
            return candidate;
        }
    }
}

fn remap_related_to_in_component(comp: &mut ParsedComponent, uid_remap: &HashMap<String, String>) {
    if let Some(ref parent_uid) = comp.related_to_uid {
        if let Some(mapped) = uid_remap.get(parent_uid.trim()) {
            comp.related_to_uid = Some(mapped.clone());
        }
    }
    for prop in &mut comp.extra_props {
        if prop.name.eq_ignore_ascii_case("RELATED-TO") {
            if let Some(mapped) = uid_remap.get(prop.value.trim()) {
                prop.value = mapped.clone();
            }
        }
    }
}

fn merge_preserving_flownotes(incoming: &mut ParsedComponent, existing: &ParsedComponent) {
    let incoming_had_body_md = incoming.desc_hash.is_some()
        || incoming.desc_conflict
        || incoming.body_md != incoming.description;

    if !incoming_had_body_md {
        if let Some(ref stored_hash) = existing.desc_hash {
            let incoming_hash = compute_desc_hash(&incoming.description);
            if incoming_hash.eq_ignore_ascii_case(stored_hash) {
                incoming.body_md = existing.body_md.clone();
                incoming.desc_hash = existing.desc_hash.clone();
                incoming.desc_conflict = false;
            } else {
                // External DESCRIPTION diverged from stored hash: adopt incoming DESCRIPTION.
                incoming.body_md = incoming.description.clone();
                incoming.desc_hash = None;
                incoming.desc_conflict = true;
            }
        } else if !existing.body_md.is_empty() && existing.body_md != existing.description {
            if incoming.description.trim().is_empty() {
                incoming.body_md = existing.body_md.clone();
                incoming.desc_conflict = false;
            } else {
                incoming.body_md = incoming.description.clone();
                incoming.desc_conflict = true;
            }
        }
    }

    if incoming.color_override.is_none() {
        incoming.color_override = existing.color_override.clone();
    }
    if incoming.source_note_id.is_none() {
        incoming.source_note_id = existing.source_note_id.clone();
    }
    if incoming.note_ids.is_empty() {
        incoming.note_ids = existing.note_ids.clone();
    }
    if incoming.imported_from_uid.is_none() {
        incoming.imported_from_uid = existing.imported_from_uid.clone();
    }

    let present_extra_names: HashSet<String> = incoming
        .extra_props
        .iter()
        .map(|p| p.name.to_ascii_uppercase())
        .collect();
    for prop in &existing.extra_props {
        let upper = prop.name.to_ascii_uppercase();
        if upper.starts_with("X-FLOWNOTES-") && !present_extra_names.contains(&upper) {
            incoming.extra_props.push(prop.clone());
        }
    }
}

enum ImportAction {
    New,
    UpdateSame(String),
    ClonedCrossCalendar,
}

/// Imports an `.ics` bundle (single or multi-component) into `calendar_id`.
/// - Existing `UID` in the same calendar: updates in-place preserving absent `X-FLOWNOTES-*`
///   fields while honoring the `X-FLOWNOTES-DESC-HASH` conflict rule.
/// - Existing `UID` in another calendar: clones with a fresh `UID`, records the original in
///   `X-FLOWNOTES-IMPORTED-FROM-UID`, and remaps batch-internal `RELATED-TO` references.
/// Returns `(ImportIcsResult, Vec<(final_uid, ics_rel_path)>)`.
pub fn import_ics_into_calendar(
    vault_path: &Path,
    calendar_id: &str,
    ics_content: &str,
    existing_owners: &HashMap<String, (String, String)>,
    suppressor: &EchoSuppressor,
) -> Result<(ImportIcsResult, Vec<(String, String)>), AppError> {
    let clean_cal_id = validate_calendar_id(calendar_id)?;
    let parsed_resources = parse_ics_bundle(ics_content)?;

    let mut taken_uids: HashSet<String> = existing_owners.keys().cloned().collect();
    let mut uid_remap: HashMap<String, String> = HashMap::new();
    let mut planned: Vec<(ParsedCalendarResource, ImportAction)> =
        Vec::with_capacity(parsed_resources.len());

    // Pass 1: assign final UIDs and build batch-internal UID remap table.
    for resource in parsed_resources {
        match existing_owners.get(&resource.uid) {
            Some((owner_cal_id, existing_rel)) if owner_cal_id == &clean_cal_id => {
                planned.push((resource, ImportAction::UpdateSame(existing_rel.clone())));
            }
            Some(_) => {
                let original_uid = resource.uid.clone();
                let new_uid = generate_unique_uid(&mut taken_uids);
                let cloned = regenerate_resource_uid(&resource, &new_uid);
                uid_remap.insert(original_uid, new_uid);
                planned.push((cloned, ImportAction::ClonedCrossCalendar));
            }
            None => {
                taken_uids.insert(resource.uid.clone());
                planned.push((resource, ImportAction::New));
            }
        }
    }

    let mut result = ImportIcsResult::default();
    let mut written: Vec<(String, String)> = Vec::new();

    // Pass 2: remap RELATED-TO links, merge same-calendar extensions, and write atomically.
    for (mut resource, action) in planned {
        remap_related_to_in_component(&mut resource.master, &uid_remap);
        for ov in &mut resource.overrides {
            remap_related_to_in_component(ov, &uid_remap);
        }

        let write_outcome = match action {
            ImportAction::UpdateSame(existing_rel) => {
                if let Ok(existing) = read_ics_resource(vault_path, &existing_rel) {
                    merge_preserving_flownotes(&mut resource.master, &existing.master);
                    for ov in &mut resource.overrides {
                        if let Some(ref rec_id) = ov.recurrence_id {
                            let target_key = rec_id.to_canonical_key();
                            if let Some(existing_ov) = existing.overrides.iter().find(|eov| {
                                eov.recurrence_id
                                    .as_ref()
                                    .map(|r| r.to_canonical_key() == target_key)
                                    .unwrap_or(false)
                            }) {
                                merge_preserving_flownotes(ov, existing_ov);
                            }
                        }
                    }
                }
                write_ics_at_rel_path(vault_path, &existing_rel, &resource, suppressor)
                    .map(|rel| (rel, true))
            }
            ImportAction::New | ImportAction::ClonedCrossCalendar => {
                write_ics_resource(vault_path, &clean_cal_id, &resource, suppressor)
                    .map(|rel| (rel, false))
            }
        };

        match write_outcome {
            Ok((rel_path, was_update)) => {
                if was_update {
                    result.updated += 1;
                } else {
                    result.imported += 1;
                }
                written.push((resource.uid, rel_path));
            }
            Err(err) => {
                result.skipped += 1;
                result.errors.push(format!("{}: {err}", resource.uid));
            }
        }
    }

    Ok((result, written))
}

fn parse_fence_opener(line: &str) -> Option<(u8, usize)> {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() && i < 3 && bytes[i] == b' ' {
        i += 1;
    }
    let ch = *bytes.get(i)?;
    if ch != b'`' && ch != b'~' {
        return None;
    }
    let start = i;
    while i < bytes.len() && bytes[i] == ch {
        i += 1;
    }
    let len = i - start;
    if len < 3 {
        return None;
    }
    if ch == b'`' && bytes[i..].contains(&b'`') {
        return None;
    }
    Some((ch, len))
}

fn is_fence_closer(line: &str, fence_ch: u8, min_len: usize) -> bool {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() && i < 3 && bytes[i] == b' ' {
        i += 1;
    }
    let start = i;
    while i < bytes.len() && bytes[i] == fence_ch {
        i += 1;
    }
    if i - start < min_len {
        return false;
    }
    bytes[i..]
        .iter()
        .all(|b| matches!(*b, b' ' | b'\t' | b'\r'))
}

pub fn count_markdown_subtasks(body: &str) -> (u32, u32) {
    let mut fence = None;
    let (mut total, mut completed) = (0, 0);
    for line in body.lines() {
        if let Some((ch, len)) = fence {
            if is_fence_closer(line, ch, len) {
                fence = None;
            }
            continue;
        }
        fence = parse_fence_opener(line);
        if fence.is_some() {
            continue;
        }
        let trimmed = line.trim_start();
        let Some(rest) = trimmed.strip_prefix(['-', '*', '+']) else {
            continue;
        };
        if !rest.starts_with(char::is_whitespace) {
            continue;
        }
        let text = rest.trim_start();
        let Some((marker, tail)) = text.split_at_checked(3) else {
            continue;
        };
        if !tail.is_empty() && !tail.starts_with(char::is_whitespace) {
            continue;
        }
        match marker {
            "[x]" | "[X]" => {
                total += 1;
                completed += 1;
            }
            "[ ]" => total += 1,
            _ => {}
        }
    }
    (total, completed)
}

fn task_marker_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^(\s*[-*+]\s+\[)([ xX])(\]\s+)(.*?)\s*<!--\s*fn-cal:(.+?)\s*-->\s*$")
            .expect("valid fn-cal regex")
    })
}

fn event_embed_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^\s*<!--\s*fn-event:(.+?)\s*-->\s*$").expect("valid fn-event regex")
    })
}

/// Scans a Markdown body (ignoring fenced code blocks) for `<!-- fn-cal:<uid> -->`
/// checklist task markers and standalone `<!-- fn-event:<uid> -->` event embed markers.
pub fn scan_markdown_calendar_markers(body: &str) -> MarkdownCalendarMarkers {
    let task_re = task_marker_regex();
    let event_re = event_embed_regex();
    let mut tasks = Vec::new();
    let mut event_embeds = Vec::new();
    let mut seen_events: HashSet<String> = HashSet::new();
    let mut fence: Option<(u8, usize)> = None;

    for (line_index, raw_line) in body.split('\n').enumerate() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if let Some((fch, flen)) = fence {
            if is_fence_closer(line, fch, flen) {
                fence = None;
            }
            continue;
        }
        if let Some(opener) = parse_fence_opener(line) {
            fence = Some(opener);
            continue;
        }

        if let Some(caps) = task_re.captures(line) {
            let uid = caps[5].trim();
            if !uid.is_empty() && !uid.contains("-->") {
                let checked = matches!(&caps[2], "x" | "X");
                tasks.push(MarkdownTaskMarker {
                    line_index,
                    checked,
                    text: caps[4].trim().to_string(),
                    uid: uid.to_string(),
                });
                continue;
            }
        }

        if let Some(caps) = event_re.captures(line) {
            let uid = caps[1].trim();
            if !uid.is_empty() && !uid.contains("-->") && seen_events.insert(uid.to_string()) {
                event_embeds.push(uid.to_string());
            }
        }
    }

    MarkdownCalendarMarkers {
        tasks,
        event_embeds,
    }
}

/// Surgically updates the single checklist line matching `<!-- fn-cal:<uid> -->` outside
/// fenced code blocks, preserving all other lines and original line endings verbatim.
/// Returns `None` if no matching line exists or the resulting line is unchanged.
pub fn patch_markdown_task_line(
    body: &str,
    uid: &str,
    new_uid: Option<&str>,
    new_summary: Option<&str>,
    new_checked: Option<bool>,
) -> Option<String> {
    let target_match = uid.trim();
    if target_match.is_empty() {
        return None;
    }

    let task_re = task_marker_regex();
    let mut fence: Option<(u8, usize)> = None;
    let mut out = String::with_capacity(body.len());
    let mut matched = false;
    let mut changed = false;

    for chunk in body.split_inclusive('\n') {
        let (line, ending) = if let Some(stripped) = chunk.strip_suffix("\r\n") {
            (stripped, "\r\n")
        } else if let Some(stripped) = chunk.strip_suffix('\n') {
            (stripped, "\n")
        } else {
            (chunk, "")
        };

        if !matched {
            if let Some((fch, flen)) = fence {
                if is_fence_closer(line, fch, flen) {
                    fence = None;
                }
                out.push_str(chunk);
                continue;
            }
            if let Some(opener) = parse_fence_opener(line) {
                fence = Some(opener);
                out.push_str(chunk);
                continue;
            }

            if let Some(caps) = task_re.captures(line) {
                let line_uid = caps[5].trim();
                if line_uid == target_match {
                    matched = true;
                    let mark = match new_checked {
                        Some(true) => "x",
                        Some(false) => " ",
                        None => &caps[2],
                    };
                    let summary = match new_summary {
                        Some(s) => s
                            .replace("\r\n", " ")
                            .replace(['\r', '\n'], " ")
                            .trim()
                            .to_string(),
                        None => caps[4].trim().to_string(),
                    };
                    let next_uid = new_uid
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(line_uid);
                    let rebuilt = if summary.is_empty() {
                        format!(
                            "{}{}{}{}<!-- fn-cal:{} -->{}",
                            &caps[1], mark, &caps[3], "", next_uid, ending
                        )
                    } else {
                        format!(
                            "{}{}{}{} <!-- fn-cal:{} -->{}",
                            &caps[1], mark, &caps[3], summary, next_uid, ending
                        )
                    };
                    if rebuilt != chunk {
                        changed = true;
                    }
                    out.push_str(&rebuilt);
                    continue;
                }
            }
        }

        out.push_str(chunk);
    }

    if changed {
        Some(out)
    } else {
        None
    }
}

/// Extracts unique `[[WikiLink]]` target note paths/names from a Markdown body
/// (ignoring YAML frontmatter, fenced code blocks, inline code, and `#heading` fragments).
pub fn extract_wikilinks_from_body(body: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut targets = Vec::new();
    for (raw_target, _alias) in extract_wikilinks(body) {
        let base = raw_target
            .split_once('#')
            .map(|(b, _)| b)
            .unwrap_or(&raw_target)
            .trim();
        if !base.is_empty() && seen.insert(base.to_string()) {
            targets.push(base.to_string());
        }
    }
    targets
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar_ics::{
        compute_desc_hash, parse_ics_resource, serialize_ics_resource, IcsDateTime,
        ParsedComponent,
    };
    use crate::calendar_models::{CalendarItemKind, WeekStart};
    use crate::trash;
    use chrono::NaiveDate;
    use std::fs;
    use tempfile::TempDir;

    fn make_event(uid: &str, summary: &str, description: &str) -> ParsedCalendarResource {
        let mut master = ParsedComponent::new_empty(CalendarItemKind::Vevent, uid.to_string());
        master.summary = summary.to_string();
        master.description = description.to_string();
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
    }

    #[test]
    fn init_seeds_three_default_calendars_only_once() {
        let dir = TempDir::new().unwrap();
        let vault = dir.path();
        let suppressor = EchoSuppressor::default();

        let cfg = init_or_load_calendars(vault).unwrap();
        assert_eq!(cfg.version, 1);
        assert!(cfg.default_timezone.parse::<chrono_tz::Tz>().is_ok());
        assert_eq!(cfg.display_timezone, None);
        assert_eq!(cfg.week_starts_on, WeekStart::Monday);
        assert_eq!(cfg.calendars.len(), 1);
        assert_eq!(cfg.calendars[0].id, "personal");
        assert_eq!(cfg.calendars[0].name, "Personal");
        assert_eq!(cfg.calendars[0].color, "green");
        assert!(cfg.calendars[0].is_default);
        assert!(vault.join(CALENDARS_REL_PATH).is_file());

        let updated = update_calendar_preferences(
            vault,
            &UpdateCalendarPreferencesInput {
                default_timezone: Some("America/Guatemala".to_string()),
                display_timezone: Some(Some("Europe/Madrid".to_string())),
                week_starts_on: Some(WeekStart::Sunday),
            },
            &suppressor,
        )
        .unwrap();
        assert!(suppressor.is_suppressed(CALENDARS_REL_PATH));
        assert_eq!(updated.default_timezone, "America/Guatemala");
        assert_eq!(updated.display_timezone.as_deref(), Some("Europe/Madrid"));
        assert_eq!(updated.week_starts_on, WeekStart::Sunday);

        assert!(update_calendar_preferences(
            vault,
            &UpdateCalendarPreferencesInput {
                default_timezone: Some("Invalid/Zone".to_string()),
                display_timezone: None,
                week_starts_on: None,
            },
            &suppressor,
        )
        .is_err());

        let cleared = update_calendar_preferences(
            vault,
            &UpdateCalendarPreferencesInput {
                default_timezone: None,
                display_timezone: Some(None),
                week_starts_on: None,
            },
            &suppressor,
        )
        .unwrap();
        assert_eq!(cleared.display_timezone, None);

        let reloaded = init_or_load_calendars(vault).unwrap();
        assert_eq!(reloaded.default_timezone, "America/Guatemala");
        assert_eq!(reloaded.display_timezone, None);
        assert_eq!(reloaded.week_starts_on, WeekStart::Sunday);
        assert_eq!(reloaded.calendars.len(), 1);
    }

    #[test]
    fn cannot_delete_last_calendar() {
        let dir = TempDir::new().unwrap();
        let vault = dir.path();
        let suppressor = EchoSuppressor::default();
        init_or_load_calendars(vault).unwrap();
        let _ = create_calendar(
            vault,
            &CreateCalendarInput {
                name: "Docencia".to_string(),
                color: "blue".to_string(),
                description: None,
            },
            &suppressor,
        )
        .unwrap();
        let _ = create_calendar(
            vault,
            &CreateCalendarInput {
                name: "Estudio".to_string(),
                color: "purple".to_string(),
                description: None,
            },
            &suppressor,
        )
        .unwrap();
        let created = create_calendar(
            vault,
            &CreateCalendarInput {
                name: "Proyectos".to_string(),
                color: "orange".to_string(),
                description: Some("Trabajo".to_string()),
            },
            &suppressor,
        )
        .unwrap();
        assert_eq!(created.id, "proyectos");

        let renamed = update_calendar(
            vault,
            &UpdateCalendarInput {
                id: created.id.clone(),
                name: Some("Proyectos 2027".to_string()),
                color: Some("red".to_string()),
                visible: Some(false),
                is_default: Some(true),
                description: None,
                sort_order: Some(10),
            },
            &suppressor,
        )
        .unwrap();
        assert!(renamed.is_default);
        assert!(!renamed.visible);
        assert_eq!(renamed.name, "Proyectos 2027");

        // Write an event into docencia and estudio to test MoveTo and Trash.
        let ev_move = make_event("ev-move@flownotes.local", "Mover", "");
        let old_rel = write_ics_resource(vault, "docencia", &ev_move, &suppressor).unwrap();
        let ev_trash = make_event("ev-trash@flownotes.local", "Borrar", "");
        let trash_rel = write_ics_resource(vault, "estudio", &ev_trash, &suppressor).unwrap();

        let after_move = delete_calendar(
            vault,
            "docencia",
            DeleteCalendarTarget::MoveTo {
                calendar_id: "personal".to_string(),
            },
            &suppressor,
        )
        .unwrap();
        assert_eq!(after_move.calendars.len(), 3);
        assert!(!vault.join(&old_rel).exists());
        assert!(vault
            .join(".flownotes/calendars/personal/ev-move@flownotes.local.ics")
            .is_file());

        let after_trash =
            delete_calendar(vault, "estudio", DeleteCalendarTarget::Trash, &suppressor).unwrap();
        assert_eq!(after_trash.calendars.len(), 2);
        assert!(!vault.join(&trash_rel).exists());
        assert_eq!(trash::list_trash(vault).unwrap().len(), 1);

        // Deleting default calendar promotes a remaining calendar to default.
        let after_del_default =
            delete_calendar(vault, &created.id, DeleteCalendarTarget::Trash, &suppressor).unwrap();
        assert_eq!(after_del_default.calendars.len(), 1);
        assert!(after_del_default.calendars[0].is_default);

        // Deleting the last calendar must fail.
        assert!(delete_calendar(vault, "personal", DeleteCalendarTarget::Trash, &suppressor).is_err());
        assert_eq!(init_or_load_calendars(vault).unwrap().calendars.len(), 1);
    }

    #[test]
    fn sanitize_uid_filename_blocks_path_traversal_and_colons() {
        let clean = sanitize_uid_filename("01JFG9ABC@flownotes.local");
        assert_eq!(clean, "01JFG9ABC@flownotes.local");

        let traversal = sanitize_uid_filename("../../etc/passwd");
        assert!(!traversal.contains('/'));
        assert!(!traversal.contains('\\'));
        assert!(!traversal.contains(".."));
        assert!(!traversal.is_empty());

        let win_chars = sanitize_uid_filename(r#"a/b\c:d*e?f"g<h>i|j"#);
        for forbidden in ['/', '\\', ':', '*', '?', '"', '<', '>', '|'] {
            assert!(
                !win_chars.contains(forbidden),
                "forbidden char {forbidden} in {win_chars}"
            );
        }

        // Distinct raw UIDs that collapse to the same replaced prefix must get distinct SHA-256 suffixes.
        let s_slash = sanitize_uid_filename("evt/1");
        let s_colon = sanitize_uid_filename("evt:1");
        let s_literal = sanitize_uid_filename("evt_1");
        assert_ne!(s_slash, s_colon);
        assert_ne!(s_slash, s_literal);
        assert_ne!(s_colon, s_literal);
        assert!(s_slash.starts_with("evt_1-"));
        assert!(s_colon.starts_with("evt_1-"));

        assert!(!sanitize_uid_filename("").is_empty());
        assert!(!sanitize_uid_filename("..").contains(".."));
        assert!(!sanitize_uid_filename(".").starts_with('.'));
        let long_uid = "x".repeat(300);
        assert!(sanitize_uid_filename(&long_uid).len() <= 200);
        assert_ne!(
            sanitize_uid_filename(&long_uid),
            sanitize_uid_filename(&format!("{}y", "x".repeat(299)))
        );
    }

    #[test]
    fn import_ics_updates_same_calendar_and_clones_cross_calendar_remapping_related_to() {
        let dir = TempDir::new().unwrap();
        let vault = dir.path();
        let suppressor = EchoSuppressor::default();
        init_or_load_calendars(vault).unwrap();

        // Seed existing VEVENT in "personal" with FlowNotes extensions.
        let orig_uid = "shared-ev@example.com";
        let mut existing = make_event(orig_uid, "Título original", "Resumen plano");
        existing.master.body_md = "# Resumen **plano**".to_string();
        existing.master.desc_hash = Some(compute_desc_hash("Resumen plano"));
        existing.master.color_override = Some("blue".to_string());
        existing.master.source_note_id = Some("01NOTEORIG".to_string());
        existing.master.note_ids = vec!["01NOTELINK".to_string()];
        let existing_rel = write_ics_resource(vault, "personal", &existing, &suppressor).unwrap();
        assert!(suppressor.is_suppressed(&existing_rel));

        let mut owners = HashMap::new();
        owners.insert(
            orig_uid.to_string(),
            ("personal".to_string(), existing_rel.clone()),
        );

        // 1. Same-calendar update with identical DESCRIPTION and NO X-FLOWNOTES-* props preserves extensions.
        let incoming_same_preserve = [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//External//Test//EN",
            "BEGIN:VEVENT",
            "UID:shared-ev@example.com",
            "DTSTART;VALUE=DATE:20261222",
            "DTEND;VALUE=DATE:20261223",
            "SUMMARY:Título actualizado",
            "DESCRIPTION:Resumen plano",
            "END:VEVENT",
            "END:VCALENDAR",
            "",
        ]
        .join("\r\n");

        let (res_same, written_same) = import_ics_into_calendar(
            vault,
            "personal",
            &incoming_same_preserve,
            &owners,
            &suppressor,
        )
        .unwrap();
        assert_eq!(res_same.updated, 1);
        assert_eq!(res_same.imported, 0);
        assert_eq!(written_same.len(), 1);
        let reloaded_same = read_ics_resource(vault, &existing_rel).unwrap();
        assert_eq!(reloaded_same.master.summary, "Título actualizado");
        assert_eq!(reloaded_same.master.body_md, "# Resumen **plano**");
        assert_eq!(reloaded_same.master.color_override.as_deref(), Some("blue"));
        assert_eq!(
            reloaded_same.master.source_note_id.as_deref(),
            Some("01NOTEORIG")
        );
        assert_eq!(reloaded_same.master.note_ids, vec!["01NOTELINK"]);

        // 2. Same-calendar update where external DESCRIPTION diverged from X-FLOWNOTES-DESC-HASH adopts incoming DESCRIPTION.
        let incoming_same_conflict = [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//External//Test//EN",
            "BEGIN:VEVENT",
            "UID:shared-ev@example.com",
            "DTSTART;VALUE=DATE:20261222",
            "DTEND;VALUE=DATE:20261223",
            "SUMMARY:Título editado fuera",
            "DESCRIPTION:Descripción editada externamente",
            "END:VEVENT",
            "END:VCALENDAR",
            "",
        ]
        .join("\r\n");

        let (res_conflict, _) = import_ics_into_calendar(
            vault,
            "personal",
            &incoming_same_conflict,
            &owners,
            &suppressor,
        )
        .unwrap();
        assert_eq!(res_conflict.updated, 1);
        let reloaded_conflict = read_ics_resource(vault, &existing_rel).unwrap();
        assert_eq!(
            reloaded_conflict.master.body_md,
            "Descripción editada externamente"
        );
        assert_eq!(
            reloaded_conflict.master.color_override.as_deref(),
            Some("blue")
        );
        assert_eq!(reloaded_conflict.master.note_ids, vec!["01NOTELINK"]);

        // 3. Cross-calendar import into "docencia" clones event with fresh UID, records imported_from_uid,
        // and remaps batch-internal RELATED-TO on the accompanying VTODO.
        let incoming_bundle = [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//External//Test//EN",
            "BEGIN:VEVENT",
            "UID:shared-ev@example.com",
            "DTSTART;VALUE=DATE:20261225",
            "DTEND;VALUE=DATE:20261226",
            "SUMMARY:Evento clonado",
            "END:VEVENT",
            "BEGIN:VTODO",
            "UID:child-task@example.com",
            "DUE;VALUE=DATE:20261224",
            "SUMMARY:Preparar evento clonado",
            "RELATED-TO;RELTYPE=PARENT:shared-ev@example.com",
            "END:VTODO",
            "END:VCALENDAR",
            "",
        ]
        .join("\r\n");

        let (res_cross, written_cross) = import_ics_into_calendar(
            vault,
            "docencia",
            &incoming_bundle,
            &owners,
            &suppressor,
        )
        .unwrap();
        assert_eq!(res_cross.imported, 2);
        assert_eq!(res_cross.updated, 0);
        assert_eq!(written_cross.len(), 2);

        // Original in "personal" stays intact.
        let personal_still = read_ics_resource(vault, &existing_rel).unwrap();
        assert_eq!(personal_still.master.summary, "Título editado fuera");

        let cloned_ev_path = written_cross
            .iter()
            .find(|(uid, _)| uid != "child-task@example.com")
            .map(|(_, path)| path.clone())
            .unwrap();
        let child_task_path = written_cross
            .iter()
            .find(|(uid, _)| uid == "child-task@example.com")
            .map(|(_, path)| path.clone())
            .unwrap();

        let cloned_ev = read_ics_resource(vault, &cloned_ev_path).unwrap();
        let child_task = read_ics_resource(vault, &child_task_path).unwrap();
        assert_ne!(cloned_ev.uid, orig_uid);
        assert_eq!(
            cloned_ev.master.imported_from_uid.as_deref(),
            Some(orig_uid)
        );
        assert!(cloned_ev_path.starts_with(".flownotes/calendars/docencia/"));
        assert_eq!(
            child_task.master.related_to_uid.as_deref(),
            Some(cloned_ev.uid.as_str())
        );

        // Verify raw serialized file round-trips cleanly.
        let raw_ev = fs::read_to_string(vault.join(&cloned_ev_path)).unwrap();
        let reparsed = parse_ics_resource(&raw_ev).unwrap();
        assert_eq!(reparsed.uid, cloned_ev.uid);
        assert!(serialize_ics_resource(&reparsed).is_ok());
    }

    #[test]
    fn markdown_marker_scan_and_surgical_patch_preserves_other_lines_and_migrates_uid() {
        let body = [
            "# Apunte",
            "",
            "- [ ] Preparar examen <!-- fn-cal:01TASK1@flownotes.local -->",
            "  - [x] Repasar capítulo 3 <!-- fn-cal:01TASK2@flownotes.local -->",
            "- [ ] Checklist normal sin calendario",
            "<!-- fn-event:01EVT1@flownotes.local -->",
            "```markdown",
            "- [ ] Ejemplo <!-- fn-cal:01TASK1@flownotes.local -->",
            "<!-- fn-event:01FAKE@flownotes.local -->",
            "```",
            "Ver [[Apunte A]] y [[Carpeta/Nota B#Sec|Alias]] pero no `[[En Codigo]]`.",
            "",
        ]
        .join("\n");

        let markers = scan_markdown_calendar_markers(&body);
        assert_eq!(
            markers.tasks,
            vec![
                MarkdownTaskMarker {
                    line_index: 2,
                    checked: false,
                    text: "Preparar examen".to_string(),
                    uid: "01TASK1@flownotes.local".to_string(),
                },
                MarkdownTaskMarker {
                    line_index: 3,
                    checked: true,
                    text: "Repasar capítulo 3".to_string(),
                    uid: "01TASK2@flownotes.local".to_string(),
                },
            ]
        );
        assert_eq!(markers.event_embeds, vec!["01EVT1@flownotes.local"]);

        let patched = patch_markdown_task_line(
            &body,
            "01TASK1@flownotes.local",
            Some("01TASK1-NEW@flownotes.local"),
            Some("Preparar examen final"),
            Some(true),
        )
        .unwrap();

        let orig_lines: Vec<&str> = body.split('\n').collect();
        let patched_lines: Vec<&str> = patched.split('\n').collect();
        assert_eq!(orig_lines.len(), patched_lines.len());
        assert_eq!(
            patched_lines[2],
            "- [x] Preparar examen final <!-- fn-cal:01TASK1-NEW@flownotes.local -->"
        );
        for i in 0..orig_lines.len() {
            if i != 2 {
                assert_eq!(
                    patched_lines[i], orig_lines[i],
                    "line {i} changed unexpectedly"
                );
            }
        }

        // Absent UID or no-op returns None.
        assert!(patch_markdown_task_line(&body, "missing", None, Some("X"), None).is_none());
        assert!(patch_markdown_task_line(
            &body,
            "01TASK2@flownotes.local",
            None,
            Some("Repasar capítulo 3"),
            Some(true)
        )
        .is_none());

        // WikiLink helper reuses fs_ops::extract_wikilinks and strips headings.
        assert_eq!(
            extract_wikilinks_from_body(&body),
            vec!["Apunte A", "Carpeta/Nota B"]
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_escaping_calendars_dir() {
        let vault_dir = TempDir::new().unwrap();
        let outside_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        let suppressor = EchoSuppressor::default();

        fs::create_dir_all(vault.join(".flownotes/calendars")).unwrap();
        std::os::unix::fs::symlink(
            outside_dir.path(),
            vault.join(".flownotes/calendars/personal"),
        )
        .unwrap();

        let ev = make_event("ev@flownotes.local", "Escape", "");
        assert!(write_ics_resource(vault, "personal", &ev, &suppressor).is_err());
        assert!(read_ics_resource(
            vault,
            ".flownotes/calendars/personal/ev@flownotes.local.ics"
        )
        .is_err());
    }

    #[test]
    fn delete_calendar_move_to_preflights_collisions_without_partial_moves() {
        let dir = TempDir::new().unwrap();
        let vault = dir.path();
        let suppressor = EchoSuppressor::default();
        init_or_load_calendars(vault).unwrap();
        let _ = create_calendar(
            vault,
            &CreateCalendarInput {
                name: "Docencia".to_string(),
                color: "blue".to_string(),
                description: None,
            },
            &suppressor,
        )
        .unwrap();

        let first = make_event("aaa-first@fn", "Primero", "");
        let second = make_event("bbb-second@fn", "Segundo", "");
        let first_src = write_ics_resource(vault, "docencia", &first, &suppressor).unwrap();
        let second_src = write_ics_resource(vault, "docencia", &second, &suppressor).unwrap();

        // Seed colliding file in destination calendar for the second filename.
        let colliding = make_event("bbb-second@fn", "Ya existe", "");
        let second_dst = write_ics_resource(vault, "personal", &colliding, &suppressor).unwrap();

        let err = delete_calendar(
            vault,
            "docencia",
            DeleteCalendarTarget::MoveTo {
                calendar_id: "personal".to_string(),
            },
            &suppressor,
        );
        assert!(err.is_err());

        // First file must remain untouched in source calendar and absent in target.
        assert!(vault.join(&first_src).is_file());
        assert!(!vault
            .join(".flownotes/calendars/personal/aaa-first@fn.ics")
            .exists());
        assert!(vault.join(&second_src).is_file());
        assert!(vault.join(&second_dst).is_file());
        assert_eq!(
            read_ics_resource(vault, &second_dst).unwrap().master.summary,
            "Ya existe"
        );
        assert!(init_or_load_calendars(vault)
            .unwrap()
            .calendars
            .iter()
            .any(|c| c.id == "docencia"));
    }
}
