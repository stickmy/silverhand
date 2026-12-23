//! Authenticated event-WS client release telemetry observer.
//!
//! Emits one redacted structured log entry (`target: "client_telemetry"`) per authenticated
//! `/api/ws/events` handshake and asynchronously upserts the account's latest observed version
//! per `(user_id, client_surface, platform)` into persistent storage. Strictly fail-open:
//! missing/malformed headers or storage pressure never affect WebSocket admission.

use std::sync::Arc;

use silverhand_backend_core::foundation::{
    client_telemetry::{
        ClientInfo, ClientInfoParseResult, ClientVersionObservation, ClientVersionStore,
        redacted_account_hash,
    },
    identity::UserId,
};
use tokio::sync::Semaphore;

use crate::foundation::{
    clock::{ProcessClock, SystemProcessClock},
    error::describe,
    safe_log_field::safe_display,
};

const MAX_IN_FLIGHT_WRITES: usize = 16;

/// Transport hook invoked once per authenticated event-WS handshake.
pub trait ClientTelemetryObserver: Send + Sync {
    fn on_authenticated_connect(
        &self,
        viewer: &UserId,
        parsed: &ClientInfoParseResult,
        admitted: bool,
    );
}

/// Production telemetry observer: emits a redacted JSONL log line and schedules a bounded,
/// fail-open upsert into [`ClientVersionStore`] whenever the header is valid.
pub struct ProductionClientTelemetryObserver<S, C = SystemProcessClock> {
    store: S,
    clock: C,
    permits: Arc<Semaphore>,
}

impl<S: ClientVersionStore> ProductionClientTelemetryObserver<S, SystemProcessClock> {
    pub fn production(store: S) -> Self {
        Self::with_clock(store, SystemProcessClock)
    }
}

impl<S: ClientVersionStore, C: ProcessClock + Send + Sync + 'static>
    ProductionClientTelemetryObserver<S, C>
{
    pub fn with_clock(store: S, clock: C) -> Self {
        Self {
            store,
            clock,
            permits: Arc::new(Semaphore::new(MAX_IN_FLIGHT_WRITES)),
        }
    }
}

impl<S: ClientVersionStore, C: ProcessClock + Send + Sync + 'static> ClientTelemetryObserver
    for ProductionClientTelemetryObserver<S, C>
{
    fn on_authenticated_connect(
        &self,
        viewer: &UserId,
        parsed: &ClientInfoParseResult,
        admitted: bool,
    ) {
        let account_hash = redacted_account_hash(viewer);
        emit_connect_log(&account_hash, parsed, admitted);

        let ClientInfoParseResult::Valid(info) = parsed else {
            return;
        };
        let Ok(permit) = self.permits.clone().try_acquire_owned() else {
            tracing::warn!(
                target: "client_telemetry",
                action = "client_version_persist_dropped",
                account_hash = account_hash.as_str(),
                client_surface = info.client_surface.as_str(),
                platform = info.platform.as_str(),
                app_version = info.app_version.as_str(),
                "client version persistence queue saturated; skipping snapshot update"
            );
            return;
        };
        let store = self.store.clone();
        let observation = build_observation(viewer, info, self.clock.now_unix_millis());
        tokio::spawn(async move {
            let _permit = permit;
            if let Err(cause) = store.record_client_version(observation).await {
                tracing::warn!(
                    target: "client_telemetry",
                    action = "client_version_persist_failed",
                    account_hash = account_hash.as_str(),
                    error_chain = safe_display(&describe(&cause)),
                    "failed to persist authenticated client version"
                );
            }
        });
    }
}

fn build_observation(
    viewer: &UserId,
    info: &ClientInfo,
    seen_at_ms: i64,
) -> ClientVersionObservation {
    ClientVersionObservation {
        user_id: viewer.clone(),
        client_surface: info.client_surface,
        platform: info.platform.clone(),
        arch: info.arch.clone(),
        deployment: info.deployment,
        app_version: info.app_version.clone(),
        build_commit: info.build_commit.clone(),
        desktop_api_epoch: info.desktop_api_epoch,
        seen_at_ms,
    }
}

fn emit_connect_log(account_hash: &str, parsed: &ClientInfoParseResult, admitted: bool) {
    match parsed {
        ClientInfoParseResult::Valid(info) => {
            tracing::info!(
                target: "client_telemetry",
                action = "client_connected",
                account_hash = account_hash,
                client_info_status = "valid",
                admitted = admitted,
                client_surface = info.client_surface.as_str(),
                deployment = info.deployment.as_str(),
                app_version = info.app_version.as_str(),
                build_commit = info.build_commit.as_str(),
                build_dirty = info.build_dirty,
                platform = info.platform.as_str(),
                arch = info.arch.as_str(),
                desktop_api_epoch = info.desktop_api_epoch,
                "authenticated client connected"
            );
        }
        ClientInfoParseResult::Missing | ClientInfoParseResult::Invalid => {
            tracing::info!(
                target: "client_telemetry",
                action = "client_connected",
                account_hash = account_hash,
                client_info_status = parsed.status(),
                admitted = admitted,
                "authenticated client connected"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use silverhand_backend_core::foundation::{
        client_telemetry::{ClientDeployment, ClientSurface},
        persistence::PersistenceFailure,
    };
    use std::sync::Mutex;

    #[derive(Clone, Default)]
    struct RecordingStore {
        rows: Arc<Mutex<Vec<ClientVersionObservation>>>,
    }

    impl ClientVersionStore for RecordingStore {
        async fn record_client_version(
            &self,
            observation: ClientVersionObservation,
        ) -> Result<(), PersistenceFailure> {
            self.rows.lock().unwrap().push(observation);
            Ok(())
        }
    }

    #[derive(Clone)]
    struct FixedClock(i64);

    impl ProcessClock for FixedClock {
        fn now_unix_millis(&self) -> i64 {
            self.0
        }
    }

    #[tokio::test]
    async fn persists_valid_observation_and_skips_missing_or_invalid() {
        let store = RecordingStore::default();
        let observer = ProductionClientTelemetryObserver::with_clock(store.clone(), FixedClock(42));
        let viewer = UserId::parse("user-1").unwrap();

        observer.on_authenticated_connect(&viewer, &ClientInfoParseResult::Missing, true);
        observer.on_authenticated_connect(&viewer, &ClientInfoParseResult::Invalid, true);
        observer.on_authenticated_connect(
            &viewer,
            &ClientInfoParseResult::Valid(ClientInfo {
                client_surface: ClientSurface::Desktop,
                deployment: ClientDeployment::RemoteOnly,
                app_version: "0.5.7".to_owned(),
                build_commit: "a".repeat(40),
                build_dirty: false,
                platform: "darwin".to_owned(),
                arch: "arm64".to_owned(),
                installation_id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301".to_owned(),
                desktop_api_epoch: Some(4),
                minimum_server_api_epoch: Some(4),
            }),
            true,
        );

        tokio::task::yield_now().await;
        for _ in 0..20 {
            if !store.rows.lock().unwrap().is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        let recorded = store.rows.lock().unwrap().clone();
        assert_eq!(recorded.len(), 1);
        assert_eq!(recorded[0].user_id, viewer);
        assert_eq!(recorded[0].app_version, "0.5.7");
        assert_eq!(recorded[0].platform, "darwin");
        assert_eq!(recorded[0].seen_at_ms, 42);
    }
}
