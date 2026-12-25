use crate::error::AppError;
use crate::models::BackupMeta;
use chrono::{DateTime, NaiveDateTime, SecondsFormat, Utc};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub const DAILY_BACKUP_PREFIX: &str = "flownotes-backup";
pub const PRE_RESTORE_PREFIX: &str = "pre-restore";

static BACKUP_LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

fn backups_dir_lock(backups_dir: &Path) -> Arc<Mutex<()>> {
    let key = canonicalize_existing_ancestor(backups_dir)
        .unwrap_or_else(|| backups_dir.to_path_buf());
    let registry = BACKUP_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = registry.lock().unwrap_or_else(|e| e.into_inner());
    Arc::clone(map.entry(key).or_insert_with(|| Arc::new(Mutex::new(()))))
}

fn open_unique_backup_tmp(backups_dir: &Path, filename: &str) -> Result<(PathBuf, File), AppError> {
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let mut attempt: u64 = 0;
    loop {
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let candidate = backups_dir.join(format!("{filename}.tmp.{pid}.{nanos}.{seq}"));
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => return Ok((candidate, file)),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists && attempt < 16 => {
                attempt += 1;
            }
            Err(err) => return Err(AppError::Io(err)),
        }
    }
}

fn is_tmp_name(name: &str) -> bool {
    name.contains(".tmp.") || name.ends_with(".zip.tmp")
}

fn validate_prefix(prefix: &str) -> Result<String, AppError> {
    let trimmed = prefix.trim();
    if trimmed.is_empty()
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(AppError::InvalidInput(format!(
            "Prefijo de respaldo inválido: {prefix}"
        )));
    }
    Ok(trimmed.to_string())
}

fn canonicalize_existing_ancestor(path: &Path) -> Option<PathBuf> {
    let mut probe = path;
    let mut tail = Vec::new();
    while !probe.exists() {
        if let Some(name) = probe.file_name() {
            tail.push(name.to_os_string());
        }
        probe = probe.parent()?;
    }
    let mut canon = probe.canonicalize().ok()?;
    for seg in tail.into_iter().rev() {
        canon.push(seg);
    }
    Some(canon)
}

fn paths_overlap(a: &Path, b: &Path) -> bool {
    let Some(ca) = canonicalize_existing_ancestor(a) else {
        return false;
    };
    let Some(cb) = canonicalize_existing_ancestor(b) else {
        return false;
    };
    ca.starts_with(&cb) || cb.starts_with(&ca)
}

fn format_dt_rfc3339(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn parse_backup_timestamp_and_seq(filename: &str) -> (Option<DateTime<Utc>>, u64) {
    let Some(stem) = filename.strip_suffix(".zip") else {
        return (None, 0);
    };
    let parts: Vec<&str> = stem.split('-').collect();
    if parts.len() >= 4 {
        let n = parts.len();
        let candidate_no_seq = format!(
            "{}-{}-{}-{}",
            parts[n - 4],
            parts[n - 3],
            parts[n - 2],
            parts[n - 1]
        );
        if let Ok(naive) = NaiveDateTime::parse_from_str(&candidate_no_seq, "%Y-%m-%d-%H%M%S") {
            return (Some(DateTime::from_naive_utc_and_offset(naive, Utc)), 0);
        }
    }
    if parts.len() >= 5 {
        let n = parts.len();
        if let Ok(seq) = parts[n - 1].parse::<u64>() {
            let candidate_with_seq = format!(
                "{}-{}-{}-{}",
                parts[n - 5],
                parts[n - 4],
                parts[n - 3],
                parts[n - 2]
            );
            if let Ok(naive) = NaiveDateTime::parse_from_str(&candidate_with_seq, "%Y-%m-%d-%H%M%S")
            {
                return (Some(DateTime::from_naive_utc_and_offset(naive, Utc)), seq);
            }
        }
    }
    (None, 0)
}

fn backup_sort_key(filename: &str, mtime: Option<DateTime<Utc>>) -> (DateTime<Utc>, u64, String) {
    let (parsed_dt, seq) = parse_backup_timestamp_and_seq(filename);
    let effective_dt = parsed_dt.or(mtime).unwrap_or(DateTime::UNIX_EPOCH);
    (effective_dt, seq, filename.to_string())
}

fn choose_unique_backup_filename(backups_dir: &Path, prefix: &str, now_utc: DateTime<Utc>) -> String {
    let ts = now_utc.format("%Y-%m-%d-%H%M%S");
    let first = format!("{prefix}-{ts}.zip");
    if !backups_dir.join(&first).exists() {
        return first;
    }
    let mut seq = 1usize;
    loop {
        let candidate = format!("{prefix}-{ts}-{seq:02}.zip");
        if !backups_dir.join(&candidate).exists() {
            return candidate;
        }
        seq += 1;
    }
}

fn verify_zip_integrity(zip_path: &Path) -> Result<(), AppError> {
    let file = File::open(zip_path)?;
    let mut archive = ZipArchive::new(file)?;
    for idx in 0..archive.len() {
        let _ = archive.by_index_raw(idx)?;
    }
    Ok(())
}

fn write_vault_zip_to_file(vault_path: &Path, tmp_file: File) -> Result<(), AppError> {
    let mut zip = ZipWriter::new(tmp_file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    for entry in WalkDir::new(vault_path)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            e.depth() == 0 || (!is_tmp_name(&name) && name != ".DS_Store")
        })
    {
        let entry = entry.map_err(|err| AppError::Io(io::Error::other(err.to_string())))?;
        if entry.depth() == 0 {
            continue;
        }
        let file_type = entry.file_type();
        if file_type.is_symlink() {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(vault_path) else {
            continue;
        };
        let mut parts = Vec::new();
        for comp in rel.components() {
            if let Component::Normal(seg) = comp {
                parts.push(seg.to_string_lossy().into_owned());
            }
        }
        if parts.is_empty() {
            continue;
        }
        let rel_zip_path = parts.join("/");
        if file_type.is_dir() {
            zip.add_directory(format!("{rel_zip_path}/"), options)?;
        } else if file_type.is_file() {
            zip.start_file(&rel_zip_path, options)?;
            let mut src = File::open(entry.path())?;
            io::copy(&mut src, &mut zip)?;
        }
    }

    let finished_file = zip.finish()?;
    finished_file.sync_all()?;
    Ok(())
}

fn rotate_backups_for_prefix(
    backups_dir: &Path,
    prefix: &str,
    retention: usize,
) -> Result<(), AppError> {
    if retention == 0 {
        return Ok(());
    }
    let needle = format!("{prefix}-");
    let mut matching: Vec<(DateTime<Utc>, u64, String, PathBuf)> = Vec::new();
    for entry in fs::read_dir(backups_dir)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        if is_tmp_name(name)
            || !name.starts_with(&needle)
            || !name.to_ascii_lowercase().ends_with(".zip")
        {
            continue;
        }
        let mtime = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .map(DateTime::<Utc>::from);
        let (dt, seq, fname) = backup_sort_key(name, mtime);
        matching.push((dt, seq, fname, entry.path()));
    }

    matching.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2.cmp(&a.2))
    });

    if matching.len() > retention {
        for (_, _, _, path) in &matching[retention..] {
            let _ = fs::remove_file(path);
        }
    }
    Ok(())
}

fn create_backup_zip_at_locked(
    vault_path: &Path,
    backups_dir: &Path,
    prefix: &str,
    retention: usize,
    now_utc: DateTime<Utc>,
) -> Result<BackupMeta, AppError> {
    if !vault_path.is_dir() {
        return Err(AppError::NotFound(vault_path.to_string_lossy().into_owned()));
    }
    let clean_prefix = validate_prefix(prefix)?;
    if paths_overlap(vault_path, backups_dir) {
        return Err(AppError::InvalidInput(
            "La carpeta de respaldos no puede estar dentro del Vault".to_string(),
        ));
    }

    fs::create_dir_all(backups_dir)?;
    let mut filename = choose_unique_backup_filename(backups_dir, &clean_prefix, now_utc);
    let (tmp_path, tmp_file) = open_unique_backup_tmp(backups_dir, &filename)?;

    let write_res = (|| -> Result<(String, u64), AppError> {
        write_vault_zip_to_file(vault_path, tmp_file)?;
        verify_zip_integrity(&tmp_path)?;
        if backups_dir.join(&filename).exists() {
            filename = choose_unique_backup_filename(backups_dir, &clean_prefix, now_utc);
        }
        let final_path = backups_dir.join(&filename);
        fs::rename(&tmp_path, &final_path)?;
        let size_bytes = fs::metadata(&final_path)?.len();
        Ok((filename, size_bytes))
    })();

    let (final_filename, size_bytes) = match write_res {
        Ok(res) => res,
        Err(err) => {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }
    };

    rotate_backups_for_prefix(backups_dir, &clean_prefix, retention)?;

    Ok(BackupMeta {
        filename: final_filename,
        created_at: format_dt_rfc3339(now_utc),
        size_bytes,
    })
}

/// Creates a deflated `.zip` archive of the Vault (excluding `.tmp.*` and `.DS_Store`),
/// verifies integrity before atomically renaming it into place, and rotates older archives
/// with the same `prefix` when `retention > 0`. Retained for initial Nube propia migration safety.
pub fn create_backup_zip(
    vault_path: &Path,
    backups_dir: &Path,
    prefix: &str,
    retention: usize,
) -> Result<BackupMeta, AppError> {
    let lock = backups_dir_lock(backups_dir);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    create_backup_zip_at_locked(vault_path, backups_dir, prefix, retention, Utc::now())
}

/// Exports the Vault to a user-chosen `.zip` destination atomically (temp file + verify + rename),
/// rejecting any destination inside or overlapping the active Vault to avoid self-inclusion.
pub fn export_vault_zip(vault_path: &Path, dest_zip_path: &Path) -> Result<u64, AppError> {
    if !vault_path.is_dir() {
        return Err(AppError::NotFound(vault_path.to_string_lossy().into_owned()));
    }
    let Some(filename) = dest_zip_path.file_name().and_then(|n| n.to_str()) else {
        return Err(AppError::InvalidInput(
            "La ruta de destino debe incluir un nombre de archivo .zip".to_string(),
        ));
    };
    if filename.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "La ruta de destino debe incluir un nombre de archivo .zip".to_string(),
        ));
    }
    if paths_overlap(vault_path, dest_zip_path) {
        return Err(AppError::InvalidInput(
            "La copia de seguridad no puede guardarse dentro de la carpeta del espacio".to_string(),
        ));
    }
    let parent = dest_zip_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| {
            AppError::InvalidInput("La carpeta de destino no es válida".to_string())
        })?;
    fs::create_dir_all(parent)?;
    if paths_overlap(vault_path, parent) {
        return Err(AppError::InvalidInput(
            "La copia de seguridad no puede guardarse dentro de la carpeta del espacio".to_string(),
        ));
    }

    let lock = backups_dir_lock(parent);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let (tmp_path, tmp_file) = open_unique_backup_tmp(parent, filename)?;
    let write_res = (|| -> Result<u64, AppError> {
        write_vault_zip_to_file(vault_path, tmp_file)?;
        verify_zip_integrity(&tmp_path)?;
        fs::rename(&tmp_path, dest_zip_path)?;
        Ok(fs::metadata(dest_zip_path)?.len())
    })();
    match write_res {
        Ok(size) => Ok(size),
        Err(err) => {
            let _ = fs::remove_file(&tmp_path);
            Err(err)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use tempfile::TempDir;

    #[test]
    fn export_vault_zip_creates_valid_archive_and_rejects_destination_inside_vault() {
        let fixture = TempDir::new().unwrap();
        let vault = fixture.path().join("vault");
        let out_dir = fixture.path().join("exports");
        fs::create_dir_all(vault.join("Docencia")).unwrap();
        fs::write(vault.join("Docencia/Clase.md"), "# Clase 1").unwrap();
        fs::write(vault.join("temp.md.tmp.1234"), "skip me").unwrap();
        fs::write(vault.join(".DS_Store"), "skip me too").unwrap();
        fs::create_dir_all(vault.join(".flownotes/calendars/personal")).unwrap();
        fs::write(
            vault.join(".flownotes/calendars/personal/evt.ics"),
            "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
        )
        .unwrap();

        // Reject destination inside vault.
        assert!(export_vault_zip(&vault, &vault.join("backup.zip")).is_err());
        assert!(export_vault_zip(&vault, &vault.join("Docencia/backup.zip")).is_err());

        let dest = out_dir.join("flownotes-export.zip");
        let size = export_vault_zip(&vault, &dest).unwrap();
        assert!(size > 0);
        assert!(dest.is_file());

        // Verify contents and exclusions.
        let file = File::open(&dest).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        let mut names = Vec::new();
        for idx in 0..archive.len() {
            names.push(archive.by_index_raw(idx).unwrap().name().to_string());
        }
        assert!(names.contains(&"Docencia/Clase.md".to_string()));
        assert!(names.contains(&".flownotes/calendars/personal/evt.ics".to_string()));
        assert!(!names.iter().any(|n| n.contains(".tmp.")));
        assert!(!names.iter().any(|n| n.contains(".DS_Store")));

        let mut content = String::new();
        archive
            .by_name("Docencia/Clase.md")
            .unwrap()
            .read_to_string(&mut content)
            .unwrap();
        assert_eq!(content, "# Clase 1");

        // No leftover tmp files in out_dir.
        let entries: Vec<String> = fs::read_dir(&out_dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["flownotes-export.zip".to_string()]);
    }

    #[test]
    fn create_backup_zip_rotates_matching_prefix_and_preserves_pre_restore() {
        let vault_dir = TempDir::new().unwrap();
        let backups_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();
        let backups = backups_dir.path();

        fs::write(vault.join("note.md"), "# Note").unwrap();
        let pre = create_backup_zip(vault, backups, PRE_RESTORE_PREFIX, 0).unwrap();
        let _first = create_backup_zip(vault, backups, DAILY_BACKUP_PREFIX, 2).unwrap();
        let _second = create_backup_zip(vault, backups, DAILY_BACKUP_PREFIX, 2).unwrap();
        let _third = create_backup_zip(vault, backups, DAILY_BACKUP_PREFIX, 2).unwrap();

        let entries: Vec<String> = fs::read_dir(backups)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert!(entries.contains(&pre.filename));
        let daily_count = entries
            .iter()
            .filter(|n| n.starts_with(DAILY_BACKUP_PREFIX))
            .count();
        assert_eq!(daily_count, 2);
    }
}
