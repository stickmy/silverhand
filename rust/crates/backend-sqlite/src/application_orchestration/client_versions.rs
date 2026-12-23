//! SQLite adapter persisting each account's latest observed client version per platform.
//!
//! One row per `(user_id, client_surface, platform)` (`v115`, `#task:3364`), keeping storage
//! bounded to active account/platform pairs while deduplicating accounts behind shared NAT IPs.

use std::{path::Path, time::Duration};

use silverhand_backend_core::foundation::{
    client_telemetry::{ClientVersionObservation, ClientVersionStore},
    persistence::PersistenceFailure,
};
use thiserror::Error;

const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

const UPSERT_CLIENT_VERSION_SQL: &str = "INSERT INTO user_client_versions (\
    user_id, client_surface, platform, arch, deployment, \
    app_version, build_commit, desktop_api_epoch, last_seen_at\
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) \
ON CONFLICT(user_id, client_surface, platform) DO UPDATE SET \
    arch = excluded.arch, \
    deployment = excluded.deployment, \
    app_version = excluded.app_version, \
    build_commit = excluded.build_commit, \
    desktop_api_epoch = excluded.desktop_api_epoch, \
    last_seen_at = excluded.last_seen_at \
WHERE excluded.last_seen_at >= user_client_versions.last_seen_at";

#[derive(Debug, Error)]
pub enum SqliteClientVersionError {
    #[error("database operation failed")]
    Sql(#[from] sqlx::Error),
}

#[derive(Clone)]
pub struct SqliteClientVersionStore {
    pool: crate::foundation::database::SqliteDatabase,
}

impl SqliteClientVersionStore {
    pub fn from_pool(pool: impl Into<crate::foundation::database::SqliteDatabase>) -> Self {
        Self { pool: pool.into() }
    }

    pub async fn open(path: impl AsRef<Path>) -> Result<Self, SqliteClientVersionError> {
        let pool = crate::foundation::database::store_pool(path.as_ref(), BUSY_TIMEOUT).await?;
        Ok(Self { pool })
    }

    async fn record_inner(
        &self,
        observation: ClientVersionObservation,
    ) -> Result<(), SqliteClientVersionError> {
        sqlx::query(UPSERT_CLIENT_VERSION_SQL)
            .bind(observation.user_id.as_str())
            .bind(observation.client_surface.as_str())
            .bind(observation.platform)
            .bind(observation.arch)
            .bind(observation.deployment.as_str())
            .bind(observation.app_version)
            .bind(observation.build_commit)
            .bind(observation.desktop_api_epoch.map(i64::from))
            .bind(observation.seen_at_ms)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}

impl ClientVersionStore for SqliteClientVersionStore {
    async fn record_client_version(
        &self,
        observation: ClientVersionObservation,
    ) -> Result<(), PersistenceFailure> {
        self.record_inner(observation)
            .await
            .map_err(PersistenceFailure::from_source)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use silverhand_backend_core::foundation::{
        client_telemetry::{ClientDeployment, ClientSurface},
        identity::UserId,
    };
    use sqlx::{Connection, Executor, Row};

    fn observation(
        user_id: &str,
        surface: ClientSurface,
        platform: &str,
        version: &str,
        seen_at_ms: i64,
    ) -> ClientVersionObservation {
        ClientVersionObservation {
            user_id: UserId::parse(user_id).unwrap(),
            client_surface: surface,
            platform: platform.to_owned(),
            arch: "arm64".to_owned(),
            deployment: ClientDeployment::RemoteOnly,
            app_version: version.to_owned(),
            build_commit: "a".repeat(40),
            desktop_api_epoch: Some(4),
            seen_at_ms,
        }
    }

    #[tokio::test]
    async fn upserts_latest_version_per_account_platform_and_cascades_on_user_delete() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("telemetry.sqlite");
        let mut db = crate::current_schema::create_current_schema(&path).await;
        db.execute(
            "INSERT INTO users(id, name, display_name, created_at, updated_at) \
             VALUES ('u1', 'alice', 'Alice', 0, 0), ('u2', 'bob', 'Bob', 0, 0)",
        )
        .await
        .unwrap();

        let store = SqliteClientVersionStore::open(&path).await.unwrap();
        store
            .record_client_version(observation(
                "u1",
                ClientSurface::Desktop,
                "darwin",
                "0.4.4",
                1000,
            ))
            .await
            .unwrap();
        // Same user upgrades on macOS -> overwrites 0.4.4 with 0.5.7.
        store
            .record_client_version(observation(
                "u1",
                ClientSurface::Desktop,
                "darwin",
                "0.5.7",
                2000,
            ))
            .await
            .unwrap();
        // Stale out-of-order write must not regress 0.5.7 back to 0.4.4.
        store
            .record_client_version(observation(
                "u1",
                ClientSurface::Desktop,
                "darwin",
                "0.4.4",
                1500,
            ))
            .await
            .unwrap();
        // Same user on another platform keeps an independent row.
        store
            .record_client_version(observation("u1", ClientSurface::Ios, "ios", "1.0.0", 2500))
            .await
            .unwrap();
        store
            .record_client_version(observation(
                "u2",
                ClientSurface::Desktop,
                "darwin",
                "0.4.4",
                3000,
            ))
            .await
            .unwrap();

        let rows = sqlx::query(
            "SELECT user_id, client_surface, platform, app_version, last_seen_at \
             FROM user_client_versions ORDER BY user_id, client_surface, platform",
        )
        .fetch_all(&mut db)
        .await
        .unwrap();
        let actual: Vec<(String, String, String, String, i64)> = rows
            .into_iter()
            .map(|r| {
                (
                    r.try_get("user_id").unwrap(),
                    r.try_get("client_surface").unwrap(),
                    r.try_get("platform").unwrap(),
                    r.try_get("app_version").unwrap(),
                    r.try_get("last_seen_at").unwrap(),
                )
            })
            .collect();
        assert_eq!(
            actual,
            vec![
                (
                    "u1".to_owned(),
                    "desktop".to_owned(),
                    "darwin".to_owned(),
                    "0.5.7".to_owned(),
                    2000
                ),
                (
                    "u1".to_owned(),
                    "ios".to_owned(),
                    "ios".to_owned(),
                    "1.0.0".to_owned(),
                    2500
                ),
                (
                    "u2".to_owned(),
                    "desktop".to_owned(),
                    "darwin".to_owned(),
                    "0.4.4".to_owned(),
                    3000
                ),
            ]
        );

        // Deleting a user removes their version rows automatically via ON DELETE CASCADE.
        db.execute("DELETE FROM users WHERE id = 'u1'")
            .await
            .unwrap();
        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_client_versions")
            .fetch_one(&mut db)
            .await
            .unwrap();
        assert_eq!(remaining, 1);
        db.close().await.unwrap();
    }
}
