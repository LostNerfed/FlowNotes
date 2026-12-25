use crate::atomic_fs::write_atomic;
use crate::error::AppError;
use crate::frontmatter::{parse_markdown_note, serialize_markdown_note};
use crate::models::{HistorySnapshotMeta, NoteDocument, NoteMeta};
use chrono::{DateTime, SecondsFormat, Utc};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Component, Path, PathBuf};

const FLOWNOTES_DIR: &str = ".flownotes";
const HISTORY_DIR: &str = ".flownotes/history";
pub const SNAPSHOT_INTERVAL_MS: i64 = 300_000;
pub const MAX_SNAPSHOTS_PER_NOTE: usize = 30;

struct SnapshotEntry {
    meta: HistorySnapshotMeta,
    ms: i64,
    seq: u64,
    path: PathBuf,
}

fn is_tmp_name(name: &str) -> bool {
    name.contains(".tmp.")
}

fn is_windows_drive_prefix(seg: &str) -> bool {
    let bytes = seg.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

fn sha256_bytes(bytes: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher.finalize().into()
}

fn now_rfc3339() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn format_timestamp_ms(ms: i64) -> String {
    DateTime::from_timestamp_millis(ms)
        .unwrap_or_else(Utc::now)
        .to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn validate_segment(raw: &str, label: &str) -> Result<String, AppError> {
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

fn verify_within_dir(root: &Path, candidate: &Path, msg: &str) -> Result<(), AppError> {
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

fn verify_history_dir_within_vault(vault_path: &Path, note_dir: &Path) -> Result<(), AppError> {
    let flownotes_dir = vault_path.join(FLOWNOTES_DIR);
    let history_root = vault_path.join(HISTORY_DIR);
    verify_within_dir(
        vault_path,
        &flownotes_dir,
        "El directorio de historial escapa del Vault",
    )?;
    verify_within_dir(
        vault_path,
        &history_root,
        "El directorio de historial escapa del Vault",
    )?;
    verify_within_dir(
        vault_path,
        note_dir,
        "El directorio de historial escapa del Vault",
    )?;
    verify_within_dir(
        &history_root,
        note_dir,
        "El directorio de historial escapa del Vault",
    )?;
    Ok(())
}

fn resolve_note_history_dir(vault_path: &Path, note_id: &str) -> Result<(String, PathBuf), AppError> {
    let clean_id = validate_segment(note_id, "ID de nota")?;
    let history_root = vault_path.join(HISTORY_DIR);
    let note_dir = history_root.join(&clean_id);
    verify_history_dir_within_vault(vault_path, &note_dir)?;
    Ok((clean_id, note_dir))
}

fn resolve_safe_note_rel(vault_path: &Path, rel_path: &str) -> Result<(String, PathBuf), AppError> {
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
        return Err(AppError::InvalidInput(
            "No se permite acceder a la carpeta interna .flownotes".to_string(),
        ));
    }

    let norm = parts.join("/");
    let mut abs = vault_path.to_path_buf();
    for part in &parts {
        abs.push(part);
    }
    verify_within_dir(vault_path, &abs, "La ruta escapa del Vault")?;
    let is_md = abs
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("md"))
        .unwrap_or(false);
    if !is_md {
        return Err(AppError::InvalidInput(
            "Solo se pueden restaurar versiones de notas Markdown (.md)".to_string(),
        ));
    }
    Ok((norm, abs))
}

fn parse_snapshot_key(stem: &str) -> (i64, u64) {
    if let Some((ms_str, seq_str)) = stem.rsplit_once('-') {
        if let (Ok(ms), Ok(seq)) = (ms_str.parse::<i64>(), seq_str.parse::<u64>()) {
            return (ms, seq);
        }
    }
    if let Ok(ms) = stem.parse::<i64>() {
        return (ms, 0);
    }
    (0, 0)
}

fn read_snapshot_entries(note_id: &str, note_dir: &Path) -> Result<Vec<SnapshotEntry>, AppError> {
    if !note_dir.exists() {
        return Ok(Vec::new());
    }

    let mut entries = Vec::new();
    for dir_entry in fs::read_dir(note_dir)? {
        let dir_entry = dir_entry?;
        let path = dir_entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if is_tmp_name(name) || !dir_entry.file_type()?.is_file() {
            continue;
        }
        let is_md = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("md"))
            .unwrap_or(false);
        if !is_md {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let (ms, seq) = parse_snapshot_key(stem);
        let size_bytes = dir_entry.metadata()?.len();
        entries.push(SnapshotEntry {
            meta: HistorySnapshotMeta {
                id: stem.to_string(),
                note_id: note_id.to_string(),
                created_at: format_timestamp_ms(ms),
                size_bytes,
            },
            ms,
            seq,
            path,
        });
    }

    entries.sort_by(|a, b| {
        b.ms.cmp(&a.ms)
            .then_with(|| b.seq.cmp(&a.seq))
            .then_with(|| b.meta.id.cmp(&a.meta.id))
    });
    Ok(entries)
}

fn choose_unique_snapshot_path(note_dir: &Path, now_ms: i64) -> (String, PathBuf) {
    let base_id = now_ms.to_string();
    let first = note_dir.join(format!("{base_id}.md"));
    if !first.exists() {
        return (base_id, first);
    }

    let mut seq: u64 = 1;
    loop {
        let candidate_id = format!("{now_ms}-{seq}");
        let candidate = note_dir.join(format!("{candidate_id}.md"));
        if !candidate.exists() {
            return (candidate_id, candidate);
        }
        seq += 1;
    }
}

/// Records a Markdown snapshot under `.flownotes/history/<note_id>/<unix_ms>.md` if the
/// content SHA-256 differs from the latest snapshot and either `force` is `true`, no
/// snapshot exists yet, or at least `300_000 ms` have elapsed since the latest snapshot.
/// Keeps at most `30` snapshots per `note_id`.
pub fn maybe_record_snapshot(
    vault_path: &Path,
    note_id: &str,
    raw_markdown: &str,
    force: bool,
    now_ms: i64,
) -> Result<Option<HistorySnapshotMeta>, AppError> {
    let (clean_id, note_dir) = resolve_note_history_dir(vault_path, note_id)?;
    let existing = read_snapshot_entries(&clean_id, &note_dir)?;
    let new_hash = sha256_bytes(raw_markdown.as_bytes());

    if let Some(latest) = existing.first() {
        let latest_bytes = fs::read(&latest.path)?;
        if sha256_bytes(&latest_bytes) == new_hash {
            return Ok(None);
        }
        if !force && now_ms.saturating_sub(latest.ms) < SNAPSHOT_INTERVAL_MS {
            return Ok(None);
        }
    }

    verify_history_dir_within_vault(vault_path, &note_dir)?;
    fs::create_dir_all(&note_dir)?;
    verify_history_dir_within_vault(vault_path, &note_dir)?;

    let (snapshot_id, target_path) = choose_unique_snapshot_path(&note_dir, now_ms);
    let raw_bytes = raw_markdown.as_bytes();
    write_atomic(&target_path, raw_bytes)?;

    let all_entries = read_snapshot_entries(&clean_id, &note_dir)?;
    if all_entries.len() > MAX_SNAPSHOTS_PER_NOTE {
        for stale in &all_entries[MAX_SNAPSHOTS_PER_NOTE..] {
            let _ = fs::remove_file(&stale.path);
        }
    }

    Ok(Some(HistorySnapshotMeta {
        id: snapshot_id,
        note_id: clean_id,
        created_at: format_timestamp_ms(now_ms),
        size_bytes: raw_bytes.len() as u64,
    }))
}

/// Lists history snapshots for `note_id`, ordered newest first.
pub fn list_note_history(
    vault_path: &Path,
    note_id: &str,
) -> Result<Vec<HistorySnapshotMeta>, AppError> {
    let (clean_id, note_dir) = resolve_note_history_dir(vault_path, note_id)?;
    let entries = read_snapshot_entries(&clean_id, &note_dir)?;
    Ok(entries.into_iter().map(|e| e.meta).collect())
}

/// Reads the raw Markdown content of a specific snapshot.
pub fn read_history_snapshot(
    vault_path: &Path,
    note_id: &str,
    snapshot_id: &str,
) -> Result<String, AppError> {
    let (_, note_dir) = resolve_note_history_dir(vault_path, note_id)?;
    let clean_snap = validate_segment(snapshot_id, "ID de snapshot")?;
    let snap_path = note_dir.join(format!("{clean_snap}.md"));
    verify_within_dir(
        &note_dir,
        &snap_path,
        "La ruta del snapshot escapa del historial",
    )?;
    if !snap_path.is_file() {
        return Err(AppError::NotFound(clean_snap));
    }
    Ok(fs::read_to_string(&snap_path)?)
}

/// Restores a snapshot to `current_rel_path`, saving a safety snapshot of the current
/// file on disk first (if present and different) and preserving `note_id`.
pub fn restore_note_history(
    vault_path: &Path,
    note_id: &str,
    current_rel_path: &str,
    snapshot_id: &str,
) -> Result<NoteDocument, AppError> {
    restore_note_history_with_hook(vault_path, note_id, current_rel_path, snapshot_id, &mut |_| {})
}

/// Same as `restore_note_history`, invoking `before_write` with the normalized
/// Vault-relative path immediately before writing the restored file atomically.
pub fn restore_note_history_with_hook(
    vault_path: &Path,
    note_id: &str,
    current_rel_path: &str,
    snapshot_id: &str,
    before_write: &mut dyn FnMut(&str),
) -> Result<NoteDocument, AppError> {
    let (clean_id, _) = resolve_note_history_dir(vault_path, note_id)?;
    let (norm_rel, abs_path) = resolve_safe_note_rel(vault_path, current_rel_path)?;
    let snapshot_raw = read_history_snapshot(vault_path, &clean_id, snapshot_id)?;

    if abs_path.is_file() {
        let current_raw = fs::read_to_string(&abs_path)?;
        let _ = maybe_record_snapshot(
            vault_path,
            &clean_id,
            &current_raw,
            true,
            Utc::now().timestamp_millis(),
        )?;
    }

    let fallback_title = abs_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Sin título".to_string());
    let (mut fm, body, _) = parse_markdown_note(&snapshot_raw, &fallback_title);
    fm.id = clean_id;
    fm.updated_at = now_rfc3339();

    let serialized = serialize_markdown_note(&fm, &body)?;
    before_write(&norm_rel);
    write_atomic(&abs_path, serialized.as_bytes())?;

    Ok(NoteDocument {
        content_hash: Some(sync_protocol::sha256(serialized.as_bytes())),
        meta: NoteMeta {
            id: fm.id,
            rel_path: norm_rel,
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
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::frontmatter::serialize_markdown_note;
    use crate::models::{FontStyle, NoteFrontmatter};
    use std::fs;
    use tempfile::TempDir;

    #[test]
    fn snapshots_respect_5_min_interval_dedup_and_30_retention_cap() {
        let vault_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        let note_id = "01JHISTORIA000000000000001";

        // t=0 records first snapshot even with force=false.
        let first = maybe_record_snapshot(vault, note_id, "v1", false, 0)
            .unwrap()
            .expect("first snapshot should be saved");
        assert_eq!(first.note_id, note_id);
        assert_eq!(first.size_bytes, 2);

        // t=60s with force=false and different content does NOT record.
        assert!(maybe_record_snapshot(vault, note_id, "v2", false, 60_000)
            .unwrap()
            .is_none());
        assert_eq!(list_note_history(vault, note_id).unwrap().len(), 1);

        // t=400s with same hash and force=false does NOT duplicate.
        assert!(maybe_record_snapshot(vault, note_id, "v1", false, 400_000)
            .unwrap()
            .is_none());
        assert_eq!(list_note_history(vault, note_id).unwrap().len(), 1);

        // Force=true bypasses cooldown when content changed, skips if hash unchanged.
        assert!(maybe_record_snapshot(vault, note_id, "v1", true, 410_000)
            .unwrap()
            .is_none());

        // Create 35 distinct snapshots after the first one -> exactly 30 newest retained.
        for i in 1..=35 {
            let ts = 400_000 + (i as i64) * 300_000;
            let content = format!("version-{i}");
            let saved = maybe_record_snapshot(vault, note_id, &content, false, ts).unwrap();
            assert!(saved.is_some(), "snapshot {i} should be recorded");
        }

        let listed = list_note_history(vault, note_id).unwrap();
        assert_eq!(listed.len(), 30);

        let newest_content = read_history_snapshot(vault, note_id, &listed[0].id).unwrap();
        let oldest_content = read_history_snapshot(vault, note_id, &listed[29].id).unwrap();
        assert_eq!(newest_content, "version-35");
        assert_eq!(oldest_content, "version-6");
    }

    #[test]
    fn force_snapshots_same_millisecond_preserve_order_and_do_not_collide() {
        let vault_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        let note_id = "01JHISTORIA000000000000003";

        let s1 = maybe_record_snapshot(vault, note_id, "primera", true, 5_000)
            .unwrap()
            .unwrap();
        let s2 = maybe_record_snapshot(vault, note_id, "segunda", true, 5_000)
            .unwrap()
            .unwrap();
        assert_ne!(s1.id, s2.id);

        let listed = list_note_history(vault, note_id).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, s2.id);
        assert_eq!(listed[1].id, s1.id);
    }

    #[test]
    fn restore_note_history_recovers_content_and_rejects_traversal() {
        let vault_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        let note_id = "01JHISTORIA000000000000002";
        let rel_path = "Apunte.md";

        let fm = NoteFrontmatter {
            id: note_id.to_string(),
            title: "Apunte".to_string(),
            icon: None,
            cover: None,
            tags: Vec::new(),
            favorite: false,
            full_width: false,
            font_style: FontStyle::Sans,
            created_at: "2026-12-20T10:00:00Z".to_string(),
            updated_at: "2026-12-20T10:00:00Z".to_string(),
        };
        let v1 = serialize_markdown_note(&fm, "Contenido v1").unwrap();
        let v2 = serialize_markdown_note(&fm, "Contenido v2").unwrap();
        fs::write(vault.join(rel_path), &v2).unwrap();

        let snap1 = maybe_record_snapshot(vault, note_id, &v1, false, 1_000)
            .unwrap()
            .unwrap();

        let restored = restore_note_history(vault, note_id, rel_path, &snap1.id).unwrap();
        assert_eq!(restored.meta.id, note_id);
        assert_eq!(restored.meta.rel_path, rel_path);
        assert_eq!(restored.body, "Contenido v1");
        assert!(fs::read_to_string(vault.join(rel_path))
            .unwrap()
            .contains("Contenido v1"));

        // Safety snapshot of v2 was recorded before restoring v1.
        let history = list_note_history(vault, note_id).unwrap();
        assert_eq!(history.len(), 2);
        let latest = read_history_snapshot(vault, note_id, &history[0].id).unwrap();
        assert!(latest.contains("Contenido v2"));

        // Traversal rejected.
        assert!(list_note_history(vault, "../escape").is_err());
        assert!(read_history_snapshot(vault, note_id, "../escape").is_err());
        assert!(restore_note_history(vault, note_id, "../escape.md", &snap1.id).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinked_flownotes_or_history_dir_escaping_vault() {
        let vault_dir = TempDir::new().unwrap();
        let outside_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        std::os::unix::fs::symlink(outside_dir.path(), vault.join(".flownotes")).unwrap();

        assert!(maybe_record_snapshot(vault, "01NOTE", "# Secreto", true, 1_000).is_err());
        assert!(list_note_history(vault, "01NOTE").is_err());
        assert!(read_history_snapshot(vault, "01NOTE", "1000").is_err());

        // Replace .flownotes with real dir and symlink .flownotes/history outside.
        fs::remove_file(vault.join(".flownotes")).unwrap();
        fs::create_dir_all(vault.join(".flownotes")).unwrap();
        std::os::unix::fs::symlink(outside_dir.path(), vault.join(".flownotes/history")).unwrap();

        assert!(maybe_record_snapshot(vault, "01NOTE", "# Secreto", true, 1_000).is_err());
        assert!(list_note_history(vault, "01NOTE").is_err());
        assert!(outside_dir.path().read_dir().unwrap().next().is_none());
    }
}
