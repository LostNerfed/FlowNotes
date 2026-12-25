use crate::error::AppError;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const INVALID_FILENAME_CHARS: [char; 9] = ['/', '\\', ':', '*', '?', '"', '<', '>', '|'];
const FALLBACK_NAME: &str = "Sin título";

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Writes `bytes` atomically to `path` via temp file + `sync_all()` + `rename()`.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| AppError::InvalidInput("Ruta de archivo inválida".to_string()))?;

    let parent = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    fs::create_dir_all(parent)?;

    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();

    let mut attempt: u64 = 0;
    let (tmp_path, mut file) = loop {
        let tmp_name = if attempt == 0 {
            format!("{file_name}.tmp.{pid}.{nanos}")
        } else {
            let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
            format!("{file_name}.tmp.{pid}.{nanos}.{seq}")
        };
        let candidate = parent.join(tmp_name);
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => break (candidate, file),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists && attempt < 16 => {
                attempt += 1;
            }
            Err(err) => return Err(AppError::Io(err)),
        }
    };

    let write_result = (|| -> Result<(), AppError> {
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp_path, path)?;
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    Ok(())
}

/// Replaces filesystem-invalid characters with `-` (adding a leading space when
/// separating a non-space character from a following space, e.g. `Clase 04: Derivadas`
/// -> `Clase 04 - Derivadas`), collapses consecutive whitespace, trims leading
/// whitespace and trailing dots/whitespace, and falls back to `"Sin título"`.
pub fn sanitize_filename(raw: &str) -> String {
    let chars: Vec<char> = raw.chars().collect();
    let mut out = String::with_capacity(raw.len());
    let mut prev_was_space = true; // trims leading spaces

    for (idx, &ch) in chars.iter().enumerate() {
        if INVALID_FILENAME_CHARS.contains(&ch) {
            let prev_is_non_space = idx
                .checked_sub(1)
                .map(|p| !chars[p].is_whitespace() && !chars[p].is_control())
                .unwrap_or(false);
            let next_is_space = chars
                .get(idx + 1)
                .map(|n| n.is_whitespace() || matches!(n, '\t' | '\n' | '\r'))
                .unwrap_or(false);

            if prev_is_non_space && next_is_space && !prev_was_space {
                out.push(' ');
            }
            out.push('-');
            prev_was_space = false;
        } else if ch.is_whitespace() {
            if !prev_was_space {
                out.push(' ');
                prev_was_space = true;
            }
        } else if !ch.is_control() {
            out.push(ch);
            prev_was_space = false;
        }
    }

    let trimmed = out.trim_end_matches(|c: char| c.is_whitespace() || c == '.');
    if trimmed.is_empty() {
        FALLBACK_NAME.to_string()
    } else {
        trimmed.to_string()
    }
}

fn format_name(stem: &str, ext: &str) -> String {
    let ext = ext.trim_start_matches('.');
    if ext.is_empty() {
        stem.to_string()
    } else {
        format!("{stem}.{ext}")
    }
}

fn matches_ignored(candidate: &Path, ignore_path: Option<&Path>) -> bool {
    let Some(ignore) = ignore_path else {
        return false;
    };
    if candidate == ignore {
        return true;
    }
    matches!(
        (candidate.canonicalize(), ignore.canonicalize()),
        (Ok(a), Ok(b)) if a == b
    )
}

/// Resolves a collision-free path inside `dir`, appending ` (2)`, ` (3)`, ... if needed.
/// When `ignore_path` points to the same path as a candidate (including canonical match
/// for symlinks or case-insensitive filesystems), that candidate is treated as available.
pub fn resolve_unique_path(
    dir: &Path,
    base_stem: &str,
    ext: &str,
    ignore_path: Option<&Path>,
) -> PathBuf {
    let clean_stem = sanitize_filename(base_stem);
    let first = dir.join(format_name(&clean_stem, ext));
    if !first.exists() || matches_ignored(&first, ignore_path) {
        return first;
    }

    let mut suffix = 2usize;
    loop {
        let candidate_stem = format!("{clean_stem} ({suffix})");
        let candidate = dir.join(format_name(&candidate_stem, ext));
        if !candidate.exists() || matches_ignored(&candidate, ignore_path) {
            return candidate;
        }
        suffix += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    #[test]
    fn sanitize_and_resolve_unique_handles_invalid_chars_and_collisions() {
        assert_eq!(
            sanitize_filename("Clase 04: Derivadas / Parte 1?"),
            "Clase 04 - Derivadas - Parte 1-"
        );
        assert_eq!(sanitize_filename("   ...  "), "Sin título");
        assert_eq!(sanitize_filename("Nota   con   espacios... "), "Nota con espacios");

        let dir = TempDir::new().unwrap();
        let existing = dir.path().join("Clase 04.md");
        fs::write(&existing, b"existing").unwrap();

        let resolved = resolve_unique_path(dir.path(), "Clase 04", "md", None);
        assert_eq!(resolved, dir.path().join("Clase 04 (2).md"));

        let same_ignored = resolve_unique_path(dir.path(), "Clase 04", "md", Some(&existing));
        assert_eq!(same_ignored, existing);
    }

    #[test]
    fn write_atomic_leaves_no_temp_files_and_replaces_content() {
        let dir = TempDir::new().unwrap();
        let target = dir.path().join("nota.md");

        write_atomic(&target, b"primera version").unwrap();
        write_atomic(&target, b"segunda version").unwrap();

        assert_eq!(fs::read(&target).unwrap(), b"segunda version");

        let entries: Vec<String> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["nota.md"]);
        assert!(!entries.iter().any(|name| name.contains(".tmp.")));
    }
}
