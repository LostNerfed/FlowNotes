pub mod apply;
pub mod commands;
pub mod conflicts;
pub mod engine;
pub mod inventory;
pub mod journal;
pub mod models;
mod secrets;
mod transport;

use crate::{
    atomic_fs,
    error::AppError,
    watcher::{
        CalendarChangeEvent, CalendarChangeKind, EchoSuppressor, VaultChangeEvent, VaultChangeKind,
    },
    AppState, SqliteIndex,
};
use engine::{differences, invalid};
use inventory::{Kind, Snapshot};
use journal::Journal;
use models::{SyncPhase, SyncProfile, SyncStatus};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock, Weak},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};

/// The same short-lived lock is used for regular app mutations and remote apply.
/// Networking never holds it.
pub fn vault_lock(root: &Path) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Weak<Mutex<()>>>>> = OnceLock::new();
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let mut locks = crate::lock_mutex(LOCKS.get_or_init(|| Mutex::new(HashMap::new())));
    if let Some(existing) = locks.get(&root).and_then(Weak::upgrade) {
        return existing;
    }
    let lock = Arc::new(Mutex::new(()));
    locks.retain(|_, weak| weak.strong_count() > 0);
    locks.insert(root, Arc::downgrade(&lock));
    lock
}

pub fn profile_dir(data: &Path, root: &Path) -> PathBuf {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    data.join("sync")
        .join(sync_protocol::sha256(root.to_string_lossy().as_bytes()))
}

pub fn load_profile(dir: &Path) -> Result<Option<SyncProfile>, AppError> {
    match fs::read(dir.join("profile.json")) {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub fn store_profile(dir: &Path, profile: &SyncProfile) -> Result<(), AppError> {
    let _ = Journal::open(&dir.join("sync.db"))?;
    atomic_fs::write_atomic(&dir.join("profile.json"), &serde_json::to_vec(profile)?)
}

pub fn recover_on_open(data: &Path, root: &Path) -> Result<bool, AppError> {
    let dir = profile_dir(data, root);
    if !dir.join("sync.db").exists() || load_profile(&dir)?.is_none() {
        return Ok(false);
    }
    let lock = vault_lock(root);
    let _guard = crate::lock_mutex(&lock);
    let journal = Journal::open(&dir.join("sync.db"))?;
    let mut state = journal.load()?;
    let had_pending_write = state.apply.is_some();
    // A user-edited file can block replay of a staged remote write. Keep the
    // journal and both versions, and let the user continue to open the Vault.
    let _ = apply::recover_apply(root, &journal, &mut state, &EchoSuppressor::default());
    Ok(had_pending_write)
}

#[derive(Default)]
pub struct SyncManager {
    wake: tokio::sync::Notify,
    operation: Mutex<()>,
    transports: Mutex<HashMap<String, transport::HttpTransport>>,
    statuses: Mutex<HashMap<PathBuf, SyncStatus>>,
    retries: Mutex<HashMap<PathBuf, (Instant, u64)>>,
}

#[derive(Clone)]
pub struct LocalContext {
    pub root: PathBuf,
    pub index: Arc<Mutex<SqliteIndex>>,
    pub suppressor: Arc<EchoSuppressor>,
}

impl LocalContext {
    fn from_app(state: &AppState) -> Result<Self, AppError> {
        let (root, index, suppressor) = crate::active_handles(state)?;
        Ok(Self {
            root,
            index,
            suppressor,
        })
    }
    fn ensure_active(&self, app: &tauri::AppHandle) -> Result<(), AppError> {
        let state = app.state::<AppState>();
        let active = crate::lock_mutex(&state.active);
        if active
            .as_ref()
            .is_some_and(|a| a.vault_path == self.root && Arc::ptr_eq(&a.index, &self.index))
        {
            Ok(())
        } else {
            Err(invalid("vault_changed"))
        }
    }
}

impl SyncManager {
    fn status(&self, data: &Path, root: &Path) -> Result<SyncStatus, AppError> {
        let dir = profile_dir(data, root);
        let path = root.to_string_lossy().into_owned();
        let Some(profile) = load_profile(&dir)? else {
            return Ok(SyncStatus::local(Some(path)));
        };
        let cached = crate::lock_mutex(&self.statuses).get(root).cloned();
        let mut status = cached
            .filter(|s| s.vault_id.as_deref() == Some(&profile.vault_id))
            .unwrap_or_else(|| SyncStatus::linked(&profile, path));
        if profile.paused {
            status.state = SyncPhase::Paused;
        }
        if !profile.confirmed {
            status.state = SyncPhase::Initializing;
        }
        Ok(status)
    }

    fn emit(&self, app: &tauri::AppHandle, root: &Path, status: SyncStatus) {
        crate::lock_mutex(&self.statuses).insert(root.to_path_buf(), status.clone());
        let _ = app.emit("sync://status", &status);
    }

    fn refresh_index(
        &self,
        app: &tauri::AppHandle,
        ctx: &LocalContext,
        before: &Snapshot,
        after: &Snapshot,
    ) -> Result<(), AppError> {
        let ids = differences(before, after);
        if ids.is_empty() {
            return Ok(());
        }
        let index = crate::lock_mutex(&ctx.index);
        index.reindex_all(&ctx.root)?;
        index.reindex_all_calendars(&ctx.root)?;
        drop(index);
        let mut events = Vec::new();
        let mut calendar = false;
        for id in ids {
            let old = before.get(&id);
            let new = after.get(&id);
            let entry = new.or(old).expect("changed entry");
            if matches!(entry.kind, Kind::CalendarItem | Kind::Catalog) {
                calendar = true;
            }
            events.push(VaultChangeEvent {
                kind: if new.is_none() {
                    VaultChangeKind::Removed
                } else if old.is_none() {
                    VaultChangeKind::Created
                } else {
                    VaultChangeKind::Modified
                },
                rel_path: entry.path.clone(),
                note_id: if entry.kind == Kind::Note {
                    Some(entry.logical_id.clone())
                } else {
                    None
                },
            });
        }
        ctx.ensure_active(app)?;
        let _ = app.emit("vault://changed", &events);
        if calendar {
            let _ = app.emit(
                "calendar://changed",
                CalendarChangeEvent {
                    kind: CalendarChangeKind::CalendarsUpdated,
                    calendar_id: String::new(),
                    uid: None,
                    rel_path: ".flownotes/calendars/calendars.json".into(),
                },
            );
        }
        Ok(())
    }

    fn transport(&self, url: &str) -> Result<transport::HttpTransport, AppError> {
        let mut transports = crate::lock_mutex(&self.transports);
        if let Some(existing) = transports.get(url) {
            return Ok(existing.clone());
        }
        let transport = engine::net(transport::HttpTransport::new(url))?;
        if transports.len() >= 16 {
            transports.clear();
        }
        transports.insert(url.to_owned(), transport.clone());
        Ok(transport)
    }

    fn perform(
        &self,
        app: &tauri::AppHandle,
        data: &Path,
        ctx: &LocalContext,
        profile: &SyncProfile,
        status: &mut SyncStatus,
    ) -> Result<(), AppError> {
        if !profile.confirmed {
            return Ok(());
        }
        let dir = profile_dir(data, &ctx.root);
        let journal = Journal::open(&dir.join("sync.db"))?;
        let mut state = journal.load()?;
        let lock = vault_lock(&ctx.root);
        let mut local = {
            let _guard = crate::lock_mutex(&lock);
            ctx.ensure_active(app)?;
            engine::capture(&ctx.root, &journal, &mut state, &ctx.suppressor)?
        };
        status.pending_count = differences(&state.base, &local).len();
        status.conflicts_count = state.conflicts.len();
        if profile.paused {
            return Ok(());
        }

        let credentials = secrets::load(profile)?;
        let transport = self.transport(&profile.server_url)?;
        let check_active = || {
            ctx.ensure_active(app)?;
            let latest = load_profile(&dir)?.ok_or_else(|| invalid("vault_changed"))?;
            if latest.device_id != profile.device_id || latest.generation != profile.generation {
                return Err(invalid("vault_changed"));
            }
            if latest.paused {
                return Err(invalid("paused"));
            }
            Ok(())
        };
        let session = engine::Session {
            profile,
            credentials: &credentials,
            http: &transport,
            journal: &journal,
            check_active: Some(&check_active),
        };
        // Reuse a verified head until this client writes or retries a commit.
        let mut head = session.get_head(&state)?;
        let previous_revision = state.revision;
        if state.outbound.is_some() {
            session.send_pending(&mut state)?;
            head = session.get_head(&state)?;
        }
        if head.revision > state.revision || !state.conflicts.is_empty() {
            let remote = if head.revision > state.revision {
                let remote = session.pull(&state, &head)?;
                session.materialize(&remote)?;
                remote
            } else {
                state.remote.clone()
            };
            let _guard = crate::lock_mutex(&lock);
            check_active()?;
            // Capture again because the user may have edited while downloading.
            local = engine::capture(&ctx.root, &journal, &mut state, &ctx.suppressor)?;
            let merged = engine::merge_remote(
                &ctx.root,
                &journal,
                &mut state,
                &local,
                remote,
                &head,
                &ctx.suppressor,
            )?;
            self.refresh_index(app, ctx, &local, &merged)?;
            local = merged;
        }
        if session.prepare_outbound(&mut state, &local, head.initialized)? {
            session.send_pending(&mut state)?;
            head = session.get_head(&state)?;
            let _guard = crate::lock_mutex(&lock);
            ctx.ensure_active(app)?;
            local = engine::capture(&ctx.root, &journal, &mut state, &ctx.suppressor)?;
        }
        let now = chrono::Utc::now();
        status.pending_count = differences(&state.base, &local).len();
        status.conflicts_count = state.conflicts.len();
        let refresh_usage = status.usage.is_none()
            || previous_revision != state.revision
            || status
                .last_synced_at
                .as_deref()
                .and_then(|iso| chrono::DateTime::parse_from_rfc3339(iso).ok())
                .is_none_or(|last| now.signed_duration_since(last).num_seconds() >= 60);
        if refresh_usage {
            status.usage = transport.usage(profile, &credentials.token).ok();
            status.devices_count = transport
                .devices(profile, &credentials.token)
                .ok()
                .map(|d| d.len());
            status.last_synced_at = Some(now.to_rfc3339());
        }
        status.state = if status.conflicts_count > 0 {
            SyncPhase::Conflict
        } else if status.pending_count > 0 || !head.initialized || head.revision != state.revision {
            SyncPhase::Syncing
        } else {
            SyncPhase::Synced
        };
        Ok(())
    }

    fn cycle(
        &self,
        app: &tauri::AppHandle,
        data: &Path,
        ctx: &LocalContext,
    ) -> Result<SyncStatus, AppError> {
        let dir = profile_dir(data, &ctx.root);
        let Some(profile) = load_profile(&dir)? else {
            return Ok(SyncStatus::local(Some(
                ctx.root.to_string_lossy().into_owned(),
            )));
        };
        let mut status = self.status(data, &ctx.root)?;
        status.error_code = None;
        status.state = if profile.paused {
            SyncPhase::Paused
        } else if profile.confirmed {
            SyncPhase::Syncing
        } else {
            SyncPhase::Initializing
        };
        if status.pending_count > 0 || status.last_synced_at.is_none() {
            self.emit(app, &ctx.root, status.clone());
        }
        let result = self.perform(app, data, ctx, &profile, &mut status);
        if let Err(error) = result {
            let code = match error {
                AppError::InvalidInput(code)
                    if code.bytes().all(|b| b.is_ascii_lowercase() || b == b'_') =>
                {
                    code
                }
                _ => "local_error".into(),
            };
            status.state = if code == "paused" {
                SyncPhase::Paused
            } else if matches!(code.as_str(), "offline" | "timeout" | "server_unavailable") {
                SyncPhase::Offline
            } else {
                SyncPhase::Error
            };
            status.error_code = (code != "paused").then_some(code);
        }
        if ctx.ensure_active(app).is_ok() {
            self.emit(app, &ctx.root, status.clone());
        }
        Ok(status)
    }

    pub fn on_focus(app: &tauri::AppHandle) {
        if let (Some(manager), Some(state)) = (app.try_state::<Self>(), app.try_state::<AppState>())
        {
            if let Ok(ctx) = LocalContext::from_app(&state) {
                crate::lock_mutex(&manager.retries).remove(&ctx.root);
                manager.wake.notify_one();
            }
        }
    }

    pub fn start(app: tauri::AppHandle) {
        tauri::async_runtime::spawn(async move {
            loop {
                let delay = if app
                    .get_webview_window("main")
                    .is_some_and(|window| window.is_minimized().unwrap_or(false))
                {
                    30
                } else {
                    5
                };
                let _ = tokio::time::timeout(
                    Duration::from_secs(delay),
                    app.state::<SyncManager>().wake.notified(),
                )
                .await;
                let worker_app = app.clone();
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    let manager = worker_app.state::<SyncManager>();
                    let state = worker_app.state::<AppState>();
                    let Ok(ctx) = LocalContext::from_app(&state) else {
                        return;
                    };
                    let Ok(_operation) = manager.operation.try_lock() else {
                        return;
                    };
                    let dir = profile_dir(&state.app_data_dir, &ctx.root);
                    if !dir.join("profile.json").exists() {
                        return;
                    }
                    if crate::lock_mutex(&manager.retries)
                        .get(&ctx.root)
                        .is_some_and(|(time, _)| *time > Instant::now())
                    {
                        return;
                    }
                    if let Ok(status) = manager.cycle(&worker_app, &state.app_data_dir, &ctx) {
                        let mut retries = crate::lock_mutex(&manager.retries);
                        if matches!(status.state, SyncPhase::Offline | SyncPhase::Error) {
                            let seconds = retries
                                .get(&ctx.root)
                                .map(|(_, s)| (s * 2).min(60))
                                .unwrap_or(5);
                            retries.insert(
                                ctx.root,
                                (Instant::now() + Duration::from_secs(seconds), seconds),
                            );
                        } else {
                            retries.remove(&ctx.root);
                        }
                    }
                })
                .await;
            }
        });
    }
}
