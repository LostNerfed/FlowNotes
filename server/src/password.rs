use super::{
    head, issue_device, normalized_username, recovery_only, require_owner_device, ServerDb,
};
use crate::{reject, Result, ServerError};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use sync_protocol::{
    password::{
        self, CredentialFinalization, CredentialRequest, OsRng, PasswordDevice, PasswordStart,
        PasswordSuite, RegistrationFinish, RegistrationRequest, RegistrationUpload, ServerLogin,
        ServerLoginParameters, ServerRegistration, ServerSetup,
    },
    random_id, SyncErrorCode,
};

pub(crate) struct PendingPasswordLogin {
    exchange: ServerLogin<PasswordSuite>,
    version: Option<String>,
}

fn invalid<T>(_: T) -> ServerError {
    ServerError::Rejected(SyncErrorCode::InvalidRequest)
}

fn unauthorized<T>(_: T) -> ServerError {
    ServerError::Rejected(SyncErrorCode::Unauthorized)
}

impl ServerDb {
    pub(crate) fn start_password_registration(
        &mut self,
        device: &str,
        request: PasswordStart,
    ) -> Result<String> {
        let username = normalized_username(&request.username).ok_or_else(|| invalid(()))?;
        let bytes = password::decode(&request.message).map_err(invalid)?;
        let message = RegistrationRequest::<PasswordSuite>::deserialize(&bytes).map_err(invalid)?;
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        require_owner_device(&tx, device)?;
        let stored: Option<Vec<u8>> = tx
            .query_row(
                "SELECT setup FROM password_setup WHERE singleton=1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        let setup = match stored {
            Some(stored) => ServerSetup::<PasswordSuite>::deserialize(&stored).map_err(invalid)?,
            None => {
                let setup = ServerSetup::<PasswordSuite>::new(&mut OsRng);
                tx.execute(
                    "INSERT INTO password_setup VALUES(1,?1)",
                    [setup.serialize().as_slice()],
                )?;
                setup
            }
        };
        let response =
            ServerRegistration::start(&setup, message, username.as_bytes()).map_err(invalid)?;
        tx.commit()?;
        Ok(password::encode(&response.message.serialize()))
    }

    pub(crate) fn finish_password_registration(
        &mut self,
        device: &str,
        request: RegistrationFinish,
    ) -> Result<()> {
        let username = normalized_username(&request.username).ok_or_else(|| invalid(()))?;
        let bytes = password::decode(&request.message).map_err(invalid)?;
        let upload = RegistrationUpload::<PasswordSuite>::deserialize(&bytes).map_err(invalid)?;
        let envelope = password::decode(&request.encrypted_key).map_err(invalid)?;
        if envelope.len() != 73 || envelope[0] != 1 {
            return reject(SyncErrorCode::InvalidRequest);
        }
        let registration = ServerRegistration::finish(upload).serialize();
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        require_owner_device(&tx, device)?;
        let setup: bool =
            tx.query_row("SELECT EXISTS(SELECT 1 FROM password_setup)", [], |row| {
                row.get(0)
            })?;
        if !setup {
            return reject(SyncErrorCode::InvalidRequest);
        }
        tx.execute(
            "INSERT INTO password_account VALUES(1,?1,?2,?3,?4)
             ON CONFLICT(singleton) DO UPDATE SET username=excluded.username,
             registration=excluded.registration,encrypted_key=excluded.encrypted_key,version=excluded.version",
            params![username, registration.as_slice(), request.encrypted_key, random_id()?],
        )?;
        tx.execute("DELETE FROM owner_account", [])?;
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn start_password_login(
        &self,
        request: PasswordStart,
    ) -> Result<(PendingPasswordLogin, String)> {
        if !self.head()?.initialized || recovery_only(&self.connection)? {
            return reject(SyncErrorCode::Unauthorized);
        }
        let username = normalized_username(&request.username).ok_or_else(|| unauthorized(()))?;
        let setup: Vec<u8> = self
            .connection
            .query_row(
                "SELECT setup FROM password_setup WHERE singleton=1",
                [],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| unauthorized(()))?;
        let setup = ServerSetup::<PasswordSuite>::deserialize(&setup).map_err(unauthorized)?;
        let account: Option<(Vec<u8>, String)> = self.connection.query_row(
            "SELECT registration,version FROM password_account WHERE singleton=1 AND username=?1",
            [&username], |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional()?;
        let (record, version) = match account {
            Some((record, version)) => (
                Some(
                    ServerRegistration::<PasswordSuite>::deserialize(&record)
                        .map_err(unauthorized)?,
                ),
                Some(version),
            ),
            None => (None, None),
        };
        let bytes = password::decode(&request.message).map_err(unauthorized)?;
        let message =
            CredentialRequest::<PasswordSuite>::deserialize(&bytes).map_err(unauthorized)?;
        let started = ServerLogin::start(
            &mut OsRng,
            &setup,
            record,
            message,
            username.as_bytes(),
            ServerLoginParameters::default(),
        )
        .map_err(unauthorized)?;
        Ok((
            PendingPasswordLogin {
                exchange: started.state,
                version,
            },
            password::encode(&started.message.serialize()),
        ))
    }

    pub(crate) fn finish_password_login(
        &mut self,
        pending: PendingPasswordLogin,
        message: &str,
        time: i64,
    ) -> Result<PasswordDevice> {
        let bytes = password::decode(message).map_err(unauthorized)?;
        let finalization =
            CredentialFinalization::<PasswordSuite>::deserialize(&bytes).map_err(unauthorized)?;
        pending
            .exchange
            .finish(finalization, ServerLoginParameters::default())
            .map_err(unauthorized)?;
        let version = pending.version.ok_or_else(|| unauthorized(()))?;
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let head = head(&tx)?;
        if !head.initialized || recovery_only(&tx)? {
            return reject(SyncErrorCode::Unauthorized);
        }
        let encrypted_key = tx
            .query_row(
                "SELECT encrypted_key FROM password_account WHERE singleton=1 AND version=?1",
                [version],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| unauthorized(()))?;
        let device = issue_device(&tx, head, time)?;
        tx.commit()?;
        Ok(PasswordDevice {
            device,
            encrypted_key,
        })
    }
}
