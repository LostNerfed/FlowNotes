use crate::atomic_fs::write_atomic;
use crate::error::AppError;
use crate::frontmatter::serialize_markdown_note;
use crate::models::{AppConfig, FontStyle, NoteFrontmatter, TagDef, VaultSummary};
use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use ulid::Ulid;
use walkdir::WalkDir;

const FLOWNOTES_DIR: &str = ".flownotes";
const VAULT_SUBDIRS: [&str; 4] = ["agenda", "assets", "history", "trash"];
const CONFIG_FILE: &str = "config.json";
const VAULT_META_FILE: &str = "vault.json";
const TAGS_FILE: &str = "tags.json";
const BIENVENIDA_FILE: &str = "Bienvenida.md";

const BIENVENIDA_BODY: &str = r#"# Bienvenida a FlowNotes

Este es tu espacio de trabajo local-first: cada página es un archivo `.md` legible dentro de tu carpeta Vault, listo para editarse en FlowNotes o respaldarse fácilmente.

## Primeros pasos

- **Buscar rápido:** Pulsa `Cmd+K` para encontrar cualquier nota o crear una nueva al instante.
- **Comandos de bloque:** Escribe `/` dentro del editor para insertar encabezados, listas de tareas, callouts, bloques desplegables o código.
- **Enlaces entre notas:** Escribe `[[` para enlazar otra página y consultar sus referencias en el panel de backlinks.
- **Organización:** Crea carpetas y páginas desde la barra lateral; si cambias el título H1, el archivo `.md` y los enlaces entrantes se actualizan automáticamente.

## Protección de tus notas

FlowNotes guarda tu **Papelera**, tu **Historial de versiones** y tus **Respaldos `.zip`** rotativos para que nunca pierdas un apunte importante.
"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultMetadata {
    version: u32,
    name: String,
    created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TagsFile {
    version: u32,
    tags: Vec<TagDef>,
}

fn now_rfc3339() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn derive_vault_name(vault_path: &Path) -> String {
    vault_path
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("Mi Vault")
        .to_string()
}

fn is_hidden_flownotes(entry: &walkdir::DirEntry) -> bool {
    entry.file_name().to_str() == Some(FLOWNOTES_DIR)
}

fn is_markdown_note(entry: &walkdir::DirEntry) -> bool {
    if !entry.file_type().is_file() {
        return false;
    }
    let Some(name) = entry.file_name().to_str() else {
        return false;
    };
    if name.contains(".tmp.") {
        return false;
    }
    entry
        .path()
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("md"))
        .unwrap_or(false)
}

fn count_markdown_notes(vault_path: &Path) -> usize {
    WalkDir::new(vault_path)
        .into_iter()
        .filter_entry(|entry| entry.depth() == 0 || !is_hidden_flownotes(entry))
        .filter_map(Result::ok)
        .filter(is_markdown_note)
        .count()
}

fn write_welcome_note(vault_path: &Path) -> Result<(), AppError> {
    let now = now_rfc3339();
    let fm = NoteFrontmatter {
        id: Ulid::new().to_string(),
        title: "Bienvenida".to_string(),
        icon: Some("👋".to_string()),
        cover: None,
        tags: Vec::new(),
        favorite: true,
        full_width: false,
        font_style: FontStyle::Sans,
        created_at: now.clone(),
        updated_at: now,
    };
    let content = serialize_markdown_note(&fm, BIENVENIDA_BODY)?;
    write_atomic(&vault_path.join(BIENVENIDA_FILE), content.as_bytes())
}

/// Returns the derived SQLite index path strictly outside the Vault directory:
/// `<app_data_dir>/indexes/<sha256-vault-path>/index.db`.
pub fn index_db_path(app_data_dir: &Path, vault_path: &Path) -> PathBuf {
    let normalized = vault_path
        .canonicalize()
        .unwrap_or_else(|_| vault_path.to_path_buf());
    let mut hasher = Sha256::new();
    hasher.update(normalized.to_string_lossy().as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    app_data_dir.join("indexes").join(hex).join("index.db")
}

/// Loads `config.json` from `app_data_dir`, returning defaults if it does not exist yet.
pub fn load_app_config(app_data_dir: &Path) -> Result<AppConfig, AppError> {
    let config_path = app_data_dir.join(CONFIG_FILE);
    match fs::read(&config_path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(AppConfig::default()),
        Err(err) => Err(AppError::Io(err)),
    }
}

/// Saves `config.json` atomically inside `app_data_dir`.
pub fn save_app_config(app_data_dir: &Path, cfg: &AppConfig) -> Result<(), AppError> {
    let bytes = serde_json::to_vec_pretty(cfg)?;
    write_atomic(&app_data_dir.join(CONFIG_FILE), &bytes)
}

/// Returns the 5 default FlowNotes tags.
pub fn default_tags() -> Vec<TagDef> {
    vec![
        TagDef {
            id: "tag_docencia".to_string(),
            name: "Docencia".to_string(),
            color: "blue".to_string(),
        },
        TagDef {
            id: "tag_estudio".to_string(),
            name: "Estudio".to_string(),
            color: "purple".to_string(),
        },
        TagDef {
            id: "tag_evento".to_string(),
            name: "Evento".to_string(),
            color: "orange".to_string(),
        },
        TagDef {
            id: "tag_entrega".to_string(),
            name: "Entrega".to_string(),
            color: "red".to_string(),
        },
        TagDef {
            id: "tag_personal".to_string(),
            name: "Personal".to_string(),
            color: "green".to_string(),
        },
    ]
}

/// Reads `.flownotes/tags.json`, returning `default_tags()` when the file is absent.
pub fn read_tags(vault_path: &Path) -> Result<Vec<TagDef>, AppError> {
    let path = vault_path.join(FLOWNOTES_DIR).join(TAGS_FILE);
    match fs::read(&path) {
        Ok(bytes) => {
            let file: TagsFile = serde_json::from_slice(&bytes)?;
            Ok(file.tags)
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(default_tags()),
        Err(err) => Err(AppError::Io(err)),
    }
}

/// Writes `.flownotes/tags.json` atomically.
pub fn write_tags(vault_path: &Path, tags: &[TagDef]) -> Result<(), AppError> {
    let file = TagsFile {
        version: 1,
        tags: tags.to_vec(),
    };
    let bytes = serde_json::to_vec_pretty(&file)?;
    write_atomic(&vault_path.join(FLOWNOTES_DIR).join(TAGS_FILE), &bytes)
}

/// Initializes a new Vault or loads an existing one, ensuring `.flownotes/` metadata
/// directories, `vault.json`, `tags.json`, and initial `Bienvenida.md` (when empty).
pub fn init_or_load_vault(vault_path: &Path, app_data_dir: &Path) -> Result<VaultSummary, AppError> {
    if vault_path.exists() && !vault_path.is_dir() {
        return Err(AppError::InvalidInput(
            "La ruta seleccionada no es una carpeta".to_string(),
        ));
    }

    fs::create_dir_all(vault_path)?;
    let flownotes_dir = vault_path.join(FLOWNOTES_DIR);
    fs::create_dir_all(&flownotes_dir)?;
    for subdir in VAULT_SUBDIRS {
        fs::create_dir_all(flownotes_dir.join(subdir))?;
    }

    let vault_meta_path = flownotes_dir.join(VAULT_META_FILE);
    let is_new_vault = !vault_meta_path.exists();
    let vault_name = if !is_new_vault {
        let bytes = fs::read(&vault_meta_path)?;
        let meta: VaultMetadata = serde_json::from_slice(&bytes)?;
        if meta.name.trim().is_empty() {
            derive_vault_name(vault_path)
        } else {
            meta.name
        }
    } else {
        let name = derive_vault_name(vault_path);
        let meta = VaultMetadata {
            version: 1,
            name: name.clone(),
            created_at: now_rfc3339(),
        };
        let bytes = serde_json::to_vec_pretty(&meta)?;
        write_atomic(&vault_meta_path, &bytes)?;
        name
    };

    let tags_path = flownotes_dir.join(TAGS_FILE);
    if !tags_path.exists() {
        write_tags(vault_path, &default_tags())?;
    }

    let mut note_count = count_markdown_notes(vault_path);
    if is_new_vault && note_count == 0 {
        write_welcome_note(vault_path)?;
        note_count = 1;
    }

    let db_path = index_db_path(app_data_dir, vault_path);
    let needs_rebuild = !db_path.exists();

    Ok(VaultSummary {
        name: vault_name,
        path: vault_path.to_string_lossy().into_owned(),
        note_count,
        needs_rebuild,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ThemeMode;
    use tempfile::TempDir;

    #[test]
    fn init_or_load_vault_creates_flownotes_structure_and_sqlite_path_outside_vault() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();

        let summary = init_or_load_vault(vault_dir.path(), app_data_dir.path()).unwrap();
        assert_eq!(summary.note_count, 1);
        assert!(summary.needs_rebuild);

        let flownotes = vault_dir.path().join(".flownotes");
        assert!(flownotes.join("vault.json").is_file());
        assert!(flownotes.join("tags.json").is_file());
        assert!(flownotes.join("agenda").is_dir());
        assert!(flownotes.join("assets").is_dir());
        assert!(flownotes.join("history").is_dir());
        assert!(flownotes.join("trash").is_dir());
        assert!(vault_dir.path().join("Bienvenida.md").is_file());

        let tags = read_tags(vault_dir.path()).unwrap();
        let tag_names: Vec<&str> = tags.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(
            tag_names,
            vec!["Docencia", "Estudio", "Evento", "Entrega", "Personal"]
        );

        let db_path = index_db_path(app_data_dir.path(), vault_dir.path());
        assert!(!db_path.starts_with(vault_dir.path()));
        assert!(db_path.starts_with(app_data_dir.path()));
        assert!(db_path.ends_with("index.db"));
    }

    #[test]
    fn init_or_load_vault_does_not_overwrite_existing_notes_or_seed_bienvenida() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();

        std::fs::write(vault_dir.path().join("Existente.md"), "# Existente\n").unwrap();

        let summary = init_or_load_vault(vault_dir.path(), app_data_dir.path()).unwrap();
        assert_eq!(summary.note_count, 1);
        assert!(!vault_dir.path().join("Bienvenida.md").exists());
    }

    #[test]
    fn reopening_initialized_vault_with_zero_notes_does_not_recreate_bienvenida() {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();

        let first = init_or_load_vault(vault_dir.path(), app_data_dir.path()).unwrap();
        assert_eq!(first.note_count, 1);
        let bienvenida = vault_dir.path().join("Bienvenida.md");
        assert!(bienvenida.is_file());

        // Simulate user deleting / moving all notes (including Bienvenida.md) to trash
        std::fs::remove_file(&bienvenida).unwrap();

        let reopened = init_or_load_vault(vault_dir.path(), app_data_dir.path()).unwrap();
        assert_eq!(reopened.note_count, 0);
        assert!(!bienvenida.exists());
    }

    #[test]
    fn app_config_round_trip_and_tags_write() {
        let app_data_dir = TempDir::new().unwrap();
        let vault_dir = TempDir::new().unwrap();

        let default_cfg = load_app_config(app_data_dir.path()).unwrap();
        assert!(default_cfg.active_vault_path.is_none());
        assert_eq!(default_cfg.backup_retention_days, 14);
        assert_eq!(default_cfg.theme, ThemeMode::System);

        let mut cfg = default_cfg;
        cfg.active_vault_path = Some(vault_dir.path().to_string_lossy().into_owned());
        cfg.recent_vaults = vec![vault_dir.path().to_string_lossy().into_owned()];
        cfg.theme = ThemeMode::Dark;
        cfg.sidebar_collapsed = true;
        save_app_config(app_data_dir.path(), &cfg).unwrap();

        let loaded = load_app_config(app_data_dir.path()).unwrap();
        assert_eq!(loaded, cfg);

        init_or_load_vault(vault_dir.path(), app_data_dir.path()).unwrap();
        let mut tags = read_tags(vault_dir.path()).unwrap();
        tags.push(TagDef {
            id: "tag_custom".to_string(),
            name: "Investigación".to_string(),
            color: "yellow".to_string(),
        });
        write_tags(vault_dir.path(), &tags).unwrap();
        assert_eq!(read_tags(vault_dir.path()).unwrap(), tags);
    }
}
