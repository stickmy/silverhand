//! Authenticated event-WS client release telemetry observer.
//!
//! Emits one redacted structured log entry (`target: "client_telemetry"`) per authenticated
//! `/api/ws/events` handshake and asynchronously upserts the account's latest observed version
//! per `(user_id, client_surface, platform)` into persistent storage. Strictly fail-open:
//! missing/malformed headers or storage pressure never affect WebSocket admission.
//!
//! To prevent redundant SQLite writes during network flapping or mobile reconnect storms,
//! identical `(user_id, client_surface, platform)` observations are coalesced in memory for
//! 1 hour; version/metadata changes always flush immediately.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use silverhand_backend_core::foundation::{
    client_telemetry::{
        ClientDeployment, ClientInfo, ClientInfoParseResult, ClientSurface,
        ClientVersionObservation, ClientVersionStore, redacted_account_hash,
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
const WRITE_COALESCE_INTERVAL_MS: i64 = 3_600_000;
const MAX_COALESCE_ENTRIES: usize = 10_000;

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct CoalesceKey {
    user_id: UserId,
    client_surface: ClientSurface,
    platform: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct CoalesceSignature {
    app_version: String,
    build_commit: String,
    arch: String,
    deployment: ClientDeployment,
    desktop_api_epoch: Option<u32>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct CoalesceEntry {
    signature: CoalesceSignature,
    written_at_ms: i64,
}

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
/// coalesced, fail-open upsert into [`ClientVersionStore`] whenever the header is valid.
pub struct ProductionClientTelemetryObserver<S, C = SystemProcessClock> {
    store: S,
    clock: C,
    permits: Arc<Semaphore>,
    recent_writes: Arc<Mutex<HashMap<CoalesceKey, CoalesceEntry>>>,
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
            recent_writes: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn should_skip_write(
        &self,
        key: &CoalesceKey,
        signature: &CoalesceSignature,
        now_ms: i64,
    ) -> bool {
        let Ok(mut guard) = self.recent_writes.lock() else {
            return false;
        };
        if let Some(previous) = guard.get(key)
            && &previous.signature == signature
            && now_ms >= previous.written_at_ms
            && now_ms.saturating_sub(previous.written_at_ms) < WRITE_COALESCE_INTERVAL_MS
        {
            return true;
        }
        if guard.len() >= MAX_COALESCE_ENTRIES && !guard.contains_key(key) {
            guard.retain(|_, entry| {
                now_ms >= entry.written_at_ms
                    && now_ms.saturating_sub(entry.written_at_ms) < WRITE_COALESCE_INTERVAL_MS
            });
            if guard.len() >= MAX_COALESCE_ENTRIES {
                guard.clear();
            }
        }
        guard.insert(
            key.clone(),
            CoalesceEntry {
                signature: signature.clone(),
                written_at_ms: now_ms,
            },
        );
        false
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
        let now_ms = self.clock.now_unix_millis();
        let key = CoalesceKey {
            user_id: viewer.clone(),
            client_surface: info.client_surface,
            platform: info.platform.clone(),
        };
        let signature = CoalesceSignature {
            app_version: info.app_version.clone(),
            build_commit: info.build_commit.clone(),
            arch: info.arch.clone(),
            deployment: info.deployment,
            desktop_api_epoch: info.desktop_api_epoch,
        };
        if self.should_skip_write(&key, &signature, now_ms) {
            return;
        }
        let Ok(permit) = self.permits.clone().try_acquire_owned() else {
            evict_if_matching(&self.recent_writes, &key, &signature, now_ms);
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
        let recent_writes = Arc::clone(&self.recent_writes);
        let observation = build_observation(viewer, info, now_ms);
        tokio::spawn(async move {
            let _permit = permit;
            if let Err(cause) = store.record_client_version(observation).await {
                evict_if_matching(&recent_writes, &key, &signature, now_ms);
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

fn evict_if_matching(
    recent_writes: &Mutex<HashMap<CoalesceKey, CoalesceEntry>>,
    key: &CoalesceKey,
    signature: &CoalesceSignature,
    written_at_ms: i64,
) {
    if let Ok(mut guard) = recent_writes.lock()
        && guard.get(key).is_some_and(|entry| {
            &entry.signature == signature && entry.written_at_ms == written_at_ms
        })
    {
        guard.remove(key);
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
    use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};

    #[derive(Clone, Default)]
    struct RecordingStore {
        rows: Arc<Mutex<Vec<ClientVersionObservation>>>,
        fail_next: Arc<AtomicBool>,
    }

    impl ClientVersionStore for RecordingStore {
        async fn record_client_version(
            &self,
            observation: ClientVersionObservation,
        ) -> Result<(), PersistenceFailure> {
            if self.fail_next.swap(false, Ordering::SeqCst) {
                return Err(PersistenceFailure::from_source(std::io::Error::other(
                    "transient sqlite busy",
                )));
            }
            self.rows.lock().unwrap().push(observation);
            Ok(())
        }
    }

    #[derive(Clone)]
    struct StepClock(Arc<AtomicI64>);

    impl StepClock {
        fn new(initial: i64) -> Self {
            Self(Arc::new(AtomicI64::new(initial)))
        }

        fn set(&self, value: i64) {
            self.0.store(value, Ordering::SeqCst);
        }
    }

    impl ProcessClock for StepClock {
        fn now_unix_millis(&self) -> i64 {
            self.0.load(Ordering::SeqCst)
        }
    }

    fn sample_info(version: &str) -> ClientInfo {
        ClientInfo {
            client_surface: ClientSurface::Desktop,
            deployment: ClientDeployment::RemoteOnly,
            app_version: version.to_owned(),
            build_commit: "a".repeat(40),
            build_dirty: false,
            platform: "darwin".to_owned(),
            arch: "arm64".to_owned(),
            installation_id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301".to_owned(),
            desktop_api_epoch: Some(4),
            minimum_server_api_epoch: Some(4),
        }
    }

    async fn wait_for_len(store: &RecordingStore, expected: usize) {
        for _ in 0..30 {
            if store.rows.lock().unwrap().len() >= expected {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    }

    #[tokio::test]
    async fn coalesces_identical_reconnects_within_one_hour_but_flushes_upgrades_and_retries() {
        let store = RecordingStore::default();
        let clock = StepClock::new(10_000);
        let observer = ProductionClientTelemetryObserver::with_clock(store.clone(), clock.clone());
        let viewer = UserId::parse("user-1").unwrap();

        observer.on_authenticated_connect(&viewer, &ClientInfoParseResult::Missing, true);
        observer.on_authenticated_connect(&viewer, &ClientInfoParseResult::Invalid, true);

        // First valid connect persists.
        observer.on_authenticated_connect(
            &viewer,
            &ClientInfoParseResult::Valid(sample_info("0.4.4")),
            true,
        );
        wait_for_len(&store, 1).await;

        // Repeated reconnects with the same version inside 1 hour skip SQLite writes.
        clock.set(10_000 + 60_000);
        observer.on_authenticated_connect(
            &viewer,
            &ClientInfoParseResult::Valid(sample_info("0.4.4")),
            true,
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        assert_eq!(store.rows.lock().unwrap().len(), 1);

        // A version upgrade flushes immediately even inside the 1-hour window.
        clock.set(10_000 + 120_000);
        observer.on_authenticated_connect(
            &viewer,
            &ClientInfoParseResult::Valid(sample_info("0.5.7")),
            true,
        );
        wait_for_len(&store, 2).await;

        // After 1 hour, the same version flushes again to refresh last_seen_at.
        clock.set(10_000 + 120_000 + WRITE_COALESCE_INTERVAL_MS);
        observer.on_authenticated_connect(
            &viewer,
            &ClientInfoParseResult::Valid(sample_info("0.5.7")),
            true,
        );
        wait_for_len(&store, 3).await;

        // A failed write evicts its cache entry so the next reconnect retries immediately.
        store.fail_next.store(true, Ordering::SeqCst);
        clock.set(10_000 + 120_000 + 2 * WRITE_COALESCE_INTERVAL_MS);
        observer.on_authenticated_connect(
            &viewer,
            &ClientInfoParseResult::Valid(sample_info("0.5.8")),
            true,
        );
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        assert_eq!(store.rows.lock().unwrap().len(), 3);

        clock.set(10_000 + 120_000 + 2 * WRITE_COALESCE_INTERVAL_MS + 1_000);
        observer.on_authenticated_connect(
            &viewer,
            &ClientInfoParseResult::Valid(sample_info("0.5.8")),
            true,
        );
        wait_for_len(&store, 4).await;

        let versions: Vec<String> = store
            .rows
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.app_version.clone())
            .collect();
        assert_eq!(versions, vec!["0.4.4", "0.5.7", "0.5.7", "0.5.8"]);
    }
}
