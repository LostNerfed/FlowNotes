use serde::{Deserialize, Serialize};
use sync_protocol::{Head, Usage, VaultContext};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncProfile {
    pub server_url: String,
    pub instance_id: String,
    pub vault_id: String,
    pub generation: String,
    pub device_id: String,
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub confirmed: bool,
}

impl SyncProfile {
    pub fn from_head(url: String, head: Head, device_id: String, confirmed: bool) -> Self {
        Self {
            server_url: url,
            instance_id: head.instance_id,
            vault_id: head.vault_id,
            generation: head.generation,
            device_id,
            paused: false,
            confirmed,
        }
    }

    pub fn context(&self) -> VaultContext {
        VaultContext {
            protocol: 1,
            vault_id: self.vault_id.clone(),
            generation: self.generation.clone(),
        }
    }

    pub fn matches_head(&self, head: &Head) -> bool {
        head.protocol == 1
            && head.instance_id == self.instance_id
            && head.vault_id == self.vault_id
            && head.generation == self.generation
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SyncMode {
    Local,
    SelfHosted,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SyncPhase {
    Local,
    Connecting,
    Initializing,
    Syncing,
    Synced,
    Offline,
    Paused,
    Conflict,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub mode: SyncMode,
    pub state: SyncPhase,
    pub pending_count: usize,
    pub conflicts_count: usize,
    pub last_synced_at: Option<String>,
    pub server_url: Option<String>,
    pub usage: Option<Usage>,
    pub devices_count: Option<usize>,
    pub error_code: Option<String>,
    pub vault_id: Option<String>,
    pub vault_path: Option<String>,
}

impl SyncStatus {
    pub fn local(path: Option<String>) -> Self {
        Self {
            mode: SyncMode::Local,
            state: SyncPhase::Local,
            pending_count: 0,
            conflicts_count: 0,
            last_synced_at: None,
            server_url: None,
            usage: None,
            devices_count: None,
            error_code: None,
            vault_id: None,
            vault_path: path,
        }
    }
    pub fn linked(profile: &SyncProfile, path: String) -> Self {
        Self {
            mode: SyncMode::SelfHosted,
            state: if profile.paused {
                SyncPhase::Paused
            } else if !profile.confirmed {
                SyncPhase::Initializing
            } else {
                SyncPhase::Connecting
            },
            server_url: Some(profile.server_url.clone()),
            vault_id: Some(profile.vault_id.clone()),
            ..Self::local(Some(path))
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncMigrationPreview {
    pub file_count: usize,
    pub total_bytes: u64,
    pub warnings: Vec<String>,
    pub can_migrate: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPrepareResult {
    pub recovery_code: String,
    pub preview: SyncMigrationPreview,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConflictSummary {
    pub id: String,
    pub kind: String,
    pub paths: Vec<String>,
    pub remote_revision: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConflictDetails {
    #[serde(flatten)]
    pub summary: SyncConflictSummary,
    pub local_text: Option<String>,
    pub remote_text: Option<String>,
    pub base_text: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResolveInput {
    pub id: String,
    pub resolution: Resolution,
    pub expected_remote_revision: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Resolution {
    Local,
    Remote,
}
