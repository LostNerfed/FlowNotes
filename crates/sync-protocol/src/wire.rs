use serde::{Deserialize, Serialize};

pub const PROTOCOL: u32 = 1;
pub const GENESIS_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";
pub const MAX_BLOCK_PLAINTEXT: usize = 1 << 20;
pub const MAX_BLOCK_BYTES: usize = MAX_BLOCK_PLAINTEXT + 41;
pub const MAX_COMMIT_BYTES: usize = 1 << 20;
pub const MAX_PAGE_BYTES: usize = 2 << 20;
pub const MAX_INLINE_CHANGES: usize = 500;
pub const MAX_CHANGES: usize = 10_000;
pub const MAX_REFERENCES: usize = 12_000;
pub const MAX_REVISION: u64 = (1 << 53) - 1;

pub type BlobId = String;
pub type Revision = u64;
pub type Hash = String;
pub type DeviceId = String;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Head {
    pub protocol: u32,
    pub instance_id: String,
    pub vault_id: String,
    pub generation: String,
    pub revision: Revision,
    pub hash: Hash,
    pub initialized: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    pub protocol: u32,
    pub instance_id: String,
    pub vault_id: String,
    pub generation: String,
    pub recovery_only: bool,
    pub initialized: bool,
    #[serde(default)]
    pub account_enabled: bool,
    #[serde(default)]
    pub password_access: bool,
}

#[derive(Serialize, Deserialize, zeroize::ZeroizeOnDrop)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LoginRequest {
    pub username: String,
    pub password: String,
}

// Intentionally no Debug on credentials.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairRequest {
    pub code: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairResponse {
    pub device_id: DeviceId,
    pub token: String,
    pub head: Head,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingCode {
    pub code: String,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PutCommit {
    pub protocol: u32,
    pub operation_id: String,
    pub base_revision: Revision,
    pub base_hash: Hash,
    pub envelope: String,
    pub blob_ids: Vec<BlobId>,
    pub seal_initial_upload: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommitRecord {
    pub protocol: u32,
    pub operation_id: String,
    pub base_revision: Revision,
    pub base_hash: Hash,
    pub envelope: String,
    pub blob_ids: Vec<BlobId>,
    pub seal_initial_upload: bool,
    pub revision: Revision,
    pub device_id: DeviceId,
    pub commit_hash: Hash,
}
impl CommitRecord {
    pub fn request(&self) -> PutCommit {
        PutCommit {
            protocol: self.protocol,
            operation_id: self.operation_id.clone(),
            base_revision: self.base_revision,
            base_hash: self.base_hash.clone(),
            envelope: self.envelope.clone(),
            blob_ids: self.blob_ids.clone(),
            seal_initial_upload: self.seal_initial_upload,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommitAck {
    pub revision: Revision,
    pub hash: Hash,
    pub operation_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub bytes_used: u64,
    pub quota_bytes: u64,
    pub revision: Revision,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub device_id: DeviceId,
    pub created_at: i64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Ord, PartialOrd, Hash)]
#[serde(rename_all = "camelCase")]
pub enum ObjectKind {
    Note,
    CalendarItem,
    Catalog,
    Folder,
    Asset,
    Trash,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Change {
    Put {
        object_id: String,
        kind: ObjectKind,
        logical_id: String,
        path: String,
        content_hash: Hash,
        size: u64,
        blocks: Vec<BlobId>,
    },
    Move {
        object_id: String,
        path: String,
        expected_content_hash: Hash,
    },
    Delete {
        object_id: String,
        deleted_base_hash: Hash,
    },
}
impl Change {
    pub fn object_id(&self) -> &str {
        match self {
            Self::Put { object_id, .. }
            | Self::Move { object_id, .. }
            | Self::Delete { object_id, .. } => object_id,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChangeSet {
    pub changes: Vec<Change>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(
    tag = "format",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum CommitBody {
    Inline {
        changes: Vec<Change>,
    },
    Chunked {
        manifest: Vec<BlobId>,
        size: u64,
        content_hash: Hash,
    },
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultContext {
    pub protocol: u32,
    pub vault_id: String,
    pub generation: String,
}
impl From<&Head> for VaultContext {
    fn from(head: &Head) -> Self {
        Self {
            protocol: head.protocol,
            vault_id: head.vault_id.clone(),
            generation: head.generation.clone(),
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommitContext {
    pub vault: VaultContext,
    pub device_id: DeviceId,
    pub operation_id: String,
    pub base_revision: Revision,
    pub base_hash: Hash,
    pub blob_ids: Vec<BlobId>,
    pub seal_initial_upload: bool,
}
impl CommitContext {
    pub fn from_request(vault: VaultContext, device_id: String, request: &PutCommit) -> Self {
        Self {
            vault,
            device_id,
            operation_id: request.operation_id.clone(),
            base_revision: request.base_revision,
            base_hash: request.base_hash.clone(),
            blob_ids: request.blob_ids.clone(),
            seal_initial_upload: request.seal_initial_upload,
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SyncErrorCode {
    Unauthorized,
    InvalidRequest,
    StaleHead,
    OperationMismatch,
    GenerationMismatch,
    ProtocolMismatch,
    MissingBlob,
    NotFound,
    RecoveryReadOnly,
    NotInitialized,
    TooLarge,
    RateLimited,
    QuotaExceeded,
    Unavailable,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ErrorResponse {
    pub code: SyncErrorCode,
}

pub fn valid_hash(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
pub fn valid_id(s: &str) -> bool {
    s.len() == 32
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
