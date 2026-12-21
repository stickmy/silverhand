//! Integration tests for the agent-presence cold-read SQL (#task:3337).
//!
//! Verifies that `SqliteAgentPresenceColdRead` resolves `{ running: bool }` from
//! live `agent_runtime_slots.observed_status IN ('starting', 'active')` on the
//! same deferred snapshot as the visibility ACL, and reflects in-place status
//! transitions (`idle ↔ starting ↔ active ↔ crashed`) with no stale caching.

use silverhand_backend_core::{
    foundation::identity::AgentId,
    foundation::persistence::PersistenceFailure,
    host_runtime::agent_presence_read::{AgentPresenceFacts, AgentPresenceReadModel},
};
use silverhand_backend_sqlite::host_runtime::agent_presence_read::SqliteAgentPresenceColdRead;
use sqlx::{Connection, SqliteConnection, sqlite::SqliteConnectOptions};

use crate::current_schema;

const CREATOR: &str = "INSERT INTO users (id, name, display_name, created_at, updated_at) \
     VALUES ('u-creator', 'creator', 'Creator', 1000, 1000)";
const HOST_H1: &str =
    "INSERT INTO hosts (id, name, kind, created_at) VALUES ('h1', 'host-one', 'desktop', 1000)";
const AGENT_A1: &str = seed_agent!(
    id = "a1",
    name = "agent-one",
    runtime = "qoder",
    host_id = "h1",
    session_scope = "agent",
    created_at = 1000,
    updated_at = 1000,
    created_by_user_id = "u-creator",
);

const DB_FILE: &str = "agent-presence-read.sqlite";

fn agent(id: &str) -> AgentId {
    AgentId::parse(id).expect("agent id")
}

async fn seeded() -> (tempfile::TempDir, SqliteAgentPresenceColdRead) {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join(DB_FILE);
    let mut db = current_schema::create_current_schema(&path).await;
    for statement in [CREATOR, HOST_H1, AGENT_A1] {
        sqlx::query(statement).execute(&mut db).await.unwrap();
    }
    db.close().await.unwrap();
    let cold_read = SqliteAgentPresenceColdRead::open(&path).await.unwrap();
    (directory, cold_read)
}

async fn set_slot_status(path: &std::path::Path, status: &str) {
    let mut db = SqliteConnection::connect_with(
        &SqliteConnectOptions::new()
            .filename(path)
            .foreign_keys(true),
    )
    .await
    .unwrap();
    let updated =
        sqlx::query("UPDATE agent_runtime_slots SET observed_status = ? WHERE agent_id = 'a1'")
            .bind(status)
            .execute(&mut db)
            .await
            .unwrap()
            .rows_affected();
    if updated == 0 {
        sqlx::query(
            "INSERT INTO agent_runtime_slots (agent_id, conversation_id, generation, observed_status) \
             VALUES ('a1', NULL, 1, ?)",
        )
        .bind(status)
        .execute(&mut db)
        .await
        .unwrap();
    }
    db.close().await.unwrap();
}

async fn try_presence(
    cold_read: &SqliteAgentPresenceColdRead,
    id: &str,
) -> Result<Option<AgentPresenceFacts>, PersistenceFailure> {
    cold_read.read_agent_presence(&agent(id)).await
}

async fn presence_of(cold_read: &SqliteAgentPresenceColdRead, id: &str) -> AgentPresenceFacts {
    try_presence(cold_read, id)
        .await
        .unwrap()
        .expect("agent present")
}

#[tokio::test]
async fn running_tracks_starting_and_active_slots_and_flips_in_place() {
    let (guard, cold_read) = seeded().await;
    let path = guard.path().join(DB_FILE);

    // Fresh agent (idle / no running slot) reads running = false.
    let initial = presence_of(&cold_read, "a1").await;
    assert_eq!(initial.source(), &agent("a1"));
    assert!(!initial.running());

    for (status, expected) in [
        ("starting", true),
        ("active", true),
        ("idle", false),
        ("crashed", false),
        ("active", true),
    ] {
        set_slot_status(&path, status).await;
        assert_eq!(
            presence_of(&cold_read, "a1").await.running(),
            expected,
            "observed_status = {status:?} must project running = {expected}"
        );
    }
}

#[tokio::test]
async fn an_absent_agent_reads_as_no_presence() {
    let (_guard, cold_read) = seeded().await;
    assert_eq!(try_presence(&cold_read, "a-missing").await.unwrap(), None);
}
