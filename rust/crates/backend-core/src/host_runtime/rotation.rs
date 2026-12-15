//! Replacing a user-managed computer's connect credential.
//!
//! A computer the user brought rotates the CONNECT token the user holds. The user is
//! replacing a secret they believe is compromised or lost, so the previous one dies at
//! the same instant and any live socket is dropped. Neither touches the computer row.

use thiserror::Error;

use super::{
    aftermath::{CustodyEffectFailure, DaemonConnectionControl},
    custody::{
        ConnectToken, CredentialIssueRefusal, CredentialIssueUnitOfWork, CredentialSweep,
        mint_credential,
    },
    environment::{Clock, ClockFailure, EntropyFailure, EntropySource, now_ms},
    lifecycle::{HostLifecycleStatus, lifecycle_status},
    read::OwnedComputer,
};
use crate::{foundation::persistence::PersistenceFailure, host_runtime::computer::ComputerRecord};

/// Why a user-managed connect-token rotation is refused.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Error)]
pub enum ConnectTokenRotationRefusal {
    #[error("host has been revoked")]
    CustodyEnded,
    #[error("connect-token rotation is only supported for user-managed computers")]
    NotUserManaged,
}

/// A fresh connect token for the user, and whether the daemon holding the old one could
/// be kicked off.
#[derive(Debug)]
pub struct RotatedConnectToken {
    pub token: ConnectToken,
    pub at: i64,
    /// Set when dropping the live connection failed. Best-effort by contract: the old
    /// token is already dead, so a daemon still attached is a socket that can no longer
    /// re-authenticate.
    pub daemon_disconnect_failure: Option<CustodyEffectFailure>,
}

/// Why a user-managed rotation produced nothing.
#[derive(Debug, Error)]
pub enum ConnectTokenRotationError {
    #[error(transparent)]
    Refused(#[from] ConnectTokenRotationRefusal),
    #[error("credential issuance refused: {0:?}")]
    CredentialRefused(CredentialIssueRefusal),
    #[error(transparent)]
    Entropy(#[from] EntropyFailure),
    #[error(transparent)]
    Clock(#[from] ClockFailure),
    #[error(transparent)]
    Persistence(#[from] PersistenceFailure),
}

/// Rotate the connect token a user holds for a computer they brought.
#[derive(Clone)]
pub struct RotateConnectToken<W, R, C, D> {
    credentials: W,
    entropy: R,
    clock: C,
    daemons: D,
}

impl<W, R, C, D> RotateConnectToken<W, R, C, D>
where
    W: CredentialIssueUnitOfWork,
    R: EntropySource,
    C: Clock,
    D: DaemonConnectionControl,
{
    pub fn new(credentials: W, entropy: R, clock: C, daemons: D) -> Self {
        Self {
            credentials,
            entropy,
            clock,
            daemons,
        }
    }

    /// Mint, kill the old one at the same instant, then drop whatever connection was
    /// still using it.
    ///
    /// The disconnect runs AFTER the commit and cannot fail the rotation: the token the
    /// attached daemon is holding is already dead, so an unclosed socket is one that can
    /// no longer re-authenticate. Closing it only shortens the interval in which the
    /// daemon keeps trying.
    pub async fn execute(
        &self,
        owned: OwnedComputer,
    ) -> Result<RotatedConnectToken, ConnectTokenRotationError> {
        let (access, record) = owned.into_parts();
        admit_connect_token_rotation(&record)?;
        let at = now_ms(&self.clock)?;
        let computer = access.computer().clone();
        let (credential, token) = mint_credential(&self.entropy, computer.as_str())?.into_parts();

        match self
            .credentials
            .issue_credential(credential, Some(CredentialSweep::immediately(at)))
            .await?
        {
            Ok(()) => {}
            Err(refusal) => return Err(ConnectTokenRotationError::CredentialRefused(refusal)),
        }

        let daemon_disconnect_failure = self.daemons.disconnect(computer).await.err();
        Ok(RotatedConnectToken {
            token,
            at,
            daemon_disconnect_failure,
        })
    }
}

/// May this computer's connect token be rotated?
fn admit_connect_token_rotation(
    record: &ComputerRecord,
) -> Result<(), ConnectTokenRotationRefusal> {
    if lifecycle_status(&record.lifecycle()) == HostLifecycleStatus::Revoked {
        return Err(ConnectTokenRotationRefusal::CustodyEnded);
    }
    if !record.is_user_managed() {
        return Err(ConnectTokenRotationRefusal::NotUserManaged);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{
        convert::Infallible,
        sync::{Arc, Mutex},
    };

    use sha2::{Digest, Sha256};

    use super::*;
    use crate::{
        foundation::identity::{HostId, UserId},
        host_runtime::{
            computer::{HostKind, ProvisioningSource},
            custody::NewLongLivedCredential,
            environment::base64url,
            read::find_owned_computer,
        },
    };

    const NOW: i64 = 1_700_000_000_123;

    #[derive(Debug, Error)]
    #[error("the clock is broken")]
    struct BrokenClock;

    #[derive(Clone, Copy, Debug, Default)]
    struct FixedClock;

    impl Clock for FixedClock {
        type Error = BrokenClock;
        fn unix_time_ms(&self) -> Result<i64, Self::Error> {
            Ok(NOW)
        }
    }

    #[derive(Clone, Debug, Default)]
    struct CountingEntropy {
        next: Arc<Mutex<u8>>,
    }

    impl EntropySource for CountingEntropy {
        type Error = Infallible;
        fn fill(&self, destination: &mut [u8]) -> Result<(), Self::Error> {
            let mut next = self.next.lock().expect("the counter is not poisoned");
            for slot in destination.iter_mut() {
                *slot = *next;
                *next = next.wrapping_add(1);
            }
            Ok(())
        }
    }

    #[derive(Debug, Default)]
    struct Log {
        issued: Vec<(String, String, Option<CredentialSweep>)>,
        disconnects: Vec<String>,
    }

    #[derive(Clone)]
    struct World {
        refusal: Option<CredentialIssueRefusal>,
        disconnect_fails: bool,
        log: Arc<Mutex<Log>>,
    }

    impl World {
        fn new() -> Self {
            Self {
                refusal: None,
                disconnect_fails: false,
                log: Arc::new(Mutex::new(Log::default())),
            }
        }

        fn connect_rotation(&self) -> RotateConnectToken<Self, CountingEntropy, FixedClock, Self> {
            RotateConnectToken::new(
                self.clone(),
                CountingEntropy::default(),
                FixedClock,
                self.clone(),
            )
        }

        fn log(&self) -> std::sync::MutexGuard<'_, Log> {
            self.log.lock().expect("the log is not poisoned")
        }
    }

    impl CredentialIssueUnitOfWork for World {
        async fn issue_credential(
            &self,
            credential: NewLongLivedCredential,
            sweep: Option<CredentialSweep>,
        ) -> Result<Result<(), CredentialIssueRefusal>, PersistenceFailure> {
            if let Some(refusal) = self.refusal {
                return Ok(Err(refusal));
            }
            self.log().issued.push((
                credential.host_id().to_owned(),
                credential.token_hash().to_owned(),
                sweep,
            ));
            Ok(Ok(()))
        }
    }

    impl DaemonConnectionControl for World {
        async fn disconnect(&self, computer: HostId) -> Result<(), CustodyEffectFailure> {
            self.log().disconnects.push(computer.as_str().to_owned());
            if self.disconnect_fails {
                return Err(CustodyEffectFailure::from_source(std::io::Error::other(
                    "socket stuck",
                )));
            }
            Ok(())
        }
    }

    fn hash(token: &str) -> String {
        base64url(&Sha256::digest(token.as_bytes()))
    }

    fn app_managed(revoked_at: Option<i64>) -> ComputerRecord {
        ComputerRecord {
            id: HostId::parse("h1").expect("host id"),
            name: "local".to_owned(),
            kind: HostKind::Local,
            created_at: 1,
            owner: Some(UserId::parse("u1").expect("user id")),
            installation_id: Some("i1".to_owned()),
            last_seen_at: Some(1),
            activated_at: Some(1),
            finalized_at: Some(1),
            revoked_at,
            provisioning_source: ProvisioningSource::AppInstall,
            display_label: None,
        }
    }

    fn user_managed(revoked_at: Option<i64>) -> ComputerRecord {
        ComputerRecord {
            kind: HostKind::Remote,
            provisioning_source: ProvisioningSource::UserInvite,
            ..app_managed(revoked_at)
        }
    }

    fn owned(record: ComputerRecord) -> OwnedComputer {
        let owner = record.owner.clone().expect("owned");
        find_owned_computer(&owner, Some(record)).expect("owner admitted")
    }

    #[tokio::test]
    async fn the_connect_token_door_is_the_user_managed_computers() {
        let world = World::new();
        let error = world
            .connect_rotation()
            .execute(owned(app_managed(None)))
            .await
            .expect_err("an app-managed computer does not rotate a connect token");

        assert!(matches!(
            error,
            ConnectTokenRotationError::Refused(ConnectTokenRotationRefusal::NotUserManaged)
        ));
        let log = world.log();
        assert!(log.issued.is_empty());
        assert!(log.disconnects.is_empty());
    }

    #[tokio::test]
    async fn a_revoked_user_managed_computer_is_answered_as_revoked() {
        let world = World::new();
        let error = world
            .connect_rotation()
            .execute(owned(user_managed(Some(NOW - 1))))
            .await
            .expect_err("a revoked computer rotates nothing");

        assert!(matches!(
            error,
            ConnectTokenRotationError::Refused(ConnectTokenRotationRefusal::CustodyEnded)
        ));
        assert!(world.log().issued.is_empty());
    }

    #[tokio::test]
    async fn a_rotated_connect_token_kills_the_old_one_at_once_and_drops_the_socket() {
        let world = World::new();
        let rotated = world
            .connect_rotation()
            .execute(owned(user_managed(None)))
            .await
            .expect("the connect token rotates");

        assert_eq!(rotated.at, NOW);
        assert!(rotated.daemon_disconnect_failure.is_none());

        let issued = world.log().issued.clone();
        let [(computer, token_hash, sweep)] = issued.as_slice() else {
            panic!("exactly one credential is written");
        };
        assert_eq!(computer, "h1");
        let sweep = sweep.expect("the previous token dies");
        assert_eq!(sweep.consumed_at(), NOW);
        assert_eq!(sweep.revoked_at(), NOW);
        assert_eq!(&hash(&rotated.token.reveal_once()), token_hash);
        assert_eq!(world.log().disconnects, vec!["h1".to_owned()]);
    }

    #[tokio::test]
    async fn a_socket_that_will_not_close_is_reported_and_the_rotation_stands() {
        let mut world = World::new();
        world.disconnect_fails = true;

        let rotated = world
            .connect_rotation()
            .execute(owned(user_managed(None)))
            .await
            .expect("the commit already happened");

        assert!(rotated.daemon_disconnect_failure.is_some());
        assert_eq!(world.log().issued.len(), 1);
    }
}
