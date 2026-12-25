use crate::error::AppError;
use crate::models::{FontStyle, NoteFrontmatter};
use chrono::{SecondsFormat, Utc};
use serde::Deserialize;
use ulid::Ulid;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RawFrontmatter {
    id: Option<String>,
    title: Option<String>,
    icon: Option<String>,
    cover: Option<String>,
    tags: Option<Vec<String>>,
    favorite: Option<bool>,
    full_width: Option<bool>,
    font_style: Option<FontStyle>,
    created_at: Option<String>,
    updated_at: Option<String>,
}

fn now_rfc3339() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn strip_one_newline(s: &str) -> &str {
    if let Some(rest) = s.strip_prefix("\r\n") {
        rest
    } else if let Some(rest) = s.strip_prefix('\n') {
        rest
    } else {
        s
    }
}

/// Attempts to split leading YAML frontmatter (`---\n...\n---`) from the body.
/// Returns `Some((yaml_str, body_str))` only when a valid opening and closing
/// delimiter line are found.
fn split_frontmatter(input: &str) -> Option<(&str, &str)> {
    let after_open = if let Some(rest) = input.strip_prefix("---\r\n") {
        rest
    } else if let Some(rest) = input.strip_prefix("---\n") {
        rest
    } else {
        return None;
    };

    let mut offset = 0usize;
    for chunk in after_open.split_inclusive('\n') {
        let line_no_nl = chunk
            .strip_suffix("\r\n")
            .or_else(|| chunk.strip_suffix('\n'))
            .unwrap_or(chunk);
        if line_no_nl.trim_end_matches([' ', '\t']) == "---" {
            let yaml = &after_open[..offset];
            let body_after_close = &after_open[offset + chunk.len()..];
            let body = strip_one_newline(body_after_close);
            return Some((yaml, body));
        }
        offset += chunk.len();
    }

    None
}

fn fallback_frontmatter(fallback_title: &str) -> NoteFrontmatter {
    let now = now_rfc3339();
    NoteFrontmatter {
        id: Ulid::new().to_string(),
        title: fallback_title.to_string(),
        icon: None,
        cover: None,
        tags: Vec::new(),
        favorite: false,
        full_width: false,
        font_style: FontStyle::Sans,
        created_at: now.clone(),
        updated_at: now,
    }
}

/// Parses a Markdown note and returns `(frontmatter, body, needs_id_write)`.
/// `needs_id_write` is `true` when the note lacked frontmatter, had unparseable
/// leading YAML, or was missing a non-empty `id`.
pub fn parse_markdown_note(raw: &str, fallback_title: &str) -> (NoteFrontmatter, String, bool) {
    let without_bom = raw.strip_prefix('\u{feff}').unwrap_or(raw);

    let Some((yaml_str, body)) = split_frontmatter(without_bom) else {
        return (
            fallback_frontmatter(fallback_title),
            without_bom.to_string(),
            true,
        );
    };

    let parsed: RawFrontmatter = if yaml_str.trim().is_empty() {
        RawFrontmatter::default()
    } else {
        match serde_yaml::from_str::<RawFrontmatter>(yaml_str) {
            Ok(fm) => fm,
            Err(_) => {
                return (
                    fallback_frontmatter(fallback_title),
                    without_bom.to_string(),
                    true,
                );
            }
        }
    };

    let now = now_rfc3339();
    let (id, needs_id_write) = match parsed.id.as_deref().map(str::trim) {
        Some(existing) if !existing.is_empty() => (existing.to_string(), false),
        _ => (Ulid::new().to_string(), true),
    };

    let title = parsed
        .title
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| fallback_title.to_string());

    let created_at = parsed
        .created_at
        .filter(|s| !s.trim().is_empty())
        .or_else(|| parsed.updated_at.as_ref().filter(|s| !s.trim().is_empty()).cloned())
        .unwrap_or_else(|| now.clone());

    let updated_at = parsed
        .updated_at
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| created_at.clone());

    let fm = NoteFrontmatter {
        id,
        title,
        icon: parsed.icon,
        cover: parsed.cover,
        tags: parsed.tags.unwrap_or_default(),
        favorite: parsed.favorite.unwrap_or(false),
        full_width: parsed.full_width.unwrap_or(false),
        font_style: parsed.font_style.unwrap_or_default(),
        created_at,
        updated_at,
    };

    (fm, body.to_string(), needs_id_write)
}

/// Serializes frontmatter and Markdown body into a complete `.md` document.
pub fn serialize_markdown_note(fm: &NoteFrontmatter, body: &str) -> Result<String, AppError> {
    let yaml = serde_yaml::to_string(fm)?;
    if body.is_empty() {
        Ok(format!("---\n{yaml}---\n"))
    } else {
        Ok(format!("---\n{yaml}---\n\n{body}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::FontStyle;

    #[test]
    fn parses_external_markdown_without_frontmatter_and_preserves_body() {
        let raw = "# Apunte externo\n\nContenido sin YAML";
        let (fm, body, needs_id_write) = parse_markdown_note(raw, "Apunte externo");

        assert!(needs_id_write);
        assert_eq!(fm.id.len(), 26);
        assert!(ulid::Ulid::from_string(&fm.id).is_ok());
        assert_eq!(fm.title, "Apunte externo");
        assert_eq!(body, raw);

        let mut enriched = fm.clone();
        enriched.icon = Some("📐".to_string());
        enriched.cover = Some("blue".to_string());
        enriched.tags = vec!["tag_docencia".to_string(), "tag_estudio".to_string()];
        enriched.favorite = true;
        enriched.full_width = true;
        enriched.font_style = FontStyle::Serif;

        let serialized = serialize_markdown_note(&enriched, &body).unwrap();
        assert!(serialized.contains("fullWidth: true"));
        assert!(serialized.contains("fontStyle: serif"));

        let (reparsed, reparsed_body, reparsed_needs_id) =
            parse_markdown_note(&serialized, "Fallback distinto");
        assert!(!reparsed_needs_id);
        assert_eq!(reparsed, enriched);
        assert_eq!(reparsed_body, body);
    }

    #[test]
    fn handles_frontmatter_missing_id_and_crlf_newlines() {
        let raw = "---\r\ntitle: \"Nota Windows\"\r\ntags:\r\n  - tag_personal\r\n---\r\n\r\n# Hola\r\n\r\nLinea 2";
        let (fm, body, needs_id_write) = parse_markdown_note(raw, "Fallback");

        assert!(needs_id_write);
        assert_eq!(fm.id.len(), 26);
        assert!(ulid::Ulid::from_string(&fm.id).is_ok());
        assert_eq!(fm.title, "Nota Windows");
        assert_eq!(fm.tags, vec!["tag_personal"]);
        assert_eq!(fm.font_style, FontStyle::Sans);
        assert!(!fm.favorite);
        assert!(!fm.full_width);
        assert_eq!(body, "# Hola\r\n\r\nLinea 2");
    }

    #[test]
    fn treats_invalid_yaml_leading_rule_as_plain_body() {
        let raw = "---\nnot: [valid: yaml\n---\n\nTexto real";
        let (fm, body, needs_id_write) = parse_markdown_note(raw, "Regla");

        assert!(needs_id_write);
        assert_eq!(fm.title, "Regla");
        assert_eq!(body, raw);
    }
}
