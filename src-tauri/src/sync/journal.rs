use super::{apply::ApplyRecord, conflicts::Conflict, inventory::Snapshot};
use crate::{atomic_fs::write_atomic, error::AppError};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use ulid::Ulid;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct State {
    pub revision: u64,
    pub hash: String,
    pub base: Snapshot,
    pub remote: Snapshot,
    pub known: Snapshot,
    /// Exact serialized request and associated snapshot, owned by the coordinator.
    pub outbound: Option<serde_json::Value>,
    pub conflicts: Vec<Conflict>,
    pub resolved_conflicts: Vec<Conflict>,
    pub apply: Option<ApplyRecord>,
}

impl Default for State {
    fn default() -> Self {
        Self {
            revision: 0,
            hash: "0".repeat(64),
            base: Snapshot::new(),
            remote: Snapshot::new(),
            known: Snapshot::new(),
            outbound: None,
            conflicts: Vec::new(),
            resolved_conflicts: Vec::new(),
            apply: None,
        }
    }
}

/// The sync journal is independent from the rebuildable search index.
/// Its content cache is private application data and never enters the Vault.
pub struct Journal {
    conn: Connection,
    content_dir: PathBuf,
}

fn invalid(msg: &str) -> AppError {
    AppError::InvalidInput(msg.into())
}

pub fn hex_hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn check_hash(hash: &str) -> Result<(), AppError> {
    if hash.len() != 64
        || !hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid("Hash de contenido inválido"));
    }
    Ok(())
}

fn private_directory(path: &Path) -> Result<(), AppError> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err(invalid("Ruta del diario de sincronización inválida"));
        }
    } else {
        fs::create_dir_all(path)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

fn private_file(path: &Path) -> Result<(), AppError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

impl Journal {
    pub fn open(path: &Path) -> Result<Self, AppError> {
        let parent = path
            .parent()
            .ok_or_else(|| invalid("Ruta del diario inválida"))?;
        private_directory(parent)?;
        if let Ok(meta) = fs::symlink_metadata(path) {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(invalid("Ruta del diario inválida"));
            }
        }
        let content_dir = parent.join("sync-content");
        private_directory(&content_dir)?;
        let conn = Connection::open(path)?;
        private_file(path)?;
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
             CREATE TABLE IF NOT EXISTS sync_state(
               id INTEGER PRIMARY KEY CHECK(id=1), json BLOB NOT NULL
             );
             CREATE TABLE IF NOT EXISTS local_folder_ids(
               filesystem_id TEXT PRIMARY KEY, object_id TEXT NOT NULL
             );",
        )?;
        Ok(Self { conn, content_dir })
    }

    pub fn load(&self) -> Result<State, AppError> {
        let mut stmt = self
            .conn
            .prepare("SELECT json FROM sync_state WHERE id=1")?;
        let mut rows = stmt.query([])?;
        let Some(row) = rows.next()? else {
            return Ok(State::default());
        };
        let bytes: Vec<u8> = row.get(0)?;
        Ok(serde_json::from_slice(&bytes)?)
    }

    pub fn save(&self, state: &State) -> Result<(), AppError> {
        let bytes = serde_json::to_vec(state)?;
        self.conn.execute(
            "INSERT INTO sync_state(id,json) VALUES(1,?1)
             ON CONFLICT(id) DO UPDATE SET json=excluded.json",
            params![bytes],
        )?;
        Ok(())
    }

    pub fn folder_ids(&self) -> Result<BTreeMap<String, String>, AppError> {
        let mut stmt = self
            .conn
            .prepare("SELECT filesystem_id, object_id FROM local_folder_ids")?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn replace_folder_ids(&self, folders: &BTreeMap<String, String>) -> Result<(), AppError> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("DELETE FROM local_folder_ids", [])?;
        for (filesystem_id, object_id) in folders {
            tx.execute(
                "INSERT INTO local_folder_ids(filesystem_id, object_id) VALUES(?1,?2)",
                params![filesystem_id, object_id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn content_path(&self, hash: &str) -> Result<PathBuf, AppError> {
        check_hash(hash)?;
        let path = self.content_dir.join(hash);
        let metadata = fs::symlink_metadata(&path)?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err(invalid("Copia de contenido local inválida"));
        }
        Ok(path)
    }

    pub fn store_content(&self, bytes: &[u8]) -> Result<String, AppError> {
        let hash = hex_hash(bytes);
        let path = self.content_dir.join(&hash);
        if !path.exists() {
            write_atomic(&path, bytes)?;
            private_file(&path)?;
        }
        let verified = self.content_path(&hash)?;
        if hash_file(&verified)?.0 != hash {
            return Err(invalid("Copia de contenido local dañada"));
        }
        Ok(hash)
    }

    /// Streams a local file into staging while hashing, avoiding loading attachments
    /// into memory. The staged path is immutable and associated with that exact hash.
    pub fn capture_file(&self, source: &Path) -> Result<(String, u64), AppError> {
        let tmp = self.content_dir.join(format!(".tmp.{}", Ulid::new()));
        let result = (|| -> Result<(String, u64), AppError> {
            let before = fs::symlink_metadata(source)?;
            if before.file_type().is_symlink() || !before.is_file() {
                return Err(invalid("Origen de contenido inválido"));
            }
            let mut input = File::open(source)?;
            if !same_file_version(&before, &input.metadata()?) {
                return Err(invalid("El archivo cambió durante la captura"));
            }
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut target = options.open(&tmp)?;
            let mut hash = Sha256::new();
            let mut buffer = vec![0u8; 128 * 1024];
            let mut size = 0u64;
            loop {
                let n = input.read(&mut buffer)?;
                if n == 0 {
                    break;
                }
                target.write_all(&buffer[..n])?;
                hash.update(&buffer[..n]);
                size += n as u64;
            }
            if !same_file_version(&before, &input.metadata()?)
                || !same_file_version(&before, &fs::symlink_metadata(source)?)
                || size != before.len()
            {
                return Err(invalid("El archivo cambió durante la captura"));
            }
            target.sync_all()?;
            drop(target);
            let hash = format!("{:x}", hash.finalize());
            let destination = self.content_dir.join(&hash);
            if destination.exists() {
                if hash_file(&self.content_path(&hash)?)? != (hash.clone(), size) {
                    return Err(invalid("Copia de contenido local dañada"));
                }
                fs::remove_file(&tmp)?;
            } else {
                fs::rename(&tmp, destination)?;
                #[cfg(unix)]
                File::open(&self.content_dir)?.sync_all()?;
            }
            Ok((hash, size))
        })();
        let _ = fs::remove_file(&tmp);
        result
    }

    pub fn import_content_file(&self, path: &Path, expected_hash: &str) -> Result<(), AppError> {
        check_hash(expected_hash)?;
        let (hash, _) = self.capture_file(path)?;
        if hash != expected_hash {
            return Err(invalid("El contenido descargado no coincide con su hash"));
        }
        Ok(())
    }

    pub fn read_content(&self, hash: &str) -> Result<Vec<u8>, AppError> {
        let bytes = fs::read(self.content_path(hash)?)?;
        if hex_hash(&bytes) != hash {
            return Err(invalid("Copia de contenido local dañada"));
        }
        Ok(bytes)
    }
}

fn same_file_version(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    if !a.is_file() || !b.is_file() || a.len() != b.len() || a.modified().ok() != b.modified().ok()
    {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        a.dev() == b.dev()
            && a.ino() == b.ino()
            && a.ctime() == b.ctime()
            && a.ctime_nsec() == b.ctime_nsec()
    }
    #[cfg(not(unix))]
    {
        a.created().ok() == b.created().ok()
    }
}

pub fn hash_file(path: &Path) -> Result<(String, u64), AppError> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    let mut size = 0u64;
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
        size += n as u64;
    }
    Ok((format!("{:x}", hash.finalize()), size))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn journal_preserves_pending_bytes_and_cursor_after_reopen() {
        let root = TempDir::new().unwrap();
        let path = root.path().join("vault").join("sync.db");
        let hash;
        {
            let journal = Journal::open(&path).unwrap();
            hash = journal.store_content(b"cambio pendiente").unwrap();
            let state = State {
                revision: 3,
                hash: "1".repeat(64),
                outbound: Some(serde_json::json!({"content":hash})),
                ..State::default()
            };
            journal.save(&state).unwrap();
        }
        let journal = Journal::open(&path).unwrap();
        let state = journal.load().unwrap();
        assert_eq!(state.revision, 3);
        assert!(state.outbound.is_some());
        assert_eq!(journal.read_content(&hash).unwrap(), b"cambio pendiente");
        assert!(journal.read_content("../otra-carpeta").is_err());
    }
}
