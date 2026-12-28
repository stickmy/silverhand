//! SQLite store for versioned, multi-file Artifacts (`#task:3383`).
//!
//! All write admissions, sequential `artifact_number` allocations, version bumps,
//! and status transitions happen inside `BEGIN IMMEDIATE` transactions.

use std::collections::{HashMap, HashSet};

use silverhand_backend_core::{
    conversation_messaging::messaging::{
        FromKind,
        alert::AlertReason,
        collaboration::artifact::{
            ARTIFACT_ANCHOR_MAX_BYTES, ARTIFACT_COMMENT_MAX_ATTACHMENTS,
            ARTIFACT_COMMENT_MAX_CHARS, ARTIFACT_COMMENTS_DEFAULT_LIMIT,
            ARTIFACT_COMMENTS_MAX_LIMIT, ARTIFACT_MAX_DRAFTS_PER_ACTOR, ARTIFACT_MAX_FILES,
            ARTIFACT_MAX_TOTAL_BYTES, ArtifactActivityKind, ArtifactActor, ArtifactActorKind,
            ArtifactAgentSelector, ArtifactAlertDispatch, ArtifactChangedFact,
            ArtifactChangedReason, ArtifactCommentMutationOutcome, ArtifactCommentRecord,
            ArtifactCommentState, ArtifactCommentStatus, ArtifactCommentsPageRecord,
            ArtifactCommentsQuery, ArtifactDetailRecord, ArtifactFileInput, ArtifactFileRecord,
            ArtifactFollowOutcome, ArtifactHumanNotice, ArtifactKind, ArtifactNoticeTarget,
            ArtifactPushOutcome, ArtifactResolveCommentsOutcome, ArtifactReviewOutcome,
            ArtifactStatus, ArtifactStorePort, ArtifactStoreRefusal, ArtifactSummaryRecord,
            ArtifactVersionRecord, ArtifactWriteActor, CreateArtifactCommand,
            CreateArtifactCommentCommand, DeleteArtifactCommentCommand, NormalizedRelPath,
            PushArtifactVersionCommand, RenameArtifactCommand, ResolveArtifactCommentCommand,
            ReusableBlobMap, SetArtifactFollowCommand, SettleArtifactCommand,
            SubmitArtifactReviewCommand, UnreadArtifactCommentExcerpt,
            UpdateArtifactCommentCommand, sanitize_notice_inline, validate_artifact_title,
        },
    },
    foundation::{
        blob_store::{BlobStorageKey, StorageKind},
        identity::{AgentId, ConversationId, UserId, WorkspaceId},
        persistence::PersistenceFailure,
    },
};
use sqlx::{Row, Sqlite, Transaction, sqlite::SqliteRow};

use crate::{
    conversation_messaging::messaging::{
        SELECT_AGENT_PARTICIPATES, SELECT_USER_PARTICIPATES,
        authorities::ConversationAuthorityReader,
        author::{AuthorEvidence, resolve_authors},
    },
    foundation::database::SqliteDatabase,
    viewer_read_model::unread_read::CHANNEL_DEFAULT_MODE,
};

#[derive(Clone)]
pub struct SqliteArtifactStore {
    pool: SqliteDatabase,
}

impl SqliteArtifactStore {
    pub fn from_pool(pool: SqliteDatabase) -> Self {
        Self { pool }
    }
}

fn driver(err: sqlx::Error) -> ArtifactStoreRefusal {
    ArtifactStoreRefusal::Persistence(PersistenceFailure::from_source(err))
}

fn corrupt(msg: &'static str) -> ArtifactStoreRefusal {
    ArtifactStoreRefusal::Persistence(PersistenceFailure::from_source(std::io::Error::new(
        std::io::ErrorKind::InvalidData,
        msg,
    )))
}

async fn resolve_actor_name(
    tx: &mut Transaction<'_, Sqlite>,
    kind: ArtifactActorKind,
    id: &str,
) -> Result<String, ArtifactStoreRefusal> {
    let name: Option<String> = match kind {
        ArtifactActorKind::User => sqlx::query_scalar(
            "SELECT COALESCE(NULLIF(display_name, ''), name) FROM users WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(driver)?,
        ArtifactActorKind::Agent => sqlx::query_scalar(
            "SELECT COALESCE(NULLIF(display_name, ''), name) FROM agents WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(driver)?,
    };
    Ok(name.unwrap_or_else(|| id.to_owned()))
}

async fn batch_resolve_actor_names(
    tx: &mut Transaction<'_, Sqlite>,
    actors: &[(ArtifactActorKind, String)],
) -> Result<HashMap<(ArtifactActorKind, String), String>, ArtifactStoreRefusal> {
    let mut user_ids: Vec<&str> = Vec::new();
    let mut agent_ids: Vec<&str> = Vec::new();
    let mut seen_users: HashSet<&str> = HashSet::new();
    let mut seen_agents: HashSet<&str> = HashSet::new();
    for (kind, id) in actors {
        match kind {
            ArtifactActorKind::User => {
                if seen_users.insert(id.as_str()) {
                    user_ids.push(id.as_str());
                }
            }
            ArtifactActorKind::Agent => {
                if seen_agents.insert(id.as_str()) {
                    agent_ids.push(id.as_str());
                }
            }
        }
    }

    let mut map = HashMap::with_capacity(user_ids.len() + agent_ids.len());
    if !user_ids.is_empty() {
        let json = serde_json::to_string(&user_ids).unwrap_or_else(|_| "[]".to_owned());
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT u.id, COALESCE(NULLIF(u.display_name, ''), u.name) \
               FROM json_each(?1) requested \
               JOIN users u ON u.id = requested.value",
        )
        .bind(&json)
        .fetch_all(&mut **tx)
        .await
        .map_err(driver)?;
        for (id, name) in rows {
            map.insert((ArtifactActorKind::User, id), name);
        }
    }
    if !agent_ids.is_empty() {
        let json = serde_json::to_string(&agent_ids).unwrap_or_else(|_| "[]".to_owned());
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT a.id, COALESCE(NULLIF(a.display_name, ''), a.name) \
               FROM json_each(?1) requested \
               JOIN agents a ON a.id = requested.value",
        )
        .bind(&json)
        .fetch_all(&mut **tx)
        .await
        .map_err(driver)?;
        for (id, name) in rows {
            map.insert((ArtifactActorKind::Agent, id), name);
        }
    }
    Ok(map)
}

async fn human_participates_in_conversation(
    tx: &mut Transaction<'_, Sqlite>,
    viewer: &UserId,
    conversation_id: &ConversationId,
) -> Result<bool, ArtifactStoreRefusal> {
    let participates: Option<i64> = sqlx::query_scalar(SELECT_USER_PARTICIPATES)
        .bind(conversation_id.as_str())
        .bind(viewer.as_str())
        .bind(viewer.as_str())
        .bind(viewer.as_str())
        .bind(viewer.as_str())
        .fetch_optional(&mut **tx)
        .await
        .map_err(driver)?;
    Ok(participates.is_some())
}

async fn human_can_read_conversation(
    tx: &mut Transaction<'_, Sqlite>,
    viewer: &UserId,
    conversation_id: &ConversationId,
) -> Result<bool, ArtifactStoreRefusal> {
    if human_participates_in_conversation(tx, viewer, conversation_id).await? {
        return Ok(true);
    }

    // Also allow workspace members browsing an active public channel.
    let public_browse: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM conversations c \
         JOIN workspace_users wu ON wu.workspace_id = c.workspace_id \
          AND wu.user_id = ?2 \
         WHERE c.id = ?1 AND c.placement_kind = 'workspace' \
           AND c.visibility = 'public' AND c.archived_at IS NULL",
    )
    .bind(conversation_id.as_str())
    .bind(viewer.as_str())
    .fetch_optional(&mut **tx)
    .await
    .map_err(driver)?;
    Ok(public_browse.is_some())
}

async fn agent_can_read_conversation(
    tx: &mut Transaction<'_, Sqlite>,
    agent_id: &AgentId,
    conversation_id: &ConversationId,
) -> Result<bool, ArtifactStoreRefusal> {
    let participates: Option<i64> = sqlx::query_scalar(SELECT_AGENT_PARTICIPATES)
        .bind(conversation_id.as_str())
        .bind(agent_id.as_str())
        .bind(agent_id.as_str())
        .bind(agent_id.as_str())
        .fetch_optional(&mut **tx)
        .await
        .map_err(driver)?;
    Ok(participates.is_some())
}

async fn check_write_gate(
    tx: &mut Transaction<'_, Sqlite>,
    actor: &ArtifactWriteActor,
    conversation_id: &ConversationId,
) -> Result<(), ArtifactStoreRefusal> {
    match actor {
        ArtifactWriteActor::Human(user_id) => {
            let participates: Option<i64> = sqlx::query_scalar(SELECT_USER_PARTICIPATES)
                .bind(conversation_id.as_str())
                .bind(user_id.as_str())
                .bind(user_id.as_str())
                .bind(user_id.as_str())
                .bind(user_id.as_str())
                .fetch_optional(&mut **tx)
                .await
                .map_err(driver)?;
            if participates.is_none() {
                return Err(ArtifactStoreRefusal::NotFound);
            }
        }
        ArtifactWriteActor::Agent(agent_id) => {
            let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM agents WHERE id = ?")
                .bind(agent_id.as_str())
                .fetch_optional(&mut **tx)
                .await
                .map_err(driver)?;
            if exists.is_none() {
                return Err(ArtifactStoreRefusal::NotFound);
            }
            if !agent_can_read_conversation(tx, agent_id, conversation_id).await? {
                return Err(ArtifactStoreRefusal::NotFound);
            }
        }
    }

    let mut authority = ConversationAuthorityReader::new(&mut *tx);
    let Some(placement) = authority
        .conversation(conversation_id)
        .await
        .map_err(ArtifactStoreRefusal::Persistence)?
    else {
        return Err(ArtifactStoreRefusal::NotFound);
    };
    if !authority
        .accepts_posts(&placement)
        .await
        .map_err(ArtifactStoreRefusal::Persistence)?
    {
        return Err(ArtifactStoreRefusal::ReadOnly);
    }
    Ok(())
}

async fn load_summary_row(
    tx: &mut Transaction<'_, Sqlite>,
    row: &SqliteRow,
) -> Result<ArtifactSummaryRecord, ArtifactStoreRefusal> {
    let id: String = row.try_get("id").map_err(driver)?;
    let workspace_id_raw: Option<String> = row.try_get("workspace_id").map_err(driver)?;
    let workspace_id = match workspace_id_raw {
        Some(w) => Some(WorkspaceId::parse(w).map_err(|_| corrupt("artifacts.workspace_id"))?),
        None => None,
    };
    let artifact_number: i64 = row.try_get("artifact_number").map_err(driver)?;
    let home_raw: String = row.try_get("home_conversation_id").map_err(driver)?;
    let home_conversation_id =
        ConversationId::parse(home_raw).map_err(|_| corrupt("artifacts.home_conversation_id"))?;
    let thread_root_id: Option<String> = row.try_get("thread_root_id").map_err(driver)?;
    let title: String = row.try_get("title").map_err(driver)?;
    let status_raw: String = row.try_get("status").map_err(driver)?;
    let status = ArtifactStatus::parse(&status_raw).ok_or(corrupt("artifacts.status"))?;
    let current_version: i64 = row.try_get("current_version").map_err(driver)?;
    let entry_path: String = row.try_get("entry_path").map_err(driver)?;
    let kind_raw: String = row.try_get("kind").map_err(driver)?;
    let kind = ArtifactKind::parse(&kind_raw).ok_or(corrupt("artifact_versions.kind"))?;
    let file_count: i64 = row.try_get("file_count").map_err(driver)?;
    let total_bytes: i64 = row.try_get("total_bytes").map_err(driver)?;
    let creator_kind_raw: String = row.try_get("creator_kind").map_err(driver)?;
    let creator_kind =
        ArtifactActorKind::parse(&creator_kind_raw).ok_or(corrupt("artifacts.creator_kind"))?;
    let creator_id: String = row.try_get("creator_id").map_err(driver)?;
    let creator_name = resolve_actor_name(tx, creator_kind, &creator_id).await?;
    let settled_at: Option<i64> = row.try_get("settled_at").map_err(driver)?;
    let settled_version: Option<i64> = row.try_get("settled_version").map_err(driver)?;
    let open_comment_count: i64 = row.try_get("open_comment_count").map_err(driver)?;
    let created_at: i64 = row.try_get("created_at").map_err(driver)?;
    let updated_at: i64 = row.try_get("updated_at").map_err(driver)?;

    Ok(ArtifactSummaryRecord {
        id,
        workspace_id,
        artifact_number,
        home_conversation_id,
        thread_root_id,
        title,
        status,
        current_version,
        entry_path,
        kind,
        file_count,
        total_bytes,
        creator: ArtifactActor {
            kind: creator_kind,
            id: creator_id,
            name: creator_name,
        },
        settled_at,
        settled_version,
        open_comment_count,
        has_unread: false,
        unread_mention_count: 0,
        has_new_version: false,
        created_at,
        updated_at,
    })
}

async fn hydrate_human_unread(
    tx: &mut Transaction<'_, Sqlite>,
    viewer: &UserId,
    summaries: &mut [ArtifactSummaryRecord],
) -> Result<(), ArtifactStoreRefusal> {
    for summary in summaries {
        let row: Option<(i64, i64, i64, i64)> = sqlx::query_as(
            "SELECT a.activity_seq, \
                    COALESCE(ars.last_seen_version, 0), \
                    COALESCE(ars.last_seen_activity_seq, 0), \
                    (SELECT COUNT(*) FROM artifact_mentions am \
                      WHERE am.artifact_id = a.id AND am.user_id = ?2 AND am.read_at IS NULL) \
               FROM artifacts a \
               LEFT JOIN artifact_read_state ars \
                 ON ars.artifact_id = a.id AND ars.actor_kind = 'user' AND ars.actor_id = ?2 \
              WHERE a.id = ?1",
        )
        .bind(&summary.id)
        .bind(viewer.as_str())
        .fetch_optional(&mut **tx)
        .await
        .map_err(driver)?;
        let Some((activity_seq, last_seen_version, last_seen_activity_seq, unread_mentions)) = row
        else {
            continue;
        };
        let following =
            is_subscribed(tx, &summary.id, ArtifactActorKind::User, viewer.as_str()).await?;
        let has_unread =
            unread_mentions > 0 || (following && activity_seq > last_seen_activity_seq);
        summary.has_unread = has_unread;
        summary.unread_mention_count = unread_mentions;
        summary.has_new_version = has_unread && summary.current_version > last_seen_version;
    }
    Ok(())
}

macro_rules! summary_select_sql {
    () => {
        "SELECT a.id, a.workspace_id, a.artifact_number, a.home_conversation_id, a.thread_root_id, \
                a.title, a.status, a.current_version, a.creator_kind, a.creator_id, \
                a.settled_at, a.settled_version, a.created_at, a.updated_at, \
                v.entry_path, v.kind, v.file_count, v.total_bytes, \
                (SELECT COUNT(*) FROM artifact_comments c \
                  WHERE c.artifact_id = a.id AND c.state = 'published' \
                    AND c.status = 'open' AND c.parent_comment_id IS NULL) AS open_comment_count \
           FROM artifacts a \
           JOIN artifact_versions v \
             ON v.artifact_id = a.id AND v.version = a.current_version "
    };
}

const SUMMARY_BY_ID_SQL: &str = concat!(summary_select_sql!(), "WHERE a.id = ?");
const SUMMARY_LIST_ALL_SQL: &str = concat!(
    summary_select_sql!(),
    "WHERE a.home_conversation_id = ?1 ORDER BY a.updated_at DESC, a.artifact_number DESC"
);
const SUMMARY_LIST_STATUS_SQL: &str = concat!(
    summary_select_sql!(),
    "WHERE a.home_conversation_id = ?1 AND a.status = ?2 \
     ORDER BY a.updated_at DESC, a.artifact_number DESC"
);

async fn load_detail_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
    requested_version: Option<i64>,
) -> Result<ArtifactDetailRecord, ArtifactStoreRefusal> {
    let row = sqlx::query(SUMMARY_BY_ID_SQL)
        .bind(artifact_id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(driver)?
        .ok_or(ArtifactStoreRefusal::NotFound)?;
    let summary = load_summary_row(tx, &row).await?;

    let version_rows = sqlx::query(
        "SELECT version, entry_path, kind, note, file_count, total_bytes, \
                created_by_kind, created_by_id, created_at \
           FROM artifact_versions \
          WHERE artifact_id = ? \
          ORDER BY version DESC",
    )
    .bind(artifact_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(driver)?;

    let mut version_actors = Vec::with_capacity(version_rows.len());
    for vrow in &version_rows {
        let by_kind_raw: String = vrow.try_get("created_by_kind").map_err(driver)?;
        let by_kind = ArtifactActorKind::parse(&by_kind_raw)
            .ok_or(corrupt("artifact_versions.created_by_kind"))?;
        let by_id: String = vrow.try_get("created_by_id").map_err(driver)?;
        version_actors.push((by_kind, by_id));
    }
    let version_names = batch_resolve_actor_names(tx, &version_actors).await?;

    let mut versions = Vec::with_capacity(version_rows.len());
    for (vrow, (by_kind, by_id)) in version_rows.iter().zip(version_actors) {
        let ver: i64 = vrow.try_get("version").map_err(driver)?;
        let entry_path: String = vrow.try_get("entry_path").map_err(driver)?;
        let kind_raw: String = vrow.try_get("kind").map_err(driver)?;
        let kind = ArtifactKind::parse(&kind_raw).ok_or(corrupt("artifact_versions.kind"))?;
        let note: String = vrow.try_get("note").map_err(driver)?;
        let file_count: i64 = vrow.try_get("file_count").map_err(driver)?;
        let total_bytes: i64 = vrow.try_get("total_bytes").map_err(driver)?;
        let by_name = version_names
            .get(&(by_kind, by_id.clone()))
            .cloned()
            .unwrap_or_else(|| by_id.clone());
        let created_at: i64 = vrow.try_get("created_at").map_err(driver)?;
        versions.push(ArtifactVersionRecord {
            version: ver,
            entry_path,
            kind,
            note,
            file_count,
            total_bytes,
            created_by: ArtifactActor {
                kind: by_kind,
                id: by_id,
                name: by_name,
            },
            created_at,
        });
    }

    let files_version = requested_version.unwrap_or(summary.current_version);
    if !versions.iter().any(|v| v.version == files_version) {
        return Err(ArtifactStoreRefusal::NotFound);
    }

    let file_rows = sqlx::query(
        "SELECT rel_path, content_type, size, sha256, storage, storage_key \
           FROM artifact_version_files \
          WHERE artifact_id = ? AND version = ? \
          ORDER BY rel_path ASC",
    )
    .bind(artifact_id)
    .bind(files_version)
    .fetch_all(&mut **tx)
    .await
    .map_err(driver)?;

    let mut files = Vec::with_capacity(file_rows.len());
    for frow in &file_rows {
        files.push(decode_file_row(frow)?);
    }

    let followers = load_followers(tx, artifact_id, &summary.home_conversation_id).await?;

    Ok(ArtifactDetailRecord {
        summary,
        versions,
        files_version,
        files,
        followers,
    })
}

fn decode_file_row(row: &SqliteRow) -> Result<ArtifactFileRecord, ArtifactStoreRefusal> {
    let rel_path: String = row.try_get("rel_path").map_err(driver)?;
    let content_type: String = row.try_get("content_type").map_err(driver)?;
    let size: i64 = row.try_get("size").map_err(driver)?;
    let sha256: String = row.try_get("sha256").map_err(driver)?;
    let storage_raw: String = row.try_get("storage").map_err(driver)?;
    let storage =
        StorageKind::parse(&storage_raw).map_err(|_| corrupt("artifact_version_files.storage"))?;
    let storage_key_raw: String = row.try_get("storage_key").map_err(driver)?;
    let storage_key = BlobStorageKey::parse(storage_key_raw)
        .map_err(|_| corrupt("artifact_version_files.storage_key"))?;
    Ok(ArtifactFileRecord {
        rel_path,
        content_type,
        size,
        sha256,
        storage,
        storage_key,
    })
}

async fn resolve_artifact_home(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
) -> Result<ConversationId, ArtifactStoreRefusal> {
    let home_raw: Option<String> =
        sqlx::query_scalar("SELECT home_conversation_id FROM artifacts WHERE id = ?")
            .bind(artifact_id)
            .fetch_optional(&mut **tx)
            .await
            .map_err(driver)?;
    let Some(raw) = home_raw else {
        return Err(ArtifactStoreRefusal::NotFound);
    };
    ConversationId::parse(raw).map_err(|_| corrupt("artifacts.home_conversation_id"))
}

impl ArtifactStorePort for SqliteArtifactStore {
    async fn list_for_human(
        &self,
        viewer: &UserId,
        conversation_id: &ConversationId,
        status: Option<ArtifactStatus>,
    ) -> Result<Vec<ArtifactSummaryRecord>, ArtifactStoreRefusal> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        if !human_can_read_conversation(&mut tx, viewer, conversation_id).await? {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        let mut list = list_in_conversation(&mut tx, conversation_id, status).await?;
        hydrate_human_unread(&mut tx, viewer, &mut list).await?;
        Ok(list)
    }

    async fn list_for_agent(
        &self,
        agent_id: &AgentId,
        conversation_id: &ConversationId,
        status: Option<ArtifactStatus>,
    ) -> Result<Vec<ArtifactSummaryRecord>, ArtifactStoreRefusal> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        if !agent_can_read_conversation(&mut tx, agent_id, conversation_id).await? {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        list_in_conversation(&mut tx, conversation_id, status).await
    }

    async fn detail_for_human(
        &self,
        viewer: &UserId,
        artifact_id: &str,
        version: Option<i64>,
    ) -> Result<ArtifactDetailRecord, ArtifactStoreRefusal> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        let home = resolve_artifact_home(&mut tx, artifact_id).await?;
        if !human_can_read_conversation(&mut tx, viewer, &home).await? {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        let mut detail = load_detail_in_tx(&mut tx, artifact_id, version).await?;
        hydrate_human_unread(&mut tx, viewer, std::slice::from_mut(&mut detail.summary)).await?;
        Ok(detail)
    }

    async fn detail_by_number_for_human(
        &self,
        viewer: &UserId,
        conversation_id: &ConversationId,
        artifact_number: i64,
        version: Option<i64>,
    ) -> Result<ArtifactDetailRecord, ArtifactStoreRefusal> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        if !human_can_read_conversation(&mut tx, viewer, conversation_id).await? {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        let conv_ws: Option<(String, Option<String>)> =
            sqlx::query_as("SELECT placement_kind, workspace_id FROM conversations WHERE id = ?")
                .bind(conversation_id.as_str())
                .fetch_optional(&mut *tx)
                .await
                .map_err(driver)?;
        let Some((placement, ws_id)) = conv_ws else {
            return Err(ArtifactStoreRefusal::NotFound);
        };
        let found: Option<(String, String)> = if placement == "workspace" {
            let Some(ws) = ws_id else {
                return Err(ArtifactStoreRefusal::NotFound);
            };
            sqlx::query_as(
                "SELECT id, home_conversation_id FROM artifacts \
                  WHERE workspace_id = ? AND artifact_number = ?",
            )
            .bind(ws)
            .bind(artifact_number)
            .fetch_optional(&mut *tx)
            .await
            .map_err(driver)?
        } else {
            sqlx::query_as(
                "SELECT id, home_conversation_id FROM artifacts \
                  WHERE workspace_id IS NULL AND home_conversation_id = ? AND artifact_number = ?",
            )
            .bind(conversation_id.as_str())
            .bind(artifact_number)
            .fetch_optional(&mut *tx)
            .await
            .map_err(driver)?
        };
        let Some((artifact_id, home_raw)) = found else {
            return Err(ArtifactStoreRefusal::NotFound);
        };
        let home = ConversationId::parse(home_raw)
            .map_err(|_| corrupt("artifacts.home_conversation_id"))?;
        if !human_can_read_conversation(&mut tx, viewer, &home).await? {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        let mut detail = load_detail_in_tx(&mut tx, &artifact_id, version).await?;
        hydrate_human_unread(&mut tx, viewer, std::slice::from_mut(&mut detail.summary)).await?;
        Ok(detail)
    }

    async fn detail_for_agent(
        &self,
        agent_id: &AgentId,
        selector: ArtifactAgentSelector,
        version: Option<i64>,
    ) -> Result<ArtifactDetailRecord, ArtifactStoreRefusal> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        let artifact_id = resolve_agent_selector(&mut tx, agent_id, selector).await?;
        let home = resolve_artifact_home(&mut tx, &artifact_id).await?;
        if !agent_can_read_conversation(&mut tx, agent_id, &home).await? {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        let detail = load_detail_in_tx(&mut tx, &artifact_id, version).await?;
        let seen_version: Option<i64> = sqlx::query_scalar(
            "SELECT last_seen_version FROM artifact_read_state \
              WHERE artifact_id = ?1 AND actor_kind = 'agent' AND actor_id = ?2",
        )
        .bind(&artifact_id)
        .bind(agent_id.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        drop(tx);

        // `detail` / `pull` advances ONLY `last_seen_version`; comment freshness
        // (`last_seen_comment_seq`) is only cleared by reading or writing comments.
        if seen_version.is_none_or(|seen| seen < detail.summary.current_version) {
            let now_ms = unix_now_ms();
            sqlx::query(
                "INSERT INTO artifact_read_state \
                    (artifact_id, actor_kind, actor_id, last_seen_version, last_seen_comment_seq, updated_at) \
                 VALUES (?1, 'agent', ?2, ?3, 0, ?4) \
                 ON CONFLICT(artifact_id, actor_kind, actor_id) \
                 DO UPDATE SET \
                    last_seen_version = MAX(artifact_read_state.last_seen_version, excluded.last_seen_version), \
                    updated_at = excluded.updated_at \
                 WHERE artifact_read_state.last_seen_version < excluded.last_seen_version",
            )
            .bind(&artifact_id)
            .bind(agent_id.as_str())
            .bind(detail.summary.current_version)
            .bind(now_ms)
            .execute(&self.pool)
            .await
            .map_err(driver)?;
        }
        Ok(detail)
    }

    async fn resolve_agent_artifact_home(
        &self,
        agent_id: &AgentId,
        selector: ArtifactAgentSelector,
    ) -> Result<(String, ConversationId), ArtifactStoreRefusal> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        let artifact_id = resolve_agent_selector(&mut tx, agent_id, selector).await?;
        let home = resolve_artifact_home(&mut tx, &artifact_id).await?;
        if !agent_can_read_conversation(&mut tx, agent_id, &home).await? {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        Ok((artifact_id, home))
    }

    async fn get_file_for_human(
        &self,
        viewer: &UserId,
        artifact_id: &str,
        version: i64,
        rel_path: &NormalizedRelPath,
    ) -> Result<ArtifactFileRecord, ArtifactStoreRefusal> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        let home = resolve_artifact_home(&mut tx, artifact_id).await?;
        if !human_can_read_conversation(&mut tx, viewer, &home).await? {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        load_single_file(&mut tx, artifact_id, version, rel_path).await
    }

    async fn get_file_for_agent(
        &self,
        agent_id: &AgentId,
        artifact_id: &str,
        version: i64,
        rel_path: &NormalizedRelPath,
    ) -> Result<ArtifactFileRecord, ArtifactStoreRefusal> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        let home = resolve_artifact_home(&mut tx, artifact_id).await?;
        if !agent_can_read_conversation(&mut tx, agent_id, &home).await? {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        load_single_file(&mut tx, artifact_id, version, rel_path).await
    }

    async fn get_file_for_preview(
        &self,
        artifact_id: &str,
        version: i64,
        rel_path: &NormalizedRelPath,
    ) -> Result<(ArtifactFileRecord, String), ArtifactStoreRefusal> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        let entry_path: Option<String> = sqlx::query_scalar(
            "SELECT entry_path FROM artifact_versions WHERE artifact_id = ? AND version = ?",
        )
        .bind(artifact_id)
        .bind(version)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some(entry_path) = entry_path else {
            return Err(ArtifactStoreRefusal::NotFound);
        };
        let file = load_single_file(&mut tx, artifact_id, version, rel_path).await?;
        Ok((file, entry_path))
    }

    async fn assert_human_can_preview(
        &self,
        viewer: &UserId,
        artifact_id: &str,
        version: i64,
    ) -> Result<String, ArtifactStoreRefusal> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        let home = resolve_artifact_home(&mut tx, artifact_id).await?;
        if !human_can_read_conversation(&mut tx, viewer, &home).await? {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        let entry_path: Option<String> = sqlx::query_scalar(
            "SELECT entry_path FROM artifact_versions WHERE artifact_id = ? AND version = ?",
        )
        .bind(artifact_id)
        .bind(version)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        entry_path.ok_or(ArtifactStoreRefusal::NotFound)
    }

    async fn assert_actor_can_write_conversation(
        &self,
        actor: &ArtifactWriteActor,
        conversation_id: &ConversationId,
    ) -> Result<(), ArtifactStoreRefusal> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        check_write_gate(&mut tx, actor, conversation_id).await
    }

    async fn assert_actor_can_update_artifact(
        &self,
        actor: &ArtifactWriteActor,
        artifact_id: &str,
    ) -> Result<(ConversationId, i64, ArtifactStatus), ArtifactStoreRefusal> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        let row: Option<(String, i64, String)> = sqlx::query_as(
            "SELECT home_conversation_id, current_version, status FROM artifacts WHERE id = ?",
        )
        .bind(artifact_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some((home_raw, current_version, status_raw)) = row else {
            return Err(ArtifactStoreRefusal::NotFound);
        };
        let home = ConversationId::parse(home_raw)
            .map_err(|_| corrupt("artifacts.home_conversation_id"))?;
        check_write_gate(&mut tx, actor, &home).await?;
        let status = ArtifactStatus::parse(&status_raw).ok_or(corrupt("artifacts.status"))?;
        Ok((home, current_version, status))
    }

    async fn lookup_existing_blobs(
        &self,
        artifact_id: &str,
        sha256s: &[String],
    ) -> Result<ReusableBlobMap, ArtifactStoreRefusal> {
        if sha256s.is_empty() {
            return Ok(HashMap::new());
        }
        let mut tx = self.pool.begin().await.map_err(driver)?;
        let rows = sqlx::query(
            "SELECT sha256, storage, storage_key, size, content_type \
               FROM artifact_version_files \
              WHERE artifact_id = ?",
        )
        .bind(artifact_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(driver)?;

        let wanted: std::collections::HashSet<&str> = sha256s.iter().map(String::as_str).collect();
        let mut out = HashMap::new();
        for row in rows {
            let sha: String = row.try_get("sha256").map_err(driver)?;
            if !wanted.contains(sha.as_str()) || out.contains_key(&sha) {
                continue;
            }
            let storage_raw: String = row.try_get("storage").map_err(driver)?;
            let storage = StorageKind::parse(&storage_raw)
                .map_err(|_| corrupt("artifact_version_files.storage"))?;
            let key_raw: String = row.try_get("storage_key").map_err(driver)?;
            let key = BlobStorageKey::parse(key_raw)
                .map_err(|_| corrupt("artifact_version_files.storage_key"))?;
            let size: i64 = row.try_get("size").map_err(driver)?;
            let content_type: String = row.try_get("content_type").map_err(driver)?;
            out.insert(sha, (storage, key, size, content_type));
        }
        Ok(out)
    }

    async fn create_artifact(
        &self,
        cmd: CreateArtifactCommand,
    ) -> Result<ArtifactDetailRecord, ArtifactStoreRefusal> {
        let title =
            validate_artifact_title(&cmd.title).map_err(ArtifactStoreRefusal::InvalidInput)?;
        if cmd.files.is_empty() {
            return Err(ArtifactStoreRefusal::InvalidInput(
                "artifact must contain at least one file".to_owned(),
            ));
        }
        if cmd.files.len() > ARTIFACT_MAX_FILES {
            return Err(ArtifactStoreRefusal::TooManyFiles {
                max: ARTIFACT_MAX_FILES,
            });
        }
        let total_bytes: i64 = cmd.files.iter().map(|f| f.size).sum();
        if total_bytes as usize > ARTIFACT_MAX_TOTAL_BYTES {
            return Err(ArtifactStoreRefusal::TotalBytesTooLarge {
                max: ARTIFACT_MAX_TOTAL_BYTES,
            });
        }
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;
        check_write_gate(&mut tx, &cmd.actor, &cmd.home_conversation_id).await?;

        if let Some(ref tid) = cmd.thread_root_id {
            let row: Option<(Option<String>,)> = sqlx::query_as(
                "SELECT thread_root_id FROM messages WHERE id = ?1 AND conversation_id = ?2",
            )
            .bind(tid)
            .bind(cmd.home_conversation_id.as_str())
            .fetch_optional(&mut *tx)
            .await
            .map_err(driver)?;
            match row {
                None => {
                    return Err(ArtifactStoreRefusal::InvalidInput(
                        "thread_root_id not found in target conversation".to_owned(),
                    ));
                }
                Some((Some(_),)) => {
                    return Err(ArtifactStoreRefusal::InvalidInput(
                        "thread_root_id must reference a root message".to_owned(),
                    ));
                }
                Some((None,)) => {}
            }
        }
        if let Some(ref mid) = cmd.source_message_id {
            let exists: Option<i64> = sqlx::query_scalar(
                "SELECT 1 FROM messages WHERE id = ?1 AND conversation_id = ?2",
            )
            .bind(mid)
            .bind(cmd.home_conversation_id.as_str())
            .fetch_optional(&mut *tx)
            .await
            .map_err(driver)?;
            if exists.is_none() {
                return Err(ArtifactStoreRefusal::InvalidInput(
                    "source_message_id not found in target conversation".to_owned(),
                ));
            }
        }

        let placement: Option<(String, Option<String>)> =
            sqlx::query_as("SELECT placement_kind, workspace_id FROM conversations WHERE id = ?")
                .bind(cmd.home_conversation_id.as_str())
                .fetch_optional(&mut *tx)
                .await
                .map_err(driver)?;
        let Some((placement_kind, workspace_id)) = placement else {
            return Err(ArtifactStoreRefusal::NotFound);
        };
        let workspace_id_opt = if placement_kind == "workspace" {
            workspace_id
        } else {
            None
        };

        let next_number: i64 = if let Some(ref ws_id) = workspace_id_opt {
            sqlx::query_scalar(
                "SELECT COALESCE(MAX(artifact_number), 0) + 1 FROM artifacts WHERE workspace_id = ?",
            )
            .bind(ws_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(driver)?
        } else {
            sqlx::query_scalar(
                "SELECT COALESCE(MAX(artifact_number), 0) + 1 FROM artifacts \
                  WHERE workspace_id IS NULL AND home_conversation_id = ?",
            )
            .bind(cmd.home_conversation_id.as_str())
            .fetch_one(&mut *tx)
            .await
            .map_err(driver)?
        };

        let file_count = cmd.files.len() as i64;

        sqlx::query(
            "INSERT INTO artifacts (\
                id, workspace_id, artifact_number, home_conversation_id, thread_root_id, \
                title, status, current_version, source_message_id, source_attachment_id, \
                creator_kind, creator_id, created_at, updated_at\
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'working', 1, ?7, NULL, ?8, ?9, ?10, ?10)",
        )
        .bind(&cmd.id)
        .bind(&workspace_id_opt)
        .bind(next_number)
        .bind(cmd.home_conversation_id.as_str())
        .bind(&cmd.thread_root_id)
        .bind(&title)
        .bind(&cmd.source_message_id)
        .bind(cmd.actor.kind().as_str())
        .bind(cmd.actor.id_str())
        .bind(cmd.now_ms)
        .execute(&mut *tx)
        .await
        .map_err(driver)?;

        sqlx::query(
            "INSERT INTO artifact_versions (\
                artifact_id, version, entry_path, kind, note, file_count, total_bytes, \
                created_by_kind, created_by_id, created_at\
            ) VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        )
        .bind(&cmd.id)
        .bind(cmd.entry_path.as_str())
        .bind(cmd.kind.as_str())
        .bind(&cmd.note)
        .bind(file_count)
        .bind(total_bytes)
        .bind(cmd.actor.kind().as_str())
        .bind(cmd.actor.id_str())
        .bind(cmd.now_ms)
        .execute(&mut *tx)
        .await
        .map_err(driver)?;

        for file in &cmd.files {
            sqlx::query(
                "INSERT INTO artifact_version_files (\
                    artifact_id, version, rel_path, content_type, size, sha256, storage, storage_key\
                ) VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )
            .bind(&cmd.id)
            .bind(file.rel_path.as_str())
            .bind(&file.content_type)
            .bind(file.size)
            .bind(&file.sha256)
            .bind(file.storage.as_str())
            .bind(file.storage_key.as_str())
            .execute(&mut *tx)
            .await
            .map_err(driver)?;
        }

        ensure_auto_follow(&mut tx, &cmd.id, &cmd.actor, cmd.now_ms).await?;
        advance_read_state(
            &mut tx,
            &cmd.id,
            cmd.actor.kind(),
            cmd.actor.id_str(),
            1,
            cmd.now_ms,
        )
        .await?;

        let detail = load_detail_in_tx(&mut tx, &cmd.id, Some(1)).await?;
        tx.commit().await.map_err(driver)?;
        Ok(detail)
    }

    async fn push_version(
        &self,
        cmd: PushArtifactVersionCommand,
    ) -> Result<ArtifactPushOutcome, ArtifactStoreRefusal> {
        if cmd.files.is_empty() {
            return Err(ArtifactStoreRefusal::InvalidInput(
                "artifact version must contain at least one file".to_owned(),
            ));
        }
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;

        let row: Option<(String, i64, String, i64, String)> = sqlx::query_as(
            "SELECT home_conversation_id, current_version, status, artifact_number, title \
               FROM artifacts WHERE id = ?",
        )
        .bind(&cmd.artifact_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some((home_raw, current_version, status_raw, artifact_number, current_title)) = row
        else {
            return Err(ArtifactStoreRefusal::NotFound);
        };
        let home = ConversationId::parse(home_raw)
            .map_err(|_| corrupt("artifacts.home_conversation_id"))?;
        check_write_gate(&mut tx, &cmd.actor, &home).await?;

        let status = ArtifactStatus::parse(&status_raw).ok_or(corrupt("artifacts.status"))?;
        if status == ArtifactStatus::Settled {
            return Err(ArtifactStoreRefusal::ArtifactSettled { current_version });
        }

        // Refuse pushing a single file onto a multi-file bundle so untouched
        // bundle files are never silently dropped.
        if cmd.single_file_mode {
            let current_file_count: i64 = sqlx::query_scalar(
                "SELECT file_count FROM artifact_versions WHERE artifact_id = ?1 AND version = ?2",
            )
            .bind(&cmd.artifact_id)
            .bind(current_version)
            .fetch_optional(&mut *tx)
            .await
            .map_err(driver)?
            .unwrap_or(0);
            if current_file_count > 1 {
                return Err(ArtifactStoreRefusal::InvalidInput(format!(
                    "cannot push a single file onto a multi-file bundle ({current_file_count} files); pull the bundle directory, edit the file, and push the directory"
                )));
            }
        }

        // Freshness Hold for agent pushes: refuse pushing a new version while there are
        // unread review comments from other participants since this agent last read/listed.
        if let ArtifactWriteActor::Agent(ref agent_id) = cmd.actor {
            let last_seen_seq: i64 = sqlx::query_scalar(
                "SELECT COALESCE((SELECT last_seen_comment_seq FROM artifact_read_state \
                  WHERE artifact_id = ?1 AND actor_kind = 'agent' AND actor_id = ?2), 0)",
            )
            .bind(&cmd.artifact_id)
            .bind(agent_id.as_str())
            .fetch_one(&mut *tx)
            .await
            .map_err(driver)?;

            let unread_rows = sqlx::query(
                "SELECT id, comment_seq, version, author_kind, author_id, body, anchor_json, created_at \
                   FROM artifact_comments \
                  WHERE artifact_id = ?1 AND state = 'published' AND comment_seq > ?2 \
                    AND NOT (author_kind = 'agent' AND author_id = ?3) \
                  ORDER BY comment_seq ASC",
            )
            .bind(&cmd.artifact_id)
            .bind(last_seen_seq)
            .bind(agent_id.as_str())
            .fetch_all(&mut *tx)
            .await
            .map_err(driver)?;

            if !unread_rows.is_empty() {
                let unread_count = unread_rows.len() as i64;
                let mut unread_comments = Vec::new();
                for r in unread_rows.iter().take(5) {
                    let ak_raw: String = r.try_get("author_kind").map_err(driver)?;
                    let ak = ArtifactActorKind::parse(&ak_raw)
                        .ok_or(corrupt("artifact_comments.author_kind"))?;
                    let aid: String = r.try_get("author_id").map_err(driver)?;
                    let author_name = resolve_actor_name(&mut tx, ak, &aid).await?;
                    let body: String = r.try_get("body").map_err(driver)?;
                    let anchor_json: Option<String> = r.try_get("anchor_json").map_err(driver)?;
                    unread_comments.push(UnreadArtifactCommentExcerpt {
                        id: r.try_get("id").map_err(driver)?,
                        comment_seq: r.try_get("comment_seq").map_err(driver)?,
                        version: r.try_get("version").map_err(driver)?,
                        author_name,
                        body_excerpt: truncate_excerpt(&body, 140),
                        anchor_summary: summarize_anchor(anchor_json.as_deref()),
                        created_at: r.try_get("created_at").map_err(driver)?,
                    });
                }
                return Err(ArtifactStoreRefusal::FreshnessHold {
                    artifact_number,
                    unread_count,
                    unread_comments,
                });
            }
        }

        // Require base_version on updates so concurrent revisions are never silently overwritten.
        // 3-way disjoint-file auto-merge when base_version < current_version.
        let mut merged_files: Vec<String> = Vec::new();
        let final_files: Vec<ArtifactFileInput> = match cmd.base_version {
            None => {
                return Err(ArtifactStoreRefusal::BaseVersionConflict {
                    expected_version: 0,
                    current_version,
                    conflicting_files: Vec::new(),
                });
            }
            Some(expected) if expected > current_version || expected < 1 => {
                return Err(ArtifactStoreRefusal::BaseVersionConflict {
                    expected_version: expected,
                    current_version,
                    conflicting_files: Vec::new(),
                });
            }
            Some(base) if base < current_version => {
                let base_map = load_version_file_inputs(&mut tx, &cmd.artifact_id, base).await?;
                let curr_map =
                    load_version_file_inputs(&mut tx, &cmd.artifact_id, current_version).await?;
                let deleted_set: HashSet<&str> =
                    cmd.deleted_paths.iter().map(|p| p.as_str()).collect();
                let mut incoming_map: HashMap<String, ArtifactFileInput> = HashMap::new();
                for f in cmd.files {
                    incoming_map.insert(f.rel_path.as_str().to_owned(), f);
                }

                let mut all_paths: HashSet<String> = HashSet::new();
                for k in base_map.keys() {
                    all_paths.insert(k.clone());
                }
                for k in curr_map.keys() {
                    all_paths.insert(k.clone());
                }
                for k in incoming_map.keys() {
                    all_paths.insert(k.clone());
                }

                let mut conflicts: Vec<String> = Vec::new();
                let mut assembled: Vec<ArtifactFileInput> = Vec::new();
                let mut sorted_paths: Vec<String> = all_paths.into_iter().collect();
                sorted_paths.sort();

                for path in sorted_paths {
                    let b_sha = base_map.get(&path).map(|f| f.sha256.as_str());
                    let c_sha = curr_map.get(&path).map(|f| f.sha256.as_str());
                    let incoming = if deleted_set.contains(path.as_str()) {
                        None
                    } else {
                        incoming_map.remove(&path)
                    };
                    let n_sha = incoming.as_ref().map(|f| f.sha256.as_str());

                    let incoming_changed = n_sha != b_sha;
                    let other_changed = c_sha != b_sha;

                    if incoming_changed && other_changed && n_sha != c_sha {
                        conflicts.push(path);
                    } else if other_changed && !incoming_changed {
                        merged_files.push(path.clone());
                        if let Some(curr_file) = curr_map.get(&path) {
                            assembled.push(curr_file.clone());
                        }
                    } else if let Some(file) = incoming {
                        assembled.push(file);
                    }
                }

                if !conflicts.is_empty() {
                    return Err(ArtifactStoreRefusal::BaseVersionConflict {
                        expected_version: base,
                        current_version,
                        conflicting_files: conflicts,
                    });
                }
                if assembled.is_empty() {
                    return Err(ArtifactStoreRefusal::InvalidInput(
                        "merged artifact version must contain at least one file".to_owned(),
                    ));
                }
                assembled
            }
            _ => {
                let deleted_set: HashSet<&str> =
                    cmd.deleted_paths.iter().map(|p| p.as_str()).collect();
                cmd.files
                    .into_iter()
                    .filter(|f| !deleted_set.contains(f.rel_path.as_str()))
                    .collect()
            }
        };

        if final_files.is_empty() {
            return Err(ArtifactStoreRefusal::InvalidInput(
                "artifact version must contain at least one file".to_owned(),
            ));
        }
        if final_files.len() > ARTIFACT_MAX_FILES {
            return Err(ArtifactStoreRefusal::TooManyFiles {
                max: ARTIFACT_MAX_FILES,
            });
        }
        let total_bytes: i64 = final_files.iter().map(|f| f.size).sum();
        if total_bytes as usize > ARTIFACT_MAX_TOTAL_BYTES {
            return Err(ArtifactStoreRefusal::TotalBytesTooLarge {
                max: ARTIFACT_MAX_TOTAL_BYTES,
            });
        }
        let validated_title = match cmd.title.as_deref() {
            Some(raw) => {
                Some(validate_artifact_title(raw).map_err(ArtifactStoreRefusal::InvalidInput)?)
            }
            None => None,
        };

        // Capture previous version author so we can notify them if another actor overwrote their files.
        let prev_author: Option<(String, String)> = sqlx::query_as(
            "SELECT created_by_kind, created_by_id FROM artifact_versions \
              WHERE artifact_id = ?1 AND version = ?2",
        )
        .bind(&cmd.artifact_id)
        .bind(current_version)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;

        let next_version = current_version + 1;
        let file_count = final_files.len() as i64;
        let effective_kind = ArtifactKind::infer(cmd.entry_path.as_str(), final_files.len());

        sqlx::query(
            "INSERT INTO artifact_versions (\
                artifact_id, version, entry_path, kind, note, file_count, total_bytes, \
                created_by_kind, created_by_id, created_at\
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )
        .bind(&cmd.artifact_id)
        .bind(next_version)
        .bind(cmd.entry_path.as_str())
        .bind(effective_kind.as_str())
        .bind(&cmd.note)
        .bind(file_count)
        .bind(total_bytes)
        .bind(cmd.actor.kind().as_str())
        .bind(cmd.actor.id_str())
        .bind(cmd.now_ms)
        .execute(&mut *tx)
        .await
        .map_err(driver)?;

        for file in &final_files {
            sqlx::query(
                "INSERT INTO artifact_version_files (\
                    artifact_id, version, rel_path, content_type, size, sha256, storage, storage_key\
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )
            .bind(&cmd.artifact_id)
            .bind(next_version)
            .bind(file.rel_path.as_str())
            .bind(&file.content_type)
            .bind(file.size)
            .bind(&file.sha256)
            .bind(file.storage.as_str())
            .bind(file.storage_key.as_str())
            .execute(&mut *tx)
            .await
            .map_err(driver)?;
        }

        let effective_title = validated_title.as_deref().unwrap_or(&current_title);
        if let Some(ref title) = validated_title {
            sqlx::query(
                "UPDATE artifacts SET current_version = ?1, title = ?2, updated_at = ?3 WHERE id = ?4",
            )
            .bind(next_version)
            .bind(title)
            .bind(cmd.now_ms)
            .bind(&cmd.artifact_id)
            .execute(&mut *tx)
            .await
            .map_err(driver)?;
        } else {
            sqlx::query("UPDATE artifacts SET current_version = ?1, updated_at = ?2 WHERE id = ?3")
                .bind(next_version)
                .bind(cmd.now_ms)
                .bind(&cmd.artifact_id)
                .execute(&mut *tx)
                .await
                .map_err(driver)?;
        }

        let note_preview = cmd.note.trim();
        let _activity_seq = bump_artifact_activity(
            &mut tx,
            &cmd.artifact_id,
            ArtifactActivityKind::VersionPushed,
            &cmd.actor,
            (!note_preview.is_empty()).then_some(note_preview),
            next_version,
            0,
            cmd.now_ms,
        )
        .await?;

        ensure_auto_follow(&mut tx, &cmd.artifact_id, &cmd.actor, cmd.now_ms).await?;
        advance_read_state(
            &mut tx,
            &cmd.artifact_id,
            cmd.actor.kind(),
            cmd.actor.id_str(),
            next_version,
            cmd.now_ms,
        )
        .await?;

        let version_excerpt = if note_preview.is_empty() {
            format!("v{next_version}")
        } else {
            format!("v{next_version} · {}", truncate_excerpt(note_preview, 140))
        };
        let human_notices = build_human_notices(
            &mut tx,
            &home,
            &cmd.artifact_id,
            effective_title,
            ArtifactActivityKind::VersionPushed,
            &cmd.actor,
            &[],
            Some((format!("art:{}:v{next_version}", cmd.artifact_id), version_excerpt)),
        )
        .await?;

        // If another agent authored the previous version and is subscribed, wake them (`your_file_changed`).
        let mut wakes = Vec::new();
        if let Some((prev_kind, prev_id)) = prev_author
            && prev_kind == "agent"
            && !(cmd.actor.kind() == ArtifactActorKind::Agent && cmd.actor.id_str() == prev_id)
            && is_subscribed(
                &mut tx,
                &cmd.artifact_id,
                ArtifactActorKind::Agent,
                &prev_id,
            )
            .await?
            && let Ok(prev_agent_id) = AgentId::parse(prev_id)
        {
            let actor_name =
                resolve_actor_name(&mut tx, cmd.actor.kind(), cmd.actor.id_str()).await?;
            let safe_title = sanitize_notice_inline(effective_title);
            let summary = format!(
                "@{actor_name} pushed v{next_version} of #artifact:{artifact_number} \"{safe_title}\" — run `silverhand artifact read '#artifact:{artifact_number}'` or `pull` before pushing."
            );
            wakes = enqueue_agent_notices(
                &mut tx,
                &home,
                &cmd.artifact_id,
                artifact_number,
                "turn",
                "your_file_changed",
                &summary,
                &[],
                &[prev_agent_id],
                &cmd.actor,
                cmd.now_ms,
            )
            .await?;
        }

        let detail = load_detail_in_tx(&mut tx, &cmd.artifact_id, Some(next_version)).await?;
        tx.commit().await.map_err(driver)?;
        Ok(ArtifactPushOutcome {
            detail,
            merged_files,
            wakes,
            human_notices,
        })
    }

    async fn settle_artifact(
        &self,
        cmd: SettleArtifactCommand,
    ) -> Result<ArtifactDetailRecord, ArtifactStoreRefusal> {
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;
        let row: Option<(String, i64, i64, String)> = sqlx::query_as(
            "SELECT home_conversation_id, current_version, artifact_number, title FROM artifacts WHERE id = ?",
        )
        .bind(&cmd.artifact_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some((home_raw, current_version, artifact_number, title)) = row else {
            return Err(ArtifactStoreRefusal::NotFound);
        };
        let home = ConversationId::parse(home_raw)
            .map_err(|_| corrupt("artifacts.home_conversation_id"))?;
        check_write_gate(&mut tx, &cmd.actor, &home).await?;

        match cmd.status {
            ArtifactStatus::Settled => {
                sqlx::query(
                    "UPDATE artifacts \
                        SET status = 'settled', settled_at = ?1, settled_version = ?2, \
                            settled_by_kind = ?3, settled_by_id = ?4, updated_at = ?1 \
                      WHERE id = ?5",
                )
                .bind(cmd.now_ms)
                .bind(current_version)
                .bind(cmd.actor.kind().as_str())
                .bind(cmd.actor.id_str())
                .bind(&cmd.artifact_id)
                .execute(&mut *tx)
                .await
                .map_err(driver)?;
            }
            ArtifactStatus::Working => {
                sqlx::query(
                    "UPDATE artifacts \
                        SET status = 'working', settled_at = NULL, settled_version = NULL, \
                            settled_by_kind = NULL, settled_by_id = NULL, updated_at = ?1 \
                      WHERE id = ?2",
                )
                .bind(cmd.now_ms)
                .bind(&cmd.artifact_id)
                .execute(&mut *tx)
                .await
                .map_err(driver)?;
            }
        }

        // Silent observe notice (does not wake agents) so followers see status change on next turn.
        let followers = subscribed_agents(&mut tx, &cmd.artifact_id).await?;
        if !followers.is_empty() {
            let actor_name =
                resolve_actor_name(&mut tx, cmd.actor.kind(), cmd.actor.id_str()).await?;
            let action = if cmd.status == ArtifactStatus::Settled {
                "settled"
            } else {
                "reopened"
            };
            let safe_title = sanitize_notice_inline(&title);
            let summary = format!(
                "@{actor_name} {action} #artifact:{artifact_number} \"{safe_title}\" (v{current_version}). No reply is needed."
            );
            let _ = enqueue_agent_notices(
                &mut tx,
                &home,
                &cmd.artifact_id,
                artifact_number,
                "observe",
                action,
                &summary,
                &[],
                &followers,
                &cmd.actor,
                cmd.now_ms,
            )
            .await?;
        }

        let detail = load_detail_in_tx(&mut tx, &cmd.artifact_id, None).await?;
        tx.commit().await.map_err(driver)?;
        Ok(detail)
    }

    async fn rename_artifact(
        &self,
        cmd: RenameArtifactCommand,
    ) -> Result<ArtifactDetailRecord, ArtifactStoreRefusal> {
        let title =
            validate_artifact_title(&cmd.title).map_err(ArtifactStoreRefusal::InvalidInput)?;
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;
        let home = resolve_artifact_home(&mut tx, &cmd.artifact_id).await?;
        check_write_gate(&mut tx, &cmd.actor, &home).await?;

        sqlx::query("UPDATE artifacts SET title = ?1, updated_at = ?2 WHERE id = ?3")
            .bind(&title)
            .bind(cmd.now_ms)
            .bind(&cmd.artifact_id)
            .execute(&mut *tx)
            .await
            .map_err(driver)?;

        let detail = load_detail_in_tx(&mut tx, &cmd.artifact_id, None).await?;
        tx.commit().await.map_err(driver)?;
        Ok(detail)
    }

    async fn list_comments_for_human(
        &self,
        viewer: &UserId,
        artifact_id: &str,
        query: ArtifactCommentsQuery,
    ) -> Result<ArtifactCommentsPageRecord, ArtifactStoreRefusal> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        let home = resolve_artifact_home(&mut tx, artifact_id).await?;
        if !human_can_read_conversation(&mut tx, viewer, &home).await? {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        load_comments_page(
            &mut tx,
            artifact_id,
            ArtifactActorKind::User,
            viewer.as_str(),
            query,
        )
        .await
    }

    async fn list_comments_for_agent(
        &self,
        agent_id: &AgentId,
        selector: ArtifactAgentSelector,
        query: ArtifactCommentsQuery,
        now_ms: i64,
    ) -> Result<ArtifactCommentsPageRecord, ArtifactStoreRefusal> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        let artifact_id = resolve_agent_selector(&mut tx, agent_id, selector).await?;
        let home = resolve_artifact_home(&mut tx, &artifact_id).await?;
        if !agent_can_read_conversation(&mut tx, agent_id, &home).await? {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        let page = load_comments_page(
            &mut tx,
            &artifact_id,
            ArtifactActorKind::Agent,
            agent_id.as_str(),
            query,
        )
        .await?;
        let seen_row: Option<(i64, i64)> = sqlx::query_as(
            "SELECT last_seen_version, last_seen_comment_seq FROM artifact_read_state \
              WHERE artifact_id = ?1 AND actor_kind = 'agent' AND actor_id = ?2",
        )
        .bind(&artifact_id)
        .bind(agent_id.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let existing_seen_seq = seen_row.map_or(0, |(_, seq)| seq);
        let returned_max_seq = page
            .comments
            .iter()
            .map(|c| c.comment_seq)
            .max()
            .unwrap_or(0);
        let after_seq_within_seen = query.after_seq.is_none_or(|seq| seq <= existing_seen_seq);
        let target_seq = if !page.has_more && query.status.is_none() && after_seq_within_seen {
            let all_max_seq: i64 = sqlx::query_scalar(
                "SELECT COALESCE(MAX(comment_seq), 0) FROM artifact_comments \
                  WHERE artifact_id = ?1 AND state = 'published'",
            )
            .bind(&artifact_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(driver)?;
            returned_max_seq.max(all_max_seq)
        } else {
            returned_max_seq
        };
        drop(tx);

        let needs_update = seen_row.is_none_or(|(seen_ver, seen_seq)| {
            seen_ver < page.current_version || seen_seq < target_seq
        });
        if needs_update {
            sqlx::query(
                "INSERT INTO artifact_read_state \
                    (artifact_id, actor_kind, actor_id, last_seen_version, last_seen_comment_seq, updated_at) \
                 VALUES (?1, 'agent', ?2, ?3, ?4, ?5) \
                 ON CONFLICT(artifact_id, actor_kind, actor_id) \
                 DO UPDATE SET \
                    last_seen_version = MAX(artifact_read_state.last_seen_version, excluded.last_seen_version), \
                    last_seen_comment_seq = MAX(artifact_read_state.last_seen_comment_seq, excluded.last_seen_comment_seq), \
                    updated_at = excluded.updated_at \
                 WHERE artifact_read_state.last_seen_version < excluded.last_seen_version \
                    OR artifact_read_state.last_seen_comment_seq < excluded.last_seen_comment_seq",
            )
            .bind(&artifact_id)
            .bind(agent_id.as_str())
            .bind(page.current_version)
            .bind(target_seq)
            .bind(now_ms)
            .execute(&self.pool)
            .await
            .map_err(driver)?;
        }
        Ok(page)
    }

    async fn create_comment(
        &self,
        cmd: CreateArtifactCommentCommand,
    ) -> Result<ArtifactCommentMutationOutcome, ArtifactStoreRefusal> {
        validate_comment_input(&cmd.body, cmd.anchor_json.as_deref(), &cmd.attachment_ids)?;
        if cmd.draft && !cmd.resolve_comment_ids.is_empty() {
            return Err(ArtifactStoreRefusal::InvalidInput(
                "cannot resolve comments while saving a draft".to_owned(),
            ));
        }
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;

        let row: Option<(String, i64, i64, String, String)> = sqlx::query_as(
            "SELECT home_conversation_id, artifact_number, current_version, status, title \
               FROM artifacts WHERE id = ?",
        )
        .bind(&cmd.artifact_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some((home_raw, artifact_number, current_version, status_raw, title)) = row else {
            return Err(ArtifactStoreRefusal::NotFound);
        };
        let home = ConversationId::parse(home_raw)
            .map_err(|_| corrupt("artifacts.home_conversation_id"))?;
        let artifact_status =
            ArtifactStatus::parse(&status_raw).ok_or(corrupt("artifacts.status"))?;
        check_write_gate(&mut tx, &cmd.actor, &home).await?;

        let target_version = cmd.version.unwrap_or(current_version);
        let version_exists: Option<i64> = sqlx::query_scalar(
            "SELECT version FROM artifact_versions WHERE artifact_id = ?1 AND version = ?2",
        )
        .bind(&cmd.artifact_id)
        .bind(target_version)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        if version_exists.is_none() {
            return Err(ArtifactStoreRefusal::InvalidInput(format!(
                "version {target_version} does not exist"
            )));
        }

        // Normalize parent_comment_id: replies always attach to the root thread comment.
        let parent_comment_id = if let Some(ref pid) = cmd.parent_comment_id {
            let parent_row: Option<(Option<String>, String)> = sqlx::query_as(
                "SELECT parent_comment_id, state FROM artifact_comments \
                  WHERE id = ?1 AND artifact_id = ?2",
            )
            .bind(pid)
            .bind(&cmd.artifact_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(driver)?;
            let Some((grandparent, state)) = parent_row else {
                return Err(ArtifactStoreRefusal::CommentNotFound);
            };
            if state != "published" {
                return Err(ArtifactStoreRefusal::InvalidInput(
                    "cannot reply to an unpublished draft".to_owned(),
                ));
            }
            Some(grandparent.unwrap_or_else(|| pid.clone()))
        } else {
            None
        };

        for att_id in &cmd.attachment_ids {
            let exists: Option<i64> = sqlx::query_scalar(
                "SELECT 1 FROM attachments WHERE id = ?1 AND channel_id = ?2",
            )
            .bind(att_id)
            .bind(home.as_str())
            .fetch_optional(&mut *tx)
            .await
            .map_err(driver)?;
            if exists.is_none() {
                return Err(ArtifactStoreRefusal::InvalidInput(format!(
                    "attachment '{att_id}' not found in artifact conversation"
                )));
            }
        }

        let attachment_ids_json =
            serde_json::to_string(&cmd.attachment_ids).unwrap_or_else(|_| "[]".to_owned());

        let (state_str, comment_seq) = if cmd.draft {
            let draft_count: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM artifact_comments \
                  WHERE artifact_id = ?1 AND state = 'draft' AND author_kind = ?2 AND author_id = ?3",
            )
            .bind(&cmd.artifact_id)
            .bind(cmd.actor.kind().as_str())
            .bind(cmd.actor.id_str())
            .fetch_one(&mut *tx)
            .await
            .map_err(driver)?;
            if draft_count >= ARTIFACT_MAX_DRAFTS_PER_ACTOR {
                return Err(ArtifactStoreRefusal::InvalidInput(format!(
                    "draft limit ({ARTIFACT_MAX_DRAFTS_PER_ACTOR}) reached for this artifact"
                )));
            }
            ("draft", 0)
        } else {
            let next_seq: i64 = sqlx::query_scalar(
                "SELECT COALESCE(MAX(comment_seq), 0) + 1 FROM artifact_comments \
                  WHERE artifact_id = ?1 AND state = 'published'",
            )
            .bind(&cmd.artifact_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(driver)?;
            ("published", next_seq)
        };

        sqlx::query(
            "INSERT INTO artifact_comments (\
                id, artifact_id, comment_seq, version, parent_comment_id, review_id, \
                anchor_json, body, attachment_ids, state, status, author_kind, author_id, \
                created_at, updated_at\
            ) VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?7, ?8, ?9, 'open', ?10, ?11, ?12, ?12)",
        )
        .bind(&cmd.id)
        .bind(&cmd.artifact_id)
        .bind(comment_seq)
        .bind(target_version)
        .bind(&parent_comment_id)
        .bind(&cmd.anchor_json)
        .bind(&cmd.body)
        .bind(&attachment_ids_json)
        .bind(state_str)
        .bind(cmd.actor.kind().as_str())
        .bind(cmd.actor.id_str())
        .bind(cmd.now_ms)
        .execute(&mut *tx)
        .await
        .map_err(driver)?;

        let mut wakes = Vec::new();
        let mut resolved_comments = Vec::new();
        let mut human_notices = Vec::new();
        if !cmd.draft {
            // Replying to a resolved thread reopens it automatically (matching Raft).
            // Applied BEFORE `resolve_comment_ids` so `--reply-to <root> --resolve <root>`
            // atomically ends in the `resolved` state.
            if let Some(ref root_id) = parent_comment_id {
                sqlx::query(
                    "UPDATE artifact_comments \
                        SET status = 'open', resolved_at = NULL, resolved_version = NULL, \
                            resolved_by_kind = NULL, resolved_by_id = NULL, updated_at = ?1 \
                      WHERE id = ?2 AND status = 'resolved'",
                )
                .bind(cmd.now_ms)
                .bind(root_id)
                .execute(&mut *tx)
                .await
                .map_err(driver)?;
            }

            if !cmd.resolve_comment_ids.is_empty() {
                resolved_comments = resolve_comments_in_tx(
                    &mut tx,
                    &home,
                    &cmd.artifact_id,
                    artifact_number,
                    current_version,
                    &title,
                    &cmd.actor,
                    &cmd.resolve_comment_ids,
                    ArtifactCommentStatus::Resolved,
                    cmd.now_ms,
                )
                .await?;
            }

            let excerpt_for_activity = truncate_excerpt(cmd.body.trim(), 180);
            let activity_seq = bump_artifact_activity(
                &mut tx,
                &cmd.artifact_id,
                ArtifactActivityKind::CommentAdded,
                &cmd.actor,
                (!excerpt_for_activity.is_empty()).then_some(excerpt_for_activity.as_str()),
                target_version,
                resolved_comments.len() as i64,
                cmd.now_ms,
            )
            .await?;

            ensure_auto_follow(&mut tx, &cmd.artifact_id, &cmd.actor, cmd.now_ms).await?;
            advance_read_state(
                &mut tx,
                &cmd.artifact_id,
                cmd.actor.kind(),
                cmd.actor.id_str(),
                current_version,
                cmd.now_ms,
            )
            .await?;

            // Mentioned humans are force-followed and receive directed `artifact_mentions`.
            let mentioned_humans =
                resolve_mentioned_humans(&mut tx, &home, &cmd.body, &cmd.actor).await?;
            record_human_mentions(
                &mut tx,
                &cmd.artifact_id,
                &cmd.id,
                activity_seq,
                &mentioned_humans,
                cmd.now_ms,
            )
            .await?;
            let alert_excerpt = if excerpt_for_activity.is_empty() {
                title.clone()
            } else {
                excerpt_for_activity.clone()
            };
            human_notices = build_human_notices(
                &mut tx,
                &home,
                &cmd.artifact_id,
                &title,
                ArtifactActivityKind::CommentAdded,
                &cmd.actor,
                &mentioned_humans,
                Some((format!("artcmt:{}", cmd.id), alert_excerpt)),
            )
            .await?;

            // Mentioned agents are force-followed (reactivates even after unfollow).
            let mentioned = resolve_mentioned_agents(&mut tx, &home, &cmd.body).await?;
            for agent_id in &mentioned {
                force_follow(
                    &mut tx,
                    &cmd.artifact_id,
                    ArtifactActorKind::Agent,
                    agent_id.as_str(),
                    cmd.now_ms,
                )
                .await?;
            }
            let mut recipients = subscribed_agents(&mut tx, &cmd.artifact_id).await?;
            recipients.extend(mentioned);

            if !recipients.is_empty() {
                let actor_name =
                    resolve_actor_name(&mut tx, cmd.actor.kind(), cmd.actor.id_str()).await?;
                let where_part = summarize_anchor(cmd.anchor_json.as_deref())
                    .map(|s| format!(" ({s})"))
                    .unwrap_or_default();
                let excerpt = truncate_excerpt(cmd.body.trim(), 180);
                let att_suffix = match cmd.attachment_ids.len() {
                    0 => String::new(),
                    1 => " (+1 attachment)".to_owned(),
                    n => format!(" (+{n} attachments)"),
                };
                let body_part = if excerpt.is_empty() {
                    att_suffix
                } else {
                    format!(": \"{excerpt}\"{att_suffix}")
                };
                let reply_root = cmd.parent_comment_id.as_deref().unwrap_or(&cmd.id);
                let safe_title = sanitize_notice_inline(&title);
                let summary = format!(
                    "@{actor_name} commented on #artifact:{artifact_number} \"{safe_title}\" (v{target_version}){where_part} (comment_id={}){body_part} — inspect with `silverhand artifact comments '#artifact:{artifact_number}'` and reply in the artifact with `silverhand artifact comment '#artifact:{artifact_number}' --reply-to {reply_root}` (if this comment is no longer listed, it was deleted — ignore silently).",
                    cmd.id,
                );
                let comment_ids = [cmd.id.as_str()];
                wakes = enqueue_agent_notices(
                    &mut tx,
                    &home,
                    &cmd.artifact_id,
                    artifact_number,
                    "turn",
                    "comment",
                    &summary,
                    &comment_ids,
                    &recipients,
                    &cmd.actor,
                    cmd.now_ms,
                )
                .await?;
            }
        }

        let comment = load_comment_by_id(&mut tx, &cmd.id).await?;
        tx.commit().await.map_err(driver)?;
        Ok(ArtifactCommentMutationOutcome {
            comment,
            resolved_comments,
            home_conversation_id: home,
            artifact_number,
            current_version,
            artifact_status,
            wakes,
            human_notices,
        })
    }

    async fn update_comment(
        &self,
        cmd: UpdateArtifactCommentCommand,
    ) -> Result<ArtifactCommentMutationOutcome, ArtifactStoreRefusal> {
        if cmd.body.trim().is_empty() || cmd.body.chars().count() > ARTIFACT_COMMENT_MAX_CHARS {
            return Err(ArtifactStoreRefusal::InvalidInput(
                "comment body must be between 1 and 10000 characters".to_owned(),
            ));
        }
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;
        let meta: Option<(String, i64, i64, String)> = sqlx::query_as(
            "SELECT home_conversation_id, artifact_number, current_version, status \
               FROM artifacts WHERE id = ?",
        )
        .bind(&cmd.artifact_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some((home_raw, artifact_number, current_version, status_raw)) = meta else {
            return Err(ArtifactStoreRefusal::NotFound);
        };
        let home = ConversationId::parse(home_raw)
            .map_err(|_| corrupt("artifacts.home_conversation_id"))?;
        let artifact_status =
            ArtifactStatus::parse(&status_raw).ok_or(corrupt("artifacts.status"))?;
        check_write_gate(&mut tx, &cmd.actor, &home).await?;

        let existing: Option<(String, String)> = sqlx::query_as(
            "SELECT author_kind, author_id FROM artifact_comments WHERE id = ?1 AND artifact_id = ?2",
        )
        .bind(&cmd.comment_id)
        .bind(&cmd.artifact_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some((ak, aid)) = existing else {
            return Err(ArtifactStoreRefusal::CommentNotFound);
        };
        if ak != cmd.actor.kind().as_str() || aid != cmd.actor.id_str() {
            return Err(ArtifactStoreRefusal::Forbidden);
        }

        sqlx::query("UPDATE artifact_comments SET body = ?1, updated_at = ?2 WHERE id = ?3")
            .bind(&cmd.body)
            .bind(cmd.now_ms)
            .bind(&cmd.comment_id)
            .execute(&mut *tx)
            .await
            .map_err(driver)?;

        let comment = load_comment_by_id(&mut tx, &cmd.comment_id).await?;
        tx.commit().await.map_err(driver)?;
        Ok(ArtifactCommentMutationOutcome {
            comment,
            resolved_comments: Vec::new(),
            home_conversation_id: home,
            artifact_number,
            current_version,
            artifact_status,
            wakes: Vec::new(),
            human_notices: Vec::new(),
        })
    }

    async fn delete_comment(
        &self,
        cmd: DeleteArtifactCommentCommand,
    ) -> Result<Option<ArtifactChangedFact>, ArtifactStoreRefusal> {
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;
        let meta: Option<(String, i64, i64, String)> = sqlx::query_as(
            "SELECT home_conversation_id, artifact_number, current_version, status \
               FROM artifacts WHERE id = ?",
        )
        .bind(&cmd.artifact_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some((home_raw, artifact_number, current_version, status_raw)) = meta else {
            return Err(ArtifactStoreRefusal::NotFound);
        };
        let home = ConversationId::parse(home_raw)
            .map_err(|_| corrupt("artifacts.home_conversation_id"))?;
        let artifact_status =
            ArtifactStatus::parse(&status_raw).ok_or(corrupt("artifacts.status"))?;
        check_write_gate(&mut tx, &cmd.actor, &home).await?;

        let existing: Option<(String, String, String)> = sqlx::query_as(
            "SELECT author_kind, author_id, state FROM artifact_comments \
              WHERE id = ?1 AND artifact_id = ?2",
        )
        .bind(&cmd.comment_id)
        .bind(&cmd.artifact_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some((ak, aid, state)) = existing else {
            return Err(ArtifactStoreRefusal::CommentNotFound);
        };
        if ak != cmd.actor.kind().as_str() || aid != cmd.actor.id_str() {
            return Err(ArtifactStoreRefusal::Forbidden);
        }

        if state == "published" {
            let reply_count: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM artifact_comments WHERE parent_comment_id = ?1 AND state = 'published'",
            )
            .bind(&cmd.comment_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(driver)?;
            if reply_count > 0 {
                return Err(ArtifactStoreRefusal::InvalidInput(
                    "cannot delete a comment that has replies".to_owned(),
                ));
            }
        }

        sqlx::query("DELETE FROM artifact_comments WHERE id = ?1")
            .bind(&cmd.comment_id)
            .execute(&mut *tx)
            .await
            .map_err(driver)?;
        if state == "published" {
            // Cancel unclaimed, undelivered artifact notices that only reference deleted comments.
            sqlx::query(
                "DELETE FROM conversation_inboxes \
                  WHERE conversation_id = ?1 \
                    AND notice_kind = 'artifact' \
                    AND delivered_at IS NULL \
                    AND failed_at IS NULL \
                    AND in_flight_owner IS NULL \
                    AND json_extract(notice_payload, '$.artifact_id') = ?2 \
                    AND json_type(notice_payload, '$.comment_ids') = 'array' \
                    AND EXISTS ( \
                          SELECT 1 \
                            FROM json_each(notice_payload, '$.comment_ids') je \
                           WHERE je.value = ?3 \
                        ) \
                    AND NOT EXISTS ( \
                          SELECT 1 \
                            FROM json_each(notice_payload, '$.comment_ids') je \
                            JOIN artifact_comments ac \
                              ON ac.id = je.value \
                             AND ac.artifact_id = ?2 \
                             AND ac.state = 'published' \
                        )",
            )
            .bind(home.as_str())
            .bind(&cmd.artifact_id)
            .bind(&cmd.comment_id)
            .execute(&mut *tx)
            .await
            .map_err(driver)?;
        }
        tx.commit().await.map_err(driver)?;

        Ok(if state == "published" {
            Some(ArtifactChangedFact {
                artifact_id: cmd.artifact_id,
                artifact_number,
                home_conversation_id: home,
                current_version,
                status: artifact_status,
                reason: ArtifactChangedReason::CommentDeleted,
            })
        } else {
            None
        })
    }

    async fn submit_review(
        &self,
        cmd: SubmitArtifactReviewCommand,
    ) -> Result<ArtifactReviewOutcome, ArtifactStoreRefusal> {
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;
        let meta: Option<(String, i64, i64, String, String)> = sqlx::query_as(
            "SELECT home_conversation_id, artifact_number, current_version, status, title \
               FROM artifacts WHERE id = ?",
        )
        .bind(&cmd.artifact_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some((home_raw, artifact_number, current_version, status_raw, title)) = meta else {
            return Err(ArtifactStoreRefusal::NotFound);
        };
        let home = ConversationId::parse(home_raw)
            .map_err(|_| corrupt("artifacts.home_conversation_id"))?;
        let artifact_status =
            ArtifactStatus::parse(&status_raw).ok_or(corrupt("artifacts.status"))?;
        check_write_gate(&mut tx, &cmd.actor, &home).await?;

        let draft_rows: Vec<(String, String, Option<String>)> = sqlx::query_as(
            "SELECT id, body, parent_comment_id FROM artifact_comments \
              WHERE artifact_id = ?1 AND state = 'draft' AND author_kind = ?2 AND author_id = ?3 \
              ORDER BY created_at ASC, id ASC",
        )
        .bind(&cmd.artifact_id)
        .bind(cmd.actor.kind().as_str())
        .bind(cmd.actor.id_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(driver)?;

        if draft_rows.is_empty() {
            return Err(ArtifactStoreRefusal::InvalidInput(
                "no draft comments to submit".to_owned(),
            ));
        }

        let mut next_seq: i64 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(comment_seq), 0) + 1 FROM artifact_comments \
              WHERE artifact_id = ?1 AND state = 'published'",
        )
        .bind(&cmd.artifact_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(driver)?;

        let mut mentioned_all: Vec<AgentId> = Vec::new();
        let mut mentioned_humans_by_comment: Vec<(String, Vec<UserId>)> = Vec::new();
        let mut mentioned_humans_all: Vec<UserId> = Vec::new();
        let mut published_ids: Vec<String> = Vec::with_capacity(draft_rows.len());

        for (draft_id, body, parent_id) in &draft_rows {
            sqlx::query(
                "UPDATE artifact_comments \
                    SET state = 'published', comment_seq = ?1, review_id = ?2, updated_at = ?3 \
                  WHERE id = ?4",
            )
            .bind(next_seq)
            .bind(&cmd.review_id)
            .bind(cmd.now_ms)
            .bind(draft_id)
            .execute(&mut *tx)
            .await
            .map_err(driver)?;
            next_seq += 1;
            published_ids.push(draft_id.clone());

            if let Some(root_id) = parent_id {
                sqlx::query(
                    "UPDATE artifact_comments \
                        SET status = 'open', resolved_at = NULL, resolved_version = NULL, \
                            resolved_by_kind = NULL, resolved_by_id = NULL, updated_at = ?1 \
                      WHERE id = ?2 AND status = 'resolved'",
                )
                .bind(cmd.now_ms)
                .bind(root_id)
                .execute(&mut *tx)
                .await
                .map_err(driver)?;
            }

            let mentioned = resolve_mentioned_agents(&mut tx, &home, body).await?;
            mentioned_all.extend(mentioned);
            let mentioned_humans =
                resolve_mentioned_humans(&mut tx, &home, body, &cmd.actor).await?;
            if !mentioned_humans.is_empty() {
                mentioned_humans_all.extend(mentioned_humans.iter().cloned());
                mentioned_humans_by_comment.push((draft_id.clone(), mentioned_humans));
            }
        }

        let first_review_excerpt = draft_rows
            .first()
            .map(|(_, b, _)| truncate_excerpt(b.trim(), 140))
            .unwrap_or_default();
        let activity_seq = bump_artifact_activity(
            &mut tx,
            &cmd.artifact_id,
            ArtifactActivityKind::CommentAdded,
            &cmd.actor,
            (!first_review_excerpt.is_empty()).then_some(first_review_excerpt.as_str()),
            current_version,
            published_ids.len() as i64,
            cmd.now_ms,
        )
        .await?;

        ensure_auto_follow(&mut tx, &cmd.artifact_id, &cmd.actor, cmd.now_ms).await?;
        advance_read_state(
            &mut tx,
            &cmd.artifact_id,
            cmd.actor.kind(),
            cmd.actor.id_str(),
            current_version,
            cmd.now_ms,
        )
        .await?;

        for (cid, users) in &mentioned_humans_by_comment {
            record_human_mentions(&mut tx, &cmd.artifact_id, cid, activity_seq, users, cmd.now_ms)
                .await?;
        }
        let alert_excerpt = if first_review_excerpt.is_empty() {
            title.clone()
        } else {
            first_review_excerpt.clone()
        };
        let human_notices = build_human_notices(
            &mut tx,
            &home,
            &cmd.artifact_id,
            &title,
            ArtifactActivityKind::CommentAdded,
            &cmd.actor,
            &mentioned_humans_all,
            Some((format!("artrev:{}", cmd.review_id), alert_excerpt)),
        )
        .await?;

        for agent_id in &mentioned_all {
            force_follow(
                &mut tx,
                &cmd.artifact_id,
                ArtifactActorKind::Agent,
                agent_id.as_str(),
                cmd.now_ms,
            )
            .await?;
        }
        let mut recipients = subscribed_agents(&mut tx, &cmd.artifact_id).await?;
        recipients.extend(mentioned_all);

        let wakes = if !recipients.is_empty() {
            let actor_name =
                resolve_actor_name(&mut tx, cmd.actor.kind(), cmd.actor.id_str()).await?;
            let count = published_ids.len();
            let noun = if count == 1 { "comment" } else { "comments" };
            let first_excerpt = draft_rows
                .first()
                .map(|(_, b, _)| truncate_excerpt(b.trim(), 140))
                .unwrap_or_default();
            let safe_title = sanitize_notice_inline(&title);
            let summary = format!(
                "@{actor_name} submitted a review ({count} {noun}) on #artifact:{artifact_number} \"{safe_title}\" (v{current_version}), starting with: \"{first_excerpt}\" — inspect all with `silverhand artifact comments '#artifact:{artifact_number}'` (if none are listed, they were deleted — ignore silently)."
            );
            let comment_ids: Vec<&str> = published_ids.iter().map(String::as_str).collect();
            enqueue_agent_notices(
                &mut tx,
                &home,
                &cmd.artifact_id,
                artifact_number,
                "turn",
                "review",
                &summary,
                &comment_ids,
                &recipients,
                &cmd.actor,
                cmd.now_ms,
            )
            .await?
        } else {
            Vec::new()
        };

        let mut comments = Vec::with_capacity(published_ids.len());
        for cid in &published_ids {
            comments.push(load_comment_by_id(&mut tx, cid).await?);
        }
        tx.commit().await.map_err(driver)?;
        Ok(ArtifactReviewOutcome {
            review_id: cmd.review_id,
            comments,
            home_conversation_id: home,
            artifact_number,
            current_version,
            artifact_status,
            wakes,
            human_notices,
        })
    }

    async fn resolve_comment(
        &self,
        cmd: ResolveArtifactCommentCommand,
    ) -> Result<ArtifactResolveCommentsOutcome, ArtifactStoreRefusal> {
        if cmd.comment_ids.is_empty() {
            return Err(ArtifactStoreRefusal::InvalidInput(
                "at least one comment_id is required".to_owned(),
            ));
        }
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;
        let meta: Option<(String, i64, i64, String, String)> = sqlx::query_as(
            "SELECT home_conversation_id, artifact_number, current_version, status, title \
               FROM artifacts WHERE id = ?",
        )
        .bind(&cmd.artifact_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some((home_raw, artifact_number, current_version, status_raw, title)) = meta else {
            return Err(ArtifactStoreRefusal::NotFound);
        };
        let home = ConversationId::parse(home_raw)
            .map_err(|_| corrupt("artifacts.home_conversation_id"))?;
        let artifact_status =
            ArtifactStatus::parse(&status_raw).ok_or(corrupt("artifacts.status"))?;
        check_write_gate(&mut tx, &cmd.actor, &home).await?;

        let comments = resolve_comments_in_tx(
            &mut tx,
            &home,
            &cmd.artifact_id,
            artifact_number,
            current_version,
            &title,
            &cmd.actor,
            &cmd.comment_ids,
            cmd.status,
            cmd.now_ms,
        )
        .await?;

        let mut human_notices = Vec::new();
        if cmd.status == ArtifactCommentStatus::Resolved {
            let _activity_seq = bump_artifact_activity(
                &mut tx,
                &cmd.artifact_id,
                ArtifactActivityKind::CommentResolved,
                &cmd.actor,
                None,
                current_version,
                comments.len() as i64,
                cmd.now_ms,
            )
            .await?;
            advance_read_state(
                &mut tx,
                &cmd.artifact_id,
                cmd.actor.kind(),
                cmd.actor.id_str(),
                current_version,
                cmd.now_ms,
            )
            .await?;
            // Silent resolve enters Activity & lights up red dots for followers,
            // but deliberately emits no interruptive `message_alert` popup (`None`).
            human_notices = build_human_notices(
                &mut tx,
                &home,
                &cmd.artifact_id,
                &title,
                ArtifactActivityKind::CommentResolved,
                &cmd.actor,
                &[],
                None,
            )
            .await?;
        }

        tx.commit().await.map_err(driver)?;
        Ok(ArtifactResolveCommentsOutcome {
            comments,
            home_conversation_id: home,
            artifact_number,
            current_version,
            artifact_status,
            wakes: Vec::new(),
            human_notices,
        })
    }

    async fn set_follow(
        &self,
        cmd: SetArtifactFollowCommand,
    ) -> Result<ArtifactFollowOutcome, ArtifactStoreRefusal> {
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;
        let meta: Option<(String, i64, i64, String)> = sqlx::query_as(
            "SELECT home_conversation_id, artifact_number, current_version, status \
               FROM artifacts WHERE id = ?1",
        )
        .bind(&cmd.artifact_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some((home_raw, artifact_number, current_version, status_raw)) = meta else {
            return Err(ArtifactStoreRefusal::NotFound);
        };
        let home = ConversationId::parse(home_raw)
            .map_err(|_| corrupt("artifacts.home_conversation_id"))?;
        let status = ArtifactStatus::parse(&status_raw).ok_or(corrupt("artifacts.status"))?;
        let can_read = match &cmd.actor {
            ArtifactWriteActor::Human(uid) => {
                human_can_read_conversation(&mut tx, uid, &home).await?
            }
            ArtifactWriteActor::Agent(aid) => {
                agent_can_read_conversation(&mut tx, aid, &home).await?
            }
        };
        if !can_read {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        sqlx::query(
            "INSERT INTO artifact_subscriptions (artifact_id, actor_kind, actor_id, subscribed, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5) \
             ON CONFLICT(artifact_id, actor_kind, actor_id) \
             DO UPDATE SET subscribed = excluded.subscribed, updated_at = excluded.updated_at",
        )
        .bind(&cmd.artifact_id)
        .bind(cmd.actor.kind().as_str())
        .bind(cmd.actor.id_str())
        .bind(if cmd.follow { 1_i64 } else { 0_i64 })
        .bind(cmd.now_ms)
        .execute(&mut *tx)
        .await
        .map_err(driver)?;
        if cmd.follow {
            advance_read_state(
                &mut tx,
                &cmd.artifact_id,
                cmd.actor.kind(),
                cmd.actor.id_str(),
                current_version,
                cmd.now_ms,
            )
            .await?;
        }
        tx.commit().await.map_err(driver)?;
        Ok(ArtifactFollowOutcome {
            following: cmd.follow,
            fact: ArtifactChangedFact {
                artifact_id: cmd.artifact_id,
                artifact_number,
                home_conversation_id: home,
                current_version,
                status,
                reason: ArtifactChangedReason::FollowersChanged,
            },
        })
    }
}

fn unix_now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

async fn resolve_agent_selector(
    tx: &mut Transaction<'_, Sqlite>,
    agent_id: &AgentId,
    selector: ArtifactAgentSelector,
) -> Result<String, ArtifactStoreRefusal> {
    match selector {
        ArtifactAgentSelector::ById(id) => Ok(id),
        ArtifactAgentSelector::ByNumberInConversation {
            conversation_id,
            artifact_number,
        } => {
            if !agent_can_read_conversation(tx, agent_id, &conversation_id).await? {
                return Err(ArtifactStoreRefusal::NotFound);
            }
            let conv_ws: Option<(String, Option<String>)> = sqlx::query_as(
                "SELECT placement_kind, workspace_id FROM conversations WHERE id = ?",
            )
            .bind(conversation_id.as_str())
            .fetch_optional(&mut **tx)
            .await
            .map_err(driver)?;
            let Some((placement, ws_id)) = conv_ws else {
                return Err(ArtifactStoreRefusal::NotFound);
            };
            let found: Option<String> = if placement == "workspace" {
                let Some(ws) = ws_id else {
                    return Err(ArtifactStoreRefusal::NotFound);
                };
                sqlx::query_scalar(
                    "SELECT id FROM artifacts WHERE workspace_id = ? AND artifact_number = ?",
                )
                .bind(ws)
                .bind(artifact_number)
                .fetch_optional(&mut **tx)
                .await
                .map_err(driver)?
            } else {
                sqlx::query_scalar(
                    "SELECT id FROM artifacts \
                      WHERE workspace_id IS NULL AND home_conversation_id = ? AND artifact_number = ?",
                )
                .bind(conversation_id.as_str())
                .bind(artifact_number)
                .fetch_optional(&mut **tx)
                .await
                .map_err(driver)?
            };
            found.ok_or(ArtifactStoreRefusal::NotFound)
        }
        ArtifactAgentSelector::ByNumberInWorkspace {
            workspace_id,
            artifact_number,
        } => sqlx::query_scalar(
            "SELECT id FROM artifacts WHERE workspace_id = ? AND artifact_number = ?",
        )
        .bind(workspace_id.as_str())
        .bind(artifact_number)
        .fetch_optional(&mut **tx)
        .await
        .map_err(driver)?
        .ok_or(ArtifactStoreRefusal::NotFound),
    }
}

async fn load_version_file_inputs(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
    version: i64,
) -> Result<HashMap<String, ArtifactFileInput>, ArtifactStoreRefusal> {
    let rows = sqlx::query(
        "SELECT rel_path, content_type, size, sha256, storage, storage_key \
           FROM artifact_version_files \
          WHERE artifact_id = ?1 AND version = ?2",
    )
    .bind(artifact_id)
    .bind(version)
    .fetch_all(&mut **tx)
    .await
    .map_err(driver)?;
    let mut map = HashMap::with_capacity(rows.len());
    for row in rows {
        let rec = decode_file_row(&row)?;
        let rel_path = NormalizedRelPath::parse(&rec.rel_path)
            .map_err(|_| corrupt("artifact_version_files.rel_path"))?;
        map.insert(
            rec.rel_path,
            ArtifactFileInput {
                rel_path,
                content_type: rec.content_type,
                size: rec.size,
                sha256: rec.sha256,
                storage: rec.storage,
                storage_key: rec.storage_key,
            },
        );
    }
    Ok(map)
}

async fn ensure_auto_follow(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
    actor: &ArtifactWriteActor,
    now_ms: i64,
) -> Result<(), ArtifactStoreRefusal> {
    sqlx::query(
        "INSERT INTO artifact_subscriptions (artifact_id, actor_kind, actor_id, subscribed, updated_at) \
         VALUES (?1, ?2, ?3, 1, ?4) \
         ON CONFLICT(artifact_id, actor_kind, actor_id) DO NOTHING",
    )
    .bind(artifact_id)
    .bind(actor.kind().as_str())
    .bind(actor.id_str())
    .bind(now_ms)
    .execute(&mut **tx)
    .await
    .map_err(driver)?;
    Ok(())
}

async fn force_follow(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
    actor_kind: ArtifactActorKind,
    actor_id: &str,
    now_ms: i64,
) -> Result<(), ArtifactStoreRefusal> {
    sqlx::query(
        "INSERT INTO artifact_subscriptions (artifact_id, actor_kind, actor_id, subscribed, updated_at) \
         VALUES (?1, ?2, ?3, 1, ?4) \
         ON CONFLICT(artifact_id, actor_kind, actor_id) \
         DO UPDATE SET subscribed = 1, updated_at = excluded.updated_at",
    )
    .bind(artifact_id)
    .bind(actor_kind.as_str())
    .bind(actor_id)
    .bind(now_ms)
    .execute(&mut **tx)
    .await
    .map_err(driver)?;
    Ok(())
}

async fn is_subscribed(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
    actor_kind: ArtifactActorKind,
    actor_id: &str,
) -> Result<bool, ArtifactStoreRefusal> {
    let sub: Option<i64> = sqlx::query_scalar(
        "SELECT subscribed FROM artifact_subscriptions \
          WHERE artifact_id = ?1 AND actor_kind = ?2 AND actor_id = ?3",
    )
    .bind(artifact_id)
    .bind(actor_kind.as_str())
    .bind(actor_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(driver)?;
    if let Some(flag) = sub {
        return Ok(flag == 1);
    }
    // Pre-M2 artifacts created before v118 have no explicit subscription rows:
    // treat the creator and version authors as implicitly following unless they
    // explicitly unfollowed (subscribed = 0).
    let implicit: i64 = sqlx::query_scalar(
        "SELECT EXISTS (\
            SELECT 1 FROM artifacts \
             WHERE id = ?1 AND creator_kind = ?2 AND creator_id = ?3 \
            UNION ALL \
            SELECT 1 FROM artifact_versions \
             WHERE artifact_id = ?1 AND created_by_kind = ?2 AND created_by_id = ?3\
        )",
    )
    .bind(artifact_id)
    .bind(actor_kind.as_str())
    .bind(actor_id)
    .fetch_one(&mut **tx)
    .await
    .map_err(driver)?;
    Ok(implicit == 1)
}

async fn load_followers(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
    home: &ConversationId,
) -> Result<Vec<ArtifactActor>, ArtifactStoreRefusal> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT actor_kind, actor_id FROM (\
            SELECT actor_kind, actor_id FROM artifact_subscriptions \
             WHERE artifact_id = ?1 AND subscribed = 1 \
            UNION \
            SELECT creator_kind AS actor_kind, creator_id AS actor_id FROM artifacts \
             WHERE id = ?1 \
            UNION \
            SELECT created_by_kind AS actor_kind, created_by_id AS actor_id FROM artifact_versions \
             WHERE artifact_id = ?1\
         ) candidates \
         WHERE NOT EXISTS (\
            SELECT 1 FROM artifact_subscriptions s \
             WHERE s.artifact_id = ?1 \
               AND s.actor_kind = candidates.actor_kind \
               AND s.actor_id = candidates.actor_id \
               AND s.subscribed = 0\
         )",
    )
    .bind(artifact_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(driver)?;

    let mut active: Vec<(ArtifactActorKind, String)> = Vec::with_capacity(rows.len());
    for (kind_raw, id) in rows {
        let Some(kind) = ArtifactActorKind::parse(&kind_raw) else {
            continue;
        };
        let is_member = match kind {
            ArtifactActorKind::User => match UserId::parse(id.clone()) {
                Ok(uid) => human_participates_in_conversation(tx, &uid, home).await?,
                Err(_) => false,
            },
            ArtifactActorKind::Agent => match AgentId::parse(id.clone()) {
                Ok(aid) => agent_can_read_conversation(tx, &aid, home).await?,
                Err(_) => false,
            },
        };
        if is_member {
            active.push((kind, id));
        }
    }

    let names = batch_resolve_actor_names(tx, &active).await?;
    let mut followers: Vec<ArtifactActor> = active
        .into_iter()
        .map(|(kind, id)| {
            let name = names
                .get(&(kind, id.clone()))
                .cloned()
                .unwrap_or_else(|| id.clone());
            ArtifactActor { kind, id, name }
        })
        .collect();
    followers.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(followers)
}

async fn subscribed_agents(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
) -> Result<Vec<AgentId>, ArtifactStoreRefusal> {
    // Explicit followers UNION implicit followers (creator & version authors,
    // covering artifacts created before v118), minus anyone who explicitly
    // unfollowed (subscribed = 0).
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT actor_id FROM (\
            SELECT actor_id FROM artifact_subscriptions \
             WHERE artifact_id = ?1 AND actor_kind = 'agent' AND subscribed = 1 \
            UNION \
            SELECT creator_id AS actor_id FROM artifacts \
             WHERE id = ?1 AND creator_kind = 'agent' \
            UNION \
            SELECT created_by_id AS actor_id FROM artifact_versions \
             WHERE artifact_id = ?1 AND created_by_kind = 'agent'\
         ) candidates \
         WHERE NOT EXISTS (\
            SELECT 1 FROM artifact_subscriptions s \
             WHERE s.artifact_id = ?1 \
               AND s.actor_kind = 'agent' \
               AND s.actor_id = candidates.actor_id \
               AND s.subscribed = 0\
         )",
    )
    .bind(artifact_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(driver)?;
    Ok(ids
        .into_iter()
        .filter_map(|raw| AgentId::parse(raw).ok())
        .collect())
}

async fn advance_read_state(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
    actor_kind: ArtifactActorKind,
    actor_id: &str,
    version: i64,
    now_ms: i64,
) -> Result<(), ArtifactStoreRefusal> {
    let max_seq: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(comment_seq), 0) FROM artifact_comments \
          WHERE artifact_id = ?1 AND state = 'published'",
    )
    .bind(artifact_id)
    .fetch_one(&mut **tx)
    .await
    .map_err(driver)?;

    let activity_seq: i64 =
        sqlx::query_scalar("SELECT COALESCE(activity_seq, 0) FROM artifacts WHERE id = ?1")
            .bind(artifact_id)
            .fetch_optional(&mut **tx)
            .await
            .map_err(driver)?
            .unwrap_or(0);

    sqlx::query(
        "INSERT INTO artifact_read_state \
            (artifact_id, actor_kind, actor_id, last_seen_version, last_seen_comment_seq, last_seen_activity_seq, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) \
         ON CONFLICT(artifact_id, actor_kind, actor_id) \
         DO UPDATE SET \
            last_seen_version = MAX(artifact_read_state.last_seen_version, excluded.last_seen_version), \
            last_seen_comment_seq = MAX(artifact_read_state.last_seen_comment_seq, excluded.last_seen_comment_seq), \
            last_seen_activity_seq = MAX(artifact_read_state.last_seen_activity_seq, excluded.last_seen_activity_seq), \
            updated_at = excluded.updated_at",
    )
    .bind(artifact_id)
    .bind(actor_kind.as_str())
    .bind(actor_id)
    .bind(version)
    .bind(max_seq)
    .bind(activity_seq)
    .bind(now_ms)
    .execute(&mut **tx)
    .await
    .map_err(driver)?;

    if actor_kind == ArtifactActorKind::User {
        sqlx::query(
            "UPDATE artifact_mentions SET read_at = ?1 \
              WHERE artifact_id = ?2 AND user_id = ?3 AND read_at IS NULL",
        )
        .bind(now_ms)
        .bind(artifact_id)
        .bind(actor_id)
        .execute(&mut **tx)
        .await
        .map_err(driver)?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn bump_artifact_activity(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
    kind: ArtifactActivityKind,
    actor: &ArtifactWriteActor,
    preview: Option<&str>,
    version: i64,
    count: i64,
    now_ms: i64,
) -> Result<i64, ArtifactStoreRefusal> {
    let seq: i64 = sqlx::query_scalar(
        "UPDATE artifacts \
            SET activity_seq = activity_seq + 1, \
                last_activity_at = ?1, \
                last_activity_kind = ?2, \
                last_activity_actor_kind = ?3, \
                last_activity_actor_id = ?4, \
                last_activity_preview = ?5, \
                last_activity_version = ?6, \
                last_activity_count = ?7, \
                updated_at = MAX(updated_at, ?1) \
          WHERE id = ?8 \
          RETURNING activity_seq",
    )
    .bind(now_ms)
    .bind(kind.as_str())
    .bind(actor.kind().as_str())
    .bind(actor.id_str())
    .bind(preview)
    .bind(version)
    .bind(count)
    .bind(artifact_id)
    .fetch_one(&mut **tx)
    .await
    .map_err(driver)?;
    Ok(seq)
}

#[allow(clippy::too_many_arguments)]
async fn resolve_comments_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    home: &ConversationId,
    artifact_id: &str,
    artifact_number: i64,
    current_version: i64,
    title: &str,
    actor: &ArtifactWriteActor,
    raw_comment_ids: &[String],
    status: ArtifactCommentStatus,
    now_ms: i64,
) -> Result<Vec<ArtifactCommentRecord>, ArtifactStoreRefusal> {
    let mut seen = HashSet::new();
    let mut normalized_roots: Vec<(String, Option<AgentId>)> =
        Vec::with_capacity(raw_comment_ids.len());

    // Validate all targets up front so batch resolve is all-or-nothing.
    for raw_id in raw_comment_ids {
        let target_row: Option<(Option<String>, String)> = sqlx::query_as(
            "SELECT parent_comment_id, state FROM artifact_comments \
              WHERE id = ?1 AND artifact_id = ?2",
        )
        .bind(raw_id)
        .bind(artifact_id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(driver)?;
        let Some((parent_id, state)) = target_row else {
            return Err(ArtifactStoreRefusal::CommentNotFound);
        };
        if state != "published" {
            return Err(ArtifactStoreRefusal::InvalidInput(
                "cannot resolve an unpublished draft".to_owned(),
            ));
        }
        let root_id = parent_id.unwrap_or_else(|| raw_id.clone());
        if !seen.insert(root_id.clone()) {
            continue;
        }
        let root_author: Option<(String, String)> = sqlx::query_as(
            "SELECT author_kind, author_id FROM artifact_comments WHERE id = ?1 AND artifact_id = ?2",
        )
        .bind(&root_id)
        .bind(artifact_id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(driver)?;
        let agent_author = match root_author {
            Some((ak, aid)) if ak == "agent" => AgentId::parse(aid).ok(),
            _ => None,
        };
        normalized_roots.push((root_id, agent_author));
    }

    let mut agent_resolved_map: HashMap<String, (AgentId, Vec<String>)> = HashMap::new();
    for (root_id, agent_author) in &normalized_roots {
        match status {
            ArtifactCommentStatus::Resolved => {
                sqlx::query(
                    "UPDATE artifact_comments \
                        SET status = 'resolved', resolved_at = ?1, resolved_version = ?2, \
                            resolved_by_kind = ?3, resolved_by_id = ?4, updated_at = ?1 \
                      WHERE id = ?5",
                )
                .bind(now_ms)
                .bind(current_version)
                .bind(actor.kind().as_str())
                .bind(actor.id_str())
                .bind(root_id)
                .execute(&mut **tx)
                .await
                .map_err(driver)?;

                if let Some(author_agent) = agent_author {
                    agent_resolved_map
                        .entry(author_agent.as_str().to_owned())
                        .or_insert_with(|| (author_agent.clone(), Vec::new()))
                        .1
                        .push(root_id.clone());
                }
            }
            ArtifactCommentStatus::Open => {
                sqlx::query(
                    "UPDATE artifact_comments \
                        SET status = 'open', resolved_at = NULL, resolved_version = NULL, \
                            resolved_by_kind = NULL, resolved_by_id = NULL, updated_at = ?1 \
                      WHERE id = ?2",
                )
                .bind(now_ms)
                .bind(root_id)
                .execute(&mut **tx)
                .await
                .map_err(driver)?;
            }
        }
    }

    // Coalesce silent observe notices per agent author (never wakes).
    if status == ArtifactCommentStatus::Resolved && !agent_resolved_map.is_empty() {
        let actor_name = resolve_actor_name(tx, actor.kind(), actor.id_str()).await?;
        let safe_title = sanitize_notice_inline(title);
        for (_, (author_agent, cids)) in agent_resolved_map {
            let count = cids.len();
            let summary = if count == 1 {
                format!(
                    "@{actor_name} resolved your comment on #artifact:{artifact_number} \"{safe_title}\". No reply is needed."
                )
            } else {
                format!(
                    "@{actor_name} resolved {count} of your comments on #artifact:{artifact_number} \"{safe_title}\". No reply is needed."
                )
            };
            let cid_refs: Vec<&str> = cids.iter().map(String::as_str).collect();
            let _ = enqueue_agent_notices(
                tx,
                home,
                artifact_id,
                artifact_number,
                "observe",
                "resolved",
                &summary,
                &cid_refs,
                &[author_agent],
                actor,
                now_ms,
            )
            .await?;
        }
    }

    let mut out = Vec::with_capacity(normalized_roots.len());
    for (root_id, _) in &normalized_roots {
        out.push(load_comment_by_id(tx, root_id).await?);
    }
    Ok(out)
}

async fn resolve_mentioned_humans(
    tx: &mut Transaction<'_, Sqlite>,
    conversation_id: &ConversationId,
    body: &str,
    actor: &ArtifactWriteActor,
) -> Result<Vec<UserId>, ArtifactStoreRefusal> {
    if !body.contains('@') && !body.contains("silverhand://human/") {
        return Ok(Vec::new());
    }
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT u.id, u.name FROM conversation_users cu \
           JOIN users u ON u.id = cu.user_id \
          WHERE cu.conversation_id = ?1 \
         UNION \
         SELECT u.id, u.name FROM conversations c \
           JOIN users u \
             ON (c.endpoint_a_kind = 'human' AND u.id = c.endpoint_a_id) \
             OR (c.endpoint_b_kind = 'human' AND u.id = c.endpoint_b_id) \
          WHERE c.id = ?1 AND c.placement_kind = 'direct_pair'",
    )
    .bind(conversation_id.as_str())
    .fetch_all(&mut **tx)
    .await
    .map_err(driver)?;

    let body_lower = body.to_lowercase();
    let mut seen = HashSet::new();
    let mut matched = Vec::new();
    for (id_raw, name) in rows {
        if actor.kind() == ArtifactActorKind::User && actor.id_str() == id_raw {
            continue;
        }
        let name_lower = name.to_lowercase();
        let ref_token = format!("<silverhand://human/{name_lower}>");
        let at_token = format!("@{name_lower}");
        if (body_lower.contains(&ref_token) || contains_at_mention(&body_lower, &at_token))
            && seen.insert(id_raw.clone())
            && let Ok(uid) = UserId::parse(id_raw)
        {
            matched.push(uid);
        }
    }
    Ok(matched)
}

async fn record_human_mentions(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
    comment_id: &str,
    activity_seq: i64,
    users: &[UserId],
    now_ms: i64,
) -> Result<(), ArtifactStoreRefusal> {
    for uid in users {
        force_follow(
            tx,
            artifact_id,
            ArtifactActorKind::User,
            uid.as_str(),
            now_ms,
        )
        .await?;
        let mention_id = format!("am:{comment_id}:{}", uid.as_str());
        sqlx::query(
            "INSERT OR IGNORE INTO artifact_mentions \
                (id, artifact_id, comment_id, user_id, activity_seq, read_at, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6)",
        )
        .bind(&mention_id)
        .bind(artifact_id)
        .bind(comment_id)
        .bind(uid.as_str())
        .bind(activity_seq)
        .bind(now_ms)
        .execute(&mut **tx)
        .await
        .map_err(driver)?;
    }
    Ok(())
}

async fn subscribed_humans(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
    home: &ConversationId,
    actor: &ArtifactWriteActor,
) -> Result<Vec<UserId>, ArtifactStoreRefusal> {
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT actor_id FROM (\
            SELECT actor_id FROM artifact_subscriptions \
             WHERE artifact_id = ?1 AND actor_kind = 'user' AND subscribed = 1 \
            UNION \
            SELECT creator_id AS actor_id FROM artifacts \
             WHERE id = ?1 AND creator_kind = 'user' \
            UNION \
            SELECT created_by_id AS actor_id FROM artifact_versions \
             WHERE artifact_id = ?1 AND created_by_kind = 'user'\
         ) candidates \
         WHERE NOT EXISTS (\
            SELECT 1 FROM artifact_subscriptions s \
             WHERE s.artifact_id = ?1 \
               AND s.actor_kind = 'user' \
               AND s.actor_id = candidates.actor_id \
               AND s.subscribed = 0\
         )",
    )
    .bind(artifact_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(driver)?;

    let mut out = Vec::with_capacity(ids.len());
    for raw in ids {
        if actor.kind() == ArtifactActorKind::User && actor.id_str() == raw {
            continue;
        }
        if let Ok(uid) = UserId::parse(raw)
            && human_participates_in_conversation(tx, &uid, home).await?
        {
            out.push(uid);
        }
    }
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
async fn build_human_notices(
    tx: &mut Transaction<'_, Sqlite>,
    home: &ConversationId,
    artifact_id: &str,
    artifact_title: &str,
    kind: ArtifactActivityKind,
    actor: &ArtifactWriteActor,
    mentioned_humans: &[UserId],
    alert_info: Option<(String, String)>,
) -> Result<Vec<ArtifactHumanNotice>, ArtifactStoreRefusal> {
    let mut recipients = subscribed_humans(tx, artifact_id, home, actor).await?;
    let mut seen: HashSet<String> = recipients.iter().map(|u| u.as_str().to_owned()).collect();
    let mentioned_set: HashSet<String> = mentioned_humans
        .iter()
        .map(|u| u.as_str().to_owned())
        .collect();
    for uid in mentioned_humans {
        if seen.insert(uid.as_str().to_owned()) {
            recipients.push(uid.clone());
        }
    }
    if recipients.is_empty() {
        return Ok(Vec::new());
    }

    let conv_meta: Option<(String, Option<String>, String, String)> = sqlx::query_as(
        "SELECT placement_kind, workspace_id, roster_policy, title FROM conversations WHERE id = ?1",
    )
    .bind(home.as_str())
    .fetch_optional(&mut **tx)
    .await
    .map_err(driver)?;
    let Some((placement_kind, workspace_id_raw, roster_policy, title)) = conv_meta else {
        return Ok(Vec::new());
    };
    let workspace_id = workspace_id_raw.and_then(|w| WorkspaceId::parse(w).ok());
    let conversation_title = if placement_kind == "direct_pair" {
        None
    } else {
        Some(title)
    };

    let sender = if alert_info.is_some() {
        let evidence = match actor {
            ArtifactWriteActor::Human(uid) => AuthorEvidence {
                from_kind: FromKind::User,
                from_user_id: Some(uid.as_str().to_owned()),
                from_agent_id: None,
                author_id: None,
                author_name: None,
                author_display_name: None,
            },
            ArtifactWriteActor::Agent(aid) => AuthorEvidence {
                from_kind: FromKind::Agent,
                from_user_id: None,
                from_agent_id: Some(aid.as_str().to_owned()),
                author_id: None,
                author_name: None,
                author_display_name: None,
            },
        };
        resolve_authors(tx, &[evidence])
            .await
            .map_err(ArtifactStoreRefusal::Persistence)?
            .into_iter()
            .next()
            .flatten()
    } else {
        None
    };

    let mut notices = Vec::with_capacity(recipients.len());
    for uid in recipients {
        let is_mentioned = mentioned_set.contains(uid.as_str());
        let alert = if let Some((ref alert_id, ref excerpt)) = alert_info {
            let reason = if is_mentioned {
                Some(AlertReason::Mention)
            } else if kind == ArtifactActivityKind::CommentResolved {
                None
            } else if placement_kind == "direct_pair" || roster_policy == "fixed" {
                Some(AlertReason::Direct)
            } else {
                let ws_muted: i64 = if let Some(ref ws) = workspace_id {
                    sqlx::query_scalar(
                        "SELECT COALESCE((SELECT muted FROM workspace_attention_preferences \
                          WHERE user_id = ?1 AND workspace_id = ?2), 0)",
                    )
                    .bind(uid.as_str())
                    .bind(ws.as_str())
                    .fetch_one(&mut **tx)
                    .await
                    .map_err(driver)?
                } else {
                    0
                };
                let ch_mode: String = sqlx::query_scalar(
                    "SELECT COALESCE((SELECT mode FROM channel_attention_preferences \
                      WHERE user_id = ?1 AND conversation_id = ?2), ?3)",
                )
                .bind(uid.as_str())
                .bind(home.as_str())
                .bind(CHANNEL_DEFAULT_MODE)
                .fetch_one(&mut **tx)
                .await
                .map_err(driver)?;
                if ws_muted == 0 && ch_mode == "all" {
                    Some(AlertReason::Ambient)
                } else {
                    None
                }
            };
            reason.map(|reason| ArtifactAlertDispatch {
                alert_id: alert_id.clone(),
                reason,
                sender: sender.clone(),
                excerpt: excerpt.clone(),
            })
        } else {
            None
        };

        notices.push(ArtifactHumanNotice {
            user_id: uid,
            conversation_id: home.clone(),
            workspace_id: workspace_id.clone(),
            conversation_title: conversation_title.clone(),
            artifact_id: artifact_id.to_owned(),
            artifact_title: artifact_title.to_owned(),
            alert,
        });
    }
    Ok(notices)
}

async fn resolve_mentioned_agents(
    tx: &mut Transaction<'_, Sqlite>,
    conversation_id: &ConversationId,
    body: &str,
) -> Result<Vec<AgentId>, ArtifactStoreRefusal> {
    if !body.contains('@') && !body.contains("silverhand://agent/") {
        return Ok(Vec::new());
    }
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT a.id, a.name FROM conversation_agents ca \
           JOIN agents a ON a.id = ca.agent_id \
          WHERE ca.conversation_id = ?1",
    )
    .bind(conversation_id.as_str())
    .fetch_all(&mut **tx)
    .await
    .map_err(driver)?;

    let body_lower = body.to_lowercase();
    let mut matched = Vec::new();
    for (id_raw, name) in rows {
        let name_lower = name.to_lowercase();
        let ref_token = format!("<silverhand://agent/{name_lower}>");
        let at_token = format!("@{name_lower}");
        if (body_lower.contains(&ref_token) || contains_at_mention(&body_lower, &at_token))
            && let Ok(aid) = AgentId::parse(id_raw)
        {
            matched.push(aid);
        }
    }
    Ok(matched)
}

fn contains_at_mention(haystack: &str, needle: &str) -> bool {
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs = start + pos;
        let before_ok = abs == 0
            || !haystack[..abs]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '-');
        let end = abs + needle.len();
        let after_ok = end == haystack.len()
            || !haystack[end..]
                .chars()
                .next()
                .is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '-');
        if before_ok && after_ok {
            return true;
        }
        start = abs + 1;
    }
    false
}

#[allow(clippy::too_many_arguments)]
async fn enqueue_agent_notices(
    tx: &mut Transaction<'_, Sqlite>,
    home: &ConversationId,
    artifact_id: &str,
    artifact_number: i64,
    delivery_kind: &str,
    reason: &str,
    summary: &str,
    comment_ids: &[&str],
    recipients: &[AgentId],
    exclude_actor: &ArtifactWriteActor,
    now_ms: i64,
) -> Result<Vec<ArtifactNoticeTarget>, ArtifactStoreRefusal> {
    let mut payload_obj = serde_json::json!({
        "artifact_id": artifact_id,
        "artifact_number": artifact_number,
        "reason": reason,
        "summary": summary,
    });
    if !comment_ids.is_empty()
        && let Some(map) = payload_obj.as_object_mut()
    {
        map.insert("comment_ids".to_owned(), serde_json::json!(comment_ids));
    }
    let payload = payload_obj.to_string();

    let mut seen: HashSet<String> = HashSet::new();
    let mut wakes: Vec<ArtifactNoticeTarget> = Vec::new();

    for agent_id in recipients {
        if exclude_actor.kind() == ArtifactActorKind::Agent
            && exclude_actor.id_str() == agent_id.as_str()
        {
            continue;
        }
        if !seen.insert(agent_id.as_str().to_owned()) {
            continue;
        }
        if !agent_can_read_conversation(tx, agent_id, home).await? {
            continue;
        }
        sqlx::query(
            "INSERT INTO conversation_inboxes (\
                conversation_id, agent_id, message_id, delivered_at, created_at, \
                delivery_kind, notice_kind, notice_payload\
            ) VALUES (?1, ?2, NULL, NULL, ?3, ?4, 'artifact', ?5)",
        )
        .bind(home.as_str())
        .bind(agent_id.as_str())
        .bind(now_ms)
        .bind(delivery_kind)
        .bind(&payload)
        .execute(&mut **tx)
        .await
        .map_err(driver)?;

        if delivery_kind == "turn" {
            wakes.push(ArtifactNoticeTarget {
                conversation_id: home.clone(),
                agent_id: agent_id.clone(),
            });
        }
    }
    Ok(wakes)
}

fn validate_comment_input(
    body: &str,
    anchor_json: Option<&str>,
    attachment_ids: &[String],
) -> Result<(), ArtifactStoreRefusal> {
    if body.trim().is_empty() && attachment_ids.is_empty() {
        return Err(ArtifactStoreRefusal::InvalidInput(
            "comment must include text or at least one image".to_owned(),
        ));
    }
    if body.chars().count() > ARTIFACT_COMMENT_MAX_CHARS {
        return Err(ArtifactStoreRefusal::InvalidInput(format!(
            "comment exceeds {ARTIFACT_COMMENT_MAX_CHARS} characters"
        )));
    }
    if attachment_ids.len() > ARTIFACT_COMMENT_MAX_ATTACHMENTS {
        return Err(ArtifactStoreRefusal::InvalidInput(format!(
            "at most {ARTIFACT_COMMENT_MAX_ATTACHMENTS} images per comment"
        )));
    }
    if let Some(raw) = anchor_json {
        if raw.len() > ARTIFACT_ANCHOR_MAX_BYTES {
            return Err(ArtifactStoreRefusal::InvalidInput(
                "anchor payload is too large".to_owned(),
            ));
        }
        if serde_json::from_str::<serde_json::Value>(raw).is_err() {
            return Err(ArtifactStoreRefusal::InvalidInput(
                "anchor must be valid JSON".to_owned(),
            ));
        }
    }
    Ok(())
}

fn truncate_excerpt(raw: &str, max_chars: usize) -> String {
    let folded: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let count = folded.chars().count();
    if count <= max_chars {
        folded
    } else {
        let mut out: String = folded.chars().take(max_chars.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

fn summarize_anchor(anchor_json: Option<&str>) -> Option<String> {
    let raw = anchor_json?;
    let val: serde_json::Value = serde_json::from_str(raw).ok()?;
    let file = val.get("file").and_then(|v| v.as_str()).unwrap_or("");
    let kind = val.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    match kind {
        "text_quote" => {
            let quote = val.get("quote").and_then(|v| v.as_str()).unwrap_or("");
            let q = truncate_excerpt(quote, 60);
            if file.is_empty() {
                Some(format!("\"{q}\""))
            } else {
                Some(format!("{file}: \"{q}\""))
            }
        }
        "element" => {
            let label = val
                .get("label")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .or_else(|| val.get("selector").and_then(|v| v.as_str()))
                .unwrap_or("element");
            let l = truncate_excerpt(label, 60);
            if file.is_empty() {
                Some(l)
            } else {
                Some(format!("{file}: {l}"))
            }
        }
        _ => None,
    }
}

fn collect_comment_row_actors(
    row: &SqliteRow,
    out: &mut Vec<(ArtifactActorKind, String)>,
) -> Result<(), ArtifactStoreRefusal> {
    let author_kind_raw: String = row.try_get("author_kind").map_err(driver)?;
    let author_kind = ArtifactActorKind::parse(&author_kind_raw)
        .ok_or(corrupt("artifact_comments.author_kind"))?;
    let author_id: String = row.try_get("author_id").map_err(driver)?;
    out.push((author_kind, author_id));

    let resolved_by_kind_raw: Option<String> = row.try_get("resolved_by_kind").map_err(driver)?;
    let resolved_by_id: Option<String> = row.try_get("resolved_by_id").map_err(driver)?;
    if let (Some(k_raw), Some(rid)) = (resolved_by_kind_raw, resolved_by_id) {
        let rk = ArtifactActorKind::parse(&k_raw)
            .ok_or(corrupt("artifact_comments.resolved_by_kind"))?;
        out.push((rk, rid));
    }
    Ok(())
}

fn decode_comment_row_with_names(
    row: &SqliteRow,
    names: &HashMap<(ArtifactActorKind, String), String>,
) -> Result<ArtifactCommentRecord, ArtifactStoreRefusal> {
    let author_kind_raw: String = row.try_get("author_kind").map_err(driver)?;
    let author_kind = ArtifactActorKind::parse(&author_kind_raw)
        .ok_or(corrupt("artifact_comments.author_kind"))?;
    let author_id: String = row.try_get("author_id").map_err(driver)?;
    let author_name = names
        .get(&(author_kind, author_id.clone()))
        .cloned()
        .unwrap_or_else(|| author_id.clone());

    let resolved_by_kind_raw: Option<String> = row.try_get("resolved_by_kind").map_err(driver)?;
    let resolved_by_id: Option<String> = row.try_get("resolved_by_id").map_err(driver)?;
    let resolved_by = match (resolved_by_kind_raw, resolved_by_id) {
        (Some(k_raw), Some(rid)) => {
            let rk = ArtifactActorKind::parse(&k_raw)
                .ok_or(corrupt("artifact_comments.resolved_by_kind"))?;
            let rname = names
                .get(&(rk, rid.clone()))
                .cloned()
                .unwrap_or_else(|| rid.clone());
            Some(ArtifactActor {
                kind: rk,
                id: rid,
                name: rname,
            })
        }
        _ => None,
    };

    let state_raw: String = row.try_get("state").map_err(driver)?;
    let state =
        ArtifactCommentState::parse(&state_raw).ok_or(corrupt("artifact_comments.state"))?;
    let status_raw: String = row.try_get("status").map_err(driver)?;
    let status =
        ArtifactCommentStatus::parse(&status_raw).ok_or(corrupt("artifact_comments.status"))?;
    let attachment_ids_raw: String = row.try_get("attachment_ids").map_err(driver)?;
    let attachment_ids: Vec<String> = serde_json::from_str(&attachment_ids_raw).unwrap_or_default();

    Ok(ArtifactCommentRecord {
        id: row.try_get("id").map_err(driver)?,
        artifact_id: row.try_get("artifact_id").map_err(driver)?,
        comment_seq: row.try_get("comment_seq").map_err(driver)?,
        version: row.try_get("version").map_err(driver)?,
        parent_comment_id: row.try_get("parent_comment_id").map_err(driver)?,
        review_id: row.try_get("review_id").map_err(driver)?,
        anchor_json: row.try_get("anchor_json").map_err(driver)?,
        body: row.try_get("body").map_err(driver)?,
        attachment_ids,
        state,
        status,
        author: ArtifactActor {
            kind: author_kind,
            id: author_id,
            name: author_name,
        },
        resolved_at: row.try_get("resolved_at").map_err(driver)?,
        resolved_version: row.try_get("resolved_version").map_err(driver)?,
        resolved_by,
        created_at: row.try_get("created_at").map_err(driver)?,
        updated_at: row.try_get("updated_at").map_err(driver)?,
    })
}

async fn load_comment_by_id(
    tx: &mut Transaction<'_, Sqlite>,
    comment_id: &str,
) -> Result<ArtifactCommentRecord, ArtifactStoreRefusal> {
    let row = sqlx::query(
        "SELECT id, artifact_id, comment_seq, version, parent_comment_id, review_id, \
                anchor_json, body, attachment_ids, state, status, author_kind, author_id, \
                resolved_at, resolved_version, resolved_by_kind, resolved_by_id, \
                created_at, updated_at \
           FROM artifact_comments WHERE id = ?1",
    )
    .bind(comment_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(driver)?
    .ok_or(ArtifactStoreRefusal::CommentNotFound)?;
    let mut actors = Vec::with_capacity(2);
    collect_comment_row_actors(&row, &mut actors)?;
    let names = batch_resolve_actor_names(tx, &actors).await?;
    decode_comment_row_with_names(&row, &names)
}

async fn load_comments_page(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
    viewer_kind: ArtifactActorKind,
    viewer_id: &str,
    query: ArtifactCommentsQuery,
) -> Result<ArtifactCommentsPageRecord, ArtifactStoreRefusal> {
    let meta: Option<(i64, i64)> =
        sqlx::query_as("SELECT artifact_number, current_version FROM artifacts WHERE id = ?1")
            .bind(artifact_id)
            .fetch_optional(&mut **tx)
            .await
            .map_err(driver)?;
    let Some((artifact_number, current_version)) = meta else {
        return Err(ArtifactStoreRefusal::NotFound);
    };

    let open_comment_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM artifact_comments \
          WHERE artifact_id = ?1 AND state = 'published' \
            AND parent_comment_id IS NULL AND status = 'open'",
    )
    .bind(artifact_id)
    .fetch_one(&mut **tx)
    .await
    .map_err(driver)?;

    let after_seq = query.after_seq.unwrap_or(0).max(0);
    let limit = query
        .limit
        .unwrap_or(ARTIFACT_COMMENTS_DEFAULT_LIMIT)
        .clamp(1, ARTIFACT_COMMENTS_MAX_LIMIT);
    let fetch_limit = (limit + 1) as i64;

    let mut pub_rows = if let Some(filter) = query.status {
        sqlx::query(
            "SELECT c.id, c.artifact_id, c.comment_seq, c.version, c.parent_comment_id, c.review_id, \
                    c.anchor_json, c.body, c.attachment_ids, c.state, c.status, c.author_kind, c.author_id, \
                    c.resolved_at, c.resolved_version, c.resolved_by_kind, c.resolved_by_id, \
                    c.created_at, c.updated_at \
               FROM artifact_comments c \
               LEFT JOIN artifact_comments root ON root.id = c.parent_comment_id \
              WHERE c.artifact_id = ?1 AND c.state = 'published' \
                AND c.comment_seq > ?2 \
                AND ((c.parent_comment_id IS NULL AND c.status = ?3) \
                  OR (c.parent_comment_id IS NOT NULL AND root.status = ?3)) \
              ORDER BY c.comment_seq ASC \
              LIMIT ?4",
        )
        .bind(artifact_id)
        .bind(after_seq)
        .bind(filter.as_str())
        .bind(fetch_limit)
        .fetch_all(&mut **tx)
        .await
        .map_err(driver)?
    } else {
        sqlx::query(
            "SELECT id, artifact_id, comment_seq, version, parent_comment_id, review_id, \
                    anchor_json, body, attachment_ids, state, status, author_kind, author_id, \
                    resolved_at, resolved_version, resolved_by_kind, resolved_by_id, \
                    created_at, updated_at \
               FROM artifact_comments \
              WHERE artifact_id = ?1 AND state = 'published' AND comment_seq > ?2 \
              ORDER BY comment_seq ASC \
              LIMIT ?3",
        )
        .bind(artifact_id)
        .bind(after_seq)
        .bind(fetch_limit)
        .fetch_all(&mut **tx)
        .await
        .map_err(driver)?
    };

    let has_more = pub_rows.len() > limit;
    if has_more {
        pub_rows.truncate(limit);
    }

    let draft_rows = sqlx::query(
        "SELECT id, artifact_id, comment_seq, version, parent_comment_id, review_id, \
                anchor_json, body, attachment_ids, state, status, author_kind, author_id, \
                resolved_at, resolved_version, resolved_by_kind, resolved_by_id, \
                created_at, updated_at \
           FROM artifact_comments \
          WHERE artifact_id = ?1 AND state = 'draft' AND author_kind = ?2 AND author_id = ?3 \
          ORDER BY created_at ASC, id ASC",
    )
    .bind(artifact_id)
    .bind(viewer_kind.as_str())
    .bind(viewer_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(driver)?;

    let mut all_actors = Vec::with_capacity((pub_rows.len() + draft_rows.len()) * 2);
    for row in pub_rows.iter().chain(draft_rows.iter()) {
        collect_comment_row_actors(row, &mut all_actors)?;
    }
    let actor_names = batch_resolve_actor_names(tx, &all_actors).await?;

    let mut comments = Vec::with_capacity(pub_rows.len());
    for row in &pub_rows {
        comments.push(decode_comment_row_with_names(row, &actor_names)?);
    }
    let next_after_seq = if has_more {
        comments.last().map(|c| c.comment_seq)
    } else {
        None
    };

    let mut drafts = Vec::with_capacity(draft_rows.len());
    for row in &draft_rows {
        drafts.push(decode_comment_row_with_names(row, &actor_names)?);
    }

    let following = is_subscribed(tx, artifact_id, viewer_kind, viewer_id).await?;

    Ok(ArtifactCommentsPageRecord {
        artifact_id: artifact_id.to_owned(),
        artifact_number,
        current_version,
        comments,
        drafts,
        open_comment_count,
        following,
        has_more,
        next_after_seq,
    })
}

async fn list_in_conversation(
    tx: &mut Transaction<'_, Sqlite>,
    conversation_id: &ConversationId,
    status: Option<ArtifactStatus>,
) -> Result<Vec<ArtifactSummaryRecord>, ArtifactStoreRefusal> {
    let rows = if let Some(st) = status {
        sqlx::query(SUMMARY_LIST_STATUS_SQL)
            .bind(conversation_id.as_str())
            .bind(st.as_str())
            .fetch_all(&mut **tx)
            .await
            .map_err(driver)?
    } else {
        sqlx::query(SUMMARY_LIST_ALL_SQL)
            .bind(conversation_id.as_str())
            .fetch_all(&mut **tx)
            .await
            .map_err(driver)?
    };
    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        out.push(load_summary_row(tx, row).await?);
    }
    Ok(out)
}

async fn load_single_file(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
    version: i64,
    rel_path: &NormalizedRelPath,
) -> Result<ArtifactFileRecord, ArtifactStoreRefusal> {
    let row = sqlx::query(
        "SELECT rel_path, content_type, size, sha256, storage, storage_key \
           FROM artifact_version_files \
          WHERE artifact_id = ?1 AND version = ?2 AND rel_path = ?3",
    )
    .bind(artifact_id)
    .bind(version)
    .bind(rel_path.as_str())
    .fetch_optional(&mut **tx)
    .await
    .map_err(driver)?
    .ok_or(ArtifactStoreRefusal::NotFound)?;
    decode_file_row(&row)
}
