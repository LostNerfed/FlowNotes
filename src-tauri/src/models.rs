use serde::{Deserialize, Serialize};

fn default_backup_retention_days() -> u32 {
    14
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum ThemeMode {
    Light,
    Dark,
    #[default]
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum FontStyle {
    #[default]
    Sans,
    Serif,
    Mono,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    pub active_vault_path: Option<String>,
    pub recent_vaults: Vec<String>,
    pub theme: ThemeMode,
    pub sidebar_collapsed: bool,
    #[serde(default = "default_backup_retention_days")]
    pub backup_retention_days: u32,
    pub backups_dir: Option<String>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            active_vault_path: None,
            recent_vaults: Vec::new(),
            theme: ThemeMode::System,
            sidebar_collapsed: false,
            backup_retention_days: default_backup_retention_days(),
            backups_dir: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultSummary {
    pub name: String,
    pub path: String,
    pub note_count: usize,
    pub needs_rebuild: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeNode {
    pub id: Option<String>,
    pub name: String,
    pub rel_path: String,
    pub is_folder: bool,
    pub icon: Option<String>,
    pub favorite: bool,
    pub children: Vec<TreeNode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteFrontmatter {
    pub id: String,
    pub title: String,
    pub icon: Option<String>,
    pub cover: Option<String>,
    pub tags: Vec<String>,
    pub favorite: bool,
    pub full_width: bool,
    pub font_style: FontStyle,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMeta {
    pub id: String,
    pub rel_path: String,
    pub title: String,
    pub icon: Option<String>,
    pub cover: Option<String>,
    pub tags: Vec<String>,
    pub favorite: bool,
    pub full_width: bool,
    pub font_style: FontStyle,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDocument {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
    pub meta: NoteMeta,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveNoteInput {
    #[serde(default)]
    pub expected_content_hash: Option<String>,
    pub note_id: String,
    pub rel_path: String,
    pub title: String,
    pub icon: Option<String>,
    pub cover: Option<String>,
    pub tags: Vec<String>,
    pub favorite: bool,
    pub full_width: bool,
    pub font_style: FontStyle,
    pub body: String,
    pub force_snapshot: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameResult {
    pub node: TreeNode,
    pub updated_rel_path: String,
    pub updated_title: String,
    pub rewritten_notes: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_content_hash: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveResult {
    pub node: TreeNode,
    pub rewritten_notes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub note_id: String,
    pub rel_path: String,
    pub title: String,
    pub icon: Option<String>,
    pub excerpt: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BacklinkHit {
    pub source_note_id: String,
    pub source_rel_path: String,
    pub source_title: String,
    pub excerpt: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagDef {
    pub id: String,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrashKind {
    Note,
    Folder,
    AgendaItem,
    CalendarItem,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashEntry {
    pub id: String,
    pub kind: TrashKind,
    pub name: String,
    pub original_rel_path: String,
    pub deleted_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySnapshotMeta {
    pub id: String,
    pub note_id: String,
    pub created_at: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum RestoreTarget {
    NewFolder { path: String },
    ReplaceCurrent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupMeta {
    pub filename: String,
    pub created_at: String,
    pub size_bytes: u64,
}
