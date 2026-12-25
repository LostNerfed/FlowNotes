use crate::atomic_fs::{resolve_unique_path, sanitize_filename, write_atomic};
use crate::error::AppError;
use crate::frontmatter::{parse_markdown_note, serialize_markdown_note};
use crate::models::{
    FontStyle, MoveResult, NoteDocument, NoteFrontmatter, NoteMeta, RenameResult, SaveNoteInput,
    TreeNode,
};
use chrono::{SecondsFormat, Utc};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use ulid::Ulid;
use walkdir::WalkDir;

const FLOWNOTES_DIR: &str = ".flownotes";
const ASSETS_DIR: &str = "assets";
const FALLBACK_TITLE: &str = "Sin título";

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

fn is_flownotes_entry(entry: &walkdir::DirEntry) -> bool {
    entry.file_name().to_str() == Some(FLOWNOTES_DIR)
}

fn file_stem_str(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn strip_md_ext(rel_path: &str) -> String {
    if rel_path.len() >= 3 && rel_path[rel_path.len() - 3..].eq_ignore_ascii_case(".md") {
        rel_path[..rel_path.len() - 3].to_string()
    } else {
        rel_path.to_string()
    }
}

fn normalize_slashes(s: &str) -> String {
    s.replace('\\', "/")
}

fn meta_from_frontmatter(fm: NoteFrontmatter, rel_path: String) -> NoteMeta {
    NoteMeta {
        id: fm.id,
        rel_path,
        title: fm.title,
        icon: fm.icon,
        cover: fm.cover,
        tags: fm.tags,
        favorite: fm.favorite,
        full_width: fm.full_width,
        font_style: fm.font_style,
        created_at: fm.created_at,
        updated_at: fm.updated_at,
    }
}

fn verify_within_vault(vault_path: &Path, candidate: &Path) -> Result<(), AppError> {
    if !vault_path.exists() {
        return Ok(());
    }
    let vault_canon = vault_path.canonicalize()?;
    let mut cur = candidate;
    loop {
        if let Ok(meta) = fs::symlink_metadata(cur) {
            if meta.file_type().is_symlink() {
                let canon = cur.canonicalize().map_err(|_| {
                    AppError::InvalidInput("La ruta escapa del Vault".to_string())
                })?;
                if !canon.starts_with(&vault_canon) {
                    return Err(AppError::InvalidInput(
                        "La ruta escapa del Vault".to_string(),
                    ));
                }
            } else if cur.exists() {
                let canon = cur.canonicalize()?;
                if !canon.starts_with(&vault_canon) {
                    return Err(AppError::InvalidInput(
                        "La ruta escapa del Vault".to_string(),
                    ));
                }
                break;
            }
        }
        if cur == vault_path {
            break;
        }
        let Some(parent) = cur.parent() else {
            return Err(AppError::InvalidInput(
                "La ruta escapa del Vault".to_string(),
            ));
        };
        cur = parent;
    }
    Ok(())
}

/// Validates and normalizes a vault-relative path, rejecting absolute paths, `..`
/// traversal, `.flownotes` access, and symlink escapes outside `vault_path`.
fn resolve_safe_rel(
    vault_path: &Path,
    rel_path: &str,
    allow_empty: bool,
) -> Result<(String, PathBuf), AppError> {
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
            ".." => {
                return Err(AppError::InvalidInput(format!("Ruta inválida: {rel_path}")));
            }
            other => parts.push(other),
        }
    }

    if parts.is_empty() {
        if allow_empty {
            return Ok((String::new(), vault_path.to_path_buf()));
        }
        return Err(AppError::InvalidInput("La ruta no puede estar vacía".to_string()));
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
    verify_within_vault(vault_path, &abs)?;

    Ok((norm, abs))
}

fn rel_path_from_abs(vault_path: &Path, abs_path: &Path) -> Result<String, AppError> {
    let relative = abs_path.strip_prefix(vault_path).map_err(|_| {
        AppError::InvalidInput("La ruta resultante está fuera del Vault".to_string())
    })?;
    let mut parts = Vec::new();
    for component in relative.components() {
        if let Component::Normal(seg) = component {
            parts.push(seg.to_string_lossy().into_owned());
        }
    }
    Ok(parts.join("/"))
}

fn fold_spanish_char(ch: char) -> (u32, u8) {
    match ch {
        'a' => (('a' as u32) * 2, 0),
        'á' => (('a' as u32) * 2, 1),
        'à' => (('a' as u32) * 2, 2),
        'â' => (('a' as u32) * 2, 3),
        'ä' => (('a' as u32) * 2, 4),
        'ã' => (('a' as u32) * 2, 5),
        'å' => (('a' as u32) * 2, 6),
        'e' => (('e' as u32) * 2, 0),
        'é' => (('e' as u32) * 2, 1),
        'è' => (('e' as u32) * 2, 2),
        'ê' => (('e' as u32) * 2, 3),
        'ë' => (('e' as u32) * 2, 4),
        'i' => (('i' as u32) * 2, 0),
        'í' => (('i' as u32) * 2, 1),
        'ì' => (('i' as u32) * 2, 2),
        'î' => (('i' as u32) * 2, 3),
        'ï' => (('i' as u32) * 2, 4),
        'o' => (('o' as u32) * 2, 0),
        'ó' => (('o' as u32) * 2, 1),
        'ò' => (('o' as u32) * 2, 2),
        'ô' => (('o' as u32) * 2, 3),
        'ö' => (('o' as u32) * 2, 4),
        'õ' => (('o' as u32) * 2, 5),
        'u' => (('u' as u32) * 2, 0),
        'ú' => (('u' as u32) * 2, 1),
        'ù' => (('u' as u32) * 2, 2),
        'û' => (('u' as u32) * 2, 3),
        'ü' => (('u' as u32) * 2, 4),
        'c' => (('c' as u32) * 2, 0),
        'ç' => (('c' as u32) * 2, 1),
        'n' => (('n' as u32) * 2, 0),
        'ñ' => (('n' as u32) * 2 + 1, 0),
        other => ((other as u32) * 2, 0),
    }
}

fn spanish_sort_keys(s: &str) -> (Vec<u32>, Vec<u8>) {
    let mut primary = Vec::with_capacity(s.len());
    let mut secondary = Vec::with_capacity(s.len());
    let mut chars = s.chars().peekable();

    while let Some(ch) = chars.next() {
        if ('\u{0300}'..='\u{036f}').contains(&ch) {
            continue;
        }
        let mut saw_tilde = false;
        let mut combining_rank: u8 = 0;
        while let Some(&next) = chars.peek() {
            if ('\u{0300}'..='\u{036f}').contains(&next) {
                chars.next();
                if next == '\u{0303}' {
                    saw_tilde = true;
                } else {
                    combining_rank = combining_rank.max(match next {
                        '\u{0301}' => 1,
                        '\u{0300}' => 2,
                        '\u{0302}' => 3,
                        '\u{0308}' => 4,
                        _ => 5,
                    });
                }
            } else {
                break;
            }
        }
        for lower in ch.to_lowercase() {
            if lower == 'n' && saw_tilde {
                primary.push(('n' as u32) * 2 + 1);
                secondary.push(combining_rank);
            } else {
                let (p, s_rank) = fold_spanish_char(lower);
                primary.push(p);
                let extra = if saw_tilde && s_rank == 0 { 5 } else { combining_rank };
                secondary.push(s_rank.max(extra));
            }
        }
    }

    (primary, secondary)
}

fn spanish_cmp(a: &str, b: &str) -> Ordering {
    let (pa, sa) = spanish_sort_keys(a);
    let (pb, sb) = spanish_sort_keys(b);
    pa.cmp(&pb).then_with(|| sa.cmp(&sb)).then_with(|| a.cmp(b))
}

fn build_note_node(vault_path: &Path, abs_path: &Path) -> Result<TreeNode, AppError> {
    let rel_path = rel_path_from_abs(vault_path, abs_path)?;
    let fallback_title = file_stem_str(abs_path);
    let raw = fs::read_to_string(abs_path)?;
    let (fm, _, _) = parse_markdown_note(&raw, &fallback_title);

    Ok(TreeNode {
        id: Some(fm.id),
        name: fm.title,
        rel_path,
        is_folder: false,
        icon: fm.icon,
        favorite: fm.favorite,
        children: Vec::new(),
    })
}

fn build_dir_children(vault_path: &Path, dir: &Path) -> Result<Vec<TreeNode>, AppError> {
    let mut nodes = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        if name == FLOWNOTES_DIR || is_tmp_name(name) {
            continue;
        }
        let path = entry.path();
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            let rel_path = rel_path_from_abs(vault_path, &path)?;
            let children = build_dir_children(vault_path, &path)?;
            nodes.push(TreeNode {
                id: None,
                name: name.to_string(),
                rel_path,
                is_folder: true,
                icon: None,
                favorite: false,
                children,
            });
        } else if file_type.is_file() && is_markdown_path(&path) {
            nodes.push(build_note_node(vault_path, &path)?);
        }
    }

    nodes.sort_by(|a, b| {
        (!a.is_folder)
            .cmp(&(!b.is_folder))
            .then_with(|| spanish_cmp(&a.name, &b.name))
    });
    Ok(nodes)
}

/// Builds the full Vault folder/note tree, excluding `.flownotes` and `.tmp.` files,
/// sorted folders-first and alphabetically respecting Spanish diacritics and `ñ`.
pub fn build_vault_tree(vault_path: &Path) -> Result<Vec<TreeNode>, AppError> {
    if !vault_path.exists() {
        return Err(AppError::NotFound(vault_path.to_string_lossy().into_owned()));
    }
    build_dir_children(vault_path, vault_path)
}

fn ensure_existing_dir(path: &Path, rel: &str) -> Result<(), AppError> {
    if !path.exists() {
        return Err(AppError::NotFound(rel.to_string()));
    }
    if !path.is_dir() {
        return Err(AppError::InvalidInput(format!(
            "La ruta no es una carpeta: {rel}"
        )));
    }
    Ok(())
}

/// Creates a sanitized, collision-free folder inside `parent_rel`.
pub fn create_folder(
    vault_path: &Path,
    parent_rel: &str,
    name: &str,
) -> Result<TreeNode, AppError> {
    create_folder_with_hook(vault_path, parent_rel, name, &mut |_| {})
}

/// Same as `create_folder`, invoking `before_write` with the target relative path
/// immediately before creating the directory on disk.
pub fn create_folder_with_hook(
    vault_path: &Path,
    parent_rel: &str,
    name: &str,
    before_write: &mut dyn FnMut(&str),
) -> Result<TreeNode, AppError> {
    let (parent_norm, parent_abs) = resolve_safe_rel(vault_path, parent_rel, true)?;
    ensure_existing_dir(&parent_abs, &parent_norm)?;

    let clean_name = sanitize_filename(name);
    if clean_name.eq_ignore_ascii_case(FLOWNOTES_DIR) {
        return Err(AppError::InvalidInput(
            "No se permite crear una carpeta llamada .flownotes".to_string(),
        ));
    }

    let target_abs = resolve_unique_path(&parent_abs, &clean_name, "", None);
    let rel_path = rel_path_from_abs(vault_path, &target_abs)?;
    before_write(&rel_path);
    fs::create_dir_all(&target_abs)?;

    let final_name = target_abs
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or(clean_name);

    Ok(TreeNode {
        id: None,
        name: final_name,
        rel_path,
        is_folder: true,
        icon: None,
        favorite: false,
        children: Vec::new(),
    })
}

fn normalize_title(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        FALLBACK_TITLE.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Creates a new Markdown note with YAML frontmatter and atomic write inside `parent_rel`.
pub fn create_note(
    vault_path: &Path,
    parent_rel: &str,
    title: &str,
) -> Result<NoteDocument, AppError> {
    create_note_with_hook(vault_path, parent_rel, title, &mut |_| {})
}

/// Same as `create_note`, invoking `before_write` with the target relative path
/// immediately before writing the file atomically.
pub fn create_note_with_hook(
    vault_path: &Path,
    parent_rel: &str,
    title: &str,
    before_write: &mut dyn FnMut(&str),
) -> Result<NoteDocument, AppError> {
    let (parent_norm, parent_abs) = resolve_safe_rel(vault_path, parent_rel, true)?;
    ensure_existing_dir(&parent_abs, &parent_norm)?;

    let effective_title = normalize_title(title);
    let target_abs = resolve_unique_path(&parent_abs, &effective_title, "md", None);
    let now = now_rfc3339();
    let fm = NoteFrontmatter {
        id: Ulid::new().to_string(),
        title: effective_title,
        icon: None,
        cover: None,
        tags: Vec::new(),
        favorite: false,
        full_width: false,
        font_style: FontStyle::Sans,
        created_at: now.clone(),
        updated_at: now,
    };
    let body = String::new();
    let content = serialize_markdown_note(&fm, &body)?;
    let rel_path = rel_path_from_abs(vault_path, &target_abs)?;
    before_write(&rel_path);
    write_atomic(&target_abs, content.as_bytes())?;

    Ok(NoteDocument {
        content_hash: Some(sync_protocol::sha256(content.as_bytes())),
        meta: meta_from_frontmatter(fm, rel_path),
        body,
    })
}

/// Reads and parses a Markdown note identified by its Vault-relative path.
pub fn read_note_by_rel_path(vault_path: &Path, rel_path: &str) -> Result<NoteDocument, AppError> {
    let (norm_rel, abs_path) = resolve_safe_rel(vault_path, rel_path, false)?;
    if !is_markdown_path(&abs_path) {
        return Err(AppError::InvalidInput(
            "Solo se pueden leer notas Markdown (.md)".to_string(),
        ));
    }
    if !abs_path.is_file() {
        return Err(AppError::NotFound(norm_rel));
    }

    let fallback_title = file_stem_str(&abs_path);
    let raw = fs::read_to_string(&abs_path)?;
    let (fm, body, _) = parse_markdown_note(&raw, &fallback_title);

    Ok(NoteDocument {
        content_hash: Some(sync_protocol::sha256(raw.as_bytes())),
        meta: meta_from_frontmatter(fm, norm_rel),
        body,
    })
}

fn collect_markdown_files(vault_path: &Path) -> Vec<PathBuf> {
    WalkDir::new(vault_path)
        .into_iter()
        .filter_entry(|entry| entry.depth() == 0 || !is_flownotes_entry(entry))
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file() && is_markdown_path(entry.path()))
        .map(|entry| entry.into_path())
        .collect()
}

fn collect_markdown_subpaths(dir: &Path) -> Vec<String> {
    WalkDir::new(dir)
        .into_iter()
        .filter_entry(|entry| entry.depth() == 0 || !is_flownotes_entry(entry))
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file() && is_markdown_path(entry.path()))
        .filter_map(|entry| rel_path_from_abs(dir, entry.path()).ok())
        .collect()
}

fn has_homonym(vault_path: &Path, bare_stem: &str, exclude_rel: &str) -> bool {
    collect_markdown_files(vault_path).into_iter().any(|path| {
        let Ok(rel) = rel_path_from_abs(vault_path, &path) else {
            return false;
        };
        rel != exclude_rel && file_stem_str(&path) == bare_stem
    })
}

fn rewrite_links_after_note_change(
    vault_path: &Path,
    old_rel: &str,
    old_bare_stem: &str,
    had_homonym_before: bool,
    new_rel: &str,
    new_bare_stem: &str,
    new_title: &str,
    include_bare_stem_if_unique: bool,
    before_write: &mut dyn FnMut(&str),
) -> Result<Vec<String>, AppError> {
    let old_rel_stem = strip_md_ext(old_rel);
    let new_rel_stem = strip_md_ext(new_rel);
    let has_homonym_after = has_homonym(vault_path, new_bare_stem, new_rel);

    let mut old_stems = vec![old_rel_stem.clone()];
    if include_bare_stem_if_unique
        && !had_homonym_before
        && old_bare_stem != old_rel_stem
        && !has_homonym(vault_path, old_bare_stem, new_rel)
    {
        old_stems.push(old_bare_stem.to_string());
    }

    let link_new_stem = if has_homonym_after {
        new_rel_stem
    } else if include_bare_stem_if_unique {
        new_bare_stem.to_string()
    } else {
        new_rel_stem
    };

    let new_alias = if new_title != new_bare_stem {
        Some(new_title)
    } else {
        None
    };

    rewrite_wikilinks_in_vault_with_hook(
        vault_path,
        &old_stems,
        &link_new_stem,
        new_alias,
        before_write,
    )
}

/// Saves a note atomically, renaming the `.md` file when its title changed (sanitized
/// and collision-resolved) and rewriting incoming `[[WikiLinks]]` when renamed.
pub fn save_note_to_disk(
    vault_path: &Path,
    current_rel_path: &str,
    input: &SaveNoteInput,
) -> Result<(NoteDocument, Vec<String>), AppError> {
    save_note_to_disk_with_hook(vault_path, current_rel_path, input, &mut |_| {})
}

/// Same as `save_note_to_disk`, invoking `before_write` with each Vault-relative path
/// immediately before writing or renaming it on disk.
pub fn save_note_to_disk_with_hook(
    vault_path: &Path,
    current_rel_path: &str,
    input: &SaveNoteInput,
    before_write: &mut dyn FnMut(&str),
) -> Result<(NoteDocument, Vec<String>), AppError> {
    let (current_norm, current_abs) = resolve_safe_rel(vault_path, current_rel_path, false)?;
    if !is_markdown_path(&current_abs) {
        return Err(AppError::InvalidInput(
            "Solo se pueden guardar notas Markdown (.md)".to_string(),
        ));
    }
    if !current_abs.is_file() {
        return Err(AppError::NotFound(current_norm));
    }

    let old_bare_stem = file_stem_str(&current_abs);
    let existing_raw = fs::read_to_string(&current_abs)?;
    if input.expected_content_hash.as_ref().is_some_and(|expected| *expected != sync_protocol::sha256(existing_raw.as_bytes())) {
        return Err(AppError::InvalidInput("stale_content".into()));
    }
    let (existing_fm, _, _) = parse_markdown_note(&existing_raw, &old_bare_stem);

    let effective_title = normalize_title(&input.title);
    let title_changed = existing_fm.title != effective_title;
    let id = if input.note_id.trim().is_empty() {
        existing_fm.id
    } else {
        input.note_id.clone()
    };

    let fm = NoteFrontmatter {
        id,
        title: effective_title.clone(),
        icon: input.icon.clone(),
        cover: input.cover.clone(),
        tags: input.tags.clone(),
        favorite: input.favorite,
        full_width: input.full_width,
        font_style: input.font_style,
        created_at: existing_fm.created_at,
        updated_at: now_rfc3339(),
    };

    let parent_dir = current_abs.parent().unwrap_or(vault_path);
    let final_abs = if title_changed {
        resolve_unique_path(parent_dir, &effective_title, "md", Some(&current_abs))
    } else {
        current_abs.clone()
    };

    let serialized = serialize_markdown_note(&fm, &input.body)?;
    // Write to the current path first, then rename so case-only renames on APFS stay safe.
    let had_homonym_before = if final_abs != current_abs {
        has_homonym(vault_path, &old_bare_stem, &current_norm)
    } else {
        false
    };
    let final_rel = rel_path_from_abs(vault_path, &final_abs)?;
    before_write(&current_norm);
    write_atomic(&current_abs, serialized.as_bytes())?;
    let renamed = final_abs != current_abs;
    if renamed {
        before_write(&final_rel);
        fs::rename(&current_abs, &final_abs)?;
    }

    let rewritten_notes = if renamed {
        let new_bare_stem = file_stem_str(&final_abs);
        rewrite_links_after_note_change(
            vault_path,
            &current_norm,
            &old_bare_stem,
            had_homonym_before,
            &final_rel,
            &new_bare_stem,
            &fm.title,
            true,
            before_write,
        )?
    } else {
        Vec::new()
    };

    Ok((
        NoteDocument {
            content_hash: Some(sync_protocol::sha256(serialized.as_bytes())),
            meta: meta_from_frontmatter(fm, final_rel),
            body: input.body.clone(),
        },
        rewritten_notes,
    ))
}

fn rewrite_moved_folder_links(
    vault_path: &Path,
    old_folder_rel: &str,
    new_folder_rel: &str,
    subpaths: &[String],
    before_write: &mut dyn FnMut(&str),
) -> Result<Vec<String>, AppError> {
    let pairs: Vec<(String, String)> = subpaths
        .iter()
        .map(|sub_rel| {
            let sub_stem = strip_md_ext(sub_rel);
            (
                format!("{old_folder_rel}/{sub_stem}"),
                format!("{new_folder_rel}/{sub_stem}"),
            )
        })
        .collect();
    let mappings: HashMap<String, (&str, Option<&str>)> = pairs
        .iter()
        .map(|(old_stem, new_stem)| (old_stem.clone(), (new_stem.as_str(), None)))
        .collect();
    rewrite_wikilink_mappings_in_vault_with_hook(vault_path, &mappings, before_write)
}

/// Renames a folder or Markdown note (syncing frontmatter `title` and filename) and
/// optionally updates incoming `[[WikiLinks]]` across the Vault.
pub fn rename_node(
    vault_path: &Path,
    rel_path: &str,
    new_name: &str,
    update_links: bool,
) -> Result<RenameResult, AppError> {
    rename_node_with_hooks(vault_path, rel_path, new_name, update_links, None, &mut |_| {})
}

/// Same as `rename_node`, optionally preserving `existing_id` when a renamed note
/// lacks frontmatter `id`, and invoking `before_write` before each disk mutation.
pub fn rename_node_with_hooks(
    vault_path: &Path,
    rel_path: &str,
    new_name: &str,
    update_links: bool,
    existing_id: Option<&str>,
    before_write: &mut dyn FnMut(&str),
) -> Result<RenameResult, AppError> {
    let (src_norm, src_abs) = resolve_safe_rel(vault_path, rel_path, false)?;
    if !src_abs.exists() {
        return Err(AppError::NotFound(src_norm));
    }

    let parent_dir = src_abs.parent().unwrap_or(vault_path);
    if src_abs.is_dir() {
        let clean_name = sanitize_filename(new_name);
        if clean_name.eq_ignore_ascii_case(FLOWNOTES_DIR) {
            return Err(AppError::InvalidInput(
                "No se permite renombrar una carpeta a .flownotes".to_string(),
            ));
        }
        let final_abs = resolve_unique_path(parent_dir, &clean_name, "", Some(&src_abs));
        let renamed = final_abs != src_abs;
        let final_rel = rel_path_from_abs(vault_path, &final_abs)?;
        let subpaths = if renamed {
            collect_markdown_subpaths(&src_abs)
        } else {
            Vec::new()
        };
        if renamed {
            before_write(&src_norm);
            before_write(&final_rel);
            for sub_rel in &subpaths {
                before_write(&format!("{src_norm}/{sub_rel}"));
                before_write(&format!("{final_rel}/{sub_rel}"));
            }
            fs::rename(&src_abs, &final_abs)?;
        }
        let final_name = final_abs
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or(clean_name);

        let rewritten_notes = if update_links && renamed {
            rewrite_moved_folder_links(vault_path, &src_norm, &final_rel, &subpaths, before_write)?
        } else {
            Vec::new()
        };

        let children = build_dir_children(vault_path, &final_abs)?;
        let node = TreeNode {
            id: None,
            name: final_name.clone(),
            rel_path: final_rel.clone(),
            is_folder: true,
            icon: None,
            favorite: false,
            children,
        };
        return Ok(RenameResult {
            node,
            updated_rel_path: final_rel,
            updated_title: final_name,
            rewritten_notes,
            updated_content_hash: None,
        });
    }

    if !is_markdown_path(&src_abs) {
        return Err(AppError::InvalidInput(
            "Solo se pueden renombrar carpetas o notas Markdown (.md)".to_string(),
        ));
    }

    let old_bare_stem = file_stem_str(&src_abs);
    let raw = fs::read_to_string(&src_abs)?;
    let (mut fm, body, needs_id_write) = parse_markdown_note(&raw, &old_bare_stem);
    if needs_id_write {
        if let Some(prev_id) = existing_id.map(str::trim).filter(|id| !id.is_empty()) {
            fm.id = prev_id.to_string();
        }
    }
    let effective_title = normalize_title(new_name);
    fm.title = effective_title.clone();
    fm.updated_at = now_rfc3339();

    let final_abs = resolve_unique_path(parent_dir, &effective_title, "md", Some(&src_abs));
    let final_rel = rel_path_from_abs(vault_path, &final_abs)?;
    let had_homonym_before = if final_abs != src_abs {
        has_homonym(vault_path, &old_bare_stem, &src_norm)
    } else {
        false
    };

    let serialized = serialize_markdown_note(&fm, &body)?;
    before_write(&src_norm);
    write_atomic(&src_abs, serialized.as_bytes())?;
    let renamed = final_abs != src_abs;
    if renamed {
        before_write(&final_rel);
        fs::rename(&src_abs, &final_abs)?;
    }

    let rewritten_notes = if update_links && renamed {
        let new_bare_stem = file_stem_str(&final_abs);
        rewrite_links_after_note_change(
            vault_path,
            &src_norm,
            &old_bare_stem,
            had_homonym_before,
            &final_rel,
            &new_bare_stem,
            &fm.title,
            true,
            before_write,
        )?
    } else {
        Vec::new()
    };

    let node = TreeNode {
        id: Some(fm.id),
        name: fm.title.clone(),
        rel_path: final_rel.clone(),
        is_folder: false,
        icon: fm.icon,
        favorite: fm.favorite,
        children: Vec::new(),
    };
    Ok(RenameResult {
        node,
        updated_rel_path: final_rel,
        updated_title: fm.title,
        rewritten_notes,
        updated_content_hash: Some(sync_protocol::sha256(serialized.as_bytes())),
    })
}

/// Moves a folder or note into `new_parent_rel`, blocking moves of a folder into
/// itself or any descendant and optionally rewriting incoming `[[WikiLinks]]`.
pub fn move_node(
    vault_path: &Path,
    rel_path: &str,
    new_parent_rel: &str,
    update_links: bool,
) -> Result<MoveResult, AppError> {
    move_node_with_hook(vault_path, rel_path, new_parent_rel, update_links, &mut |_| {})
}

/// Same as `move_node`, invoking `before_write` with each affected Vault-relative path
/// immediately before each filesystem mutation.
pub fn move_node_with_hook(
    vault_path: &Path,
    rel_path: &str,
    new_parent_rel: &str,
    update_links: bool,
    before_write: &mut dyn FnMut(&str),
) -> Result<MoveResult, AppError> {
    let (src_norm, src_abs) = resolve_safe_rel(vault_path, rel_path, false)?;
    let (dest_norm, dest_parent_abs) = resolve_safe_rel(vault_path, new_parent_rel, true)?;
    if !src_abs.exists() {
        return Err(AppError::NotFound(src_norm));
    }
    ensure_existing_dir(&dest_parent_abs, &dest_norm)?;

    if src_abs.is_dir() {
        let src_prefix = format!("{src_norm}/");
        let is_self_or_descendant = dest_norm == src_norm || dest_norm.starts_with(&src_prefix);
        let canon_self_or_desc = matches!(
            (src_abs.canonicalize(), dest_parent_abs.canonicalize()),
            (Ok(s), Ok(d)) if d.starts_with(&s)
        );
        if is_self_or_descendant || canon_self_or_desc {
            return Err(AppError::InvalidInput(
                "No se puede mover una carpeta dentro de sí misma".to_string(),
            ));
        }
    }

    if !src_abs.is_dir() && !is_markdown_path(&src_abs) {
        return Err(AppError::InvalidInput(
            "Solo se pueden mover carpetas o notas Markdown (.md)".to_string(),
        ));
    }

    let same_parent = src_abs
        .parent()
        .map(|p| {
            p == dest_parent_abs
                || matches!(
                    (p.canonicalize(), dest_parent_abs.canonicalize()),
                    (Ok(a), Ok(b)) if a == b
                )
        })
        .unwrap_or(false);
    if same_parent {
        let node = if src_abs.is_dir() {
            let name = src_abs
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            TreeNode {
                id: None,
                name,
                rel_path: src_norm,
                is_folder: true,
                icon: None,
                favorite: false,
                children: build_dir_children(vault_path, &src_abs)?,
            }
        } else {
            build_note_node(vault_path, &src_abs)?
        };
        return Ok(MoveResult {
            node,
            rewritten_notes: Vec::new(),
        });
    }

    if src_abs.is_dir() {
        let folder_name = src_abs
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let subpaths = collect_markdown_subpaths(&src_abs);
        let final_abs = resolve_unique_path(&dest_parent_abs, &folder_name, "", Some(&src_abs));
        let final_rel = rel_path_from_abs(vault_path, &final_abs)?;
        before_write(&src_norm);
        before_write(&final_rel);
        for sub_rel in &subpaths {
            before_write(&format!("{src_norm}/{sub_rel}"));
            before_write(&format!("{final_rel}/{sub_rel}"));
        }
        fs::rename(&src_abs, &final_abs)?;
        let final_name = final_abs
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or(folder_name);

        let rewritten_notes = if update_links {
            rewrite_moved_folder_links(vault_path, &src_norm, &final_rel, &subpaths, before_write)?
        } else {
            Vec::new()
        };

        let node = TreeNode {
            id: None,
            name: final_name,
            rel_path: final_rel,
            is_folder: true,
            icon: None,
            favorite: false,
            children: build_dir_children(vault_path, &final_abs)?,
        };
        return Ok(MoveResult {
            node,
            rewritten_notes,
        });
    }

    let old_bare_stem = file_stem_str(&src_abs);
    let ext = src_abs
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("md");
    let had_homonym_before = if update_links {
        has_homonym(vault_path, &old_bare_stem, &src_norm)
    } else {
        false
    };
    let final_abs = resolve_unique_path(&dest_parent_abs, &old_bare_stem, ext, Some(&src_abs));
    let final_rel = rel_path_from_abs(vault_path, &final_abs)?;
    before_write(&src_norm);
    before_write(&final_rel);
    fs::rename(&src_abs, &final_abs)?;

    let node = build_note_node(vault_path, &final_abs)?;
    let rewritten_notes = if update_links {
        let new_bare_stem = file_stem_str(&final_abs);
        let collided = new_bare_stem != old_bare_stem;
        rewrite_links_after_note_change(
            vault_path,
            &src_norm,
            &old_bare_stem,
            had_homonym_before,
            &final_rel,
            &new_bare_stem,
            &node.name,
            collided && !had_homonym_before,
            before_write,
        )?
    } else {
        Vec::new()
    };

    Ok(MoveResult {
        node,
        rewritten_notes,
    })
}

fn sha256_hex_prefix(bytes: &[u8], hex_len: usize) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex.truncate(hex_len);
    hex
}

/// Persists binary asset bytes atomically inside `.flownotes/assets/` with a
/// content-hashed filename and returns its Vault-relative POSIX path.
pub fn save_asset(vault_path: &Path, filename: &str, bytes: &[u8]) -> Result<String, AppError> {
    save_asset_with_hook(vault_path, filename, bytes, &mut |_| {})
}

/// Same as `save_asset`, invoking `before_write` with the target relative path
/// immediately before writing the asset atomically.
pub fn save_asset_with_hook(
    vault_path: &Path,
    filename: &str,
    bytes: &[u8],
    before_write: &mut dyn FnMut(&str),
) -> Result<String, AppError> {
    let base_name = filename.rsplit(['/', '\\']).next().unwrap_or("");
    let (raw_stem, raw_ext) = match base_name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, Some(ext)),
        _ => (base_name, None),
    };

    let mut clean_stem = sanitize_filename(raw_stem);
    if clean_stem == FALLBACK_TITLE && raw_stem.trim().trim_matches('.').is_empty() {
        clean_stem = "asset".to_string();
    }
    clean_stem = clean_stem.chars().take(64).collect();

    let clean_ext = raw_ext.map(|ext| {
        ext.chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(16)
            .collect::<String>()
            .to_ascii_lowercase()
    });

    let hash_prefix = sha256_hex_prefix(bytes, 16);
    let asset_name = match clean_ext {
        Some(ext) if !ext.is_empty() => format!("{clean_stem}-{hash_prefix}.{ext}"),
        _ => format!("{clean_stem}-{hash_prefix}"),
    };

    let rel_path = format!("{FLOWNOTES_DIR}/{ASSETS_DIR}/{asset_name}");
    let flownotes_dir = vault_path.join(FLOWNOTES_DIR);
    let assets_dir = flownotes_dir.join(ASSETS_DIR);
    let abs_path = assets_dir.join(&asset_name);
    verify_within_vault(vault_path, &flownotes_dir)?;
    verify_within_vault(vault_path, &assets_dir)?;
    verify_within_vault(vault_path, &abs_path)?;
    before_write(&rel_path);
    write_atomic(&abs_path, bytes)?;
    Ok(rel_path)
}

/// Splits a raw Markdown document into `(raw_frontmatter_prefix, body)` without
/// altering the frontmatter bytes. Only strips the header if YAML is empty or a mapping.
fn split_frontmatter_raw(input: &str) -> (&str, &str) {
    let bom_len = if input.starts_with('\u{feff}') { 3 } else { 0 };
    let rest = &input[bom_len..];
    let after_open = if let Some(r) = rest.strip_prefix("---\r\n") {
        r
    } else if let Some(r) = rest.strip_prefix("---\n") {
        r
    } else {
        return ("", input);
    };
    let open_len = rest.len() - after_open.len();

    let mut offset = 0usize;
    for chunk in after_open.split_inclusive('\n') {
        let line_no_nl = chunk
            .strip_suffix("\r\n")
            .or_else(|| chunk.strip_suffix('\n'))
            .unwrap_or(chunk);
        if line_no_nl.trim_end_matches([' ', '\t']) == "---" {
            let yaml = &after_open[..offset];
            let valid_yaml = yaml.trim().is_empty()
                || serde_yaml::from_str::<serde_yaml::Mapping>(yaml).is_ok();
            if !valid_yaml {
                return ("", input);
            }
            let close_end = bom_len + open_len + offset + chunk.len();
            let after_close = &input[close_end..];
            let extra_nl = if after_close.starts_with("\r\n") {
                2
            } else if after_close.starts_with('\n') {
                1
            } else {
                0
            };
            let split_at = close_end + extra_nl;
            return (&input[..split_at], &input[split_at..]);
        }
        offset += chunk.len();
    }

    ("", input)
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

fn find_inline_code_end(bytes: &[u8], start: usize, tick_len: usize) -> Option<usize> {
    let mut j = start + tick_len;
    let mut saw_newline = false;
    while j < bytes.len() {
        let b = bytes[j];
        if b == b'\n' {
            if saw_newline {
                return None; // blank line ends inline span search
            }
            saw_newline = true;
            j += 1;
            continue;
        }
        if b != b' ' && b != b'\t' && b != b'\r' {
            saw_newline = false;
        }
        if b == b'`' {
            let run_start = j;
            while j < bytes.len() && bytes[j] == b'`' {
                j += 1;
            }
            if j - run_start == tick_len {
                return Some(j);
            }
        } else {
            j += 1;
        }
    }
    None
}

fn find_wikilink_close(bytes: &[u8], start: usize) -> Option<usize> {
    let mut j = start;
    while j + 1 < bytes.len() {
        let b = bytes[j];
        if b == b'\n' || b == b'\r' {
            return None;
        }
        if b == b'[' && bytes[j + 1] == b'[' {
            return None;
        }
        if b == b']' && bytes[j + 1] == b']' {
            return Some(j);
        }
        j += 1;
    }
    None
}

struct RewriteRules<'a> {
    mappings: &'a HashMap<String, (&'a str, Option<&'a str>)>,
    lower_mappings: HashMap<String, (&'a str, Option<&'a str>)>,
}

fn scan_wikilinks(
    body: &str,
    rules: Option<&RewriteRules<'_>>,
) -> (Vec<(String, Option<String>)>, String, bool) {
    let bytes = body.as_bytes();
    let mut links = Vec::new();
    let mut out = if rules.is_some() {
        String::with_capacity(body.len())
    } else {
        String::new()
    };
    let mut changed = false;
    let mut i = 0usize;
    let mut at_line_start = true;
    let mut fence: Option<(u8, usize)> = None;

    while i < bytes.len() {
        if at_line_start {
            let rel_nl = bytes[i..].iter().position(|&b| b == b'\n');
            let line_end = rel_nl.map(|pos| i + pos).unwrap_or(bytes.len());
            let full_end = if rel_nl.is_some() {
                line_end + 1
            } else {
                line_end
            };
            let line = &body[i..line_end];

            if let Some((fch, flen)) = fence {
                if is_fence_closer(line, fch, flen) {
                    fence = None;
                }
                if rules.is_some() {
                    out.push_str(&body[i..full_end]);
                }
                i = full_end;
                at_line_start = true;
                continue;
            }
            if let Some(opener) = parse_fence_opener(line) {
                fence = Some(opener);
                if rules.is_some() {
                    out.push_str(&body[i..full_end]);
                }
                i = full_end;
                at_line_start = true;
                continue;
            }
        }

        let b = bytes[i];
        if b == b'`' {
            let mut j = i;
            while j < bytes.len() && bytes[j] == b'`' {
                j += 1;
            }
            let tick_len = j - i;
            if let Some(end) = find_inline_code_end(bytes, i, tick_len) {
                if rules.is_some() {
                    out.push_str(&body[i..end]);
                }
                at_line_start = bytes[end - 1] == b'\n';
                i = end;
            } else {
                if rules.is_some() {
                    out.push_str(&body[i..j]);
                }
                at_line_start = false;
                i = j;
            }
            continue;
        }

        if b == b'\\' && i + 1 < bytes.len() {
            let next = bytes[i + 1];
            if next == b'\\' || next == b'[' {
                if rules.is_some() {
                    out.push_str(&body[i..i + 2]);
                }
                at_line_start = false;
                i += 2;
                continue;
            }
        }

        if b == b'[' && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
            if let Some(close) = find_wikilink_close(bytes, i + 2) {
                let inner = &body[i + 2..close];
                let (raw_target, raw_alias) = match inner.split_once('|') {
                    Some((t, a)) => (t, Some(a)),
                    None => (inner, None),
                };
                let target = raw_target.trim();
                let alias = raw_alias.map(str::trim).filter(|a| !a.is_empty());

                if !target.is_empty() {
                    links.push((target.to_string(), alias.map(ToOwned::to_owned)));

                    if let Some(r) = rules {
                        let (base_target, heading) = match target.split_once('#') {
                            Some((base, frag)) => (base.trim(), Some(frag)),
                            None => (target, None),
                        };
                        let base_norm = normalize_slashes(base_target);
                        let matched = r
                            .mappings
                            .get(&base_norm)
                            .or_else(|| r.lower_mappings.get(&base_norm.to_lowercase()));
                        if let Some(&(new_stem, new_alias)) = matched {
                            let heading_part = heading
                                .map(|h| format!("#{h}"))
                                .unwrap_or_default();
                            let chosen_alias = alias.or(new_alias);
                            out.push_str("[[");
                            out.push_str(new_stem);
                            out.push_str(&heading_part);
                            if let Some(a) = chosen_alias {
                                out.push('|');
                                out.push_str(a);
                            }
                            out.push_str("]]");
                            changed = true;
                        } else {
                            out.push_str(&body[i..close + 2]);
                        }
                    }
                } else if rules.is_some() {
                    out.push_str(&body[i..close + 2]);
                }

                at_line_start = false;
                i = close + 2;
                continue;
            }
            if rules.is_some() {
                out.push_str("[[");
            }
            at_line_start = false;
            i += 2;
            continue;
        }

        let ch = body[i..].chars().next().unwrap();
        if rules.is_some() {
            out.push(ch);
        }
        at_line_start = ch == '\n';
        i += ch.len_utf8();
    }

    (links, out, changed)
}

/// Extracts `[[target]]` and `[[target|alias]]` WikiLinks outside frontmatter,
/// fenced code blocks, and inline code spans.
pub fn extract_wikilinks(markdown: &str) -> Vec<(String, Option<String>)> {
    let (_, body) = split_frontmatter_raw(markdown);
    scan_wikilinks(body, None).0
}

fn rewrite_wikilink_mappings_in_vault_with_hook(
    vault_path: &Path,
    mappings: &HashMap<String, (&str, Option<&str>)>,
    before_write: &mut dyn FnMut(&str),
) -> Result<Vec<String>, AppError> {
    if mappings.is_empty() {
        return Ok(Vec::new());
    }

    let lower_mappings = mappings
        .iter()
        .map(|(k, v)| (normalize_slashes(k.trim()).to_lowercase(), *v))
        .collect();
    let rules = RewriteRules {
        mappings,
        lower_mappings,
    };
    let mut rewritten = Vec::new();
    for path in collect_markdown_files(vault_path) {
        let raw = fs::read_to_string(&path)?;
        let (prefix, body) = split_frontmatter_raw(&raw);
        let (_, new_body, changed) = scan_wikilinks(body, Some(&rules));
        if changed {
            let rel_path = rel_path_from_abs(vault_path, &path)?;
            before_write(&rel_path);
            let mut updated = String::with_capacity(prefix.len() + new_body.len());
            updated.push_str(prefix);
            updated.push_str(&new_body);
            write_atomic(&path, updated.as_bytes())?;
            rewritten.push(rel_path);
        }
    }

    rewritten.sort();
    Ok(rewritten)
}

/// Rewrites exact `[[target]]`, `[[target|alias]]`, and `[[target#heading]]` WikiLinks
/// matching `old_stems` across all `.md` files in the Vault (excluding `.flownotes`,
/// `.tmp.` files, YAML frontmatter, code fences, and inline code). Returns the list of
/// modified Vault-relative paths.
pub fn rewrite_wikilinks_in_vault(
    vault_path: &Path,
    old_stems: &[String],
    new_stem: &str,
    new_alias: Option<&str>,
) -> Result<Vec<String>, AppError> {
    rewrite_wikilinks_in_vault_with_hook(vault_path, old_stems, new_stem, new_alias, &mut |_| {})
}

/// Same as `rewrite_wikilinks_in_vault`, invoking `before_write` with each modified
/// Vault-relative path immediately before `write_atomic`.
pub fn rewrite_wikilinks_in_vault_with_hook(
    vault_path: &Path,
    old_stems: &[String],
    new_stem: &str,
    new_alias: Option<&str>,
    before_write: &mut dyn FnMut(&str),
) -> Result<Vec<String>, AppError> {
    let clean_alias = new_alias.filter(|a| !a.is_empty());
    let mappings: HashMap<String, (&str, Option<&str>)> = old_stems
        .iter()
        .map(|s| normalize_slashes(s.trim()))
        .filter(|s| !s.is_empty())
        .map(|stem| (stem, (new_stem, clean_alias)))
        .collect();
    rewrite_wikilink_mappings_in_vault_with_hook(vault_path, &mappings, before_write)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{FontStyle, SaveNoteInput};
    use crate::vault::init_or_load_vault;
    use std::fs;
    use tempfile::TempDir;

    fn make_vault() -> (TempDir, TempDir) {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        init_or_load_vault(vault_dir.path(), app_data_dir.path()).unwrap();
        (vault_dir, app_data_dir)
    }

    #[test]
    fn create_read_and_tree_sorting_folders_first() {
        let (vault_dir, _app_data_dir) = make_vault();
        let vault = vault_dir.path();

        let folder = create_folder(vault, "", "Docencia").unwrap();
        assert!(folder.is_folder);
        assert_eq!(folder.name, "Docencia");
        assert_eq!(folder.rel_path, "Docencia");

        let created = create_note(vault, "", "Apunte").unwrap();
        assert_eq!(created.meta.title, "Apunte");
        assert_eq!(created.meta.rel_path, "Apunte.md");

        let read_back = read_note_by_rel_path(vault, "Apunte.md").unwrap();
        assert_eq!(read_back.meta.id, created.meta.id);
        assert_eq!(read_back.meta.title, "Apunte");

        // Verify Spanish accent sorting and ñ placement between n and o, plus temp exclusion.
        create_note(vault, "", "Árbol").unwrap();
        create_note(vault, "", "Anzuelo").unwrap();
        create_note(vault, "", "Año").unwrap();
        create_note(vault, "", "Arroz").unwrap();
        fs::write(vault.join("Ignorar.md.tmp.123"), b"temp").unwrap();
        create_folder(vault, "Docencia", "Subcarpeta").unwrap();
        create_note(vault, "Docencia", "Clase 01").unwrap();

        let tree = build_vault_tree(vault).unwrap();
        let top_names: Vec<&str> = tree.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(
            top_names,
            vec![
                "Docencia",
                "Anzuelo",
                "Año",
                "Apunte",
                "Árbol",
                "Arroz",
                "Bienvenida",
            ]
        );
        assert!(tree[0].is_folder);
        assert!(!tree.iter().any(|n| n.name.contains(".flownotes")));
        assert!(!tree.iter().any(|n| n.name.contains(".tmp.")));

        let docencia_children: Vec<&str> = tree[0]
            .children
            .iter()
            .map(|n| n.name.as_str())
            .collect();
        assert_eq!(docencia_children, vec!["Subcarpeta", "Clase 01"]);
    }

    #[test]
    fn h1_title_change_sanitizes_handles_collision_and_rewrites_wikilinks() {
        let (vault_dir, _app_data_dir) = make_vault();
        let vault = vault_dir.path();

        create_note(vault, "", "Clase 04 - Derivadas - Parte 1").unwrap();
        let borrador = create_note(vault, "", "Borrador").unwrap();
        let indice = create_note(vault, "", "Indice").unwrap();

        let indice_input = SaveNoteInput {
            expected_content_hash: None,
            note_id: indice.meta.id.clone(),
            rel_path: indice.meta.rel_path.clone(),
            title: "Indice".to_string(),
            icon: None,
            cover: None,
            tags: Vec::new(),
            favorite: false,
            full_width: false,
            font_style: FontStyle::Sans,
            body: "Ver [[Borrador]] y [[Otra Nota|Alias]] pero no [[Borrador Extra]].".to_string(),
            force_snapshot: false,
        };
        save_note_to_disk(vault, &indice.meta.rel_path, &indice_input).unwrap();

        let rename_input = SaveNoteInput {
            expected_content_hash: None,
            note_id: borrador.meta.id.clone(),
            rel_path: borrador.meta.rel_path.clone(),
            title: "Clase 04: Derivadas / Parte 1".to_string(),
            icon: None,
            cover: None,
            tags: vec!["tag_docencia".to_string()],
            favorite: true,
            full_width: false,
            font_style: FontStyle::Serif,
            body: "Contenido de la clase".to_string(),
            force_snapshot: false,
        };
        let (updated, rewritten) =
            save_note_to_disk(vault, &borrador.meta.rel_path, &rename_input).unwrap();

        assert_eq!(updated.meta.rel_path, "Clase 04 - Derivadas - Parte 1 (2).md");
        assert_eq!(updated.meta.title, "Clase 04: Derivadas / Parte 1");
        assert!(!vault.join("Borrador.md").exists());
        assert!(vault.join("Clase 04 - Derivadas - Parte 1 (2).md").is_file());
        assert_eq!(rewritten, vec!["Indice.md".to_string()]);

        let reparsed =
            read_note_by_rel_path(vault, "Clase 04 - Derivadas - Parte 1 (2).md").unwrap();
        assert_eq!(reparsed.meta.title, "Clase 04: Derivadas / Parte 1");
        assert_eq!(reparsed.meta.id, borrador.meta.id);
        assert_eq!(reparsed.meta.tags, vec!["tag_docencia"]);
        assert!(reparsed.meta.favorite);
        assert_eq!(reparsed.meta.font_style, FontStyle::Serif);

        let updated_indice = read_note_by_rel_path(vault, "Indice.md").unwrap();
        assert_eq!(
            updated_indice.body,
            "Ver [[Clase 04 - Derivadas - Parte 1 (2)|Clase 04: Derivadas / Parte 1]] y [[Otra Nota|Alias]] pero no [[Borrador Extra]]."
        );

        // Body-only save on the collided (2) note must keep its filename stable even if (1) is removed.
        fs::remove_file(vault.join("Clase 04 - Derivadas - Parte 1.md")).unwrap();
        let (body_only, body_only_rewritten) = save_note_to_disk(
            vault,
            &updated.meta.rel_path,
            &SaveNoteInput {
                expected_content_hash: None,
                note_id: updated.meta.id.clone(),
                rel_path: updated.meta.rel_path.clone(),
                title: updated.meta.title.clone(),
                icon: None,
                cover: None,
                tags: updated.meta.tags.clone(),
                favorite: updated.meta.favorite,
                full_width: false,
                font_style: FontStyle::Serif,
                body: "Contenido actualizado".to_string(),
                force_snapshot: false,
            },
        )
        .unwrap();
        assert_eq!(body_only.meta.rel_path, "Clase 04 - Derivadas - Parte 1 (2).md");
        assert!(body_only_rewritten.is_empty());
        assert!(vault.join("Clase 04 - Derivadas - Parte 1 (2).md").is_file());
    }

    #[test]
    fn move_node_updates_folder_qualified_links_when_requested() {
        let (vault_dir, _app_data_dir) = make_vault();
        let vault = vault_dir.path();

        create_folder(vault, "", "CarpetaA").unwrap();
        create_folder(vault, "", "CarpetaB").unwrap();
        create_folder(vault, "", "CarpetaC").unwrap();

        create_note(vault, "CarpetaA", "Nota").unwrap();
        create_note(vault, "CarpetaC", "Nota").unwrap();
        let indice = create_note(vault, "", "Indice").unwrap();

        save_note_to_disk(
            vault,
            &indice.meta.rel_path,
            &SaveNoteInput {
                expected_content_hash: None,
                note_id: indice.meta.id,
                rel_path: indice.meta.rel_path.clone(),
                title: "Indice".to_string(),
                icon: None,
                cover: None,
                tags: Vec::new(),
                favorite: false,
                full_width: false,
                font_style: FontStyle::Sans,
                body: "A: [[CarpetaA/Nota]] | C: [[CarpetaC/Nota]] | Bare: [[Nota]]".to_string(),
                force_snapshot: false,
            },
        )
        .unwrap();

        let moved = move_node(vault, "CarpetaA/Nota.md", "CarpetaB", true).unwrap();
        assert_eq!(moved.node.rel_path, "CarpetaB/Nota.md");
        assert_eq!(moved.rewritten_notes, vec!["Indice.md".to_string()]);
        assert!(!vault.join("CarpetaA/Nota.md").exists());
        assert!(vault.join("CarpetaB/Nota.md").is_file());

        let updated_indice = read_note_by_rel_path(vault, "Indice.md").unwrap();
        assert_eq!(
            updated_indice.body,
            "A: [[CarpetaB/Nota]] | C: [[CarpetaC/Nota]] | Bare: [[Nota]]"
        );

        // Moving a folder into itself or a descendant must fail with InvalidInput.
        create_folder(vault, "CarpetaB", "Hija").unwrap();
        assert!(matches!(
            move_node(vault, "CarpetaB", "CarpetaB", true),
            Err(AppError::InvalidInput(_))
        ));
        assert!(matches!(
            move_node(vault, "CarpetaB", "CarpetaB/Hija", true),
            Err(AppError::InvalidInput(_))
        ));
    }

    #[test]
    fn save_asset_stores_hashed_file_inside_flownotes_assets() {
        let (vault_dir, _app_data_dir) = make_vault();
        let vault = vault_dir.path();
        let payload = b"\x89PNG\r\n\x1a\nflownotes-asset-bytes";

        let rel_path = save_asset(vault, "../diagrams/Clase: 01.PNG", payload).unwrap();
        assert!(rel_path.starts_with(".flownotes/assets/"));
        assert!(rel_path.ends_with(".png"));
        assert!(!rel_path.contains(".."));
        assert_eq!(fs::read(vault.join(&rel_path)).unwrap(), payload);

        // Same content yields deterministic path.
        let rel_path_2 = save_asset(vault, "../diagrams/Clase: 01.PNG", payload).unwrap();
        assert_eq!(rel_path, rel_path_2);
    }

    #[test]
    fn extract_and_rewrite_wikilinks_ignore_code_fences_and_inline_code() {
        let (vault_dir, _app_data_dir) = make_vault();
        let vault = vault_dir.path();

        let md = concat!(
            "---\n",
            "title: \"[[Borrador]] en frontmatter\"\n",
            "---\n",
            "\n",
            "Real [[Borrador]] y [[Borrador|Mi Alias]] y [[Borrador#Sección]].\n",
            "Inline `[[Borrador]]` y doble `` `[[Borrador]]` ``.\n",
            "```md\n",
            "[[Borrador]]\n",
            "```\n",
            "~~~markdown\n",
            "[[Borrador|En tilde]]\n",
            "~~~\n",
            "No parcial [[Borrador Extra]] ni [[Otra]].\n",
            "Después [[Borrador]].\n",
        );
        fs::write(vault.join("Guia.md"), md).unwrap();

        let links = extract_wikilinks(md);
        assert_eq!(
            links,
            vec![
                ("Borrador".to_string(), None),
                ("Borrador".to_string(), Some("Mi Alias".to_string())),
                ("Borrador#Sección".to_string(), None),
                ("Borrador Extra".to_string(), None),
                ("Otra".to_string(), None),
                ("Borrador".to_string(), None),
            ]
        );

        let rewritten = rewrite_wikilinks_in_vault(
            vault,
            &["Borrador".to_string()],
            "Final",
            Some("Título: Final"),
        )
        .unwrap();
        assert_eq!(rewritten, vec!["Guia.md".to_string()]);

        let updated = fs::read_to_string(vault.join("Guia.md")).unwrap();
        let expected = concat!(
            "---\n",
            "title: \"[[Borrador]] en frontmatter\"\n",
            "---\n",
            "\n",
            "Real [[Final|Título: Final]] y [[Final|Mi Alias]] y [[Final#Sección|Título: Final]].\n",
            "Inline `[[Borrador]]` y doble `` `[[Borrador]]` ``.\n",
            "```md\n",
            "[[Borrador]]\n",
            "```\n",
            "~~~markdown\n",
            "[[Borrador|En tilde]]\n",
            "~~~\n",
            "No parcial [[Borrador Extra]] ni [[Otra]].\n",
            "Después [[Final|Título: Final]].\n",
        );
        assert_eq!(updated, expected);
    }

    #[test]
    fn rename_folder_and_note_sync_links_and_reject_unsafe_paths() {
        let (vault_dir, _app_data_dir) = make_vault();
        let vault = vault_dir.path();

        assert!(matches!(
            read_note_by_rel_path(vault, "../escape.md"),
            Err(AppError::InvalidInput(_))
        ));
        assert!(matches!(
            create_folder(vault, "", ".flownotes"),
            Err(AppError::InvalidInput(_))
        ));
        assert!(matches!(
            create_note(vault, "/etc", "passwd"),
            Err(AppError::InvalidInput(_))
        ));
        assert!(matches!(
            read_note_by_rel_path(vault, ".flownotes/vault.json"),
            Err(AppError::InvalidInput(_))
        ));

        create_folder(vault, "", "Curso").unwrap();
        create_note(vault, "Curso", "Tema 1").unwrap();
        let idx = create_note(vault, "", "Resumen").unwrap();
        save_note_to_disk(
            vault,
            &idx.meta.rel_path,
            &SaveNoteInput {
                expected_content_hash: None,
                note_id: idx.meta.id,
                rel_path: idx.meta.rel_path.clone(),
                title: "Resumen".to_string(),
                icon: None,
                cover: None,
                tags: Vec::new(),
                favorite: false,
                full_width: false,
                font_style: FontStyle::Sans,
                body: "Ver [[Curso/Tema 1]]".to_string(),
                force_snapshot: false,
            },
        )
        .unwrap();

        let renamed_folder = rename_node(vault, "Curso", "Cátedra", true).unwrap();
        assert_eq!(renamed_folder.updated_rel_path, "Cátedra");
        assert_eq!(renamed_folder.updated_title, "Cátedra");
        assert_eq!(renamed_folder.rewritten_notes, vec!["Resumen.md".to_string()]);
        assert_eq!(
            read_note_by_rel_path(vault, "Resumen.md").unwrap().body,
            "Ver [[Cátedra/Tema 1]]"
        );

        let renamed_note = rename_node(vault, "Cátedra/Tema 1.md", "Tema 1: Intro", true).unwrap();
        assert_eq!(renamed_note.updated_rel_path, "Cátedra/Tema 1 - Intro.md");
        assert_eq!(renamed_note.updated_title, "Tema 1: Intro");
        assert_eq!(renamed_note.rewritten_notes, vec!["Resumen.md".to_string()]);
        assert_eq!(
            read_note_by_rel_path(vault, "Resumen.md").unwrap().body,
            "Ver [[Tema 1 - Intro|Tema 1: Intro]]"
        );

        // Case-only rename works safely on case-insensitive filesystems (e.g., macOS APFS).
        let note = create_note(vault, "", "Borrador").unwrap();
        let (case_renamed, _) = save_note_to_disk(
            vault,
            &note.meta.rel_path,
            &SaveNoteInput {
                expected_content_hash: None,
                note_id: note.meta.id.clone(),
                rel_path: note.meta.rel_path.clone(),
                title: "borrador".to_string(),
                icon: None,
                cover: None,
                tags: Vec::new(),
                favorite: false,
                full_width: false,
                font_style: FontStyle::Sans,
                body: "Mismo archivo en minúscula".to_string(),
                force_snapshot: false,
            },
        )
        .unwrap();
        assert_eq!(case_renamed.meta.rel_path, "borrador.md");
        assert!(vault.join("borrador.md").is_file());
        assert_eq!(
            read_note_by_rel_path(vault, "borrador.md").unwrap().body,
            "Mismo archivo en minúscula"
        );
    }

    #[test]
    fn move_node_rejects_non_markdown_files_without_moving() {
        let (vault_dir, _app_data_dir) = make_vault();
        let vault = vault_dir.path();

        create_folder(vault, "", "Destino").unwrap();
        let bin_bytes = [0xffu8, 0xfe, 0x00, 0x01];
        fs::write(vault.join("datos.bin"), bin_bytes).unwrap();
        fs::write(vault.join("notas.txt"), b"texto plano").unwrap();

        assert!(matches!(
            move_node(vault, "datos.bin", "Destino", true),
            Err(AppError::InvalidInput(_))
        ));
        assert!(matches!(
            move_node(vault, "notas.txt", "Destino", false),
            Err(AppError::InvalidInput(_))
        ));
        assert!(matches!(
            move_node(vault, "notas.txt", "", false),
            Err(AppError::InvalidInput(_))
        ));

        assert_eq!(fs::read(vault.join("datos.bin")).unwrap(), bin_bytes);
        assert_eq!(fs::read(vault.join("notas.txt")).unwrap(), b"texto plano");
        assert!(!vault.join("Destino/datos.bin").exists());
        assert!(!vault.join("Destino/notas.txt").exists());
    }

    #[test]
    fn folder_rename_and_move_rewrite_multiple_child_links_in_single_pass() {
        let (vault_dir, _app_data_dir) = make_vault();
        let vault = vault_dir.path();

        create_folder(vault, "", "Origen").unwrap();
        create_folder(vault, "Origen", "Sub").unwrap();
        create_folder(vault, "", "Archivo").unwrap();

        let tema1 = create_note(vault, "Origen", "Tema 1").unwrap();
        create_note(vault, "Origen", "Tema 2").unwrap();
        create_note(vault, "Origen/Sub", "Tema 3").unwrap();
        let indice = create_note(vault, "", "Indice").unwrap();

        save_note_to_disk(
            vault,
            &tema1.meta.rel_path,
            &SaveNoteInput {
                expected_content_hash: None,
                note_id: tema1.meta.id,
                rel_path: tema1.meta.rel_path.clone(),
                title: "Tema 1".to_string(),
                icon: None,
                cover: None,
                tags: Vec::new(),
                favorite: false,
                full_width: false,
                font_style: FontStyle::Sans,
                body: "Siguiente: [[Origen/Tema 2]]".to_string(),
                force_snapshot: false,
            },
        )
        .unwrap();

        save_note_to_disk(
            vault,
            &indice.meta.rel_path,
            &SaveNoteInput {
                expected_content_hash: None,
                note_id: indice.meta.id,
                rel_path: indice.meta.rel_path.clone(),
                title: "Indice".to_string(),
                icon: None,
                cover: None,
                tags: Vec::new(),
                favorite: false,
                full_width: false,
                font_style: FontStyle::Sans,
                body: "[[Origen/Tema 1]], [[Origen/Tema 2|Dos]], [[Origen/Sub/Tema 3#Resumen]] y [[Origen/Tema 1 Extra]]".to_string(),
                force_snapshot: false,
            },
        )
        .unwrap();

        let renamed = rename_node(vault, "Origen", "Curso", true).unwrap();
        assert_eq!(renamed.updated_rel_path, "Curso");
        assert_eq!(
            renamed.rewritten_notes,
            vec!["Curso/Tema 1.md".to_string(), "Indice.md".to_string()]
        );
        assert_eq!(
            read_note_by_rel_path(vault, "Curso/Tema 1.md").unwrap().body,
            "Siguiente: [[Curso/Tema 2]]"
        );
        assert_eq!(
            read_note_by_rel_path(vault, "Indice.md").unwrap().body,
            "[[Curso/Tema 1]], [[Curso/Tema 2|Dos]], [[Curso/Sub/Tema 3#Resumen]] y [[Origen/Tema 1 Extra]]"
        );

        let moved = move_node(vault, "Curso", "Archivo", true).unwrap();
        assert_eq!(moved.node.rel_path, "Archivo/Curso");
        assert_eq!(
            moved.rewritten_notes,
            vec![
                "Archivo/Curso/Tema 1.md".to_string(),
                "Indice.md".to_string(),
            ]
        );
        assert_eq!(
            read_note_by_rel_path(vault, "Archivo/Curso/Tema 1.md")
                .unwrap()
                .body,
            "Siguiente: [[Archivo/Curso/Tema 2]]"
        );
        assert_eq!(
            read_note_by_rel_path(vault, "Indice.md").unwrap().body,
            "[[Archivo/Curso/Tema 1]], [[Archivo/Curso/Tema 2|Dos]], [[Archivo/Curso/Sub/Tema 3#Resumen]] y [[Origen/Tema 1 Extra]]"
        );
    }

    #[test]
    fn pre_write_hook_runs_before_atomic_writes_and_link_rewrites() {
        let (vault_dir, _app_data_dir) = make_vault();
        let vault = vault_dir.path();

        let mut seen_create = Vec::new();
        let note = create_note_with_hook(vault, "", "Origen", &mut |rel| {
            assert!(
                !vault.join(rel).exists(),
                "hook ran after {rel} was already created"
            );
            seen_create.push(rel.to_string());
        })
        .unwrap();
        assert_eq!(seen_create, vec!["Origen.md".to_string()]);

        let ref_note = create_note(vault, "", "Ref").unwrap();
        let ref_input = SaveNoteInput {
            expected_content_hash: None,
            note_id: ref_note.meta.id.clone(),
            rel_path: ref_note.meta.rel_path.clone(),
            title: "Ref".to_string(),
            icon: None,
            cover: None,
            tags: Vec::new(),
            favorite: false,
            full_width: false,
            font_style: FontStyle::Sans,
            body: "Enlace [[Origen]]".to_string(),
            force_snapshot: false,
        };
        save_note_to_disk(vault, &ref_note.meta.rel_path, &ref_input).unwrap();

        let mut saw_ref_before_rewrite = false;
        let rename_input = SaveNoteInput {
            expected_content_hash: None,
            note_id: note.meta.id.clone(),
            rel_path: note.meta.rel_path.clone(),
            title: "Destino".to_string(),
            icon: None,
            cover: None,
            tags: Vec::new(),
            favorite: false,
            full_width: false,
            font_style: FontStyle::Sans,
            body: "Actualizado".to_string(),
            force_snapshot: false,
        };
        let (updated, rewritten) = save_note_to_disk_with_hook(
            vault,
            &note.meta.rel_path,
            &rename_input,
            &mut |rel| {
                if rel == "Ref.md" {
                    let on_disk = fs::read_to_string(vault.join(rel)).unwrap();
                    assert!(
                        on_disk.contains("[[Origen]]"),
                        "pre-write hook ran after Ref.md was already rewritten: {on_disk}"
                    );
                    saw_ref_before_rewrite = true;
                }
            },
        )
        .unwrap();
        assert_eq!(updated.meta.rel_path, "Destino.md");
        assert_eq!(rewritten, vec!["Ref.md".to_string()]);
        assert!(saw_ref_before_rewrite);
        assert!(fs::read_to_string(vault.join("Ref.md"))
            .unwrap()
            .contains("[[Destino]]"));

        // rename_node_with_hooks preserves provided existing_id on frontmatter-less notes.
        let ext_abs = vault.join("SinId.md");
        fs::write(&ext_abs, "# SinId\n\nTexto externo").unwrap();
        let preserved = "01JPRESERVEDID000000000001";
        let renamed = rename_node_with_hooks(
            vault,
            "SinId.md",
            "ConId",
            false,
            Some(preserved),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(renamed.node.id.as_deref(), Some(preserved));
        let disk_note = read_note_by_rel_path(vault, "ConId.md").unwrap();
        assert_eq!(disk_note.meta.id, preserved);
    }

    #[test]
    fn rewrites_wikilinks_case_insensitively_and_rejects_non_markdown_note_ops() {
        let (vault_dir, _app_data_dir) = make_vault();
        let vault = vault_dir.path();

        let note = create_note(vault, "", "nota").unwrap();
        fs::write(
            vault.join("Indice.md"),
            "# Indice\n\nVer [[Nota]], [[NOTA|Mi Alias]] y [[Nota#Sección]].",
        )
        .unwrap();

        let renamed = rename_node(vault, &note.meta.rel_path, "Apunte Final", true).unwrap();
        assert_eq!(renamed.updated_rel_path, "Apunte Final.md");
        assert_eq!(renamed.rewritten_notes, vec!["Indice.md".to_string()]);
        let updated = fs::read_to_string(vault.join("Indice.md")).unwrap();
        assert!(updated.contains("[[Apunte Final]]"));
        assert!(updated.contains("[[Apunte Final|Mi Alias]]"));
        assert!(updated.contains("[[Apunte Final#Sección]]"));

        // Non-Markdown paths rejected in read_note_by_rel_path and save_note_to_disk_with_hook.
        fs::write(vault.join("datos.txt"), "plano").unwrap();
        assert!(read_note_by_rel_path(vault, "datos.txt").is_err());
        let input = SaveNoteInput {
            expected_content_hash: None,
            note_id: "01ID".to_string(),
            rel_path: "datos.txt".to_string(),
            title: "Datos".to_string(),
            icon: None,
            cover: None,
            tags: Vec::new(),
            favorite: false,
            full_width: false,
            font_style: FontStyle::Sans,
            body: "nuevo".to_string(),
            force_snapshot: false,
        };
        assert!(save_note_to_disk_with_hook(vault, "datos.txt", &input, &mut |_| {}).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn save_asset_rejects_symlinked_flownotes_or_assets_dir() {
        let vault_dir = TempDir::new().unwrap();
        let outside_dir = TempDir::new().unwrap();
        let vault = vault_dir.path();

        std::os::unix::fs::symlink(outside_dir.path(), vault.join(".flownotes")).unwrap();
        assert!(save_asset(vault, "pic.png", b"png-bytes").is_err());
        assert!(outside_dir.path().read_dir().unwrap().next().is_none());

        fs::remove_file(vault.join(".flownotes")).unwrap();
        fs::create_dir_all(vault.join(".flownotes")).unwrap();
        std::os::unix::fs::symlink(outside_dir.path(), vault.join(".flownotes/assets")).unwrap();
        assert!(save_asset(vault, "pic.png", b"png-bytes").is_err());
        assert!(outside_dir.path().read_dir().unwrap().next().is_none());
    }
}
