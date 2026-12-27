//! SQLite store for versioned, multi-file Artifacts (`#task:3383`).
//!
//! All write admissions, sequential `artifact_number` allocations, version bumps,
//! and status transitions happen inside `BEGIN IMMEDIATE` transactions.

use std::collections::HashMap;

use silverhand_backend_core::{
    conversation_messaging::messaging::collaboration::artifact::{
        ArtifactActor, ArtifactActorKind, ArtifactAgentSelector, ArtifactDetailRecord,
        ArtifactFileRecord, ArtifactKind, ArtifactStatus, ArtifactStorePort, ArtifactStoreRefusal,
        ArtifactSummaryRecord, ArtifactVersionRecord, ArtifactWriteActor, CreateArtifactCommand,
        NormalizedRelPath, PushArtifactVersionCommand, ReusableBlobMap, SettleArtifactCommand,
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
        created_at,
        updated_at,
    })
}

macro_rules! summary_select_sql {
    () => {
        "SELECT a.id, a.workspace_id, a.artifact_number, a.home_conversation_id, a.thread_root_id, \
                a.title, a.status, a.current_version, a.creator_kind, a.creator_id, \
                a.settled_at, a.settled_version, a.created_at, a.updated_at, \
                v.entry_path, v.kind, v.file_count, v.total_bytes \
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

    Ok(ArtifactDetailRecord {
        summary,
        versions,
        files_version,
        files,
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
        let mut tx = self.pool.begin().await.map_err(driver)?;
        let artifact_id = match selector {
            ArtifactAgentSelector::ById(id) => id,
            ArtifactAgentSelector::ByNumberInConversation {
                conversation_id,
                artifact_number,
            } => {
                if !agent_can_read_conversation(&mut tx, agent_id, &conversation_id).await? {
                    return Err(ArtifactStoreRefusal::NotFound);
                }
                let conv_ws: Option<(String, Option<String>)> = sqlx::query_as(
                    "SELECT placement_kind, workspace_id FROM conversations WHERE id = ?",
                )
                .bind(conversation_id.as_str())
                .fetch_optional(&mut *tx)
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
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(driver)?
                } else {
                    sqlx::query_scalar(
                        "SELECT id FROM artifacts \
                          WHERE workspace_id IS NULL AND home_conversation_id = ? AND artifact_number = ?",
                    )
                    .bind(conversation_id.as_str())
                    .bind(artifact_number)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(driver)?
                };
                found.ok_or(ArtifactStoreRefusal::NotFound)?
            }
            ArtifactAgentSelector::ByNumberInWorkspace {
                workspace_id,
                artifact_number,
            } => sqlx::query_scalar(
                "SELECT id FROM artifacts WHERE workspace_id = ? AND artifact_number = ?",
            )
            .bind(workspace_id.as_str())
            .bind(artifact_number)
            .fetch_optional(&mut *tx)
            .await
            .map_err(driver)?
            .ok_or(ArtifactStoreRefusal::NotFound)?,
        };

        let home = resolve_artifact_home(&mut tx, &artifact_id).await?;
        if !agent_can_read_conversation(&mut tx, agent_id, &home).await? {
            return Err(ArtifactStoreRefusal::NotFound);
        }
        load_detail_in_tx(&mut tx, &artifact_id, version).await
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

        let detail = load_detail_in_tx(&mut tx, &cmd.id, Some(1)).await?;
        tx.commit().await.map_err(driver)?;
        Ok(detail)
    }

    async fn push_version(
        &self,
        cmd: PushArtifactVersionCommand,
    ) -> Result<ArtifactDetailRecord, ArtifactStoreRefusal> {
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

        let row: Option<(String, i64, String)> = sqlx::query_as(
            "SELECT home_conversation_id, current_version, status FROM artifacts WHERE id = ?",
        )
        .bind(&cmd.artifact_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some((home_raw, current_version, status_raw)) = row else {
            return Err(ArtifactStoreRefusal::NotFound);
        };
        let home = ConversationId::parse(home_raw)
            .map_err(|_| corrupt("artifacts.home_conversation_id"))?;
        check_write_gate(&mut tx, &cmd.actor, &home).await?;

        let status = ArtifactStatus::parse(&status_raw).ok_or(corrupt("artifacts.status"))?;
        if status == ArtifactStatus::Settled {
            return Err(ArtifactStoreRefusal::ArtifactSettled { current_version });
        }
        if let Some(expected) = cmd.base_version
            && expected != current_version
        {
            return Err(ArtifactStoreRefusal::BaseVersionConflict {
                expected_version: expected,
                current_version,
            });
        }

        let next_version = current_version + 1;
        let file_count = cmd.files.len() as i64;
        let total_bytes: i64 = cmd.files.iter().map(|f| f.size).sum();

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

        for file in &cmd.files {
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

        let detail = load_detail_in_tx(&mut tx, &cmd.artifact_id, Some(next_version)).await?;
        tx.commit().await.map_err(driver)?;
        Ok(detail)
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
        let row: Option<(String, i64)> = sqlx::query_as(
            "SELECT home_conversation_id, current_version FROM artifacts WHERE id = ?",
        )
        .bind(&cmd.artifact_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(driver)?;
        let Some((home_raw, current_version)) = row else {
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

        let detail = load_detail_in_tx(&mut tx, &cmd.artifact_id, None).await?;
        tx.commit().await.map_err(driver)?;
        Ok(detail)
    }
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
