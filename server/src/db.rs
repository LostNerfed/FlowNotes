//! Transactional and bounded storage. Every payload stored here is already encrypted.
use crate::{config::DEFAULT_QUOTA, reject, Result, ServerError};
use argon2::{
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Algorithm, Argon2, Params, Version,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::{
    fs,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use sync_protocol::*;

#[path = "password.rs"]
mod password_access;
pub(crate) use password_access::PendingPasswordLogin;

const PAIR_TTL_SECONDS: i64 = 15 * 60;
const BLOB_GRACE_SECONDS: i64 = 7 * 24 * 60 * 60;
const STAGING_LIMIT_BYTES: u64 = 2 * 1024 * 1024 * 1024;

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

pub struct ServerDb {
    connection: Connection,
    quota_bytes: u64,
}

pub fn open(path: &Path) -> Result<ServerDb> {
    ServerDb::open(path, DEFAULT_QUOTA)
}

impl ServerDb {
    pub fn open(path: &Path, quota_bytes: u64) -> Result<Self> {
        if quota_bytes > i64::MAX as u64 {
            return reject(SyncErrorCode::InvalidRequest);
        }
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            if !parent.exists() {
                fs::create_dir_all(parent)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    fs::set_permissions(parent, fs::Permissions::from_mode(0o700))?;
                }
            }
        }
        let mut connection = Connection::open(path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
        }
        connection.busy_timeout(Duration::from_secs(5))?;
        connection.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;",
        )?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let version: i64 = tx.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if version > 3 {
            return reject(SyncErrorCode::ProtocolMismatch);
        }
        if version == 0 {
            tx.execute_batch(include_str!("../migrations/001_initial.sql"))?;
        }
        if version < 2 {
            tx.execute_batch(include_str!("../migrations/002_owner_account.sql"))?;
        }
        if version < 3 {
            tx.execute_batch(include_str!("../migrations/003_password_access.sql"))?;
        }
        let exists: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM instance)", [], |row| {
            row.get(0)
        })?;
        if !exists {
            tx.execute(
                "INSERT INTO instance(singleton,instance_id,vault_id,generation,head_hash,protocol_version) VALUES(1,?1,?2,?3,?4,?5)",
                params![random_id()?, random_id()?, random_id()?, GENESIS_HASH, PROTOCOL],
            )?;
        }
        tx.commit()?;
        Ok(Self {
            connection,
            quota_bytes,
        })
    }

    pub fn head(&self) -> Result<Head> {
        head(&self.connection)
    }
    pub fn info(&self) -> Result<ServerInfo> {
        let head = self.head()?;
        let recovery_only = recovery_only(&self.connection)?;
        Ok(ServerInfo {
            protocol: head.protocol,
            instance_id: head.instance_id,
            vault_id: head.vault_id,
            generation: head.generation,
            recovery_only,
            initialized: head.initialized,
            password_access: head.initialized
                && !recovery_only
                && self.connection.query_row(
                    "SELECT EXISTS(SELECT 1 FROM password_account)",
                    [],
                    |row| row.get(0),
                )?,
            account_enabled: head.initialized
                && !recovery_only
                && self.connection.query_row(
                    "SELECT EXISTS(SELECT 1 FROM owner_account)",
                    [],
                    |row| row.get(0),
                )?,
        })
    }

    /// Run by the private server CLI. Password changes leave enrolled devices intact.
    pub fn set_owner_account(&mut self, username: &str, password: &str) -> Result<()> {
        let username = normalized_username(username)
            .ok_or(ServerError::Rejected(SyncErrorCode::InvalidRequest))?;
        if !(12..=256).contains(&password.len()) || password.trim().is_empty() {
            return reject(SyncErrorCode::InvalidRequest);
        }
        let salt = SaltString::encode_b64(random_id()?.as_bytes())
            .map_err(|_| ServerError::Rejected(SyncErrorCode::Unavailable))?;
        let hash = Argon2::new(
            Algorithm::Argon2id,
            Version::V0x13,
            Params::new(19 * 1024, 2, 1, Some(32)).expect("fixed Argon2 parameters"),
        )
        .hash_password(password.as_bytes(), &salt)
        .map_err(|_| ServerError::Rejected(SyncErrorCode::Unavailable))?
        .to_string();
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if recovery_only(&tx)? {
            return reject(SyncErrorCode::RecoveryReadOnly);
        }
        let upgraded: bool =
            tx.query_row("SELECT EXISTS(SELECT 1 FROM password_account)", [], |row| {
                row.get(0)
            })?;
        if upgraded {
            return reject(SyncErrorCode::InvalidRequest);
        }
        tx.execute(
            "INSERT INTO owner_account(singleton,username,password_hash) VALUES(1,?1,?2)
             ON CONFLICT(singleton) DO UPDATE SET username=excluded.username,password_hash=excluded.password_hash",
            params![username, hash],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Enroll a new device using the owner's account after initial provisioning.
    pub fn login(&mut self, request: &LoginRequest, time: i64) -> Result<PairResponse> {
        let username = normalized_username(&request.username);
        if request.password.len() > 256 {
            return reject(SyncErrorCode::Unauthorized);
        }
        let stored: Option<(String, String)> = self
            .connection
            .query_row(
                "SELECT username,password_hash FROM owner_account WHERE singleton=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((known_user, hash)) = stored else {
            return reject(SyncErrorCode::Unauthorized);
        };
        let phc = PasswordHash::new(&hash)
            .map_err(|_| ServerError::Rejected(SyncErrorCode::Unavailable))?;
        let valid = Argon2::default()
            .verify_password(request.password.as_bytes(), &phc)
            .is_ok();
        if !valid || username.as_deref() != Some(&known_user) {
            return reject(SyncErrorCode::Unauthorized);
        }
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let head = head(&tx)?;
        if !head.initialized || recovery_only(&tx)? {
            return reject(SyncErrorCode::Unauthorized);
        }
        // The admin CLI can rotate the account from a different connection.
        let unchanged: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM owner_account WHERE singleton=1 AND username=?1 AND password_hash=?2)",
            params![known_user, hash], |row| row.get(0),
        )?;
        if !unchanged {
            return reject(SyncErrorCode::Unauthorized);
        }
        let response = issue_device(&tx, head, time)?;
        tx.commit()?;
        Ok(response)
    }

    pub fn authorize(&self, token: &str, generation: &str) -> Result<DeviceId> {
        if !valid_token(token) {
            return reject(SyncErrorCode::Unauthorized);
        }
        let digest = sha256(token.as_bytes());
        let found: Option<(String, String)> = self.connection.query_row(
            "SELECT device_id,token_digest FROM devices WHERE token_digest=?1 AND revoked_at IS NULL",
            [&digest], |r| Ok((r.get(0)?, r.get(1)?)),
        ).optional()?;
        let Some((device_id, stored)) = found else {
            return reject(SyncErrorCode::Unauthorized);
        };
        if !bool::from(digest.as_bytes().ct_eq(stored.as_bytes())) {
            return reject(SyncErrorCode::Unauthorized);
        }
        if self.head()?.generation != generation {
            return reject(SyncErrorCode::GenerationMismatch);
        }
        Ok(device_id)
    }

    pub fn create_pairing(&mut self, initial: bool, time: i64) -> Result<String> {
        Ok(self.issue_pairing(initial, time, None)?.code)
    }

    pub(crate) fn create_device_pairing(&mut self, device: &str, time: i64) -> Result<PairingCode> {
        self.issue_pairing(false, time, Some(device))
    }

    pub(crate) fn require_owner(&self, device: &str) -> Result<()> {
        require_owner_device(&self.connection, device)
    }

    fn issue_pairing(
        &mut self,
        initial: bool,
        time: i64,
        device: Option<&str>,
    ) -> Result<PairingCode> {
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(device) = device {
            require_owner_device(&tx, device)?;
        }
        let h = head(&tx)?;
        if initial == h.initialized {
            return reject(if initial {
                SyncErrorCode::InvalidRequest
            } else {
                SyncErrorCode::NotInitialized
            });
        }
        if initial && recovery_only(&tx)? {
            return reject(SyncErrorCode::RecoveryReadOnly);
        }

        // Only the latest unused initial code is valid. CLI can replace an interrupted owner.
        if initial {
            tx.execute(
                "DELETE FROM pairings WHERE initial=1 AND used_at IS NULL",
                [],
            )?;
        }
        tx.execute("DELETE FROM pairings WHERE expires_at < ?1", [time])?;
        let code = random_token()?;
        let expires_at = time + PAIR_TTL_SECONDS;
        tx.execute(
            "INSERT INTO pairings(token_digest,expires_at,initial) VALUES(?1,?2,?3)",
            params![sha256(code.as_bytes()), expires_at, initial],
        )?;
        tx.commit()?;
        Ok(PairingCode { code, expires_at })
    }

    pub fn pair(&mut self, code: &str, time: i64) -> Result<PairResponse> {
        if !valid_token(code) {
            return reject(SyncErrorCode::Unauthorized);
        }
        let digest = sha256(code.as_bytes());
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let pairing: Option<(String, i64, bool)> = tx.query_row(
            "SELECT token_digest,expires_at,initial FROM pairings WHERE token_digest=?1 AND used_at IS NULL",
            [&digest], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).optional()?;
        let Some((stored, expires, initial)) = pairing else {
            return reject(SyncErrorCode::Unauthorized);
        };
        if !bool::from(digest.as_bytes().ct_eq(stored.as_bytes())) || time >= expires {
            return reject(SyncErrorCode::Unauthorized);
        }
        let h = head(&tx)?;
        if initial == h.initialized {
            return reject(SyncErrorCode::Unauthorized);
        }
        if initial && recovery_only(&tx)? {
            return reject(SyncErrorCode::RecoveryReadOnly);
        }
        if initial {
            tx.execute(
                "UPDATE devices SET revoked_at=?1 WHERE revoked_at IS NULL",
                [time],
            )?;
        }
        let response = issue_device(&tx, h, time)?;
        tx.execute(
            "UPDATE pairings SET used_at=?1 WHERE token_digest=?2 AND used_at IS NULL",
            params![time, digest],
        )?;
        tx.commit()?;
        Ok(response)
    }

    pub fn devices(&self) -> Result<Vec<DeviceInfo>> {
        let mut stmt = self.connection.prepare("SELECT device_id,created_at FROM devices WHERE revoked_at IS NULL ORDER BY created_at,device_id")?;
        let rows = stmt.query_map([], |r| {
            Ok(DeviceInfo {
                device_id: r.get(0)?,
                created_at: r.get(1)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn revoke(&mut self, device: &str, time: i64) -> Result<()> {
        if !valid_id(device) {
            return reject(SyncErrorCode::InvalidRequest);
        }
        let count = self.connection.execute(
            "UPDATE devices SET revoked_at=?1 WHERE device_id=?2 AND revoked_at IS NULL",
            params![time, device],
        )?;
        if count != 1 {
            return reject(SyncErrorCode::NotFound);
        }
        Ok(())
    }

    pub fn put_blob(&mut self, device: &str, id: &str, bytes: &[u8]) -> Result<()> {
        if bytes.len() > MAX_BLOCK_BYTES {
            return reject(SyncErrorCode::TooLarge);
        }
        if bytes.len() < 41 || bytes[0] != 1 || !valid_hash(id) || sha256(bytes) != id {
            return reject(SyncErrorCode::InvalidRequest);
        }
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure_active(&tx, device)?;
        if recovery_only(&tx)? {
            return reject(SyncErrorCode::RecoveryReadOnly);
        }
        let already: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM blobs WHERE blob_id=?1)",
            [id],
            |r| r.get(0),
        )?;
        if already {
            // A successful idempotent upload also refreshes the orphan grace window.
            tx.execute(
                "UPDATE blobs SET created_at=?1 WHERE blob_id=?2 AND NOT EXISTS(SELECT 1 FROM commit_blobs WHERE blob_id=?2)",
                params![now(),id],
            )?;
            tx.commit()?;
            return Ok(());
        }
        let staging: u64 = tx.query_row(
            "SELECT COALESCE(SUM(size),0) FROM blobs WHERE uploaded_by=?1 AND NOT EXISTS(SELECT 1 FROM commit_blobs WHERE commit_blobs.blob_id=blobs.blob_id)",
            [device], |r| r.get(0),
        )?;
        if usage_bytes(&tx)?.saturating_add(bytes.len() as u64) > self.quota_bytes
            || staging.saturating_add(bytes.len() as u64)
                > self.quota_bytes.min(STAGING_LIMIT_BYTES)
        {
            return reject(SyncErrorCode::QuotaExceeded);
        }
        tx.execute(
            "INSERT INTO blobs(blob_id,size,bytes,created_at,uploaded_by) VALUES(?1,?2,?3,?4,?5)",
            params![id, bytes.len() as u64, bytes, now(), device],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn get_blob(&self, id: &str) -> Result<Vec<u8>> {
        if !valid_hash(id) {
            return reject(SyncErrorCode::InvalidRequest);
        }
        self.connection
            .query_row("SELECT bytes FROM blobs WHERE blob_id=?1", [id], |r| {
                r.get(0)
            })
            .optional()?
            .ok_or(ServerError::Rejected(SyncErrorCode::NotFound))
    }

    pub fn commit(&mut self, device: &str, request: PutCommit) -> Result<CommitAck> {
        if request.protocol != PROTOCOL {
            return reject(SyncErrorCode::ProtocolMismatch);
        }
        let request_size = serde_json::to_vec(&request)?.len() as u64;
        if request_size > MAX_COMMIT_BYTES as u64 || request.blob_ids.len() > MAX_REFERENCES {
            return reject(SyncErrorCode::TooLarge);
        }
        let envelope = URL_SAFE_NO_PAD
            .decode(&request.envelope)
            .map_err(|_| ServerError::Rejected(SyncErrorCode::InvalidRequest))?;
        if envelope.len() < 41 || envelope[0] != 1 {
            return reject(SyncErrorCode::InvalidRequest);
        }

        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure_active(&tx, device)?;
        if recovery_only(&tx)? {
            return reject(SyncErrorCode::RecoveryReadOnly);
        }
        let h = head(&tx)?;
        let context =
            CommitContext::from_request(VaultContext::from(&h), device.to_owned(), &request);
        if !valid_commit_context(&context) {
            return reject(SyncErrorCode::InvalidRequest);
        }
        let hash = commit_hash(&context, &request.envelope);
        let existing: Option<(u64, String, String)> = tx
            .query_row(
                "SELECT revision,request_hash,commit_hash FROM commits WHERE operation_id=?1",
                [&request.operation_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        if let Some((revision, request_hash, commit_hash)) = existing {
            if hash != request_hash {
                return reject(SyncErrorCode::OperationMismatch);
            }
            tx.commit()?;
            return Ok(CommitAck {
                revision,
                hash: commit_hash,
                operation_id: request.operation_id,
            });
        }
        if request.base_revision != h.revision || request.base_hash != h.hash {
            return reject(SyncErrorCode::StaleHead);
        }
        if request.seal_initial_upload && h.initialized {
            return reject(SyncErrorCode::InvalidRequest);
        }
        if usage_bytes(&tx)?.saturating_add(request_size) > self.quota_bytes {
            return reject(SyncErrorCode::QuotaExceeded);
        }
        for blob_id in &request.blob_ids {
            let exists: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM blobs WHERE blob_id=?1)",
                [blob_id],
                |r| r.get(0),
            )?;
            if !exists {
                return reject(SyncErrorCode::MissingBlob);
            }
        }
        let revision = h.revision + 1;
        tx.execute(
            "INSERT INTO commits(revision,parent_revision,parent_hash,operation_id,device_id,envelope,request_hash,commit_hash,seal_initial_upload,received_at,encoded_size)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?7,?8,?9,?10)",
            params![revision,request.base_revision,request.base_hash,request.operation_id,device,request.envelope,hash,request.seal_initial_upload,now(),request_size],
        )?;
        for blob_id in &request.blob_ids {
            tx.execute(
                "INSERT INTO commit_blobs(revision,blob_id) VALUES(?1,?2)",
                params![revision, blob_id],
            )?;
        }
        tx.execute("UPDATE instance SET head_revision=?1,head_hash=?2,initialized=(initialized OR ?3) WHERE singleton=1",
            params![revision,hash,request.seal_initial_upload])?;
        tx.commit()?;
        Ok(CommitAck {
            revision,
            hash,
            operation_id: request.operation_id,
        })
    }

    pub fn commits(&self, after: u64, limit: usize) -> Result<Vec<CommitRecord>> {
        if after > MAX_REVISION || limit == 0 {
            return reject(SyncErrorCode::InvalidRequest);
        }
        let mut stmt = self.connection.prepare(
            "SELECT revision,parent_revision,parent_hash,operation_id,device_id,envelope,commit_hash,seal_initial_upload
             FROM commits WHERE revision>?1 ORDER BY revision LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![after, limit.min(100)], |r| {
            Ok(CommitRecord {
                protocol: PROTOCOL,
                revision: r.get(0)?,
                base_revision: r.get(1)?,
                base_hash: r.get(2)?,
                operation_id: r.get(3)?,
                device_id: r.get(4)?,
                envelope: r.get(5)?,
                commit_hash: r.get(6)?,
                seal_initial_upload: r.get(7)?,
                blob_ids: Vec::new(),
            })
        })?;
        let mut result = Vec::new();
        let mut size = 2; // JSON array brackets
        let mut refs = self
            .connection
            .prepare("SELECT blob_id FROM commit_blobs WHERE revision=?1 ORDER BY blob_id")?;
        for row in rows {
            let mut record = row?;
            let ids = refs.query_map([record.revision], |r| r.get(0))?;
            record.blob_ids = ids.collect::<rusqlite::Result<Vec<_>>>()?;
            let encoded = serde_json::to_vec(&record)?.len() + 1;
            if size + encoded > MAX_PAGE_BYTES {
                break;
            }
            size += encoded;
            result.push(record);
        }
        Ok(result)
    }

    pub fn usage(&self) -> Result<Usage> {
        Ok(Usage {
            bytes_used: usage_bytes(&self.connection)?,
            quota_bytes: self.quota_bytes,
            revision: self.head()?.revision,
        })
    }

    pub fn remove_orphans(&mut self, time: i64) -> Result<usize> {
        if recovery_only(&self.connection)? {
            return reject(SyncErrorCode::RecoveryReadOnly);
        }
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let count = tx.execute("DELETE FROM blobs WHERE created_at < ?1 AND NOT EXISTS(SELECT 1 FROM commit_blobs WHERE commit_blobs.blob_id=blobs.blob_id)",
            [time - BLOB_GRACE_SECONDS])?;
        tx.commit()?;
        Ok(count)
    }

    pub fn backup(&self, output: &Path) -> Result<()> {
        // create_new ensures an existing file is never overwritten by an administrative mistake.
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options.open(output)?;
        drop(file);
        let result = (|| {
            let mut target = Connection::open(output)?;
            let backup = rusqlite::backup::Backup::new(&self.connection, &mut target)?;
            backup.run_to_completion(128, Duration::from_millis(10), None)?;
            drop(backup);
            drop(target);
            verify_backup(output)?;
            fs::File::open(output)?.sync_all()?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(output);
        }
        result
    }

    pub fn mark_recovery_only(&mut self) -> Result<()> {
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "UPDATE instance SET instance_id=?1,recovery_only=1,initialized=1 WHERE singleton=1",
            [random_id()?],
        )?;
        tx.execute(
            "UPDATE devices SET revoked_at=?1 WHERE revoked_at IS NULL",
            [now()],
        )?;
        tx.execute("DELETE FROM pairings", [])?;
        tx.execute("DELETE FROM owner_account", [])?;
        tx.execute("DELETE FROM password_account", [])?;
        tx.execute("DELETE FROM password_setup", [])?;
        tx.commit()?;
        Ok(())
    }
}

fn require_owner_device(conn: &Connection, device: &str) -> Result<()> {
    let allowed: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM commits
          JOIN devices USING(device_id) WHERE revision=1 AND device_id=?1 AND revoked_at IS NULL)",
        [device],
        |row| row.get(0),
    )?;
    if !allowed || recovery_only(conn)? {
        return reject(SyncErrorCode::Unauthorized);
    }
    Ok(())
}

fn normalized_username(username: &str) -> Option<String> {
    let value = username.trim();
    if (3..=64).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        Some(value.to_ascii_lowercase())
    } else {
        None
    }
}

fn issue_device(conn: &Connection, head: Head, time: i64) -> Result<PairResponse> {
    let token = random_token()?;
    let device_id = random_id()?;
    conn.execute(
        "INSERT INTO devices(device_id,token_digest,created_at) VALUES(?1,?2,?3)",
        params![device_id, sha256(token.as_bytes()), time],
    )?;
    Ok(PairResponse {
        device_id,
        token,
        head,
    })
}

pub fn verify_backup(path: &Path) -> Result<Head> {
    let c = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let integrity: String = c.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    if integrity != "ok" {
        return reject(SyncErrorCode::InvalidRequest);
    }
    let fk_error: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",
        [],
        |r| r.get(0),
    )?;
    if fk_error {
        return reject(SyncErrorCode::InvalidRequest);
    }
    let mut blobs = c.prepare("SELECT blob_id,bytes FROM blobs")?;
    for row in blobs.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
    })? {
        let (id, bytes) = row?;
        if sha256(&bytes) != id {
            return reject(SyncErrorCode::InvalidRequest);
        }
    }
    let h = head(&c)?;
    let mut stmt = c.prepare("SELECT revision,parent_revision,parent_hash,operation_id,device_id,envelope,commit_hash,seal_initial_upload FROM commits ORDER BY revision")?;
    let mut refs =
        c.prepare("SELECT blob_id FROM commit_blobs WHERE revision=?1 ORDER BY blob_id")?;
    let mut revision = 0;
    let mut hash = GENESIS_HASH.to_string();
    for row in stmt.query_map([], |r| {
        Ok((
            r.get::<_, u64>(0)?,
            r.get::<_, u64>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
            r.get::<_, String>(5)?,
            r.get::<_, String>(6)?,
            r.get::<_, bool>(7)?,
        ))
    })? {
        let (next, parent, parent_hash, operation, device, envelope, expected, seal) = row?;
        if next != revision + 1 || parent != revision || parent_hash != hash {
            return reject(SyncErrorCode::InvalidRequest);
        }
        let blob_ids = refs
            .query_map([next], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<String>>>()?;
        let context = CommitContext {
            vault: VaultContext::from(&h),
            device_id: device,
            operation_id: operation,
            base_revision: parent,
            base_hash: parent_hash,
            blob_ids,
            seal_initial_upload: seal,
        };
        if !valid_commit_context(&context) || commit_hash(&context, &envelope) != expected {
            return reject(SyncErrorCode::InvalidRequest);
        }
        revision = next;
        hash = expected;
    }
    if revision != h.revision || hash != h.hash {
        return reject(SyncErrorCode::InvalidRequest);
    }
    Ok(h)
}

fn valid_token(token: &str) -> bool {
    token.len() == 43
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
fn ensure_active(connection: &Connection, device: &str) -> Result<()> {
    let active: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM devices WHERE device_id=?1 AND revoked_at IS NULL)",
        [device],
        |r| r.get(0),
    )?;
    if !active {
        return reject(SyncErrorCode::Unauthorized);
    }
    Ok(())
}
fn head(connection: &Connection) -> Result<Head> {
    Ok(connection.query_row(
        "SELECT instance_id,vault_id,generation,head_revision,head_hash,initialized,protocol_version FROM instance WHERE singleton=1",
        [], |r| Ok(Head { instance_id: r.get(0)?, vault_id: r.get(1)?, generation: r.get(2)?, revision: r.get(3)?, hash: r.get(4)?, initialized: r.get(5)?, protocol: r.get(6)? }),
    )?)
}
fn recovery_only(connection: &Connection) -> Result<bool> {
    Ok(connection.query_row(
        "SELECT recovery_only FROM instance WHERE singleton=1",
        [],
        |r| r.get(0),
    )?)
}
fn usage_bytes(connection: &Connection) -> Result<u64> {
    Ok(connection.query_row("SELECT (SELECT COALESCE(SUM(size),0) FROM blobs)+(SELECT COALESCE(SUM(encoded_size),0) FROM commits)", [], |r| r.get(0))?)
}
