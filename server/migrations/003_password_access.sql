CREATE TABLE password_setup (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    setup BLOB NOT NULL
);
CREATE TABLE password_account (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    username TEXT NOT NULL,
    registration BLOB NOT NULL,
    encrypted_key TEXT NOT NULL,
    version TEXT NOT NULL
);
PRAGMA user_version = 3;
