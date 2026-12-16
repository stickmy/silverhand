use crate::foundation::database::SqliteDatabase;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use silverhand_backend_core::{
    application_orchestration::changelogs::{
        ChangelogEntry, ChangelogPlatform, ChangelogStatus, ChangelogStore, UpsertChangelogInput,
        UpsertChangelogOutcome,
    },
    foundation::persistence::PersistenceFailure,
};
use sqlx::{Row, sqlite::SqliteRow};

const ID_BYTES: usize = 12;

#[derive(Clone)]
pub struct SqliteChangelogStore {
    pool: SqliteDatabase,
}

impl SqliteChangelogStore {
    pub fn from_pool(pool: SqliteDatabase) -> Self {
        Self { pool }
    }

    fn decode_row(row: &SqliteRow) -> Result<ChangelogEntry, sqlx::Error> {
        let raw_platform: String = row.try_get("platform")?;
        let platform = ChangelogPlatform::parse(&raw_platform).ok_or_else(|| {
            sqlx::Error::Protocol(format!("invalid changelog platform: {raw_platform}"))
        })?;
        let raw_status: String = row.try_get("status")?;
        let status = ChangelogStatus::parse(&raw_status).ok_or_else(|| {
            sqlx::Error::Protocol(format!("invalid changelog status: {raw_status}"))
        })?;
        Ok(ChangelogEntry {
            id: row.try_get("id")?,
            version: row.try_get("version")?,
            platform,
            title: row.try_get("title")?,
            body_markdown: row.try_get("body_markdown")?,
            status,
            published_at: row.try_get("published_at")?,
            created_at: row.try_get("created_at")?,
            updated_at: row.try_get("updated_at")?,
        })
    }

    fn next_id() -> Result<String, PersistenceFailure> {
        let mut bytes = [0_u8; ID_BYTES];
        getrandom::fill(&mut bytes).map_err(PersistenceFailure::from_source)?;
        Ok(URL_SAFE_NO_PAD.encode(bytes))
    }
}

impl ChangelogStore for SqliteChangelogStore {
    async fn list_published(
        &self,
        platform: Option<ChangelogPlatform>,
        limit: i64,
    ) -> Result<Vec<ChangelogEntry>, PersistenceFailure> {
        let rows = match platform {
            Some(ChangelogPlatform::Desktop) => {
                sqlx::query(
                    "SELECT id, version, platform, title, body_markdown, status, published_at, created_at, updated_at
                       FROM changelogs
                      WHERE status = 'published' AND platform IN ('desktop', 'all')
                      ORDER BY COALESCE(published_at, created_at) DESC, created_at DESC, id DESC
                      LIMIT ?",
                )
                .bind(limit)
                .fetch_all(&self.pool)
                .await
            }
            Some(ChangelogPlatform::Ios) => {
                sqlx::query(
                    "SELECT id, version, platform, title, body_markdown, status, published_at, created_at, updated_at
                       FROM changelogs
                      WHERE status = 'published' AND platform IN ('ios', 'all')
                      ORDER BY COALESCE(published_at, created_at) DESC, created_at DESC, id DESC
                      LIMIT ?",
                )
                .bind(limit)
                .fetch_all(&self.pool)
                .await
            }
            Some(ChangelogPlatform::All) | None => {
                sqlx::query(
                    "SELECT id, version, platform, title, body_markdown, status, published_at, created_at, updated_at
                       FROM changelogs
                      WHERE status = 'published'
                      ORDER BY COALESCE(published_at, created_at) DESC, created_at DESC, id DESC
                      LIMIT ?",
                )
                .bind(limit)
                .fetch_all(&self.pool)
                .await
            }
        }
        .map_err(PersistenceFailure::from_source)?;

        rows.iter()
            .map(Self::decode_row)
            .collect::<Result<Vec<_>, _>>()
            .map_err(PersistenceFailure::from_source)
    }

    async fn list_all(&self) -> Result<Vec<ChangelogEntry>, PersistenceFailure> {
        let rows = sqlx::query(
            "SELECT id, version, platform, title, body_markdown, status, published_at, created_at, updated_at
               FROM changelogs
              ORDER BY COALESCE(published_at, created_at) DESC, updated_at DESC, id DESC",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(PersistenceFailure::from_source)?;

        rows.iter()
            .map(Self::decode_row)
            .collect::<Result<Vec<_>, _>>()
            .map_err(PersistenceFailure::from_source)
    }

    async fn upsert(
        &self,
        input: UpsertChangelogInput,
        now_ms: i64,
    ) -> Result<UpsertChangelogOutcome, PersistenceFailure> {
        let mut tx = self
            .pool
            .begin()
            .await
            .map_err(PersistenceFailure::from_source)?;

        let existing = sqlx::query(
            "SELECT id, published_at, created_at
               FROM changelogs
              WHERE platform = ? AND version = ?",
        )
        .bind(input.platform.as_str())
        .bind(&input.version)
        .fetch_optional(&mut *tx)
        .await
        .map_err(PersistenceFailure::from_source)?;

        let (entry, created) = if let Some(row) = existing {
            let id: String = row.try_get("id").map_err(PersistenceFailure::from_source)?;
            let prev_published_at: Option<i64> = row
                .try_get("published_at")
                .map_err(PersistenceFailure::from_source)?;
            let created_at: i64 = row
                .try_get("created_at")
                .map_err(PersistenceFailure::from_source)?;
            let published_at = match input.status {
                ChangelogStatus::Draft => None,
                ChangelogStatus::Published => {
                    input.published_at.or(prev_published_at).or(Some(now_ms))
                }
            };

            sqlx::query(
                "UPDATE changelogs
                    SET title = ?, body_markdown = ?, status = ?, published_at = ?, updated_at = ?
                  WHERE id = ?",
            )
            .bind(&input.title)
            .bind(&input.body_markdown)
            .bind(input.status.as_str())
            .bind(published_at)
            .bind(now_ms)
            .bind(&id)
            .execute(&mut *tx)
            .await
            .map_err(PersistenceFailure::from_source)?;

            (
                ChangelogEntry {
                    id,
                    version: input.version,
                    platform: input.platform,
                    title: input.title,
                    body_markdown: input.body_markdown,
                    status: input.status,
                    published_at,
                    created_at,
                    updated_at: now_ms,
                },
                false,
            )
        } else {
            let id = Self::next_id()?;
            let published_at = match input.status {
                ChangelogStatus::Draft => None,
                ChangelogStatus::Published => input.published_at.or(Some(now_ms)),
            };

            sqlx::query(
                "INSERT INTO changelogs
                 (id, version, platform, title, body_markdown, status, published_at, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&id)
            .bind(&input.version)
            .bind(input.platform.as_str())
            .bind(&input.title)
            .bind(&input.body_markdown)
            .bind(input.status.as_str())
            .bind(published_at)
            .bind(now_ms)
            .bind(now_ms)
            .execute(&mut *tx)
            .await
            .map_err(PersistenceFailure::from_source)?;

            (
                ChangelogEntry {
                    id,
                    version: input.version,
                    platform: input.platform,
                    title: input.title,
                    body_markdown: input.body_markdown,
                    status: input.status,
                    published_at,
                    created_at: now_ms,
                    updated_at: now_ms,
                },
                true,
            )
        };

        tx.commit().await.map_err(PersistenceFailure::from_source)?;
        Ok(UpsertChangelogOutcome { entry, created })
    }

    async fn delete(&self, id: &str) -> Result<bool, PersistenceFailure> {
        let result = sqlx::query("DELETE FROM changelogs WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(PersistenceFailure::from_source)?;
        Ok(result.rows_affected() > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::foundation::database_startup::prepare_database;

    #[tokio::test]
    async fn upsert_lists_by_platform_preserves_id_and_deletes() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("changelogs.db");
        prepare_database(&db_path, true).await.unwrap();
        let pool = crate::foundation::database::open_shared(&db_path)
            .await
            .unwrap();
        let store = SqliteChangelogStore::from_pool(pool);

        let created = store
            .upsert(
                UpsertChangelogInput {
                    version: "0.5.7".into(),
                    platform: ChangelogPlatform::Desktop,
                    title: "Quote replies".into(),
                    body_markdown: "- Added quote reply".into(),
                    status: ChangelogStatus::Published,
                    published_at: None,
                },
                1_000,
            )
            .await
            .unwrap();
        assert!(created.created);
        assert_eq!(created.entry.published_at, Some(1_000));

        // Idempotent update keeps id & created_at & original published_at
        let updated = store
            .upsert(
                UpsertChangelogInput {
                    version: "0.5.7".into(),
                    platform: ChangelogPlatform::Desktop,
                    title: "Quote replies & Console".into(),
                    body_markdown: "- Added quote reply\n- Split console".into(),
                    status: ChangelogStatus::Published,
                    published_at: None,
                },
                2_000,
            )
            .await
            .unwrap();
        assert!(!updated.created);
        assert_eq!(updated.entry.id, created.entry.id);
        assert_eq!(updated.entry.created_at, 1_000);
        assert_eq!(updated.entry.published_at, Some(1_000));
        assert_eq!(updated.entry.updated_at, 2_000);

        // Add iOS entry, All entry, and a Draft entry
        store
            .upsert(
                UpsertChangelogInput {
                    version: "1.0.2".into(),
                    platform: ChangelogPlatform::Ios,
                    title: "iOS update".into(),
                    body_markdown: "- Swipe actions".into(),
                    status: ChangelogStatus::Published,
                    published_at: None,
                },
                3_000,
            )
            .await
            .unwrap();
        store
            .upsert(
                UpsertChangelogInput {
                    version: "2026.12".into(),
                    platform: ChangelogPlatform::All,
                    title: "Server update".into(),
                    body_markdown: "- Faster sync".into(),
                    status: ChangelogStatus::Published,
                    published_at: None,
                },
                4_000,
            )
            .await
            .unwrap();
        store
            .upsert(
                UpsertChangelogInput {
                    version: "0.5.8".into(),
                    platform: ChangelogPlatform::Desktop,
                    title: "Upcoming draft".into(),
                    body_markdown: "- Draft notes".into(),
                    status: ChangelogStatus::Draft,
                    published_at: None,
                },
                5_000,
            )
            .await
            .unwrap();

        let desktop = store
            .list_published(Some(ChangelogPlatform::Desktop), 50)
            .await
            .unwrap();
        assert_eq!(
            desktop
                .iter()
                .map(|e| e.version.as_str())
                .collect::<Vec<_>>(),
            vec!["2026.12", "0.5.7"]
        );

        let ios = store
            .list_published(Some(ChangelogPlatform::Ios), 50)
            .await
            .unwrap();
        assert_eq!(
            ios.iter().map(|e| e.version.as_str()).collect::<Vec<_>>(),
            vec!["2026.12", "1.0.2"]
        );

        let all = store.list_all().await.unwrap();
        assert_eq!(all.len(), 4);

        assert!(store.delete(&created.entry.id).await.unwrap());
        assert!(!store.delete(&created.entry.id).await.unwrap());
        assert_eq!(store.list_all().await.unwrap().len(), 3);
    }
}
