//! Messaging-owned post-commit daemon wake effects.

use silverhand_backend_core::{
    application_orchestration::agent_creation::OnboardingInboxEnsure,
    conversation_messaging::messaging::{
        CreatedMessage, MessageId,
        collaboration::workspace_rename_messaging::{
            BoundWorkspaceRenameMessage, WorkspaceRenameDeliveryPort,
        },
        mention_cc::CommittedMentionCopy,
        post_commit::{
            EffectFailure, IdleStart, InboxEnsureOutcome, LiveMessageInboxEnsure, MainDelivery,
            ReplyDelivery, RuntimeDelivery, RuntimeStart, SealedMessageInboxEnsure,
        },
    },
    conversation_messaging::runtime_delivery::{RuntimeDispatchReadPort, RuntimeInboxCustodyPort},
    foundation::identity::{AgentId, ConversationId},
    host_runtime::custody::HostCredentialLookup,
    host_runtime::runtime_event::DaemonEventDurablePort,
};

/// Narrow production delivery face for converged effects that already own an
/// immutable conversation coordinate (membership notices, task events, channel
/// rename notices, and schedule wakes).  Unlike [`RuntimeDelivery`], this is not
/// tied to a mention-copy DTO; unlike the owning runtime, it exposes no start,
/// custody, or settlement authority.
pub trait LiveConversationRuntimeDelivery: Clone + Send + Sync + 'static {
    fn deliver_to_live_recipient(
        &self,
        conversation: &ConversationId,
        agent: &AgentId,
        message: &MessageId,
    ) -> impl std::future::Future<Output = Result<(), EffectFailure>> + Send;
}

pub trait SealedConversationRuntimeDelivery: Clone + Send + Sync + 'static {
    fn deliver_to_sealed_recipient(
        &self,
        conversation: &ConversationId,
        agent: &AgentId,
        message: &MessageId,
    ) -> impl std::future::Future<Output = Result<(), EffectFailure>> + Send;
}

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use crate::application_orchestration::daemon_delivery::DaemonDeliveryRuntime;

#[derive(Clone)]
pub struct DaemonDeliveryEffects<C, D, H> {
    runtime: DaemonDeliveryRuntime<C, D, H>,
    lanes: Option<WakeLanes>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum WakeJob {
    Deliver,
    Start,
    StartIfIdle,
}

type LaneKey = (ConversationId, AgentId);

/// Per-recipient serial queues for detached wakes. Every wake runs, in order: a
/// deliver claims a bounded batch, so merging two could strand the overflow.
#[derive(Clone, Default)]
struct WakeLanes(Arc<Mutex<HashMap<LaneKey, VecDeque<WakeJob>>>>);

impl WakeLanes {
    /// Queue `job`; returns true when the caller must start the lane's worker.
    fn push(&self, key: &LaneKey, job: WakeJob) -> bool {
        let mut lanes = self.0.lock().expect("wake lanes");
        match lanes.get_mut(key) {
            Some(queue) => {
                queue.push_back(job);
                false
            }
            None => {
                lanes.insert(key.clone(), VecDeque::from([job]));
                true
            }
        }
    }

    /// The lane's next job, leaving it in the queue while it runs so later pushes
    /// queue behind it; `None` retires the lane.
    fn next(&self, key: &LaneKey, finished: bool) -> Option<WakeJob> {
        let mut lanes = self.0.lock().expect("wake lanes");
        let queue = lanes.get_mut(key)?;
        if finished {
            queue.pop_front();
        }
        match queue.front() {
            Some(job) => Some(*job),
            None => {
                lanes.remove(key);
                None
            }
        }
    }
}

/// Retires a lane even if its worker panics, so later wakes are not stranded.
struct LaneGuard {
    lanes: WakeLanes,
    key: LaneKey,
}

impl Drop for LaneGuard {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.lanes.0.lock().expect("wake lanes").remove(&self.key);
        }
    }
}

impl<C, D, H> DaemonDeliveryRuntime<C, D, H>
where
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    pub fn effects(&self) -> DaemonDeliveryEffects<C, D, H> {
        DaemonDeliveryEffects::new(self.clone())
    }
}

impl<C, D, H> DaemonDeliveryEffects<C, D, H> {
    pub(crate) fn new(runtime: DaemonDeliveryRuntime<C, D, H>) -> Self {
        Self {
            runtime,
            lanes: None,
        }
    }

    /// Wakes return once queued instead of after the daemon answers, so a request
    /// never waits on runtime delivery. Failures are logged by the lane worker.
    pub fn detached(mut self) -> Self {
        self.lanes = Some(WakeLanes::default());
        self
    }
}

impl<C, D, H> DaemonDeliveryEffects<C, D, H>
where
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    async fn run(
        &self,
        conversation: &ConversationId,
        agent: &AgentId,
        job: WakeJob,
    ) -> Result<(), EffectFailure> {
        let Some(lanes) = &self.lanes else {
            return run_job(&self.runtime, conversation, agent, job).await;
        };
        let key = (conversation.clone(), agent.clone());
        if !lanes.push(&key, job) {
            return Ok(());
        }
        let runtime = self.runtime.clone();
        let guard = LaneGuard {
            lanes: lanes.clone(),
            key,
        };
        tokio::spawn(async move {
            let (conversation, agent) = &guard.key;
            let mut next = guard.lanes.next(&guard.key, false);
            while let Some(job) = next {
                if let Err(error) = run_job(&runtime, conversation, agent, job).await {
                    tracing::warn!(
                        error = crate::foundation::safe_log_field::safe_display(&error),
                        conversation_id = conversation.as_str(),
                        agent_id = agent.as_str(),
                        job = ?job,
                        "detached runtime wake failed"
                    );
                }
                next = guard.lanes.next(&guard.key, true);
            }
        });
        Ok(())
    }
}

async fn run_job<C, D, H>(
    runtime: &DaemonDeliveryRuntime<C, D, H>,
    conversation: &ConversationId,
    agent: &AgentId,
    job: WakeJob,
) -> Result<(), EffectFailure>
where
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    match job {
        WakeJob::Deliver => runtime.deliver(conversation, agent).await,
        WakeJob::Start => runtime.start(conversation, agent).await,
        WakeJob::StartIfIdle => runtime.start_if_idle(conversation, agent).await,
    }
    .map_err(EffectFailure::from_source)
}

impl<C, D, H> RuntimeStart for DaemonDeliveryEffects<C, D, H>
where
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    async fn start(
        &self,
        conversation: &ConversationId,
        agent: &AgentId,
    ) -> Result<(), EffectFailure> {
        self.run(conversation, agent, WakeJob::Start).await
    }
}

impl<C, D, H> RuntimeDelivery for DaemonDeliveryEffects<C, D, H>
where
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    async fn deliver(
        &self,
        agent: &AgentId,
        copy: &CommittedMentionCopy,
    ) -> Result<(), EffectFailure> {
        self.run(&copy.conversation_id, agent, WakeJob::Deliver)
            .await
    }
}

impl<C, D, H> DaemonDeliveryEffects<C, D, H>
where
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    async fn wake(
        &self,
        conversation: &ConversationId,
        agent: &AgentId,
    ) -> Result<(), EffectFailure> {
        self.run(conversation, agent, WakeJob::Deliver).await
    }
}

impl<C, D, H>
    silverhand_backend_core::conversation_messaging::messaging::collaboration::artifact::ArtifactNoticeWaker
    for DaemonDeliveryEffects<C, D, H>
where
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort + 'static,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort + 'static,
    H: HostCredentialLookup + 'static,
{
    fn wake_agents(
        &self,
        targets: Vec<
            silverhand_backend_core::conversation_messaging::messaging::collaboration::artifact::ArtifactNoticeTarget,
        >,
    ) {
        for target in targets {
            let effects = self.clone();
            tokio::spawn(async move {
                let _ = effects
                    .wake(&target.conversation_id, &target.agent_id)
                    .await;
            });
        }
    }
}

#[derive(Clone)]
pub struct ConversationMessageDeliveryAdapter<Ensure, C, D, H> {
    ensure: Ensure,
    effects: DaemonDeliveryEffects<C, D, H>,
}

impl<Ensure, C, D, H> ConversationMessageDeliveryAdapter<Ensure, C, D, H> {
    pub fn new(ensure: Ensure, effects: DaemonDeliveryEffects<C, D, H>) -> Self {
        Self { ensure, effects }
    }
}

impl<Ensure, C, D, H> LiveConversationRuntimeDelivery
    for ConversationMessageDeliveryAdapter<Ensure, C, D, H>
where
    Ensure: LiveMessageInboxEnsure,
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    async fn deliver_to_live_recipient(
        &self,
        conversation: &ConversationId,
        agent: &AgentId,
        message: &MessageId,
    ) -> Result<(), EffectFailure> {
        match self
            .ensure
            .ensure_for_live_recipient(conversation, agent, message)
            .await?
        {
            InboxEnsureOutcome::Ready => self.effects.wake(conversation, agent).await,
            InboxEnsureOutcome::SkippedArchived => Ok(()),
        }
    }
}

impl<Ensure, C, D, H> SealedConversationRuntimeDelivery
    for ConversationMessageDeliveryAdapter<Ensure, C, D, H>
where
    Ensure: SealedMessageInboxEnsure,
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    async fn deliver_to_sealed_recipient(
        &self,
        conversation: &ConversationId,
        agent: &AgentId,
        message: &MessageId,
    ) -> Result<(), EffectFailure> {
        match self
            .ensure
            .ensure_for_sealed_recipient(conversation, agent, message)
            .await?
        {
            InboxEnsureOutcome::Ready => self.effects.wake(conversation, agent).await,
            InboxEnsureOutcome::SkippedArchived => Ok(()),
        }
    }
}

#[derive(Clone)]
pub struct OnboardingDeliveryAdapter<Ensure, C, D, H> {
    ensure: Ensure,
    effects: DaemonDeliveryEffects<C, D, H>,
}

impl<Ensure, C, D, H> OnboardingDeliveryAdapter<Ensure, C, D, H> {
    pub fn new(ensure: Ensure, effects: DaemonDeliveryEffects<C, D, H>) -> Self {
        Self { ensure, effects }
    }
}

impl<Ensure, C, D, H> crate::application_orchestration::agent_create::OnboardingDelivery
    for OnboardingDeliveryAdapter<Ensure, C, D, H>
where
    Ensure: OnboardingInboxEnsure,
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    async fn deliver(
        &self,
        conversation: &ConversationId,
        agent: &AgentId,
        onboarding_message: &MessageId,
    ) -> Result<(), EffectFailure> {
        let admitted = self
            .ensure
            .ensure(conversation, agent, onboarding_message)
            .await?;
        wake_if_admitted(admitted, self.effects.wake(conversation, agent)).await
    }
}

impl<C, D, H> MainDelivery for DaemonDeliveryEffects<C, D, H>
where
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    async fn deliver_to(
        &self,
        recipient: &AgentId,
        message: &CreatedMessage,
    ) -> Result<(), EffectFailure> {
        self.run(&message.conversation_id, recipient, WakeJob::Deliver)
            .await
    }
}

impl<C, D, H> ReplyDelivery for DaemonDeliveryEffects<C, D, H>
where
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    async fn deliver_to(
        &self,
        recipient: &AgentId,
        message: &CreatedMessage,
    ) -> Result<(), EffectFailure> {
        self.run(&message.conversation_id, recipient, WakeJob::Deliver)
            .await
    }
}

impl<C, D, H> WorkspaceRenameDeliveryPort for DaemonDeliveryEffects<C, D, H>
where
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    type Error = EffectFailure;

    async fn deliver(
        &self,
        agent: &AgentId,
        message: &BoundWorkspaceRenameMessage,
    ) -> Result<(), Self::Error> {
        self.run(message.draft().conversation(), agent, WakeJob::Deliver)
            .await
    }
}

impl<C, D, H> IdleStart for DaemonDeliveryEffects<C, D, H>
where
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    async fn start_if_idle(
        &self,
        recipient: &AgentId,
        conversation: &ConversationId,
    ) -> Result<(), EffectFailure> {
        self.run(conversation, recipient, WakeJob::StartIfIdle)
            .await
    }
}

/// Keep skipped onboarding admission distinct from a successful enqueue. The wake
/// future is deliberately not polled when archive denied automatic delivery.
async fn wake_if_admitted(
    outcome: InboxEnsureOutcome,
    wake: impl std::future::Future<Output = Result<(), EffectFailure>>,
) -> Result<(), EffectFailure> {
    match outcome {
        InboxEnsureOutcome::Ready => wake.await,
        InboxEnsureOutcome::SkippedArchived => Ok(()),
    }
}

#[cfg(test)]
mod lane_tests {
    use super::*;

    fn key() -> LaneKey {
        (
            ConversationId::parse("c1").unwrap(),
            AgentId::parse("a1").unwrap(),
        )
    }

    #[test]
    fn lane_runs_every_job_in_order() {
        let lanes = WakeLanes::default();
        let key = key();
        assert!(lanes.push(&key, WakeJob::Deliver));
        assert_eq!(lanes.next(&key, false), Some(WakeJob::Deliver));
        assert!(!lanes.push(&key, WakeJob::Deliver));
        assert!(!lanes.push(&key, WakeJob::StartIfIdle));
        assert_eq!(lanes.next(&key, true), Some(WakeJob::Deliver));
        assert_eq!(lanes.next(&key, true), Some(WakeJob::StartIfIdle));
        assert_eq!(lanes.next(&key, true), None);
        assert!(lanes.push(&key, WakeJob::Start));
    }
}

#[cfg(test)]
mod archive_tests {
    use super::*;

    #[tokio::test]
    async fn skipped_onboarding_never_polls_wake_but_ready_does() {
        let calls = std::sync::atomic::AtomicUsize::new(0);
        for outcome in [
            InboxEnsureOutcome::SkippedArchived,
            InboxEnsureOutcome::Ready,
        ] {
            wake_if_admitted(outcome, async {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            })
            .await
            .unwrap();
            assert_eq!(
                calls.load(std::sync::atomic::Ordering::SeqCst),
                usize::from(outcome == InboxEnsureOutcome::Ready)
            );
        }
    }
}
