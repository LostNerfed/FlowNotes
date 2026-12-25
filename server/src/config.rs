use std::path::PathBuf;

pub const DEFAULT_QUOTA: u64 = 10 * 1024 * 1024 * 1024;
pub const DB_FILENAME: &str = "sync.sqlite3";

#[derive(Clone)]
pub struct Config {
    pub data_dir: PathBuf,
    pub listen: String,
    pub quota_bytes: u64,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            data_dir: std::env::var_os("FLOWNOTES_DATA_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("./data")),
            listen: std::env::var("FLOWNOTES_LISTEN").unwrap_or_else(|_| "127.0.0.1:8080".into()),
            quota_bytes: std::env::var("FLOWNOTES_QUOTA_BYTES")
                .ok()
                .and_then(|value| value.parse::<u64>().ok())
                .filter(|n| *n <= i64::MAX as u64)
                .unwrap_or(DEFAULT_QUOTA),
        }
    }
}
impl Config {
    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join(DB_FILENAME)
    }
}
