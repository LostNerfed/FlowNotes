use super::{
    inventory::{
        folded_path, safe_path, validate_snapshot, verify_content_identity, Entry, Kind, Snapshot,
    },
    journal::{hash_file, Journal, State},
};
use crate::{error::AppError, watcher::EchoSuppressor};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io,
    path::{Path, PathBuf},
};
use ulid::Ulid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyRecord {
    pub before: Snapshot,
    pub target: Snapshot,
}

fn invalid(message: impl Into<String>) -> AppError {
    AppError::InvalidInput(message.into())
}

#[derive(Debug)]
struct DiskEntry {
    rel: String,
    path: PathBuf,
    folder: bool,
    content: Option<(String, u64)>,
}

/// Resolve actual spelling on each platform and reject symlinks. Paths in the
/// inventory use a folded spelling for collision detection, but disk names must
/// match the original spelling when a case-only rename is replicated.
fn disk_entry(root: &Path, rel: &str) -> Result<Option<DiskEntry>, AppError> {
    let metadata = fs::symlink_metadata(root)?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(invalid("Ruta del Vault inválida"));
    }
    let mut actual = root.to_path_buf();
    let mut names = Vec::new();
    let parts: Vec<_> = rel.split('/').collect();
    for (index, part) in parts.iter().enumerate() {
        let wanted = folded_path(part);
        let mut matched = None;
        let children = match fs::read_dir(&actual) {
            Ok(children) => children,
            Err(error)
                if error.kind() == io::ErrorKind::NotFound
                    || error.kind() == io::ErrorKind::NotADirectory =>
            {
                return Ok(None)
            }
            Err(error) => return Err(error.into()),
        };
        for item in children {
            let item = item?;
            let name = item.file_name();
            let name = name
                .to_str()
                .ok_or_else(|| invalid("Nombre de archivo no compatible"))?;
            if folded_path(name) == wanted {
                if matched.is_some() {
                    return Err(invalid("Colisión de rutas de sincronización"));
                }
                matched = Some(item);
                names.push(name.to_string());
            }
        }
        let Some(item) = matched else { return Ok(None) };
        let kind = item.file_type()?;
        if kind.is_symlink() {
            return Err(invalid(
                "No se permiten enlaces simbólicos en sincronización",
            ));
        }
        actual = item.path();
        if index + 1 < parts.len() && !kind.is_dir() {
            return Ok(None);
        }
        if index + 1 == parts.len() {
            let folder = kind.is_dir();
            if !kind.is_file() && !folder {
                return Err(invalid("Tipo de archivo no admitido"));
            }
            return Ok(Some(DiskEntry {
                rel: names.join("/"),
                folder,
                content: if folder {
                    None
                } else {
                    Some(hash_file(&actual)?)
                },
                path: actual,
            }));
        }
    }
    Ok(None)
}

fn matches(disk: &DiskEntry, entry: &Entry) -> bool {
    disk.rel.nfc_equivalent(&entry.path)
        && if entry.kind == Kind::Folder {
            disk.folder
        } else {
            !disk.folder
                && disk
                    .content
                    .as_ref()
                    .is_some_and(|(hash, size)| hash == &entry.hash && *size == entry.size)
        }
}

// Filesystems may preserve canonically decomposed Unicode. Case differences
// still matter, so compare canonical Unicode rather than folding here.
trait CanonicalSpelling {
    fn nfc_equivalent(&self, other: &str) -> bool;
}
impl CanonicalSpelling for str {
    fn nfc_equivalent(&self, other: &str) -> bool {
        use unicode_normalization::UnicodeNormalization;
        self.nfc().eq(other.nfc())
    }
}

struct PathChange<'a> {
    before: Option<&'a Entry>,
    target: Option<&'a Entry>,
}

impl PathChange<'_> {
    fn path(&self) -> &str {
        self.target
            .or(self.before)
            .expect("changed path exists")
            .path
            .as_str()
    }
    fn removes_before(&self) -> bool {
        let Some(before) = self.before else {
            return false;
        };
        self.target.is_none_or(|target| {
            !before.path.nfc_equivalent(&target.path)
                || (before.kind == Kind::Folder) != (target.kind == Kind::Folder)
        })
    }
    fn permits_missing(&self, recovering: bool) -> bool {
        self.before.is_none() || (recovering && self.removes_before())
    }
    fn validate_disk(&self, disk: Option<&DiskEntry>, recovering: bool) -> Result<(), AppError> {
        let permitted = match disk {
            Some(disk) => {
                self.before.is_some_and(|entry| matches(disk, entry))
                    || self.target.is_some_and(|entry| matches(disk, entry))
            }
            None => self.permits_missing(recovering),
        };
        if permitted {
            Ok(())
        } else {
            Err(invalid(
                "Un archivo cambió durante la sincronización; se conservaron las versiones",
            ))
        }
    }
}

fn changed_paths<'a>(before: &'a Snapshot, target: &'a Snapshot) -> Vec<PathChange<'a>> {
    let previous: BTreeMap<_, _> = before
        .values()
        .map(|entry| (folded_path(&entry.path), entry))
        .collect();
    let desired: BTreeMap<_, _> = target
        .values()
        .map(|entry| (folded_path(&entry.path), entry))
        .collect();
    previous
        .keys()
        .chain(desired.keys())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter_map(|key| {
            let before = previous.get(key).copied();
            let target = desired.get(key).copied();
            let same = before.zip(target).is_some_and(|(before, target)| {
                before.path.nfc_equivalent(&target.path)
                    && before.hash == target.hash
                    && before.size == target.size
                    && (before.kind == Kind::Folder) == (target.kind == Kind::Folder)
            });
            (!same).then_some(PathChange { before, target })
        })
        .collect()
}

fn sync_parent(path: &Path) -> Result<(), AppError> {
    #[cfg(unix)]
    if let Some(parent) = path.parent() {
        File::open(parent)?.sync_all()?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn write_content(
    root: &Path,
    journal: &Journal,
    change: &PathChange<'_>,
    entry: &Entry,
    suppressor: &EchoSuppressor,
) -> Result<(), AppError> {
    // Even if the target was checked before staging the data, check once more
    // immediately before rename. The watcher sees the temporary suffix ignored.
    let path = safe_path(root, &entry.path)?;
    let parent = path
        .parent()
        .ok_or_else(|| invalid("Ruta de escritura inválida"))?;
    fs::create_dir_all(parent)?;
    let filename = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| invalid("Ruta de escritura inválida"))?;
    let tmp = parent.join(format!("{filename}.tmp.{}", Ulid::new()));
    let result = (|| -> Result<(), AppError> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&tmp)?;
        io::copy(
            &mut File::open(journal.content_path(&entry.hash)?)?,
            &mut file,
        )?;
        file.sync_all()?;
        drop(file);
        if hash_file(&tmp)? != (entry.hash.clone(), entry.size) {
            return Err(invalid(
                "El contenido que se iba a instalar no coincide con su hash",
            ));
        }
        let latest = disk_entry(root, &entry.path)?;
        change.validate_disk(latest.as_ref(), true)?;
        if latest.as_ref().is_some_and(|disk| matches(disk, entry)) {
            return Ok(());
        }
        let checked = safe_path(root, &entry.path)?;
        suppressor.mark_internal_write(&entry.path);
        fs::rename(&tmp, &checked)?;
        sync_parent(&checked)?;
        suppressor.mark_internal_write(&entry.path);
        Ok(())
    })();
    let _ = fs::remove_file(tmp);
    result
}

fn check_removable_directories(root: &Path, changes: &[PathChange<'_>]) -> Result<(), AppError> {
    let removals: BTreeSet<_> = changes
        .iter()
        .filter(|change| change.removes_before())
        .map(|change| folded_path(&change.before.expect("removal has base").path))
        .collect();
    for change in changes {
        if !change.removes_before() {
            continue;
        }
        let before = change.before.expect("removal has base");
        if before.kind != Kind::Folder {
            continue;
        }
        let Some(existing) = disk_entry(root, &before.path)? else {
            continue;
        };
        if !matches(&existing, before) {
            continue;
        }
        for child in walkdir::WalkDir::new(&existing.path)
            .follow_links(false)
            .min_depth(1)
        {
            let child = child.map_err(|error| invalid(error.to_string()))?;
            let rel = child
                .path()
                .strip_prefix(root)
                .map_err(|_| invalid("Ruta externa al Vault"))?
                .to_str()
                .ok_or_else(|| invalid("Ruta de archivo inválida"))?
                .replace(std::path::MAIN_SEPARATOR, "/");
            if !removals.contains(&folded_path(&rel)) {
                return Err(invalid(
                    "Una carpeta contiene archivos que no se sincronizan. Se conservó la carpeta.",
                ));
            }
        }
    }
    Ok(())
}

fn materialize(
    root: &Path,
    journal: &Journal,
    record: &ApplyRecord,
    suppressor: &EchoSuppressor,
    recovering: bool,
) -> Result<(), AppError> {
    validate_snapshot(&record.before)?;
    validate_snapshot(&record.target)?;
    let changes = changed_paths(&record.before, &record.target);
    // Verify both staged versions before changing any paths. The journal retains
    // the old bytes even if a process exits halfway through applying the group.
    for change in &changes {
        for entry in change.before.into_iter().chain(change.target) {
            verify_content_identity(entry, journal)?;
        }
        change.validate_disk(disk_entry(root, change.path())?.as_ref(), recovering)?;
    }
    check_removable_directories(root, &changes)?;

    // Remove replaced/moved paths deepest-first so a file can become a directory
    // and a case-only directory move can recreate the complete target hierarchy.
    let mut removals: Vec<_> = changes
        .iter()
        .filter(|change| change.removes_before())
        .collect();
    removals.sort_by_key(|change| {
        std::cmp::Reverse(
            change
                .before
                .expect("removal has base")
                .path
                .matches('/')
                .count(),
        )
    });
    for change in removals {
        let before = change.before.expect("removal has base");
        let disk = disk_entry(root, &before.path)?;
        change.validate_disk(disk.as_ref(), true)?;
        let Some(disk) = disk else {
            continue;
        };
        if change.target.is_some_and(|target| matches(&disk, target)) {
            continue;
        }
        let checked = safe_path(root, &disk.rel)?;
        suppressor.mark_internal_write(&disk.rel);
        if disk.folder {
            fs::remove_dir(&checked)?;
        } else {
            fs::remove_file(&checked)?;
        }
        sync_parent(&checked)?;
        suppressor.mark_internal_write(&disk.rel);
    }

    let mut additions: Vec<_> = changes
        .iter()
        .filter(|change| change.target.is_some())
        .collect();
    additions.sort_by_key(|change| {
        (
            change
                .target
                .expect("addition has target")
                .path
                .matches('/')
                .count(),
            change.target.expect("addition has target").kind != Kind::Folder,
        )
    });
    for change in additions {
        let entry = change.target.expect("addition has target");
        let disk = disk_entry(root, &entry.path)?;
        change.validate_disk(disk.as_ref(), true)?;
        if disk.as_ref().is_some_and(|disk| matches(disk, entry)) {
            continue;
        }
        if entry.kind == Kind::Folder {
            let checked = safe_path(root, &entry.path)?;
            suppressor.mark_internal_write(&entry.path);
            fs::create_dir_all(&checked)?;
            sync_parent(&checked)?;
            suppressor.mark_internal_write(&entry.path);
        } else {
            write_content(root, journal, change, entry, suppressor)?;
        }
    }
    Ok(())
}

pub fn apply_snapshot(
    root: &Path,
    journal: &Journal,
    state: &mut State,
    before: &Snapshot,
    target: &Snapshot,
    suppressor: &EchoSuppressor,
) -> Result<(), AppError> {
    if state.apply.is_some() {
        return Err(invalid("Existe una operación de sincronización pendiente"));
    }
    let record = ApplyRecord {
        before: before.clone(),
        target: target.clone(),
    };
    validate_snapshot(before)?;
    validate_snapshot(target)?;
    let changes = changed_paths(before, target);
    for change in &changes {
        for entry in change.before.into_iter().chain(change.target) {
            verify_content_identity(entry, journal)?;
        }
        change.validate_disk(disk_entry(root, change.path())?.as_ref(), false)?;
    }
    check_removable_directories(root, &changes)?;
    state.apply = Some(record.clone());
    journal.save(state)?;
    materialize(root, journal, &record, suppressor, true)?;
    state.apply = None;
    journal.save(state)
}

pub fn recover_apply(
    root: &Path,
    journal: &Journal,
    state: &mut State,
    suppressor: &EchoSuppressor,
) -> Result<(), AppError> {
    let Some(record) = state.apply.clone() else {
        return Ok(());
    };
    materialize(root, journal, &record, suppressor, true)?;
    state.apply = None;
    journal.save(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::{inventory::opaque_id, journal::hex_hash};
    use tempfile::TempDir;

    fn asset(id: &str, path: &str, bytes: &[u8]) -> Entry {
        Entry {
            object_id: id.into(),
            kind: Kind::Asset,
            logical_id: path.into(),
            path: path.into(),
            hash: hex_hash(bytes),
            size: bytes.len() as u64,
            blocks: vec![],
        }
    }
    fn snapshot(entries: &[Entry]) -> Snapshot {
        entries
            .iter()
            .map(|entry| (entry.object_id.clone(), entry.clone()))
            .collect()
    }
    #[test]
    fn apply_crash_mid_group_recovers_before_index_reads() {
        let root = TempDir::new().unwrap();
        let data = TempDir::new().unwrap();
        let journal = Journal::open(&data.path().join("sync.db")).unwrap();
        let a = opaque_id();
        let b = opaque_id();
        let before = snapshot(&[
            asset(&a, ".flownotes/assets/a", b"A"),
            asset(&b, ".flownotes/assets/b", b"B"),
        ]);
        let target = snapshot(&[
            asset(&a, ".flownotes/assets/a", b"A2"),
            asset(&b, ".flownotes/assets/b", b"B2"),
        ]);
        for bytes in [b"A".as_slice(), b"B", b"A2", b"B2"] {
            journal.store_content(bytes).unwrap();
        }
        fs::create_dir_all(root.path().join(".flownotes/assets")).unwrap();
        // Mimic having installed only the first object before a crash.
        fs::write(root.path().join(".flownotes/assets/a"), b"A2").unwrap();
        fs::write(root.path().join(".flownotes/assets/b"), b"B").unwrap();
        let state = State {
            revision: 7,
            apply: Some(ApplyRecord { before, target }),
            ..State::default()
        };
        journal.save(&state).unwrap();
        let mut reopened = journal.load().unwrap();
        recover_apply(
            root.path(),
            &journal,
            &mut reopened,
            &EchoSuppressor::default(),
        )
        .unwrap();
        assert_eq!(
            fs::read(root.path().join(".flownotes/assets/a")).unwrap(),
            b"A2"
        );
        assert_eq!(
            fs::read(root.path().join(".flownotes/assets/b")).unwrap(),
            b"B2"
        );
        assert!(journal.load().unwrap().apply.is_none());
        assert_eq!(journal.load().unwrap().revision, 7);
    }

    #[test]
    fn remote_never_overwrites_external_changes() {
        let root = TempDir::new().unwrap();
        let data = TempDir::new().unwrap();
        let journal = Journal::open(&data.path().join("sync.db")).unwrap();
        let id = opaque_id();
        let path = ".flownotes/assets/a";
        let before = snapshot(&[asset(&id, path, b"A")]);
        let target = snapshot(&[asset(&id, path, b"B")]);
        for bytes in [b"A", b"B"] {
            journal.store_content(bytes).unwrap();
        }
        fs::create_dir_all(root.path().join(".flownotes/assets")).unwrap();
        fs::write(root.path().join(path), b"externo").unwrap();
        let mut state = State::default();
        assert!(apply_snapshot(
            root.path(),
            &journal,
            &mut state,
            &before,
            &target,
            &EchoSuppressor::default()
        )
        .is_err());
        assert_eq!(fs::read(root.path().join(path)).unwrap(), b"externo");
        assert!(journal.load().unwrap().apply.is_none());
    }
}
