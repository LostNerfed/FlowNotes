pub mod api;
pub mod config;
pub mod db;

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use sync_protocol::{ErrorResponse, SyncErrorCode};

#[derive(Debug, thiserror::Error)]
pub enum ServerError {
    #[error("request rejected: {0:?}")]
    Rejected(SyncErrorCode),
    #[error("storage unavailable")]
    Sqlite(#[from] rusqlite::Error),
    #[error("io unavailable")]
    Io(#[from] std::io::Error),
    #[error("cryptographic operation unavailable")]
    Crypto(#[from] sync_protocol::CryptoError),
    #[error("invalid storage data")]
    Json(#[from] serde_json::Error),
}

impl ServerError {
    pub fn code(&self) -> SyncErrorCode {
        match self {
            Self::Rejected(code) => code.clone(),
            Self::Sqlite(rusqlite::Error::SqliteFailure(error, _))
                if error.code == rusqlite::ErrorCode::DiskFull =>
            {
                SyncErrorCode::QuotaExceeded
            }
            _ => SyncErrorCode::Unavailable,
        }
    }
}
impl IntoResponse for ServerError {
    fn into_response(self) -> Response {
        let code = self.code();
        use SyncErrorCode::*;
        let status = match code {
            Unauthorized => StatusCode::UNAUTHORIZED,
            InvalidRequest | ProtocolMismatch => StatusCode::BAD_REQUEST,
            StaleHead | OperationMismatch | GenerationMismatch | MissingBlob | NotInitialized => {
                StatusCode::CONFLICT
            }
            NotFound => StatusCode::NOT_FOUND,
            RecoveryReadOnly => StatusCode::FORBIDDEN,
            TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            RateLimited => StatusCode::TOO_MANY_REQUESTS,
            QuotaExceeded => StatusCode::INSUFFICIENT_STORAGE,
            Unavailable => StatusCode::SERVICE_UNAVAILABLE,
        };
        let mut response = (status, Json(ErrorResponse { code })).into_response();
        if status == StatusCode::TOO_MANY_REQUESTS {
            response.headers_mut().insert(
                axum::http::header::RETRY_AFTER,
                axum::http::HeaderValue::from_static("60"),
            );
        }
        response
    }
}

pub type Result<T> = std::result::Result<T, ServerError>;
pub fn reject<T>(code: SyncErrorCode) -> Result<T> {
    Err(ServerError::Rejected(code))
}
