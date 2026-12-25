use sync_protocol::*;

fn vault() -> VaultContext {
    VaultContext {
        protocol: PROTOCOL,
        vault_id: "1".repeat(32),
        generation: "2".repeat(32),
    }
}

fn context() -> CommitContext {
    CommitContext {
        vault: vault(),
        device_id: "a".repeat(32),
        operation_id: "b".repeat(32),
        base_revision: 0,
        base_hash: GENESIS_HASH.to_string(),
        blob_ids: vec![],
        seal_initial_upload: true,
    }
}

#[test]
fn block_round_trip_rejects_wrong_key_domain_and_bit_flip() {
    let key = VaultKey::generate().unwrap();
    let wrong = VaultKey::generate().unwrap();
    let plaintext = b"# nota sintetica";
    let block = seal_block(&key, &vault(), BlockDomain::Content, plaintext).unwrap();
    assert_eq!(
        open_block(
            &key,
            &vault(),
            BlockDomain::Content,
            &block.id,
            &block.bytes
        )
        .unwrap(),
        plaintext
    );
    assert!(open_block(
        &wrong,
        &vault(),
        BlockDomain::Content,
        &block.id,
        &block.bytes
    )
    .is_err());
    assert!(open_block(
        &key,
        &vault(),
        BlockDomain::Manifest,
        &block.id,
        &block.bytes
    )
    .is_err());
    let mut changed = block.bytes;
    changed[30] ^= 1;
    assert!(open_block(
        &key,
        &vault(),
        BlockDomain::Content,
        &sha256(&changed),
        &changed
    )
    .is_err());
}

#[test]
fn identical_plaintext_has_different_blob_ids() {
    let key = VaultKey::generate().unwrap();
    let first = seal_block(&key, &vault(), BlockDomain::Content, b"text").unwrap();
    let second = seal_block(&key, &vault(), BlockDomain::Content, b"text").unwrap();
    assert_ne!(&first.bytes[1..25], &second.bytes[1..25]);
    assert_ne!(first.id, second.id);
}

#[test]
fn commit_binds_vault_generation_parent_device_references_and_seal() {
    let key = VaultKey::generate().unwrap();
    let ctx = context();
    let body = CommitBody::Inline { changes: vec![] };
    let encoded = seal_commit(&key, &ctx, &body).unwrap();
    assert_eq!(open_commit(&key, &ctx, &encoded).unwrap(), body);

    let mut altered = Vec::new();
    let mut trial = ctx.clone();
    trial.vault.vault_id = "3".repeat(32);
    altered.push(trial);
    let mut trial = ctx.clone();
    trial.vault.generation = "4".repeat(32);
    altered.push(trial);
    let mut trial = ctx.clone();
    trial.base_revision = 1;
    altered.push(trial);
    let mut trial = ctx.clone();
    trial.base_hash = "1".repeat(64);
    altered.push(trial);
    let mut trial = ctx.clone();
    trial.device_id = "c".repeat(32);
    altered.push(trial);
    let mut trial = ctx.clone();
    trial.operation_id = "d".repeat(32);
    altered.push(trial);
    let mut trial = ctx.clone();
    trial.blob_ids = vec!["e".repeat(64)];
    altered.push(trial);
    let mut trial = ctx.clone();
    trial.seal_initial_upload = false;
    altered.push(trial);
    for trial in altered {
        assert!(open_commit(&key, &trial, &encoded).is_err());
        assert_ne!(commit_hash(&ctx, &encoded), commit_hash(&trial, &encoded));
    }
}

#[test]
fn recovery_code_version_checksum_and_roundtrip() {
    let key = VaultKey::generate().unwrap();
    let code = key.recovery_code();
    let recovered = VaultKey::from_recovery_code(&code).unwrap();
    assert_eq!(recovered.recovery_code(), code);
    assert!(VaultKey::from_recovery_code(&code.replace("FN1-", "FN2-")).is_err());
    let mut changed = code.into_bytes();
    changed[4] = if changed[4] == b'A' { b'B' } else { b'A' };
    assert!(VaultKey::from_recovery_code(std::str::from_utf8(&changed).unwrap()).is_err());
}

#[test]
fn wire_roundtrip_camel_case_and_commit_hash_vector() {
    let body = Change::Put {
        object_id: "a".repeat(32),
        kind: ObjectKind::CalendarItem,
        logical_id: "UID".into(),
        path: ".flownotes/calendars/c/t.ics".into(),
        content_hash: GENESIS_HASH.into(),
        size: 0,
        blocks: vec![],
    };
    let json = serde_json::to_value(&body).unwrap();
    assert_eq!(json["op"], "put");
    assert_eq!(json["kind"], "calendarItem");
    assert_eq!(json["objectId"], "a".repeat(32));
    assert_eq!(serde_json::from_value::<Change>(json).unwrap(), body);
    assert_eq!(
        commit_hash(&context(), "fixture"),
        "d2bbd8d38745d0936b02cacb0f23427be9bd2efff82896080490373d6fafa554"
    );
}
