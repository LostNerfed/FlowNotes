//! Replication coordinator. Network requests run outside the Vault mutation lock.
use super::{
    apply::{apply_snapshot, recover_apply},
    conflicts::{reconcile_with_journal, Conflict},
    inventory::{
        prepare_migration, scan_vault, validate_snapshot, verify_content_identity, Entry, Kind,
        Snapshot,
    },
    journal::{Journal, State},
    models::SyncProfile,
    secrets::Credentials,
    transport::{HttpTransport, TransportError},
};
use crate::{error::AppError, watcher::EchoSuppressor};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    fs::File,
    io::{Read, Write},
    path::Path,
};
use sync_protocol::*;

pub fn invalid(code: &str) -> AppError {
    AppError::InvalidInput(code.into())
}
fn crypto<T>(value: Result<T, CryptoError>) -> Result<T, AppError> {
    value.map_err(|_| invalid("integrity_error"))
}
pub fn net<T>(value: Result<T, TransportError>) -> Result<T, AppError> {
    value.map_err(|e| invalid(e.code))
}

fn kind_to_wire(kind: Kind) -> ObjectKind {
    match kind {
        Kind::Note => ObjectKind::Note,
        Kind::CalendarItem => ObjectKind::CalendarItem,
        Kind::Catalog => ObjectKind::Catalog,
        Kind::Folder => ObjectKind::Folder,
        Kind::Asset => ObjectKind::Asset,
        Kind::Trash => ObjectKind::Trash,
    }
}
fn kind_from_wire(kind: ObjectKind) -> Kind {
    match kind {
        ObjectKind::Note => Kind::Note,
        ObjectKind::CalendarItem => Kind::CalendarItem,
        ObjectKind::Catalog => Kind::Catalog,
        ObjectKind::Folder => Kind::Folder,
        ObjectKind::Asset => Kind::Asset,
        ObjectKind::Trash => Kind::Trash,
    }
}
pub fn same(a: Option<&Entry>, b: Option<&Entry>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => a.same_version(b),
        (None, None) => true,
        _ => false,
    }
}
pub fn differences(a: &Snapshot, b: &Snapshot) -> Vec<String> {
    a.keys()
        .chain(b.keys())
        .cloned()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter(|id| !same(a.get(id), b.get(id)))
        .collect()
}
fn replace(snapshot: &mut Snapshot, id: &str, value: Option<&Entry>) {
    match value {
        Some(entry) => {
            snapshot.insert(id.to_owned(), entry.clone());
        }
        None => {
            snapshot.remove(id);
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Outbound {
    request: PutCommit,
    target: Snapshot,
    changed: Vec<String>,
}

pub struct Session<'a> {
    pub profile: &'a SyncProfile,
    pub credentials: &'a Credentials,
    pub http: &'a HttpTransport,
    pub journal: &'a Journal,
    pub check_active: Option<&'a dyn Fn() -> Result<(), AppError>>,
}

impl Session<'_> {
    fn check_active(&self) -> Result<(), AppError> {
        self.check_active.map_or(Ok(()), |check| check())
    }

    pub fn get_head(&self, state: &State) -> Result<Head, AppError> {
        self.check_active()?;
        let head = net(self.http.head(self.profile, &self.credentials.token, None))?
            .ok_or_else(|| invalid("invalid_response"))?;
        if !self.profile.matches_head(&head) {
            return Err(invalid("generation_mismatch"));
        }
        if head.revision < state.revision
            || (head.revision == state.revision && head.hash != state.hash)
        {
            return Err(invalid("rollback_detected"));
        }
        Ok(head)
    }

    fn download_block(&self, id: &str, domain: BlockDomain) -> Result<Vec<u8>, AppError> {
        self.check_active()?;
        let encrypted = net(self
            .http
            .get_blob(self.profile, &self.credentials.token, id))?;
        crypto(open_block(
            &self.credentials.key,
            &self.profile.context(),
            domain,
            id,
            &encrypted,
        ))
    }

    fn read_changes(&self, record: &CommitRecord) -> Result<Vec<Change>, AppError> {
        let context = CommitContext::from_request(
            self.profile.context(),
            record.device_id.clone(),
            &record.request(),
        );
        if commit_hash(&context, &record.envelope) != record.commit_hash {
            return Err(invalid("integrity_error"));
        }
        let body = crypto(open_commit(
            &self.credentials.key,
            &context,
            &record.envelope,
        ))?;
        let (changes, manifests) = match body {
            CommitBody::Inline { changes } => (changes, Vec::new()),
            CommitBody::Chunked {
                manifest,
                size,
                content_hash,
            } => {
                if size > 32 * 1024 * 1024 || manifest.len() > 32 {
                    return Err(invalid("limit_exceeded"));
                }
                let mut bytes = Vec::new();
                for id in &manifest {
                    bytes.extend(self.download_block(id, BlockDomain::Manifest)?);
                    if bytes.len() as u64 > size {
                        return Err(invalid("integrity_error"));
                    }
                }
                if bytes.len() as u64 != size || sha256(&bytes) != content_hash {
                    return Err(invalid("integrity_error"));
                }
                let set: ChangeSet =
                    serde_json::from_slice(&bytes).map_err(|_| invalid("integrity_error"))?;
                (set.changes, manifest)
            }
        };
        if changes.len() > MAX_CHANGES {
            return Err(invalid("limit_exceeded"));
        }
        let mut refs: BTreeSet<String> = manifests.into_iter().collect();
        let mut ids = BTreeSet::new();
        for change in &changes {
            if !valid_id(change.object_id()) || !ids.insert(change.object_id()) {
                return Err(invalid("integrity_error"));
            }
            if let Change::Put {
                blocks, size, kind, ..
            } = change
            {
                if blocks.len() as u64 != size.div_ceil(MAX_BLOCK_PLAINTEXT as u64)
                    || (*kind == ObjectKind::Folder && (*size != 0 || !blocks.is_empty()))
                {
                    return Err(invalid("integrity_error"));
                }
                refs.extend(blocks.iter().cloned());
            }
        }
        if refs.into_iter().collect::<Vec<_>>() != record.blob_ids {
            return Err(invalid("integrity_error"));
        }
        Ok(changes)
    }

    pub fn pull(&self, state: &State, head: &Head) -> Result<Snapshot, AppError> {
        let mut snapshot = state.remote.clone();
        let mut revision = state.revision;
        let mut hash = state.hash.clone();
        while revision < head.revision {
            self.check_active()?;
            let page = net(self
                .http
                .commits(self.profile, &self.credentials.token, revision))?;
            if page.is_empty() {
                return Err(invalid("integrity_error"));
            }
            for record in page {
                if record.revision > head.revision {
                    break;
                }
                if record.protocol != PROTOCOL
                    || record.revision != revision + 1
                    || record.base_revision != revision
                    || record.base_hash != hash
                {
                    return Err(invalid("integrity_error"));
                }
                for change in self.read_changes(&record)? {
                    match change {
                        Change::Put {
                            object_id,
                            kind,
                            logical_id,
                            path,
                            content_hash,
                            size,
                            blocks,
                        } => {
                            if let Some(old) = snapshot.get(&object_id) {
                                if old.kind != kind_from_wire(kind) || old.logical_id != logical_id
                                {
                                    return Err(invalid("integrity_error"));
                                }
                            }
                            snapshot.insert(
                                object_id.clone(),
                                Entry {
                                    object_id,
                                    kind: kind_from_wire(kind),
                                    logical_id,
                                    path,
                                    hash: content_hash,
                                    size,
                                    blocks,
                                },
                            );
                        }
                        Change::Move {
                            object_id,
                            path,
                            expected_content_hash,
                        } => {
                            let entry = snapshot
                                .get_mut(&object_id)
                                .ok_or_else(|| invalid("integrity_error"))?;
                            if entry.hash != expected_content_hash {
                                return Err(invalid("integrity_error"));
                            }
                            entry.path = path;
                        }
                        Change::Delete {
                            object_id,
                            deleted_base_hash,
                        } => {
                            if snapshot
                                .get(&object_id)
                                .is_none_or(|e| e.hash != deleted_base_hash)
                            {
                                return Err(invalid("integrity_error"));
                            }
                            snapshot.remove(&object_id);
                        }
                    }
                }
                validate_snapshot(&snapshot).map_err(|_| invalid("integrity_error"))?;
                revision = record.revision;
                hash = record.commit_hash;
            }
        }
        if revision != head.revision || hash != head.hash {
            return Err(invalid("integrity_error"));
        }
        Ok(snapshot)
    }

    pub fn materialize(&self, remote: &Snapshot) -> Result<(), AppError> {
        for entry in remote.values() {
            if entry.kind == Kind::Folder {
                continue;
            }
            if self.journal.content_path(&entry.hash).is_err() {
                let mut temporary = tempfile::NamedTempFile::new()?;
                let mut size = 0u64;
                for id in &entry.blocks {
                    let data = self.download_block(id, BlockDomain::Content)?;
                    size = size
                        .checked_add(data.len() as u64)
                        .ok_or_else(|| invalid("limit_exceeded"))?;
                    if size > entry.size {
                        return Err(invalid("integrity_error"));
                    }
                    temporary.write_all(&data)?;
                }
                if size != entry.size {
                    return Err(invalid("integrity_error"));
                }
                temporary.as_file().sync_all()?;
                self.journal
                    .import_content_file(temporary.path(), &entry.hash)
                    .map_err(|_| invalid("integrity_error"))?;
            }
            verify_content_identity(entry, self.journal).map_err(|_| invalid("integrity_error"))?;
        }
        Ok(())
    }

    fn encrypt_content(&self, entry: &Entry) -> Result<Vec<String>, AppError> {
        if entry.kind == Kind::Folder {
            return Ok(Vec::new());
        }
        let mut file = File::open(self.journal.content_path(&entry.hash)?)?;
        let mut ids = Vec::new();
        loop {
            let mut chunk = Vec::new();
            (&mut file)
                .take(MAX_BLOCK_PLAINTEXT as u64)
                .read_to_end(&mut chunk)?;
            if chunk.is_empty() {
                break;
            }
            let block = crypto(seal_block(
                &self.credentials.key,
                &self.profile.context(),
                BlockDomain::Content,
                &chunk,
            ))?;
            let id = self.journal.store_content(&block.bytes)?;
            if id != block.id {
                return Err(invalid("integrity_error"));
            }
            ids.push(id);
            if ids.len() > MAX_REFERENCES {
                return Err(invalid("limit_exceeded"));
            }
        }
        Ok(ids)
    }

    pub fn prepare_outbound(
        &self,
        state: &mut State,
        local: &Snapshot,
        initialized: bool,
    ) -> Result<bool, AppError> {
        let conflicted: BTreeSet<String> = state
            .conflicts
            .iter()
            .flat_map(|c| {
                c.base
                    .keys()
                    .chain(c.local.keys())
                    .chain(c.remote.keys())
                    .cloned()
            })
            .collect();
        let mut ids: Vec<_> = differences(&state.base, local)
            .into_iter()
            .filter(|id| !conflicted.contains(id))
            .collect();
        if ids
            .iter()
            .any(|id| !same(state.base.get(id), state.remote.get(id)))
        {
            return Err(invalid("conflict"));
        }
        let seal = !initialized && ids.len() <= MAX_INLINE_CHANGES;
        // Parent directories before child paths on the initial snapshot.
        if !initialized && !seal {
            ids.sort_by_key(|id| {
                local.get(id).map(|e| {
                    (
                        e.path.matches('/').count(),
                        e.kind != Kind::Folder,
                        e.path.clone(),
                    )
                })
            });
            ids.truncate(MAX_INLINE_CHANGES);
        }
        if ids.is_empty() && !seal {
            return Ok(false);
        }
        if ids.len() > MAX_CHANGES {
            return Err(invalid("limit_exceeded"));
        }
        let mut target = state.remote.clone();
        let mut changes = Vec::new();
        let mut refs = BTreeSet::new();
        for id in &ids {
            match (state.remote.get(id), local.get(id)) {
                (Some(old), None) => {
                    changes.push(Change::Delete {
                        object_id: id.clone(),
                        deleted_base_hash: old.hash.clone(),
                    });
                    target.remove(id);
                }
                (Some(old), Some(new))
                    if old.hash == new.hash
                        && old.path != new.path
                        && old.kind == new.kind
                        && old.logical_id == new.logical_id =>
                {
                    changes.push(Change::Move {
                        object_id: id.clone(),
                        path: new.path.clone(),
                        expected_content_hash: old.hash.clone(),
                    });
                    let mut updated = new.clone();
                    updated.blocks = old.blocks.clone();
                    target.insert(id.clone(), updated);
                }
                (_, Some(new)) => {
                    let mut entry = new.clone();
                    let reusable = state.remote.values().find(|other| {
                        other.hash == entry.hash
                            && other.size == entry.size
                            && other.kind != Kind::Folder
                    });
                    entry.blocks = if let Some(other) = reusable {
                        other.blocks.clone()
                    } else {
                        self.encrypt_content(&entry)?
                    };
                    refs.extend(entry.blocks.iter().cloned());
                    changes.push(Change::Put {
                        object_id: id.clone(),
                        kind: kind_to_wire(entry.kind),
                        logical_id: entry.logical_id.clone(),
                        path: entry.path.clone(),
                        content_hash: entry.hash.clone(),
                        size: entry.size,
                        blocks: entry.blocks.clone(),
                    });
                    target.insert(id.clone(), entry);
                }
                (None, None) => {}
            }
        }
        validate_snapshot(&target)?;
        let manifest = serde_json::to_vec(&ChangeSet {
            changes: changes.clone(),
        })?;
        let body = if changes.len() <= MAX_INLINE_CHANGES && manifest.len() < 200_000 {
            CommitBody::Inline { changes }
        } else {
            if manifest.len() > 32 * 1024 * 1024 {
                return Err(invalid("limit_exceeded"));
            }
            let mut blocks = Vec::new();
            for chunk in manifest.chunks(MAX_BLOCK_PLAINTEXT) {
                let block = crypto(seal_block(
                    &self.credentials.key,
                    &self.profile.context(),
                    BlockDomain::Manifest,
                    chunk,
                ))?;
                if self.journal.store_content(&block.bytes)? != block.id {
                    return Err(invalid("integrity_error"));
                }
                refs.insert(block.id.clone());
                blocks.push(block.id);
            }
            CommitBody::Chunked {
                manifest: blocks,
                size: manifest.len() as u64,
                content_hash: sha256(&manifest),
            }
        };
        if refs.len() > MAX_REFERENCES {
            return Err(invalid("limit_exceeded"));
        }
        let mut request = PutCommit {
            protocol: PROTOCOL,
            operation_id: crypto(random_id())?,
            base_revision: state.revision,
            base_hash: state.hash.clone(),
            envelope: String::new(),
            blob_ids: refs.into_iter().collect(),
            seal_initial_upload: seal,
        };
        let context = CommitContext::from_request(
            self.profile.context(),
            self.profile.device_id.clone(),
            &request,
        );
        request.envelope = crypto(seal_commit(&self.credentials.key, &context, &body))?;
        if serde_json::to_vec(&request)?.len() > MAX_COMMIT_BYTES {
            return Err(invalid("limit_exceeded"));
        }
        state.outbound = Some(serde_json::to_value(Outbound {
            request,
            target,
            changed: ids,
        })?);
        self.journal.save(state)?;
        Ok(true)
    }

    pub fn send_pending(&self, state: &mut State) -> Result<(), AppError> {
        let Some(value) = state.outbound.clone() else {
            return Ok(());
        };
        let pending: Outbound = serde_json::from_value(value)?;
        for id in &pending.request.blob_ids {
            self.check_active()?;
            if let Ok(bytes) = self.journal.read_content(id) {
                net(self
                    .http
                    .put_blob(self.profile, &self.credentials.token, id, bytes))?;
            } else {
                let bytes = net(self
                    .http
                    .get_blob(self.profile, &self.credentials.token, id))?;
                if sha256(&bytes) != *id {
                    return Err(invalid("integrity_error"));
                }
            }
        }
        self.check_active()?;
        let ack = match self
            .http
            .commit(self.profile, &self.credentials.token, &pending.request)
        {
            Ok(ack) => ack,
            Err(error) if error.code == "stale_head" => {
                state.outbound = None;
                self.journal.save(state)?;
                return Ok(());
            }
            Err(e) => return Err(invalid(e.code)),
        };
        let context = CommitContext::from_request(
            self.profile.context(),
            self.profile.device_id.clone(),
            &pending.request,
        );
        if ack.operation_id != pending.request.operation_id
            || ack.revision != pending.request.base_revision + 1
            || ack.hash != commit_hash(&context, &pending.request.envelope)
        {
            return Err(invalid("integrity_error"));
        }
        for id in &pending.changed {
            replace(&mut state.base, id, pending.target.get(id));
        }
        state.remote = pending.target;
        state.revision = ack.revision;
        state.hash = ack.hash;
        state.outbound = None;
        self.journal.save(state)?;
        Ok(())
    }
}

pub fn capture(
    root: &Path,
    journal: &Journal,
    state: &mut State,
    suppressor: &EchoSuppressor,
) -> Result<Snapshot, AppError> {
    recover_apply(root, journal, state, suppressor)?;
    prepare_migration(root, suppressor)?;
    let mut known = state.known.clone();
    for (id, value) in &state.base {
        known.entry(id.clone()).or_insert_with(|| value.clone());
    }
    let local = scan_vault(root, &known, journal)?;
    state.known = local.clone();
    journal.save(state)?;
    Ok(local)
}

pub fn merge_remote(
    root: &Path,
    journal: &Journal,
    state: &mut State,
    local: &Snapshot,
    remote: Snapshot,
    head: &Head,
    suppressor: &EchoSuppressor,
) -> Result<Snapshot, AppError> {
    let merge = reconcile_with_journal(&state.base, local, &remote, head.revision, journal)?;
    for existing in &state.conflicts {
        if !merge.conflicts.iter().any(|next| {
            next.base == existing.base
                && next.local == existing.local
                && next.remote == existing.remote
        }) {
            state.resolved_conflicts.push(existing.clone());
        }
    }
    let target = merge.target;
    state.base = merge.base;
    state.remote = remote;
    state.revision = head.revision;
    state.hash = head.hash.clone();
    state.known = target.clone();
    state.conflicts = merge.conflicts;
    if differences(local, &target).is_empty() {
        journal.save(state)?;
    } else {
        apply_snapshot(root, journal, state, local, &target, suppressor)?;
    }
    Ok(target)
}

pub fn resolve(
    root: &Path,
    journal: &Journal,
    state: &mut State,
    conflict: Conflict,
    local: &Snapshot,
    keep_local: bool,
    suppressor: &EchoSuppressor,
) -> Result<Snapshot, AppError> {
    let ids: BTreeSet<_> = conflict
        .base
        .keys()
        .chain(conflict.local.keys())
        .chain(conflict.remote.keys())
        .cloned()
        .collect();
    for id in &ids {
        if !same(conflict.local.get(id), local.get(id))
            || !same(conflict.remote.get(id), state.remote.get(id))
        {
            return Err(invalid("conflict_changed"));
        }
    }
    let mut target = local.clone();
    for id in &ids {
        replace(&mut state.base, id, state.remote.get(id));
        if !keep_local {
            replace(&mut target, id, conflict.remote.get(id));
        }
    }
    validate_snapshot(&target)?;
    state.resolved_conflicts.push(conflict.clone());
    state.conflicts.retain(|c| c.id != conflict.id);
    state.known = target.clone();
    if differences(local, &target).is_empty() {
        journal.save(state)?;
    } else {
        apply_snapshot(root, journal, state, local, &target, suppressor)?;
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs_ops;
    use flownotes_sync::{
        api,
        db::{self, ServerDb},
    };
    use std::{fs, net::TcpListener, thread};
    use tempfile::TempDir;
    use zeroize::Zeroizing;

    fn synchronize(session: &Session<'_>, root: &Path, state: &mut State) -> Result<(), AppError> {
        let suppressor = EchoSuppressor::default();
        session.get_head(state)?;
        session.send_pending(state)?;
        let head = session.get_head(state)?;
        let remote = session.pull(state, &head)?;
        session.materialize(&remote)?;
        let local = capture(root, session.journal, state, &suppressor)?;
        let merged = merge_remote(
            root,
            session.journal,
            state,
            &local,
            remote,
            &head,
            &suppressor,
        )?;
        if session.prepare_outbound(state, &merged, head.initialized)? {
            session.send_pending(state)?;
        }
        Ok(())
    }

    fn pair(
        http: &HttpTransport,
        url: &str,
        data: &Path,
        initial: bool,
        recovery_code: &str,
    ) -> (SyncProfile, Credentials) {
        let code = ServerDb::open(data, 32 * 1024 * 1024)
            .unwrap()
            .create_pairing(initial, db::now())
            .unwrap();
        let ready = http.pair(&code).unwrap();
        (
            SyncProfile::from_head(url.into(), ready.head, ready.device_id, true),
            Credentials {
                token: ready.token,
                key: VaultKey::from_recovery_code(recovery_code).unwrap(),
            },
        )
    }

    #[test]
    fn two_vaults_converge_after_offline_edits_and_preserve_conflicts() {
        let temp = TempDir::new().unwrap();
        let database = temp.path().join("server.sqlite");
        let db = ServerDb::open(&database, 32 * 1024 * 1024).unwrap();
        let socket = TcpListener::bind("127.0.0.1:0").unwrap();
        socket.set_nonblocking(true).unwrap();
        let url = format!("http://{}", socket.local_addr().unwrap());
        let (stop, stop_rx) = tokio::sync::oneshot::channel();
        let server = thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async move {
                    let listener = tokio::net::TcpListener::from_std(socket).unwrap();
                    axum::serve(listener, api::router(db))
                        .with_graceful_shutdown(async {
                            let _ = stop_rx.await;
                        })
                        .await
                        .unwrap();
                });
        });
        let http = HttpTransport::new(&url).unwrap();
        let a = temp.path().join("vault-a");
        let b = temp.path().join("vault-b");
        fs::create_dir(&a).unwrap();
        fs::create_dir(&b).unwrap();
        let first = fs_ops::create_note(&a, "", "Primera").unwrap();
        let second = fs_ops::create_note(&a, "", "Segunda").unwrap();
        let first_path = first.meta.rel_path;
        let second_path = second.meta.rel_path;
        let plaintext = "contenido-privado-sintético-071814";
        fn append(path: &Path, text: &str) {
            let bytes = std::fs::read_to_string(path).unwrap();
            std::fs::write(path, format!("{bytes}\n{text}\n")).unwrap();
        }
        append(&a.join(&first_path), plaintext);
        let tasks_dir = a.join(".flownotes/calendars/personal");
        fs::create_dir_all(&tasks_dir).unwrap();
        let task_path = ".flownotes/calendars/personal/fixture-task.ics";
        let task = concat!(
            "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//FlowNotes//Test//EN\r\n",
            "BEGIN:VTODO\r\nUID:fixture-task\r\nDTSTAMP:20261223T120000Z\r\n",
            "DTSTART;VALUE=DATE:20261223\r\nRRULE:FREQ=DAILY\r\nSUMMARY:Tarea sintética\r\n",
            "END:VTODO\r\nEND:VCALENDAR\r\n"
        );
        fs::write(a.join(task_path), task).unwrap();
        let asset_path = ".flownotes/assets/fixture.bin";
        fs::create_dir_all(a.join(".flownotes/assets")).unwrap();
        fs::write(a.join(asset_path), vec![0xa5; MAX_BLOCK_PLAINTEXT + 29]).unwrap();

        let key = Zeroizing::new(VaultKey::generate().unwrap().recovery_code());
        let (profile_a, creds_a) = pair(&http, &url, &database, true, &key);
        let journal_a = Journal::open(&temp.path().join("state-a/sync.db")).unwrap();
        let session_a = Session {
            profile: &profile_a,
            credentials: &creds_a,
            http: &http,
            journal: &journal_a,
            check_active: None,
        };
        let mut state_a = journal_a.load().unwrap();
        synchronize(&session_a, &a, &mut state_a).unwrap();
        assert!(session_a.get_head(&state_a).unwrap().initialized);

        let login = LoginRequest {
            username: "propietario".into(),
            password: "cuenta-fixture-contrasena".into(),
        };
        ServerDb::open(&database, 32 * 1024 * 1024)
            .unwrap()
            .set_owner_account(&login.username, &login.password)
            .unwrap();
        assert!(http.info().unwrap().account_enabled);
        http.enable_password(&profile_a, &creds_a.token, &creds_a.key, &login)
            .unwrap();
        let info = http.info().unwrap();
        assert!(info.password_access);
        assert!(!info.account_enabled);
        assert!(http.login(&login).is_err());
        for (username, password) in [("intruso", &*login.password), ("propietario", "incorrecta")] {
            let wrong = LoginRequest {
                username: username.into(),
                password: password.into(),
            };
            assert_eq!(
                http.login_with_key(&wrong).err().unwrap().code,
                "invalid_login"
            );
        }
        let (device_b, restored_key) = http.login_with_key(&login).unwrap();
        let profile_b =
            SyncProfile::from_head(url.clone(), device_b.head, device_b.device_id, true);
        let creds_b = Credentials {
            token: device_b.token,
            key: restored_key,
        };
        assert!(http
            .enable_password(&profile_b, &creds_b.token, &creds_b.key, &login)
            .is_err());
        let b_path = temp.path().join("state-b/sync.db");
        {
            let journal = Journal::open(&b_path).unwrap();
            let session = Session {
                profile: &profile_b,
                credentials: &creds_b,
                http: &http,
                journal: &journal,
                check_active: None,
            };
            let mut state = journal.load().unwrap();
            synchronize(&session, &b, &mut state).unwrap();
        }
        assert_eq!(
            fs::read(a.join(&first_path)).unwrap(),
            fs::read(b.join(&first_path)).unwrap()
        );

        for path in [task_path, asset_path] {
            assert_eq!(
                fs::read(a.join(path)).unwrap(),
                fs::read(b.join(path)).unwrap()
            );
        }
        append(&a.join(&first_path), "cambio-sin-red-A");
        append(&b.join(&second_path), "cambio-sin-red-B");
        let journal_b = Journal::open(&b_path).unwrap();
        let session_b = Session {
            profile: &profile_b,
            credentials: &creds_b,
            http: &http,
            journal: &journal_b,
            check_active: None,
        };
        let mut state_b = journal_b.load().unwrap();
        // Save an outbound commit and deliver it twice by replaying its exact durable payload.
        let a_local = capture(&a, &journal_a, &mut state_a, &EchoSuppressor::default()).unwrap();
        assert!(session_a
            .prepare_outbound(&mut state_a, &a_local, true)
            .unwrap());
        let mut retry = state_a.clone();
        session_a.send_pending(&mut state_a).unwrap();
        session_a.send_pending(&mut retry).unwrap();
        assert_eq!(retry.revision, state_a.revision);
        synchronize(&session_b, &b, &mut state_b).unwrap();
        synchronize(&session_a, &a, &mut state_a).unwrap();
        assert_eq!(
            fs::read(a.join(&second_path)).unwrap(),
            fs::read(b.join(&second_path)).unwrap()
        );
        assert!(state_a.conflicts.is_empty());

        append(&a.join(&first_path), "versión-A");
        append(&b.join(&first_path), "versión-B");
        synchronize(&session_a, &a, &mut state_a).unwrap();
        synchronize(&session_b, &b, &mut state_b).unwrap();
        assert_eq!(state_b.conflicts.len(), 1);
        assert!(fs::read_to_string(b.join(&first_path))
            .unwrap()
            .contains("versión-B"));
        let local = capture(&b, &journal_b, &mut state_b, &EchoSuppressor::default()).unwrap();
        let conflict = state_b.conflicts[0].clone();
        resolve(
            &b,
            &journal_b,
            &mut state_b,
            conflict,
            &local,
            true,
            &EchoSuppressor::default(),
        )
        .unwrap();
        synchronize(&session_b, &b, &mut state_b).unwrap();
        synchronize(&session_a, &a, &mut state_a).unwrap();
        assert_eq!(
            fs::read(a.join(&first_path)).unwrap(),
            fs::read(b.join(&first_path)).unwrap()
        );
        assert_eq!(state_b.resolved_conflicts.len(), 1);

        let backup = temp.path().join("backup.sqlite");
        ServerDb::open(&database, 32 * 1024 * 1024)
            .unwrap()
            .backup(&backup)
            .unwrap();
        let raw = fs::read(backup).unwrap();
        for secret in [plaintext, &first_path] {
            assert!(!raw
                .windows(secret.len())
                .any(|part| part == secret.as_bytes()));
        }
        stop.send(()).unwrap();
        server.join().unwrap();
    }
}
