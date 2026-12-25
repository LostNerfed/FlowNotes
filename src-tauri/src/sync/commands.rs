use super::{
    engine::{self, invalid},
    inventory::{self, Snapshot},
    journal::{Journal, State},
    models::*,
    secrets::{self, Credentials},
    transport::{self, HttpTransport},
    *,
};
use crate::error::AppError;
use sync_protocol::{LoginRequest, PairingCode, ServerInfo, VaultKey};
use tauri::AppHandle;
use zeroize::Zeroizing;

fn blocking_context(app: &AppHandle) -> Result<(PathBuf, LocalContext), AppError> {
    let state = app.state::<AppState>();
    Ok((state.app_data_dir.clone(), LocalContext::from_app(&state)?))
}

fn migration_preview(root: &Path) -> Result<SyncMigrationPreview, AppError> {
    let result = inventory::preview(root)?;
    let can_migrate = result.issues.is_empty();
    let mut warnings = result.issues;
    if result.legacy_notes > 0 {
        warnings.push(format!(
            "{} notas externas recibirán un identificador.",
            result.legacy_notes
        ));
    }
    if !result.ignored.is_empty() {
        warnings.push(format!(
            "{} archivos quedan solamente en este equipo.",
            result.ignored.len()
        ));
    }
    Ok(SyncMigrationPreview {
        file_count: result.files,
        total_bytes: result.bytes,
        warnings,
        can_migrate,
    })
}

fn archive_unlinked(dir: &Path) -> Result<(), AppError> {
    if dir.exists() {
        if dir.join("profile.json").exists() {
            return Err(invalid("already_linked"));
        }
        let name = dir
            .file_name()
            .ok_or_else(|| invalid("local_error"))?
            .to_string_lossy();
        fs::rename(
            dir,
            dir.with_file_name(format!("{name}-archive-{}", ulid::Ulid::new())),
        )?;
    }
    Ok(())
}

#[tauri::command]
pub async fn sync_status(app: AppHandle) -> Result<SyncStatus, AppError> {
    crate::run_blocking(move || {
        let state = app.state::<AppState>();
        let Ok(ctx) = LocalContext::from_app(&state) else {
            return Ok(SyncStatus::local(None));
        };
        app.state::<SyncManager>()
            .status(&state.app_data_dir, &ctx.root)
    })
    .await
}

#[tauri::command]
pub async fn sync_check_server(url: String) -> Result<ServerInfo, AppError> {
    crate::run_blocking(move || {
        let info = engine::net(engine::net(HttpTransport::new(&url))?.info())?;
        if info.protocol != 1 {
            return Err(invalid("protocol_mismatch"));
        }
        Ok(info)
    })
    .await
}

#[tauri::command]
pub async fn sync_preview(app: AppHandle) -> Result<SyncMigrationPreview, AppError> {
    crate::run_blocking(move || {
        let (_, ctx) = blocking_context(&app)?;
        let lock = vault_lock(&ctx.root);
        let _guard = crate::lock_mutex(&lock);
        migration_preview(&ctx.root)
    })
    .await
}

#[tauri::command]
pub async fn sync_prepare_initial(
    app: AppHandle,
    url: String,
    pair_code: String,
) -> Result<SyncPrepareResult, AppError> {
    crate::run_blocking(move || {
        let pair_code = Zeroizing::new(pair_code);
        let (data, ctx) = blocking_context(&app)?;
        if data.canonicalize()?.starts_with(&ctx.root) {
            return Err(invalid("invalid_destination"));
        }
        let manager = app.state::<SyncManager>();
        let _operation = crate::lock_mutex(&manager.operation);
        let dir = profile_dir(&data, &ctx.root);
        let url = engine::net(transport::normalize_url(&url))?;
        let preview = migration_preview(&ctx.root)?;
        if let Some(profile) = load_profile(&dir)? {
            if !profile.confirmed && profile.server_url == url && pair_code.trim().is_empty() {
                let credentials = secrets::load(&profile)?;
                return Ok(SyncPrepareResult {
                    recovery_code: credentials.key.recovery_code(),
                    preview,
                });
            }
            return Err(invalid("already_linked"));
        }
        if !preview.can_migrate {
            return Err(invalid("migration_issues"));
        }
        let http = engine::net(HttpTransport::new(&url))?;
        let info = engine::net(http.info())?;
        if info.protocol != 1 || info.initialized || info.recovery_only {
            return Err(invalid("server_not_empty"));
        }
        let paired = engine::net(http.pair(pair_code.trim()))?;
        if paired.head.instance_id != info.instance_id
            || paired.head.initialized
            || paired.head.revision != 0
        {
            return Err(invalid("server_not_empty"));
        }
        ctx.ensure_active(&app)?;
        archive_unlinked(&dir)?;
        let profile = SyncProfile::from_head(url, paired.head, paired.device_id, false);
        let credentials = Credentials {
            token: paired.token,
            key: VaultKey::generate().map_err(|_| invalid("crypto_error"))?,
        };
        secrets::save(&profile, &credentials)?;
        if let Err(err) = store_profile(&dir, &profile) {
            let _ = secrets::remove(&profile);
            return Err(err);
        }
        manager.emit(
            &app,
            &ctx.root,
            SyncStatus::linked(&profile, ctx.root.to_string_lossy().into_owned()),
        );
        Ok(SyncPrepareResult {
            recovery_code: credentials.key.recovery_code(),
            preview,
        })
    })
    .await
}

#[tauri::command]
pub async fn sync_confirm_initial(
    app: AppHandle,
    recovery_confirmed: bool,
) -> Result<SyncStatus, AppError> {
    if !recovery_confirmed {
        return Err(invalid("recovery_required"));
    }
    crate::run_blocking(move || {
        let (data, ctx) = blocking_context(&app)?;
        let manager = app.state::<SyncManager>();
        let _operation = crate::lock_mutex(&manager.operation);
        let dir = profile_dir(&data, &ctx.root);
        let mut profile = load_profile(&dir)?.ok_or_else(|| invalid("not_linked"))?;
        if !profile.confirmed {
            let lock = vault_lock(&ctx.root);
            let _guard = crate::lock_mutex(&lock);
            ctx.ensure_active(&app)?;
            if !migration_preview(&ctx.root)?.can_migrate {
                return Err(invalid("migration_issues"));
            }
            let cfg = crate::vault::load_app_config(&data)?;
            let backups = crate::resolve_backups_dir(&data, &ctx.root, &cfg);
            crate::backup::create_backup_zip(
                &ctx.root,
                &backups,
                crate::backup::PRE_RESTORE_PREFIX,
                cfg.backup_retention_days.max(1) as usize,
            )?;
            let journal = Journal::open(&dir.join("sync.db"))?;
            let mut state = journal.load()?;
            engine::capture(&ctx.root, &journal, &mut state, &ctx.suppressor)?;
            crate::lock_mutex(&ctx.index).reindex_all(&ctx.root)?;
            profile.confirmed = true;
            store_profile(&dir, &profile)?;
        }
        let mut status = SyncStatus::linked(&profile, ctx.root.to_string_lossy().into_owned());
        status.state = SyncPhase::Syncing;
        manager.emit(&app, &ctx.root, status.clone());
        manager.wake.notify_one();
        Ok(status)
    })
    .await
}

fn empty_destination(raw: &str) -> Result<PathBuf, AppError> {
    let path = PathBuf::from(raw.trim());
    if !path.is_absolute() || path.file_name().is_none() {
        return Err(invalid("invalid_destination"));
    }
    match fs::symlink_metadata(&path) {
        Ok(meta) => {
            if meta.is_symlink() || !meta.is_dir() || fs::read_dir(&path)?.next().is_some() {
                return Err(invalid("destination_not_empty"));
            }
            Ok(path.canonicalize()?)
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let parent = path
                .parent()
                .ok_or_else(|| invalid("invalid_destination"))?
                .canonicalize()?;
            Ok(parent.join(
                path.file_name()
                    .ok_or_else(|| invalid("invalid_destination"))?,
            ))
        }
        Err(err) => Err(err.into()),
    }
}

fn automatic_destination(parent: &Path) -> Result<String, AppError> {
    for index in 1..=100 {
        let name = if index == 1 {
            "FlowNotes".into()
        } else {
            format!("FlowNotes {index}")
        };
        let path = parent.join(name);
        match fs::symlink_metadata(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return path
                    .into_os_string()
                    .into_string()
                    .map_err(|_| invalid("invalid_destination"));
            }
            Err(error) => return Err(error.into()),
            Ok(_) => {}
        }
    }
    Err(invalid("destination_not_empty"))
}

#[tauri::command]
pub async fn sync_create_pairing(app: AppHandle) -> Result<PairingCode, AppError> {
    crate::run_blocking(move || {
        let (data, ctx) = blocking_context(&app)?;
        let manager = app.state::<SyncManager>();
        let _operation = crate::lock_mutex(&manager.operation);
        let profile = load_profile(&profile_dir(&data, &ctx.root))?
            .filter(|profile| profile.confirmed)
            .ok_or_else(|| invalid("not_linked"))?;
        let credentials = secrets::load(&profile)?;
        let http = engine::net(HttpTransport::new(&profile.server_url))?;
        ctx.ensure_active(&app)?;
        engine::net(http.create_pairing(&profile, &credentials.token))
    })
    .await
}

#[tauri::command]
pub async fn sync_change_server(app: AppHandle, url: String) -> Result<SyncStatus, AppError> {
    crate::run_blocking(move || {
        let (data, ctx) = blocking_context(&app)?;
        let manager = app.state::<SyncManager>();
        let _operation = crate::lock_mutex(&manager.operation);
        let dir = profile_dir(&data, &ctx.root);
        let mut profile = load_profile(&dir)?
            .filter(|profile| profile.confirmed)
            .ok_or_else(|| invalid("not_linked"))?;
        let url = engine::net(transport::normalize_url(&url))?;
        let http = engine::net(HttpTransport::new(&url))?;
        let info = engine::net(http.info())?;
        if info.protocol != sync_protocol::PROTOCOL
            || !info.initialized
            || info.recovery_only
            || info.instance_id != profile.instance_id
            || info.vault_id != profile.vault_id
            || info.generation != profile.generation
        {
            return Err(invalid("different_sync_server"));
        }
        let credentials = secrets::load(&profile)?;
        let head = engine::net(http.head(&profile, &credentials.token, None))?
            .ok_or_else(|| invalid("different_sync_server"))?;
        if head.instance_id != profile.instance_id
            || head.generation != profile.generation
            || head.vault_id != profile.vault_id
        {
            return Err(invalid("different_sync_server"));
        }
        ctx.ensure_active(&app)?;
        profile.server_url = url;
        store_profile(&dir, &profile)?;
        let mut status = manager.status(&data, &ctx.root)?;
        status.server_url = Some(profile.server_url);
        manager.emit(&app, &ctx.root, status.clone());
        manager.wake.notify_one();
        Ok(status)
    })
    .await
}

#[tauri::command]
pub async fn sync_enable_password_access(
    app: AppHandle,
    login: LoginRequest,
) -> Result<(), AppError> {
    crate::run_blocking(move || {
        let (data, ctx) = blocking_context(&app)?;
        let manager = app.state::<SyncManager>();
        let _operation = crate::lock_mutex(&manager.operation);
        let profile = load_profile(&profile_dir(&data, &ctx.root))?
            .filter(|profile| profile.confirmed)
            .ok_or_else(|| invalid("not_linked"))?;
        let credentials = secrets::load(&profile)?;
        let http = engine::net(HttpTransport::new(&profile.server_url))?;
        let info = engine::net(http.info())?;
        if !info.initialized
            || info.recovery_only
            || info.instance_id != profile.instance_id
            || info.vault_id != profile.vault_id
            || info.generation != profile.generation
        {
            return Err(invalid("account_unavailable"));
        }
        ctx.ensure_active(&app)?;
        engine::net(http.enable_password(&profile, &credentials.token, &credentials.key, &login))
    })
    .await
}

#[tauri::command]
pub async fn sync_join(
    app: AppHandle,
    url: String,
    pair_code: String,
    recovery_code: String,
    destination_path: String,
    login: Option<LoginRequest>,
) -> Result<SyncStatus, AppError> {
    crate::run_blocking(move || {
        let pair_code = Zeroizing::new(pair_code);
        let recovery_code = Zeroizing::new(recovery_code);
        let password_only = login.is_some() && recovery_code.trim().is_empty();
        let manager = app.state::<SyncManager>();
        let _operation = crate::lock_mutex(&manager.operation);
        let data = app.state::<AppState>().app_data_dir.clone();
        let destination_path = if password_only && destination_path.trim().is_empty() {
            let documents = app
                .path()
                .document_dir()
                .map_err(|_| invalid("invalid_destination"))?;
            automatic_destination(&documents)?
        } else {
            destination_path
        };
        let root = empty_destination(&destination_path)?;
        if root.starts_with(&data) {
            return Err(invalid("invalid_destination"));
        }
        let dir = profile_dir(&data, &root);
        let url = engine::net(transport::normalize_url(&url))?;
        let http = engine::net(HttpTransport::new(&url))?;
        let info = engine::net(http.info())?;
        if !info.initialized || info.protocol != 1 {
            return Err(invalid("server_not_initialized"));
        }
        let (paired, key) = match login.as_ref() {
            Some(request) if password_only && info.password_access && !info.recovery_only => {
                engine::net(http.login_with_key(request))?
            }
            Some(request)
                if !password_only
                    && info.account_enabled
                    && !info.password_access
                    && !info.recovery_only =>
            {
                let key = VaultKey::from_recovery_code(recovery_code.trim())
                    .map_err(|_| invalid("invalid_recovery_code"))?;
                (engine::net(http.login(request))?, key)
            }
            Some(_) => return Err(invalid("account_unavailable")),
            None => {
                let key = VaultKey::from_recovery_code(recovery_code.trim())
                    .map_err(|_| invalid("invalid_recovery_code"))?;
                (engine::net(http.pair(pair_code.trim()))?, key)
            }
        };
        if !paired.head.initialized
            || paired.head.instance_id != info.instance_id
            || paired.head.vault_id != info.vault_id
            || paired.head.generation != info.generation
        {
            return Err(invalid("server_not_initialized"));
        }
        let profile = SyncProfile::from_head(url, paired.head, paired.device_id, true);
        let credentials = Credentials {
            token: paired.token,
            key,
        };
        archive_unlinked(&dir)?;
        let journal = Journal::open(&dir.join("sync.db"))?;
        let mut state = State::default();
        let session = engine::Session {
            profile: &profile,
            credentials: &credentials,
            http: &http,
            journal: &journal,
            check_active: None,
        };
        let head = session.get_head(&state)?;
        let remote = session.pull(&state, &head)?;
        session.materialize(&remote)?;
        let parent = root
            .parent()
            .ok_or_else(|| invalid("invalid_destination"))?;
        let temp = tempfile::Builder::new()
            .prefix(".flownotes-import-")
            .tempdir_in(parent)?;
        state.revision = head.revision;
        state.hash = head.hash;
        state.remote = remote.clone();
        state.base = remote.clone();
        state.known = remote.clone();
        apply::apply_snapshot(
            temp.path(),
            &journal,
            &mut state,
            &Snapshot::new(),
            &remote,
            &EchoSuppressor::default(),
        )?;
        if empty_destination(&destination_path)? != root {
            return Err(invalid("invalid_destination"));
        }
        if !info.recovery_only {
            secrets::save(&profile, &credentials)?;
        }
        // A same-filesystem rename publishes only a fully authenticated, staged Vault.
        if let Err(err) = fs::rename(temp.path(), &root) {
            if !info.recovery_only {
                let _ = secrets::remove(&profile);
            }
            return Err(err.into());
        }
        if info.recovery_only {
            return Ok(SyncStatus::local(Some(root.to_string_lossy().into_owned())));
        }
        if let Err(err) = store_profile(&dir, &profile) {
            let _ = secrets::remove(&profile);
            return Err(err);
        }
        let mut status = SyncStatus::linked(&profile, root.to_string_lossy().into_owned());
        status.state = SyncPhase::Synced;
        status.last_synced_at = Some(chrono::Utc::now().to_rfc3339());
        manager.emit(&app, &root, status.clone());
        Ok(status)
    })
    .await
}

#[tauri::command]
pub async fn sync_now(app: AppHandle) -> Result<SyncStatus, AppError> {
    crate::run_blocking(move || {
        let (data, ctx) = blocking_context(&app)?;
        let manager = app.state::<SyncManager>();
        let _operation = crate::lock_mutex(&manager.operation);
        crate::lock_mutex(&manager.retries).remove(&ctx.root);
        manager.cycle(&app, &data, &ctx)
    })
    .await
}

fn set_pause(app: AppHandle, paused: bool) -> Result<SyncStatus, AppError> {
    let (data, ctx) = blocking_context(&app)?;
    let manager = app.state::<SyncManager>();
    let lock = vault_lock(&ctx.root);
    let _guard = crate::lock_mutex(&lock);
    ctx.ensure_active(&app)?;
    let dir = profile_dir(&data, &ctx.root);
    let mut profile = load_profile(&dir)?.ok_or_else(|| invalid("not_linked"))?;
    profile.paused = paused;
    store_profile(&dir, &profile)?;
    crate::lock_mutex(&manager.retries).remove(&ctx.root);
    let mut status = manager.status(&data, &ctx.root)?;
    status.state = if paused {
        SyncPhase::Paused
    } else if profile.confirmed {
        SyncPhase::Syncing
    } else {
        SyncPhase::Initializing
    };
    manager.emit(&app, &ctx.root, status.clone());
    if !paused {
        manager.wake.notify_one();
    }
    Ok(status)
}

#[tauri::command]
pub async fn sync_pause(app: AppHandle) -> Result<SyncStatus, AppError> {
    crate::run_blocking(move || set_pause(app, true)).await
}
#[tauri::command]
pub async fn sync_resume(app: AppHandle) -> Result<SyncStatus, AppError> {
    crate::run_blocking(move || set_pause(app, false)).await
}

#[tauri::command]
pub async fn sync_disconnect(app: AppHandle, keep_pending: bool) -> Result<SyncStatus, AppError> {
    crate::run_blocking(move || {
        let (data, ctx) = blocking_context(&app)?;
        let manager = app.state::<SyncManager>();
        let _operation = crate::lock_mutex(&manager.operation);
        let dir = profile_dir(&data, &ctx.root);
        if let Some(profile) = load_profile(&dir)? {
            let lock = vault_lock(&ctx.root);
            let _guard = crate::lock_mutex(&lock);
            if profile.confirmed && !keep_pending {
                let journal = Journal::open(&dir.join("sync.db"))?;
                let mut state = journal.load()?;
                let local = engine::capture(&ctx.root, &journal, &mut state, &ctx.suppressor)?;
                if !differences(&state.base, &local).is_empty()
                    || !state.conflicts.is_empty()
                    || state.outbound.is_some()
                {
                    return Err(invalid("pending_changes"));
                }
            }
            let credentials = secrets::load(&profile).ok();
            secrets::remove(&profile)?;
            fs::remove_file(dir.join("profile.json"))?;
            archive_unlinked(&dir)?;
            drop(_guard);
            if let (Some(credentials), Ok(http)) =
                (credentials, manager.transport(&profile.server_url))
            {
                let _ = http.revoke_current(&profile, &credentials.token);
            }
        }
        let status = SyncStatus::local(Some(ctx.root.to_string_lossy().into_owned()));
        manager.emit(&app, &ctx.root, status.clone());
        Ok(status)
    })
    .await
}

fn summarize(conflict: &conflicts::Conflict) -> SyncConflictSummary {
    let paths = conflict
        .base
        .values()
        .chain(conflict.local.values())
        .chain(conflict.remote.values())
        .map(|e| e.path.clone())
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    SyncConflictSummary {
        id: conflict.id.clone(),
        kind: if paths.len() > 1 {
            "group".into()
        } else {
            "edit".into()
        },
        paths,
        remote_revision: conflict.revision,
    }
}

#[tauri::command]
pub async fn sync_conflicts(app: AppHandle) -> Result<Vec<SyncConflictSummary>, AppError> {
    crate::run_blocking(move || {
        let (data, ctx) = blocking_context(&app)?;
        let dir = profile_dir(&data, &ctx.root);
        if load_profile(&dir)?.is_none() {
            return Ok(Vec::new());
        }
        let journal = Journal::open(&dir.join("sync.db"))?;
        Ok(journal.load()?.conflicts.iter().map(summarize).collect())
    })
    .await
}

fn details_text(journal: &Journal, snapshot: &Snapshot) -> Result<Option<String>, AppError> {
    if snapshot.is_empty() {
        return Ok(None);
    }
    let mut text = String::new();
    for entry in snapshot.values() {
        text.push_str(&format!("{}\n", entry.path));
        if entry.kind != Kind::Folder && entry.size < 200_000 {
            if let Ok(decoded) = String::from_utf8(journal.read_content(&entry.hash)?) {
                text.push_str(&decoded);
            } else {
                text.push_str("Archivo binario");
            }
        } else if entry.kind != Kind::Folder {
            text.push_str("Archivo");
        }
        text.push_str("\n\n");
        if text.len() > 400_000 {
            break;
        }
    }
    Ok(Some(text))
}

#[tauri::command]
pub async fn sync_conflict_details(
    app: AppHandle,
    id: String,
) -> Result<SyncConflictDetails, AppError> {
    crate::run_blocking(move || {
        let (data, ctx) = blocking_context(&app)?;
        let dir = profile_dir(&data, &ctx.root);
        if load_profile(&dir)?.is_none() {
            return Err(invalid("not_linked"));
        }
        let journal = Journal::open(&dir.join("sync.db"))?;
        let state = journal.load()?;
        let conflict = state
            .conflicts
            .iter()
            .find(|c| c.id == id)
            .ok_or_else(|| invalid("conflict_changed"))?;
        Ok(SyncConflictDetails {
            summary: summarize(conflict),
            local_text: details_text(&journal, &conflict.local)?,
            remote_text: details_text(&journal, &conflict.remote)?,
            base_text: details_text(&journal, &conflict.base)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn sync_resolve_conflict(
    app: AppHandle,
    input: SyncResolveInput,
) -> Result<SyncStatus, AppError> {
    crate::run_blocking(move || {
        let (data, ctx) = blocking_context(&app)?;
        let manager = app.state::<SyncManager>();
        let _operation = crate::lock_mutex(&manager.operation);
        let dir = profile_dir(&data, &ctx.root);
        if load_profile(&dir)?.is_none() {
            return Err(invalid("not_linked"));
        }
        let journal = Journal::open(&dir.join("sync.db"))?;
        let mut state = journal.load()?;
        let lock = vault_lock(&ctx.root);
        let _guard = crate::lock_mutex(&lock);
        ctx.ensure_active(&app)?;
        let local = engine::capture(&ctx.root, &journal, &mut state, &ctx.suppressor)?;
        let conflict = state
            .conflicts
            .iter()
            .find(|c| c.id == input.id && c.revision == input.expected_remote_revision)
            .cloned()
            .ok_or_else(|| invalid("conflict_changed"))?;
        let target = engine::resolve(
            &ctx.root,
            &journal,
            &mut state,
            conflict,
            &local,
            matches!(input.resolution, Resolution::Local),
            &ctx.suppressor,
        )?;
        manager.refresh_index(&app, &ctx, &local, &target)?;
        let mut status = manager.status(&data, &ctx.root)?;
        status.conflicts_count = state.conflicts.len();
        status.pending_count = differences(&state.base, &target).len();
        status.state = if status.conflicts_count > 0 {
            SyncPhase::Conflict
        } else {
            SyncPhase::Syncing
        };
        manager.emit(&app, &ctx.root, status.clone());
        Ok(status)
    })
    .await
}
