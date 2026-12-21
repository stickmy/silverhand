//! The stored facts one `GET /api/agents/{id}/presence` read needs.
//!
//! Presence composes the SAME visibility ACL as availability and detail
//! ([`crate::identity_access::capability::agent_view`]) with ONE projected fact:
//! whether this agent currently has at least one live running runtime slot
//! (`observed_status IN ('starting', 'active')`).
//!
//! ## One row, one snapshot
//!
//! Everything comes off ONE deferred snapshot so the visibility a caller is
//! judged against and the running verdict come from one consistent view of the
//! database.

use std::future::Future;

use crate::{
    foundation::identity::AgentId, foundation::persistence::PersistenceFailure,
    identity_access::capability::agent_view::AgentVisibility,
};

/// The stored facts one authenticated agent-presence read is decided and
/// projected from, read together on one snapshot.
///
/// Sealed to ONE decoded source id — the `agents.id` the adapter read back, never
/// the request echo — so the route can bind it to the id it was asked for BEFORE
/// the ACL decision.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentPresenceFacts {
    source: AgentId,
    visibility: AgentVisibility,
    running: bool,
}

impl AgentPresenceFacts {
    /// Build a presence bundle from the ONE source id the row was read back with,
    /// its resolved visibility, and whether the agent currently has a running
    /// runtime slot (`observed_status IN ('starting', 'active')`).
    pub fn from_source(source: AgentId, visibility: AgentVisibility, running: bool) -> Self {
        Self {
            source,
            visibility,
            running,
        }
    }

    /// The decoded `agents.id` this bundle describes — the coordinate the route
    /// binds to the requested id before it consults the ACL.
    pub fn source(&self) -> &AgentId {
        &self.source
    }

    /// The visibility ACL and materialization stage the refusal is decided against.
    pub fn visibility(&self) -> &AgentVisibility {
        &self.visibility
    }

    /// Whether this agent currently has at least one live running runtime slot.
    pub fn running(&self) -> bool {
        self.running
    }
}

/// Loads the stored facts for one agent-presence read — whether the agent has a
/// live running runtime slot and its resolved visibility ACL, on one snapshot.
pub trait AgentPresenceReadModel {
    /// `None` when the row is absent — a fact the ACL renders as "not a viewer of a
    /// row that is not there", never a failed read.
    fn read_agent_presence(
        &self,
        agent: &AgentId,
    ) -> impl Future<Output = Result<Option<AgentPresenceFacts>, PersistenceFailure>> + Send;
}
