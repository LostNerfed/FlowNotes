//! HTTP transport. All endpoint paths are fixed; redirects and ambient proxy settings are disabled.
use super::models::SyncProfile;
use reqwest::blocking::{Client, Response};
use reqwest::{StatusCode, Url};
use serde::de::DeserializeOwned;
use std::io::Read;
use std::time::Duration;
use sync_protocol::{
    password::{
        self, ClientLogin, ClientLoginFinishParameters, ClientRegistration,
        ClientRegistrationFinishParameters, CredentialResponse, LoginChallenge, OsRng,
        PasswordDevice, PasswordStart, PasswordSuite, RegistrationFinish, RegistrationResponse,
    },
    CommitAck, CommitRecord, DeviceInfo, Head, LoginRequest, PairRequest, PairResponse,
    PairingCode, PutCommit, ServerInfo, Usage, VaultContext, VaultKey,
};

#[derive(Debug, thiserror::Error)]
#[error("{code}")]
pub struct TransportError {
    pub code: &'static str,
}

impl TransportError {
    fn new(code: &'static str) -> Self {
        Self { code }
    }
}

pub type Result<T> = std::result::Result<T, TransportError>;

pub fn normalize_url(raw: &str) -> Result<String> {
    let url = Url::parse(raw.trim()).map_err(|_| TransportError::new("invalid_url"))?;
    let loopback = matches!(
        url.host_str(),
        Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
    );
    if (url.scheme() != "https" && !(loopback && url.scheme() == "http"))
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        return Err(TransportError::new("invalid_url"));
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

#[derive(Clone)]
pub struct HttpTransport {
    origin: String,
    client: Client,
}

fn map_error(error: reqwest::Error) -> TransportError {
    if error.is_timeout() {
        TransportError::new("timeout")
    } else if error.is_connect() {
        TransportError::new("offline")
    } else {
        TransportError::new("server_unavailable")
    }
}

fn server_error(response: Response) -> TransportError {
    let status = response.status();
    let generic = match status.as_u16() {
        401 | 403 => "unauthorized",
        409 => "stale_head",
        413 => "limit_exceeded",
        429 => "rate_limited",
        507 => "quota_exceeded",
        404 => "not_found",
        400 | 422 => "invalid_request",
        500..=599 => "server_unavailable",
        _ => "server_error",
    };
    let mut limited = response.take(4096);
    let mut bytes = Vec::new();
    if limited.read_to_end(&mut bytes).is_ok() {
        if let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes) {
            let code = value
                .get("code")
                .or_else(|| value.get("error"))
                .and_then(|v| v.as_str());
            return TransportError::new(match code {
                Some("operation_mismatch") => "operation_mismatch",
                Some("stale_head") => "stale_head",
                Some("recovery_read_only") => "recovery_read_only",
                Some("generation_mismatch") => "generation_mismatch",
                Some("pairing_expired" | "invalid_pairing") => "invalid_pairing",
                _ => generic,
            });
        }
    }
    TransportError::new(generic)
}

fn response_bytes(response: Response, limit: usize) -> Result<Vec<u8>> {
    if !response.status().is_success() {
        return Err(server_error(response));
    }
    let mut bytes = Vec::new();
    response
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| TransportError::new("server_unavailable"))?;
    if bytes.len() > limit {
        return Err(TransportError::new("invalid_response"));
    }
    Ok(bytes)
}

fn decode<T: DeserializeOwned>(response: Response, limit: usize) -> Result<T> {
    serde_json::from_slice(&response_bytes(response, limit)?)
        .map_err(|_| TransportError::new("invalid_response"))
}

impl HttpTransport {
    pub fn new(raw: &str) -> Result<Self> {
        let origin = normalize_url(raw)?;
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(15))
            .pool_idle_timeout(Duration::from_secs(60))
            .build()
            .map_err(|_| TransportError::new("network_config"))?;
        Ok(Self { origin, client })
    }

    fn private(
        &self,
        method: reqwest::Method,
        path: &str,
        profile: &SyncProfile,
        token: &str,
    ) -> reqwest::blocking::RequestBuilder {
        self.client
            .request(method, format!("{}{}", self.origin, path))
            .bearer_auth(token)
            .header("X-FlowNotes-Generation", &profile.generation)
    }

    pub fn info(&self) -> Result<ServerInfo> {
        decode(
            self.client
                .get(format!("{}/v1/info", self.origin))
                .send()
                .map_err(map_error)?,
            16_384,
        )
    }

    pub fn pair(&self, code: &str) -> Result<PairResponse> {
        decode(
            self.client
                .post(format!("{}/v1/pair", self.origin))
                .json(&PairRequest {
                    code: code.to_owned(),
                })
                .send()
                .map_err(map_error)?,
            16_384,
        )
    }

    pub fn login(&self, request: &LoginRequest) -> Result<PairResponse> {
        decode(
            self.client
                .post(format!("{}/v1/login", self.origin))
                .json(request)
                .send()
                .map_err(map_error)?,
            16_384,
        )
        .map_err(|error| {
            if error.code == "unauthorized" {
                TransportError::new("invalid_login")
            } else {
                error
            }
        })
    }

    pub fn create_pairing(&self, profile: &SyncProfile, token: &str) -> Result<PairingCode> {
        decode(
            self.private(reqwest::Method::POST, "/v1/pairings", profile, token)
                .send()
                .map_err(map_error)?,
            4096,
        )
        .map_err(|error| match error.code {
            "unauthorized" => TransportError::new("pairing_owner_required"),
            "not_found" => TransportError::new("pairing_server_update"),
            _ => error,
        })
    }

    pub fn enable_password(
        &self,
        profile: &SyncProfile,
        token: &str,
        key: &VaultKey,
        request: &LoginRequest,
    ) -> Result<()> {
        if !(12..=256).contains(&request.password.len()) || request.password.trim().is_empty() {
            return Err(TransportError::new("invalid_account_password"));
        }
        let invalid = |_| TransportError::new("invalid_response");
        let mut rng = OsRng;
        let start =
            ClientRegistration::<PasswordSuite>::start(&mut rng, request.password.as_bytes())
                .map_err(invalid)?;
        let response: String = decode(
            self.private(
                reqwest::Method::POST,
                "/v1/password/register/start",
                profile,
                token,
            )
            .json(&PasswordStart {
                username: request.username.trim().into(),
                message: password::encode(&start.message.serialize()),
            })
            .send()
            .map_err(map_error)?,
            16_384,
        )?;
        let bytes =
            password::decode(&response).map_err(|_| TransportError::new("invalid_response"))?;
        let finish = start
            .state
            .finish(
                &mut rng,
                request.password.as_bytes(),
                RegistrationResponse::deserialize(&bytes).map_err(invalid)?,
                ClientRegistrationFinishParameters::default(),
            )
            .map_err(invalid)?;
        let context = VaultContext {
            protocol: sync_protocol::PROTOCOL,
            vault_id: profile.vault_id.clone(),
            generation: profile.generation.clone(),
        };
        let encrypted_key = key
            .wrap_for_password(&finish.export_key, &context)
            .map_err(|_| TransportError::new("integrity_error"))?;
        let reply = self
            .private(
                reqwest::Method::POST,
                "/v1/password/register/finish",
                profile,
                token,
            )
            .json(&RegistrationFinish {
                username: request.username.trim().into(),
                message: password::encode(&finish.message.serialize()),
                encrypted_key,
            })
            .send()
            .map_err(map_error)?;
        response_bytes(reply, 16_384).map(|_| ())
    }

    pub fn login_with_key(&self, request: &LoginRequest) -> Result<(PairResponse, VaultKey)> {
        let invalid_login = |_| TransportError::new("invalid_login");
        if request.password.is_empty() || request.password.len() > 256 {
            return Err(TransportError::new("invalid_login"));
        }
        let mut rng = OsRng;
        let start = ClientLogin::<PasswordSuite>::start(&mut rng, request.password.as_bytes())
            .map_err(invalid_login)?;
        let challenge: LoginChallenge = decode(
            self.client
                .post(format!("{}/v1/password/login/start", self.origin))
                .json(&PasswordStart {
                    username: request.username.trim().into(),
                    message: password::encode(&start.message.serialize()),
                })
                .send()
                .map_err(map_error)?,
            16_384,
        )?;
        let bytes = password::decode(&challenge.message)
            .map_err(|_| TransportError::new("invalid_response"))?;
        let finish = start
            .state
            .finish(
                &mut rng,
                request.password.as_bytes(),
                CredentialResponse::deserialize(&bytes).map_err(invalid_login)?,
                ClientLoginFinishParameters::default(),
            )
            .map_err(invalid_login)?;
        let reply: PasswordDevice = decode(
            self.client
                .post(format!("{}/v1/password/login/finish", self.origin))
                .json(&LoginChallenge {
                    id: challenge.id,
                    message: password::encode(&finish.message.serialize()),
                })
                .send()
                .map_err(map_error)?,
            16_384,
        )?;
        let key = VaultKey::unwrap_from_password(
            &finish.export_key,
            &(&reply.device.head).into(),
            &reply.encrypted_key,
        )
        .map_err(|_| TransportError::new("integrity_error"))?;
        Ok((reply.device, key))
    }

    pub fn head(
        &self,
        profile: &SyncProfile,
        token: &str,
        etag: Option<&str>,
    ) -> Result<Option<Head>> {
        let mut req = self.private(reqwest::Method::GET, "/v1/head", profile, token);
        if let Some(tag) = etag {
            req = req.header("If-None-Match", format!("\"{tag}\""));
        }
        let response = req.send().map_err(map_error)?;
        if response.status() == StatusCode::NOT_MODIFIED {
            return Ok(None);
        }
        decode(response, 16_384).map(Some)
    }

    pub fn commits(
        &self,
        profile: &SyncProfile,
        token: &str,
        after: u64,
    ) -> Result<Vec<CommitRecord>> {
        decode(
            self.private(
                reqwest::Method::GET,
                &format!("/v1/commits?after={after}&limit=100"),
                profile,
                token,
            )
            .send()
            .map_err(map_error)?,
            2 * 1024 * 1024,
        )
    }

    fn blob_path(id: &str) -> Result<String> {
        if id.len() != 64
            || id
                .bytes()
                .any(|b| !b.is_ascii_digit() && !(b'a'..=b'f').contains(&b))
        {
            return Err(TransportError::new("invalid_blob"));
        }
        Ok(format!("/v1/blobs/{id}"))
    }

    pub fn get_blob(&self, profile: &SyncProfile, token: &str, id: &str) -> Result<Vec<u8>> {
        response_bytes(
            self.private(reqwest::Method::GET, &Self::blob_path(id)?, profile, token)
                .timeout(Duration::from_secs(30))
                .send()
                .map_err(map_error)?,
            1024 * 1024 + 41,
        )
    }

    pub fn put_blob(
        &self,
        profile: &SyncProfile,
        token: &str,
        id: &str,
        bytes: Vec<u8>,
    ) -> Result<()> {
        let response = self
            .private(reqwest::Method::PUT, &Self::blob_path(id)?, profile, token)
            .header("Content-Type", "application/octet-stream")
            .timeout(Duration::from_secs(30))
            .body(bytes)
            .send()
            .map_err(map_error)?;
        response_bytes(response, 16_384).map(|_| ())
    }

    pub fn commit(
        &self,
        profile: &SyncProfile,
        token: &str,
        commit: &PutCommit,
    ) -> Result<CommitAck> {
        decode(
            self.private(reqwest::Method::POST, "/v1/commits", profile, token)
                .json(commit)
                .send()
                .map_err(map_error)?,
            16_384,
        )
    }

    pub fn revoke_current(&self, profile: &SyncProfile, token: &str) -> Result<()> {
        response_bytes(
            self.private(
                reqwest::Method::DELETE,
                "/v1/devices/current",
                profile,
                token,
            )
            .timeout(Duration::from_secs(2))
            .send()
            .map_err(map_error)?,
            4096,
        )
        .map(|_| ())
    }

    pub fn usage(&self, profile: &SyncProfile, token: &str) -> Result<Usage> {
        decode(
            self.private(reqwest::Method::GET, "/v1/usage", profile, token)
                .send()
                .map_err(map_error)?,
            16_384,
        )
    }

    pub fn devices(&self, profile: &SyncProfile, token: &str) -> Result<Vec<DeviceInfo>> {
        decode(
            self.private(reqwest::Method::GET, "/v1/devices", profile, token)
                .send()
                .map_err(map_error)?,
            64_000,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_non_tls_remote_and_redirectable_urls() {
        for input in [
            "http://example.org",
            "https://u:p@example.org",
            "https://example.org/path",
            "https://example.org?token=s",
            "https://example.org/#x",
        ] {
            assert!(normalize_url(input).is_err(), "{input}");
        }
        assert_eq!(
            normalize_url("https://example.org/").unwrap(),
            "https://example.org"
        );
        assert!(normalize_url("http://127.0.0.1:18080").is_ok());
    }
}
