use flownotes_sync::db::{verify_backup, ServerDb};
use sync_protocol::*;

fn setup() -> (tempfile::TempDir, ServerDb, PairResponse) {
    let dir = tempfile::tempdir().unwrap();
    let mut db = ServerDb::open(&dir.path().join("db"), 10 * 1024 * 1024).unwrap();
    let code = db.create_pairing(true, 1000).unwrap();
    let device = db.pair(&code, 1001).unwrap();
    (dir, db, device)
}

fn request(head: &Head, device: &str, key: &VaultKey, refs: Vec<String>, seal: bool) -> PutCommit {
    let mut req = PutCommit {
        protocol: PROTOCOL,
        operation_id: random_id().unwrap(),
        base_revision: head.revision,
        base_hash: head.hash.clone(),
        envelope: String::new(),
        blob_ids: refs,
        seal_initial_upload: seal,
    };
    let ctx = CommitContext::from_request(head.into(), device.into(), &req);
    req.envelope = seal_commit(key, &ctx, &CommitBody::Inline { changes: vec![] }).unwrap();
    req
}

#[test]
fn commit_cas_is_atomic_and_idempotent() {
    let (_dir, mut db, device) = setup();
    let key = VaultKey::generate().unwrap();
    let blob = seal_block(
        &key,
        &(&device.head).into(),
        BlockDomain::Content,
        b"private fixture",
    )
    .unwrap();
    db.put_blob(&device.device_id, &blob.id, &blob.bytes)
        .unwrap();
    let request1 = request(
        &device.head,
        &device.device_id,
        &key,
        vec![blob.id.clone()],
        true,
    );
    let ack1 = db.commit(&device.device_id, request1.clone()).unwrap();
    assert_eq!(ack1.revision, 1);
    let request2 = request(&db.head().unwrap(), &device.device_id, &key, vec![], false);
    assert_eq!(db.commit(&device.device_id, request2).unwrap().revision, 2);
    assert_eq!(
        db.commit(&device.device_id, request1.clone()).unwrap(),
        ack1
    );
    let mut changed = request1;
    changed.seal_initial_upload = false;
    assert_eq!(
        db.commit(&device.device_id, changed).unwrap_err().code(),
        SyncErrorCode::OperationMismatch
    );
    let stale = request(&device.head, &device.device_id, &key, vec![], false);
    assert_eq!(
        db.commit(&device.device_id, stale).unwrap_err().code(),
        SyncErrorCode::StaleHead
    );
    let missing = request(
        &db.head().unwrap(),
        &device.device_id,
        &key,
        vec!["f".repeat(64)],
        false,
    );
    assert_eq!(
        db.commit(&device.device_id, missing).unwrap_err().code(),
        SyncErrorCode::MissingBlob
    );
    assert_eq!(db.head().unwrap().revision, 2);
    assert_eq!(db.commits(0, 100).unwrap().len(), 2);
    assert_eq!(db.get_blob(&blob.id).unwrap(), blob.bytes);
}

#[test]
fn concurrent_writers_choose_single_head() {
    let (dir, db, device) = setup();
    let key = VaultKey::generate().unwrap();
    let first = request(&device.head, &device.device_id, &key, vec![], true);
    let second = request(&device.head, &device.device_id, &key, vec![], false);
    let path = dir.path().join("db");
    let mut db2 = ServerDb::open(&path, 10 * 1024 * 1024).unwrap();
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let b2 = barrier.clone();
    let d2 = device.device_id.clone();
    let thread = std::thread::spawn(move || {
        let mut db = db;
        b2.wait();
        db.commit(&d2, first)
    });
    barrier.wait();
    let result2 = db2.commit(&device.device_id, second);
    let result1 = thread.join().unwrap();
    assert_ne!(result1.is_ok(), result2.is_ok());
    assert_eq!(
        result1.err().or(result2.err()).unwrap().code(),
        SyncErrorCode::StaleHead
    );
    assert_eq!(db2.head().unwrap().revision, 1);
}

#[test]
fn quota_full_rolls_back_and_reopen_retains_sealed_commits() {
    let (dir, mut db, device) = setup();
    let key = VaultKey::generate().unwrap();
    let blob = seal_block(
        &key,
        &(&device.head).into(),
        BlockDomain::Content,
        &vec![42; 5000],
    )
    .unwrap();
    let mut small = ServerDb::open(&dir.path().join("db"), 4096).unwrap();
    assert_eq!(
        small
            .put_blob(&device.device_id, &blob.id, &blob.bytes)
            .unwrap_err()
            .code(),
        SyncErrorCode::QuotaExceeded
    );
    assert_eq!(small.usage().unwrap().bytes_used, 0);
    assert_eq!(small.head().unwrap().revision, 0);
    db.put_blob(&device.device_id, &blob.id, &blob.bytes)
        .unwrap();
    let req = request(
        &device.head,
        &device.device_id,
        &key,
        vec![blob.id.clone()],
        true,
    );
    let ack = db.commit(&device.device_id, req).unwrap();
    drop(db);
    drop(small);
    let reopened = ServerDb::open(&dir.path().join("db"), 10 * 1024 * 1024).unwrap();
    assert_eq!(reopened.head().unwrap().hash, ack.hash);
    assert!(reopened.head().unwrap().initialized);
    assert_eq!(reopened.get_blob(&blob.id).unwrap(), blob.bytes);
}

#[test]
fn pair_code_is_single_use_and_expires() {
    let (_dir, mut db, first) = setup();
    assert_eq!(
        db.create_pairing(false, 1003).unwrap_err().code(),
        SyncErrorCode::NotInitialized
    );
    let key = VaultKey::generate().unwrap();
    db.commit(
        &first.device_id,
        request(&first.head, &first.device_id, &key, vec![], true),
    )
    .unwrap();
    let expired = db.create_pairing(false, 2000).unwrap();
    assert_eq!(
        db.pair(&expired, 2900).err().unwrap().code(),
        SyncErrorCode::Unauthorized
    );
    let code = db.create_pairing(false, 3000).unwrap();
    let other = db.pair(&code, 3001).unwrap();
    assert!(db.pair(&code, 3001).is_err());
    assert_eq!(
        db.authorize(&other.token, &other.head.generation).unwrap(),
        other.device_id
    );
    db.revoke(&other.device_id, 3002).unwrap();
    assert_eq!(
        db.authorize(&other.token, &other.head.generation)
            .unwrap_err()
            .code(),
        SyncErrorCode::Unauthorized
    );
}

#[test]
fn online_backup_and_recovery_are_verified_and_read_only() {
    let (dir, mut db, device) = setup();
    let key = VaultKey::generate().unwrap();
    let blob = seal_block(
        &key,
        &(&device.head).into(),
        BlockDomain::Content,
        b"pii_fixture_never_store_plaintext",
    )
    .unwrap();
    db.put_blob(&device.device_id, &blob.id, &blob.bytes)
        .unwrap();
    let req = request(
        &device.head,
        &device.device_id,
        &key,
        vec![blob.id.clone()],
        true,
    );
    db.commit(&device.device_id, req).unwrap();
    let backup = dir.path().join("backup");
    let account = LoginRequest {
        username: "propietario".into(),
        password: "fixture-contrasena-no-persistida".into(),
    };
    db.set_owner_account(&account.username, &account.password)
        .unwrap();
    {
        let conn = rusqlite::Connection::open(dir.path().join("db")).unwrap();
        let hash: String = conn
            .query_row("SELECT password_hash FROM owner_account", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert!(hash.starts_with("$argon2id$"));
    }
    db.backup(&backup).unwrap();
    assert_eq!(verify_backup(&backup).unwrap(), db.head().unwrap());
    let bytes = std::fs::read(&backup).unwrap();
    let forbidden = b"pii_fixture_never_store_plaintext";
    assert!(!bytes.windows(forbidden.len()).any(|w| w == forbidden));
    assert!(!bytes
        .windows(device.token.len())
        .any(|w| w == device.token.as_bytes()));
    assert!(!bytes
        .windows(account.password.len())
        .any(|w| w == account.password.as_bytes()));
    let mut recovery = ServerDb::open(&backup, 10 * 1024 * 1024).unwrap();
    recovery.mark_recovery_only().unwrap();
    assert!(!recovery.info().unwrap().account_enabled);
    assert!(recovery.login(&account, 4000).is_err());
    let head = recovery.head().unwrap();
    assert_ne!(head.instance_id, device.head.instance_id);
    assert_eq!(head.generation, device.head.generation);
    assert!(recovery.authorize(&device.token, &head.generation).is_err());
    let code = recovery.create_pairing(false, 4000).unwrap();
    let reader = recovery.pair(&code, 4001).unwrap();
    assert_eq!(
        recovery
            .put_blob(&reader.device_id, &blob.id, &blob.bytes)
            .unwrap_err()
            .code(),
        SyncErrorCode::RecoveryReadOnly
    );
    assert_eq!(
        recovery
            .commit(
                &reader.device_id,
                request(&head, &reader.device_id, &key, vec![], false)
            )
            .unwrap_err()
            .code(),
        SyncErrorCode::RecoveryReadOnly
    );
    let restored = recovery.get_blob(&blob.id).unwrap();
    assert_eq!(
        open_block(
            &key,
            &(&head).into(),
            BlockDomain::Content,
            &blob.id,
            &restored
        )
        .unwrap(),
        forbidden
    );
}
