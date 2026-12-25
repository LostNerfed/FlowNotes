use axum::{
    body::Body,
    http::{Request, StatusCode},
    Router,
};
use flownotes_sync::{
    api::router,
    db::{now, ServerDb},
};
use http_body_util::BodyExt;
use sync_protocol::*;
use tower::ServiceExt;

async fn send(
    app: &Router,
    method: &str,
    path: &str,
    credential: Option<&PairResponse>,
    body: Vec<u8>,
) -> axum::response::Response {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header("content-type", "application/json");
    if let Some(device) = credential {
        request = request
            .header("authorization", format!("Bearer {}", device.token))
            .header("x-flownotes-generation", &device.head.generation);
    }
    app.clone()
        .oneshot(request.body(Body::from(body)).unwrap())
        .await
        .unwrap()
}

async fn json<T: serde::de::DeserializeOwned>(response: axum::response::Response) -> T {
    serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap()
}

#[tokio::test]
async fn http_pair_encrypt_commit_fetch_revoke() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("db");
    let mut db = ServerDb::open(&path, 10 * 1024 * 1024).unwrap();
    let code = db.create_pairing(true, now()).unwrap();
    let password = "clave-fixture-cuenta-propia";
    db.set_owner_account("Propietario", password).unwrap();
    let credentials = |username: &str, password: &str| {
        serde_json::to_vec(&LoginRequest {
            username: username.into(),
            password: password.into(),
        })
        .unwrap()
    };
    let app = router(db);
    assert_eq!(
        send(&app, "GET", "/healthz", None, vec![]).await.status(),
        204
    );
    assert_eq!(
        send(&app, "GET", "/v1/head", None, vec![]).await.status(),
        401
    );
    let before: ServerInfo = json(send(&app, "GET", "/v1/info", None, vec![]).await).await;
    assert!(!before.initialized);
    assert!(!before.account_enabled);
    assert_eq!(
        send(
            &app,
            "POST",
            "/v1/login",
            None,
            credentials("propietario", password)
        )
        .await
        .status(),
        401
    );
    let body = serde_json::to_vec(&PairRequest { code }).unwrap();
    let pair = send(&app, "POST", "/v1/pair", None, body.clone()).await;
    assert_eq!(pair.status(), 200);
    assert_eq!(pair.headers()["cache-control"], "no-store");
    let device: PairResponse = json(pair).await;
    assert_eq!(
        send(&app, "POST", "/v1/pair", None, body).await.status(),
        401
    );

    let key = VaultKey::generate().unwrap();
    let context = VaultContext::from(&device.head);
    let content = b"# solo visible en cliente";
    let block = seal_block(&key, &context, BlockDomain::Content, content).unwrap();
    let url = format!("/v1/blobs/{}", block.id);
    assert_eq!(
        send(&app, "PUT", &url, Some(&device), block.bytes.clone())
            .await
            .status(),
        204
    );
    let mut request = PutCommit {
        protocol: 1,
        operation_id: random_id().unwrap(),
        base_revision: 0,
        base_hash: GENESIS_HASH.into(),
        envelope: String::new(),
        blob_ids: vec![block.id.clone()],
        seal_initial_upload: true,
    };
    let ctx = CommitContext::from_request(context, device.device_id.clone(), &request);
    let clear = CommitBody::Inline {
        changes: vec![Change::Put {
            object_id: random_id().unwrap(),
            kind: ObjectKind::Note,
            logical_id: "note-1".into(),
            path: "private.md".into(),
            content_hash: sha256(content),
            size: content.len() as u64,
            blocks: vec![block.id.clone()],
        }],
    };
    request.envelope = seal_commit(&key, &ctx, &clear).unwrap();
    let response = send(
        &app,
        "POST",
        "/v1/commits",
        Some(&device),
        serde_json::to_vec(&request).unwrap(),
    )
    .await;
    assert_eq!(response.status(), 200);
    let ack: CommitAck = json(response).await;
    assert_eq!(ack.hash, commit_hash(&ctx, &request.envelope));
    let head_response = send(&app, "GET", "/v1/head", Some(&device), vec![]).await;
    let etag = head_response.headers()["etag"].clone();
    let head: Head = json(head_response).await;
    assert!(head.initialized);
    assert_eq!(head.revision, 1);
    let conditional = Request::builder()
        .uri("/v1/head")
        .header("authorization", format!("Bearer {}", device.token))
        .header("x-flownotes-generation", &head.generation)
        .header("if-none-match", etag)
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(conditional).await.unwrap().status(),
        StatusCode::NOT_MODIFIED
    );

    let mut cli = ServerDb::open(&path, 10 * 1024 * 1024).unwrap();
    let info: ServerInfo = json(send(&app, "GET", "/v1/info", None, vec![]).await).await;
    assert!(info.account_enabled);
    for (user, secret) in [("otro", password), ("propietario", "clave-incorrecta")] {
        let rejected = send(&app, "POST", "/v1/login", None, credentials(user, secret)).await;
        assert_eq!(rejected.status(), 401);
        let body: ErrorResponse = json(rejected).await;
        assert_eq!(body.code, SyncErrorCode::Unauthorized);
    }
    assert_eq!(
        send(&app, "POST", "/v1/pairings", None, vec![])
            .await
            .status(),
        401
    );
    let response = send(&app, "POST", "/v1/pairings", Some(&device), vec![]).await;
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let new_pairing: PairingCode = json(response).await;
    assert!((895..=900).contains(&(new_pairing.expires_at - now())));
    let redemption = serde_json::to_vec(&PairRequest {
        code: new_pairing.code,
    })
    .unwrap();
    let response = send(&app, "POST", "/v1/pair", None, redemption.clone()).await;
    assert_eq!(response.status(), 200);
    let invited_device: PairResponse = json(response).await;
    assert_eq!(
        send(&app, "POST", "/v1/pair", None, redemption)
            .await
            .status(),
        401
    );
    assert_eq!(
        send(&app, "POST", "/v1/pairings", Some(&invited_device), vec![])
            .await
            .status(),
        401
    );
    let login = send(
        &app,
        "POST",
        "/v1/login",
        None,
        credentials("PROPIETARIO", password),
    )
    .await;
    assert_eq!(login.status(), 200);
    assert_eq!(login.headers()["cache-control"], "no-store");
    let second: PairResponse = json(login).await;
    assert_ne!(device.device_id, second.device_id);
    assert_ne!(device.token, second.token);
    cli.set_owner_account("propietario", "clave-fixture-rotada")
        .unwrap();
    assert_eq!(
        send(
            &app,
            "POST",
            "/v1/login",
            None,
            credentials("propietario", password)
        )
        .await
        .status(),
        401
    );
    let retrieved: Vec<CommitRecord> = json(
        send(
            &app,
            "GET",
            "/v1/commits?after=0&limit=100",
            Some(&second),
            vec![],
        )
        .await,
    )
    .await;
    assert_eq!(retrieved.len(), 1);
    assert_eq!(
        open_commit(&key, &ctx, &retrieved[0].envelope).unwrap(),
        clear
    );
    let ciphertext = send(&app, "GET", &url, Some(&second), vec![])
        .await
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes();
    assert_eq!(
        open_block(
            &key,
            &(&head).into(),
            BlockDomain::Content,
            &block.id,
            &ciphertext
        )
        .unwrap(),
        content
    );
    cli.revoke(&second.device_id, now()).unwrap();
    assert_eq!(
        send(&app, "GET", &url, Some(&second), vec![])
            .await
            .status(),
        401
    );
    assert_eq!(
        send(&app, "PUT", &url, Some(&second), block.bytes)
            .await
            .status(),
        401
    );
    assert_eq!(
        send(&app, "GET", "/v1/head", Some(&device), vec![])
            .await
            .status(),
        200
    );
}

#[tokio::test]
async fn http_honors_sizes_and_rate_limit_without_reflecting_input() {
    let temp = tempfile::tempdir().unwrap();
    let db = ServerDb::open(&temp.path().join("db"), 4096).unwrap();
    let app = router(db);
    let oversized = send(
        &app,
        "POST",
        "/v1/commits",
        None,
        vec![b'x'; MAX_COMMIT_BYTES + 1],
    )
    .await;
    assert_eq!(oversized.status(), 413);
    let malformed = send(
        &app,
        "POST",
        "/v1/pair",
        None,
        b"synthetic_secret_not_returned".to_vec(),
    )
    .await;
    assert_eq!(malformed.status(), 400);
    let bytes = malformed.into_body().collect().await.unwrap().to_bytes();
    assert!(!String::from_utf8_lossy(&bytes).contains("synthetic_secret"));
    for _ in 0..29 {
        assert_eq!(
            send(&app, "POST", "/v1/pair", None, b"{}".to_vec())
                .await
                .status(),
            400
        );
    }
    let limited = send(&app, "POST", "/v1/pair", None, b"{}".to_vec()).await;
    assert_eq!(limited.status(), 429);
    assert_eq!(limited.headers()["retry-after"], "60");
    for _ in 0..10 {
        assert_eq!(
            send(&app, "POST", "/v1/login", None, b"{}".to_vec())
                .await
                .status(),
            400
        );
    }
    let limited = send(&app, "POST", "/v1/login", None, b"{}".to_vec()).await;
    assert_eq!(limited.status(), 429);
    assert_eq!(limited.headers()["retry-after"], "60");
}
