//! SQLite adapter for the agent-presence cold read and presence-audience lookup.
//!
//! It supplies the facts [`silverhand_backend_core::host_runtime::agent_presence_read`] declares:
//! whether the agent currently has at least one live running runtime slot
//! (`observed_status IN ('starting', 'active')`) and the two set-shaped ACL arms,
//! resolved together on ONE `BEGIN DEFERRED` snapshot so the visibility a caller
//! is judged against and the running verdict come from one view of the database.
//!
//! ## The ACL arms are the SAME SHARED authority as availability and detail
//!
//! The direct-pair and workspace arms run [`crate::identity_access::agent_view_acl`], the SAME SQL
//! `GET /api/agents/{id}/availability` and `GET /api/agents/{id}` decide against, so
//! the faces cannot drift on who may see an agent. The creator arm is the agent
//! row's `created_by_user_id`.

use std::{path::Path, time::Duration};

use silverhand_backend_core::{
    foundation::identity::{AgentId, UserId},
    foundation::persistence::PersistenceFailure,
    host_runtime::agent_presence::RUNNING_OBSERVED_STATUSES,
    host_runtime::agent_presence_read::{AgentPresenceFacts, AgentPresenceReadModel},
    identity_access::agent_lifecycle::MaterializationStatus,
    identity_access::capability::agent_view::{
        AgentViewerArms, AgentVisibility, agent_viewer_user_ids,
    },
};
use sqlx::{Row, Sqlite, SqliteConnection, Transaction};
use thiserror::Error;

use crate::identity_access::agent_view_acl::{AgentViewAclError, read_agent_audience};

const BUSY_TIMEOUT: Duration = Duration::from_secs(5);
const DEFERRED_READ_BEGIN: &str = "BEGIN DEFERRED";

const SELECT_AGENT_PRESENCE_ROW: &str = "SELECT id, created_by_user_id, \
     materialization_status FROM agents WHERE id = ?";

/// Whether the given agent currently has at least one runtime slot whose
/// `observed_status` is in [`RUNNING_OBSERVED_STATUSES`] (`starting` or `active`).
pub(crate) async fn agent_has_running_slot(
    conn: &mut SqliteConnection,
    agent: &AgentId,
) -> Result<bool, sqlx::Error> {
    let [starting, active] = RUNNING_OBSERVED_STATUSES;
    let running: i64 = sqlx::query_scalar(
        "SELECT EXISTS(
             SELECT 1
               FROM agent_runtime_slots
              WHERE agent_id = ?
                AND observed_status IN (?, ?)
         )",
    )
    .bind(agent.as_str())
    .bind(starting)
    .bind(active)
    .fetch_one(conn)
    .await?;
    Ok(running != 0)
}

/// Resolve the sorted viewer audience that receives `agent_presence_changed`
/// when `agent`'s aggregate running state flips `false ↔ true`, using the exact
/// same `agent_view_acl` + `agent_viewer_user_ids` authority as availability.
pub(crate) async fn read_agent_presence_viewers(
    tx: &mut Transaction<'_, Sqlite>,
    agent: &AgentId,
) -> Result<Vec<UserId>, PersistenceFailure> {
    let Some(row) = sqlx::query(SELECT_AGENT_PRESENCE_ROW)
        .bind(agent.as_str())
        .fetch_optional(&mut **tx)
        .await
        .map_err(AgentPresenceColdReadError::from)
        .map_err(PersistenceFailure::from_source)?
    else {
        return Ok(Vec::new());
    };
    let creator: Option<String> = row
        .try_get("created_by_user_id")
        .map_err(AgentPresenceColdReadError::from)
        .map_err(PersistenceFailure::from_source)?;
    let creator = creator
        .map(|raw| {
            UserId::parse(raw).map_err(|_| AgentPresenceColdReadError::MalformedIdentity {
                column: "agents.created_by_user_id",
            })
        })
        .transpose()
        .map_err(PersistenceFailure::from_source)?;
    let status_raw: String = row
        .try_get("materialization_status")
        .map_err(AgentPresenceColdReadError::from)
        .map_err(PersistenceFailure::from_source)?;
    let materialization_status = MaterializationStatus::parse(&status_raw)
        .map_err(|_| AgentPresenceColdReadError::MalformedStatus { value: status_raw })
        .map_err(PersistenceFailure::from_source)?;
    let audience = read_agent_audience(tx, agent)
        .await
        .map_err(AgentPresenceColdReadError::from)
        .map_err(PersistenceFailure::from_source)?;
    let visibility = AgentVisibility {
        viewers: AgentViewerArms::new(
            creator,
            audience.direct_pair_human_endpoints,
            audience.shared_workspace_members,
        ),
        materialization_status,
    };
    let mut viewers: Vec<UserId> = agent_viewer_user_ids(Some(&visibility))
        .into_iter()
        .collect();
    viewers.sort_by(|left, right| left.as_str().cmp(right.as_str()));
    Ok(viewers)
}

#[derive(Clone)]
pub struct SqliteAgentPresenceColdRead {
    pool: crate::foundation::database::SqliteDatabase,
}

/// Read failures surfaced only as the source of a [`PersistenceFailure`]. Every
/// variant is a driver fault or corruption of a committed row, never a product-level
/// refusal — those are decisions the core capability makes from the facts this returns.
#[derive(Debug, Error)]
pub enum AgentPresenceColdReadError {
    #[error("database operation failed")]
    Sql(#[from] sqlx::Error),
    #[error("stored column {column} does not name a usable identity")]
    MalformedIdentity { column: &'static str },
    #[error("stored agents.materialization_status holds {value:?}, which is not a known stage")]
    MalformedStatus { value: String },
}

impl SqliteAgentPresenceColdRead {
    pub fn from_pool(pool: impl Into<crate::foundation::database::SqliteDatabase>) -> Self {
        let pool = pool.into();
        Self { pool }
    }

    pub async fn open(path: impl AsRef<Path>) -> Result<Self, AgentPresenceColdReadError> {
        let pool = crate::foundation::database::store_pool(path.as_ref(), BUSY_TIMEOUT).await?;
        Ok(Self { pool })
    }

    async fn read_agent_presence_facts(
        &self,
        agent: &AgentId,
    ) -> Result<Option<AgentPresenceFacts>, AgentPresenceColdReadError> {
        let mut tx = self.pool.begin_with(DEFERRED_READ_BEGIN).await?;

        let row = sqlx::query(SELECT_AGENT_PRESENCE_ROW)
            .bind(agent.as_str())
            .fetch_optional(&mut *tx)
            .await?;
        let Some(row) = row else {
            tx.commit().await?;
            return Ok(None);
        };

        let source: String = row.try_get("id")?;
        let source =
            AgentId::parse(source).map_err(|_| AgentPresenceColdReadError::MalformedIdentity {
                column: "agents.id",
            })?;
        let creator: String = row.try_get("created_by_user_id")?;
        let creator =
            UserId::parse(creator).map_err(|_| AgentPresenceColdReadError::MalformedIdentity {
                column: "agents.created_by_user_id",
            })?;
        let status_raw: String = row.try_get("materialization_status")?;
        let materialization_status = MaterializationStatus::parse(&status_raw)
            .map_err(|_| AgentPresenceColdReadError::MalformedStatus { value: status_raw })?;

        let running = agent_has_running_slot(&mut tx, &source).await?;
        let audience = read_agent_audience(&mut tx, agent).await?;

        tx.commit().await?;

        let viewers = AgentViewerArms::new(
            Some(creator),
            audience.direct_pair_human_endpoints,
            audience.shared_workspace_members,
        );
        Ok(Some(AgentPresenceFacts::from_source(
            source,
            AgentVisibility {
                viewers,
                materialization_status,
            },
            running,
        )))
    }
}

impl From<AgentViewAclError> for AgentPresenceColdReadError {
    fn from(error: AgentViewAclError) -> Self {
        match error {
            AgentViewAclError::Sql(error) => Self::Sql(error),
            AgentViewAclError::MalformedIdentity { column } => Self::MalformedIdentity { column },
        }
    }
}

impl AgentPresenceReadModel for SqliteAgentPresenceColdRead {
    async fn read_agent_presence(
        &self,
        agent: &AgentId,
    ) -> Result<Option<AgentPresenceFacts>, PersistenceFailure> {
        self.read_agent_presence_facts(agent)
            .await
            .map_err(PersistenceFailure::from_source)
    }
}
