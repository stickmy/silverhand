//! SQLite cold-read adapter for the authenticated viewer's complete Direct Messages list.

use silverhand_backend_observability::Observe;
use std::{collections::HashMap, path::Path, time::Duration};

use silverhand_backend_core::{
    conversation_messaging::direct_pair_read::{
        DirectPairCounterpart, DirectPairList, DirectPairListItem, DirectPairReadModel,
        DirectPairUnreadCount, DirectPairVisibilityOutcome, DirectPairVisibilityPort,
        DirectPairVisibilityRefusal,
    },
    conversation_messaging::messaging::{AvatarRevision, PrincipalIdentity},
    foundation::identity::{AgentId, ConversationId, UserId},
    foundation::persistence::PersistenceFailure,
    identity_access::agents::runtime::RuntimeKind,
    viewer_read_model::viewer_sort_state::favorite_key,
};
use sqlx::{Row, Sqlite, Transaction};
use thiserror::Error;

use crate::viewer_read_model::unread_read::{UnreadReadModelError, conversation_unread_counts};

const DEFERRED_READ_BEGIN: &str = "BEGIN DEFERRED";
const IMMEDIATE_WRITE_BEGIN: &str = "BEGIN IMMEDIATE";
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

const SELECT_PAIRS: &str = "SELECT c.id, c.endpoint_a_kind, c.endpoint_a_id, c.endpoint_a_deleted_at, \
     c.endpoint_b_kind, c.endpoint_b_id, c.endpoint_b_deleted_at, c.created_at, \
     EXISTS(SELECT 1 FROM direct_pair_hidden h WHERE h.user_id = ? AND h.conversation_id = c.id) AS is_hidden \
     FROM conversations c WHERE c.placement_kind = 'direct_pair' AND \
     ((c.endpoint_a_kind = 'human' AND c.endpoint_a_id = ?) OR \
      (c.endpoint_b_kind = 'human' AND c.endpoint_b_id = ?)) \
     ORDER BY c.created_at ASC, c.id ASC";

const SELECT_AGENTS: &str = "SELECT a.id, a.name, a.display_name, a.avatar_storage_key, a.updated_at, a.runtime, a.session_scope \
     FROM json_each(?) requested JOIN agents a ON a.id = requested.value";
const SELECT_USERS: &str = "SELECT u.id, u.name, u.display_name, u.avatar_storage_key, u.updated_at \
     FROM json_each(?) requested JOIN users u ON u.id = requested.value";

#[derive(Clone)]
pub struct SqliteDirectPairReadModel {
    pool: crate::foundation::database::SqliteDatabase,
}

#[derive(Debug, Error)]
pub enum DirectPairReadError {
    #[error("database operation failed")]
    Sql(#[from] sqlx::Error),
    #[error("read-model coordinate serialization failed")]
    Serialization(#[from] serde_json::Error),
    #[error("unread roll-up failed")]
    Unread(#[source] UnreadReadModelError),
    #[error("stored column {field} does not name a usable identity")]
    MalformedIdentity { field: &'static str },
    #[error("stored endpoint kind is outside the closed human/agent set")]
    UnknownEndpointKind,
    #[error("stored runtime is outside the closed runtime set")]
    UnknownRuntime,
    #[error("unread roll-up omitted a requested direct pair")]
    MissingUnreadCount,
    #[error("stored unread roll-up is negative")]
    NegativeUnreadCount,
}

impl SqliteDirectPairReadModel {
    pub fn from_pool(pool: impl Into<crate::foundation::database::SqliteDatabase>) -> Self {
        let pool = pool.into();
        Self { pool }
    }

    pub async fn open(path: impl AsRef<Path>) -> Result<Self, DirectPairReadError> {
        let pool = crate::foundation::database::store_pool(path.as_ref(), BUSY_TIMEOUT).await?;
        Ok(Self { pool })
    }

    #[tracing::instrument(
        target = "silverhand::diagnostics",
        name = "db.direct_pairs",
        skip_all,
        fields(
            elapsed_ms = tracing::field::Empty,
            outcome = tracing::field::Empty,
            operation_finished = tracing::field::Empty,
        )
    )]
    async fn list_transaction(
        &self,
        viewer: &UserId,
    ) -> Result<DirectPairList, DirectPairReadError> {
        let observation = silverhand_backend_observability::Operation::current();
        let result = async {
            let mut tx =
                crate::foundation::statement_metrics::begin(&self.pool, Some(DEFERRED_READ_BEGIN))
                    .await?;
            let rows = sqlx::query(SELECT_PAIRS)
                .bind(viewer.as_str())
                .bind(viewer.as_str())
                .bind(viewer.as_str())
                .fetch_all(&mut *tx)
                .observe(silverhand_backend_observability::operation_span!(
                    "db.direct_pairs.rows"
                ))
                .await?;
            let mut evidence = Vec::with_capacity(rows.len());
            let mut hidden_flags = Vec::with_capacity(rows.len());
            for row in rows {
                let is_hidden = row.try_get::<i64, _>("is_hidden")? != 0;
                evidence.push(PairEvidence::decode(&row)?);
                hidden_flags.push(is_hidden);
            }

            let principals = LivePrincipals::load(&mut tx, &evidence).await?;
            let conversations = evidence
                .iter()
                .map(|pair| pair.conversation.clone())
                .collect::<Vec<_>>();
            let mut unread = conversation_unread_counts(&mut tx, viewer, &conversations)
                .await
                .map_err(DirectPairReadError::Unread)?;

            let mut items = Vec::with_capacity(evidence.len());
            for (pair, hidden) in evidence.into_iter().zip(hidden_flags) {
                let counterpart = pair.counterpart(viewer)?;
                let counterpart_value = principals.counterpart(&counterpart)?;
                let read_only = pair.endpoints().iter().any(|endpoint| {
                    endpoint.deleted_at_ms.is_some() || !principals.allows_direct_messages(endpoint)
                });
                let unread_count = unread
                    .remove(&pair.conversation)
                    .ok_or(DirectPairReadError::MissingUnreadCount)?;
                let unread_count = DirectPairUnreadCount::try_from(unread_count)
                    .map_err(|_| DirectPairReadError::NegativeUnreadCount)?;
                items.push(DirectPairListItem::projected(
                    pair.conversation,
                    counterpart_value,
                    unread_count,
                    read_only,
                    pair.created_at_ms,
                    hidden,
                ));
            }
            tx.commit().await?;
            Ok(DirectPairList::complete(items))
        }
        .await;
        observation.finish(&result);
        result
    }

    async fn set_hidden_transaction(
        &self,
        viewer: &UserId,
        conversation: &ConversationId,
        hidden: bool,
    ) -> Result<Result<DirectPairVisibilityOutcome, DirectPairVisibilityRefusal>, DirectPairReadError>
    {
        let mut tx = self.pool.begin_with(IMMEDIATE_WRITE_BEGIN).await?;
        let Some(row) = sqlx::query(
            "SELECT placement_kind, endpoint_a_kind, endpoint_a_id, endpoint_b_kind, endpoint_b_id \
             FROM conversations WHERE id = ?",
        )
        .bind(conversation.as_str())
        .fetch_optional(&mut *tx)
        .await?
        else {
            tx.rollback().await?;
            return Ok(Err(DirectPairVisibilityRefusal::NotFound));
        };
        let placement: String = row.try_get("placement_kind")?;
        if placement != "direct_pair" {
            tx.rollback().await?;
            return Ok(Err(DirectPairVisibilityRefusal::NotFound));
        }
        let a_kind: Option<String> = row.try_get("endpoint_a_kind")?;
        let a_id: Option<String> = row.try_get("endpoint_a_id")?;
        let b_kind: Option<String> = row.try_get("endpoint_b_kind")?;
        let b_id: Option<String> = row.try_get("endpoint_b_id")?;
        let is_endpoint = (a_kind.as_deref() == Some("human")
            && a_id.as_deref() == Some(viewer.as_str()))
            || (b_kind.as_deref() == Some("human") && b_id.as_deref() == Some(viewer.as_str()));
        if !is_endpoint {
            tx.rollback().await?;
            return Ok(Err(DirectPairVisibilityRefusal::Forbidden));
        }

        let mut unread_cleared = false;
        let mut unstarred = false;
        let changed = if hidden {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX))
                .unwrap_or(0);
            let inserted = sqlx::query(
                "INSERT INTO direct_pair_hidden (user_id, conversation_id, hidden_at) \
                 VALUES (?, ?, ?) ON CONFLICT(user_id, conversation_id) DO NOTHING",
            )
            .bind(viewer.as_str())
            .bind(conversation.as_str())
            .bind(now)
            .execute(&mut *tx)
            .await?;

            // Invariant 2 (no ghost unread): advance every stream cursor of this DM to head
            // and clear unread notifications for this viewer in the same write transaction.
            let heads = sqlx::query(
                "SELECT thread_root_id, latest_seq FROM conversation_stream_heads WHERE conversation_id = ?",
            )
            .bind(conversation.as_str())
            .fetch_all(&mut *tx)
            .await?;
            for head in heads {
                let thread_root_id: Option<String> = head.try_get("thread_root_id")?;
                let latest_seq: i64 = head.try_get("latest_seq")?;
                let current = sqlx::query_scalar::<_, i64>(
                    "SELECT last_read_seq FROM conversation_reads \
                     WHERE user_id = ? AND conversation_id = ? AND thread_root_id IS ?",
                )
                .bind(viewer.as_str())
                .bind(conversation.as_str())
                .bind(thread_root_id.as_deref())
                .fetch_optional(&mut *tx)
                .await?
                .unwrap_or(0);
                if latest_seq > current {
                    if thread_root_id.is_none() {
                        sqlx::query(
                            "INSERT INTO conversation_reads(user_id,conversation_id,thread_root_id,last_read_seq,read_at) \
                             VALUES(?,?,NULL,?,?) \
                             ON CONFLICT(user_id,conversation_id) WHERE thread_root_id IS NULL DO UPDATE SET \
                             last_read_seq=max(conversation_reads.last_read_seq,excluded.last_read_seq),read_at=excluded.read_at",
                        )
                        .bind(viewer.as_str())
                        .bind(conversation.as_str())
                        .bind(latest_seq)
                        .bind(now)
                        .execute(&mut *tx)
                        .await?;
                    } else {
                        sqlx::query(
                            "INSERT INTO conversation_reads(user_id,conversation_id,thread_root_id,last_read_seq,read_at) \
                             VALUES(?,?,?,?,?) \
                             ON CONFLICT(user_id,conversation_id,thread_root_id) WHERE thread_root_id IS NOT NULL DO UPDATE SET \
                             last_read_seq=max(conversation_reads.last_read_seq,excluded.last_read_seq),read_at=excluded.read_at",
                        )
                        .bind(viewer.as_str())
                        .bind(conversation.as_str())
                        .bind(thread_root_id.as_deref())
                        .bind(latest_seq)
                        .bind(now)
                        .execute(&mut *tx)
                        .await?;
                    }
                    unread_cleared = true;
                }
            }
            let cleared_notifs = sqlx::query(
                "UPDATE notifications SET read_at = ? \
                 WHERE user_id = ? AND conversation_id = ? AND read_at IS NULL",
            )
            .bind(now)
            .bind(viewer.as_str())
            .bind(conversation.as_str())
            .execute(&mut *tx)
            .await?;
            if cleared_notifs.rows_affected() > 0 {
                unread_cleared = true;
            }

            // Invariant 3 (mutual exclusion with Star): hiding a DM clears its star and favorites rank.
            let unstar_res = sqlx::query(
                "UPDATE user_sort_entry SET starred_at = NULL \
                 WHERE user_id = ? AND list_key = 'direct_pairs' AND entity_id = ? AND starred_at IS NOT NULL",
            )
            .bind(viewer.as_str())
            .bind(conversation.as_str())
            .execute(&mut *tx)
            .await?;
            if unstar_res.rows_affected() > 0 {
                unstarred = true;
                sqlx::query(
                    "DELETE FROM user_sort_entry \
                     WHERE user_id = ? AND list_key = 'favorites' AND entity_id = ?",
                )
                .bind(viewer.as_str())
                .bind(favorite_key(conversation.as_str()))
                .execute(&mut *tx)
                .await?;
            }

            inserted.rows_affected() > 0
        } else {
            let deleted = sqlx::query(
                "DELETE FROM direct_pair_hidden WHERE user_id = ? AND conversation_id = ?",
            )
            .bind(viewer.as_str())
            .bind(conversation.as_str())
            .execute(&mut *tx)
            .await?;
            deleted.rows_affected() > 0
        };

        tx.commit().await?;
        Ok(Ok(DirectPairVisibilityOutcome {
            hidden,
            changed,
            unread_cleared,
            unstarred,
        }))
    }
}

impl DirectPairReadModel for SqliteDirectPairReadModel {
    async fn list_direct_pairs(
        &self,
        viewer: &UserId,
    ) -> Result<DirectPairList, PersistenceFailure> {
        self.list_transaction(viewer)
            .await
            .map_err(PersistenceFailure::from_source)
    }
}

impl DirectPairVisibilityPort for SqliteDirectPairReadModel {
    async fn set_direct_pair_hidden(
        &self,
        viewer: &UserId,
        conversation: &ConversationId,
        hidden: bool,
    ) -> Result<Result<DirectPairVisibilityOutcome, DirectPairVisibilityRefusal>, PersistenceFailure>
    {
        self.set_hidden_transaction(viewer, conversation, hidden)
            .await
            .map_err(PersistenceFailure::from_source)
    }
}

#[derive(Clone)]
pub(crate) struct PairEvidence {
    conversation: ConversationId,
    a: Endpoint,
    b: Endpoint,
    created_at_ms: i64,
}

impl PairEvidence {
    pub(crate) fn decode(row: &sqlx::sqlite::SqliteRow) -> Result<Self, DirectPairReadError> {
        Ok(Self {
            conversation: conversation_id(row.try_get("id")?, "conversations.id")?,
            a: Endpoint::decode(
                row.try_get("endpoint_a_kind")?,
                row.try_get("endpoint_a_id")?,
                row.try_get("endpoint_a_deleted_at")?,
                "conversations.endpoint_a_id",
            )?,
            b: Endpoint::decode(
                row.try_get("endpoint_b_kind")?,
                row.try_get("endpoint_b_id")?,
                row.try_get("endpoint_b_deleted_at")?,
                "conversations.endpoint_b_id",
            )?,
            created_at_ms: row.try_get("created_at")?,
        })
    }

    fn endpoints(&self) -> [&Endpoint; 2] {
        [&self.a, &self.b]
    }

    /// The conversation this pair names. `pub(crate)`: the agent-audit chats list
    /// reuses this pair decode + counterpart resolution for its direct-pair arm.
    pub(crate) fn conversation(&self) -> &ConversationId {
        &self.conversation
    }

    /// The pair's creation instant in ms — the audit list's `created_at` and part of
    /// its sort key.
    pub(crate) fn created_at_ms(&self) -> i64 {
        self.created_at_ms
    }

    /// Both endpoints, so the audit arm can compute the survivor read-only fact the
    /// same way the DM list does.
    pub(crate) fn both_endpoints(&self) -> [&Endpoint; 2] {
        self.endpoints()
    }

    /// The endpoint that is NOT the audited agent. Exactly one endpoint must name the
    /// agent; a pair where both or neither do is a decode defect — never a guessed
    /// counterpart — so it fails closed, mirroring the TS `resolveCounterpart` match
    /// count.
    pub(crate) fn counterpart_of_agent(
        &self,
        agent: &AgentId,
    ) -> Result<&Endpoint, DirectPairReadError> {
        let a_is_agent = matches!(&self.a.identity, PrincipalIdentity::Agent(id) if id == agent);
        let b_is_agent = matches!(&self.b.identity, PrincipalIdentity::Agent(id) if id == agent);
        match (a_is_agent, b_is_agent) {
            (true, false) => Ok(&self.b),
            (false, true) => Ok(&self.a),
            _ => Err(DirectPairReadError::MalformedIdentity {
                field: "conversations.direct_pair_endpoints",
            }),
        }
    }

    pub(crate) fn counterpart(&self, viewer: &UserId) -> Result<Endpoint, DirectPairReadError> {
        let a_is_viewer = matches!(&self.a.identity, PrincipalIdentity::Human(id) if id == viewer);
        let b_is_viewer = matches!(&self.b.identity, PrincipalIdentity::Human(id) if id == viewer);
        match (a_is_viewer, b_is_viewer) {
            (true, false) => Ok(self.b.clone()),
            (false, true) => Ok(self.a.clone()),
            _ => Err(DirectPairReadError::MalformedIdentity {
                field: "conversations.direct_pair_endpoints",
            }),
        }
    }
}

#[derive(Clone)]
pub(crate) struct Endpoint {
    identity: PrincipalIdentity,
    deleted_at_ms: Option<i64>,
}

impl Endpoint {
    fn decode(
        kind: String,
        id: String,
        deleted_at_ms: Option<i64>,
        field: &'static str,
    ) -> Result<Self, DirectPairReadError> {
        let identity = match kind.as_str() {
            "human" => PrincipalIdentity::Human(
                UserId::parse(id).map_err(|_| DirectPairReadError::MalformedIdentity { field })?,
            ),
            "agent" => PrincipalIdentity::Agent(
                AgentId::parse(id).map_err(|_| DirectPairReadError::MalformedIdentity { field })?,
            ),
            _ => return Err(DirectPairReadError::UnknownEndpointKind),
        };
        Ok(Self {
            identity,
            deleted_at_ms,
        })
    }

    /// Whether this endpoint carries a deletion tombstone. `pub(crate)`: the audit
    /// direct-pair arm folds this into the survivor read-only fact.
    pub(crate) fn is_deleted(&self) -> bool {
        self.deleted_at_ms.is_some()
    }
}

#[derive(Default)]
pub(crate) struct LivePrincipals {
    agents: HashMap<String, LivePrincipal>,
    users: HashMap<String, LivePrincipal>,
}

#[derive(Clone)]
struct LivePrincipal {
    name: String,
    display_name: String,
    avatar: Option<AvatarRevision>,
    runtime: Option<RuntimeKind>,
    allows_direct_messages: bool,
}

impl LivePrincipals {
    pub(crate) async fn load(
        tx: &mut Transaction<'_, Sqlite>,
        pairs: &[PairEvidence],
    ) -> Result<Self, DirectPairReadError> {
        let mut agent_ids = Vec::new();
        let mut user_ids = Vec::new();
        for endpoint in pairs.iter().flat_map(PairEvidence::endpoints) {
            match &endpoint.identity {
                PrincipalIdentity::Agent(id) => agent_ids.push(id.as_str()),
                PrincipalIdentity::Human(id) => user_ids.push(id.as_str()),
            }
        }
        agent_ids.sort_unstable();
        agent_ids.dedup();
        user_ids.sort_unstable();
        user_ids.dedup();

        let mut live = Self::default();
        if !agent_ids.is_empty() {
            let requested = serde_json::to_string(&agent_ids)?;
            for row in sqlx::query(SELECT_AGENTS)
                .bind(requested)
                .fetch_all(&mut **tx)
                .observe(silverhand_backend_observability::operation_span!(
                    "db.principals.agents"
                ))
                .await?
            {
                let id: String = row.try_get("id")?;
                let runtime: String = row.try_get("runtime")?;
                let runtime =
                    RuntimeKind::parse(&runtime).ok_or(DirectPairReadError::UnknownRuntime)?;
                live.agents.insert(id, live_principal(&row, Some(runtime))?);
            }
        }
        if !user_ids.is_empty() {
            let requested = serde_json::to_string(&user_ids)?;
            for row in sqlx::query(SELECT_USERS)
                .bind(requested)
                .fetch_all(&mut **tx)
                .observe(silverhand_backend_observability::operation_span!(
                    "db.principals.users"
                ))
                .await?
            {
                let id: String = row.try_get("id")?;
                live.users.insert(id, live_principal(&row, None)?);
            }
        }
        Ok(live)
    }

    /// Whether this live endpoint supports DM writes. The audit projection shares
    /// this rule; conversation-scoped agents remain visible but read-only.
    pub(crate) fn allows_direct_messages(&self, endpoint: &Endpoint) -> bool {
        match &endpoint.identity {
            PrincipalIdentity::Agent(id) => self
                .agents
                .get(id.as_str())
                .is_some_and(|p| p.allows_direct_messages),
            PrincipalIdentity::Human(id) => self.users.contains_key(id.as_str()),
        }
    }

    pub(crate) fn counterpart(
        &self,
        endpoint: &Endpoint,
    ) -> Result<DirectPairCounterpart, DirectPairReadError> {
        if endpoint.deleted_at_ms.is_some() {
            return Ok(DirectPairCounterpart::deleted(endpoint.identity.clone()));
        }
        let principal = match &endpoint.identity {
            PrincipalIdentity::Agent(id) => self.agents.get(id.as_str()),
            PrincipalIdentity::Human(id) => self.users.get(id.as_str()),
        };
        let Some(principal) = principal else {
            return Ok(DirectPairCounterpart::deleted(endpoint.identity.clone()));
        };
        match &endpoint.identity {
            PrincipalIdentity::Agent(id) => Ok(DirectPairCounterpart::active_agent(
                id.clone(),
                principal.name.clone(),
                principal.display_name.clone(),
                principal.avatar,
                principal
                    .runtime
                    .ok_or(DirectPairReadError::UnknownRuntime)?,
            )),
            PrincipalIdentity::Human(id) => Ok(DirectPairCounterpart::active_human(
                id.clone(),
                principal.name.clone(),
                principal.display_name.clone(),
                principal.avatar,
            )),
        }
    }
}

fn live_principal(
    row: &sqlx::sqlite::SqliteRow,
    runtime: Option<RuntimeKind>,
) -> Result<LivePrincipal, DirectPairReadError> {
    let avatar_storage_key: Option<String> = row.try_get("avatar_storage_key")?;
    let updated_at: i64 = row.try_get("updated_at")?;
    Ok(LivePrincipal {
        name: row.try_get("name")?,
        display_name: row.try_get("display_name")?,
        avatar: avatar_storage_key
            .as_deref()
            .filter(|key| !key.is_empty())
            .map(|_| AvatarRevision::at(updated_at)),
        runtime,
        allows_direct_messages: runtime.is_none()
            || row.try_get::<String, _>("session_scope")? == "agent",
    })
}

fn conversation_id(
    raw: String,
    field: &'static str,
) -> Result<ConversationId, DirectPairReadError> {
    ConversationId::parse(raw).map_err(|_| DirectPairReadError::MalformedIdentity { field })
}
