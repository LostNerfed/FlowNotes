//! Keys and credentials are stored in the operating system's credential store.
use super::models::SyncProfile;
use crate::error::AppError;
use serde::{Deserialize, Serialize};
use sync_protocol::VaultKey;
use zeroize::Zeroize;

#[derive(Serialize, Deserialize)]
struct StoredSecret {
    token: String,
    recovery_code: String,
}

impl Drop for StoredSecret {
    fn drop(&mut self) {
        self.token.zeroize();
        self.recovery_code.zeroize();
    }
}

pub struct Credentials {
    pub token: String,
    pub key: VaultKey,
}

impl Drop for Credentials {
    fn drop(&mut self) {
        self.token.zeroize();
    }
}

const SERVICE: &str = "com.flownotes.desktop.sync";

fn entry(profile: &SyncProfile) -> Result<keyring::Entry, AppError> {
    keyring::Entry::new(
        SERVICE,
        &format!("{}:{}", profile.instance_id, profile.device_id),
    )
    .map_err(|_| AppError::InvalidInput("credential_store_unavailable".into()))
}

pub fn save(profile: &SyncProfile, credentials: &Credentials) -> Result<(), AppError> {
    let secret = StoredSecret {
        token: credentials.token.clone(),
        recovery_code: credentials.key.recovery_code(),
    };
    let mut encoded = serde_json::to_string(&secret)?;
    let result = entry(profile)?.set_password(&encoded);
    encoded.zeroize();
    result.map_err(|_| AppError::InvalidInput("credential_store_unavailable".into()))
}

pub fn load(profile: &SyncProfile) -> Result<Credentials, AppError> {
    let mut encoded = entry(profile)?
        .get_password()
        .map_err(|_| AppError::InvalidInput("credentials_missing".into()))?;
    let parsed = serde_json::from_str::<StoredSecret>(&encoded);
    encoded.zeroize();
    let parsed = parsed.map_err(|_| AppError::InvalidInput("credentials_invalid".into()))?;
    Ok(Credentials {
        token: parsed.token.clone(),
        key: VaultKey::from_recovery_code(&parsed.recovery_code)
            .map_err(|_| AppError::InvalidInput("credentials_invalid".into()))?,
    })
}

pub fn remove(profile: &SyncProfile) -> Result<(), AppError> {
    match entry(profile)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(AppError::InvalidInput(
            "credential_store_unavailable".into(),
        )),
    }
}
