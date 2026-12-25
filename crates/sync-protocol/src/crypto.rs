//! Encryption with fresh random nonces and distinct keys/domains for all payload classes.
use crate::wire::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    XChaCha20Poly1305, XNonce,
};
use hkdf::Hkdf;
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

#[derive(Debug, thiserror::Error)]
pub enum CryptoError {
    #[error("randomness unavailable")]
    Randomness,
    #[error("invalid recovery code")]
    RecoveryCode,
    #[error("invalid protocol data")]
    Invalid,
    #[error("authentication failed")]
    Authentication,
}

#[derive(Zeroize, ZeroizeOnDrop)]
pub struct VaultKey([u8; 32]);

impl VaultKey {
    pub fn generate() -> Result<Self, CryptoError> {
        let mut key = [0u8; 32];
        getrandom::fill(&mut key).map_err(|_| CryptoError::Randomness)?;
        Ok(Self(key))
    }

    pub fn from_recovery_code(code: &str) -> Result<Self, CryptoError> {
        let encoded = code
            .trim()
            .strip_prefix("FN1-")
            .ok_or(CryptoError::RecoveryCode)?;
        let decoded = Zeroizing::new(
            URL_SAFE_NO_PAD
                .decode(encoded)
                .map_err(|_| CryptoError::RecoveryCode)?,
        );
        if decoded.len() != 36 || decoded[32..] != checksum(&decoded[..32]) {
            return Err(CryptoError::RecoveryCode);
        }
        let mut key = [0; 32];
        key.copy_from_slice(&decoded[..32]);
        Ok(Self(key))
    }

    pub fn recovery_code(&self) -> String {
        let mut bytes = Zeroizing::new(Vec::from(self.0));
        bytes.extend_from_slice(&checksum(&self.0));
        format!("FN1-{}", URL_SAFE_NO_PAD.encode(&*bytes))
    }

    pub fn wrap_for_password(
        &self,
        export_key: &[u8],
        context: &VaultContext,
    ) -> Result<String, CryptoError> {
        let wrapping_key = password_wrapping_key(export_key)?;
        let domain = b"password-vault-key";
        let bytes = seal(
            &wrapping_key,
            context,
            domain,
            &vault_aad(context, domain),
            &self.0,
        )?;
        Ok(URL_SAFE_NO_PAD.encode(bytes))
    }

    pub fn unwrap_from_password(
        export_key: &[u8],
        context: &VaultContext,
        envelope: &str,
    ) -> Result<Self, CryptoError> {
        let wrapping_key = password_wrapping_key(export_key)?;
        let bytes = URL_SAFE_NO_PAD
            .decode(envelope)
            .map_err(|_| CryptoError::Invalid)?;
        let domain = b"password-vault-key";
        let plain = Zeroizing::new(open(
            &wrapping_key,
            context,
            domain,
            &vault_aad(context, domain),
            &bytes,
        )?);
        Ok(Self(
            plain
                .as_slice()
                .try_into()
                .map_err(|_| CryptoError::Invalid)?,
        ))
    }

    fn derive(
        &self,
        context: &VaultContext,
        label: &[u8],
    ) -> Result<Zeroizing<[u8; 32]>, CryptoError> {
        if context.protocol != PROTOCOL
            || !valid_id(&context.vault_id)
            || !valid_id(&context.generation)
        {
            return Err(CryptoError::Invalid);
        }
        let hkdf = Hkdf::<Sha256>::new(Some(context.vault_id.as_bytes()), &self.0);
        let mut info = Vec::new();
        append(&mut info, b"FlowNotes sync v1");
        append(&mut info, context.generation.as_bytes());
        append(&mut info, label);
        let mut subkey = Zeroizing::new([0; 32]);
        hkdf.expand(&info, &mut *subkey)
            .map_err(|_| CryptoError::Invalid)?;
        Ok(subkey)
    }
}

fn password_wrapping_key(export_key: &[u8]) -> Result<VaultKey, CryptoError> {
    let mut key = VaultKey([0; 32]);
    Hkdf::<Sha256>::new(None, export_key)
        .expand(b"FlowNotes OPAQUE vault wrapping v1", &mut key.0)
        .map_err(|_| CryptoError::Invalid)?;
    Ok(key)
}

fn checksum(key: &[u8]) -> [u8; 4] {
    let mut hash = Sha256::new();
    hash.update(b"FlowNotes recovery code v1");
    hash.update(key);
    hash.finalize()[..4]
        .try_into()
        .expect("four checksum bytes")
}
fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut out, b| {
            write!(out, "{b:02x}").expect("string write");
            out
        })
}

pub fn sha256(bytes: &[u8]) -> Hash {
    hex(&Sha256::digest(bytes))
}

pub fn random_id() -> Result<String, CryptoError> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| CryptoError::Randomness)?;
    Ok(hex(&bytes))
}
pub fn random_token() -> Result<String, CryptoError> {
    let mut bytes = Zeroizing::new([0; 32]);
    getrandom::fill(&mut *bytes).map_err(|_| CryptoError::Randomness)?;
    Ok(URL_SAFE_NO_PAD.encode(*bytes))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockDomain {
    Content,
    Manifest,
}
impl BlockDomain {
    fn label(self) -> &'static [u8] {
        match self {
            Self::Content => b"content-block",
            Self::Manifest => b"manifest-block",
        }
    }
}
#[derive(Clone, PartialEq, Eq)]
pub struct EncryptedBlock {
    pub id: BlobId,
    pub bytes: Vec<u8>,
}

// Length-prefixed binary fields: u64 BE length then bytes. Integers are u64 BE,
// except protocol as u32 BE; booleans are 0 or 1. See protocol-v1.md.
fn append(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u64).to_be_bytes());
    out.extend_from_slice(bytes);
}
fn vault_aad(context: &VaultContext, domain: &[u8]) -> Vec<u8> {
    let mut aad = Vec::new();
    append(&mut aad, b"FlowNotes sync");
    append(&mut aad, domain);
    aad.extend_from_slice(&context.protocol.to_be_bytes());
    append(&mut aad, context.vault_id.as_bytes());
    append(&mut aad, context.generation.as_bytes());
    aad
}

pub fn valid_commit_context(ctx: &CommitContext) -> bool {
    ctx.vault.protocol == PROTOCOL
        && valid_id(&ctx.vault.vault_id)
        && valid_id(&ctx.vault.generation)
        && valid_id(&ctx.device_id)
        && valid_id(&ctx.operation_id)
        && ctx.base_revision < MAX_REVISION
        && valid_hash(&ctx.base_hash)
        && ctx.blob_ids.len() <= MAX_REFERENCES
        && ctx.blob_ids.iter().all(|id| valid_hash(id))
        && ctx.blob_ids.windows(2).all(|pair| pair[0] < pair[1])
}
pub fn commit_aad(context: &CommitContext) -> Vec<u8> {
    let mut aad = vault_aad(&context.vault, b"commit");
    append(&mut aad, context.device_id.as_bytes());
    append(&mut aad, context.operation_id.as_bytes());
    aad.extend_from_slice(&context.base_revision.to_be_bytes());
    append(&mut aad, context.base_hash.as_bytes());
    aad.push(u8::from(context.seal_initial_upload));
    aad.extend_from_slice(&(context.blob_ids.len() as u64).to_be_bytes());
    let mut digest = Sha256::new();
    for id in &context.blob_ids {
        digest.update((id.len() as u64).to_be_bytes());
        digest.update(id.as_bytes());
    }
    aad.extend_from_slice(&digest.finalize());
    aad
}

fn seal(
    key: &VaultKey,
    context: &VaultContext,
    label: &[u8],
    aad: &[u8],
    bytes: &[u8],
) -> Result<Vec<u8>, CryptoError> {
    let key = key.derive(context, label)?;
    let cipher = XChaCha20Poly1305::new_from_slice(&*key).map_err(|_| CryptoError::Invalid)?;
    let mut nonce = [0; 24];
    getrandom::fill(&mut nonce).map_err(|_| CryptoError::Randomness)?;
    let encrypted = cipher
        .encrypt(XNonce::from_slice(&nonce), Payload { msg: bytes, aad })
        .map_err(|_| CryptoError::Authentication)?;
    let mut output = Vec::with_capacity(25 + encrypted.len());
    output.push(1);
    output.extend_from_slice(&nonce);
    output.extend_from_slice(&encrypted);
    Ok(output)
}

fn open(
    key: &VaultKey,
    context: &VaultContext,
    label: &[u8],
    aad: &[u8],
    bytes: &[u8],
) -> Result<Vec<u8>, CryptoError> {
    if bytes.len() < 41 || bytes[0] != 1 {
        return Err(CryptoError::Invalid);
    }
    let key = key.derive(context, label)?;
    let cipher = XChaCha20Poly1305::new_from_slice(&*key).map_err(|_| CryptoError::Invalid)?;
    cipher
        .decrypt(
            XNonce::from_slice(&bytes[1..25]),
            Payload {
                msg: &bytes[25..],
                aad,
            },
        )
        .map_err(|_| CryptoError::Authentication)
}

pub fn seal_block(
    key: &VaultKey,
    context: &VaultContext,
    domain: BlockDomain,
    plaintext: &[u8],
) -> Result<EncryptedBlock, CryptoError> {
    if plaintext.len() > MAX_BLOCK_PLAINTEXT {
        return Err(CryptoError::Invalid);
    }
    let bytes = seal(
        key,
        context,
        domain.label(),
        &vault_aad(context, domain.label()),
        plaintext,
    )?;
    let id = sha256(&bytes);
    Ok(EncryptedBlock { id, bytes })
}
pub fn open_block(
    key: &VaultKey,
    context: &VaultContext,
    domain: BlockDomain,
    id: &str,
    ciphertext: &[u8],
) -> Result<Vec<u8>, CryptoError> {
    if ciphertext.len() > MAX_BLOCK_BYTES || sha256(ciphertext) != id {
        return Err(CryptoError::Invalid);
    }
    open(
        key,
        context,
        domain.label(),
        &vault_aad(context, domain.label()),
        ciphertext,
    )
}
pub fn seal_commit(
    key: &VaultKey,
    context: &CommitContext,
    body: &CommitBody,
) -> Result<String, CryptoError> {
    if !valid_commit_context(context) {
        return Err(CryptoError::Invalid);
    }
    if matches!(body, CommitBody::Inline { changes } if changes.len() > MAX_INLINE_CHANGES) {
        return Err(CryptoError::Invalid);
    }
    let body = Zeroizing::new(serde_json::to_vec(body).map_err(|_| CryptoError::Invalid)?);
    let envelope = URL_SAFE_NO_PAD.encode(seal(
        key,
        &context.vault,
        b"commit",
        &commit_aad(context),
        &body,
    )?);
    if envelope.len() > MAX_COMMIT_BYTES {
        return Err(CryptoError::Invalid);
    }
    Ok(envelope)
}
pub fn open_commit(
    key: &VaultKey,
    context: &CommitContext,
    envelope: &str,
) -> Result<CommitBody, CryptoError> {
    if !valid_commit_context(context) || envelope.len() > MAX_COMMIT_BYTES {
        return Err(CryptoError::Invalid);
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(envelope)
        .map_err(|_| CryptoError::Invalid)?;
    let body = Zeroizing::new(open(
        key,
        &context.vault,
        b"commit",
        &commit_aad(context),
        &bytes,
    )?);
    let body: CommitBody = serde_json::from_slice(&body).map_err(|_| CryptoError::Invalid)?;
    if matches!(&body, CommitBody::Inline { changes } if changes.len() > MAX_INLINE_CHANGES) {
        return Err(CryptoError::Invalid);
    }
    Ok(body)
}
pub fn commit_hash(context: &CommitContext, envelope: &str) -> Hash {
    let mut bytes = commit_aad(context);
    append(&mut bytes, envelope.as_bytes());
    sha256(&bytes)
}
