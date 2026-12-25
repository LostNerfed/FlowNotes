CREATE TABLE IF NOT EXISTS instance (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    instance_id TEXT NOT NULL,
    vault_id TEXT NOT NULL,
    generation TEXT NOT NULL,
    head_revision INTEGER NOT NULL DEFAULT 0 CHECK(head_revision >= 0),
    head_hash TEXT NOT NULL,
    initialized INTEGER NOT NULL DEFAULT 0 CHECK(initialized IN (0, 1)),
    recovery_only INTEGER NOT NULL DEFAULT 0 CHECK(recovery_only IN (0, 1)),
    protocol_version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
    device_id TEXT PRIMARY KEY,
    token_digest TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    revoked_at INTEGER
);

CREATE TABLE IF NOT EXISTS pairings (
    token_digest TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL,
    used_at INTEGER,
    initial INTEGER NOT NULL CHECK(initial IN (0, 1))
);

CREATE TABLE IF NOT EXISTS blobs (
    blob_id TEXT PRIMARY KEY,
    size INTEGER NOT NULL CHECK(size >= 41),
    bytes BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    uploaded_by TEXT NOT NULL REFERENCES devices(device_id),
    CHECK(size = length(bytes))
);

CREATE TABLE IF NOT EXISTS commits (
    revision INTEGER PRIMARY KEY,
    parent_revision INTEGER NOT NULL,
    parent_hash TEXT NOT NULL,
    operation_id TEXT NOT NULL UNIQUE,
    device_id TEXT NOT NULL REFERENCES devices(device_id),
    envelope TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    commit_hash TEXT NOT NULL,
    seal_initial_upload INTEGER NOT NULL CHECK(seal_initial_upload IN (0,1)),
    received_at INTEGER NOT NULL,
    encoded_size INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS commit_blobs (
    revision INTEGER NOT NULL REFERENCES commits(revision) ON DELETE RESTRICT,
    blob_id TEXT NOT NULL REFERENCES blobs(blob_id) ON DELETE RESTRICT,
    PRIMARY KEY (revision, blob_id)
);
CREATE INDEX IF NOT EXISTS commit_blobs_blob_id ON commit_blobs(blob_id);
CREATE INDEX IF NOT EXISTS blobs_uploaded_by ON blobs(uploaded_by);
PRAGMA user_version = 1;
