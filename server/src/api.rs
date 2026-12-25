//! The network boundary accepts only bounded requests and never logs credentials or payloads.
use crate::{
    db::{now, PendingPasswordLogin, ServerDb},
    reject, Result, ServerError,
};
use axum::{
    body::Bytes,
    extract::{
        rejection::{BytesRejection, QueryRejection},
        DefaultBodyLimit, Path, Query, State,
    },
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use sync_protocol::{
    password::{LoginChallenge, PasswordStart, RegistrationFinish},
    random_id, LoginRequest, PairRequest, PutCommit, SyncErrorCode, MAX_BLOCK_BYTES,
    MAX_COMMIT_BYTES,
};
use tokio::sync::Semaphore;

#[derive(Clone)]
struct AppState {
    db: Arc<Mutex<ServerDb>>,
    slots: Arc<Semaphore>,
    pairing_attempts: Arc<Mutex<VecDeque<Instant>>>,
    pairing_issues: Arc<Mutex<VecDeque<Instant>>>,
    login_attempts: Arc<Mutex<VecDeque<Instant>>>,
    password_logins: Arc<Mutex<HashMap<String, (Instant, PendingPasswordLogin)>>>,
}

fn unavailable() -> ServerError {
    ServerError::Rejected(SyncErrorCode::Unavailable)
}

impl AppState {
    async fn blocking<T: Send + 'static>(
        &self,
        op: impl FnOnce(&mut ServerDb) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let permit = self
            .slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| ServerError::Rejected(SyncErrorCode::RateLimited))?;
        let database = self.db.clone();
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let mut db = database.lock().map_err(|_| unavailable())?;
            op(&mut db)
        })
        .await
        .map_err(|_| unavailable())?
    }

    async fn authorized<T: Send + 'static>(
        &self,
        headers: HeaderMap,
        op: impl FnOnce(&mut ServerDb, &str) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let token = headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .filter(|value| !value.is_empty())
            .ok_or(ServerError::Rejected(SyncErrorCode::Unauthorized))?
            .to_owned();
        let generation = headers
            .get("x-flownotes-generation")
            .and_then(|value| value.to_str().ok())
            .ok_or(ServerError::Rejected(SyncErrorCode::GenerationMismatch))?
            .to_owned();
        self.blocking(move |db| {
            let device = db.authorize(&token, &generation)?;
            op(db, &device)
        })
        .await
    }
}

fn request_body(body: std::result::Result<Bytes, BytesRejection>, max: usize) -> Result<Bytes> {
    let bytes = body.map_err(|e| {
        ServerError::Rejected(if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
            SyncErrorCode::TooLarge
        } else {
            SyncErrorCode::InvalidRequest
        })
    })?;
    if bytes.len() > max {
        return reject(SyncErrorCode::TooLarge);
    }
    Ok(bytes)
}

fn decode<T: serde::de::DeserializeOwned>(
    body: std::result::Result<Bytes, BytesRejection>,
    max: usize,
) -> Result<T> {
    serde_json::from_slice(&request_body(body, max)?)
        .map_err(|_| ServerError::Rejected(SyncErrorCode::InvalidRequest))
}

async fn health() -> StatusCode {
    StatusCode::NO_CONTENT
}

async fn info(State(state): State<AppState>) -> Result<impl IntoResponse> {
    Ok(Json(state.blocking(|db| db.info()).await?))
}

async fn pair(
    State(state): State<AppState>,
    body: std::result::Result<Bytes, BytesRejection>,
) -> Result<impl IntoResponse> {
    check_rate_limit(&state.pairing_attempts, 30)?;
    let request: PairRequest = decode(body, 4096)?;
    let reply = state
        .blocking(move |db| db.pair(&request.code, now()))
        .await?;
    Ok(private_reply(reply))
}

async fn create_pairing(State(state): State<AppState>, headers: HeaderMap) -> Result<Response> {
    let attempts = state.pairing_issues.clone();
    let reply = state
        .authorized(headers, move |db, device| {
            db.require_owner(device)?;
            check_rate_limit(&attempts, 30)?;
            db.create_device_pairing(device, now())
        })
        .await?;
    Ok(private_reply(reply))
}

async fn login(
    State(state): State<AppState>,
    body: std::result::Result<Bytes, BytesRejection>,
) -> Result<impl IntoResponse> {
    check_login_limit(&state)?;
    let request: LoginRequest = decode(body, 4096)?;
    let reply = state.blocking(move |db| db.login(&request, now())).await?;
    Ok(private_reply(reply))
}

fn check_login_limit(state: &AppState) -> Result<()> {
    check_rate_limit(&state.login_attempts, 10)
}

fn check_rate_limit(attempts: &Mutex<VecDeque<Instant>>, limit: usize) -> Result<()> {
    let mut attempts = attempts.lock().map_err(|_| unavailable())?;
    let instant = Instant::now();
    while attempts
        .front()
        .is_some_and(|old| instant.duration_since(*old) >= Duration::from_secs(60))
    {
        attempts.pop_front();
    }
    if attempts.len() >= limit {
        return reject(SyncErrorCode::RateLimited);
    }
    attempts.push_back(instant);
    Ok(())
}

fn private_reply<T: serde::Serialize>(reply: T) -> Response {
    let mut response = Json(reply).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn register_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: std::result::Result<Bytes, BytesRejection>,
) -> Result<Response> {
    let request: PasswordStart = decode(body, 4096)?;
    let reply = state
        .authorized(headers, |db, device| {
            db.start_password_registration(device, request)
        })
        .await?;
    Ok(private_reply(reply))
}

async fn finish_password_registration(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: std::result::Result<Bytes, BytesRejection>,
) -> Result<StatusCode> {
    let request: RegistrationFinish = decode(body, 4096)?;
    state
        .authorized(headers, |db, device| {
            db.finish_password_registration(device, request)
        })
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn begin_password_login(
    State(state): State<AppState>,
    body: std::result::Result<Bytes, BytesRejection>,
) -> Result<Response> {
    check_login_limit(&state)?;
    let request: PasswordStart = decode(body, 4096)?;
    let (exchange, message) = state
        .blocking(move |db| db.start_password_login(request))
        .await?;
    let id = random_id()?;
    let mut pending = state.password_logins.lock().map_err(|_| unavailable())?;
    pending.retain(|_, (created, _)| created.elapsed() < Duration::from_secs(60));
    if pending.len() >= 16 {
        return reject(SyncErrorCode::RateLimited);
    }
    pending.insert(id.clone(), (Instant::now(), exchange));
    Ok(private_reply(LoginChallenge { id, message }))
}

async fn finish_password_login(
    State(state): State<AppState>,
    body: std::result::Result<Bytes, BytesRejection>,
) -> Result<Response> {
    let request: LoginChallenge = decode(body, 4096)?;
    let (created, pending) = state
        .password_logins
        .lock()
        .map_err(|_| unavailable())?
        .remove(&request.id)
        .ok_or(ServerError::Rejected(SyncErrorCode::Unauthorized))?;
    if created.elapsed() >= Duration::from_secs(60) {
        return reject(SyncErrorCode::Unauthorized);
    }
    let reply = state
        .blocking(move |db| db.finish_password_login(pending, &request.message, now()))
        .await?;
    Ok(private_reply(reply))
}

async fn head(State(state): State<AppState>, headers: HeaderMap) -> Result<Response> {
    let if_none_match = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let head = state.authorized(headers, |db, _| db.head()).await?;
    let etag_text = format!("\"{}\"", head.hash);
    let etag = HeaderValue::from_str(&etag_text).map_err(|_| unavailable())?;
    let mut response = if if_none_match.as_deref() == Some(etag_text.as_str()) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        Json(head).into_response()
    };
    response.headers_mut().insert(header::ETAG, etag);
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-cache"),
    );
    Ok(response)
}

async fn put_blob(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: std::result::Result<Bytes, BytesRejection>,
) -> Result<StatusCode> {
    let bytes = request_body(body, MAX_BLOCK_BYTES)?;
    state
        .authorized(headers, move |db, device| db.put_blob(device, &id, &bytes))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn get_blob(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    let bytes = state
        .authorized(headers, move |db, _| db.get_blob(&id))
        .await?;
    let mut response = bytes.into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    Ok(response)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Page {
    after: u64,
    limit: usize,
}

async fn commits(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: std::result::Result<Query<Page>, QueryRejection>,
) -> Result<impl IntoResponse> {
    let Query(page) = query.map_err(|_| ServerError::Rejected(SyncErrorCode::InvalidRequest))?;
    Ok(Json(
        state
            .authorized(headers, move |db, _| db.commits(page.after, page.limit))
            .await?,
    ))
}

async fn commit(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: std::result::Result<Bytes, BytesRejection>,
) -> Result<impl IntoResponse> {
    let request: PutCommit = decode(body, MAX_COMMIT_BYTES)?;
    Ok(Json(
        state
            .authorized(headers, move |db, device| db.commit(device, request))
            .await?,
    ))
}

async fn usage(State(state): State<AppState>, headers: HeaderMap) -> Result<impl IntoResponse> {
    Ok(Json(state.authorized(headers, |db, _| db.usage()).await?))
}

async fn devices(State(state): State<AppState>, headers: HeaderMap) -> Result<impl IntoResponse> {
    Ok(Json(state.authorized(headers, |db, _| db.devices()).await?))
}

async fn revoke_current(State(state): State<AppState>, headers: HeaderMap) -> Result<StatusCode> {
    state
        .authorized(headers, |db, device| db.revoke(device, now()))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn router(db: ServerDb) -> Router {
    let state = AppState {
        db: Arc::new(Mutex::new(db)),
        slots: Arc::new(Semaphore::new(4)),
        pairing_attempts: Arc::new(Mutex::new(VecDeque::new())),
        pairing_issues: Arc::new(Mutex::new(VecDeque::new())),
        login_attempts: Arc::new(Mutex::new(VecDeque::new())),
        password_logins: Arc::new(Mutex::new(HashMap::new())),
    };
    Router::new()
        .route("/healthz", get(health))
        .route("/v1/info", get(info))
        .route("/v1/pair", post(pair))
        .route("/v1/pairings", post(create_pairing))
        .route("/v1/login", post(login))
        .route("/v1/password/register/start", post(register_password))
        .route(
            "/v1/password/register/finish",
            post(finish_password_registration),
        )
        .route("/v1/password/login/start", post(begin_password_login))
        .route("/v1/password/login/finish", post(finish_password_login))
        .route("/v1/head", get(head))
        .route("/v1/blobs/{id}", get(get_blob).put(put_blob))
        .route("/v1/commits", get(commits).post(commit))
        .route("/v1/usage", get(usage))
        .route("/v1/devices", get(devices))
        .route("/v1/devices/current", axum::routing::delete(revoke_current))
        .layer(DefaultBodyLimit::max(MAX_BLOCK_BYTES))
        .with_state(state)
}
