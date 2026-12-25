use super::journal::{check_hash, hex_hash, Journal};
use crate::{
    atomic_fs::write_atomic, calendar_ics::parse_ics_resource, error::AppError,
    watcher::EchoSuppressor,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};
use ulid::Ulid;
use unicode_normalization::UnicodeNormalization;
use walkdir::WalkDir;

const FLOW: &str = ".flownotes";
const EMPTY_HASH: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Note,
    CalendarItem,
    Catalog,
    Folder,
    Asset,
    Trash,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub object_id: String,
    pub kind: Kind,
    pub logical_id: String,
    pub path: String,
    pub hash: String,
    pub size: u64,
    #[serde(default)]
    pub blocks: Vec<String>,
}

impl Entry {
    pub fn same_version(&self, other: &Self) -> bool {
        self.object_id == other.object_id
            && self.kind == other.kind
            && self.logical_id == other.logical_id
            && self.path == other.path
            && self.hash == other.hash
            && self.size == other.size
    }
}

pub type Snapshot = BTreeMap<String, Entry>;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationPreview {
    pub files: usize,
    pub bytes: u64,
    pub ignored: Vec<String>,
    pub issues: Vec<String>,
    pub legacy_notes: usize,
}

fn invalid(msg: impl Into<String>) -> AppError {
    AppError::InvalidInput(msg.into())
}

/// Random identifiers opaque to the host. Two independently randomized ULIDs
/// contribute 160 random bits; hashing removes the embedded creation timestamps.
pub fn opaque_id() -> String {
    hex_hash(format!("{}{}", Ulid::new(), Ulid::new()).as_bytes())[..32].to_owned()
}

pub fn folded_path(path: &str) -> String {
    path.nfkc()
        .flat_map(char::to_lowercase)
        .collect::<String>()
        .nfc()
        .collect()
}

fn reserved_segment(segment: &str) -> bool {
    let stem = segment
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && matches!(stem.as_bytes()[3], b'1'..=b'9')
}

fn valid_segment(segment: &str) -> bool {
    if segment.is_empty()
        || segment == "."
        || segment == ".."
        || segment.ends_with(['.', ' '])
        || segment
            .chars()
            .any(|c| c.is_control() || matches!(c, '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        || reserved_segment(segment)
    {
        return false;
    }
    let encoded = segment.to_ascii_lowercase();
    !(encoded.contains("%2f")
        || encoded.contains("%5c")
        || encoded.contains("%00")
        || encoded.contains("%2e")
        || encoded.contains("%25"))
}

pub fn validate_path(path: &str) -> Result<(), AppError> {
    if path.is_empty() || path.len() > 4096 || !path.split('/').all(valid_segment) {
        return Err(invalid("Ruta de sincronización inválida"));
    }
    Ok(())
}

fn ignored_segment(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.starts_with('.')
        || name.contains(".tmp.")
        || name.ends_with("~")
        || name.ends_with(".db")
        || name.ends_with(".sqlite")
        || name.ends_with(".sqlite3")
        || name.ends_with(".db-wal")
        || name.ends_with(".db-shm")
        || name.ends_with(".zip")
        || matches!(
            name.as_str(),
            "config.json" | "credentials.json" | "secrets.json"
        )
}

fn ext_is(path: &str, ext: &str) -> bool {
    Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case(ext))
}

fn classify(path: &str, folder: bool) -> Option<Kind> {
    let parts: Vec<&str> = path.split('/').collect();
    if parts[0] == FLOW {
        if parts[1..].iter().any(|p| ignored_segment(p)) {
            return None;
        }
        return match parts.as_slice() {
            [FLOW, "vault.json" | "tags.json"] if !folder => Some(Kind::Catalog),
            [FLOW, "calendars", "calendars.json"] if !folder => Some(Kind::Catalog),
            [FLOW, "calendars", _] if folder => Some(Kind::Folder),
            [FLOW, "calendars", _, file] if !folder && ext_is(file, "ics") => {
                Some(Kind::CalendarItem)
            }
            [FLOW, "assets" | "trash", _, ..] if folder => Some(Kind::Folder),
            [FLOW, "assets", _, ..] if !folder => Some(Kind::Asset),
            [FLOW, "trash", _, "metadata.json"] if !folder => Some(Kind::Trash),
            [FLOW, "trash", _, "payload", _, ..] if !folder => Some(Kind::Trash),
            _ => None,
        };
    }
    if parts.iter().any(|p| ignored_segment(p)) {
        return None;
    }
    if folder {
        Some(Kind::Folder)
    } else if ext_is(path, "md") {
        Some(Kind::Note)
    } else {
        None
    }
}

/// The fixed internal roots can be traversed but need not be replicated.
fn traversable(path: &str) -> bool {
    matches!(
        path,
        FLOW | ".flownotes/assets" | ".flownotes/calendars" | ".flownotes/trash"
    ) || classify(path, true).is_some()
}

pub fn validate_entry(entry: &Entry) -> Result<(), AppError> {
    validate_path(&entry.path)?;
    check_hash(&entry.hash)?;
    if entry.object_id.len() != 32
        || !entry
            .object_id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        || entry.logical_id.is_empty()
        || entry.logical_id.len() > 4096
    {
        return Err(invalid("Identidad de sincronización inválida"));
    }
    if classify(&entry.path, entry.kind == Kind::Folder) != Some(entry.kind) {
        return Err(invalid("Ruta fuera del contenido sincronizable"));
    }
    if entry.kind == Kind::Folder
        && (entry.size != 0 || entry.hash != EMPTY_HASH || !entry.blocks.is_empty())
    {
        return Err(invalid("Carpeta sincronizada con contenido inválido"));
    }
    Ok(())
}

pub fn validate_snapshot(snapshot: &Snapshot) -> Result<(), AppError> {
    let mut paths: BTreeMap<String, Kind> = BTreeMap::new();
    let mut identities = BTreeSet::new();
    for (key, entry) in snapshot {
        validate_entry(entry)?;
        if key != &entry.object_id || !identities.insert((entry.kind, entry.logical_id.as_str())) {
            return Err(invalid("Identidad de contenido duplicada"));
        }
        let folded = folded_path(&entry.path);
        if paths.insert(folded, entry.kind).is_some() {
            return Err(invalid("Colisión de rutas de sincronización"));
        }
    }
    for path in paths.keys() {
        for (index, _) in path.match_indices('/') {
            if paths
                .get(&path[..index])
                .is_some_and(|kind| *kind != Kind::Folder)
            {
                return Err(invalid("Un archivo ocupa la ruta de una carpeta"));
            }
        }
    }
    Ok(())
}

pub fn safe_path(root: &Path, rel: &str) -> Result<PathBuf, AppError> {
    validate_path(rel)?;
    let root_meta = fs::symlink_metadata(root)?;
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return Err(invalid("El Vault debe ser un directorio real"));
    }
    let mut current = root.to_path_buf();
    let parts: Vec<_> = rel.split('/').collect();
    for (index, part) in parts.iter().enumerate() {
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(invalid(
                    "No se permiten enlaces simbólicos en sincronización",
                ));
            }
            Ok(meta) if index + 1 != parts.len() && !meta.is_dir() => {
                return Err(invalid("Una ruta de sincronización está ocupada"));
            }
            Ok(meta) if index + 1 == parts.len() && !meta.is_file() && !meta.is_dir() => {
                return Err(invalid("Tipo de archivo no admitido"));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(current)
}

fn relative(root: &Path, path: &Path) -> Result<String, AppError> {
    path.strip_prefix(root)
        .map_err(|_| invalid("Ruta externa al Vault"))?
        .to_str()
        .map(|s| s.replace(std::path::MAIN_SEPARATOR, "/"))
        .ok_or_else(|| invalid("Nombre de archivo no compatible"))
}

/// Find the YAML region without transforming the rest of the document.
fn yaml_region(raw: &str) -> Result<Option<(usize, usize)>, AppError> {
    let bom = usize::from(raw.starts_with('\u{feff}')) * '\u{feff}'.len_utf8();
    let content = &raw[bom..];
    let open_len = if content.starts_with("---\r\n") {
        5
    } else if content.starts_with("---\n") {
        4
    } else {
        return Ok(None);
    };
    let start = bom + open_len;
    let mut offset = start;
    for line in raw[start..].split_inclusive('\n') {
        if line.trim_end_matches(['\n', '\r', ' ', '\t']) == "---" {
            return Ok(Some((start, offset)));
        }
        offset += line.len();
    }
    Err(invalid("Frontmatter sin cierre"))
}

fn note_identity(raw: &str) -> Result<Option<String>, AppError> {
    let Some((start, end)) = yaml_region(raw)? else {
        return Ok(None);
    };
    let yaml: serde_yaml::Value = serde_yaml::from_str(&raw[start..end])?;
    match yaml {
        serde_yaml::Value::Null => Ok(None),
        serde_yaml::Value::Mapping(mapping) => match mapping
            .get(serde_yaml::Value::String("id".into()))
        {
            Some(serde_yaml::Value::String(id)) if !id.trim().is_empty() => {
                Ok(Some(id.trim().into()))
            }
            Some(serde_yaml::Value::Null) | Some(serde_yaml::Value::String(_)) | None => Ok(None),
            _ => Err(invalid("ID de nota inválido")),
        },
        _ => Err(invalid("Frontmatter debe ser un mapa YAML")),
    }
}

fn add_note_id(raw: &str) -> Result<String, AppError> {
    let id = Ulid::new().to_string();
    let newline = if raw.starts_with("---\r\n") || raw.starts_with("\u{feff}---\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let bom = if raw.starts_with('\u{feff}') {
        "\u{feff}"
    } else {
        ""
    };
    match yaml_region(raw)? {
        None => Ok(format!(
            "{bom}---{newline}id: {id}{newline}---{newline}{newline}{}",
            raw.strip_prefix(bom).unwrap_or(raw)
        )),
        Some((start, end)) => {
            let value: serde_yaml::Value = serde_yaml::from_str(&raw[start..end])?;
            let mut mapping = match value {
                serde_yaml::Value::Mapping(mapping) => mapping,
                serde_yaml::Value::Null => serde_yaml::Mapping::new(),
                _ => return Err(invalid("Frontmatter debe ser un mapa YAML")),
            };
            let key = serde_yaml::Value::String("id".into());
            // Preserve the original YAML byte-for-byte when the id key was absent.
            if !mapping.contains_key(&key) {
                Ok(format!("{}id: {id}{newline}{}", &raw[..end], &raw[end..]))
            } else {
                mapping.insert(key, serde_yaml::Value::String(id));
                let serialized = serde_yaml::to_string(&mapping)?;
                let serialized = if newline == "\r\n" {
                    serialized.replace('\n', newline)
                } else {
                    serialized
                };
                Ok(format!("{}{}{}", &raw[..start], serialized, &raw[end..]))
            }
        }
    }
}

fn walk(root: &Path) -> Result<(Vec<(String, Kind)>, MigrationPreview), AppError> {
    safe_path(root, FLOW)?;
    let mut entries = Vec::new();
    let mut result = MigrationPreview::default();
    let mut paths = BTreeSet::new();
    let mut identities = BTreeSet::new();
    let mut iterator = WalkDir::new(root)
        .follow_links(false)
        .sort_by_file_name()
        .into_iter();
    while let Some(entry) = iterator.next() {
        let entry = entry.map_err(|error| invalid(format!("No se pudo leer el Vault: {error}")))?;
        if entry.depth() == 0 {
            continue;
        }
        let rel = relative(root, entry.path())?;
        let folder = entry.file_type().is_dir();
        if folder && !traversable(&rel) {
            iterator.skip_current_dir();
            result.ignored.push(rel);
            continue;
        }
        if entry.file_type().is_symlink() {
            result.issues.push(format!("Enlace simbólico: {rel}"));
            continue;
        }
        let Some(kind) = classify(&rel, folder) else {
            if !folder {
                result.ignored.push(rel);
            }
            continue;
        };
        if let Err(error) = validate_path(&rel) {
            result.issues.push(format!("{rel}: {error}"));
            if folder {
                iterator.skip_current_dir();
            }
            continue;
        }
        if !paths.insert(folded_path(&rel)) {
            result.issues.push(format!("Colisión de ruta: {rel}"));
        }
        if !folder {
            result.files += 1;
            result.bytes = result.bytes.saturating_add(
                entry
                    .metadata()
                    .map_err(|error| invalid(error.to_string()))?
                    .len(),
            );
        }
        let id = match kind {
            Kind::Note => {
                match fs::read_to_string(entry.path())
                    .map_err(AppError::from)
                    .and_then(|raw| note_identity(&raw))
                {
                    Ok(Some(id)) => Some(id),
                    Ok(None) => {
                        result.legacy_notes += 1;
                        None
                    }
                    Err(error) => {
                        result.issues.push(format!("Nota inválida: {rel}: {error}"));
                        None
                    }
                }
            }
            Kind::CalendarItem => match fs::read_to_string(entry.path())
                .map_err(AppError::from)
                .and_then(|raw| parse_ics_resource(&raw))
            {
                Ok(resource) => Some(resource.uid),
                Err(error) => {
                    result
                        .issues
                        .push(format!("Recurso de calendario inválido: {rel}: {error}"));
                    None
                }
            },
            _ => None,
        };
        if let Some(id) = id {
            if !identities.insert((kind, id)) {
                result.issues.push(format!("Identidad duplicada: {rel}"));
            }
        }
        entries.push((rel, kind));
    }
    Ok((entries, result))
}

pub fn preview(root: &Path) -> Result<MigrationPreview, AppError> {
    Ok(walk(root)?.1)
}

pub fn prepare_migration(root: &Path, suppressor: &EchoSuppressor) -> Result<(), AppError> {
    let (entries, preview) = walk(root)?;
    if !preview.issues.is_empty() {
        return Err(invalid(format!(
            "Hay {} elementos que requieren revisión antes de sincronizar",
            preview.issues.len()
        )));
    }
    for (rel, kind) in entries {
        if kind != Kind::Note {
            continue;
        }
        let path = safe_path(root, &rel)?;
        let raw = fs::read_to_string(&path)?;
        if note_identity(&raw)?.is_none() {
            let converted = add_note_id(&raw)?;
            if fs::read_to_string(safe_path(root, &rel)?)? != raw {
                return Err(invalid("Una nota cambió durante la preparación"));
            }
            suppressor.mark_internal_write(&rel);
            write_atomic(&path, converted.as_bytes())?;
        }
    }
    Ok(())
}

fn folder_filesystem_id(path: &Path) -> Result<Option<String>, AppError> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(invalid("Ruta de carpeta inválida"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(Some(format!("{}:{}", metadata.dev(), metadata.ino())))
    }
    #[cfg(not(unix))]
    Ok(None)
}

/// Build a coherent scan whose bytes are retained in the durable staging cache.
/// Compare against all known local/remote identities supplied by caller.
pub fn scan_vault(root: &Path, known: &Snapshot, journal: &Journal) -> Result<Snapshot, AppError> {
    let (paths, preview) = walk(root)?;
    if !preview.issues.is_empty() || preview.legacy_notes > 0 {
        return Err(invalid(
            "El Vault contiene archivos sin identidad o rutas que requieren revisión",
        ));
    }
    let by_identity: BTreeMap<_, _> = known
        .values()
        .map(|entry| ((entry.kind, entry.logical_id.as_str()), entry))
        .collect();
    let by_path: BTreeMap<_, _> = known
        .values()
        .map(|entry| (entry.path.as_str(), entry))
        .collect();
    let filesystem_folders = journal.folder_ids()?;
    let mut folder_candidates = BTreeMap::new();
    let mut reserved_folder_ids = BTreeSet::new();
    for (rel, _) in paths.iter().filter(|(_, kind)| *kind == Kind::Folder) {
        let identity = folder_filesystem_id(&safe_path(root, rel)?)?;
        if let Some(previous_id) = identity
            .as_ref()
            .and_then(|id| filesystem_folders.get(id))
            .filter(|id| {
                known
                    .get(*id)
                    .is_some_and(|entry| entry.kind == Kind::Folder)
            })
        {
            folder_candidates.insert(rel.clone(), previous_id.clone());
            reserved_folder_ids.insert(previous_id.clone());
        }
    }
    let canonical_root = root.canonicalize()?;
    let mut current_folder_ids = BTreeMap::new();
    let mut snapshot = Snapshot::new();
    for (rel, kind) in paths {
        let path = safe_path(root, &rel)?;
        let (hash, size) = if kind == Kind::Folder {
            (EMPTY_HASH.into(), 0)
        } else {
            if !path.canonicalize()?.starts_with(&canonical_root) {
                return Err(invalid("Archivo fuera del Vault"));
            }
            let captured = journal.capture_file(&path)?;
            if !safe_path(root, &rel)?
                .canonicalize()?
                .starts_with(&canonical_root)
            {
                return Err(invalid("Archivo fuera del Vault"));
            }
            captured
        };
        let logical_id = match kind {
            Kind::Note => {
                let raw = String::from_utf8(journal.read_content(&hash)?)
                    .map_err(|_| invalid("Nota no codificada en UTF-8"))?;
                note_identity(&raw)?.ok_or_else(|| invalid("La nota requiere un identificador"))?
            }
            Kind::CalendarItem => {
                let raw = String::from_utf8(journal.read_content(&hash)?)
                    .map_err(|_| invalid("Calendario no codificado en UTF-8"))?;
                parse_ics_resource(&raw)?.uid
            }
            Kind::Folder => folder_candidates
                .get(&rel)
                .and_then(|id| known.get(id))
                .or_else(|| {
                    by_path.get(rel.as_str()).copied().filter(|entry| {
                        entry.kind == kind && !reserved_folder_ids.contains(&entry.object_id)
                    })
                })
                .map(|entry| entry.logical_id.clone())
                .unwrap_or_else(opaque_id),
            _ => rel.clone(),
        };
        let previous = by_identity.get(&(kind, logical_id.as_str()));
        let object_id = previous
            .map(|entry| entry.object_id.clone())
            .unwrap_or_else(opaque_id);
        let blocks = previous
            .filter(|entry| entry.hash == hash)
            .map(|entry| entry.blocks.clone())
            .unwrap_or_default();
        let entry = Entry {
            object_id: object_id.clone(),
            kind,
            logical_id,
            path: rel,
            hash,
            size,
            blocks,
        };
        if kind == Kind::Folder {
            if let Some(identity) = folder_filesystem_id(&path)? {
                current_folder_ids.insert(identity, object_id.clone());
            }
        }
        if snapshot.insert(object_id, entry).is_some() {
            return Err(invalid("Identidad duplicada en el Vault"));
        }
    }
    validate_snapshot(&snapshot)?;
    journal.replace_folder_ids(&current_folder_ids)?;
    Ok(snapshot)
}

/// Ensure the decrypted object identity matches the file itself for structured data.
pub fn verify_content_identity(entry: &Entry, journal: &Journal) -> Result<(), AppError> {
    validate_entry(entry)?;
    if entry.kind == Kind::Folder {
        return Ok(());
    }
    let path = journal.content_path(&entry.hash)?;
    let (hash, size) = super::journal::hash_file(&path)?;
    if hash != entry.hash || size != entry.size {
        return Err(invalid("Contenido sincronizado inválido"));
    }
    match entry.kind {
        Kind::Note => {
            let raw = fs::read_to_string(path)?;
            if note_identity(&raw)?.as_deref() != Some(entry.logical_id.as_str()) {
                return Err(invalid(
                    "La identidad de la nota no coincide con el manifiesto",
                ));
            }
        }
        Kind::CalendarItem => {
            let raw = fs::read_to_string(path)?;
            if parse_ics_resource(&raw)?.uid != entry.logical_id {
                return Err(invalid(
                    "La identidad del calendario no coincide con el manifiesto",
                ));
            }
        }
        Kind::Catalog => {
            if entry.logical_id != entry.path {
                return Err(invalid("La identidad del catálogo es inválida"));
            }
            let _: serde_json::Value = serde_json::from_reader(fs::File::open(path)?)?;
        }
        Kind::Asset | Kind::Trash if entry.logical_id != entry.path => {
            return Err(invalid("La identidad del archivo es inválida"));
        }
        _ => {}
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn inventory_preserves_note_identity_and_unknown_yaml_after_move() {
        let root = TempDir::new().unwrap();
        let private = TempDir::new().unwrap();
        let journal = Journal::open(&private.path().join("sync.db")).unwrap();
        fs::write(
            root.path().join("nota.md"),
            "---\nextra: valor\n---\n\nTexto original\n",
        )
        .unwrap();
        prepare_migration(root.path(), &EchoSuppressor::default()).unwrap();
        let converted = fs::read_to_string(root.path().join("nota.md")).unwrap();
        assert!(converted.contains("extra: valor\n"));
        assert!(converted.ends_with("\n\nTexto original\n"));
        let first = scan_vault(root.path(), &Snapshot::new(), &journal).unwrap();
        fs::rename(root.path().join("nota.md"), root.path().join("movida.md")).unwrap();
        let second = scan_vault(root.path(), &first, &journal).unwrap();
        assert_eq!(
            first.keys().collect::<Vec<_>>(),
            second.keys().collect::<Vec<_>>()
        );
        assert_eq!(second.values().next().unwrap().path, "movida.md");
    }

    #[cfg(unix)]
    #[test]
    fn empty_folder_rename_preserves_identity() {
        let root = tempfile::tempdir().unwrap();
        let private = tempfile::tempdir().unwrap();
        let journal = Journal::open(&private.path().join("sync.db")).unwrap();
        fs::create_dir(root.path().join("Original")).unwrap();
        let first = scan_vault(root.path(), &Snapshot::new(), &journal).unwrap();
        fs::rename(root.path().join("Original"), root.path().join("Movida")).unwrap();
        let second = scan_vault(root.path(), &first, &journal).unwrap();
        assert_eq!(
            first.keys().collect::<Vec<_>>(),
            second.keys().collect::<Vec<_>>()
        );
        assert_eq!(second.values().next().unwrap().path, "Movida");
    }

    #[test]
    fn rejects_unsafe_and_casefold_paths() {
        for path in [
            "../n.md",
            "/x.md",
            ".flownotes/assets/..%2f/no",
            "C:/x",
            "AUX.md",
            "dir\\x.md",
            "dir./x",
        ] {
            assert!(validate_path(path).is_err(), "{path}");
        }
        let root = TempDir::new().unwrap();
        let private = TempDir::new().unwrap();
        let outside = TempDir::new().unwrap();
        let _journal = Journal::open(&private.path().join("sync.db")).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.path(), root.path().join("externo")).unwrap();
            assert!(safe_path(root.path(), "externo/n.md").is_err());
            assert!(!preview(root.path()).unwrap().issues.is_empty());
        }
        assert_eq!(folded_path("Été.md"), folded_path("E\u{301}té.md"));
    }

    #[test]
    fn inventory_excludes_backups_index_and_hidden_files_but_keeps_empty_folders() {
        let root = TempDir::new().unwrap();
        let private = TempDir::new().unwrap();
        let journal = Journal::open(&private.path().join("sync.db")).unwrap();
        fs::create_dir_all(root.path().join("Vacía")).unwrap();
        fs::create_dir_all(root.path().join(".flownotes/history")).unwrap();
        fs::write(
            root.path().join(".flownotes/history/history.md"),
            b"privado",
        )
        .unwrap();
        fs::write(root.path().join("secrets.json"), b"privado").unwrap();
        fs::write(root.path().join("index.db"), b"privado").unwrap();
        let snapshot = scan_vault(root.path(), &Snapshot::new(), &journal).unwrap();
        assert_eq!(snapshot.len(), 1);
        assert_eq!(snapshot.values().next().unwrap().path, "Vacía");
    }
}
