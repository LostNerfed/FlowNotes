use flownotes_sync::{
    api,
    config::{Config, DB_FILENAME},
    db::{now, verify_backup, ServerDb},
    reject, Result, ServerError,
};
use std::{
    env, fs,
    io::{Read, Write},
    net::{TcpStream, ToSocketAddrs},
    path::{Path, PathBuf},
    time::Duration,
};
use sync_protocol::SyncErrorCode;

use zeroize::Zeroizing;

fn invalid<T>() -> Result<T> {
    reject(SyncErrorCode::InvalidRequest)
}

fn flag(result: &mut Vec<String>, key: &str) -> Result<Option<String>> {
    if let Some(index) = result.iter().position(|a| a == key) {
        if index + 1 >= result.len() {
            return invalid();
        }
        result.remove(index);
        Ok(Some(result.remove(index)))
    } else {
        Ok(None)
    }
}

fn read_config(args: &mut Vec<String>) -> Result<Config> {
    let mut config = Config::default();
    if let Some(path) = flag(args, "--data-dir")? {
        config.data_dir = PathBuf::from(path);
    }
    if let Some(listen) = flag(args, "--listen")? {
        config.listen = listen;
    }
    if let Some(quota) = flag(args, "--quota-bytes")? {
        config.quota_bytes = quota
            .parse::<u64>()
            .map_err(|_| ServerError::Rejected(SyncErrorCode::InvalidRequest))?;
    }
    Ok(config)
}

fn healthcheck(config: &Config) -> Result<()> {
    let address = config.listen.replace("0.0.0.0", "127.0.0.1");
    let destination = address
        .to_socket_addrs()?
        .next()
        .ok_or(ServerError::Rejected(SyncErrorCode::Unavailable))?;
    let mut stream = TcpStream::connect_timeout(&destination, Duration::from_secs(2))?;
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    stream.write_all(b"GET /healthz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")?;
    let mut response = String::new();
    stream.take(4096).read_to_string(&mut response)?;
    if !response.starts_with("HTTP/1.1 204") {
        return reject(SyncErrorCode::Unavailable);
    }
    Ok(())
}

fn restore(config: &Config, source: &Path) -> Result<()> {
    // Recovery always uses a separate empty volume. Never overwrite a running or prior server.
    verify_backup(source)?;
    if config.db_path().exists() {
        return invalid();
    }
    fs::create_dir_all(&config.data_dir)?;
    let temporary = config.data_dir.join(format!("{}.restore", DB_FILENAME));
    let mut source_file = fs::File::open(source)?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut target = options.open(&temporary)?;
    let result = (|| {
        std::io::copy(&mut source_file, &mut target)?;
        target.sync_all()?;
        drop(target);
        let mut db = ServerDb::open(&temporary, config.quota_bytes)?;
        db.mark_recovery_only()?;
        drop(db);
        verify_backup(&temporary)?;
        // hard_link is atomic and refuses to replace a newly created destination.
        fs::hard_link(&temporary, config.db_path())?;
        fs::remove_file(&temporary)?;
        fs::File::open(&config.data_dir)?.sync_all()?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn admin(config: Config, args: &[String]) -> Result<()> {
    match args {
        [command, source, path, mode]
            if command == "restore" && source == "--source" && mode == "--recovery-only" =>
        {
            restore(&config, Path::new(path))?;
            println!("Recovery-only database restored");
        }
        [command, path] if command == "verify-backup" => {
            let head = verify_backup(Path::new(path))?;
            println!("Verified revision {}", head.revision);
        }
        _ => {
            let mut db = ServerDb::open(&config.db_path(), config.quota_bytes)?;
            match args {
                [command] if command == "pair" => println!("{}", db.create_pairing(false, now())?),
                [command, initial] if command == "pair" && initial == "--initial" => {
                    println!("{}", db.create_pairing(true, now())?)
                }
                [command, action, username] if command == "account" && action == "set" => {
                    let password =
                        Zeroizing::new(rpassword::prompt_password("Contraseña de la cuenta: ")?);
                    let confirmation =
                        Zeroizing::new(rpassword::prompt_password("Repite la contraseña: ")?);
                    if password.as_str() != confirmation.as_str() {
                        eprintln!("Las contraseñas no coinciden.");
                        return invalid();
                    }
                    db.set_owner_account(username, &password)?;
                    println!("Cuenta de FlowNotes guardada.");
                }
                [command] if command == "devices" => {
                    println!("{}", serde_json::to_string_pretty(&db.devices()?)?);
                }
                [command, id] if command == "revoke" => db.revoke(id, now())?,
                [command, option, path] if command == "backup" && option == "--output" => {
                    db.backup(Path::new(path))?;
                    println!("Backup verified");
                }
                [command] if command == "prune-orphans" => {
                    println!("{}", db.remove_orphans(now())?)
                }
                _ => return invalid(),
            }
        }
    }
    Ok(())
}

async fn run() -> Result<()> {
    let mut args = env::args().skip(1).collect::<Vec<_>>();
    let config = read_config(&mut args)?;
    match args.as_slice() {
        [command] if command == "serve" => {
            let db = ServerDb::open(&config.db_path(), config.quota_bytes)?;
            let listener = tokio::net::TcpListener::bind(&config.listen).await?;
            println!("FlowNotes Sync listening");
            axum::serve(listener, api::router(db))
                .with_graceful_shutdown(async {
                    let _ = tokio::signal::ctrl_c().await;
                })
                .await?;
            Ok(())
        }
        [command] if command == "healthcheck" => healthcheck(&config),
        [command, rest @ ..] if command == "admin" => admin(config, rest),
        [command] if command == "--help" || command == "-h" => {
            println!("flownotes-sync [--data-dir PATH] [--listen HOST:PORT] serve|healthcheck|admin\nadmin commands: pair [--initial], account set USERNAME, devices, revoke ID, backup --output PATH, verify-backup PATH, restore --source PATH --recovery-only, prune-orphans");
            Ok(())
        }
        _ => invalid(),
    }
}

#[tokio::main]
async fn main() {
    if let Err(err) = run().await {
        eprintln!("FlowNotes Sync: {}", err);
        std::process::exit(1);
    }
}
