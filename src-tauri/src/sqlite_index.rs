use crate::calendar_ics::{
    parse_ics_resource, parse_rfc5545_duration, IcsDateTime, ParsedCalendarResource,
};
use crate::calendar_models::{
    CalendarConfigState, CalendarItemKind, CalendarItemSummary, CalendarSearchHit, LinkedNoteRef,
};
use crate::calendar_store::{extract_wikilinks_from_body, CALENDARS_REL_PATH};
use crate::error::AppError;
use crate::frontmatter::parse_markdown_note;
use crate::fs_ops::extract_wikilinks;
use crate::models::{BacklinkHit, FontStyle, NoteDocument, NoteMeta, SearchHit};
use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::{
    params, params_from_iter, types::Value, Connection, ErrorCode, OptionalExtension, Transaction,
};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;
use ulid::Ulid;
use walkdir::WalkDir;

const FLOWNOTES_DIR: &str = ".flownotes";
const CALENDARS_DIR_REL: &str = ".flownotes/calendars";
const CALENDARS_SUBDIR: &str = "calendars";
const SCHEMA_VERSION_KEY: &str = "schema_version";
const SCHEMA_VERSION: &str = "2";
const EXCERPT_MAX_CHARS: usize = 160;
const LEAD_EXCERPT_CHARS: usize = 140;
const RANGE_PAD_SECS: i64 = 86_400;

const DROP_SCHEMA_SQL: &str = r#"
DROP TABLE IF EXISTS calendar_note_links;
DROP TABLE IF EXISTS calendar_items_fts;
DROP TABLE IF EXISTS calendar_items;
DROP TABLE IF EXISTS calendars;
DROP TABLE IF EXISTS fired_alarms;
DROP TABLE IF EXISTS links;
DROP TABLE IF EXISTS note_tags;
DROP TABLE IF EXISTS notes_fts;
DROP TABLE IF EXISTS notes;
"#;

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    path TEXT UNIQUE NOT NULL,
    rel_stem TEXT NOT NULL,
    rel_stem_key TEXT NOT NULL,
    bare_stem TEXT NOT NULL,
    bare_stem_key TEXT NOT NULL,
    title TEXT NOT NULL,
    icon TEXT,
    cover TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    favorite INTEGER NOT NULL DEFAULT 0,
    full_width INTEGER NOT NULL DEFAULT 0,
    font_style TEXT NOT NULL DEFAULT 'sans',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    mtime_ns INTEGER NOT NULL DEFAULT 0,
    content_hash TEXT NOT NULL DEFAULT '',
    body_text TEXT NOT NULL DEFAULT ''
);

CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
    id UNINDEXED,
    title,
    path,
    body_text,
    tokenize='unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS links (
    source_note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    target_raw TEXT NOT NULL,
    target_base TEXT NOT NULL,
    target_norm TEXT NOT NULL,
    target_note_id TEXT REFERENCES notes(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS note_tags (
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL,
    PRIMARY KEY (note_id, tag_id)
);

CREATE TABLE IF NOT EXISTS calendars (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    visible INTEGER NOT NULL DEFAULT 1,
    is_default INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    json_meta TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS calendar_items (
    uid TEXT PRIMARY KEY,
    calendar_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    summary TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    location TEXT,
    dtstart_utc INTEGER,
    dtend_utc INTEGER,
    due_utc INTEGER,
    all_day INTEGER NOT NULL DEFAULT 0,
    timezone TEXT,
    status TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    has_rrule INTEGER NOT NULL DEFAULT 0,
    rrule_raw TEXT,
    related_to_uid TEXT,
    source_note_id TEXT,
    linked_note_ids_json TEXT NOT NULL DEFAULT '[]',
    categories_json TEXT NOT NULL DEFAULT '[]',
    color_override TEXT,
    ics_rel_path TEXT UNIQUE NOT NULL,
    mtime_ns INTEGER NOT NULL DEFAULT 0,
    content_hash TEXT NOT NULL DEFAULT ''
);

CREATE VIRTUAL TABLE IF NOT EXISTS calendar_items_fts USING fts5(
    uid UNINDEXED,
    summary,
    description,
    location,
    categories,
    tokenize='unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS calendar_note_links (
    item_uid TEXT NOT NULL REFERENCES calendar_items(uid) ON DELETE CASCADE,
    note_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('source', 'linked', 'embed')),
    PRIMARY KEY (item_uid, note_id, role)
);

CREATE TABLE IF NOT EXISTS fired_alarms (
    alarm_key TEXT PRIMARY KEY,
    fired_at_utc INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notes_rel_stem_key ON notes(rel_stem_key);
CREATE INDEX IF NOT EXISTS idx_notes_bare_stem_key ON notes(bare_stem_key);
CREATE INDEX IF NOT EXISTS idx_notes_updated_at ON notes(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_notes_favorite ON notes(favorite);
CREATE INDEX IF NOT EXISTS idx_links_source ON links(source_note_id);
CREATE INDEX IF NOT EXISTS idx_links_target ON links(target_note_id);
CREATE INDEX IF NOT EXISTS idx_links_target_norm ON links(target_norm);
CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag_id);

CREATE INDEX IF NOT EXISTS idx_cal_items_cal_kind ON calendar_items(calendar_id, kind);
CREATE INDEX IF NOT EXISTS idx_cal_items_dtstart ON calendar_items(dtstart_utc, dtend_utc);
CREATE INDEX IF NOT EXISTS idx_cal_items_due ON calendar_items(due_utc);
CREATE INDEX IF NOT EXISTS idx_cal_items_rrule ON calendar_items(has_rrule);
CREATE INDEX IF NOT EXISTS idx_cal_items_related ON calendar_items(related_to_uid);
CREATE INDEX IF NOT EXISTS idx_cal_items_source_note ON calendar_items(source_note_id);
CREATE INDEX IF NOT EXISTS idx_cal_note_links_note ON calendar_note_links(note_id);
"#;

pub struct TaskIndexRow {
    pub calendar_id: String,
    pub rel_path: String,
    pub parent_summary: Option<String>,
    pub source_note_title: Option<String>,
    pub child_count: u32,
    pub completed_count: u32,
}

pub struct SqliteIndex {
    conn: Connection,
}

struct PreparedNote {
    note: NoteDocument,
    norm_path: String,
    rel_stem: String,
    rel_stem_key: String,
    bare_stem: String,
    bare_stem_key: String,
    mtime_ns: i64,
    content_hash: String,
    links: Vec<(String, String, String)>, // (target_raw, target_base, target_norm)
}

fn update_hash_str(hasher: &mut Sha256, value: &str) {
    hasher.update((value.len() as u64).to_le_bytes());
    hasher.update(value.as_bytes());
}

fn update_hash_opt_str(hasher: &mut Sha256, value: Option<&str>) {
    match value {
        Some(s) => {
            hasher.update([1u8]);
            update_hash_str(hasher, s);
        }
        None => hasher.update([0u8]),
    }
}

fn compute_note_content_hash(doc: &NoteDocument) -> String {
    let mut hasher = Sha256::new();
    let meta = &doc.meta;
    update_hash_str(&mut hasher, &meta.title);
    update_hash_opt_str(&mut hasher, meta.icon.as_deref());
    update_hash_opt_str(&mut hasher, meta.cover.as_deref());
    hasher.update((meta.tags.len() as u64).to_le_bytes());
    for tag in &meta.tags {
        update_hash_str(&mut hasher, tag);
    }
    hasher.update([u8::from(meta.favorite), u8::from(meta.full_width)]);
    update_hash_str(&mut hasher, font_style_to_str(meta.font_style));
    update_hash_str(&mut hasher, &doc.body);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

fn font_style_to_str(style: FontStyle) -> &'static str {
    match style {
        FontStyle::Sans => "sans",
        FontStyle::Serif => "serif",
        FontStyle::Mono => "mono",
    }
}

fn font_style_from_str(raw: &str) -> FontStyle {
    match raw {
        "serif" => FontStyle::Serif,
        "mono" => FontStyle::Mono,
        _ => FontStyle::Sans,
    }
}

fn normalize_rel_path(rel_path: &str) -> String {
    let mut s = rel_path.replace('\\', "/");
    while let Some(rest) = s.strip_prefix("./").or_else(|| s.strip_prefix('/')) {
        s = rest.to_string();
    }
    s
}

fn strip_md_ext(path: &str) -> &str {
    let bytes = path.as_bytes();
    if bytes.len() >= 3 && bytes[bytes.len() - 3..].eq_ignore_ascii_case(b".md") {
        &path[..path.len() - 3]
    } else {
        path
    }
}

fn compute_note_stems(norm_rel_path: &str) -> (String, String, String, String) {
    let rel_stem = strip_md_ext(norm_rel_path).to_string();
    let bare_stem = rel_stem
        .rsplit('/')
        .next()
        .unwrap_or(rel_stem.as_str())
        .to_string();
    let rel_stem_key = rel_stem.to_lowercase();
    let bare_stem_key = bare_stem.to_lowercase();
    (rel_stem, rel_stem_key, bare_stem, bare_stem_key)
}

fn normalize_link_target(target_raw: &str) -> (String, String) {
    let before_heading = target_raw
        .split_once('#')
        .map(|(base, _)| base)
        .unwrap_or(target_raw);
    let cleaned = normalize_rel_path(before_heading.trim());
    let base = strip_md_ext(cleaned.trim()).trim().to_string();
    let key = base.to_lowercase();
    (base, key)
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

fn rel_path_from_abs(vault_path: &Path, abs_path: &Path) -> Option<String> {
    let relative = abs_path.strip_prefix(vault_path).ok()?;
    let mut parts = Vec::new();
    for component in relative.components() {
        if let Component::Normal(seg) = component {
            parts.push(seg.to_string_lossy().into_owned());
        }
    }
    Some(parts.join("/"))
}

fn file_mtime_ns(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos().min(i64::MAX as u128) as i64)
        .unwrap_or(0)
}

fn db_sidecar_path(db_path: &Path, suffix: &str) -> PathBuf {
    let mut os: OsString = db_path.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

fn is_corrupt_sqlite_error(err: &rusqlite::Error) -> bool {
    matches!(
        err.sqlite_error_code(),
        Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase)
    )
}

fn configure_and_init_conn(db_path: &Path) -> Result<(Connection, bool), rusqlite::Error> {
    let conn = Connection::open(db_path)?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )?;

    let has_schema_meta: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta')",
            [],
            |row| row.get::<_, i64>(0),
        )?
        != 0;

    let current_version: Option<String> = if has_schema_meta {
        conn.query_row(
            "SELECT value FROM schema_meta WHERE key = ?1",
            [SCHEMA_VERSION_KEY],
            |row| row.get(0),
        )
        .optional()?
    } else {
        None
    };

    let needs_rebuild = current_version.as_deref() != Some(SCHEMA_VERSION);
    if needs_rebuild {
        conn.execute_batch(DROP_SCHEMA_SQL)?;
    }
    conn.execute_batch(SCHEMA_SQL)?;

    Ok((conn, needs_rebuild))
}

fn collapse_whitespace(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn make_lead_excerpt(body: &str, max_chars: usize) -> String {
    let collapsed = collapse_whitespace(body);
    let mut chars = collapsed.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

fn slice_centered_excerpt(text: &str, match_byte_idx: usize, max_chars: usize) -> String {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    if chars.is_empty() {
        return String::new();
    }
    if chars.len() <= max_chars {
        return text.trim().to_string();
    }

    let match_char_idx = chars
        .iter()
        .position(|(byte_idx, _)| *byte_idx >= match_byte_idx)
        .unwrap_or(0);
    let half = max_chars / 2;
    let start = match_char_idx.saturating_sub(half);
    let end = (start + max_chars).min(chars.len());
    let adjusted_start = end.saturating_sub(max_chars);

    let start_byte = chars[adjusted_start].0;
    let end_byte = if end < chars.len() {
        chars[end].0
    } else {
        text.len()
    };

    let slice = text[start_byte..end_byte].trim();
    let prefix = if adjusted_start > 0 { "…" } else { "" };
    let suffix = if end < chars.len() { "…" } else { "" };
    format!("{prefix}{slice}{suffix}")
}

fn build_backlink_excerpt(body: &str, target_raw: &str) -> String {
    let target_needle = target_raw.trim();
    let link_prefix = format!("[[{target_needle}");
    for line in body.lines() {
        if line.contains("[[") && line.contains("]]") && line.contains(target_needle) {
            let collapsed = collapse_whitespace(line);
            let match_pos = collapsed
                .find(&link_prefix)
                .or_else(|| collapsed.find(target_needle))
                .unwrap_or(0);
            return slice_centered_excerpt(&collapsed, match_pos, EXCERPT_MAX_CHARS);
        }
    }

    let collapsed = collapse_whitespace(body);
    if let Some(pos) = collapsed.find(target_needle) {
        slice_centered_excerpt(&collapsed, pos, EXCERPT_MAX_CHARS)
    } else {
        make_lead_excerpt(&collapsed, LEAD_EXCERPT_CHARS)
    }
}

fn is_combining_mark(ch: char) -> bool {
    ('\u{0300}'..='\u{036f}').contains(&ch)
}

fn build_fts5_query(raw: &str) -> Option<String> {
    let tokens: Vec<String> = raw
        .split(|c: char| !c.is_alphanumeric() && !is_combining_mark(c))
        .filter(|t| t.chars().any(char::is_alphanumeric))
        .map(|tok| {
            let escaped = tok.replace('"', "\"\"");
            format!("\"{escaped}\"*")
        })
        .collect();

    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" AND "))
    }
}

fn escape_like_chars(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            other => out.push(other),
        }
    }
    out
}

fn escape_like_pattern(raw: &str) -> String {
    format!("%{}%", escape_like_chars(raw))
}

fn row_to_note_meta(row: &rusqlite::Row<'_>) -> rusqlite::Result<NoteMeta> {
    let tags_json: String = row.get(5)?;
    let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
    let font_style_raw: String = row.get(8)?;

    Ok(NoteMeta {
        id: row.get(0)?,
        rel_path: row.get(1)?,
        title: row.get(2)?,
        icon: row.get(3)?,
        cover: row.get(4)?,
        tags,
        favorite: row.get::<_, i64>(6)? != 0,
        full_width: row.get::<_, i64>(7)? != 0,
        font_style: font_style_from_str(&font_style_raw),
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

fn extract_prepared_links(body: &str) -> Vec<(String, String, String)> {
    extract_wikilinks(body)
        .into_iter()
        .map(|(target_raw, _alias)| {
            let (target_base, target_norm) = normalize_link_target(&target_raw);
            (target_raw, target_base, target_norm)
        })
        .collect()
}

fn resolve_link_target_in_tx(
    tx: &Transaction<'_>,
    source_id: &str,
    target_base: &str,
    target_norm: &str,
) -> Result<Option<String>, AppError> {
    if target_norm.is_empty() {
        return Ok(None);
    }

    let resolved: Option<String> = if target_norm.contains('/') {
        tx.query_row(
            "SELECT id FROM notes
             WHERE rel_stem_key = ?1
             ORDER BY (rel_stem = ?2) DESC, path ASC
             LIMIT 1",
            params![target_norm, target_base],
            |row| row.get(0),
        )
        .optional()?
    } else {
        tx.query_row(
            "SELECT id FROM notes
             WHERE rel_stem_key = ?1 OR bare_stem_key = ?1
             ORDER BY
                 (rel_stem = ?2) DESC,
                 (rel_stem_key = ?1) DESC,
                 (bare_stem = ?2) DESC,
                 path ASC
             LIMIT 1",
            params![target_norm, target_base],
            |row| row.get(0),
        )
        .optional()?
    };

    Ok(resolved.filter(|id| id != source_id))
}

fn remove_note_by_id_in_tx(tx: &Transaction<'_>, note_id: &str) -> Result<(), AppError> {
    tx.execute(
        "UPDATE links SET target_note_id = NULL WHERE target_note_id = ?1",
        [note_id],
    )?;
    tx.execute("DELETE FROM links WHERE source_note_id = ?1", [note_id])?;
    tx.execute("DELETE FROM note_tags WHERE note_id = ?1", [note_id])?;
    tx.execute("DELETE FROM notes_fts WHERE id = ?1", [note_id])?;
    tx.execute("DELETE FROM notes WHERE id = ?1", [note_id])?;
    Ok(())
}

fn calendar_kind_to_str(kind: CalendarItemKind) -> &'static str {
    match kind {
        CalendarItemKind::Vevent => "vevent",
        CalendarItemKind::Vtodo => "vtodo",
    }
}

fn calendar_kind_from_str(raw: &str) -> CalendarItemKind {
    if raw.eq_ignore_ascii_case("vtodo") {
        CalendarItemKind::Vtodo
    } else {
        CalendarItemKind::Vevent
    }
}

fn format_utc_opt(secs: Option<i64>, all_day: bool) -> Option<String> {
    let ts = secs?;
    let dt = DateTime::<Utc>::from_timestamp(ts, 0)?;
    if all_day {
        Some(dt.format("%Y-%m-%d").to_string())
    } else {
        Some(dt.to_rfc3339_opts(SecondsFormat::Secs, true))
    }
}

fn compute_calendar_content_hash(
    calendar_id: &str,
    resource: &ParsedCalendarResource,
    body_md: &str,
) -> String {
    let mut hasher = Sha256::new();
    let m = &resource.master;
    update_hash_str(&mut hasher, calendar_id);
    update_hash_str(&mut hasher, &resource.uid);
    update_hash_str(&mut hasher, calendar_kind_to_str(m.kind));
    hasher.update(m.sequence.to_le_bytes());
    update_hash_str(&mut hasher, &m.summary);
    update_hash_str(&mut hasher, &m.description);
    update_hash_str(&mut hasher, body_md);
    update_hash_opt_str(&mut hasher, m.location.as_deref());
    update_hash_str(&mut hasher, &m.status);
    hasher.update(m.priority.to_le_bytes());
    update_hash_opt_str(&mut hasher, m.rrule.as_deref());
    update_hash_opt_str(&mut hasher, m.related_to_uid.as_deref());
    update_hash_opt_str(&mut hasher, m.source_note_id.as_deref());
    hasher.update((m.note_ids.len() as u64).to_le_bytes());
    for id in &m.note_ids {
        update_hash_str(&mut hasher, id);
    }
    hasher.update((m.categories.len() as u64).to_le_bytes());
    for cat in &m.categories {
        update_hash_str(&mut hasher, cat);
    }
    update_hash_opt_str(&mut hasher, m.color_override.as_deref());
    hasher.update((resource.overrides.len() as u64).to_le_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

fn is_ics_filename(name: &str) -> bool {
    if is_tmp_name(name) || name == ".DS_Store" {
        return false;
    }
    Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("ics"))
        .unwrap_or(false)
}

fn verify_no_symlink_components(vault_path: &Path, rel_path: &str) -> Result<bool, AppError> {
    let mut cur = vault_path.to_path_buf();
    for seg in rel_path.split('/') {
        if seg.is_empty() {
            continue;
        }
        cur.push(seg);
        match fs::symlink_metadata(&cur) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(AppError::InvalidInput(format!(
                        "Se rechazó enlace simbólico en ruta de calendario: {rel_path}"
                    )));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(err) => return Err(AppError::Io(err)),
        }
    }
    Ok(true)
}

fn read_calendars_config_readonly(
    vault_path: &Path,
) -> Result<Option<CalendarConfigState>, AppError> {
    if !verify_no_symlink_components(vault_path, CALENDARS_REL_PATH)? {
        return Ok(None);
    }
    let config_abs = vault_path.join(CALENDARS_REL_PATH);
    let meta = match fs::symlink_metadata(&config_abs) {
        Ok(m) => m,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(AppError::Io(err)),
    };
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        return Err(AppError::InvalidInput(format!(
            "Ruta inválida para {CALENDARS_REL_PATH}"
        )));
    }
    let bytes = match fs::read(&config_abs) {
        Ok(b) => b,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(AppError::Io(err)),
    };
    let cfg: CalendarConfigState = serde_json::from_slice(&bytes)?;
    Ok(Some(cfg))
}

fn replace_calendars_catalog_in_tx(
    tx: &Transaction<'_>,
    cfg: Option<&CalendarConfigState>,
) -> Result<(), AppError> {
    tx.execute("DELETE FROM calendars", [])?;
    if let Some(cfg) = cfg {
        let mut insert_cal = tx.prepare(
            "INSERT INTO calendars (id, name, color, visible, is_default, sort_order, json_meta)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        )?;
        for cal in &cfg.calendars {
            let json_meta = serde_json::to_string(cal)?;
            insert_cal.execute(params![
                cal.id,
                cal.name,
                cal.color,
                i64::from(cal.visible),
                i64::from(cal.is_default),
                cal.sort_order,
                json_meta,
            ])?;
        }
    }
    Ok(())
}

fn remove_calendar_item_by_uid_in_tx(tx: &Transaction<'_>, uid: &str) -> Result<(), AppError> {
    tx.execute("DELETE FROM calendar_note_links WHERE item_uid = ?1", [uid])?;
    tx.execute("DELETE FROM calendar_items_fts WHERE uid = ?1", [uid])?;
    tx.execute("DELETE FROM calendar_items WHERE uid = ?1", [uid])?;
    Ok(())
}

fn upsert_calendar_resource_in_tx(
    tx: &Transaction<'_>,
    calendar_id: &str,
    ics_rel_path: &str,
    mtime_ns: i64,
    resource: &ParsedCalendarResource,
    body_md: &str,
) -> Result<bool, AppError> {
    let norm_rel_path = normalize_rel_path(ics_rel_path);
    let uid = resource.uid.trim();
    if uid.is_empty() {
        return Err(AppError::InvalidInput(
            "El recurso .ics no tiene un UID válido".to_string(),
        ));
    }

    // Deterministic duplicate-UID ownership: lexicographically earliest ics_rel_path wins.
    let existing_owner_path: Option<String> = tx
        .query_row(
            "SELECT ics_rel_path FROM calendar_items WHERE uid = ?1",
            [uid],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(ref existing_path) = existing_owner_path {
        if existing_path != &norm_rel_path {
            if existing_path < &norm_rel_path {
                eprintln!(
                    "Colisión de UID duplicado '{uid}': se conserva '{existing_path}' e ignora '{norm_rel_path}'"
                );
                return Ok(false);
            }
            eprintln!(
                "Colisión de UID duplicado '{uid}': '{norm_rel_path}' reemplaza a '{existing_path}' por orden lexicográfico"
            );
        }
    }

    // If a different UID previously occupied this exact path, remove it cleanly first.
    let conflicting_uid: Option<String> = tx
        .query_row(
            "SELECT uid FROM calendar_items WHERE ics_rel_path = ?1 AND uid != ?2",
            params![norm_rel_path, uid],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(old_uid) = conflicting_uid {
        remove_calendar_item_by_uid_in_tx(tx, &old_uid)?;
    }

    let m = &resource.master;
    let kind_str = calendar_kind_to_str(m.kind);
    let fallback_tz = chrono_tz::UTC;
    let dtstart_utc = m.dtstart.as_ref().map(|dt| dt.to_utc_secs(fallback_tz));
    let dtend_utc = if let Some(ref end) = m.dtend {
        Some(end.to_utc_secs(fallback_tz))
    } else if let (Some(start_secs), Some(dur_str)) = (dtstart_utc, m.duration.as_deref()) {
        parse_rfc5545_duration(dur_str).map(|d| start_secs.saturating_add(d.num_seconds()))
    } else if matches!(m.dtstart, Some(IcsDateTime::Date(_))) {
        dtstart_utc.map(|s| s.saturating_add(RANGE_PAD_SECS))
    } else {
        None
    };
    let due_utc = m.due.as_ref().map(|dt| dt.to_utc_secs(fallback_tz));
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
    let has_rrule = m.rrule.is_some() || !m.rdates.is_empty();
    let stored_description = if m.description.is_empty() {
        body_md
    } else {
        m.description.as_str()
    };
    let fts_description = if m.description.is_empty() {
        body_md.to_string()
    } else if body_md.is_empty() || body_md == m.description {
        m.description.clone()
    } else {
        format!("{}\n{body_md}", m.description)
    };
    let linked_note_ids_json = serde_json::to_string(&m.note_ids)?;
    let categories_json = serde_json::to_string(&m.categories)?;
    let categories_text = m.categories.join(" ");
    let content_hash = compute_calendar_content_hash(calendar_id, resource, body_md);

    tx.execute(
        "INSERT INTO calendar_items (
            uid, calendar_id, kind, summary, description, location,
            dtstart_utc, dtend_utc, due_utc, all_day, timezone, status, priority,
            has_rrule, rrule_raw, related_to_uid, source_note_id,
            linked_note_ids_json, categories_json, color_override,
            ics_rel_path, mtime_ns, content_hash
         ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6,
            ?7, ?8, ?9, ?10, ?11, ?12, ?13,
            ?14, ?15, ?16, ?17,
            ?18, ?19, ?20,
            ?21, ?22, ?23
         )
         ON CONFLICT(uid) DO UPDATE SET
            calendar_id = excluded.calendar_id,
            kind = excluded.kind,
            summary = excluded.summary,
            description = excluded.description,
            location = excluded.location,
            dtstart_utc = excluded.dtstart_utc,
            dtend_utc = excluded.dtend_utc,
            due_utc = excluded.due_utc,
            all_day = excluded.all_day,
            timezone = excluded.timezone,
            status = excluded.status,
            priority = excluded.priority,
            has_rrule = excluded.has_rrule,
            rrule_raw = excluded.rrule_raw,
            related_to_uid = excluded.related_to_uid,
            source_note_id = excluded.source_note_id,
            linked_note_ids_json = excluded.linked_note_ids_json,
            categories_json = excluded.categories_json,
            color_override = excluded.color_override,
            ics_rel_path = excluded.ics_rel_path,
            mtime_ns = excluded.mtime_ns,
            content_hash = excluded.content_hash",
        params![
            uid,
            calendar_id,
            kind_str,
            m.summary,
            stored_description,
            m.location,
            dtstart_utc,
            dtend_utc,
            due_utc,
            i64::from(all_day),
            timezone,
            m.status,
            m.priority,
            i64::from(has_rrule),
            m.rrule,
            m.related_to_uid,
            m.source_note_id,
            linked_note_ids_json,
            categories_json,
            m.color_override,
            norm_rel_path,
            mtime_ns,
            content_hash,
        ],
    )?;

    tx.execute("DELETE FROM calendar_items_fts WHERE uid = ?1", [uid])?;
    tx.execute(
        "INSERT INTO calendar_items_fts (uid, summary, description, location, categories)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            uid,
            m.summary,
            fts_description,
            m.location.as_deref().unwrap_or(""),
            categories_text,
        ],
    )?;

    tx.execute("DELETE FROM calendar_note_links WHERE item_uid = ?1", [uid])?;
    {
        let mut insert_link = tx.prepare(
            "INSERT OR IGNORE INTO calendar_note_links (item_uid, note_id, role)
             VALUES (?1, ?2, ?3)",
        )?;
        if let Some(src_note) = m
            .source_note_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            insert_link.execute(params![uid, src_note, "source"])?;
        }
        let note_id_role = match m.kind {
            CalendarItemKind::Vevent => "embed",
            CalendarItemKind::Vtodo => "linked",
        };
        for note_id in &m.note_ids {
            let trimmed = note_id.trim();
            if !trimmed.is_empty() {
                insert_link.execute(params![uid, trimmed, note_id_role])?;
            }
        }
        for raw_target in extract_wikilinks_from_body(body_md) {
            let (target_base, target_norm) = normalize_link_target(&raw_target);
            if let Some(resolved_id) =
                resolve_link_target_in_tx(tx, "", &target_base, &target_norm)?
            {
                insert_link.execute(params![uid, resolved_id, "linked"])?;
            }
        }
    }

    Ok(true)
}

fn push_calendar_id_filter(
    sql: &mut String,
    bind_values: &mut Vec<Value>,
    calendar_ids: Option<&[String]>,
) -> bool {
    let Some(ids) = calendar_ids else {
        return true;
    };
    if ids.is_empty() {
        return false;
    }
    let start_idx = bind_values.len() + 1;
    let placeholders: Vec<String> = (0..ids.len()).map(|i| format!("?{}", start_idx + i)).collect();
    sql.push_str(" AND calendar_id IN (");
    sql.push_str(&placeholders.join(", "));
    sql.push(')');
    for id in ids {
        bind_values.push(Value::Text(id.clone()));
    }
    true
}

fn row_to_calendar_item_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<CalendarItemSummary> {
    let kind_raw: String = row.get(2)?;
    let all_day = row.get::<_, i64>(7)? != 0;
    let categories_json: String = row.get(13)?;
    let categories: Vec<String> = serde_json::from_str(&categories_json).unwrap_or_default();

    Ok(CalendarItemSummary {
        uid: row.get(0)?,
        calendar_id: row.get(1)?,
        kind: calendar_kind_from_str(&kind_raw),
        summary: row.get(3)?,
        dtstart: format_utc_opt(row.get(4)?, all_day),
        dtend: format_utc_opt(row.get(5)?, all_day),
        due: format_utc_opt(row.get(6)?, all_day),
        all_day,
        timezone: row.get(8)?,
        status: row.get(9)?,
        priority: row.get(10)?,
        is_recurring: row.get::<_, i64>(11)? != 0,
        related_to_uid: row.get(12)?,
        source_note_id: row.get(14)?,
        categories,
        color_override: row.get(15)?,
        overdue_occurrence_start: None,
        missed_count: 0,
    })
}

impl SqliteIndex {
    /// Opens the derived SQLite index outside the Vault in WAL mode, creating the
    /// schema and rebuilding from disk when the DB is new, outdated, or corrupted.
    pub fn open_or_rebuild(db_path: &Path, vault_path: &Path) -> Result<Self, AppError> {
        if let Some(parent) = db_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }

        let db_existed = db_path.exists();
        let (conn, schema_needs_rebuild) = match configure_and_init_conn(db_path) {
            Ok(pair) => pair,
            Err(err) if is_corrupt_sqlite_error(&err) => {
                let _ = fs::remove_file(db_path);
                let _ = fs::remove_file(db_sidecar_path(db_path, "-wal"));
                let _ = fs::remove_file(db_sidecar_path(db_path, "-shm"));
                let (recreated, _) = configure_and_init_conn(db_path)?;
                (recreated, true)
            }
            Err(err) => return Err(AppError::Sqlite(err)),
        };

        let index = Self { conn };
        if !db_existed || schema_needs_rebuild {
            index.reindex_all(vault_path)?;
            index.reindex_all_calendars(vault_path)?;
        }
        Ok(index)
    }

    /// Scans all `.md` files outside `.flownotes` (ignoring `.tmp.` files) and rebuilds
    /// `notes`, `notes_fts`, `note_tags`, and `links` atomically in a single transaction.
    /// External notes lacking a frontmatter `id` receive an in-memory ULID without
    /// modifying files on disk.
    pub fn reindex_all(&self, vault_path: &Path) -> Result<usize, AppError> {
        if !vault_path.exists() {
            return Err(AppError::NotFound(vault_path.to_string_lossy().into_owned()));
        }

        let mut md_paths: Vec<PathBuf> = WalkDir::new(vault_path)
            .into_iter()
            .filter_entry(|entry| {
                entry.depth() == 0 || entry.file_name().to_str() != Some(FLOWNOTES_DIR)
            })
            .filter_map(Result::ok)
            .filter(|entry| entry.file_type().is_file() && is_markdown_path(entry.path()))
            .map(|entry| entry.into_path())
            .collect();
        md_paths.sort();

        let mut seen_ids = HashSet::new();
        let mut prepared = Vec::with_capacity(md_paths.len());
        let mut exact_rel: HashMap<String, String> = HashMap::new();
        let mut lower_rel: HashMap<String, String> = HashMap::new();
        let mut exact_bare: HashMap<String, String> = HashMap::new();
        let mut lower_bare: HashMap<String, String> = HashMap::new();

        for abs_path in md_paths {
            let Some(rel_path) = rel_path_from_abs(vault_path, &abs_path) else {
                continue;
            };
            let norm_path = normalize_rel_path(&rel_path);
            let raw_bytes = fs::read(&abs_path)?;
            let raw_text = String::from_utf8_lossy(&raw_bytes).into_owned();
            let fallback_title = abs_path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();

            let (mut fm, body, _) = parse_markdown_note(&raw_text, &fallback_title);
            if !seen_ids.insert(fm.id.clone()) {
                fm.id = Ulid::new().to_string();
                seen_ids.insert(fm.id.clone());
            }

            let (rel_stem, rel_stem_key, bare_stem, bare_stem_key) = compute_note_stems(&norm_path);
            exact_rel
                .entry(rel_stem.clone())
                .or_insert_with(|| fm.id.clone());
            lower_rel
                .entry(rel_stem_key.clone())
                .or_insert_with(|| fm.id.clone());
            exact_bare
                .entry(bare_stem.clone())
                .or_insert_with(|| fm.id.clone());
            lower_bare
                .entry(bare_stem_key.clone())
                .or_insert_with(|| fm.id.clone());

            let mtime_ns = file_mtime_ns(&abs_path);
            let links = extract_prepared_links(&body);
            let note = NoteDocument {
                content_hash: None,
                meta: NoteMeta {
                    id: fm.id,
                    rel_path: norm_path.clone(),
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
            let content_hash = compute_note_content_hash(&note);

            prepared.push(PreparedNote {
                note,
                norm_path,
                rel_stem,
                rel_stem_key,
                bare_stem,
                bare_stem_key,
                mtime_ns,
                content_hash,
                links,
            });
        }

        let tx = self.conn.unchecked_transaction()?;
        tx.execute("DELETE FROM links", [])?;
        tx.execute("DELETE FROM note_tags", [])?;
        tx.execute("DELETE FROM notes_fts", [])?;
        tx.execute("DELETE FROM notes", [])?;

        {
            let mut insert_note = tx.prepare(
                "INSERT INTO notes (
                    id, path, rel_stem, rel_stem_key, bare_stem, bare_stem_key,
                    title, icon, cover, tags_json, favorite, full_width, font_style,
                    created_at, updated_at, mtime_ns, content_hash, body_text
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            )?;
            let mut insert_fts = tx.prepare(
                "INSERT INTO notes_fts (id, title, path, body_text) VALUES (?1, ?2, ?3, ?4)",
            )?;
            let mut insert_tag = tx.prepare(
                "INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?1, ?2)",
            )?;

            for item in &prepared {
                let meta = &item.note.meta;
                let tags_json = serde_json::to_string(&meta.tags)?;
                insert_note.execute(params![
                    meta.id,
                    item.norm_path,
                    item.rel_stem,
                    item.rel_stem_key,
                    item.bare_stem,
                    item.bare_stem_key,
                    meta.title,
                    meta.icon,
                    meta.cover,
                    tags_json,
                    i64::from(meta.favorite),
                    i64::from(meta.full_width),
                    font_style_to_str(meta.font_style),
                    meta.created_at,
                    meta.updated_at,
                    item.mtime_ns,
                    item.content_hash,
                    item.note.body,
                ])?;
                insert_fts.execute(params![
                    meta.id,
                    meta.title,
                    item.norm_path,
                    item.note.body,
                ])?;
                for tag_id in &meta.tags {
                    insert_tag.execute(params![meta.id, tag_id])?;
                }
            }
        }

        {
            let mut insert_link = tx.prepare(
                "INSERT INTO links (source_note_id, target_raw, target_base, target_norm, target_note_id)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;

            for item in &prepared {
                let source_id = &item.note.meta.id;
                for (target_raw, target_base, target_norm) in &item.links {
                    let target_note_id = if target_norm.is_empty() {
                        None
                    } else if target_norm.contains('/') {
                        exact_rel
                            .get(target_base)
                            .or_else(|| lower_rel.get(target_norm))
                    } else {
                        exact_rel
                            .get(target_base)
                            .or_else(|| lower_rel.get(target_norm))
                            .or_else(|| exact_bare.get(target_base))
                            .or_else(|| lower_bare.get(target_norm))
                    }
                    .filter(|id| *id != source_id)
                    .map(String::as_str);

                    insert_link.execute(params![
                        source_id,
                        target_raw,
                        target_base,
                        target_norm,
                        target_note_id,
                    ])?;
                }
            }
        }

        tx.execute(
            "INSERT INTO schema_meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![SCHEMA_VERSION_KEY, SCHEMA_VERSION],
        )?;
        tx.commit()?;

        Ok(prepared.len())
    }

    /// Inserts or updates a note in `notes`, `notes_fts`, `note_tags`, and `links`
    /// atomically, re-resolves dangling links targeting this note's stem or rel_path,
    /// and re-validates incoming links when the note's path changed.
    /// Sets `mtime_ns` to `0` so incremental sync does not mistake stale disk mtimes
    /// for up-to-date entries; callers with disk metadata can use `upsert_note_with_mtime`.
    pub fn upsert_note(&self, note: &NoteDocument) -> Result<(), AppError> {
        self.upsert_note_with_mtime(note, 0)
    }

    /// Same as `upsert_note`, recording the provided `mtime_ns` on insert and conflict update.
    pub fn upsert_note_with_mtime(&self, note: &NoteDocument, mtime_ns: i64) -> Result<(), AppError> {
        let meta = &note.meta;
        let norm_path = normalize_rel_path(&meta.rel_path);
        let (rel_stem, rel_stem_key, bare_stem, bare_stem_key) = compute_note_stems(&norm_path);
        let tags_json = serde_json::to_string(&meta.tags)?;
        let content_hash = compute_note_content_hash(note);
        let outgoing_links = extract_prepared_links(&note.body);

        let tx = self.conn.unchecked_transaction()?;

        let previous_path: Option<String> = tx
            .query_row(
                "SELECT path FROM notes WHERE id = ?1",
                [&meta.id],
                |row| row.get(0),
            )
            .optional()?;

        // If a different note previously occupied this path, remove it cleanly first.
        let conflicting_id: Option<String> = tx
            .query_row(
                "SELECT id FROM notes WHERE path = ?1 AND id != ?2",
                params![norm_path, meta.id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(old_id) = conflicting_id {
            remove_note_by_id_in_tx(&tx, &old_id)?;
        }

        tx.execute(
            "INSERT INTO notes (
                id, path, rel_stem, rel_stem_key, bare_stem, bare_stem_key,
                title, icon, cover, tags_json, favorite, full_width, font_style,
                created_at, updated_at, mtime_ns, content_hash, body_text
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
             ON CONFLICT(id) DO UPDATE SET
                path = excluded.path,
                rel_stem = excluded.rel_stem,
                rel_stem_key = excluded.rel_stem_key,
                bare_stem = excluded.bare_stem,
                bare_stem_key = excluded.bare_stem_key,
                title = excluded.title,
                icon = excluded.icon,
                cover = excluded.cover,
                tags_json = excluded.tags_json,
                favorite = excluded.favorite,
                full_width = excluded.full_width,
                font_style = excluded.font_style,
                created_at = excluded.created_at,
                updated_at = excluded.updated_at,
                mtime_ns = excluded.mtime_ns,
                content_hash = excluded.content_hash,
                body_text = excluded.body_text",
            params![
                meta.id,
                norm_path,
                rel_stem,
                rel_stem_key,
                bare_stem,
                bare_stem_key,
                meta.title,
                meta.icon,
                meta.cover,
                tags_json,
                i64::from(meta.favorite),
                i64::from(meta.full_width),
                font_style_to_str(meta.font_style),
                meta.created_at,
                meta.updated_at,
                mtime_ns,
                content_hash,
                note.body,
            ],
        )?;

        tx.execute("DELETE FROM notes_fts WHERE id = ?1", [&meta.id])?;
        tx.execute(
            "INSERT INTO notes_fts (id, title, path, body_text) VALUES (?1, ?2, ?3, ?4)",
            params![meta.id, meta.title, norm_path, note.body],
        )?;

        tx.execute("DELETE FROM note_tags WHERE note_id = ?1", [&meta.id])?;
        {
            let mut insert_tag = tx.prepare(
                "INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?1, ?2)",
            )?;
            for tag_id in &meta.tags {
                insert_tag.execute(params![meta.id, tag_id])?;
            }
        }

        tx.execute("DELETE FROM links WHERE source_note_id = ?1", [&meta.id])?;
        {
            let mut insert_link = tx.prepare(
                "INSERT INTO links (source_note_id, target_raw, target_base, target_norm, target_note_id)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            for (target_raw, target_base, target_norm) in outgoing_links {
                let target_note_id =
                    resolve_link_target_in_tx(&tx, &meta.id, &target_base, &target_norm)?;
                insert_link.execute(params![
                    meta.id,
                    target_raw,
                    target_base,
                    target_norm,
                    target_note_id,
                ])?;
            }
        }

        // If the note moved/renamed, re-resolve incoming links that previously pointed to it.
        if let Some(old_path) = previous_path {
            if old_path != norm_path {
                let incoming: Vec<(i64, String, String, String)> = {
                    let mut stmt = tx.prepare(
                        "SELECT rowid, source_note_id, target_base, target_norm
                         FROM links
                         WHERE target_note_id = ?1",
                    )?;
                    let rows = stmt
                        .query_map([&meta.id], |row| {
                            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                        })?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    rows
                };
                for (rowid, source_id, target_base, target_norm) in incoming {
                    let new_target =
                        resolve_link_target_in_tx(&tx, &source_id, &target_base, &target_norm)?;
                    if new_target.as_deref() != Some(meta.id.as_str()) {
                        tx.execute(
                            "UPDATE links SET target_note_id = ?1 WHERE rowid = ?2",
                            params![new_target, rowid],
                        )?;
                    }
                }
            }
        }

        // Re-resolve any dangling links across the index matching this note's stem or rel_path.
        if !rel_stem_key.is_empty() && !bare_stem_key.is_empty() {
            tx.execute(
                "UPDATE links
                 SET target_note_id = ?1
                 WHERE target_note_id IS NULL
                   AND source_note_id != ?1
                   AND (target_norm = ?2 OR target_norm = ?3)",
                params![meta.id, rel_stem_key, bare_stem_key],
            )?;
        }

        tx.commit()?;
        Ok(())
    }

    /// Removes a note from the index by its Vault-relative path, deleting its outgoing
    /// links and nulling `target_note_id` on incoming links pointing to it.
    pub fn remove_note_by_path(&self, rel_path: &str) -> Result<(), AppError> {
        let norm_path = normalize_rel_path(rel_path);
        let tx = self.conn.unchecked_transaction()?;
        let note_id: Option<String> = tx
            .query_row(
                "SELECT id FROM notes WHERE path = ?1",
                [&norm_path],
                |row| row.get(0),
            )
            .optional()?;

        if let Some(id) = note_id {
            remove_note_by_id_in_tx(&tx, &id)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Looks up a note's indexed Vault-relative path by its stable `id`.
    pub fn get_rel_path_by_id(&self, note_id: &str) -> Result<Option<String>, AppError> {
        let path = self
            .conn
            .query_row("SELECT path FROM notes WHERE id = ?1", [note_id], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(path)
    }

    /// Looks up a note's indexed stable `id` by its Vault-relative path.
    pub fn get_id_by_rel_path(&self, rel_path: &str) -> Result<Option<String>, AppError> {
        let norm_path = normalize_rel_path(rel_path);
        let id = self
            .conn
            .query_row("SELECT id FROM notes WHERE path = ?1", [&norm_path], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(id)
    }

    /// Removes all indexed notes whose path sits strictly under `prefix_rel/` and
    /// returns the removed `(note_id, rel_path)` pairs.
    pub fn remove_notes_under_prefix(
        &self,
        prefix_rel: &str,
    ) -> Result<Vec<(String, String)>, AppError> {
        let norm = normalize_rel_path(prefix_rel)
            .trim_end_matches('/')
            .to_string();
        if norm.is_empty() {
            return Ok(Vec::new());
        }
        let exact_prefix = format!("{norm}/");
        let like_pattern = format!("{}/%", escape_like_chars(&norm));
        let tx = self.conn.unchecked_transaction()?;
        let rows: Vec<(String, String)> = {
            let mut stmt = tx.prepare(
                "SELECT id, path FROM notes WHERE path LIKE ?1 ESCAPE '\\' ORDER BY path ASC",
            )?;
            let matched = stmt
                .query_map([&like_pattern], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            matched
                .into_iter()
                .filter(|(_, path)| path.starts_with(&exact_prefix))
                .collect()
        };
        for (id, _) in &rows {
            remove_note_by_id_in_tx(&tx, id)?;
        }
        tx.commit()?;
        Ok(rows)
    }

    /// Performs diacritic-insensitive FTS5 prefix search across `title`, `path`, and
    /// `body_text`. Empty queries return recent notes; punctuation-only queries fall back
    /// to an escaped `LIKE` query.
    pub fn search_vault(&self, query: &str, limit: usize) -> Result<Vec<SearchHit>, AppError> {
        if limit == 0 {
            return Ok(Vec::new());
        }

        let trimmed = query.trim();
        if trimmed.is_empty() {
            let mut stmt = self.conn.prepare(
                "SELECT id, path, title, icon, body_text
                 FROM notes
                 ORDER BY updated_at DESC, title ASC
                 LIMIT ?1",
            )?;
            let hits = stmt
                .query_map([limit as i64], |row| {
                    let body: String = row.get(4)?;
                    Ok(SearchHit {
                        note_id: row.get(0)?,
                        rel_path: row.get(1)?,
                        title: row.get(2)?,
                        icon: row.get(3)?,
                        excerpt: make_lead_excerpt(&body, LEAD_EXCERPT_CHARS),
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            return Ok(hits);
        }

        if let Some(fts_query) = build_fts5_query(trimmed) {
            let mut stmt = self.conn.prepare(
                "SELECT
                    n.id,
                    n.path,
                    n.title,
                    n.icon,
                    snippet(notes_fts, 3, '', '', '…', 18) AS snip,
                    n.body_text
                 FROM notes_fts
                 JOIN notes n ON n.id = notes_fts.id
                 WHERE notes_fts MATCH ?1
                 ORDER BY bm25(notes_fts, 0.0, 5.0, 2.0, 1.0), n.updated_at DESC
                 LIMIT ?2",
            )?;
            let hits = stmt
                .query_map(params![fts_query, limit as i64], |row| {
                    let snip: String = row.get(4)?;
                    let body: String = row.get(5)?;
                    let excerpt = if !snip.trim().is_empty() {
                        collapse_whitespace(&snip)
                    } else {
                        make_lead_excerpt(&body, LEAD_EXCERPT_CHARS)
                    };
                    Ok(SearchHit {
                        note_id: row.get(0)?,
                        rel_path: row.get(1)?,
                        title: row.get(2)?,
                        icon: row.get(3)?,
                        excerpt,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            return Ok(hits);
        }

        let like_pattern = escape_like_pattern(trimmed);
        let mut stmt = self.conn.prepare(
            "SELECT id, path, title, icon, body_text
             FROM notes
             WHERE title LIKE ?1 ESCAPE '\\'
                OR path LIKE ?1 ESCAPE '\\'
                OR body_text LIKE ?1 ESCAPE '\\'
             ORDER BY updated_at DESC, title ASC
             LIMIT ?2",
        )?;
        let hits = stmt
            .query_map(params![like_pattern, limit as i64], |row| {
                let body: String = row.get(4)?;
                Ok(SearchHit {
                    note_id: row.get(0)?,
                    rel_path: row.get(1)?,
                    title: row.get(2)?,
                    icon: row.get(3)?,
                    excerpt: build_backlink_excerpt(&body, trimmed),
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(hits)
    }

    /// Returns distinct notes that reference `note_id`, each with a context snippet.
    pub fn get_backlinks(&self, note_id: &str) -> Result<Vec<BacklinkHit>, AppError> {
        let mut stmt = self.conn.prepare(
            "SELECT n.id, n.path, n.title, n.body_text, l.target_raw
             FROM links l
             JOIN notes n ON n.id = l.source_note_id
             WHERE l.target_note_id = ?1
               AND l.source_note_id != ?1
             ORDER BY n.updated_at DESC, n.title ASC, l.rowid ASC",
        )?;

        let mut seen = HashSet::new();
        let mut hits = Vec::new();
        let rows = stmt.query_map([note_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        })?;

        for row in rows {
            let (source_note_id, source_rel_path, source_title, body_text, target_raw) = row?;
            if seen.insert(source_note_id.clone()) {
                hits.push(BacklinkHit {
                    source_note_id,
                    source_rel_path,
                    source_title,
                    excerpt: build_backlink_excerpt(&body_text, &target_raw),
                });
            }
        }

        Ok(hits)
    }

    /// Returns the most recently updated notes up to `limit`.
    pub fn list_recent_notes(&self, limit: usize) -> Result<Vec<NoteMeta>, AppError> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let mut stmt = self.conn.prepare(
            "SELECT id, path, title, icon, cover, tags_json, favorite, full_width,
                    font_style, created_at, updated_at
             FROM notes
             ORDER BY updated_at DESC, title ASC
             LIMIT ?1",
        )?;
        let notes = stmt
            .query_map([limit as i64], row_to_note_meta)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(notes)
    }

    /// Returns all notes marked as favorite, ordered by `updated_at DESC`.
    pub fn list_favorites(&self) -> Result<Vec<NoteMeta>, AppError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, path, title, icon, cover, tags_json, favorite, full_width,
                    font_style, created_at, updated_at
             FROM notes
             WHERE favorite = 1
             ORDER BY updated_at DESC, title ASC",
        )?;
        let notes = stmt
            .query_map([], row_to_note_meta)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(notes)
    }

    /// Reloads `.flownotes/calendars/calendars.json` into the `calendars` table (read-only on disk).
    /// Returns `Err` on symlink, I/O (other than `NotFound`), or JSON parse errors without clearing existing rows.
    pub fn sync_calendars_catalog(&self, vault_path: &Path) -> Result<(), AppError> {
        let cfg = read_calendars_config_readonly(vault_path)?;
        let tx = self.conn.unchecked_transaction()?;
        replace_calendars_catalog_in_tx(&tx, cfg.as_ref())?;
        tx.commit()?;
        Ok(())
    }

    /// Rebuilds `calendars`, `calendar_items`, `calendar_items_fts`, and `calendar_note_links`
    /// atomically from `.flownotes/calendars/`, preserving `fired_alarms`.
    /// On external duplicate `UID` collisions, the lexicographically first `ics_rel_path` wins.
    /// If `calendars.json` or `.flownotes/calendars/` is malformed, symlinked, or transiently
    /// unreadable, existing rows are preserved rather than wiped.
    pub fn reindex_all_calendars(&self, vault_path: &Path) -> Result<(), AppError> {
        let cfg_result = read_calendars_config_readonly(vault_path);
        if let Err(ref err) = cfg_result {
            eprintln!("No se pudo recargar {CALENDARS_REL_PATH}; se conserva el catálogo previo: {err}");
        }
        let calendars_root = vault_path.join(FLOWNOTES_DIR).join(CALENDARS_SUBDIR);

        let mut ics_entries: Vec<(String, String, PathBuf)> = Vec::new();
        let can_rebuild_items = match verify_no_symlink_components(vault_path, CALENDARS_DIR_REL) {
            Ok(true) if calendars_root.is_dir() => match fs::read_dir(&calendars_root) {
                Ok(dir_iter) => {
                    for dir_entry in dir_iter.filter_map(Result::ok) {
                        let ft = match dir_entry.file_type() {
                            Ok(ft) => ft,
                            Err(_) => continue,
                        };
                        if !ft.is_dir() {
                            continue;
                        }
                        let cal_id = dir_entry.file_name().to_string_lossy().into_owned();
                        if cal_id.is_empty()
                            || cal_id == "."
                            || cal_id == ".."
                            || is_tmp_name(&cal_id)
                        {
                            continue;
                        }
                        let cal_dir = dir_entry.path();
                        let Ok(files) = fs::read_dir(&cal_dir) else {
                            continue;
                        };
                        for file_entry in files.filter_map(Result::ok) {
                            let fft = match file_entry.file_type() {
                                Ok(fft) => fft,
                                Err(_) => continue,
                            };
                            if !fft.is_file() {
                                continue;
                            }
                            let name = file_entry.file_name().to_string_lossy().into_owned();
                            if !is_ics_filename(&name) {
                                continue;
                            }
                            let rel_path = format!("{CALENDARS_DIR_REL}/{cal_id}/{name}");
                            ics_entries.push((rel_path, cal_id.clone(), file_entry.path()));
                        }
                    }
                    true
                }
                Err(err) => {
                    eprintln!(
                        "No se pudo leer {CALENDARS_DIR_REL}; se conservan los ítems previos: {err}"
                    );
                    false
                }
            },
            Ok(false) => true,
            Ok(true) => {
                eprintln!(
                    "'{CALENDARS_DIR_REL}' existe pero no es un directorio; se conservan los ítems previos"
                );
                false
            }
            Err(err) => {
                eprintln!(
                    "No se pudo verificar {CALENDARS_DIR_REL}; se conservan los ítems previos: {err}"
                );
                false
            }
        };

        if !can_rebuild_items && cfg_result.is_err() {
            return Ok(());
        }
        ics_entries.sort_by(|a, b| a.0.cmp(&b.0));

        let tx = self.conn.unchecked_transaction()?;
        if can_rebuild_items {
            tx.execute("DELETE FROM calendar_note_links", [])?;
            tx.execute("DELETE FROM calendar_items_fts", [])?;
            tx.execute("DELETE FROM calendar_items", [])?;
        }
        if let Ok(cfg) = cfg_result {
            replace_calendars_catalog_in_tx(&tx, cfg.as_ref())?;
        }

        if can_rebuild_items {
            let mut seen_uids: HashSet<String> = HashSet::new();
            for (ics_rel_path, cal_id, abs_path) in ics_entries {
                let raw = match fs::read_to_string(&abs_path) {
                    Ok(raw) => raw,
                    Err(err) => {
                        eprintln!("No se pudo leer '{ics_rel_path}': {err}");
                        continue;
                    }
                };
                let resource = match parse_ics_resource(&raw) {
                    Ok(res) => res,
                    Err(err) => {
                        eprintln!("No se pudo parsear '{ics_rel_path}': {err}");
                        continue;
                    }
                };
                let uid = resource.uid.trim();
                if uid.is_empty() {
                    eprintln!("Recurso .ics sin UID válido en '{ics_rel_path}'; se ignora");
                    continue;
                }
                if !seen_uids.insert(uid.to_string()) {
                    eprintln!(
                        "Colisión de UID duplicado '{uid}' al reindexar: se ignora '{ics_rel_path}'"
                    );
                    continue;
                }
                let mtime_ns = file_mtime_ns(&abs_path);
                let _ = upsert_calendar_resource_in_tx(
                    &tx,
                    &cal_id,
                    &ics_rel_path,
                    mtime_ns,
                    &resource,
                    &resource.master.body_md,
                )?;
            }
        }

        tx.commit()?;
        Ok(())
    }

    /// Upserts a parsed `.ics` resource into `calendar_items`, `calendar_items_fts`, and
    /// `calendar_note_links` (`source`, `embed`, and resolved `[[WikiLinks]]` from `body_md` as `linked`).
    /// Returns `Ok(false)` without overwriting if a lexicographically earlier `ics_rel_path` already owns `resource.uid`.
    pub fn upsert_calendar_resource(
        &self,
        calendar_id: &str,
        ics_rel_path: &str,
        mtime_ns: i64,
        resource: &ParsedCalendarResource,
        body_md: &str,
    ) -> Result<bool, AppError> {
        let tx = self.conn.unchecked_transaction()?;
        let applied = upsert_calendar_resource_in_tx(
            &tx,
            calendar_id,
            ics_rel_path,
            mtime_ns,
            resource,
            body_md,
        )?;
        tx.commit()?;
        Ok(applied)
    }

    /// Removes the indexed calendar item at `rel_path` and returns its previous `UID`, if any.
    pub fn remove_calendar_item_by_rel_path(&self, rel_path: &str) -> Result<Option<String>, AppError> {
        let norm_path = normalize_rel_path(rel_path);
        let tx = self.conn.unchecked_transaction()?;
        let uid: Option<String> = tx
            .query_row(
                "SELECT uid FROM calendar_items WHERE ics_rel_path = ?1",
                [&norm_path],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(ref found_uid) = uid {
            remove_calendar_item_by_uid_in_tx(&tx, found_uid)?;
        }
        tx.commit()?;
        Ok(uid)
    }

    /// Removes all indexed calendar items strictly under `prefix_rel/` and returns the
    /// removed `(calendar_id, uid, ics_rel_path)` tuples in lexicographic path order.
    pub fn remove_calendar_items_under_prefix(
        &self,
        prefix_rel: &str,
    ) -> Result<Vec<(String, String, String)>, AppError> {
        let norm = normalize_rel_path(prefix_rel)
            .trim_end_matches('/')
            .to_string();
        if norm.is_empty() {
            return Ok(Vec::new());
        }
        let exact_prefix = format!("{norm}/");
        let like_pattern = format!("{}/%", escape_like_chars(&norm));
        let tx = self.conn.unchecked_transaction()?;
        let rows: Vec<(String, String, String)> = {
            let mut stmt = tx.prepare(
                "SELECT calendar_id, uid, ics_rel_path
                 FROM calendar_items
                 WHERE ics_rel_path LIKE ?1 ESCAPE '\\'
                 ORDER BY ics_rel_path ASC",
            )?;
            let matched = stmt
                .query_map([&like_pattern], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            matched
                .into_iter()
                .filter(|(_, _, path)| path.starts_with(&exact_prefix))
                .collect()
        };
        for (_, uid, _) in &rows {
            remove_calendar_item_by_uid_in_tx(&tx, uid)?;
        }
        tx.commit()?;
        Ok(rows)
    }

    /// Looks up the indexed `UID` occupying a specific Vault-relative `.ics` path.
    pub fn get_calendar_item_uid_by_rel_path(
        &self,
        rel_path: &str,
    ) -> Result<Option<String>, AppError> {
        let norm_path = normalize_rel_path(rel_path);
        let uid = self
            .conn
            .query_row(
                "SELECT uid FROM calendar_items WHERE ics_rel_path = ?1",
                [&norm_path],
                |row| row.get(0),
            )
            .optional()?;
        Ok(uid)
    }

    /// Returns `(calendar_id, ics_rel_path)` for `uid`, if indexed.
    pub fn get_calendar_item_location(
        &self,
        uid: &str,
    ) -> Result<Option<(String, String)>, AppError> {
        let loc = self
            .conn
            .query_row(
                "SELECT calendar_id, ics_rel_path FROM calendar_items WHERE uid = ?1",
                [uid],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        Ok(loc)
    }

    /// Returns a map of `uid -> (calendar_id, ics_rel_path)` for every indexed calendar resource.
    pub fn list_all_calendar_owners(&self) -> Result<HashMap<String, (String, String)>, AppError> {
        let mut stmt = self
            .conn
            .prepare("SELECT uid, calendar_id, ics_rel_path FROM calendar_items")?;
        let mut owners = HashMap::new();
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        for row in rows {
            let (uid, cal_id, rel_path) = row?;
            owners.insert(uid, (cal_id, rel_path));
        }
        Ok(owners)
    }

    /// Returns candidate `(calendar_id, ics_rel_path)` pairs overlapping `[range_start_utc, range_end_utc]`
    /// (plus all recurring items), padded by ±1 day so `VALUE=DATE`/floating entries are never missed.
    pub fn list_calendar_item_rel_paths_for_range(
        &self,
        calendar_ids: Option<&[String]>,
        range_start_utc: i64,
        range_end_utc: i64,
    ) -> Result<Vec<(String, String)>, AppError> {
        let padded_start = range_start_utc.saturating_sub(RANGE_PAD_SECS);
        let padded_end = range_end_utc.saturating_add(RANGE_PAD_SECS);
        let mut bind_values = vec![Value::Integer(padded_start), Value::Integer(padded_end)];
        let mut sql = String::from(
            "SELECT calendar_id, ics_rel_path
             FROM calendar_items
             WHERE (
                 has_rrule = 1
                 OR (dtstart_utc IS NOT NULL AND dtstart_utc <= ?2 AND COALESCE(dtend_utc, due_utc, dtstart_utc) >= ?1)
                 OR (due_utc IS NOT NULL AND due_utc >= ?1 AND due_utc <= ?2)
             )",
        );
        if !push_calendar_id_filter(&mut sql, &mut bind_values, calendar_ids) {
            return Ok(Vec::new());
        }
        sql.push_str(" ORDER BY COALESCE(dtstart_utc, due_utc) ASC, ics_rel_path ASC");

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(bind_values), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Returns `(calendar_id, ics_rel_path)` pairs for unscheduled non-recurring `VTODO`s.
    pub fn list_unscheduled_task_paths(
        &self,
        calendar_ids: Option<&[String]>,
    ) -> Result<Vec<(String, String)>, AppError> {
        let mut bind_values: Vec<Value> = Vec::new();
        let mut sql = String::from(
            "SELECT calendar_id, ics_rel_path
             FROM calendar_items
             WHERE kind = 'vtodo'
               AND dtstart_utc IS NULL
               AND due_utc IS NULL
               AND has_rrule = 0",
        );
        if !push_calendar_id_filter(&mut sql, &mut bind_values, calendar_ids) {
            return Ok(Vec::new());
        }
        sql.push_str(" ORDER BY (priority = 0) ASC, priority ASC, summary ASC, ics_rel_path ASC");

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(bind_values), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn list_all_task_paths(
        &self,
        calendar_ids: Option<&[String]>,
        include_completed: bool,
    ) -> Result<Vec<TaskIndexRow>, AppError> {
        let mut sql = String::from(
            "SELECT t.calendar_id, t.ics_rel_path,
                (SELECT summary FROM calendar_items WHERE uid = t.related_to_uid),
                (SELECT title FROM notes WHERE id = t.source_note_id),
                (SELECT COUNT(*) FROM calendar_items WHERE kind = 'vtodo' AND related_to_uid = t.uid),
                (SELECT COUNT(*) FROM calendar_items WHERE kind = 'vtodo' AND related_to_uid = t.uid AND UPPER(status) = 'COMPLETED')
             FROM calendar_items t WHERE t.kind = 'vtodo'",
        );
        if !include_completed {
            sql.push_str(" AND UPPER(t.status) NOT IN ('COMPLETED', 'CANCELLED')");
        }
        let mut bindings = Vec::new();
        if !push_calendar_id_filter(&mut sql, &mut bindings, calendar_ids) {
            return Ok(Vec::new());
        }
        sql.push_str(" ORDER BY t.summary COLLATE NOCASE, t.uid");
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(bindings), |row| {
            Ok(TaskIndexRow {
                calendar_id: row.get(0)?,
                rel_path: row.get(1)?,
                parent_summary: row.get(2)?,
                source_note_title: row.get(3)?,
                child_count: row.get(4)?,
                completed_count: row.get(5)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Returns candidate `(calendar_id, ics_rel_path)` pairs for overdue or recurring active `VTODO`s.
    pub fn list_overdue_task_paths(
        &self,
        calendar_ids: Option<&[String]>,
        now_utc: i64,
    ) -> Result<Vec<(String, String)>, AppError> {
        let mut bind_values = vec![Value::Integer(now_utc)];
        let mut sql = String::from(
            "SELECT calendar_id, ics_rel_path
             FROM calendar_items
             WHERE kind = 'vtodo'
               AND status NOT IN ('COMPLETED', 'CANCELLED')
               AND (has_rrule = 1 OR (COALESCE(due_utc, dtstart_utc) IS NOT NULL AND COALESCE(due_utc, dtstart_utc) < ?1))",
        );
        if !push_calendar_id_filter(&mut sql, &mut bind_values, calendar_ids) {
            return Ok(Vec::new());
        }
        sql.push_str(" ORDER BY COALESCE(due_utc, dtstart_utc) ASC, ics_rel_path ASC");

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(bind_values), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Returns `(calendar_id, ics_rel_path)` pairs for child `VTODO` items referencing `parent_uid`.
    pub fn list_child_task_paths(&self, parent_uid: &str) -> Result<Vec<(String, String)>, AppError> {
        let mut stmt = self.conn.prepare(
            "SELECT calendar_id, ics_rel_path
             FROM calendar_items
             WHERE kind = 'vtodo' AND related_to_uid = ?1
             ORDER BY COALESCE(due_utc, dtstart_utc) ASC, summary ASC, ics_rel_path ASC",
        )?;
        let rows = stmt
            .query_map([parent_uid], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Returns all `VTODO` UIDs whose `source_note_id` equals `note_id`.
    pub fn list_source_task_uids_for_note(&self, note_id: &str) -> Result<Vec<String>, AppError> {
        let mut stmt = self.conn.prepare(
            "SELECT uid
             FROM calendar_items
             WHERE kind = 'vtodo' AND source_note_id = ?1
             ORDER BY uid ASC",
        )?;
        let uids = stmt
            .query_map([note_id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(uids)
    }

    /// Returns all `VEVENT` UIDs currently linked to `note_id` with `role = 'embed'`.
    pub fn list_embedded_event_uids_for_note(&self, note_id: &str) -> Result<Vec<String>, AppError> {
        let mut stmt = self.conn.prepare(
            "SELECT l.item_uid
             FROM calendar_note_links l
             JOIN calendar_items c ON c.uid = l.item_uid
             WHERE l.note_id = ?1
               AND l.role = 'embed'
               AND c.kind = 'vevent'
             ORDER BY l.item_uid ASC",
        )?;
        let uids = stmt
            .query_map([note_id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(uids)
    }

    /// Returns resolved `LinkedNoteRef` entries for `item_uid` joined against `notes`.
    pub fn get_linked_notes_for_calendar_item(
        &self,
        item_uid: &str,
    ) -> Result<Vec<LinkedNoteRef>, AppError> {
        let mut stmt = self.conn.prepare(
            "SELECT l.note_id, n.path, n.title, l.role
             FROM calendar_note_links l
             JOIN notes n ON n.id = l.note_id
             WHERE l.item_uid = ?1
             ORDER BY
                 CASE l.role WHEN 'source' THEN 0 WHEN 'embed' THEN 1 ELSE 2 END ASC,
                 n.title ASC",
        )?;
        let refs = stmt
            .query_map([item_uid], |row| {
                Ok(LinkedNoteRef {
                    note_id: row.get(0)?,
                    rel_path: row.get(1)?,
                    title: row.get(2)?,
                    role: row.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(refs)
    }

    /// Returns `(role, CalendarItemSummary)` rows for `note_id`, ordered `source`, `embed`, `linked`.
    pub fn get_note_calendar_link_rows(
        &self,
        note_id: &str,
    ) -> Result<Vec<(String, CalendarItemSummary)>, AppError> {
        let mut stmt = self.conn.prepare(
            "SELECT c.uid, c.calendar_id, c.kind, c.summary, c.dtstart_utc, c.dtend_utc, c.due_utc,
                    c.all_day, c.timezone, c.status, c.priority, c.has_rrule, c.related_to_uid,
                    c.categories_json, c.source_note_id, c.color_override, l.role
             FROM calendar_note_links l
             JOIN calendar_items c ON c.uid = l.item_uid
             WHERE l.note_id = ?1
             ORDER BY
                 CASE l.role WHEN 'source' THEN 0 WHEN 'embed' THEN 1 ELSE 2 END ASC,
                 COALESCE(c.dtstart_utc, c.due_utc) ASC,
                 c.summary ASC",
        )?;
        let rows = stmt
            .query_map([note_id], |row| {
                let role: String = row.get(16)?;
                let summary = row_to_calendar_item_summary(row)?;
                Ok((role, summary))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Performs diacritic-insensitive FTS5 prefix search across `summary`, `description`,
    /// `location`, and `categories`. Empty queries return recent/upcoming items.
    pub fn search_calendar_items(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<CalendarSearchHit>, AppError> {
        if limit == 0 {
            return Ok(Vec::new());
        }

        let trimmed = query.trim();
        if trimmed.is_empty() {
            let mut stmt = self.conn.prepare(
                "SELECT uid, calendar_id, kind, summary, description, dtstart_utc, due_utc,
                        all_day, status, has_rrule, color_override
                 FROM calendar_items
                 ORDER BY COALESCE(dtstart_utc, due_utc) DESC, summary ASC
                 LIMIT ?1",
            )?;
            let hits = stmt
                .query_map([limit as i64], |row| {
                    let kind_raw: String = row.get(2)?;
                    let desc: String = row.get(4)?;
                    let all_day = row.get::<_, i64>(7)? != 0;
                    Ok(CalendarSearchHit {
                        uid: row.get(0)?,
                        calendar_id: row.get(1)?,
                        kind: calendar_kind_from_str(&kind_raw),
                        summary: row.get(3)?,
                        excerpt: make_lead_excerpt(&desc, LEAD_EXCERPT_CHARS),
                        dtstart: format_utc_opt(row.get(5)?, all_day),
                        due: format_utc_opt(row.get(6)?, all_day),
                        all_day,
                        status: row.get(8)?,
                        is_recurring: row.get::<_, i64>(9)? != 0,
                        color_override: row.get(10)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            return Ok(hits);
        }

        if let Some(fts_query) = build_fts5_query(trimmed) {
            let mut stmt = self.conn.prepare(
                "SELECT
                    c.uid,
                    c.calendar_id,
                    c.kind,
                    c.summary,
                    snippet(calendar_items_fts, 2, '', '', '…', 18) AS snip,
                    c.description,
                    c.dtstart_utc,
                    c.due_utc,
                    c.all_day,
                    c.status,
                    c.has_rrule,
                    c.color_override
                 FROM calendar_items_fts
                 JOIN calendar_items c ON c.uid = calendar_items_fts.uid
                 WHERE calendar_items_fts MATCH ?1
                 ORDER BY bm25(calendar_items_fts, 0.0, 5.0, 2.0, 1.5, 1.0),
                          COALESCE(c.dtstart_utc, c.due_utc) DESC
                 LIMIT ?2",
            )?;
            let hits = stmt
                .query_map(params![fts_query, limit as i64], |row| {
                    let kind_raw: String = row.get(2)?;
                    let snip: String = row.get(4)?;
                    let desc: String = row.get(5)?;
                    let all_day = row.get::<_, i64>(8)? != 0;
                    let excerpt = if !snip.trim().is_empty() {
                        collapse_whitespace(&snip)
                    } else {
                        make_lead_excerpt(&desc, LEAD_EXCERPT_CHARS)
                    };
                    Ok(CalendarSearchHit {
                        uid: row.get(0)?,
                        calendar_id: row.get(1)?,
                        kind: calendar_kind_from_str(&kind_raw),
                        summary: row.get(3)?,
                        excerpt,
                        dtstart: format_utc_opt(row.get(6)?, all_day),
                        due: format_utc_opt(row.get(7)?, all_day),
                        all_day,
                        status: row.get(9)?,
                        is_recurring: row.get::<_, i64>(10)? != 0,
                        color_override: row.get(11)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            return Ok(hits);
        }

        let like_pattern = escape_like_pattern(trimmed);
        let mut stmt = self.conn.prepare(
            "SELECT uid, calendar_id, kind, summary, description, dtstart_utc, due_utc,
                    all_day, status, has_rrule, color_override
             FROM calendar_items
             WHERE summary LIKE ?1 ESCAPE '\\'
                OR description LIKE ?1 ESCAPE '\\'
                OR COALESCE(location, '') LIKE ?1 ESCAPE '\\'
                OR categories_json LIKE ?1 ESCAPE '\\'
             ORDER BY COALESCE(dtstart_utc, due_utc) DESC, summary ASC
             LIMIT ?2",
        )?;
        let hits = stmt
            .query_map(params![like_pattern, limit as i64], |row| {
                let kind_raw: String = row.get(2)?;
                let desc: String = row.get(4)?;
                let all_day = row.get::<_, i64>(7)? != 0;
                Ok(CalendarSearchHit {
                    uid: row.get(0)?,
                    calendar_id: row.get(1)?,
                    kind: calendar_kind_from_str(&kind_raw),
                    summary: row.get(3)?,
                    excerpt: build_backlink_excerpt(&desc, trimmed),
                    dtstart: format_utc_opt(row.get(5)?, all_day),
                    due: format_utc_opt(row.get(6)?, all_day),
                    all_day,
                    status: row.get(8)?,
                    is_recurring: row.get::<_, i64>(9)? != 0,
                    color_override: row.get(10)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(hits)
    }

    /// Returns distinct calendar items linked to `note_id` via `source`, `embed`, or `linked` roles.
    pub fn get_note_calendar_items(&self, note_id: &str) -> Result<Vec<CalendarItemSummary>, AppError> {
        let mut stmt = self.conn.prepare(
            "SELECT c.uid, c.calendar_id, c.kind, c.summary, c.dtstart_utc, c.dtend_utc, c.due_utc,
                    c.all_day, c.timezone, c.status, c.priority, c.has_rrule, c.related_to_uid,
                    c.categories_json, c.source_note_id, c.color_override
             FROM calendar_note_links l
             JOIN calendar_items c ON c.uid = l.item_uid
             WHERE l.note_id = ?1
             ORDER BY
                 CASE l.role WHEN 'source' THEN 0 WHEN 'embed' THEN 1 ELSE 2 END ASC,
                 COALESCE(c.dtstart_utc, c.due_utc) ASC,
                 c.summary ASC",
        )?;

        let mut seen = HashSet::new();
        let mut items = Vec::new();
        let rows = stmt.query_map([note_id], row_to_calendar_item_summary)?;
        for row in rows {
            let item = row?;
            if seen.insert(item.uid.clone()) {
                items.push(item);
            }
        }
        Ok(items)
    }

    /// Checks whether `alarm_key` has already fired.
    pub fn is_alarm_fired(&self, alarm_key: &str) -> Result<bool, AppError> {
        let fired: i64 = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM fired_alarms WHERE alarm_key = ?1)",
            [alarm_key],
            |row| row.get(0),
        )?;
        Ok(fired != 0)
    }

    /// Records `alarm_key` as fired at `fired_at_utc` without overwriting an existing entry.
    pub fn mark_alarm_fired(&self, alarm_key: &str, fired_at_utc: i64) -> Result<(), AppError> {
        self.conn.execute(
            "INSERT OR IGNORE INTO fired_alarms (alarm_key, fired_at_utc) VALUES (?1, ?2)",
            params![alarm_key, fired_at_utc],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::frontmatter::serialize_markdown_note;
    use crate::models::{FontStyle, NoteFrontmatter};
    use crate::vault::{index_db_path, init_or_load_vault};
    use std::fs;
    use tempfile::TempDir;

    fn make_note(
        id: &str,
        rel_path: &str,
        title: &str,
        body: &str,
        favorite: bool,
        updated_at: &str,
    ) -> NoteDocument {
        NoteDocument {
            content_hash: None,
            meta: NoteMeta {
                id: id.to_string(),
                rel_path: rel_path.to_string(),
                title: title.to_string(),
                icon: Some("📘".to_string()),
                cover: None,
                tags: vec!["tag_estudio".to_string()],
                favorite,
                full_width: false,
                font_style: FontStyle::Sans,
                created_at: updated_at.to_string(),
                updated_at: updated_at.to_string(),
            },
            body: body.to_string(),
        }
    }

    fn write_vault_note(vault: &Path, rel_path: &str, note: &NoteDocument) {
        let fm = NoteFrontmatter {
            id: note.meta.id.clone(),
            title: note.meta.title.clone(),
            icon: note.meta.icon.clone(),
            cover: note.meta.cover.clone(),
            tags: note.meta.tags.clone(),
            favorite: note.meta.favorite,
            full_width: note.meta.full_width,
            font_style: note.meta.font_style,
            created_at: note.meta.created_at.clone(),
            updated_at: note.meta.updated_at.clone(),
        };
        let raw = serialize_markdown_note(&fm, &note.body).unwrap();
        let full = vault.join(rel_path);
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(full, raw).unwrap();
    }

    #[test]
    fn fts5_search_is_diacritic_insensitive_and_safe_with_malformed_queries() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        init_or_load_vault(vault_dir.path(), app_data_dir.path()).unwrap();
        let db_path = index_db_path(app_data_dir.path(), vault_dir.path());

        let index = SqliteIndex::open_or_rebuild(&db_path, vault_dir.path()).unwrap();
        let note = make_note(
            "01JCALCULO0000000000000001",
            "Matemática/Cálculo I.md",
            "Cálculo I",
            "Repaso de límites e integrales para el examen de año nuevo. Operador +++ literal.",
            false,
            "2026-12-20T12:00:00Z",
        );
        index.upsert_note(&note).unwrap();

        let hits = index.search_vault("calculo", 10).unwrap();
        assert!(hits.iter().any(|h| h.title == "Cálculo I"));
        let calculo_hit = hits.iter().find(|h| h.title == "Cálculo I").unwrap();
        assert_eq!(calculo_hit.note_id, note.meta.id);
        assert_eq!(calculo_hit.rel_path, "Matemática/Cálculo I.md");
        assert!(!calculo_hit.excerpt.is_empty());

        let body_hits = index.search_vault("limites", 10).unwrap();
        assert!(body_hits.iter().any(|h| h.note_id == note.meta.id));

        let n_hits = index.search_vault("ano", 10).unwrap();
        assert!(n_hits.iter().any(|h| h.note_id == note.meta.id));

        let nfd_hits = index.search_vault("Ca\u{0301}lculo", 10).unwrap();
        assert!(nfd_hits.iter().any(|h| h.note_id == note.meta.id));

        // Malformed FTS5 inputs and empty queries must never produce SQLite syntax errors.
        for bad in [
            "C++ OR (test\"",
            "\"unclosed",
            "AND OR NOT",
            "title:foo*",
            "***",
            "(((",
            "",
            "   ",
        ] {
            let res = index.search_vault(bad, 10);
            assert!(res.is_ok(), "query {bad:?} failed: {res:?}");
        }

        let empty_hits = index.search_vault("", 10).unwrap();
        assert!(empty_hits.iter().any(|h| h.note_id == note.meta.id));

        let literal_hits = index.search_vault("+++", 10).unwrap();
        assert!(literal_hits.iter().any(|h| h.note_id == note.meta.id));

        // Updating and removing a note keeps notes_fts in sync in the same transaction.
        let mut updated = note.clone();
        updated.meta.title = "Álgebra Lineal".to_string();
        updated.body = "Matrices y determinantes".to_string();
        index.upsert_note(&updated).unwrap();

        assert!(index.search_vault("integrales", 10).unwrap().is_empty());
        assert!(index
            .search_vault("algebra", 10)
            .unwrap()
            .iter()
            .any(|h| h.note_id == note.meta.id));

        index.remove_note_by_path(&updated.meta.rel_path).unwrap();
        assert!(index.search_vault("algebra", 10).unwrap().is_empty());
        assert!(index.get_rel_path_by_id(&note.meta.id).unwrap().is_none());
    }

    #[test]
    fn backlinks_resolve_both_stem_and_folder_qualified_links() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        init_or_load_vault(vault_dir.path(), app_data_dir.path()).unwrap();
        let db_path = index_db_path(app_data_dir.path(), vault_dir.path());

        let index = SqliteIndex::open_or_rebuild(&db_path, vault_dir.path()).unwrap();

        // Insert linking notes BEFORE target exists to verify dangling-link re-resolution.
        let note_a = make_note(
            "01JLINK000000000000000000A",
            "Indice.md",
            "Indice",
            "Repasar [[Clase 04]] antes del parcial del viernes.",
            false,
            "2026-12-20T10:00:00Z",
        );
        let note_b = make_note(
            "01JLINK000000000000000000B",
            "Resumen.md",
            "Resumen",
            "Enlace calificado hacia [[Docencia/Clase 04|la cuarta clase]] y [[Docencia/Clase 04#Ejercicios]].",
            false,
            "2026-12-20T11:00:00Z",
        );
        let note_c = make_note(
            "01JLINK000000000000000000C",
            "Otro.md",
            "Otro",
            "No debe coincidir [[Clase 04 Extra]].",
            false,
            "2026-12-20T09:00:00Z",
        );
        index.upsert_note(&note_a).unwrap();
        index.upsert_note(&note_b).unwrap();
        index.upsert_note(&note_c).unwrap();

        let clase04 = make_note(
            "01JTARGET00000000000000004",
            "Docencia/Clase 04.md",
            "Clase 04",
            "Self reference [[Clase 04]] should not appear as its own backlink.",
            true,
            "2026-12-20T12:00:00Z",
        );
        assert!(index.get_backlinks(&clase04.meta.id).unwrap().is_empty());

        // Inserting target must re-resolve dangling stem & folder-qualified links.
        index.upsert_note(&clase04).unwrap();

        let backlinks = index.get_backlinks(&clase04.meta.id).unwrap();
        let source_ids: Vec<&str> = backlinks.iter().map(|b| b.source_note_id.as_str()).collect();
        assert_eq!(source_ids, vec![note_b.meta.id.as_str(), note_a.meta.id.as_str()]);

        let hit_a = backlinks
            .iter()
            .find(|b| b.source_note_id == note_a.meta.id)
            .unwrap();
        assert_eq!(hit_a.source_rel_path, "Indice.md");
        assert_eq!(hit_a.source_title, "Indice");
        assert!(hit_a.excerpt.contains("[[Clase 04]]"));

        let hit_b = backlinks
            .iter()
            .find(|b| b.source_note_id == note_b.meta.id)
            .unwrap();
        assert_eq!(hit_b.source_rel_path, "Resumen.md");
        assert!(hit_b.excerpt.contains("Docencia/Clase 04"));

        // Moving target (same id, new rel_path) must clear old qualified links that no longer match.
        let mut clase04_moved = clase04.clone();
        clase04_moved.meta.rel_path = "Archivo/Clase 04.md".to_string();
        index.upsert_note(&clase04_moved).unwrap();
        let after_move = index.get_backlinks(&clase04.meta.id).unwrap();
        let after_move_ids: Vec<&str> =
            after_move.iter().map(|b| b.source_note_id.as_str()).collect();
        // Bare [[Clase 04]] still matches Archivo/Clase 04.md; old [[Docencia/Clase 04]] becomes dangling.
        assert_eq!(after_move_ids, vec![note_a.meta.id.as_str()]);

        // Removing target nulls incoming links; removing source deletes outgoing links.
        index.remove_note_by_path(&clase04_moved.meta.rel_path).unwrap();
        let conn = Connection::open(&db_path).unwrap();
        let resolved_to_deleted: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM links WHERE target_note_id = ?1",
                [&clase04.meta.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(resolved_to_deleted, 0);

        index.remove_note_by_path(&note_a.meta.rel_path).unwrap();
        let outgoing_from_a: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM links WHERE source_note_id = ?1",
                [&note_a.meta.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(outgoing_from_a, 0);
    }

    #[test]
    fn rebuild_after_deleting_index_db_restores_all_notes_and_links() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();

        let clase04 = make_note(
            "01JREBUILD0000000000000001",
            "Docencia/Clase 04.md",
            "Clase 04",
            "Derivadas parciales y gradiente.",
            true,
            "2099-01-01T14:00:00Z",
        );
        let indice = make_note(
            "01JREBUILD0000000000000002",
            "Indice.md",
            "Indice",
            "Ver [[Clase 04]] y [[Docencia/Clase 04#Gradiente]].",
            false,
            "2099-01-01T15:00:00Z",
        );
        write_vault_note(vault, &clase04.meta.rel_path, &clase04);
        write_vault_note(vault, &indice.meta.rel_path, &indice);

        // External note without YAML frontmatter should still be indexed with an in-memory id.
        fs::write(
            vault.join("Externa.md"),
            "# Nota Externa\n\nContenido sin frontmatter que enlaza a [[Clase 04]].\n",
        )
        .unwrap();
        // Files inside .flownotes/ and .tmp. files must be excluded from the index.
        fs::write(vault.join(".flownotes/ignorar.md"), "# Ignorar\n").unwrap();
        fs::write(vault.join("borrador.md.tmp.999"), "# Temp\n").unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault);
        assert!(!db_path.starts_with(vault));

        let first = SqliteIndex::open_or_rebuild(&db_path, vault).unwrap();
        let mode: String = {
            let conn = Connection::open(&db_path).unwrap();
            conn.query_row("PRAGMA journal_mode", [], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(mode.to_ascii_lowercase(), "wal");

        // Bienvenida.md + Clase 04.md + Indice.md + Externa.md = 4 notes.
        let first_recent = first.list_recent_notes(20).unwrap();
        assert_eq!(first_recent.len(), 4);
        assert_eq!(first_recent[0].id, indice.meta.id);
        assert_eq!(
            first.get_rel_path_by_id(&clase04.meta.id).unwrap().as_deref(),
            Some("Docencia/Clase 04.md")
        );
        assert_eq!(first.search_vault("parciales", 10).unwrap().len(), 1);
        assert_eq!(first.search_vault("gradiente", 10).unwrap().len(), 2);
        assert_eq!(first.search_vault("frontmatter", 10).unwrap().len(), 1);
        assert!(first.search_vault("Ignorar", 10).unwrap().is_empty());

        let first_backlinks = first.get_backlinks(&clase04.meta.id).unwrap();
        assert_eq!(first_backlinks.len(), 2);
        let first_favs = first.list_favorites().unwrap();
        assert!(first_favs.iter().any(|m| m.id == clase04.meta.id));
        assert!(first_favs.iter().any(|m| m.title == "Bienvenida"));

        drop(first);
        let _ = fs::remove_file(&db_path);
        let _ = fs::remove_file(db_path.with_file_name("index.db-wal"));
        let _ = fs::remove_file(db_path.with_file_name("index.db-shm"));
        assert!(!db_path.exists());

        let rebuilt = SqliteIndex::open_or_rebuild(&db_path, vault).unwrap();
        let rebuilt_recent = rebuilt.list_recent_notes(20).unwrap();
        assert_eq!(rebuilt_recent.len(), first_recent.len());
        assert_eq!(rebuilt.search_vault("parciales", 10).unwrap().len(), 1);
        assert_eq!(rebuilt.search_vault("gradiente", 10).unwrap().len(), 2);
        assert_eq!(
            rebuilt.get_backlinks(&clase04.meta.id).unwrap().len(),
            first_backlinks.len()
        );
        assert_eq!(rebuilt.list_favorites().unwrap().len(), first_favs.len());
        // External file on disk remains untouched (no id written to disk by reindex_all).
        let externa_raw = fs::read_to_string(vault.join("Externa.md")).unwrap();
        assert!(!externa_raw.starts_with("---\n"));
        assert_eq!(rebuilt.list_recent_notes(2).unwrap().len(), 2);

        // Corrupt DB file is automatically wiped and rebuilt from Vault files.
        drop(rebuilt);
        fs::write(&db_path, b"not a valid sqlite database").unwrap();
        let recovered = SqliteIndex::open_or_rebuild(&db_path, vault).unwrap();
        assert_eq!(recovered.list_recent_notes(20).unwrap().len(), 4);
        assert_eq!(
            recovered.get_backlinks(&clase04.meta.id).unwrap().len(),
            first_backlinks.len()
        );
    }

    #[test]
    fn unicode_and_emoji_wikilink_targets_do_not_panic_in_strip_md_ext() {
        assert_eq!(strip_md_ext("Ideas 💡"), "Ideas 💡");
        assert_eq!(strip_md_ext("📘"), "📘");
        assert_eq!(strip_md_ext("añó"), "añó");
        assert_eq!(strip_md_ext("caféé"), "caféé");
        assert_eq!(strip_md_ext("añó.MD"), "añó");
        assert_eq!(strip_md_ext("Ideas 💡.md"), "Ideas 💡");

        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();

        let source = make_note(
            "01JUNICODE0000000000000001",
            "Origen.md",
            "Origen",
            "Ver [[Ideas 💡]], [[📘]], [[añó]] y [[caféé]].",
            false,
            "2026-12-20T12:00:00Z",
        );
        let target_emoji = make_note(
            "01JUNICODE0000000000000002",
            "Ideas 💡.md",
            "Ideas 💡",
            "Notas con emoji.",
            false,
            "2026-12-20T12:01:00Z",
        );
        let target_spanish = make_note(
            "01JUNICODE0000000000000003",
            "añó.md",
            "añó",
            "Notas con eñe y tilde.",
            false,
            "2026-12-20T12:02:00Z",
        );
        write_vault_note(vault, &source.meta.rel_path, &source);
        write_vault_note(vault, &target_emoji.meta.rel_path, &target_emoji);
        write_vault_note(vault, &target_spanish.meta.rel_path, &target_spanish);

        let db_path = index_db_path(app_data_dir.path(), vault);
        let index = SqliteIndex::open_or_rebuild(&db_path, vault).unwrap();
        assert_eq!(index.get_backlinks(&target_emoji.meta.id).unwrap().len(), 1);
        assert_eq!(index.get_backlinks(&target_spanish.meta.id).unwrap().len(), 1);

        // Also exercise upsert_note directly with Unicode/emoji wikilinks.
        index.upsert_note(&source).unwrap();
        assert_eq!(index.get_backlinks(&target_emoji.meta.id).unwrap().len(), 1);
        assert_eq!(index.get_backlinks(&target_spanish.meta.id).unwrap().len(), 1);
    }

    #[test]
    fn upsert_note_and_reindex_all_produce_identical_content_hash_and_sync_mtime() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();

        let note = make_note(
            "01JHASH0000000000000000001",
            "HashTest.md",
            "Prueba de Hash",
            "Cuerpo de prueba con contenido idéntico.",
            true,
            "2026-12-20T12:00:00Z",
        );
        write_vault_note(vault, &note.meta.rel_path, &note);

        let db_path = index_db_path(app_data_dir.path(), vault);
        let index = SqliteIndex::open_or_rebuild(&db_path, vault).unwrap();

        let conn = Connection::open(&db_path).unwrap();
        let query_hash_and_mtime = || -> (String, i64) {
            conn.query_row(
                "SELECT content_hash, mtime_ns FROM notes WHERE id = ?1",
                [&note.meta.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
        };

        // reindex_all -> upsert_note must keep the exact same content_hash, and upsert_note updates mtime_ns.
        let (hash_after_reindex_1, mtime_after_reindex_1) = query_hash_and_mtime();
        assert!(mtime_after_reindex_1 > 0);

        index.upsert_note(&note).unwrap();
        let (hash_after_upsert, mtime_after_upsert) = query_hash_and_mtime();
        assert_eq!(hash_after_upsert, hash_after_reindex_1);
        assert_eq!(mtime_after_upsert, 0);

        // upsert_note_with_mtime updates mtime_ns on conflict too.
        index.upsert_note_with_mtime(&note, 123_456_789).unwrap();
        let (hash_after_upsert_mtime, mtime_after_upsert_mtime) = query_hash_and_mtime();
        assert_eq!(hash_after_upsert_mtime, hash_after_reindex_1);
        assert_eq!(mtime_after_upsert_mtime, 123_456_789);

        // upsert_note -> reindex_all must also yield the exact same content_hash.
        index.reindex_all(vault).unwrap();
        let (hash_after_reindex_2, _) = query_hash_and_mtime();
        assert_eq!(hash_after_reindex_2, hash_after_upsert);
    }

    fn make_ics_event_resource(
        uid: &str,
        summary: &str,
        description: &str,
        body_md: &str,
        location: Option<&str>,
        categories: &[&str],
        dtstart: Option<crate::calendar_ics::IcsDateTime>,
        dtend: Option<crate::calendar_ics::IcsDateTime>,
        rrule: Option<&str>,
    ) -> crate::calendar_ics::ParsedCalendarResource {
        let mut master = crate::calendar_ics::ParsedComponent::new_empty(
            crate::calendar_models::CalendarItemKind::Vevent,
            uid.to_string(),
        );
        master.summary = summary.to_string();
        master.description = description.to_string();
        master.body_md = body_md.to_string();
        master.location = location.map(str::to_string);
        master.categories = categories.iter().map(|s| (*s).to_string()).collect();
        master.dtstart = dtstart;
        master.dtend = dtend;
        master.rrule = rrule.map(str::to_string);
        crate::calendar_ics::ParsedCalendarResource {
            uid: uid.to_string(),
            master,
            overrides: Vec::new(),
            vtimezones: Vec::new(),
            extra_components: Vec::new(),
            cal_extra_props: Vec::new(),
        }
    }

    fn make_ics_todo_resource(
        uid: &str,
        summary: &str,
        description: &str,
        body_md: &str,
        dtstart: Option<crate::calendar_ics::IcsDateTime>,
        due: Option<crate::calendar_ics::IcsDateTime>,
        status: &str,
        rrule: Option<&str>,
        related_to_uid: Option<&str>,
        source_note_id: Option<&str>,
        note_ids: &[&str],
    ) -> crate::calendar_ics::ParsedCalendarResource {
        let mut master = crate::calendar_ics::ParsedComponent::new_empty(
            crate::calendar_models::CalendarItemKind::Vtodo,
            uid.to_string(),
        );
        master.summary = summary.to_string();
        master.description = description.to_string();
        master.body_md = body_md.to_string();
        master.dtstart = dtstart;
        master.due = due;
        master.status = status.to_string();
        master.rrule = rrule.map(str::to_string);
        master.related_to_uid = related_to_uid.map(str::to_string);
        master.source_note_id = source_note_id.map(str::to_string);
        master.note_ids = note_ids.iter().map(|s| (*s).to_string()).collect();
        crate::calendar_ics::ParsedCalendarResource {
            uid: uid.to_string(),
            master,
            overrides: Vec::new(),
            vtimezones: Vec::new(),
            extra_components: Vec::new(),
            cal_extra_props: Vec::new(),
        }
    }

    #[test]
    fn schema_v2_rebuilds_from_v1_and_indexes_calendars_fts_accent_insensitive() {
        use crate::calendar_ics::{serialize_ics_resource, IcsDateTime};
        use crate::calendar_models::CalendarItemKind;
        use crate::calendar_store::init_or_load_calendars;
        use chrono::{NaiveDate, TimeZone, Utc};

        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();
        init_or_load_calendars(vault).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault);
        fs::create_dir_all(db_path.parent().unwrap()).unwrap();
        // Seed a legacy v1 SQLite database before opening with v2 code.
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO schema_meta (key, value) VALUES ('schema_version', '1');
                 CREATE TABLE notes (
                     id TEXT PRIMARY KEY, path TEXT UNIQUE NOT NULL, rel_stem TEXT NOT NULL,
                     rel_stem_key TEXT NOT NULL, bare_stem TEXT NOT NULL, bare_stem_key TEXT NOT NULL,
                     title TEXT NOT NULL, icon TEXT, cover TEXT, tags_json TEXT NOT NULL DEFAULT '[]',
                     favorite INTEGER NOT NULL DEFAULT 0, full_width INTEGER NOT NULL DEFAULT 0,
                     font_style TEXT NOT NULL DEFAULT 'sans', created_at TEXT NOT NULL,
                     updated_at TEXT NOT NULL, mtime_ns INTEGER NOT NULL DEFAULT 0,
                     content_hash TEXT NOT NULL DEFAULT '', body_text TEXT NOT NULL DEFAULT ''
                 );
                 INSERT INTO notes (id, path, rel_stem, rel_stem_key, bare_stem, bare_stem_key, title, created_at, updated_at)
                 VALUES ('STALE_V1', 'Vieja.md', 'Vieja', 'vieja', 'Vieja', 'vieja', 'Vieja', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');",
            )
            .unwrap();
        }

        // Put a real calendar event on disk before rebuilding from v1 -> v2.
        let t_start = Utc.with_ymd_and_hms(2026, 12, 22, 14, 0, 0).unwrap();
        let t_end = Utc.with_ymd_and_hms(2026, 12, 22, 16, 0, 0).unwrap();
        let calculo = make_ics_event_resource(
            "calc-1@flownotes.local",
            "Cálculo I",
            "Clase de límites e integrales",
            "Clase de límites e integrales",
            Some("Aula 204"),
            &["Docencia", "Matemática"],
            Some(IcsDateTime::Utc(t_start)),
            Some(IcsDateTime::Utc(t_end)),
            Some("FREQ=WEEKLY;BYDAY=MO,WE,FR"),
        );
        let calculo_rel = ".flownotes/calendars/docencia/calc-1@flownotes.local.ics";
        fs::create_dir_all(vault.join(".flownotes/calendars/docencia")).unwrap();
        fs::create_dir_all(vault.join(".flownotes/calendars/estudio")).unwrap();
        fs::write(vault.join(calculo_rel), serialize_ics_resource(&calculo).unwrap()).unwrap();

        let unscheduled = make_ics_todo_resource(
            "todo-free@flownotes.local",
            "Leer artículo sin fecha",
            "Pendiente",
            "Pendiente",
            None,
            None,
            "NEEDS-ACTION",
            None,
            Some("calc-1@flownotes.local"),
            Some("01JNOTE000000000000000001"),
            &[],
        );
        let free_rel = ".flownotes/calendars/estudio/todo-free@flownotes.local.ics";
        fs::write(vault.join(free_rel), serialize_ics_resource(&unscheduled).unwrap()).unwrap();

        let overdue_due = Utc.with_ymd_and_hms(2026, 12, 20, 12, 0, 0).unwrap();
        let overdue = make_ics_todo_resource(
            "todo-overdue@flownotes.local",
            "Entregar laboratorio",
            "Urgente",
            "Urgente",
            None,
            Some(IcsDateTime::Utc(overdue_due)),
            "NEEDS-ACTION",
            None,
            None,
            None,
            &[],
        );
        let overdue_rel = ".flownotes/calendars/estudio/todo-overdue@flownotes.local.ics";
        fs::write(vault.join(overdue_rel), serialize_ics_resource(&overdue).unwrap()).unwrap();

        let completed_overdue = make_ics_todo_resource(
            "todo-done@flownotes.local",
            "Tarea completada",
            "",
            "",
            None,
            Some(IcsDateTime::Utc(overdue_due)),
            "COMPLETED",
            None,
            None,
            None,
            &[],
        );
        let done_rel = ".flownotes/calendars/estudio/todo-done@flownotes.local.ics";
        fs::write(vault.join(done_rel), serialize_ics_resource(&completed_overdue).unwrap()).unwrap();

        let allday = make_ics_event_resource(
            "ev-day@flownotes.local",
            "Feriado nacional",
            "",
            "",
            None,
            &[],
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 25).unwrap())),
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 26).unwrap())),
            None,
        );
        let allday_rel = ".flownotes/calendars/personal/ev-day@flownotes.local.ics";
        fs::write(vault.join(allday_rel), serialize_ics_resource(&allday).unwrap()).unwrap();

        let index = SqliteIndex::open_or_rebuild(&db_path, vault).unwrap();

        // Confirm schema_version bumped to "2", stale v1 row dropped, and all 5 tables + 7 indexes exist.
        let conn = Connection::open(&db_path).unwrap();
        let ver: String = conn
            .query_row("SELECT value FROM schema_meta WHERE key = 'schema_version'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ver, "2");
        assert!(index.get_rel_path_by_id("STALE_V1").unwrap().is_none());

        for table in [
            "calendars",
            "calendar_items",
            "calendar_items_fts",
            "calendar_note_links",
            "fired_alarms",
        ] {
            let exists: i64 = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
                    [table],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(exists, 1, "missing table {table}");
        }
        for idx_name in [
            "idx_cal_items_cal_kind",
            "idx_cal_items_dtstart",
            "idx_cal_items_due",
            "idx_cal_items_rrule",
            "idx_cal_items_related",
            "idx_cal_items_source_note",
            "idx_cal_note_links_note",
        ] {
            let exists: i64 = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?1)",
                    [idx_name],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(exists, 1, "missing index {idx_name}");
        }

        // Accent-insensitive FTS5 search: "calculo" finds "Cálculo I".
        let hits = index.search_calendar_items("calculo", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].uid, "calc-1@flownotes.local");
        assert_eq!(hits[0].calendar_id, "docencia");
        assert_eq!(hits[0].kind, CalendarItemKind::Vevent);
        assert_eq!(hits[0].summary, "Cálculo I");
        assert!(hits[0].is_recurring);

        // Searches description, location, categories, and malformed queries safely.
        assert_eq!(index.search_calendar_items("limites", 10).unwrap().len(), 1);
        assert_eq!(index.search_calendar_items("matematica", 10).unwrap().len(), 1);
        assert_eq!(index.search_calendar_items("Aula 204", 10).unwrap().len(), 1);
        for bad in ["\"unclosed", "AND OR NOT", "C++*", ""] {
            assert!(index.search_calendar_items(bad, 10).is_ok());
        }

        // Location & owner map helpers.
        assert_eq!(
            index.get_calendar_item_location("calc-1@flownotes.local").unwrap(),
            Some(("docencia".to_string(), calculo_rel.to_string()))
        );
        let owners = index.list_all_calendar_owners().unwrap();
        assert_eq!(owners.len(), 5);

        // Range query includes recurring + overlapping events, excludes unscheduled.
        let r_start = Utc.with_ymd_and_hms(2026, 12, 24, 0, 0, 0).unwrap().timestamp();
        let r_end = Utc.with_ymd_and_hms(2026, 12, 26, 0, 0, 0).unwrap().timestamp();
        let in_range = index.list_calendar_item_rel_paths_for_range(None, r_start, r_end).unwrap();
        let rels: Vec<&str> = in_range.iter().map(|(_, p)| p.as_str()).collect();
        assert!(rels.contains(&calculo_rel));
        assert!(rels.contains(&allday_rel));
        assert!(!rels.contains(&free_rel));

        assert!(index
            .list_calendar_item_rel_paths_for_range(Some(&[]), r_start, r_end)
            .unwrap()
            .is_empty());

        // Unscheduled, overdue, child, and source note queries.
        assert_eq!(
            index.list_unscheduled_task_paths(None).unwrap(),
            vec![("estudio".to_string(), free_rel.to_string())]
        );
        let now_utc = Utc.with_ymd_and_hms(2026, 12, 21, 0, 0, 0).unwrap().timestamp();
        assert_eq!(
            index.list_overdue_task_paths(None, now_utc).unwrap(),
            vec![("estudio".to_string(), overdue_rel.to_string())]
        );
        assert_eq!(
            index.list_child_task_paths("calc-1@flownotes.local").unwrap(),
            vec![("estudio".to_string(), free_rel.to_string())]
        );
        assert_eq!(
            index.list_source_task_uids_for_note("01JNOTE000000000000000001").unwrap(),
            vec!["todo-free@flownotes.local".to_string()]
        );

        // Removing by rel_path cleans calendar_items and calendar_items_fts.
        assert_eq!(
            index.remove_calendar_item_by_rel_path(calculo_rel).unwrap(),
            Some("calc-1@flownotes.local".to_string())
        );
        assert!(index.search_calendar_items("calculo", 10).unwrap().is_empty());
        assert!(index.remove_calendar_item_by_rel_path(calculo_rel).unwrap().is_none());
    }

    #[test]
    fn external_duplicate_uid_collision_picks_lexicographically_first_path() {
        use crate::calendar_ics::{serialize_ics_resource, IcsDateTime};
        use crate::calendar_store::init_or_load_calendars;
        use chrono::NaiveDate;

        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();
        init_or_load_calendars(vault).unwrap();

        let shared_uid = "dup-uid@flownotes.local";
        let winner = make_ics_event_resource(
            shared_uid,
            "Ganador lexicográfico",
            "",
            "",
            None,
            &[],
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 22).unwrap())),
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 23).unwrap())),
            None,
        );
        let loser = make_ics_event_resource(
            shared_uid,
            "Perdedor tardío",
            "",
            "",
            None,
            &[],
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 22).unwrap())),
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 23).unwrap())),
            None,
        );

        let winner_rel = ".flownotes/calendars/estudio/a-copy.ics";
        let loser_rel = ".flownotes/calendars/personal/z-copy.ics";
        fs::create_dir_all(vault.join(".flownotes/calendars/estudio")).unwrap();
        fs::create_dir_all(vault.join(".flownotes/calendars/docencia")).unwrap();
        fs::write(vault.join(winner_rel), serialize_ics_resource(&winner).unwrap()).unwrap();
        fs::write(vault.join(loser_rel), serialize_ics_resource(&loser).unwrap()).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault);
        let index = SqliteIndex::open_or_rebuild(&db_path, vault).unwrap();
        index.reindex_all_calendars(vault).unwrap();

        assert_eq!(
            index.get_calendar_item_location(shared_uid).unwrap(),
            Some(("estudio".to_string(), winner_rel.to_string()))
        );
        let hits = index.search_calendar_items("ganador", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert!(index.search_calendar_items("perdedor", 10).unwrap().is_empty());

        // Incremental upsert from a lexicographically later path must NOT steal ownership.
        let stolen = index
            .upsert_calendar_resource("personal", loser_rel, 999, &loser, "")
            .unwrap();
        assert!(!stolen);
        assert_eq!(
            index.get_calendar_item_location(shared_uid).unwrap(),
            Some(("estudio".to_string(), winner_rel.to_string()))
        );

        // Incremental upsert from a lexicographically earlier path supersedes deterministically.
        let earlier_rel = ".flownotes/calendars/docencia/0-first.ics";
        let earlier = make_ics_event_resource(
            shared_uid,
            "Aún más temprano",
            "",
            "",
            None,
            &[],
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 22).unwrap())),
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 23).unwrap())),
            None,
        );
        let took_over = index
            .upsert_calendar_resource("docencia", earlier_rel, 1000, &earlier, "")
            .unwrap();
        assert!(took_over);
        assert_eq!(
            index.get_calendar_item_location(shared_uid).unwrap(),
            Some(("docencia".to_string(), earlier_rel.to_string()))
        );
    }

    #[test]
    fn calendar_note_links_tracks_source_embed_and_wikilinks_from_body_md() {
        use crate::calendar_ics::IcsDateTime;
        use chrono::NaiveDate;

        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault);
        let index = SqliteIndex::open_or_rebuild(&db_path, vault).unwrap();

        let src_note = make_note(
            "01JSRC00000000000000000001",
            "Docencia/Origen.md",
            "Origen",
            "Checklist origen",
            false,
            "2026-12-20T10:00:00Z",
        );
        let embed_note = make_note(
            "01JEMB00000000000000000002",
            "Docencia/Clase.md",
            "Clase",
            "Evento embebido",
            false,
            "2026-12-20T11:00:00Z",
        );
        let wiki_note = make_note(
            "01JWIK00000000000000000003",
            "Referencias/Libro.md",
            "Libro",
            "Bibliografía",
            false,
            "2026-12-20T12:00:00Z",
        );
        index.upsert_note(&src_note).unwrap();
        index.upsert_note(&embed_note).unwrap();
        index.upsert_note(&wiki_note).unwrap();

        let missing_note_id = "01JMISSING0000000000000099";
        let todo_body = "Revisar [[Referencias/Libro|el libro]], [[Origen]] y [[NoExiste]].";
        let todo = make_ics_todo_resource(
            "todo-links@flownotes.local",
            "Preparar guía",
            "",
            todo_body,
            None,
            None,
            "NEEDS-ACTION",
            None,
            None,
            Some(&src_note.meta.id),
            &[missing_note_id],
        );
        assert!(index
            .upsert_calendar_resource(
                "docencia",
                ".flownotes/calendars/docencia/todo-links@flownotes.local.ics",
                100,
                &todo,
                todo_body,
            )
            .unwrap());

        let ev_body = "Ver material en [[Libro#Capítulo 2]].";
        let mut ev = make_ics_event_resource(
            "ev-links@flownotes.local",
            "Clase semanal",
            "",
            ev_body,
            None,
            &[],
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 22).unwrap())),
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 23).unwrap())),
            None,
        );
        ev.master.note_ids = vec![embed_note.meta.id.clone()];
        assert!(index
            .upsert_calendar_resource(
                "docencia",
                ".flownotes/calendars/docencia/ev-links@flownotes.local.ics",
                100,
                &ev,
                ev_body,
            )
            .unwrap());

        let conn = Connection::open(&db_path).unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT item_uid, note_id, role FROM calendar_note_links ORDER BY item_uid, role, note_id",
            )
            .unwrap();
        let links: Vec<(String, String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(
            links,
            vec![
                (
                    "ev-links@flownotes.local".to_string(),
                    embed_note.meta.id.clone(),
                    "embed".to_string(),
                ),
                (
                    "ev-links@flownotes.local".to_string(),
                    wiki_note.meta.id.clone(),
                    "linked".to_string(),
                ),
                (
                    "todo-links@flownotes.local".to_string(),
                    missing_note_id.to_string(),
                    "linked".to_string(),
                ),
                (
                    "todo-links@flownotes.local".to_string(),
                    src_note.meta.id.clone(),
                    "linked".to_string(),
                ),
                (
                    "todo-links@flownotes.local".to_string(),
                    wiki_note.meta.id.clone(),
                    "linked".to_string(),
                ),
                (
                    "todo-links@flownotes.local".to_string(),
                    src_note.meta.id.clone(),
                    "source".to_string(),
                ),
            ]
        );

        // get_note_calendar_items deduplicates items that hold multiple roles for the same note.
        let src_items = index.get_note_calendar_items(&src_note.meta.id).unwrap();
        assert_eq!(src_items.len(), 1);
        assert_eq!(src_items[0].uid, "todo-links@flownotes.local");

        let wiki_items = index.get_note_calendar_items(&wiki_note.meta.id).unwrap();
        assert_eq!(wiki_items.len(), 2);

        let embed_items = index.get_note_calendar_items(&embed_note.meta.id).unwrap();
        assert_eq!(embed_items.len(), 1);
        assert_eq!(embed_items[0].uid, "ev-links@flownotes.local");
    }

    #[test]
    fn fired_alarms_deduplicates_keys() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault);
        let index = SqliteIndex::open_or_rebuild(&db_path, vault).unwrap();

        let key = "ev-1@flownotes.local|2026-12-22T14:00:00Z|-PT15M";
        assert!(!index.is_alarm_fired(key).unwrap());
        index.mark_alarm_fired(key, 1_797_947_100).unwrap();
        assert!(index.is_alarm_fired(key).unwrap());

        // Marking the same key again is a no-op and preserves original timestamp.
        index.mark_alarm_fired(key, 1_797_999_999).unwrap();
        let conn = Connection::open(&db_path).unwrap();
        let ts: i64 = conn
            .query_row(
                "SELECT fired_at_utc FROM fired_alarms WHERE alarm_key = ?1",
                [key],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(ts, 1_797_947_100);

        // Reindexing calendars preserves fired_alarms.
        index.reindex_all_calendars(vault).unwrap();
        assert!(index.is_alarm_fired(key).unwrap());
    }

    #[test]
    fn malformed_calendars_json_preserves_existing_calendars_table() {
        use crate::calendar_ics::IcsDateTime;
        use crate::calendar_store::{init_or_load_calendars, CALENDARS_REL_PATH};
        use chrono::NaiveDate;

        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();
        init_or_load_calendars(vault).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault);
        let index = SqliteIndex::open_or_rebuild(&db_path, vault).unwrap();

        let conn = Connection::open(&db_path).unwrap();
        let count_cals = || -> i64 {
            conn.query_row("SELECT COUNT(*) FROM calendars", [], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(count_cals(), 1);

        // Corrupt calendars.json: sync_calendars_catalog must return Err and keep existing rows.
        fs::write(vault.join(CALENDARS_REL_PATH), "{ invalid json").unwrap();
        assert!(index.sync_calendars_catalog(vault).is_err());
        assert_eq!(count_cals(), 1);

        // reindex_all_calendars must also preserve existing calendars rows when calendars.json is malformed.
        index.reindex_all_calendars(vault).unwrap();
        assert_eq!(count_cals(), 1);

        // Prefix removal clears docencia/ strictly without touching sibling docencia2/.
        let d_ev = make_ics_event_resource(
            "d1@flownotes.local",
            "Clase docencia",
            "",
            "",
            None,
            &[],
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 22).unwrap())),
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 23).unwrap())),
            None,
        );
        let d2_ev = make_ics_event_resource(
            "d2@flownotes.local",
            "Clase docencia 2",
            "",
            "",
            None,
            &[],
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 22).unwrap())),
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 23).unwrap())),
            None,
        );
        index
            .upsert_calendar_resource("docencia", ".flownotes/calendars/docencia/d1.ics", 1, &d_ev, "")
            .unwrap();
        index
            .upsert_calendar_resource("docencia2", ".flownotes/calendars/docencia2/d2.ics", 1, &d2_ev, "")
            .unwrap();
        let removed = index
            .remove_calendar_items_under_prefix(".flownotes/calendars/docencia")
            .unwrap();
        assert_eq!(
            removed,
            vec![(
                "docencia".to_string(),
                "d1@flownotes.local".to_string(),
                ".flownotes/calendars/docencia/d1.ics".to_string(),
            )]
        );
        assert!(index.get_calendar_item_location("d1@flownotes.local").unwrap().is_none());
        assert_eq!(
            index.get_calendar_item_location("d2@flownotes.local").unwrap(),
            Some(("docencia2".to_string(), ".flownotes/calendars/docencia2/d2.ics".to_string()))
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_calendars_dir_preserves_existing_calendar_rows() {
        use crate::calendar_ics::{serialize_ics_resource, IcsDateTime};
        use crate::calendar_store::init_or_load_calendars;
        use chrono::NaiveDate;

        let vault_dir = TempDir::new().unwrap();
        let outside_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();
        init_or_load_calendars(vault).unwrap();

        let existing = make_ics_todo_resource(
            "keep-me@flownotes.local",
            "Evento conservado",
            "Importante",
            "Importante",
            None,
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 22).unwrap())),
            "NEEDS-ACTION",
            None,
            None,
            Some("01JKEEPNOTE000000000000001"),
            &[],
        );
        let keep_rel = ".flownotes/calendars/docencia/keep-me@flownotes.local.ics";
        fs::create_dir_all(vault.join(".flownotes/calendars/docencia")).unwrap();
        fs::write(vault.join(keep_rel), serialize_ics_resource(&existing).unwrap()).unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault);
        let index = SqliteIndex::open_or_rebuild(&db_path, vault).unwrap();
        assert!(index.get_calendar_item_location("keep-me@flownotes.local").unwrap().is_some());
        assert_eq!(index.search_calendar_items("conservado", 10).unwrap().len(), 1);
        assert_eq!(
            index.get_note_calendar_items("01JKEEPNOTE000000000000001").unwrap().len(),
            1
        );

        // Replace .flownotes/calendars with a symlink pointing outside the Vault.
        let outside_cals = outside_dir.path().join("calendars");
        fs::create_dir_all(outside_cals.join("personal")).unwrap();
        let ext_ev = make_ics_event_resource(
            "ext-sym@outside",
            "Externo oculto",
            "",
            "",
            None,
            &[],
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 22).unwrap())),
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 23).unwrap())),
            None,
        );
        fs::write(
            outside_cals.join("personal/ext.ics"),
            serialize_ics_resource(&ext_ev).unwrap(),
        )
        .unwrap();

        let cals_dir = vault.join(".flownotes/calendars");
        fs::remove_dir_all(&cals_dir).unwrap();
        std::os::unix::fs::symlink(&outside_cals, &cals_dir).unwrap();

        index.reindex_all_calendars(vault).unwrap();

        // All prior calendar tables/rows remain intact and symlinked items are not indexed.
        let conn = Connection::open(&db_path).unwrap();
        let cal_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM calendars", [], |r| r.get(0))
            .unwrap();
        assert_eq!(cal_count, 1);
        assert_eq!(
            index.get_calendar_item_location("keep-me@flownotes.local").unwrap(),
            Some(("docencia".to_string(), keep_rel.to_string()))
        );
        assert_eq!(index.search_calendar_items("conservado", 10).unwrap().len(), 1);
        assert_eq!(
            index.get_note_calendar_items("01JKEEPNOTE000000000000001").unwrap().len(),
            1
        );
        assert!(index.get_calendar_item_location("ext-sym@outside").unwrap().is_none());
    }

    #[test]
    fn regular_file_at_calendars_dir_preserves_rows_and_empty_uid_is_skipped() {
        use crate::calendar_ics::{serialize_ics_resource, IcsDateTime};
        use crate::calendar_store::init_or_load_calendars;
        use chrono::NaiveDate;

        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        init_or_load_vault(vault, app_data_dir.path()).unwrap();
        init_or_load_calendars(vault).unwrap();

        // Write valid sibling .ics plus empty-UID and whitespace-UID .ics files.
        let valid_ev = make_ics_event_resource(
            "valid-sibling@fn",
            "Evento válido",
            "Detalle",
            "Detalle",
            None,
            &[],
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 22).unwrap())),
            Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 23).unwrap())),
            None,
        );
        let cal_dir = vault.join(".flownotes/calendars/docencia");
        fs::create_dir_all(&cal_dir).unwrap();
        fs::write(
            cal_dir.join("z-valid.ics"),
            serialize_ics_resource(&valid_ev).unwrap(),
        )
        .unwrap();
        fs::write(
            cal_dir.join("a-empty-uid.ics"),
            "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:   \r\nDTSTART;VALUE=DATE:20261222\r\nDTEND;VALUE=DATE:20261223\r\nSUMMARY:Sin UID\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
        )
        .unwrap();

        let db_path = index_db_path(app_data_dir.path(), vault);
        let index = SqliteIndex::open_or_rebuild(&db_path, vault).unwrap();
        index.reindex_all_calendars(vault).unwrap();

        assert_eq!(
            index.get_calendar_item_location("valid-sibling@fn").unwrap(),
            Some((
                "docencia".to_string(),
                ".flownotes/calendars/docencia/z-valid.ics".to_string()
            ))
        );
        assert_eq!(index.search_calendar_items("válido", 10).unwrap().len(), 1);

        // Replace .flownotes/calendars with a regular file -> existing rows must be preserved.
        let cals_path = vault.join(".flownotes/calendars");
        fs::remove_dir_all(&cals_path).unwrap();
        fs::write(&cals_path, "not a directory").unwrap();

        index.reindex_all_calendars(vault).unwrap();

        let conn = Connection::open(&db_path).unwrap();
        let cal_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM calendars", [], |r| r.get(0))
            .unwrap();
        assert_eq!(cal_count, 1);
        assert_eq!(
            index.get_calendar_item_location("valid-sibling@fn").unwrap(),
            Some((
                "docencia".to_string(),
                ".flownotes/calendars/docencia/z-valid.ics".to_string()
            ))
        );
        assert_eq!(index.search_calendar_items("válido", 10).unwrap().len(), 1);
    }
}
