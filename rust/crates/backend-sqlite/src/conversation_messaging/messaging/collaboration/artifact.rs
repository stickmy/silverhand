//! SQLite store for versioned, multi-file Artifacts (`#task:3383`).
//!
//! All write admissions, sequential `artifact_number` allocations, version bumps,
//! and status transitions happen inside `BEGIN IMMEDIATE` transactions.

use std::collections::{HashMap, HashSet};

use silverhand_backend_core::{
    conversation_messaging::messaging::collaboration::artifact::{
        ARTIFACT_ANCHOR_MAX_BYTES, ARTIFACT_COMMENT_MAX_ATTACHMENTS, ARTIFACT_COMMENT_MAX_CHARS,
        ARTIFACT_MAX_DRAFTS_PER_ACTOR, ARTIFACT_TITLE_MAX_CHARS, ArtifactActor, ArtifactActorKind,
        ArtifactAgentSelector, ArtifactChangedFact, ArtifactChangedReason,
        ArtifactCommentMutationOutcome, ArtifactCommentRecord, ArtifactCommentState,
        ArtifactCommentStatus, ArtifactCommentsPageRecord, ArtifactDetailRecord, ArtifactFileInput,
        ArtifactFileRecord, ArtifactFollowOutcome, ArtifactKind, ArtifactNoticeTarget,
        ArtifactPushOutcome, ArtifactReviewOutcome, ArtifactStatus, ArtifactStorePort,
        ArtifactStoreRefusal, ArtifactSummaryRecord, ArtifactVersionRecord, ArtifactWriteActor,
        CreateArtifactCommand, CreateArtifactCommentCommand, DeleteArtifactCommentCommand,
        NormalizedRelPath, PushArtifactVersionCommand, RenameArtifactCommand,
        ResolveArtifactCommentCommand, ReusableBlobMap, SetArtifactFollowCommand,
        SettleArtifactCommand, SubmitArtifactReviewCommand, UnreadArtifactCommentExcerpt,
        UpdateArtifactCommentCommand,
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
    },
    foundation::database::SqliteDatabase,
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

async fn human_can_read_conversation(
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
    if participates.is_some() {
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
        created_at,
        updated_at,
    })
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

    let mut versions = Vec::with_capacity(version_rows.len());
    for vrow in &version_rows {
        let ver: i64 = vrow.try_get("version").map_err(driver)?;
        let entry_path: String = vrow.try_get("entry_path").map_err(driver)?;
        let kind_raw: String = vrow.try_get("kind").map_err(driver)?;
        let kind = ArtifactKind::parse(&kind_raw).ok_or(corrupt("artifact_versions.kind"))?;
        let note: String = vrow.try_get("note").map_err(driver)?;
        let file_count: i64 = vrow.try_get("file_count").map_err(driver)?;
        let total_bytes: i64 = vrow.try_get("total_bytes").map_err(driver)?;
        let by_kind_raw: String = vrow.try_get("created_by_kind").map_err(driver)?;
        let by_kind = ArtifactActorKind::parse(&by_kind_raw)
            .ok_or(corrupt("artifact_versions.created_by_kind"))?;
        let by_id: String = vrow.try_get("created_by_id").map_err(driver)?;
        let by_name = resolve_actor_name(tx, by_kind, &by_id).await?;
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

    let followers = load_followers(tx, artifact_id).await?;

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
        list_in_conversation(&mut tx, conversation_id, status).await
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
        load_detail_in_tx(&mut tx, artifact_id, version).await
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
        load_detail_in_tx(&mut tx, &artifact_id, version).await
    }

    async fn detail_for_agent(
        &self,
        agent_id: &AgentId,
        selector: ArtifactAgentSelector,
        version: Option<i64>,
    ) -> Result<ArtifactDetailRecord, ArtifactStoreRefusal> {
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;
        let artifact_id = resolve_agent_selector(&mut tx, agent_id, selector).await?;
        let home = resolve_artifact_home(&mut tx, &artifact_id).await?;
        if !agent_can_read_conversation(&mut tx, agent_id, &home).await? {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        let detail = load_detail_in_tx(&mut tx, &artifact_id, version).await?;
        let now_ms = unix_now_ms();
        // `detail` / `pull` advances ONLY `last_seen_version`; comment freshness
        // (`last_seen_comment_seq`) is only cleared by reading or writing comments.
        advance_seen_version(
            &mut tx,
            &artifact_id,
            ArtifactActorKind::Agent,
            agent_id.as_str(),
            detail.summary.current_version,
            now_ms,
        )
        .await?;
        tx.commit().await.map_err(driver)?;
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
        if cmd.files.is_empty() {
            return Err(ArtifactStoreRefusal::InvalidInput(
                "artifact must contain at least one file".to_owned(),
            ));
        }
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;
        check_write_gate(&mut tx, &cmd.actor, &cmd.home_conversation_id).await?;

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
        let total_bytes: i64 = cmd.files.iter().map(|f| f.size).sum();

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
        .bind(&cmd.title)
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
        let total_bytes: i64 = final_files.iter().map(|f| f.size).sum();

        sqlx::query(
            "INSERT INTO artifact_versions (\
                artifact_id, version, entry_path, kind, note, file_count, total_bytes, \
                created_by_kind, created_by_id, created_at\
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )
        .bind(&cmd.artifact_id)
        .bind(next_version)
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

        let effective_title = cmd.title.as_deref().unwrap_or(&current_title);
        if let Some(ref title) = cmd.title {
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
            let summary = format!(
                "@{actor_name} pushed v{next_version} of #artifact:{artifact_number} \"{effective_title}\" — run `silverhand artifact read '#artifact:{artifact_number}'` or `pull` before pushing."
            );
            wakes = enqueue_agent_notices(
                &mut tx,
                &home,
                &cmd.artifact_id,
                artifact_number,
                "turn",
                "your_file_changed",
                &summary,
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
            let summary = format!(
                "@{actor_name} {action} #artifact:{artifact_number} \"{title}\" (v{current_version}). No reply is needed."
            );
            let _ = enqueue_agent_notices(
                &mut tx,
                &home,
                &cmd.artifact_id,
                artifact_number,
                "observe",
                action,
                &summary,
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
        let title = cmd.title.trim();
        if title.is_empty() {
            return Err(ArtifactStoreRefusal::InvalidInput(
                "title must not be empty".to_owned(),
            ));
        }
        if title.chars().count() > ARTIFACT_TITLE_MAX_CHARS {
            return Err(ArtifactStoreRefusal::InvalidInput(format!(
                "title exceeds {ARTIFACT_TITLE_MAX_CHARS} characters"
            )));
        }
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;
        let home = resolve_artifact_home(&mut tx, &cmd.artifact_id).await?;
        check_write_gate(&mut tx, &cmd.actor, &home).await?;

        sqlx::query("UPDATE artifacts SET title = ?1, updated_at = ?2 WHERE id = ?3")
            .bind(title)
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
        status: Option<ArtifactCommentStatus>,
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
            status,
        )
        .await
    }

    async fn list_comments_for_agent(
        &self,
        agent_id: &AgentId,
        selector: ArtifactAgentSelector,
        status: Option<ArtifactCommentStatus>,
        now_ms: i64,
    ) -> Result<ArtifactCommentsPageRecord, ArtifactStoreRefusal> {
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;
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
            status,
        )
        .await?;
        advance_read_state(
            &mut tx,
            &artifact_id,
            ArtifactActorKind::Agent,
            agent_id.as_str(),
            page.current_version,
            now_ms,
        )
        .await?;
        tx.commit().await.map_err(driver)?;
        Ok(page)
    }

    async fn create_comment(
        &self,
        cmd: CreateArtifactCommentCommand,
    ) -> Result<ArtifactCommentMutationOutcome, ArtifactStoreRefusal> {
        validate_comment_input(&cmd.body, cmd.anchor_json.as_deref(), &cmd.attachment_ids)?;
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
        .bind(cmd.body.trim())
        .bind(&attachment_ids_json)
        .bind(state_str)
        .bind(cmd.actor.kind().as_str())
        .bind(cmd.actor.id_str())
        .bind(cmd.now_ms)
        .execute(&mut *tx)
        .await
        .map_err(driver)?;

        let mut wakes = Vec::new();
        if !cmd.draft {
            // Replying to a resolved thread reopens it automatically (matching Raft).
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
                let summary = format!(
                    "@{actor_name} commented on #artifact:{artifact_number} \"{title}\" (v{target_version}){where_part} (comment_id={}){body_part} — inspect with `silverhand artifact comments '#artifact:{artifact_number}'` and reply in the artifact with `silverhand artifact comment '#artifact:{artifact_number}' --reply-to {reply_root}`.",
                    cmd.id,
                );
                wakes = enqueue_agent_notices(
                    &mut tx,
                    &home,
                    &cmd.artifact_id,
                    artifact_number,
                    "turn",
                    "comment",
                    &summary,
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
            home_conversation_id: home,
            artifact_number,
            current_version,
            artifact_status,
            wakes,
        })
    }

    async fn update_comment(
        &self,
        cmd: UpdateArtifactCommentCommand,
    ) -> Result<ArtifactCommentMutationOutcome, ArtifactStoreRefusal> {
        let trimmed = cmd.body.trim();
        if trimmed.is_empty() || trimmed.chars().count() > ARTIFACT_COMMENT_MAX_CHARS {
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
            .bind(trimmed)
            .bind(cmd.now_ms)
            .bind(&cmd.comment_id)
            .execute(&mut *tx)
            .await
            .map_err(driver)?;

        let comment = load_comment_by_id(&mut tx, &cmd.comment_id).await?;
        tx.commit().await.map_err(driver)?;
        Ok(ArtifactCommentMutationOutcome {
            comment,
            home_conversation_id: home,
            artifact_number,
            current_version,
            artifact_status,
            wakes: Vec::new(),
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
        tx.commit().await.map_err(driver)?;

        Ok(if state == "published" {
            Some(ArtifactChangedFact {
                artifact_id: cmd.artifact_id,
                artifact_number,
                home_conversation_id: home,
                current_version,
                status: artifact_status,
                reason: ArtifactChangedReason::CommentResolved,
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
        }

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
            let summary = format!(
                "@{actor_name} submitted a review ({count} {noun}) on #artifact:{artifact_number} \"{title}\" (v{current_version}), starting with: \"{first_excerpt}\" — inspect all with `silverhand artifact comments '#artifact:{artifact_number}'`."
            );
            enqueue_agent_notices(
                &mut tx,
                &home,
                &cmd.artifact_id,
                artifact_number,
                "turn",
                "review",
                &summary,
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
        })
    }

    async fn resolve_comment(
        &self,
        cmd: ResolveArtifactCommentCommand,
    ) -> Result<ArtifactCommentMutationOutcome, ArtifactStoreRefusal> {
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

        let target_row: Option<(Option<String>, String, String, String)> = sqlx::query_as(
            "SELECT parent_comment_id, state, author_kind, author_id FROM artifact_comments \
              WHERE id = ?1 AND artifact_id = ?2",
        )
        .bind(&cmd.comment_id)
        .bind(&cmd.artifact_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some((parent_id, state, author_kind, author_id)) = target_row else {
            return Err(ArtifactStoreRefusal::CommentNotFound);
        };
        if state != "published" {
            return Err(ArtifactStoreRefusal::InvalidInput(
                "cannot resolve an unpublished draft".to_owned(),
            ));
        }
        let root_id = parent_id.unwrap_or_else(|| cmd.comment_id.clone());

        match cmd.status {
            ArtifactCommentStatus::Resolved => {
                sqlx::query(
                    "UPDATE artifact_comments \
                        SET status = 'resolved', resolved_at = ?1, resolved_version = ?2, \
                            resolved_by_kind = ?3, resolved_by_id = ?4, updated_at = ?1 \
                      WHERE id = ?5",
                )
                .bind(cmd.now_ms)
                .bind(current_version)
                .bind(cmd.actor.kind().as_str())
                .bind(cmd.actor.id_str())
                .bind(&root_id)
                .execute(&mut *tx)
                .await
                .map_err(driver)?;

                // Silent observe notice to an agent comment author (never wakes).
                if author_kind == "agent"
                    && let Ok(author_agent) = AgentId::parse(author_id)
                {
                    let actor_name =
                        resolve_actor_name(&mut tx, cmd.actor.kind(), cmd.actor.id_str()).await?;
                    let summary = format!(
                        "@{actor_name} resolved your comment on #artifact:{artifact_number} \"{title}\". No reply is needed."
                    );
                    let _ = enqueue_agent_notices(
                        &mut tx,
                        &home,
                        &cmd.artifact_id,
                        artifact_number,
                        "observe",
                        "resolved",
                        &summary,
                        &[author_agent],
                        &cmd.actor,
                        cmd.now_ms,
                    )
                    .await?;
                }
            }
            ArtifactCommentStatus::Open => {
                sqlx::query(
                    "UPDATE artifact_comments \
                        SET status = 'open', resolved_at = NULL, resolved_version = NULL, \
                            resolved_by_kind = NULL, resolved_by_id = NULL, updated_at = ?1 \
                      WHERE id = ?2",
                )
                .bind(cmd.now_ms)
                .bind(&root_id)
                .execute(&mut *tx)
                .await
                .map_err(driver)?;
            }
        }

        let comment = load_comment_by_id(&mut tx, &root_id).await?;
        tx.commit().await.map_err(driver)?;
        Ok(ArtifactCommentMutationOutcome {
            comment,
            home_conversation_id: home,
            artifact_number,
            current_version,
            artifact_status,
            wakes: Vec::new(),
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

    let mut followers = Vec::with_capacity(rows.len());
    for (kind_raw, id) in rows {
        let Some(kind) = ArtifactActorKind::parse(&kind_raw) else {
            continue;
        };
        let name = resolve_actor_name(tx, kind, &id).await?;
        followers.push(ArtifactActor { kind, id, name });
    }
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

async fn advance_seen_version(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
    actor_kind: ArtifactActorKind,
    actor_id: &str,
    version: i64,
    now_ms: i64,
) -> Result<(), ArtifactStoreRefusal> {
    sqlx::query(
        "INSERT INTO artifact_read_state \
            (artifact_id, actor_kind, actor_id, last_seen_version, last_seen_comment_seq, updated_at) \
         VALUES (?1, ?2, ?3, ?4, 0, ?5) \
         ON CONFLICT(artifact_id, actor_kind, actor_id) \
         DO UPDATE SET \
            last_seen_version = MAX(artifact_read_state.last_seen_version, excluded.last_seen_version), \
            updated_at = excluded.updated_at",
    )
    .bind(artifact_id)
    .bind(actor_kind.as_str())
    .bind(actor_id)
    .bind(version)
    .bind(now_ms)
    .execute(&mut **tx)
    .await
    .map_err(driver)?;
    Ok(())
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

    sqlx::query(
        "INSERT INTO artifact_read_state \
            (artifact_id, actor_kind, actor_id, last_seen_version, last_seen_comment_seq, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
         ON CONFLICT(artifact_id, actor_kind, actor_id) \
         DO UPDATE SET \
            last_seen_version = MAX(artifact_read_state.last_seen_version, excluded.last_seen_version), \
            last_seen_comment_seq = MAX(artifact_read_state.last_seen_comment_seq, excluded.last_seen_comment_seq), \
            updated_at = excluded.updated_at",
    )
    .bind(artifact_id)
    .bind(actor_kind.as_str())
    .bind(actor_id)
    .bind(version)
    .bind(max_seq)
    .bind(now_ms)
    .execute(&mut **tx)
    .await
    .map_err(driver)?;
    Ok(())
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
    recipients: &[AgentId],
    exclude_actor: &ArtifactWriteActor,
    now_ms: i64,
) -> Result<Vec<ArtifactNoticeTarget>, ArtifactStoreRefusal> {
    let payload = serde_json::json!({
        "artifact_id": artifact_id,
        "artifact_number": artifact_number,
        "reason": reason,
        "summary": summary,
    })
    .to_string();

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
    let trimmed = body.trim();
    if trimmed.is_empty() && attachment_ids.is_empty() {
        return Err(ArtifactStoreRefusal::InvalidInput(
            "comment must include text or at least one image".to_owned(),
        ));
    }
    if trimmed.chars().count() > ARTIFACT_COMMENT_MAX_CHARS {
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

async fn decode_comment_row(
    tx: &mut Transaction<'_, Sqlite>,
    row: &SqliteRow,
) -> Result<ArtifactCommentRecord, ArtifactStoreRefusal> {
    let author_kind_raw: String = row.try_get("author_kind").map_err(driver)?;
    let author_kind = ArtifactActorKind::parse(&author_kind_raw)
        .ok_or(corrupt("artifact_comments.author_kind"))?;
    let author_id: String = row.try_get("author_id").map_err(driver)?;
    let author_name = resolve_actor_name(tx, author_kind, &author_id).await?;

    let resolved_by_kind_raw: Option<String> = row.try_get("resolved_by_kind").map_err(driver)?;
    let resolved_by_id: Option<String> = row.try_get("resolved_by_id").map_err(driver)?;
    let resolved_by = match (resolved_by_kind_raw, resolved_by_id) {
        (Some(k_raw), Some(rid)) => {
            let rk = ArtifactActorKind::parse(&k_raw)
                .ok_or(corrupt("artifact_comments.resolved_by_kind"))?;
            let rname = resolve_actor_name(tx, rk, &rid).await?;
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
    decode_comment_row(tx, &row).await
}

async fn load_comments_page(
    tx: &mut Transaction<'_, Sqlite>,
    artifact_id: &str,
    viewer_kind: ArtifactActorKind,
    viewer_id: &str,
    status_filter: Option<ArtifactCommentStatus>,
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

    let pub_rows = sqlx::query(
        "SELECT id, artifact_id, comment_seq, version, parent_comment_id, review_id, \
                anchor_json, body, attachment_ids, state, status, author_kind, author_id, \
                resolved_at, resolved_version, resolved_by_kind, resolved_by_id, \
                created_at, updated_at \
           FROM artifact_comments \
          WHERE artifact_id = ?1 AND state = 'published' \
          ORDER BY comment_seq ASC",
    )
    .bind(artifact_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(driver)?;

    let mut all_published = Vec::with_capacity(pub_rows.len());
    for row in &pub_rows {
        all_published.push(decode_comment_row(tx, row).await?);
    }

    let open_comment_count = all_published
        .iter()
        .filter(|c| c.parent_comment_id.is_none() && c.status == ArtifactCommentStatus::Open)
        .count() as i64;

    let comments = if let Some(filter) = status_filter {
        let matching_roots: HashSet<&str> = all_published
            .iter()
            .filter(|c| c.parent_comment_id.is_none() && c.status == filter)
            .map(|c| c.id.as_str())
            .collect();
        all_published
            .iter()
            .filter(|c| {
                let root = c.parent_comment_id.as_deref().unwrap_or(c.id.as_str());
                matching_roots.contains(root)
            })
            .cloned()
            .collect()
    } else {
        all_published
    };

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

    let mut drafts = Vec::with_capacity(draft_rows.len());
    for row in &draft_rows {
        drafts.push(decode_comment_row(tx, row).await?);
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
