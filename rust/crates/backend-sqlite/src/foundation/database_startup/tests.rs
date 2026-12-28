use super::*;

fn copy_database_backup(src: &Path, dest: &Path) -> std::io::Result<()> {
    fs::create_dir(dest)?;
    fs::copy(src.join("database.sqlite"), dest.join("database.sqlite"))?;
    Ok(())
}

fn isolated() -> tempfile::TempDir {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../.cache/task2352-startup");
    fs::create_dir_all(&root).unwrap();
    tempfile::tempdir_in(root.canonicalize().unwrap()).unwrap()
}

fn planned_steps_after(previous: i64) -> Vec<i64> {
    plan()
        .steps
        .into_iter()
        .filter(|step| step.version > previous)
        .map(|step| step.version)
        .collect()
}

async fn connect(path: &Path) -> SqliteConnection {
    SqliteConnection::connect_with(
        &SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .foreign_keys(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Full),
    )
    .await
    .unwrap()
}

async fn snapshot(
    db: &mut SqliteConnection,
    omit_retired_preferences: bool,
) -> Vec<(String, Vec<String>)> {
    let tables: Vec<String> = sqlx::query_scalar("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT GLOB 'message_search_*' AND name NOT IN ('_migrations','avatar_designs','password_recovery_state','agent_runtime_credentials','message_options','agent_env_vars','direct_pair_hidden','changelogs','invite_links','user_client_versions','artifacts','artifact_versions','artifact_version_files','artifact_comments','artifact_read_state','artifact_subscriptions','artifact_mentions') ORDER BY name").fetch_all(&mut *db).await.unwrap();
    let mut result = vec![];
    for table in tables {
        let columns: Vec<String> =
            sqlx::query_scalar("SELECT name FROM pragma_table_info(?) ORDER BY name")
                .bind(&table)
                .fetch_all(&mut *db)
                .await
                .unwrap();
        let quoted = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
        let projection = columns
            .iter()
            // Compare pre-existing columns, not new fields introduced by later
            // migrations. Step92's correlation values are checked separately;
            // step99's pending default belongs to profile setup migration tests;
            // step100's avatar design is empty on upgrade; step103 drops the
            // conversation close columns, checked by its own upgrade test; step105
            // maps fast_mode onto service_tier, checked likewise.
            .filter(|c| {
                (table != "messages"
                    || !matches!(
                        c.as_str(),
                        "client_message_id" | "client_request_json" | "quote_message_id"
                    ))
                    && (table != "users" || c.as_str() != "embedded_profile_pending")
                    && (table != "conversations"
                        || !matches!(c.as_str(), "status" | "closed_at" | "close_summary"))
                    && (table != "agents" || !matches!(c.as_str(), "fast_mode" | "service_tier"))
                    && (table != "hosts" || c.as_str() != "daemon_version")
                    && (table != "conversation_inboxes"
                        || !matches!(c.as_str(), "notice_kind" | "notice_payload"))
                    && c.as_str() != "avatar_design_id"
            })
            .map(|c| format!("quote({})", quoted(c)))
            .collect::<Vec<_>>()
            .join(",");
        let predicate = if omit_retired_preferences
            && matches!(table.as_str(), "user_list_sort_mode" | "user_sort_entry")
        {
            // Step98 retires all old top-level workspace ordering, not just the
            // earlier pinned/starred modes. Other lists remain byte-for-byte.
            " WHERE list_key!='workspaces'"
        } else {
            ""
        };
        let sql = format!(
            "SELECT json_array({projection}) FROM {}{predicate}",
            quoted(&table)
        );
        let mut rows: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql.as_str()))
            .fetch_all(&mut *db)
            .await
            .unwrap();
        rows.sort();
        result.push((table, rows));
    }
    result
}

#[tokio::test]
async fn empty_store_runs_shared_history_without_ts_then_current_is_noop() {
    let root = isolated();
    let path = root.path().join("data/database.sqlite");
    let first = prepare_database(&path, false).await.unwrap();
    assert_eq!(first.before_step, 0);
    let expected_steps = planned_steps_after(0);
    let current_step = *expected_steps.last().unwrap();
    assert_eq!(first.after_step, current_step);
    assert_eq!(first.after_epoch, plan().epoch(current_step));
    assert_eq!(first.applied_steps, expected_steps);
    assert!(first.backup_path.is_none());
    let second = prepare_database(&path, false).await.unwrap();
    assert!(second.applied_steps.is_empty());
    assert!(second.backup_path.is_none());
    let mut db = connect(&path).await;
    let ledger: Vec<(i64, String)> =
        sqlx::query_as("SELECT version,name FROM _migrations ORDER BY version")
            .fetch_all(&mut db)
            .await
            .unwrap();
    assert_eq!(
        ledger,
        plan()
            .steps
            .into_iter()
            .map(|s| (s.version, s.name))
            .collect::<Vec<_>>()
    );
    db.close().await.unwrap();

    // Historical ledger rows before the supported baseline remain admissible;
    // they are not gaps in the active migration prefix and must not be erased.
    let mut db = connect(&path).await;
    for version in 1..44 {
        sqlx::query("INSERT INTO _migrations(version,name,applied_at) VALUES(?,'history',1)")
            .bind(version)
            .execute(&mut db)
            .await
            .unwrap();
    }
    db.close().await.unwrap();
    assert!(
        prepare_database(&path, false)
            .await
            .unwrap()
            .applied_steps
            .is_empty()
    );
    let mut db = connect(&path).await;
    let history: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _migrations WHERE version<44")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(history, 43);
    db.close().await.unwrap();
}

#[tokio::test]
async fn step87_upgrade_requires_permission_and_restorable_database_backup() {
    let root = isolated();
    let path = root.path().join("data/database.sqlite");
    fs::create_dir(path.parent().unwrap()).unwrap();
    let mut old_plan = plan();
    old_plan.steps.retain(|s| s.version <= 87);
    let mut db = connect(&path).await;
    prepare_connected(&mut db, &path, true, &old_plan)
        .await
        .unwrap();
    db.execute(sqlx::raw_sql(sqlx::AssertSqlSafe(
        cold_read_seed_before_step103(),
    )))
    .await
    .unwrap();
    db.execute("INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,seq,created_at,author_id,author_name,author_display_name) VALUES ('message-1','conv-open','human','user-1','Preserved 世界',1,100,'user-1','viewer','Viewer'); INSERT INTO auth_sessions(id,user_id,token_hash,created_at,last_used_at) VALUES ('session-1','user-1','synthetic-not-a-real-token',100,100); INSERT INTO user_list_sort_mode(user_id,list_key,scope,mode,updated_at) VALUES ('user-1','workspaces','','manual',1),('user-1','workspaces','pinned','manual',1),('user-1','channels','','manual',1)").await.unwrap();
    let before = snapshot(&mut db, false).await;
    let expected = snapshot(&mut db, true).await;
    assert_ne!(
        before, expected,
        "fixture contains the two intentionally retired preferences"
    );
    db.close().await.unwrap();
    fs::write(
        path.parent().unwrap().join("blob"),
        b"preserve file contents",
    )
    .unwrap();
    assert!(matches!(
        prepare_database(&path, false).await,
        Err(DatabaseStartupError::UpgradeDisabled { from: 87, to }) if to == *planned_steps_after(87).last().unwrap()
    ));
    let upgraded = prepare_database(&path, true).await.unwrap();
    assert_eq!(upgraded.applied_steps, planned_steps_after(87));
    let backup = upgraded.backup_path.unwrap();
    let mut live = connect(&path).await;
    assert_eq!(
        snapshot(&mut live, false).await,
        expected,
        "all non-retired business rows and fields preserved"
    );
    let correlation: (Option<String>, Option<String>) = sqlx::query_as(
        "SELECT client_message_id,client_request_json FROM messages WHERE id='message-1'",
    )
    .fetch_one(&mut live)
    .await
    .unwrap();
    assert_eq!(
        correlation,
        (None, None),
        "legacy rows gain no invented retry identity"
    );
    live.close().await.unwrap();
    assert!(!backup.join("blob").exists());
    assert_eq!(
        fs::read(path.parent().unwrap().join("blob")).unwrap(),
        b"preserve file contents"
    );
    let restored = root.path().join("restored");
    copy_database_backup(&backup, &restored).unwrap();
    let restored_path = restored.join("database.sqlite");
    let mut db = connect(&restored_path).await;
    let version: i64 = sqlx::query_scalar("SELECT MAX(version) FROM _migrations")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(version, 87);
    assert_eq!(
        snapshot(&mut db, false).await,
        before,
        "restored backup recovers every old business row, including retired preferences"
    );
    db.close().await.unwrap();
    assert_eq!(
        prepare_database(&restored_path, true)
            .await
            .unwrap()
            .after_step,
        *planned_steps_after(87).last().unwrap()
    );
    // Optional export for the real-process smoke; fixture generation remains a
    // test-only activity, never a production startup fallback.
    if let Some(output) = std::env::var_os("SILVERHAND_STARTUP_FIXTURE_EXPORT") {
        let output = PathBuf::from(output);
        let workspace = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../..")
            .canonicalize()
            .unwrap();
        assert!(
            output
                .parent()
                .unwrap()
                .canonicalize()
                .unwrap()
                .starts_with(workspace.join(".cache"))
        );
        copy_database_backup(&backup, &output).unwrap();
    }
}

#[tokio::test]
async fn failed_step_rolls_back_sql_and_ledger_before_restart() {
    let root = isolated();
    let path = root.path().join("data/database.sqlite");
    fs::create_dir(path.parent().unwrap()).unwrap();
    let mut broken = plan();
    broken.steps[1]
        .up
        .push_str("; SELECT * FROM deliberate_missing_table;");
    let mut db = connect(&path).await;
    assert!(
        prepare_connected(&mut db, &path, true, &broken)
            .await
            .is_err()
    );
    db.close().await.unwrap();
    let mut db = connect(&path).await;
    let version: i64 = sqlx::query_scalar("SELECT MAX(version) FROM _migrations")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(version, 44);
    db.close().await.unwrap();
    let restarted = prepare_database(&path, true).await.unwrap();
    assert_eq!(restarted.applied_steps, planned_steps_after(44));
    assert!(restarted.backup_path.is_some());
}

#[tokio::test]
async fn retired_workspace_starred_mode_upgrades_from_87_and_88_without_losing_other_data() {
    for previous in [87, 88] {
        let root = isolated();
        let path = root.path().join("data/database.sqlite");
        fs::create_dir(path.parent().unwrap()).unwrap();
        let mut old_plan = plan();
        old_plan.steps.retain(|step| step.version <= previous);
        let mut db = connect(&path).await;
        prepare_connected(&mut db, &path, true, &old_plan)
            .await
            .unwrap();
        db.execute(sqlx::raw_sql(sqlx::AssertSqlSafe(
            cold_read_seed_before_step103(),
        )))
        .await
        .unwrap();
        db.execute("INSERT INTO user_list_sort_mode(user_id,list_key,scope,mode,updated_at) VALUES ('user-1','workspaces','starred','manual',1),('user-2','workspaces','starred','recent',2),('user-1','favorites','','manual',3),('user-1','channels:ws-regular','starred','manual',4)").await.unwrap();
        let before = snapshot(&mut db, false).await;
        let expected = snapshot(&mut db, true).await;
        assert_ne!(before, expected);
        db.close().await.unwrap();
        assert!(matches!(prepare_database(&path, false).await,
            Err(DatabaseStartupError::UpgradeDisabled { from, to }) if from == previous && to == *planned_steps_after(previous).last().unwrap()));
        let outcome = prepare_database(&path, true).await.unwrap();
        assert_eq!(outcome.applied_steps, planned_steps_after(previous));
        let mut db = connect(&path).await;
        assert_eq!(snapshot(&mut db, false).await, expected);
        db.close().await.unwrap();
        let mut backup = connect(&outcome.backup_path.unwrap().join("database.sqlite")).await;
        assert_eq!(snapshot(&mut backup, false).await, before);
        backup.close().await.unwrap();
        assert!(
            prepare_database(&path, false)
                .await
                .unwrap()
                .applied_steps
                .is_empty()
        );

        use silverhand_backend_core::{
            foundation::identity::UserId,
            identity_access::workspace_cold_read::WorkspaceColdReadUnitOfWork,
        };
        let reader =
            crate::identity_access::workspace_cold_read::SqliteWorkspaceColdRead::open(&path)
                .await
                .unwrap();
        let result = reader
            .load_workspace_cold_read(&UserId::parse("user-1").unwrap())
            .await
            .unwrap();
        assert_eq!(result.workspaces.len(), 3);
    }
}

#[tokio::test]
async fn migration_lock_refuses_second_owner_then_releases() {
    let root = isolated();
    let path = root.path().join("data/database.sqlite");
    fs::create_dir(path.parent().unwrap()).unwrap();
    let options = SqliteConnectOptions::new()
        .filename(&path)
        .create_if_missing(true)
        .locking_mode(SqliteLockingMode::Exclusive)
        .journal_mode(SqliteJournalMode::Wal);
    let mut held = SqliteConnection::connect_with(&options).await.unwrap();
    held.execute("BEGIN EXCLUSIVE; COMMIT;").await.unwrap();
    assert!(prepare_database(&path, true).await.is_err());
    held.close().await.unwrap();
    prepare_database(&path, true).await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn backup_directory_failure_leaves_data_and_migration_ledger_unchanged() {
    let root = isolated();
    // This directory fits NAME_MAX, but the timestamped backup sibling does not.
    // A real filesystem failure works even when the test runs as root.
    let path = root.path().join("d".repeat(240)).join("database.sqlite");
    fs::create_dir(path.parent().unwrap()).unwrap();
    let mut old_plan = plan();
    old_plan.steps.retain(|s| s.version <= 87);
    let mut db = connect(&path).await;
    prepare_connected(&mut db, &path, true, &old_plan)
        .await
        .unwrap();
    db.execute(sqlx::raw_sql(sqlx::AssertSqlSafe(
        cold_read_seed_before_step103(),
    )))
    .await
    .unwrap();
    let before = snapshot(&mut db, false).await;
    db.close().await.unwrap();
    assert!(matches!(
        prepare_database(&path, true).await,
        Err(DatabaseStartupError::Backup(_))
    ));
    let mut db = connect(&path).await;
    assert_eq!(snapshot(&mut db, false).await, before);
    let step: i64 = sqlx::query_scalar("SELECT MAX(version) FROM _migrations")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(step, 87);
    db.close().await.unwrap();
}

#[tokio::test]
async fn unsupported_gapped_and_malformed_ledgers_fail_without_recreating_data() {
    for (sql, expected) in [
        (
            "CREATE TABLE legacy(value TEXT); INSERT INTO legacy VALUES('retain')",
            "schema_too_old",
        ),
        (
            "CREATE TABLE _migrations(version INTEGER); INSERT INTO _migrations VALUES(9999)",
            "schema_too_new",
        ),
        (
            "CREATE TABLE _migrations(version INTEGER); INSERT INTO _migrations VALUES(44),(46)",
            "schema_ledger_inconsistent",
        ),
        (
            "CREATE TABLE _migrations(wrong_column INTEGER)",
            "database startup SQL failed",
        ),
    ] {
        let root = isolated();
        let path = root.path().join("data/db.sqlite");
        fs::create_dir(path.parent().unwrap()).unwrap();
        let mut db = connect(&path).await;
        db.execute(sql).await.unwrap();
        db.execute("CREATE TABLE preserved(value TEXT); INSERT INTO preserved VALUES('keep me')")
            .await
            .unwrap();
        let before = snapshot(&mut db, false).await;
        let schema: Vec<(String, Option<String>)> =
            sqlx::query_as("SELECT name,sql FROM sqlite_schema ORDER BY name")
                .fetch_all(&mut db)
                .await
                .unwrap();
        db.close().await.unwrap();
        let error = prepare_database(&path, true).await.unwrap_err();
        assert!(error.to_string().contains(expected), "{error}");
        let mut db = connect(&path).await;
        assert_eq!(snapshot(&mut db, false).await, before);
        let after_schema: Vec<(String, Option<String>)> =
            sqlx::query_as("SELECT name,sql FROM sqlite_schema ORDER BY name")
                .fetch_all(&mut db)
                .await
                .unwrap();
        assert_eq!(after_schema, schema);
        db.close().await.unwrap();
        assert_eq!(
            fs::read_dir(root.path()).unwrap().count(),
            1,
            "no backup or replacement on admission refusal"
        );
    }
}

#[tokio::test]
async fn fk_escape_failure_rolls_back_and_restores_connection_pragmas() {
    let root = isolated();
    let path = root.path().join("db.sqlite");
    let mut db = connect(&path).await;
    let mut broken = plan();
    broken.steps[1].foreign_key_escape = true;
    broken.steps[1].up.push_str("; CREATE TABLE injected_parent(id INTEGER PRIMARY KEY); CREATE TABLE injected_child(id INTEGER REFERENCES injected_parent(id)); INSERT INTO injected_child VALUES(7);");
    assert!(matches!(
        prepare_connected(&mut db, &path, true, &broken).await,
        Err(DatabaseStartupError::Integrity(_))
    ));
    let fk: i64 = sqlx::query_scalar("PRAGMA foreign_keys")
        .fetch_one(&mut db)
        .await
        .unwrap();
    let legacy: i64 = sqlx::query_scalar("PRAGMA legacy_alter_table")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!((fk, legacy), (1, 0));
    let partial: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_schema WHERE name LIKE 'injected_%'")
            .fetch_one(&mut db)
            .await
            .unwrap();
    assert_eq!(partial, 0);
    db.close().await.unwrap();
}

#[tokio::test]
async fn current_store_still_probes_write_lock_and_releases_ownership_on_failure() {
    let root = isolated();
    let path = root.path().join("data/db.sqlite");
    prepare_database(&path, true).await.unwrap();
    let mut db = connect(&path).await;
    let tx = db.begin_with("BEGIN IMMEDIATE").await.unwrap();
    assert!(prepare_database(&path, true).await.is_err());
    assert!(!root.path().join("data.migration.lock").exists());
    tx.rollback().await.unwrap();
    db.close().await.unwrap();
    assert!(
        prepare_database(&path, true)
            .await
            .unwrap()
            .applied_steps
            .is_empty()
    );
}

#[tokio::test]
async fn current_store_rejects_bad_persisted_address_keys() {
    let root = isolated();
    let path = root.path().join("data/db.sqlite");
    prepare_database(&path, true).await.unwrap();
    let mut db = connect(&path).await;
    db.execute("INSERT INTO workspaces(id,name,name_key,created_at,updated_at) VALUES('w','Correct','wrong',1,1)").await.unwrap();
    db.close().await.unwrap();
    assert!(matches!(
        prepare_database(&path, true).await,
        Err(DatabaseStartupError::Integrity(_))
    ));
    assert!(!root.path().join("data.migration.lock").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn migration_backup_only_contains_database_and_preserves_permissions() {
    use std::os::unix::{
        fs::{PermissionsExt, symlink},
        net::UnixListener,
    };
    let root = isolated();
    let data = root.path().join("data");
    fs::create_dir(&data).unwrap();
    fs::set_permissions(&data, fs::Permissions::from_mode(0o700)).unwrap();
    let path = data.join("database.sqlite");
    let mut old_plan = plan();
    old_plan.steps.retain(|s| s.version <= 102);
    let mut db = connect(&path).await;
    prepare_connected(&mut db, &path, true, &old_plan)
        .await
        .unwrap();
    db.close().await.unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    for dir in ["blobs", "logs", "backups"] {
        fs::create_dir(data.join(dir)).unwrap();
        fs::write(data.join(dir).join("payload"), b"unchanged").unwrap();
    }
    symlink("blobs", data.join("link")).unwrap();
    symlink("missing", data.join("dangling-link")).unwrap();
    fs::hard_link(&path, data.join("database-alias")).unwrap();
    let _listener = UnixListener::bind(data.join("s")).unwrap();

    let outcome = prepare_database(&path, true).await.unwrap();
    let backup = outcome.backup_path.unwrap();
    let names: Vec<_> = fs::read_dir(&backup)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(names, vec![std::ffi::OsString::from("database.sqlite")]);
    assert_eq!(
        fs::metadata(&backup).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(
        fs::metadata(backup.join("database.sqlite"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    for dir in ["blobs", "logs", "backups"] {
        assert_eq!(
            fs::read(data.join(dir).join("payload")).unwrap(),
            b"unchanged"
        );
    }
    assert_eq!(
        fs::read_link(data.join("link")).unwrap(),
        Path::new("blobs")
    );
    let mut db = connect(&backup.join("database.sqlite")).await;
    let check: String = sqlx::query_scalar("PRAGMA quick_check")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(check, "ok");
    let step: i64 = sqlx::query_scalar("SELECT MAX(version) FROM _migrations")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(step, 102);
    db.close().await.unwrap();
}

#[tokio::test]
async fn agent_stream_upgrade_preserves_history_without_guessing_generation() {
    let root = isolated();
    let path = root.path().join("data/database.sqlite");
    fs::create_dir(path.parent().unwrap()).unwrap();
    let mut previous = plan();
    previous.steps.retain(|s| s.version <= 89);
    let mut db = connect(&path).await;
    prepare_connected(&mut db, &path, true, &previous)
        .await
        .unwrap();
    db.execute(sqlx::raw_sql(sqlx::AssertSqlSafe(
        cold_read_seed_before_step103(),
    )))
    .await
    .unwrap();
    db.execute("INSERT INTO conversation_events(id,conversation_id,kind,payload,created_at) VALUES(101,'conv-open','thinking','{\"text\":\"original historical content\"}',12)").await.unwrap();
    db.close().await.unwrap();
    assert_eq!(
        prepare_database(&path, true).await.unwrap().applied_steps,
        planned_steps_after(89)
    );
    let mut db = connect(&path).await;
    let row:(String,String,i64,Option<i64>)=sqlx::query_as("SELECT conversation_id,payload,created_at,runtime_generation FROM conversation_events WHERE id=101").fetch_one(&mut db).await.unwrap();
    assert_eq!(
        row,
        (
            "conv-open".into(),
            "{\"text\":\"original historical content\"}".into(),
            12,
            None
        )
    );
    let columns: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM pragma_index_info('idx_conversation_events_stream') ORDER BY seqno",
    )
    .fetch_all(&mut db)
    .await
    .unwrap();
    assert_eq!(columns, ["agent_id", "id"]);
    let retention_columns: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM pragma_index_info('idx_conversation_events_created_at') ORDER BY seqno",
    )
    .fetch_all(&mut db)
    .await
    .unwrap();
    assert_eq!(retention_columns, ["created_at"]);
    db.execute("DELETE FROM conversation_events").await.unwrap();
    db.execute("INSERT INTO conversation_events(conversation_id,kind,created_at) VALUES('conv-open','turn_end',13)").await.unwrap();
    let next_id: i64 = sqlx::query_scalar("SELECT id FROM conversation_events")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert!(
        next_id > 101,
        "migration must preserve the previous identity high-water mark"
    );
    db.close().await.unwrap();
}

#[tokio::test]
async fn task_title_migration_rejects_unrepairable_values_transactionally() {
    let cases: Vec<serde_json::Value> = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../rust/test-fixtures/fixtures/task-title-migration/cases.json"
    )))
    .unwrap();
    for case in cases.iter().filter(|c| c["canonical"].is_null()) {
        let mut db = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        db.execute("CREATE TABLE tasks(id TEXT PRIMARY KEY,title TEXT NOT NULL)")
            .await
            .unwrap();
        sqlx::query("INSERT INTO tasks VALUES ('repairable','a  b'),('invalid',?)")
            .bind(case["raw"].as_str().unwrap())
            .execute(&mut db)
            .await
            .unwrap();
        db.execute("CREATE TABLE _migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at INTEGER NOT NULL)")
            .await
            .unwrap();
        let step = plan().steps.into_iter().find(|s| s.version == 96).unwrap();
        let error = apply_step(&mut db, &step).await.unwrap_err();
        assert!(
            error.to_string().contains("tasks.title"),
            "{}",
            case["name"]
        );
        let title: String = sqlx::query_scalar("SELECT title FROM tasks WHERE id='repairable'")
            .fetch_one(&mut db)
            .await
            .unwrap();
        assert_eq!(title, "a  b");
        let temp: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_temp_master WHERE name='task_title_backfill'",
        )
        .fetch_one(&mut db)
        .await
        .unwrap();
        assert_eq!(temp, 0);
        let ledger: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _migrations")
            .fetch_one(&mut db)
            .await
            .unwrap();
        assert_eq!(ledger, 0);
    }
}

#[tokio::test]
async fn inbox_settlement_upgrade_normalizes_mixed_stamps_then_guards_writes() {
    let root = isolated();
    let path = root.path().join("data/database.sqlite");
    fs::create_dir(path.parent().unwrap()).unwrap();
    let mut previous = plan();
    previous.steps.retain(|s| s.version <= 101);
    let mut db = connect(&path).await;
    prepare_connected(&mut db, &path, true, &previous)
        .await
        .unwrap();
    db.execute(sqlx::raw_sql(sqlx::AssertSqlSafe(
        cold_read_seed_before_step103(),
    )))
    .await
    .unwrap();
    db.execute(sqlx::raw_sql(
        "INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,seq,created_at)
             VALUES('m1','conv-open','user','user-1','x',1,1),('m2','conv-open','user','user-1','x',2,1),
                   ('m3','conv-open','user','user-1','x',3,1),('m4','conv-open','user','user-1','x',4,1);
         INSERT INTO conversation_inboxes
             (id,conversation_id,agent_id,message_id,delivered_at,failed_at,failed_reason,
              in_flight_owner,in_flight_at,created_at,delivery_kind)
         VALUES (1,'conv-open','agent-1','m1',5,6,'driver_refused',NULL,NULL,1,'turn'),
                (2,'conv-open','agent-1','m2',5,NULL,NULL,'old',4,1,'turn'),
                (3,'conv-open','agent-1','m3',NULL,NULL,NULL,'old',NULL,1,'turn'),
                (4,'conv-open','agent-1','m4',NULL,NULL,NULL,'live',4,1,'turn');",
    ))
    .await
    .unwrap();
    db.close().await.unwrap();

    prepare_database(&path, true).await.unwrap();
    let mut db = connect(&path).await;
    type InboxRow = (
        i64,
        Option<i64>,
        Option<i64>,
        Option<String>,
        Option<String>,
    );
    let rows: Vec<InboxRow> = sqlx::query_as(
        "SELECT id,delivered_at,failed_at,failed_reason,in_flight_owner
               FROM conversation_inboxes ORDER BY id",
    )
    .fetch_all(&mut db)
    .await
    .unwrap();
    assert_eq!(
        rows,
        [
            (1, Some(5), None, None, None),
            (2, Some(5), None, None, None),
            (3, None, None, None, None),
            (4, None, None, None, Some("live".into())),
        ]
    );
    for invalid in [
        "UPDATE conversation_inboxes SET failed_at = 9 WHERE id = 1",
        "UPDATE conversation_inboxes SET delivered_at = 9 WHERE id = 4",
        "UPDATE conversation_inboxes SET in_flight_owner = 'x' WHERE id = 3",
    ] {
        assert!(db.execute(invalid).await.is_err(), "{invalid}");
    }
    db.close().await.unwrap();
}

#[tokio::test]
async fn conversation_close_upgrade_folds_into_archive_then_drops_close_columns() {
    let root = isolated();
    let path = root.path().join("data/database.sqlite");
    fs::create_dir(path.parent().unwrap()).unwrap();
    let mut previous = plan();
    previous.steps.retain(|s| s.version <= 102);
    let mut db = connect(&path).await;
    prepare_connected(&mut db, &path, true, &previous)
        .await
        .unwrap();
    db.execute(sqlx::raw_sql(
        "INSERT INTO workspaces(id,name,name_key,created_at,updated_at) VALUES('w','W','w',1,1);
         INSERT INTO conversations
             (id,workspace_id,placement_kind,roster_policy,title,title_key,status,
              closed_at,close_summary,archived_at,created_at,updated_at)
         VALUES ('closed','w','workspace','open','Closed','closed','idle',20,'done',NULL,1,1),
                ('both','w','workspace','open','Both','both','archived',20,NULL,30,1,1),
                ('open','w','workspace','open','Open','open','active',NULL,NULL,NULL,1,1);",
    ))
    .await
    .unwrap();
    db.close().await.unwrap();

    prepare_database(&path, true).await.unwrap();
    let mut db = connect(&path).await;
    let rows: Vec<(String, Option<i64>)> =
        sqlx::query_as("SELECT id,archived_at FROM conversations ORDER BY id")
            .fetch_all(&mut db)
            .await
            .unwrap();
    assert_eq!(
        rows,
        [
            ("both".into(), Some(30)),
            ("closed".into(), Some(20)),
            ("open".into(), None),
        ]
    );
    let columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_xinfo('conversations')")
            .fetch_all(&mut db)
            .await
            .unwrap();
    for dropped in ["status", "closed_at", "close_summary"] {
        assert!(!columns.iter().any(|c| c == dropped), "{dropped}");
    }
    db.close().await.unwrap();
}

/// The shared cold-read seed targets the current schema; before step 103
/// `conversations.status` is NOT NULL without a default.
fn cold_read_seed_before_step103() -> String {
    include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../rust/test-fixtures/fixtures/workspace-cold-read/seed.sql"
    ))
    .replace(
        "INSERT INTO conversations (id, workspace_id, placement_kind, roster_policy, title, title_key, created_at, updated_at)\n  VALUES (",
        "INSERT INTO conversations (id, workspace_id, placement_kind, roster_policy, title, title_key, created_at, updated_at, status)\n  VALUES (",
    )
    .replace("', 20, 20);", "', 20, 20, 'idle');")
    .replace("', 10, 10);", "', 10, 10, 'idle');")
    .replace("', 5, 5);", "', 5, 5, 'idle');")
}

#[tokio::test]
async fn service_tier_upgrade_maps_fast_mode_then_drops_it() {
    let root = isolated();
    let path = root.path().join("data/database.sqlite");
    fs::create_dir(path.parent().unwrap()).unwrap();
    let mut previous = plan();
    previous.steps.retain(|s| s.version <= 104);
    let mut db = connect(&path).await;
    prepare_connected(&mut db, &path, true, &previous)
        .await
        .unwrap();
    db.execute(sqlx::raw_sql(
        "INSERT INTO users(id,name,display_name,created_at,updated_at) VALUES('u','u','U',1,1);
         INSERT INTO hosts(id,name,kind,created_at) VALUES('h','H','local',1);
         INSERT INTO agents(id,name,display_name,runtime,host_id,created_by_user_id,created_at,updated_at,fast_mode)
         VALUES ('on','on','On','codex','h','u',1,1,1),
                ('off','off','Off','codex','h','u',1,1,0),
                ('unset','unset','Unset','codex','h','u',1,1,NULL);",
    ))
    .await
    .unwrap();
    db.close().await.unwrap();

    prepare_database(&path, true).await.unwrap();
    let mut db = connect(&path).await;
    let rows: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT id,service_tier FROM agents ORDER BY id")
            .fetch_all(&mut db)
            .await
            .unwrap();
    assert_eq!(
        rows,
        [
            ("off".into(), Some("default".into())),
            ("on".into(), Some("priority".into())),
            ("unset".into(), None),
        ]
    );
    let columns: Vec<String> = sqlx::query_scalar("SELECT name FROM pragma_table_xinfo('agents')")
        .fetch_all(&mut db)
        .await
        .unwrap();
    assert!(!columns.iter().any(|c| c == "fast_mode"));
    db.close().await.unwrap();
}

#[tokio::test]
async fn antigravity_upgrade_admits_the_transition_target_and_keeps_an_inflight_lock() {
    let root = isolated();
    let path = root.path().join("data/database.sqlite");
    fs::create_dir(path.parent().unwrap()).unwrap();
    let mut previous = plan();
    previous.steps.retain(|s| s.version <= 105);
    let mut db = connect(&path).await;
    prepare_connected(&mut db, &path, true, &previous)
        .await
        .unwrap();
    db.execute(sqlx::raw_sql(
        "INSERT INTO users(id,name,display_name,created_at,updated_at) VALUES('u','u','U',1,1);
         INSERT INTO hosts(id,name,kind,created_at) VALUES('h','H','local',1);
         INSERT INTO agents(id,name,display_name,runtime,host_id,created_by_user_id,created_at,updated_at,runtime_transition_started_at,runtime_transition_target)
         VALUES ('a','a','A','claude','h','u',1,1,2,'grok');",
    ))
    .await
    .unwrap();
    assert!(
        db.execute("UPDATE agents SET runtime_transition_target='antigravity'")
            .await
            .is_err()
    );
    db.close().await.unwrap();

    prepare_database(&path, true).await.unwrap();
    let mut db = connect(&path).await;
    let target: Option<String> = sqlx::query_scalar("SELECT runtime_transition_target FROM agents")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(target.as_deref(), Some("grok"));
    db.execute("UPDATE agents SET runtime_transition_target='antigravity'")
        .await
        .unwrap();
    assert!(
        db.execute("UPDATE agents SET runtime_transition_target='unknown'")
            .await
            .is_err()
    );
    db.close().await.unwrap();
}

#[tokio::test]
async fn message_options_upgrade_adds_the_answer_table_with_answer_invariants() {
    let root = isolated();
    let path = root.path().join("data/database.sqlite");
    fs::create_dir(path.parent().unwrap()).unwrap();
    let mut previous = plan();
    previous.steps.retain(|s| s.version <= 106);
    let mut db = connect(&path).await;
    prepare_connected(&mut db, &path, true, &previous)
        .await
        .unwrap();
    db.close().await.unwrap();

    prepare_database(&path, true).await.unwrap();
    let mut db = connect(&path).await;
    db.execute(sqlx::raw_sql(
        "PRAGMA foreign_keys=OFF;
         INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,seq,created_at) VALUES('m','c','user','u','q',1,1);
         INSERT INTO message_options(message_id,mode,items) VALUES('m','single','[]');
         PRAGMA foreign_keys=ON;",
    ))
    .await
    .unwrap();
    // A partial answer is unrepresentable.
    assert!(
        db.execute("UPDATE message_options SET answered_at=2 WHERE message_id='m'")
            .await
            .is_err()
    );
    assert!(
        db.execute("UPDATE message_options SET answer_other='x' WHERE message_id='m'")
            .await
            .is_err()
    );
    db.execute(
        "UPDATE message_options SET answer_by_kind='user',answer_by_id='u',answer_by_name='u',\
         answer_by_display='U',answer_option_ids='[]',answer_other='x',answered_at=2",
    )
    .await
    .unwrap();
    db.execute("DELETE FROM messages WHERE id='m'")
        .await
        .unwrap();
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM message_options")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(left, 0);
    db.close().await.unwrap();
}

#[tokio::test]
async fn agent_env_vars_upgrade_adds_table_with_cascade_and_uniqueness() {
    let root = isolated();
    let path = root.path().join("data/database.sqlite");
    fs::create_dir(path.parent().unwrap()).unwrap();
    let mut previous = plan();
    previous.steps.retain(|s| s.version <= 107);
    let mut db = connect(&path).await;
    prepare_connected(&mut db, &path, true, &previous)
        .await
        .unwrap();
    db.close().await.unwrap();

    prepare_database(&path, true).await.unwrap();
    let mut db = connect(&path).await;
    db.execute(sqlx::raw_sql(
        "PRAGMA foreign_keys=OFF;
         INSERT INTO agents(id,name,display_name,runtime,host_id,created_by_user_id,materialization_status,created_at,updated_at)
         VALUES('a-env','a-env','A Env','antigravity','h1','u1','active',1,1);
         PRAGMA foreign_keys=ON;",
    ))
    .await
    .unwrap();
    db.execute(
        "INSERT INTO agent_env_vars(agent_id,position,name,value) VALUES('a-env',0,'SILVERHAND_ACP_AUTO_COMPACT','200000')",
    )
    .await
    .unwrap();
    assert!(
        db.execute(
            "INSERT INTO agent_env_vars(agent_id,position,name,value) VALUES('a-env',1,'SILVERHAND_ACP_AUTO_COMPACT','300000')"
        )
        .await
        .is_err()
    );
    db.execute("DELETE FROM agents WHERE id='a-env'")
        .await
        .unwrap();
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_env_vars")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(left, 0);
    db.close().await.unwrap();
}

#[tokio::test]
async fn purge_revoked_hosts_migration_removes_revoked_hosts_and_their_agents() {
    let root = isolated();
    let path = root.path().join("data/database.sqlite");
    fs::create_dir(path.parent().unwrap()).unwrap();
    let mut previous = plan();
    previous.steps.retain(|s| s.version <= 109);
    let mut db = connect(&path).await;
    prepare_connected(&mut db, &path, true, &previous)
        .await
        .unwrap();
    db.execute(sqlx::raw_sql(
        "INSERT INTO users(id,name,display_name,created_at,updated_at) VALUES('u1','u1','U1',1,1);
         INSERT INTO hosts(id,name,kind,created_at,user_id,provisioning_source,revoked_at)
         VALUES ('h-active','active','local',1,'u1','app_install',NULL),
                ('h-revoked-empty','revoked-empty','local',2,'u1','app_install',100),
                ('h-revoked-with-agent','revoked-agent','local',3,'u1','app_install',200);
         INSERT INTO host_credentials(id,host_id,token_hash,kind,revoked_at)
         VALUES ('cred-active','h-active','hash-a','long_lived',NULL),
                ('cred-revoked','h-revoked-with-agent','hash-r','long_lived',200);
         INSERT INTO agents(id,name,display_name,runtime,host_id,created_by_user_id,materialization_status,created_at,updated_at)
         VALUES ('a-active','a-active','Active','claude','h-active','u1','active',1,1),
                ('a-revoked','a-revoked','Revoked','claude','h-revoked-with-agent','u1','active',2,2);",
    ))
    .await
    .unwrap();
    db.close().await.unwrap();

    let prep = prepare_database(&path, true).await.unwrap();
    assert!(prep.applied_steps.contains(&110));

    let mut db = connect(&path).await;
    let remaining_hosts: Vec<String> = sqlx::query_scalar("SELECT id FROM hosts ORDER BY id")
        .fetch_all(&mut db)
        .await
        .unwrap();
    assert_eq!(remaining_hosts, vec!["h-active"]);

    let remaining_agents: Vec<String> = sqlx::query_scalar("SELECT id FROM agents ORDER BY id")
        .fetch_all(&mut db)
        .await
        .unwrap();
    assert_eq!(remaining_agents, vec!["a-active"]);

    let remaining_creds: Vec<String> =
        sqlx::query_scalar("SELECT id FROM host_credentials ORDER BY id")
            .fetch_all(&mut db)
            .await
            .unwrap();
    assert_eq!(remaining_creds, vec!["cred-active"]);
    db.close().await.unwrap();
}
