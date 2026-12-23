//! Real application assembly for daemon delivery.

use std::{future::Future, pin::Pin, sync::Arc, time::Duration};

use axum::Router;
use silverhand_backend_core::{
    conversation_messaging::runtime_delivery::{RuntimeDispatchReadPort, RuntimeInboxCustodyPort},
    foundation::identity::{ConversationId, HostId, UserId},
    host_runtime::custody::{HostCredentialLookup, VerifyHostTokenFact, verify_host_token},
    host_runtime::runtime_event::DaemonEventDurablePort,
};

use crate::{
    conversation_messaging::runtime_activity_publisher::HubRuntimeActivityPublisher,
    foundation::daemon_transport::{
        AuthenticatedDaemonHost, DaemonConnectionAuthority, DaemonHostAuthentication,
        DaemonHostReadyEffect, DaemonOwnerFailure, DaemonProtocolAdmission, DaemonStatusSeedEffect,
        DaemonTransport, DaemonTransportController,
    },
    foundation::error,
    host_runtime::daemon_runtime_owner::{DaemonRuntimeOwner, DaemonRuntimeParameters},
    host_runtime::host_agent_background::agent_deletion_resumer::HostReadyObserver,
    host_runtime::host_control::{
        admission::{
            AdmissionUnavailable, DialerId, HostAdmission, ProtocolMismatch, RefusalNews,
            SlotOccupancy,
        },
        status_seed::{HostStatusSeeds, SeedAttempt},
    },
    host_runtime::runtime_credential::RuntimeCredentialAuthority,
    host_runtime::{
        runtime_event_settlement::DaemonRuntimeEventError,
        runtime_status_publisher::HubRuntimeStatusPublisher,
        scope_event_publishers::HubAgentPresenceChangedEdge,
    },
    viewer_read_model::agent_presence_publisher::AgentPresencePublisher,
};

pub use crate::conversation_messaging::daemon_post_commit::{
    ConversationMessageDeliveryAdapter, DaemonDeliveryEffects, OnboardingDeliveryAdapter,
};
pub use crate::foundation::daemon_transport::{
    DaemonDeliveryBuildError, DaemonDeliveryConfig, DaemonRegistryError, HOST_PROTOCOL_VERSION,
    HOST_WEBSOCKET_PATH, HostDataPlaneCustody, OUTBOUND_PROTOCOL_VERSION, OwningHostDataPlane,
    UPDATE_REQUIRED_CLOSE_REASON,
};
pub use crate::host_runtime::cascade_effects::{
    DaemonAgentDeletionFence, DaemonCascadeEffects, DaemonHostConnections,
};
pub use crate::host_runtime::daemon_runtime_owner::{DaemonDeliveryError, ReapIdleRuntimesResult};
pub use crate::host_runtime::detail::ConnectedHostNameView;
pub use crate::host_runtime::host_control::management::disconnect::DaemonConnectionControlHandle;

pub(crate) use crate::foundation::daemon_command as command;
pub(crate) use crate::foundation::daemon_transport::{
    CommandRefusal, DaemonRefusalCode, HostDataPlaneAnswerMismatch, HostDataPlaneFailure,
    HostDataPlaneRequest, PARSED_EVENT_KINDS,
};

#[derive(Clone)]
pub struct DaemonDeliveryRuntime<C, D, H> {
    transport: DaemonTransport,
    runtime: DaemonRuntimeOwner<C, D>,
    host_credentials: H,
    admission: HostAdmission,
    seeds: HostStatusSeeds,
}

impl<C, D, H> DaemonDeliveryRuntime<C, D, H> {
    pub(crate) fn owning_host_data_plane(&self) -> OwningHostDataPlane {
        self.transport.owning_host_data_plane()
    }

    pub(crate) fn command_timeout(&self) -> Duration {
        self.transport.command_timeout()
    }

    pub(crate) fn credentials(&self) -> RuntimeCredentialAuthority<C>
    where
        C: Clone,
    {
        self.runtime.credentials()
    }

    pub(crate) fn data(&self) -> D
    where
        D: Clone,
    {
        self.runtime.data()
    }

    pub(crate) fn host_credentials(&self) -> H
    where
        H: Clone,
    {
        self.host_credentials.clone()
    }

    pub(crate) fn clear_session_waiters(
        &self,
    ) -> crate::host_runtime::runtime_control::RuntimeClearSessionWaiters {
        self.runtime.clear_session_waiters()
    }

    pub(crate) async fn conversation_agent_run_states(
        &self,
        conversation: &ConversationId,
    ) -> Result<
        Vec<crate::host_runtime::runtime_event_settlement::ConversationAgentRunStateSnapshot>,
        DaemonRuntimeEventError,
    >
    where
        D: silverhand_backend_core::host_runtime::runtime_event::DaemonEventDurablePort,
    {
        self.runtime.conversation_run_states(conversation).await
    }

    /// A cloneable handle for the workspace-delete bulk `conversation_closed`
    /// terminalization, sharing the ONE run-state projection authority.
    pub fn conversation_run_terminalizer(
        &self,
    ) -> crate::host_runtime::runtime_event_settlement::ConversationRunTerminalizer {
        self.runtime.conversation_run_terminalizer()
    }

    #[cfg(test)]
    pub(crate) async fn hydrate_run_states_for_test(
        &self,
        host: &str,
        daemon: &silverhand_backend_core::foundation::identity::DaemonInstanceId,
        connection_id: &str,
        active_agents: std::collections::HashSet<
            silverhand_backend_core::foundation::identity::AgentId,
        >,
        runtimes: Vec<crate::host_runtime::runtime_event_settlement::HydratedRuntime>,
    ) -> Result<(), DaemonRuntimeEventError>
    where
        D: DaemonEventDurablePort,
    {
        self.runtime
            .hydrate_run_states_for_test(host, daemon, connection_id, active_agents, runtimes)
            .await
    }
}

impl<C, D, H> DaemonDeliveryRuntime<C, D, H>
where
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
    H: HostCredentialLookup,
{
    pub fn production(
        credentials: RuntimeCredentialAuthority<C>,
        data: D,
        host_credentials: H,
        conversation_projection: HubRuntimeActivityPublisher,
        presence_effect: AgentPresencePublisher<HubAgentPresenceChangedEdge>,
        status_projection: HubRuntimeStatusPublisher,
    ) -> Result<Self, DaemonDeliveryBuildError> {
        Self::new(
            credentials,
            data,
            host_credentials,
            DaemonDeliveryConfig::production(),
            conversation_projection,
            presence_effect,
            status_projection,
        )
    }

    pub fn new(
        credentials: RuntimeCredentialAuthority<C>,
        data: D,
        host_credentials: H,
        config: DaemonDeliveryConfig,
        conversation_projection: HubRuntimeActivityPublisher,
        presence_effect: AgentPresencePublisher<HubAgentPresenceChangedEdge>,
        status_projection: HubRuntimeStatusPublisher,
    ) -> Result<Self, DaemonDeliveryBuildError> {
        let transport = DaemonTransport::new(config)?;
        let runtime = DaemonRuntimeOwner::new(
            credentials,
            data,
            conversation_projection,
            presence_effect,
            status_projection,
            DaemonRuntimeParameters::new(
                transport.owning_host_data_plane(),
                transport.command_timeout(),
                transport.lease_ttl_ms(),
            ),
        );
        let seeds = HostStatusSeeds::new(
            Arc::new(transport.owning_host_data_plane()),
            Arc::new(runtime.host_runtime_activity()),
        );
        let authority = transport.controller().connection_authority();
        Ok(Self {
            transport,
            runtime,
            host_credentials,
            admission: HostAdmission::new(Arc::new(ProductionSlotOccupancy(authority))),
            seeds,
        })
    }

    pub fn controller(&self) -> DaemonDeliveryController {
        DaemonDeliveryController {
            transport: self.transport.controller(),
            admission: self.admission.clone(),
            seeds: self.seeds.clone(),
        }
    }

    pub fn router(&self, host_ready: Arc<dyn HostReadyObserver>) -> Router
    where
        H: silverhand_backend_core::host_runtime::lifecycle::HostActivationPort,
    {
        self.transport.router(
            Arc::new(ProductionHostAuthentication::new(
                self.host_credentials.clone(),
            )),
            Arc::new(ProductionProtocolAdmission(self.admission.clone())),
            Arc::new(self.runtime.clone()),
            Arc::new(ProductionHostReady(host_ready)),
            Arc::new(ProductionStatusSeedEffect {
                seeds: self.seeds.clone(),
                runtime: self.runtime.clone(),
            }),
            Arc::new(self.runtime.clone()),
        )
    }

    pub(crate) async fn start(
        &self,
        conversation: &ConversationId,
        agent: &silverhand_backend_core::foundation::identity::AgentId,
    ) -> Result<(), DaemonDeliveryError> {
        self.runtime.start(conversation, agent).await
    }

    pub(crate) async fn start_if_idle(
        &self,
        conversation: &ConversationId,
        agent: &silverhand_backend_core::foundation::identity::AgentId,
    ) -> Result<(), DaemonDeliveryError> {
        self.runtime.start_if_idle(conversation, agent).await
    }

    pub(crate) async fn deliver(
        &self,
        conversation: &ConversationId,
        agent: &silverhand_backend_core::foundation::identity::AgentId,
    ) -> Result<(), DaemonDeliveryError> {
        self.runtime.deliver(conversation, agent).await
    }

    pub async fn reap_idle_runtimes(&self, now_ms: i64, ttl_ms: i64) -> ReapIdleRuntimesResult {
        self.runtime.reap_idle_runtimes(now_ms, ttl_ms).await
    }

    #[cfg(test)]
    pub(crate) fn transport_registry_for_test(
        &self,
    ) -> &crate::foundation::daemon_transport::DaemonRegistry {
        self.transport.registry_for_test()
    }
}

#[derive(Clone)]
pub struct DaemonDeliveryController {
    transport: DaemonTransportController,
    admission: HostAdmission,
    seeds: HostStatusSeeds,
}

impl DaemonDeliveryController {
    pub fn owning_host_data_plane(&self) -> OwningHostDataPlane {
        self.transport.owning_host_data_plane()
    }

    pub(crate) fn connection_authority(&self) -> DaemonConnectionAuthority {
        self.transport.connection_authority()
    }

    pub fn host_admission(&self) -> HostAdmission {
        self.admission.clone()
    }

    pub fn host_status_seeds(&self) -> HostStatusSeeds {
        self.seeds.clone()
    }

    pub fn active_connection_count(&self) -> usize {
        self.transport.active_connection_count()
    }

    pub fn attached_connection_count(&self) -> usize {
        self.transport.attached_connection_count()
    }

    pub fn host_attached(&self, host_id: &str) -> Result<bool, DaemonRegistryError> {
        self.transport.host_attached(host_id)
    }

    pub async fn close(&self) {
        self.transport.close().await;
    }
}

const MAX_CACHED_DAEMON_VERSIONS: usize = 10_000;

struct ProductionHostAuthentication<H> {
    store: H,
    recorded_versions: Arc<std::sync::Mutex<std::collections::HashMap<String, String>>>,
}

impl<H> ProductionHostAuthentication<H> {
    fn new(store: H) -> Self {
        Self {
            store,
            recorded_versions: Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
        }
    }
}

impl<H> DaemonHostAuthentication for ProductionHostAuthentication<H>
where
    H: HostCredentialLookup + silverhand_backend_core::host_runtime::lifecycle::HostActivationPort,
{
    fn activate<'a>(
        &'a self,
        host: &'a str,
        owner: &'a UserId,
        credential: &'a str,
        now: i64,
    ) -> Pin<Box<dyn Future<Output = Result<bool, DaemonOwnerFailure>> + Send + 'a>> {
        Box::pin(async move {
            self.store
                .activate_attachment(host, owner, credential, now)
                .await
                .map_err(|e| Box::new(e) as DaemonOwnerFailure)
        })
    }

    fn authenticate<'a>(
        &'a self,
        token: String,
        observed_at: i64,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<Option<AuthenticatedDaemonHost>, DaemonOwnerFailure>>
                + Send
                + 'a,
        >,
    > {
        Box::pin(async move {
            match verify_host_token(&self.store, token, observed_at).await {
                Ok(VerifyHostTokenFact::Accepted {
                    host_id,
                    user_id,
                    credential_id,
                }) => Ok(Some(AuthenticatedDaemonHost {
                    host_id,
                    owner_user_id: user_id,
                    credential_id,
                })),
                Ok(VerifyHostTokenFact::Rejected(_)) => Ok(None),
                Err(error) => Err(Box::new(error) as DaemonOwnerFailure),
            }
        })
    }

    fn record_daemon_version<'a>(
        &'a self,
        host: &'a str,
        daemon_version: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), DaemonOwnerFailure>> + Send + 'a>> {
        Box::pin(async move {
            if let Ok(mut guard) = self.recorded_versions.lock() {
                if guard
                    .get(host)
                    .is_some_and(|cached| cached == daemon_version)
                {
                    return Ok(());
                }
                if guard.len() >= MAX_CACHED_DAEMON_VERSIONS && !guard.contains_key(host) {
                    guard.clear();
                }
                guard.insert(host.to_owned(), daemon_version.to_owned());
            }
            if let Err(error) = self.store.record_daemon_version(host, daemon_version).await {
                if let Ok(mut guard) = self.recorded_versions.lock()
                    && guard
                        .get(host)
                        .is_some_and(|cached| cached == daemon_version)
                {
                    guard.remove(host);
                }
                return Err(Box::new(error) as DaemonOwnerFailure);
            }
            Ok(())
        })
    }
}

struct ProductionProtocolAdmission(HostAdmission);

struct ProductionSlotOccupancy(DaemonConnectionAuthority);

impl SlotOccupancy for ProductionSlotOccupancy {
    fn slot_dialer(&self, host_id: &str) -> Result<Option<DialerId>, AdmissionUnavailable> {
        let host = HostId::parse(host_id.to_owned()).map_err(|_| AdmissionUnavailable)?;
        Ok(self
            .0
            .connection_id(&host)
            .map_err(|_| AdmissionUnavailable)?
            .as_deref()
            .map(DialerId::from_connection))
    }
}

impl DaemonProtocolAdmission for ProductionProtocolAdmission {
    fn incompatible(
        &self,
        host_id: &str,
        connection_id: &str,
        offered_protocol_version: u32,
        expected_protocol_version: u32,
        observed_at: i64,
    ) {
        let recorded = self.0.record(
            host_id,
            ProtocolMismatch {
                dialer: DialerId::from_connection(connection_id),
                offered_protocol_version,
                expected_protocol_version,
                observed_at,
            },
        );
        match recorded {
            Ok(RefusalNews::SameUnresolvedFact) => tracing::debug!(
                host_id,
                connection_id,
                offered_protocol_version,
                "refused daemon on the same incompatible wire protocol"
            ),
            Ok(RefusalNews::Changed) => tracing::warn!(
                host_id,
                connection_id,
                offered_protocol_version,
                expected_protocol_version,
                "refused daemon on incompatible wire protocol"
            ),
            Err(cause) => tracing::error!(
                error_chain =
                    crate::foundation::safe_log_field::safe_display(&(error::describe(&cause))),
                host_id,
                "host admission refusal could not be recorded"
            ),
        }
    }

    fn attached(&self, host_id: &str) {
        if let Err(cause) = self.0.clear(host_id) {
            tracing::error!(
                error_chain =
                    crate::foundation::safe_log_field::safe_display(&(error::describe(&cause))),
                host_id,
                "host admission refusal could not be cleared after attachment"
            );
        }
    }
}

struct ProductionHostReady(Arc<dyn HostReadyObserver>);

impl DaemonHostReadyEffect for ProductionHostReady {
    fn attached(&self, host: &HostId, connection_id: &str) {
        self.0.host_ready(host, connection_id);
    }
}

struct ProductionStatusSeedEffect<C, D> {
    seeds: HostStatusSeeds,
    runtime: DaemonRuntimeOwner<C, D>,
}

impl<C, D> DaemonStatusSeedEffect for ProductionStatusSeedEffect<C, D>
where
    C: silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustodyPort,
    D: RuntimeDispatchReadPort + RuntimeInboxCustodyPort + DaemonEventDurablePort,
{
    fn attached(
        &self,
        host: HostId,
        daemon: silverhand_backend_core::foundation::identity::DaemonInstanceId,
        connection_id: String,
        owner: UserId,
        authority: DaemonConnectionAuthority,
    ) {
        let seeds = self.seeds.clone();
        let runtime = self.runtime.clone();
        tokio::spawn(async move {
            let mut attempt = seeds.seed_on_attach(&host, &daemon).await;
            loop {
                match attempt {
                    Ok(SeedAttempt::Deferred { after, ticket }) => {
                        if !authority
                            .wait_for_same_connection(&host, &connection_id, after)
                            .await
                        {
                            break;
                        }
                        attempt = seeds.retry(&host, &daemon, ticket).await;
                    }
                    Ok(SeedAttempt::Sealed) => {
                        if let Err(cause) = runtime.publish_host_connection_changed(&owner, &host) {
                            tracing::error!(
                                error_chain = crate::foundation::safe_log_field::safe_display(
                                    &(error::describe(&cause))
                                ),
                                host_id = crate::foundation::safe_log_field::safe_display(
                                    &(host.as_str())
                                ),
                                "host status seed landed but connection invalidation failed"
                            );
                        }
                        break;
                    }
                    Ok(
                        SeedAttempt::AlreadySealed
                        | SeedAttempt::AlreadyInFlight
                        | SeedAttempt::Superseded
                        | SeedAttempt::StaleWake
                        | SeedAttempt::Exhausted,
                    ) => break,
                    Err(cause) => {
                        tracing::error!(
                            error_chain = crate::foundation::safe_log_field::safe_display(
                                &(error::describe(&cause))
                            ),
                            host_id =
                                crate::foundation::safe_log_field::safe_display(&(host.as_str())),
                            "host status seed chain failed"
                        );
                        break;
                    }
                }
            }
        });
    }
}
