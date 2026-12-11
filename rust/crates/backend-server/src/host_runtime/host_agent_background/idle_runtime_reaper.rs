//! Process-owned idle runtime reaper: periodically hard-stops live-idle
//! runtimes past the idle TTL with no undelivered work, so the next delivery
//! wakes them via the existing resume path.

use std::{future::Future, sync::Mutex, time::Duration};

use silverhand_backend_core::{
    conversation_messaging::runtime_delivery::{RuntimeDispatchReadPort, RuntimeInboxCustodyPort},
    host_runtime::{
        custody::HostCredentialLookup, runtime_credential::RuntimeCustodyPort,
        runtime_event::DaemonEventDurablePort,
    },
};
use tokio::{sync::watch, task::JoinHandle};

use crate::{
    application_orchestration::daemon_delivery::{DaemonDeliveryRuntime, ReapIdleRuntimesResult},
    foundation::clock::ProcessClock,
};

/// Default idle duration before a live-idle runtime with no undelivered work
/// is reclaimed (matches `#task:927/928`).
pub const IDLE_REAP_TTL: Duration = Duration::from_secs(30 * 60);

/// Default cadence between idle-reap sweeps.
pub const IDLE_REAP_SWEEP_INTERVAL: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct IdleRuntimeReaperConfig {
    pub ttl: Duration,
    pub sweep_interval: Duration,
}

impl IdleRuntimeReaperConfig {
    pub const fn production() -> Self {
        Self {
            ttl: IDLE_REAP_TTL,
            sweep_interval: IDLE_REAP_SWEEP_INTERVAL,
        }
    }
}

pub trait IdleRuntimeReapPort: Clone + Send + Sync + 'static {
    fn reap_idle_runtimes(
        &self,
        now_ms: i64,
        ttl_ms: i64,
    ) -> impl Future<Output = ReapIdleRuntimesResult> + Send;
}

impl<C, D, H> IdleRuntimeReapPort for DaemonDeliveryRuntime<C, D, H>
where
    C: RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    fn reap_idle_runtimes(
        &self,
        now_ms: i64,
        ttl_ms: i64,
    ) -> impl Future<Output = ReapIdleRuntimesResult> + Send {
        DaemonDeliveryRuntime::reap_idle_runtimes(self, now_ms, ttl_ms)
    }
}

pub struct IdleRuntimeReaper {
    stop: watch::Sender<bool>,
    task: Mutex<Option<JoinHandle<()>>>,
}

impl IdleRuntimeReaper {
    pub fn start<R, C>(runtime: R, clock: C, config: IdleRuntimeReaperConfig) -> Self
    where
        R: IdleRuntimeReapPort,
        C: ProcessClock,
    {
        let (stop, mut stopped) = watch::channel(false);
        let sweep_interval = config.sweep_interval;
        let ttl = config.ttl;
        let task = if sweep_interval.is_zero() || ttl.is_zero() {
            None
        } else {
            Some(tokio::spawn(async move {
                loop {
                    tokio::select! {
                        biased;
                        _ = stopped.changed() => break,
                        _ = tokio::time::sleep(sweep_interval) => {}
                    }
                    if *stopped.borrow() {
                        break;
                    }
                    let _ = sweep_once(&runtime, &clock, ttl).await;
                }
            }))
        };
        Self {
            stop,
            task: Mutex::new(task),
        }
    }

    /// Stop scheduling further sweeps and await any in-flight sweep to finish.
    /// Idempotent so every shutdown path can call it ahead of daemon transport
    /// teardown.
    pub async fn close(&self) {
        let _ = self.stop.send(true);
        let task = self.task.lock().expect("idle reaper task lock").take();
        if let Some(task) = task {
            let _ = task.await;
        }
    }
}

impl Drop for IdleRuntimeReaper {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
        if let Some(task) = self.task.get_mut().expect("idle reaper task lock").take() {
            task.abort();
        }
    }
}

pub async fn sweep_once<R, C>(runtime: &R, clock: &C, ttl: Duration) -> ReapIdleRuntimesResult
where
    R: IdleRuntimeReapPort,
    C: ProcessClock,
{
    let ttl_ms = i64::try_from(ttl.as_millis()).unwrap_or(i64::MAX);
    if ttl_ms <= 0 {
        return ReapIdleRuntimesResult::default();
    }
    let result = runtime
        .reap_idle_runtimes(clock.now_unix_millis(), ttl_ms)
        .await;
    if result.reaped > 0 || result.failed > 0 {
        tracing::info!(
            target: "idle_runtime_reaper",
            considered = result.considered,
            eligible = result.eligible,
            reaped = result.reaped,
            skipped = result.skipped,
            failed = result.failed,
            "idle runtime reaper sweep completed"
        );
    }
    result
}

#[cfg(test)]
mod tests {
    use std::sync::{
        Arc,
        atomic::{AtomicI64, AtomicUsize, Ordering},
    };
    use tokio::sync::Notify;

    use super::*;

    #[derive(Clone)]
    struct FixedClock(Arc<AtomicI64>);

    impl FixedClock {
        fn new(ms: i64) -> Self {
            Self(Arc::new(AtomicI64::new(ms)))
        }
    }

    impl ProcessClock for FixedClock {
        fn now_unix_millis(&self) -> i64 {
            self.0.load(Ordering::SeqCst)
        }
    }

    #[derive(Clone)]
    struct RecordingReapPort {
        calls: Arc<AtomicUsize>,
        in_flight: Arc<AtomicUsize>,
        max_concurrent: Arc<AtomicUsize>,
        last_args: Arc<Mutex<Option<(i64, i64)>>>,
        step_delay: Duration,
        tick_notified: Arc<Notify>,
        result: ReapIdleRuntimesResult,
    }

    impl RecordingReapPort {
        fn new(step_delay: Duration, result: ReapIdleRuntimesResult) -> Self {
            Self {
                calls: Arc::new(AtomicUsize::new(0)),
                in_flight: Arc::new(AtomicUsize::new(0)),
                max_concurrent: Arc::new(AtomicUsize::new(0)),
                last_args: Arc::new(Mutex::new(None)),
                step_delay,
                tick_notified: Arc::new(Notify::new()),
                result,
            }
        }
    }

    impl IdleRuntimeReapPort for RecordingReapPort {
        async fn reap_idle_runtimes(&self, now_ms: i64, ttl_ms: i64) -> ReapIdleRuntimesResult {
            let active = self.in_flight.fetch_add(1, Ordering::SeqCst) + 1;
            self.max_concurrent.fetch_max(active, Ordering::SeqCst);
            *self.last_args.lock().unwrap() = Some((now_ms, ttl_ms));
            if !self.step_delay.is_zero() {
                tokio::time::sleep(self.step_delay).await;
            }
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.in_flight.fetch_sub(1, Ordering::SeqCst);
            self.tick_notified.notify_waiters();
            self.result
        }
    }

    #[tokio::test]
    async fn reaper_ticks_sequentially_and_stops_cleanly_on_close() {
        let port = RecordingReapPort::new(
            Duration::from_millis(15),
            ReapIdleRuntimesResult {
                considered: 2,
                eligible: 1,
                reaped: 1,
                skipped: 1,
                failed: 0,
            },
        );
        let clock = FixedClock::new(1_700_000_000_000);
        let reaper = IdleRuntimeReaper::start(
            port.clone(),
            clock,
            IdleRuntimeReaperConfig {
                ttl: Duration::from_secs(1800),
                sweep_interval: Duration::from_millis(10),
            },
        );

        // Wait for at least two sequential ticks.
        while port.calls.load(Ordering::SeqCst) < 2 {
            port.tick_notified.notified().await;
        }
        reaper.close().await;
        // Idempotent second close must return immediately.
        reaper.close().await;

        let calls_after_close = port.calls.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert_eq!(port.calls.load(Ordering::SeqCst), calls_after_close);
        assert_eq!(
            port.max_concurrent.load(Ordering::SeqCst),
            1,
            "sweeps must never overlap"
        );
        assert_eq!(
            *port.last_args.lock().unwrap(),
            Some((1_700_000_000_000, 1_800_000))
        );
    }

    #[tokio::test]
    async fn zero_ttl_or_interval_spawns_no_sweeps() {
        let port = RecordingReapPort::new(Duration::ZERO, ReapIdleRuntimesResult::default());
        let reaper = IdleRuntimeReaper::start(
            port.clone(),
            FixedClock::new(100),
            IdleRuntimeReaperConfig {
                ttl: Duration::ZERO,
                sweep_interval: Duration::from_millis(5),
            },
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
        reaper.close().await;
        assert_eq!(port.calls.load(Ordering::SeqCst), 0);
    }
}
