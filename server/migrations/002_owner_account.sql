CREATE TABLE IF NOT EXISTS owner_account (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    username TEXT NOT NULL,
    password_hash TEXT NOT NULL
);
PRAGMA user_version = 2;
