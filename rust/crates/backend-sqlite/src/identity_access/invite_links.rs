//! SQLite adapter for [`InviteLinkStore`] (#task:3355).
//!
//! All state transitions run inside `BEGIN IMMEDIATE` transactions with in-lock
//! re-verification of workspace/channel eligibility, actor role, revocation,
//! expiry, and usage caps.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use silverhand_backend_core::{
    conversation_messaging::messaging::AvatarRevision,
    foundation::{
        identity::{ConversationId, UserId, WorkspaceId},
        persistence::PersistenceFailure,
    },
    host_runtime::environment::{EntropySource, OsEntropy},
    identity_access::{
        access::{WorkspaceRole, role_governs_workspace},
        invite_links::{
            InviteAcceptance, InviteCode, InviteCreateRequest, InviteFailure, InviteFieldEdit,
            InviteLinkRecord, InviteLinkStore, InviteListFilter, InviteManageRefusal, InvitePatch,
            InvitePreview, InviteScopeKind,
        },
    },
};
use sqlx::{Row, Sqlite, SqliteConnection, Transaction};
use thiserror::Error;

use crate::{
    conversation_messaging::messaging::collaboration::membership::seed_human_entry,
    foundation::database::SqliteDatabase,
};

const WRITE_BEGIN: &str = "BEGIN IMMEDIATE";
const INVITE_ID_BYTES: usize = 12;
const INVITE_CODE_BYTES: usize = 16; // 128-bit opaque random code → 22 URL-safe chars
const ALLOCATION_ATTEMPTS: usize = 8;

#[derive(Debug, Error)]
enum StoreError {
    #[error("database operation failed")]
    Sql(#[from] sqlx::Error),
    #[error("secure random source failed")]
    Entropy(#[source] Box<dyn std::error::Error + Send + Sync>),
    #[error("stored invite column {0} is malformed")]
    Corrupt(&'static str),
    #[error("could not allocate unique invite identifier")]
    AllocationExhausted,
}

fn failure(err: impl Into<StoreError>) -> PersistenceFailure {
    PersistenceFailure::from_source(err.into())
}

#[derive(Clone)]
pub struct SqliteInviteLinkStore<E = OsEntropy> {
    pool: SqliteDatabase,
    entropy: E,
}

impl SqliteInviteLinkStore<OsEntropy> {
    pub fn from_pool(pool: impl Into<SqliteDatabase>) -> Self {
        Self::from_pool_with_entropy(pool, OsEntropy)
    }
}

impl<E> SqliteInviteLinkStore<E>
where
    E: EntropySource,
{
    pub fn from_pool_with_entropy(pool: impl Into<SqliteDatabase>, entropy: E) -> Self {
        Self {
            pool: pool.into(),
            entropy,
        }
    }

    fn random_token(&self, byte_len: usize) -> Result<String, StoreError> {
        let mut bytes = vec![0u8; byte_len];
        self.entropy
            .fill(&mut bytes)
            .map_err(|err| StoreError::Entropy(Box::new(err)))?;
        Ok(URL_SAFE_NO_PAD.encode(&bytes))
    }
}

async fn workspace_is_active_regular(
    conn: &mut SqliteConnection,
    workspace_id: &WorkspaceId,
) -> Result<bool, PersistenceFailure> {
    let row = sqlx::query("SELECT owner_agent_id, archived_at FROM workspaces WHERE id = ?")
        .bind(workspace_id.as_str())
        .fetch_optional(&mut *conn)
        .await
        .map_err(failure)?;
    let Some(row) = row else {
        return Ok(false);
    };
    let owner_agent_id: Option<String> = row.try_get("owner_agent_id").map_err(failure)?;
    let archived_at: Option<i64> = row.try_get("archived_at").map_err(failure)?;
    Ok(owner_agent_id.is_none() && archived_at.is_none())
}

async fn actor_workspace_role(
    conn: &mut SqliteConnection,
    workspace_id: &WorkspaceId,
    actor: &UserId,
) -> Result<Option<WorkspaceRole>, PersistenceFailure> {
    let raw: Option<String> =
        sqlx::query_scalar("SELECT role FROM workspace_users WHERE workspace_id = ? AND user_id = ?")
            .bind(workspace_id.as_str())
            .bind(actor.as_str())
            .fetch_optional(&mut *conn)
            .await
            .map_err(failure)?;
    Ok(raw.as_deref().and_then(WorkspaceRole::parse))
}

async fn channel_is_invitable_by_actor(
    conn: &mut SqliteConnection,
    workspace_id: &WorkspaceId,
    conversation_id: &ConversationId,
    actor: &UserId,
) -> Result<bool, PersistenceFailure> {
    let row = sqlx::query(
        "SELECT workspace_id, placement_kind, roster_policy, visibility, archived_at \
         FROM conversations WHERE id = ?",
    )
    .bind(conversation_id.as_str())
    .fetch_optional(&mut *conn)
    .await
    .map_err(failure)?;
    let Some(row) = row else {
        return Ok(false);
    };
    let ws: Option<String> = row.try_get("workspace_id").map_err(failure)?;
    let placement: String = row.try_get("placement_kind").map_err(failure)?;
    let roster: String = row.try_get("roster_policy").map_err(failure)?;
    let visibility: String = row.try_get("visibility").map_err(failure)?;
    let archived_at: Option<i64> = row.try_get("archived_at").map_err(failure)?;
    if ws.as_deref() != Some(workspace_id.as_str())
        || placement != "workspace"
        || roster != "open"
        || archived_at.is_some()
    {
        return Ok(false);
    }
    if visibility == "private" {
        let is_member: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM conversation_users WHERE conversation_id = ? AND user_id = ?)",
        )
        .bind(conversation_id.as_str())
        .bind(actor.as_str())
        .fetch_one(&mut *conn)
        .await
        .map_err(failure)?;
        if !is_member {
            return Ok(false);
        }
    }
    Ok(true)
}

const SELECT_INVITE_BY_ID: &str = "\
SELECT i.id, i.code, i.scope_kind, i.workspace_id, i.conversation_id, \
       i.created_by_user_id, u.display_name AS created_by_display_name, \
       i.max_uses, i.use_count, i.expires_at, i.revoked_at, i.created_at, i.updated_at \
  FROM invite_links i \
  LEFT JOIN users u ON u.id = i.created_by_user_id \
 WHERE i.id = ? AND i.workspace_id = ?";

const SELECT_WORKSPACE_INVITES_ACTIVE: &str = "\
SELECT i.id, i.code, i.scope_kind, i.workspace_id, i.conversation_id, \
       i.created_by_user_id, u.display_name AS created_by_display_name, \
       i.max_uses, i.use_count, i.expires_at, i.revoked_at, i.created_at, i.updated_at \
  FROM invite_links i \
  LEFT JOIN users u ON u.id = i.created_by_user_id \
 WHERE i.workspace_id = ? AND i.scope_kind = 'workspace' AND i.revoked_at IS NULL \
 ORDER BY i.created_at DESC, i.id DESC";

const SELECT_WORKSPACE_INVITES_ALL: &str = "\
SELECT i.id, i.code, i.scope_kind, i.workspace_id, i.conversation_id, \
       i.created_by_user_id, u.display_name AS created_by_display_name, \
       i.max_uses, i.use_count, i.expires_at, i.revoked_at, i.created_at, i.updated_at \
  FROM invite_links i \
  LEFT JOIN users u ON u.id = i.created_by_user_id \
 WHERE i.workspace_id = ? AND i.scope_kind = 'workspace' \
 ORDER BY i.created_at DESC, i.id DESC";

const SELECT_CONVERSATION_INVITES_ACTIVE: &str = "\
SELECT i.id, i.code, i.scope_kind, i.workspace_id, i.conversation_id, \
       i.created_by_user_id, u.display_name AS created_by_display_name, \
       i.max_uses, i.use_count, i.expires_at, i.revoked_at, i.created_at, i.updated_at \
  FROM invite_links i \
  LEFT JOIN users u ON u.id = i.created_by_user_id \
 WHERE i.workspace_id = ? AND i.scope_kind = 'conversation' AND i.conversation_id = ? AND i.revoked_at IS NULL \
 ORDER BY i.created_at DESC, i.id DESC";

const SELECT_CONVERSATION_INVITES_ALL: &str = "\
SELECT i.id, i.code, i.scope_kind, i.workspace_id, i.conversation_id, \
       i.created_by_user_id, u.display_name AS created_by_display_name, \
       i.max_uses, i.use_count, i.expires_at, i.revoked_at, i.created_at, i.updated_at \
  FROM invite_links i \
  LEFT JOIN users u ON u.id = i.created_by_user_id \
 WHERE i.workspace_id = ? AND i.scope_kind = 'conversation' AND i.conversation_id = ? \
 ORDER BY i.created_at DESC, i.id DESC";

fn decode_invite_record(row: &sqlx::sqlite::SqliteRow) -> Result<InviteLinkRecord, PersistenceFailure> {
    let raw_code: String = row.try_get("code").map_err(failure)?;
    let code = InviteCode::parse(&raw_code).map_err(|()| failure(StoreError::Corrupt("code")))?;
    let raw_scope: String = row.try_get("scope_kind").map_err(failure)?;
    let scope_kind =
        InviteScopeKind::parse(&raw_scope).ok_or_else(|| failure(StoreError::Corrupt("scope_kind")))?;
    let raw_ws: String = row.try_get("workspace_id").map_err(failure)?;
    let workspace_id =
        WorkspaceId::parse(raw_ws).map_err(|_| failure(StoreError::Corrupt("workspace_id")))?;
    let raw_conv: Option<String> = row.try_get("conversation_id").map_err(failure)?;
    let conversation_id = match raw_conv {
        Some(v) => {
            Some(ConversationId::parse(v).map_err(|_| failure(StoreError::Corrupt("conversation_id")))?)
        }
        None => None,
    };
    let raw_creator: Option<String> = row.try_get("created_by_user_id").map_err(failure)?;
    let created_by_user_id = match raw_creator {
        Some(v) => Some(
            UserId::parse(v).map_err(|_| failure(StoreError::Corrupt("created_by_user_id")))?,
        ),
        None => None,
    };
    Ok(InviteLinkRecord {
        id: row.try_get("id").map_err(failure)?,
        code,
        scope_kind,
        workspace_id,
        conversation_id,
        created_by_user_id,
        created_by_display_name: row.try_get("created_by_display_name").map_err(failure)?,
        max_uses: row.try_get("max_uses").map_err(failure)?,
        use_count: row.try_get("use_count").map_err(failure)?,
        expires_at: row.try_get("expires_at").map_err(failure)?,
        revoked_at: row.try_get("revoked_at").map_err(failure)?,
        created_at: row.try_get("created_at").map_err(failure)?,
        updated_at: row.try_get("updated_at").map_err(failure)?,
    })
}

async fn load_invite_by_id(
    conn: &mut SqliteConnection,
    workspace_id: &WorkspaceId,
    invite_id: &str,
) -> Result<Option<InviteLinkRecord>, PersistenceFailure> {
    let row = sqlx::query(SELECT_INVITE_BY_ID)
        .bind(invite_id)
        .bind(workspace_id.as_str())
        .fetch_optional(&mut *conn)
        .await
        .map_err(failure)?;
    row.as_ref().map(decode_invite_record).transpose()
}

struct LoadedRedemptionRow {
    id: String,
    scope_kind: InviteScopeKind,
    workspace_id: WorkspaceId,
    conversation_id: Option<ConversationId>,
    max_uses: Option<i64>,
    use_count: i64,
    expires_at: Option<i64>,
    revoked_at: Option<i64>,
    ws_owner_agent_id: Option<String>,
    ws_archived_at: Option<i64>,
    conv_workspace_id: Option<String>,
    conv_placement_kind: Option<String>,
    conv_roster_policy: Option<String>,
    conv_archived_at: Option<i64>,
}

async fn load_redemption_row(
    conn: &mut SqliteConnection,
    code: &InviteCode,
) -> Result<Option<LoadedRedemptionRow>, PersistenceFailure> {
    let row = sqlx::query(
        "SELECT i.id, i.scope_kind, i.workspace_id, i.conversation_id, \
                i.max_uses, i.use_count, i.expires_at, i.revoked_at, \
                w.owner_agent_id AS ws_owner_agent_id, w.archived_at AS ws_archived_at, \
                c.workspace_id AS conv_workspace_id, c.placement_kind AS conv_placement_kind, \
                c.roster_policy AS conv_roster_policy, c.archived_at AS conv_archived_at \
           FROM invite_links i \
           JOIN workspaces w ON w.id = i.workspace_id \
           LEFT JOIN conversations c ON c.id = i.conversation_id \
          WHERE i.code = ?",
    )
    .bind(code.as_str())
    .fetch_optional(&mut *conn)
    .await
    .map_err(failure)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let raw_scope: String = row.try_get("scope_kind").map_err(failure)?;
    let scope_kind = InviteScopeKind::parse(&raw_scope)
        .ok_or_else(|| failure(StoreError::Corrupt("scope_kind")))?;
    let raw_ws: String = row.try_get("workspace_id").map_err(failure)?;
    let workspace_id =
        WorkspaceId::parse(raw_ws).map_err(|_| failure(StoreError::Corrupt("workspace_id")))?;
    let raw_conv: Option<String> = row.try_get("conversation_id").map_err(failure)?;
    let conversation_id = match raw_conv {
        Some(v) => Some(
            ConversationId::parse(v).map_err(|_| failure(StoreError::Corrupt("conversation_id")))?,
        ),
        None => None,
    };
    Ok(Some(LoadedRedemptionRow {
        id: row.try_get("id").map_err(failure)?,
        scope_kind,
        workspace_id,
        conversation_id,
        max_uses: row.try_get("max_uses").map_err(failure)?,
        use_count: row.try_get("use_count").map_err(failure)?,
        expires_at: row.try_get("expires_at").map_err(failure)?,
        revoked_at: row.try_get("revoked_at").map_err(failure)?,
        ws_owner_agent_id: row.try_get("ws_owner_agent_id").map_err(failure)?,
        ws_archived_at: row.try_get("ws_archived_at").map_err(failure)?,
        conv_workspace_id: row.try_get("conv_workspace_id").map_err(failure)?,
        conv_placement_kind: row.try_get("conv_placement_kind").map_err(failure)?,
        conv_roster_policy: row.try_get("conv_roster_policy").map_err(failure)?,
        conv_archived_at: row.try_get("conv_archived_at").map_err(failure)?,
    }))
}

fn validate_redemption_row(
    row: &LoadedRedemptionRow,
    now_ms: i64,
    check_max_uses: bool,
) -> Result<(), InviteFailure> {
    if row.revoked_at.is_some() {
        return Err(InviteFailure::Revoked);
    }
    if row.expires_at.is_some_and(|exp| now_ms >= exp) {
        return Err(InviteFailure::Expired);
    }
    if row.ws_owner_agent_id.is_some() || row.ws_archived_at.is_some() {
        return Err(InviteFailure::TargetUnavailable);
    }
    if row.scope_kind == InviteScopeKind::Conversation {
        let valid_conv = row.conversation_id.is_some()
            && row.conv_workspace_id.as_deref() == Some(row.workspace_id.as_str())
            && row.conv_placement_kind.as_deref() == Some("workspace")
            && row.conv_roster_policy.as_deref() == Some("open")
            && row.conv_archived_at.is_none();
        if !valid_conv {
            return Err(InviteFailure::TargetUnavailable);
        }
    }
    if check_max_uses && row.max_uses.is_some_and(|limit| row.use_count >= limit) {
        return Err(InviteFailure::Exhausted);
    }
    Ok(())
}

/// Redeem an invite inside an already-open `BEGIN IMMEDIATE` transaction.
/// Used by both `accept_invite` (existing user) and `SqliteHumanRegistration` (atomic signup+join).
pub(crate) async fn redeem_invite_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    actor: &UserId,
    code: &InviteCode,
    now_ms: i64,
) -> Result<Result<InviteAcceptance, InviteFailure>, PersistenceFailure> {
    let Some(row) = load_redemption_row(&mut *tx, code).await? else {
        return Ok(Err(InviteFailure::NotFound));
    };

    // Check revocation, expiry, and target health first (independent of max_uses so an existing
    // member still gets idempotent entry even if the link hit max_uses afterward, unless revoked/expired).
    if let Err(err) = validate_redemption_row(&row, now_ms, false) {
        return Ok(Err(err));
    }

    let already_in_ws: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM workspace_users WHERE workspace_id = ? AND user_id = ?)",
    )
    .bind(row.workspace_id.as_str())
    .bind(actor.as_str())
    .fetch_one(&mut **tx)
    .await
    .map_err(failure)?;

    let already_in_conv: bool = match (&row.scope_kind, &row.conversation_id) {
        (InviteScopeKind::Conversation, Some(cid)) => sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM conversation_users WHERE conversation_id = ? AND user_id = ?)",
        )
        .bind(cid.as_str())
        .bind(actor.as_str())
        .fetch_one(&mut **tx)
        .await
        .map_err(failure)?,
        _ => false,
    };

    let already_member = match row.scope_kind {
        InviteScopeKind::Workspace => already_in_ws,
        InviteScopeKind::Conversation => already_in_conv,
    };

    if already_member {
        // Ensure parent workspace row exists in case a legacy channel membership lacked one.
        let mut workspace_enrolled = false;
        if !already_in_ws {
            let res = sqlx::query(
                "INSERT OR IGNORE INTO workspace_users (workspace_id, user_id, joined_at, role) \
                 VALUES (?, ?, ?, 'member')",
            )
            .bind(row.workspace_id.as_str())
            .bind(actor.as_str())
            .bind(now_ms)
            .execute(&mut **tx)
            .await
            .map_err(failure)?;
            workspace_enrolled = res.rows_affected() > 0;
        }
        return Ok(Ok(InviteAcceptance {
            scope_kind: row.scope_kind,
            workspace_id: row.workspace_id,
            conversation_id: row.conversation_id,
            already_member: true,
            workspace_enrolled,
            conversation_enrolled: false,
        }));
    }

    // Not yet a member → enforce usage cap before enrolling.
    if let Err(err) = validate_redemption_row(&row, now_ms, true) {
        return Ok(Err(err));
    }

    let ws_res = sqlx::query(
        "INSERT OR IGNORE INTO workspace_users (workspace_id, user_id, joined_at, role) \
         VALUES (?, ?, ?, 'member')",
    )
    .bind(row.workspace_id.as_str())
    .bind(actor.as_str())
    .bind(now_ms)
    .execute(&mut **tx)
    .await
    .map_err(failure)?;
    let workspace_enrolled = ws_res.rows_affected() > 0;

    let mut conversation_enrolled = false;
    if let (InviteScopeKind::Conversation, Some(cid)) = (row.scope_kind, &row.conversation_id) {
        let conv_res = sqlx::query(
            "INSERT OR IGNORE INTO conversation_users (conversation_id, user_id, joined_at) \
             VALUES (?, ?, ?)",
        )
        .bind(cid.as_str())
        .bind(actor.as_str())
        .bind(now_ms)
        .execute(&mut **tx)
        .await
        .map_err(failure)?;
        conversation_enrolled = conv_res.rows_affected() > 0;
        if conversation_enrolled {
            seed_human_entry(&mut *tx, cid, actor, now_ms).await?;
        }
    }

    sqlx::query("UPDATE invite_links SET use_count = use_count + 1, updated_at = ? WHERE id = ?")
        .bind(now_ms)
        .bind(&row.id)
        .execute(&mut **tx)
        .await
        .map_err(failure)?;

    Ok(Ok(InviteAcceptance {
        scope_kind: row.scope_kind,
        workspace_id: row.workspace_id,
        conversation_id: row.conversation_id,
        already_member: false,
        workspace_enrolled,
        conversation_enrolled,
    }))
}

/// Pre-validate an invite inside an open `BEGIN IMMEDIATE` transaction before creating a new user.
pub(crate) async fn check_invite_redeemable_for_new_user_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    code: &InviteCode,
    now_ms: i64,
) -> Result<Result<(), InviteFailure>, PersistenceFailure> {
    let Some(row) = load_redemption_row(&mut *tx, code).await? else {
        return Ok(Err(InviteFailure::NotFound));
    };
    Ok(validate_redemption_row(&row, now_ms, true))
}

impl<E> InviteLinkStore for SqliteInviteLinkStore<E>
where
    E: EntropySource + Clone + 'static,
{
    async fn create_invite(
        &self,
        actor: &UserId,
        request: InviteCreateRequest,
        now_ms: i64,
    ) -> Result<Result<InviteLinkRecord, InviteManageRefusal>, PersistenceFailure> {
        if let Some(max) = request.max_uses
            && max < 1
        {
            return Ok(Err(InviteManageRefusal::InvalidInput));
        }
        if let Some(exp) = request.expires_at
            && exp <= 0
        {
            return Ok(Err(InviteManageRefusal::InvalidInput));
        }

        let mut tx = self.pool.begin_with(WRITE_BEGIN).await.map_err(failure)?;
        if !workspace_is_active_regular(&mut tx, &request.workspace_id).await? {
            return Ok(Err(InviteManageRefusal::WorkspaceNotFound));
        }
        let role = actor_workspace_role(&mut tx, &request.workspace_id, actor).await?;
        if !role_governs_workspace(role) {
            return Ok(Err(InviteManageRefusal::Forbidden));
        }

        let scope_kind = if let Some(cid) = &request.conversation_id {
            if !channel_is_invitable_by_actor(&mut tx, &request.workspace_id, cid, actor).await? {
                return Ok(Err(InviteManageRefusal::ConversationNotFound));
            }
            InviteScopeKind::Conversation
        } else {
            InviteScopeKind::Workspace
        };

        let mut inserted_id: Option<String> = None;
        for _ in 0..ALLOCATION_ATTEMPTS {
            let id = self.random_token(INVITE_ID_BYTES).map_err(failure)?;
            let code = self.random_token(INVITE_CODE_BYTES).map_err(failure)?;
            let res = sqlx::query(
                "INSERT INTO invite_links \
                 (id, code, scope_kind, workspace_id, conversation_id, created_by_user_id, \
                  max_uses, use_count, expires_at, revoked_at, revoked_by_user_id, created_at, updated_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, ?, ?)",
            )
            .bind(&id)
            .bind(&code)
            .bind(scope_kind.as_str())
            .bind(request.workspace_id.as_str())
            .bind(request.conversation_id.as_ref().map(ConversationId::as_str))
            .bind(actor.as_str())
            .bind(request.max_uses)
            .bind(request.expires_at)
            .bind(now_ms)
            .bind(now_ms)
            .execute(&mut *tx)
            .await;

            match res {
                Ok(_) => {
                    inserted_id = Some(id);
                    break;
                }
                Err(sqlx::Error::Database(db))
                    if db.message().contains("UNIQUE constraint failed: invite_links.id")
                        || db
                            .message()
                            .contains("UNIQUE constraint failed: invite_links.code") =>
                {
                    continue;
                }
                Err(err) => return Err(failure(err)),
            }
        }

        let id = inserted_id.ok_or_else(|| failure(StoreError::AllocationExhausted))?;
        let record = load_invite_by_id(&mut tx, &request.workspace_id, &id)
            .await?
            .ok_or_else(|| failure(StoreError::Corrupt("inserted invite missing")))?;
        tx.commit().await.map_err(failure)?;
        Ok(Ok(record))
    }

    async fn list_invites(
        &self,
        actor: &UserId,
        workspace_id: &WorkspaceId,
        filter: InviteListFilter,
    ) -> Result<Result<Vec<InviteLinkRecord>, InviteManageRefusal>, PersistenceFailure> {
        let mut conn = self.pool.acquire().await.map_err(failure)?;
        if !workspace_is_active_regular(&mut conn, workspace_id).await? {
            return Ok(Err(InviteManageRefusal::WorkspaceNotFound));
        }
        let role = actor_workspace_role(&mut conn, workspace_id, actor).await?;
        if !role_governs_workspace(role) {
            return Ok(Err(InviteManageRefusal::Forbidden));
        }

        let rows = if let Some(cid) = &filter.conversation_id {
            if !channel_is_invitable_by_actor(&mut conn, workspace_id, cid, actor).await? {
                return Ok(Err(InviteManageRefusal::ConversationNotFound));
            }
            let sql = if filter.include_revoked {
                SELECT_CONVERSATION_INVITES_ALL
            } else {
                SELECT_CONVERSATION_INVITES_ACTIVE
            };
            sqlx::query(sql)
                .bind(workspace_id.as_str())
                .bind(cid.as_str())
                .fetch_all(&mut *conn)
                .await
                .map_err(failure)?
        } else {
            let sql = if filter.include_revoked {
                SELECT_WORKSPACE_INVITES_ALL
            } else {
                SELECT_WORKSPACE_INVITES_ACTIVE
            };
            sqlx::query(sql)
                .bind(workspace_id.as_str())
                .fetch_all(&mut *conn)
                .await
                .map_err(failure)?
        };

        let mut records = Vec::with_capacity(rows.len());
        for row in &rows {
            records.push(decode_invite_record(row)?);
        }
        Ok(Ok(records))
    }

    async fn update_invite(
        &self,
        actor: &UserId,
        workspace_id: &WorkspaceId,
        invite_id: &str,
        patch: InvitePatch,
        now_ms: i64,
    ) -> Result<Result<InviteLinkRecord, InviteManageRefusal>, PersistenceFailure> {
        if let InviteFieldEdit::Set(max) = patch.max_uses
            && max < 1
        {
            return Ok(Err(InviteManageRefusal::InvalidInput));
        }
        if let InviteFieldEdit::Set(exp) = patch.expires_at
            && exp <= 0
        {
            return Ok(Err(InviteManageRefusal::InvalidInput));
        }

        let mut tx = self.pool.begin_with(WRITE_BEGIN).await.map_err(failure)?;
        if !workspace_is_active_regular(&mut tx, workspace_id).await? {
            return Ok(Err(InviteManageRefusal::WorkspaceNotFound));
        }
        let role = actor_workspace_role(&mut tx, workspace_id, actor).await?;
        if !role_governs_workspace(role) {
            return Ok(Err(InviteManageRefusal::Forbidden));
        }

        let Some(existing) = load_invite_by_id(&mut tx, workspace_id, invite_id).await? else {
            return Ok(Err(InviteManageRefusal::InviteNotFound));
        };
        if let Some(cid) = &existing.conversation_id
            && !channel_is_invitable_by_actor(&mut tx, workspace_id, cid, actor).await?
        {
            return Ok(Err(InviteManageRefusal::InviteNotFound));
        }
        if existing.revoked_at.is_some() {
            return Ok(Err(InviteManageRefusal::AlreadyRevoked));
        }

        let next_expires_at = match patch.expires_at {
            InviteFieldEdit::Unchanged => existing.expires_at,
            InviteFieldEdit::Clear => None,
            InviteFieldEdit::Set(val) => Some(val),
        };
        let next_max_uses = match patch.max_uses {
            InviteFieldEdit::Unchanged => existing.max_uses,
            InviteFieldEdit::Clear => None,
            InviteFieldEdit::Set(val) => Some(val),
        };

        sqlx::query(
            "UPDATE invite_links SET expires_at = ?, max_uses = ?, updated_at = ? \
             WHERE id = ? AND workspace_id = ?",
        )
        .bind(next_expires_at)
        .bind(next_max_uses)
        .bind(now_ms)
        .bind(invite_id)
        .bind(workspace_id.as_str())
        .execute(&mut *tx)
        .await
        .map_err(failure)?;

        let updated = load_invite_by_id(&mut tx, workspace_id, invite_id)
            .await?
            .ok_or_else(|| failure(StoreError::Corrupt("updated invite missing")))?;
        tx.commit().await.map_err(failure)?;
        Ok(Ok(updated))
    }

    async fn revoke_invite(
        &self,
        actor: &UserId,
        workspace_id: &WorkspaceId,
        invite_id: &str,
        now_ms: i64,
    ) -> Result<Result<InviteLinkRecord, InviteManageRefusal>, PersistenceFailure> {
        let mut tx = self.pool.begin_with(WRITE_BEGIN).await.map_err(failure)?;
        if !workspace_is_active_regular(&mut tx, workspace_id).await? {
            return Ok(Err(InviteManageRefusal::WorkspaceNotFound));
        }
        let role = actor_workspace_role(&mut tx, workspace_id, actor).await?;
        if !role_governs_workspace(role) {
            return Ok(Err(InviteManageRefusal::Forbidden));
        }

        let Some(existing) = load_invite_by_id(&mut tx, workspace_id, invite_id).await? else {
            return Ok(Err(InviteManageRefusal::InviteNotFound));
        };
        if let Some(cid) = &existing.conversation_id
            && !channel_is_invitable_by_actor(&mut tx, workspace_id, cid, actor).await?
        {
            return Ok(Err(InviteManageRefusal::InviteNotFound));
        }

        if existing.revoked_at.is_none() {
            sqlx::query(
                "UPDATE invite_links SET revoked_at = ?, revoked_by_user_id = ?, updated_at = ? \
                 WHERE id = ? AND workspace_id = ?",
            )
            .bind(now_ms)
            .bind(actor.as_str())
            .bind(now_ms)
            .bind(invite_id)
            .bind(workspace_id.as_str())
            .execute(&mut *tx)
            .await
            .map_err(failure)?;
        }

        let updated = load_invite_by_id(&mut tx, workspace_id, invite_id)
            .await?
            .ok_or_else(|| failure(StoreError::Corrupt("revoked invite missing")))?;
        tx.commit().await.map_err(failure)?;
        Ok(Ok(updated))
    }

    async fn preview_invite(
        &self,
        code: &InviteCode,
        now_ms: i64,
    ) -> Result<Result<InvitePreview, InviteFailure>, PersistenceFailure> {
        let row = sqlx::query(
            "SELECT i.code, i.scope_kind, i.workspace_id, i.conversation_id, \
                    i.max_uses, i.use_count, i.expires_at, i.revoked_at, \
                    w.name AS ws_name, w.owner_agent_id AS ws_owner_agent_id, w.archived_at AS ws_archived_at, \
                    c.workspace_id AS conv_workspace_id, c.title AS conv_title, c.visibility AS conv_visibility, \
                    c.placement_kind AS conv_placement_kind, c.roster_policy AS conv_roster_policy, \
                    c.archived_at AS conv_archived_at, \
                    u.id AS inviter_user_id, u.display_name AS inviter_display_name, \
                    u.avatar_storage_key AS inviter_avatar_storage_key, \
                    u.updated_at AS inviter_updated_at \
               FROM invite_links i \
               JOIN workspaces w ON w.id = i.workspace_id \
               LEFT JOIN conversations c ON c.id = i.conversation_id \
               LEFT JOIN users u ON u.id = i.created_by_user_id \
              WHERE i.code = ?",
        )
        .bind(code.as_str())
        .fetch_optional(&self.pool)
        .await
        .map_err(failure)?;

        let Some(row) = row else {
            return Ok(Err(InviteFailure::NotFound));
        };

        let raw_scope: String = row.try_get("scope_kind").map_err(failure)?;
        let scope_kind = InviteScopeKind::parse(&raw_scope)
            .ok_or_else(|| failure(StoreError::Corrupt("scope_kind")))?;
        let raw_ws: String = row.try_get("workspace_id").map_err(failure)?;
        let workspace_id = WorkspaceId::parse(raw_ws)
            .map_err(|_| failure(StoreError::Corrupt("workspace_id")))?;
        let raw_conv: Option<String> = row.try_get("conversation_id").map_err(failure)?;
        let conversation_id = match raw_conv {
            Some(v) => Some(
                ConversationId::parse(v)
                    .map_err(|_| failure(StoreError::Corrupt("conversation_id")))?,
            ),
            None => None,
        };

        let validation = LoadedRedemptionRow {
            id: String::new(),
            scope_kind,
            workspace_id: workspace_id.clone(),
            conversation_id: conversation_id.clone(),
            max_uses: row.try_get("max_uses").map_err(failure)?,
            use_count: row.try_get("use_count").map_err(failure)?,
            expires_at: row.try_get("expires_at").map_err(failure)?,
            revoked_at: row.try_get("revoked_at").map_err(failure)?,
            ws_owner_agent_id: row.try_get("ws_owner_agent_id").map_err(failure)?,
            ws_archived_at: row.try_get("ws_archived_at").map_err(failure)?,
            conv_workspace_id: row.try_get("conv_workspace_id").map_err(failure)?,
            conv_placement_kind: row.try_get("conv_placement_kind").map_err(failure)?,
            conv_roster_policy: row.try_get("conv_roster_policy").map_err(failure)?,
            conv_archived_at: row.try_get("conv_archived_at").map_err(failure)?,
        };

        if let Err(err) = validate_redemption_row(&validation, now_ms, true) {
            return Ok(Err(err));
        }

        let raw_code: String = row.try_get("code").map_err(failure)?;
        let parsed_code =
            InviteCode::parse(&raw_code).map_err(|()| failure(StoreError::Corrupt("code")))?;

        let raw_inviter_id: Option<String> = row.try_get("inviter_user_id").map_err(failure)?;
        let inviter_user_id = match raw_inviter_id {
            Some(v) => Some(
                UserId::parse(v).map_err(|_| failure(StoreError::Corrupt("inviter_user_id")))?,
            ),
            None => None,
        };
        let inviter_avatar_key: Option<String> =
            row.try_get("inviter_avatar_storage_key").map_err(failure)?;
        let inviter_updated_at: Option<i64> =
            row.try_get("inviter_updated_at").map_err(failure)?;
        let inviter_avatar = match (inviter_avatar_key.as_deref(), inviter_updated_at) {
            (Some(key), Some(ts)) if !key.is_empty() => Some(AvatarRevision::at(ts)),
            _ => None,
        };

        Ok(Ok(InvitePreview {
            code: parsed_code,
            scope_kind,
            workspace_id,
            workspace_name: row.try_get("ws_name").map_err(failure)?,
            conversation_id,
            conversation_title: row.try_get("conv_title").map_err(failure)?,
            conversation_visibility: row.try_get("conv_visibility").map_err(failure)?,
            inviter_user_id,
            inviter_display_name: row.try_get("inviter_display_name").map_err(failure)?,
            inviter_avatar,
            expires_at: validation.expires_at,
            max_uses: validation.max_uses,
            use_count: validation.use_count,
        }))
    }

    async fn accept_invite(
        &self,
        actor: &UserId,
        code: &InviteCode,
        now_ms: i64,
    ) -> Result<Result<InviteAcceptance, InviteFailure>, PersistenceFailure> {
        let mut tx = self.pool.begin_with(WRITE_BEGIN).await.map_err(failure)?;
        match redeem_invite_in_tx(&mut tx, actor, code, now_ms).await? {
            Ok(accepted) => {
                tx.commit().await.map_err(failure)?;
                Ok(Ok(accepted))
            }
            Err(refusal) => Ok(Err(refusal)),
        }
    }
}
