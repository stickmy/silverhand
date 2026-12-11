//! Real-SQLite tests for task auto-thread adoption:
//!
//! 1. Eager adoption on first thread reply (`send.rs`): when a main-line task is
//!    anchored to `source_message_id = M` (`thread_root_id IS NULL`), sending a
//!    reply into `thread:M` immediately binds `tasks.thread_root_id = M`, so all
//!    subsequent status / edit / claim / unclaim events land in `thread:M`.
//! 2. Lazy adoption for pre-existing tasks (`event_append.rs`): a task whose
//!    `source_message_id = M` already has non-system replies upgrades on its next
//!    status / edit / claim write and emits the event into `thread:M`.
//! 3. Create-time adoption (`create_write.rs`): creating a main-line task anchored
//!    to a source message that already has replies immediately binds `thread:M`.
//! 4. Negative boundaries: replies to an unrelated message, tasks without
//!    `source_message_id`, system-only rows under `M`, or tasks already bound to a
//!    different thread never mis-route.

use silverhand_backend_core::conversation_messaging::messaging::task::{
    AgentEventNames, AgentStatusWriteOutcome, BoardKey, CreatePlacement, SourceMessageId,
    TaskClaimWrite, TaskContent, TaskCreateBatch, TaskCreateOutcome, TaskCreatePlan,
    TaskCreateWrite, TaskCreator, TaskEditWrite, TaskEditWriteOutcome, TaskEditor, TaskId,
    TaskStatus, TaskStatusWrite, TaskStreamTarget, TaskSystemActor, TaskTitle, TaskWriteDoorReads,
    ThreadRootId as TaskThreadRootId, UnclaimOutcome,
};
use silverhand_backend_core::conversation_messaging::messaging::{
    AddressedPrincipals, DirectLineAuthority, MessageContent, MessageId, ReferencePositions,
    SendActor, SendDestination, SendMessage, SendMessageDraft, SendMessageUnitOfWork, ThreadRootId,
};
use silverhand_backend_core::foundation::identity::{AgentId, ConversationId, UserId, WorkspaceId};
use silverhand_backend_core::foundation::persistence::PersistenceFailure;
use silverhand_backend_sqlite::conversation_messaging::messaging::MessagingStore;
use silverhand_backend_sqlite::conversation_messaging::messaging::task::{
    SqliteTaskClaimWrite, SqliteTaskCreateWrite, SqliteTaskEditWrite, SqliteTaskStatusWrite,
};
use sqlx::{Connection, Row, SqliteConnection};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::task::{Context, Poll, Waker};
use tempfile::TempDir;

use crate::current_schema;

const CONV: &str = "conv-1";
const WS: &str = "ws-1";
const USER: &str = "user-1";
const AGENT: &str = "agent-1";

struct NoReferences;
impl ReferencePositions for NoReferences {
    fn autolink_spans(&self, _content: &MessageContent) -> Vec<std::ops::Range<usize>> {
        Vec::new()
    }
}

struct NoDirectLines;
impl DirectLineAuthority for NoDirectLines {
    async fn direct_lines(
        &self,
        _author: &UserId,
        _addressed: &AddressedPrincipals,
    ) -> Result<Vec<AgentId>, PersistenceFailure> {
        Ok(Vec::new())
    }
}

fn ready<F: Future>(future: F) -> F::Output {
    let mut future = std::pin::pin!(future);
    let mut context = Context::from_waker(Waker::noop());
    match future.as_mut().poll(&mut context) {
        Poll::Ready(output) => output,
        Poll::Pending => panic!("expected synchronous prepare"),
    }
}

fn prepare_reply(root_msg_id: &str, body: &str) -> SendMessage {
    let draft = SendMessageDraft {
        actor: SendActor::User(UserId::parse(USER).unwrap()),
        source_conversation: ConversationId::parse(CONV).unwrap(),
        target_conversation: ConversationId::parse(CONV).unwrap(),
        destination: SendDestination::Reply(MessageId::parse(root_msg_id).unwrap()),
        content: MessageContent::parse(body).unwrap(),
        attachment_refs: Vec::new(),
        freshness_bypass: false,
    };
    ready(SendMessage::prepare(draft, &NoReferences, &NoDirectLines)).unwrap()
}

async fn open_db() -> (TempDir, PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("task-thread-adoption.sqlite");
    let mut db = current_schema::create_current_schema(&path).await;
    for statement in [
        "INSERT INTO users (id, name, display_name, created_at, updated_at)
         VALUES ('user-1', 'shiki', 'Shiki', 1, 1)",
        "INSERT INTO hosts (id, name, kind, created_at, user_id)
         VALUES ('host-1', 'host-1', 'local', 1, 'user-1')",
        seed_agent!(
            id = "agent-1",
            name = "shannon",
            runtime = "codex",
            host_id = "host-1",
            display_name = "Shannon",
            created_by_user_id = "user-1",
        ),
        "INSERT INTO workspaces (id, name, name_key, created_at, updated_at, owner_user_id)
         VALUES ('ws-1', 'silverhand', 'silverhand', 1, 1, 'user-1')",
        "INSERT INTO workspace_users (workspace_id, user_id, joined_at)
         VALUES ('ws-1', 'user-1', 1)",
        "INSERT INTO workspace_members (workspace_id, agent_id, joined_at)
         VALUES ('ws-1', 'agent-1', 1)",
        "INSERT INTO workspace_agent_capabilities (workspace_id, agent_id, capability)
         VALUES ('ws-1', 'agent-1', 'create_tasks'),
                ('ws-1', 'agent-1', 'write_tasks'),
                ('ws-1', 'agent-1', 'read_tasks')",
        seed_channel!(
            id = "conv-1",
            workspace_id = "ws-1",
            title = "ui-polish",
            title_key = "ui-polish",
        ),
        "INSERT INTO conversation_users (conversation_id, user_id, joined_at)
         VALUES ('conv-1', 'user-1', 1)",
        "INSERT INTO conversation_agents (conversation_id, agent_id, joined_at)
         VALUES ('conv-1', 'agent-1', 1)",
        "INSERT INTO conversation_stream_heads (conversation_id, thread_root_id, latest_seq)
         VALUES ('conv-1', NULL, 0)",
    ] {
        sqlx::query(statement).execute(&mut db).await.unwrap();
    }
    db.close().await.unwrap();
    (directory, path)
}

async fn conn(path: &Path) -> SqliteConnection {
    SqliteConnection::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap()
}

async fn seed_message(
    path: &Path,
    id: &str,
    seq: i64,
    from_kind: &str,
    thread_root_id: Option<&str>,
) {
    let mut c = conn(path).await;
    let from_user = (from_kind == "user").then_some(USER);
    sqlx::query(
        "INSERT INTO messages (id, conversation_id, from_kind, from_user_id, content, seq, created_at, thread_root_id)
         VALUES (?, ?, ?, ?, 'body', ?, ?, ?)",
    )
    .bind(id)
    .bind(CONV)
    .bind(from_kind)
    .bind(from_user)
    .bind(seq)
    .bind(seq * 1000)
    .bind(thread_root_id)
    .execute(&mut c)
    .await
    .unwrap();
    let updated = match thread_root_id {
        Some(root) => sqlx::query(
            "UPDATE conversation_stream_heads SET latest_seq = MAX(latest_seq, ?) \
             WHERE conversation_id = ? AND thread_root_id = ?",
        )
        .bind(seq)
        .bind(CONV)
        .bind(root)
        .execute(&mut c)
        .await
        .unwrap()
        .rows_affected(),
        None => sqlx::query(
            "UPDATE conversation_stream_heads SET latest_seq = MAX(latest_seq, ?) \
             WHERE conversation_id = ? AND thread_root_id IS NULL",
        )
        .bind(seq)
        .bind(CONV)
        .execute(&mut c)
        .await
        .unwrap()
        .rows_affected(),
    };
    if updated == 0 {
        sqlx::query(
            "INSERT INTO conversation_stream_heads (conversation_id, thread_root_id, latest_seq) \
             VALUES (?, ?, ?)",
        )
        .bind(CONV)
        .bind(thread_root_id)
        .bind(seq)
        .execute(&mut c)
        .await
        .unwrap();
    }
    sqlx::query(
        "UPDATE conversations SET latest_message_seq = MAX(latest_message_seq, ?) WHERE id = ?",
    )
    .bind(seq)
    .bind(CONV)
    .execute(&mut c)
    .await
    .unwrap();
}

async fn task_thread_root(path: &Path, task_id: &str) -> Option<String> {
    let mut c = conn(path).await;
    sqlx::query("SELECT thread_root_id FROM tasks WHERE id = ?")
        .bind(task_id)
        .fetch_one(&mut c)
        .await
        .unwrap()
        .try_get("thread_root_id")
        .unwrap()
}

async fn message_thread_root(path: &Path, message_id: &str) -> Option<String> {
    let mut c = conn(path).await;
    sqlx::query("SELECT thread_root_id FROM messages WHERE id = ?")
        .bind(message_id)
        .fetch_one(&mut c)
        .await
        .unwrap()
        .try_get("thread_root_id")
        .unwrap()
}

async fn stream_head_seq(path: &Path, thread_root: Option<&str>) -> Option<i64> {
    let mut c = conn(path).await;
    let row = match thread_root {
        Some(root) => sqlx::query(
            "SELECT latest_seq FROM conversation_stream_heads \
                 WHERE conversation_id = ? AND thread_root_id = ?",
        )
        .bind(CONV)
        .bind(root)
        .fetch_optional(&mut c)
        .await
        .unwrap(),
        None => sqlx::query(
            "SELECT latest_seq FROM conversation_stream_heads \
                 WHERE conversation_id = ? AND thread_root_id IS NULL",
        )
        .bind(CONV)
        .fetch_optional(&mut c)
        .await
        .unwrap(),
    };
    row.map(|r| r.try_get("latest_seq").unwrap())
}

fn create_plan(source: Option<&str>, claim: bool) -> TaskCreatePlan {
    TaskCreatePlan {
        thread_root_id: None,
        title: TaskTitle::parse("Task title").unwrap(),
        content: TaskContent::parse("initial body").unwrap(),
        claim_by: claim.then(|| AgentId::parse(AGENT).unwrap()),
        source_message_id: source.map(|s| SourceMessageId::parse(s).unwrap()),
        event_actor: TaskSystemActor::Agent {
            id: AgentId::parse(AGENT).unwrap(),
            names: AgentEventNames::new("shannon", "Shannon"),
        },
        event_assignee: None,
        event_placement: CreatePlacement::Filed,
    }
}

#[tokio::test]
async fn first_thread_reply_eagerly_adopts_source_task_and_routes_subsequent_events_into_thread() {
    let (_dir, path) = open_db().await;
    seed_message(&path, "msg-root", 1, "user", None).await;

    // 1. Agent creates and claims task anchored to main-line msg-root (no thread yet).
    let creator = SqliteTaskCreateWrite::open(&path).await.unwrap();
    let created = creator
        .create_tasks(&TaskCreateBatch::new(
            ConversationId::parse(CONV).unwrap(),
            BoardKey::Workspace(WorkspaceId::parse(WS).unwrap()),
            TaskCreator::Agent(AgentId::parse(AGENT).unwrap()),
            vec![create_plan(Some("msg-root"), true)],
        ))
        .await
        .unwrap();
    let TaskCreateOutcome::Created(witnesses) = created else {
        panic!("expected Created");
    };
    let created_task = witnesses[0].mutation();
    assert_eq!(created_task.thread_root_id, None);
    assert_eq!(created_task.event_message.thread_root_id, None);
    let mainline_head_after_create = stream_head_seq(&path, None).await.unwrap();

    // 2. Human replies in thread rooted at msg-root.
    let store = MessagingStore::open(&path).await.unwrap();
    store
        .send_message(prepare_reply("msg-root", "continuing in thread"))
        .await
        .unwrap();

    // Task row is eagerly bound to msg-root in the same transaction.
    assert_eq!(
        task_thread_root(&path, created_task.task_id.as_str())
            .await
            .as_deref(),
        Some("msg-root")
    );

    // 3. Subsequent status, edit, and unclaim events ALL land in thread:msg-root.
    let status_writer = SqliteTaskStatusWrite::open(&path).await.unwrap();
    let status_out = status_writer
        .apply_agent_status(
            &created_task.task_id,
            &AgentId::parse(AGENT).unwrap(),
            &AgentEventNames::new("shannon", "Shannon"),
            TaskStatus::InReview,
        )
        .await
        .unwrap();
    let AgentStatusWriteOutcome::Applied(status_witness) = status_out else {
        panic!("expected Applied status");
    };
    assert_eq!(
        status_witness.thread_root_id.as_ref().map(|t| t.as_str()),
        Some("msg-root")
    );
    assert_eq!(
        message_thread_root(&path, status_witness.event_message.id.as_str())
            .await
            .as_deref(),
        Some("msg-root")
    );

    let edit_writer = SqliteTaskEditWrite::open(&path).await.unwrap();
    let edit_out = edit_writer
        .apply_edit(
            &created_task.task_id,
            &TaskEditor::Agent(AgentId::parse(AGENT).unwrap()),
            Some(&AgentEventNames::new("shannon", "Shannon")),
            None,
            Some(TaskContent::parse("updated summary").unwrap()),
        )
        .await
        .unwrap();
    let TaskEditWriteOutcome::Applied(edit_success) = edit_out else {
        panic!("expected Applied edit");
    };
    let edit_witness = edit_success.witness.expect("expected edit witness");
    assert_eq!(
        edit_witness.thread_root_id.as_ref().map(|t| t.as_str()),
        Some("msg-root")
    );
    assert_eq!(
        message_thread_root(&path, edit_witness.event_message.id.as_str())
            .await
            .as_deref(),
        Some("msg-root")
    );

    let claim_writer = SqliteTaskClaimWrite::open(&path).await.unwrap();
    let unclaim_out = claim_writer
        .agent_unclaim(&created_task.task_id, &AgentId::parse(AGENT).unwrap())
        .await
        .unwrap();
    let UnclaimOutcome::Unclaimed(unclaim_witness) = unclaim_out else {
        panic!("expected Unclaimed");
    };
    assert_eq!(
        unclaim_witness.thread_root_id.as_ref().map(|t| t.as_str()),
        Some("msg-root")
    );
    assert_eq!(
        message_thread_root(&path, unclaim_witness.event_message.id.as_str())
            .await
            .as_deref(),
        Some("msg-root")
    );

    // Mainline stream head did NOT advance for any of the in-thread task events,
    // while thread:msg-root head advanced to the latest event seq.
    assert_eq!(
        stream_head_seq(&path, None).await.unwrap(),
        mainline_head_after_create
    );
    assert_eq!(
        stream_head_seq(&path, Some("msg-root")).await.unwrap(),
        unclaim_witness.event_message.seq
    );
}

#[tokio::test]
async fn pre_existing_mainline_task_lazily_adopts_source_thread_on_next_mutation() {
    let (_dir, path) = open_db().await;
    seed_message(&path, "msg-legacy", 1, "user", None).await;
    seed_message(&path, "msg-reply", 2, "user", Some("msg-legacy")).await;

    // Seed a legacy task row created before eager adoption existed: thread_root_id IS NULL.
    let mut c = conn(&path).await;
    sqlx::query(
        "INSERT INTO tasks
            (id, workspace_id, task_number, conversation_id, thread_root_id, title, status,
             assignee_agent_id, creator_kind, creator_agent_id, source_message_id, created_at, board_key)
         VALUES ('task-legacy', 'ws-1', 1, 'conv-1', NULL, 'Legacy', 'in_progress',
                 'agent-1', 'agent', 'agent-1', 'msg-legacy', 1, 'ws:ws-1')",
    )
    .execute(&mut c)
    .await
    .unwrap();
    c.close().await.unwrap();

    let status_writer = SqliteTaskStatusWrite::open(&path).await.unwrap();
    let out = status_writer
        .apply_agent_status(
            &TaskId::parse("task-legacy").unwrap(),
            &AgentId::parse(AGENT).unwrap(),
            &AgentEventNames::new("shannon", "Shannon"),
            TaskStatus::InReview,
        )
        .await
        .unwrap();
    let AgentStatusWriteOutcome::Applied(witness) = out else {
        panic!("expected Applied");
    };
    assert_eq!(
        witness.thread_root_id.as_ref().map(|t| t.as_str()),
        Some("msg-legacy")
    );
    assert_eq!(
        task_thread_root(&path, "task-legacy").await.as_deref(),
        Some("msg-legacy")
    );
    assert_eq!(
        message_thread_root(&path, witness.event_message.id.as_str())
            .await
            .as_deref(),
        Some("msg-legacy")
    );
}

#[tokio::test]
async fn creating_task_for_source_that_already_has_replies_adopts_thread_immediately() {
    let (_dir, path) = open_db().await;
    seed_message(&path, "msg-threaded", 1, "user", None).await;
    seed_message(&path, "msg-reply-1", 2, "user", Some("msg-threaded")).await;

    let creator = SqliteTaskCreateWrite::open(&path).await.unwrap();
    let created = creator
        .create_tasks(&TaskCreateBatch::new(
            ConversationId::parse(CONV).unwrap(),
            BoardKey::Workspace(WorkspaceId::parse(WS).unwrap()),
            TaskCreator::Agent(AgentId::parse(AGENT).unwrap()),
            vec![create_plan(Some("msg-threaded"), false)],
        ))
        .await
        .unwrap();
    let TaskCreateOutcome::Created(witnesses) = created else {
        panic!("expected Created");
    };
    let mutation = witnesses[0].mutation();
    assert_eq!(
        mutation.thread_root_id.as_ref().map(|t| t.as_str()),
        Some("msg-threaded")
    );
    assert_eq!(
        mutation
            .event_message
            .thread_root_id
            .as_ref()
            .map(|t| t.as_str()),
        Some("msg-threaded")
    );
    assert_eq!(
        task_thread_root(&path, mutation.task_id.as_str())
            .await
            .as_deref(),
        Some("msg-threaded")
    );
}

#[tokio::test]
async fn negative_boundaries_unrelated_reply_unlinked_task_and_system_only_thread_do_not_adopt() {
    let (_dir, path) = open_db().await;
    seed_message(&path, "msg-a", 1, "user", None).await;
    seed_message(&path, "msg-b", 2, "user", None).await;
    seed_message(&path, "msg-c", 3, "user", None).await;
    // System-only row under msg-a must NOT count as a real reply thread.
    seed_message(&path, "msg-sys", 4, "system", Some("msg-a")).await;

    let mut c = conn(&path).await;
    sqlx::query(
        "INSERT INTO tasks
            (id, workspace_id, task_number, conversation_id, thread_root_id, title, status,
             assignee_agent_id, creator_kind, creator_agent_id, source_message_id, created_at, board_key)
         VALUES
            ('task-a', 'ws-1', 1, 'conv-1', NULL, 'Task A', 'in_progress',
             'agent-1', 'agent', 'agent-1', 'msg-a', 1, 'ws:ws-1'),
            ('task-unlinked', 'ws-1', 2, 'conv-1', NULL, 'Task Unlinked', 'in_progress',
             'agent-1', 'agent', 'agent-1', NULL, 1, 'ws:ws-1'),
            ('task-explicit', 'ws-1', 3, 'conv-1', 'msg-b', 'Task Explicit', 'in_progress',
             'agent-1', 'agent', 'agent-1', 'msg-c', 1, 'ws:ws-1')",
    )
    .execute(&mut c)
    .await
    .unwrap();
    c.close().await.unwrap();

    // Replying to msg-b must NOT move task-a or task-unlinked.
    let store = MessagingStore::open(&path).await.unwrap();
    store
        .send_message(prepare_reply("msg-b", "unrelated thread"))
        .await
        .unwrap();

    assert_eq!(task_thread_root(&path, "task-a").await, None);
    assert_eq!(task_thread_root(&path, "task-unlinked").await, None);
    assert_eq!(
        task_thread_root(&path, "task-explicit").await.as_deref(),
        Some("msg-b")
    );

    // Mutating task-a still stays on main line because msg-a only had a system row.
    let status_writer = SqliteTaskStatusWrite::open(&path).await.unwrap();
    let out = status_writer
        .apply_agent_status(
            &TaskId::parse("task-a").unwrap(),
            &AgentId::parse(AGENT).unwrap(),
            &AgentEventNames::new("shannon", "Shannon"),
            TaskStatus::InReview,
        )
        .await
        .unwrap();
    let AgentStatusWriteOutcome::Applied(witness) = out else {
        panic!("expected Applied");
    };
    assert_eq!(witness.thread_root_id, None);
    assert_eq!(task_thread_root(&path, "task-a").await, None);

    // Explicit thread binding on task-explicit is preserved even if msg-c later gets a reply.
    store
        .send_message(prepare_reply("msg-c", "reply on c"))
        .await
        .unwrap();
    assert_eq!(
        task_thread_root(&path, "task-explicit").await.as_deref(),
        Some("msg-b")
    );
    let _ = ThreadRootId::parse("msg-b").unwrap();
}

#[tokio::test]
async fn task_stream_target_formats_workspace_and_dm_and_tracks_empty_thread_replies() {
    let (_dir, path) = open_db().await;
    let mut c = conn(&path).await;
    // Give the workspace channel a slash + space name to verify percent-encoding parity.
    sqlx::query("UPDATE workspaces SET name = 'silverhand' WHERE id = 'ws-1'")
        .execute(&mut c)
        .await
        .unwrap();
    sqlx::query("UPDATE conversations SET title = 'UI/UX 优化' WHERE id = 'conv-1'")
        .execute(&mut c)
        .await
        .unwrap();
    // Seed a DirectPair between user-1 (shiki) and agent-1 (shannon).
    sqlx::query(
        "INSERT INTO conversations
            (id, placement_kind, title, visibility, roster_policy,
             endpoint_a_kind, endpoint_a_id, endpoint_b_kind, endpoint_b_id,
             created_at, updated_at)
         VALUES
            ('conv-dm', 'direct_pair', 'DM', 'private', 'fixed',
             'agent', 'agent-1', 'human', 'user-1', 1, 1)",
    )
    .execute(&mut c)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO messages
            (id, conversation_id, from_kind, from_user_id, content, seq, created_at, thread_root_id)
         VALUES
            ('msg-dm-root', 'conv-dm', 'user', 'user-1', 'dm prompt', 1, 1, NULL)",
    )
    .execute(&mut c)
    .await
    .unwrap();
    c.close().await.unwrap();

    // Workspace main-line message + a system-only thread row under it (0 real replies).
    seed_message(&path, "msg-ws-root", 1, "user", None).await;
    seed_message(&path, "msg-ws-sys", 2, "system", Some("msg-ws-root")).await;

    let mut store = MessagingStore::open(&path).await.unwrap();
    let ws_conv = ConversationId::parse(CONV).unwrap();
    let dm_conv = ConversationId::parse("conv-dm").unwrap();
    let agent = AgentId::parse(AGENT).unwrap();
    let ws_root = TaskThreadRootId::parse("msg-ws-root").unwrap();
    let dm_root = TaskThreadRootId::parse("msg-dm-root").unwrap();

    // 1. Workspace main line -> encoded #workspace/channel, thread_has_replies = None.
    assert_eq!(
        store
            .task_stream_target(&ws_conv, None, &agent)
            .await
            .unwrap(),
        TaskStreamTarget {
            target: "#silverhand/UI%2FUX%20优化".to_owned(),
            thread_has_replies: None,
        }
    );

    // 2. Workspace thread with ONLY a system event -> thread_has_replies = Some(false).
    assert_eq!(
        store
            .task_stream_target(&ws_conv, Some(&ws_root), &agent)
            .await
            .unwrap(),
        TaskStreamTarget {
            target: "#silverhand/UI%2FUX%20优化/thread:msg-ws-root".to_owned(),
            thread_has_replies: Some(false),
        }
    );

    // 3. Once a real user/agent reply lands in the thread -> thread_has_replies = Some(true).
    seed_message(&path, "msg-ws-reply", 3, "user", Some("msg-ws-root")).await;
    assert_eq!(
        store
            .task_stream_target(&ws_conv, Some(&ws_root), &agent)
            .await
            .unwrap(),
        TaskStreamTarget {
            target: "#silverhand/UI%2FUX%20优化/thread:msg-ws-root".to_owned(),
            thread_has_replies: Some(true),
        }
    );

    // 4. Direct pair main line and unopened thread -> viewer-relative dm:@shiki.
    assert_eq!(
        store
            .task_stream_target(&dm_conv, None, &agent)
            .await
            .unwrap(),
        TaskStreamTarget {
            target: "dm:@shiki".to_owned(),
            thread_has_replies: None,
        }
    );
    assert_eq!(
        store
            .task_stream_target(&dm_conv, Some(&dm_root), &agent)
            .await
            .unwrap(),
        TaskStreamTarget {
            target: "dm:@shiki/thread:msg-dm-root".to_owned(),
            thread_has_replies: Some(false),
        }
    );

    // 5. After an agent reply lands in the DM thread -> thread_has_replies = Some(true).
    let mut c = conn(&path).await;
    sqlx::query(
        "INSERT INTO messages
            (id, conversation_id, from_kind, from_agent_id, content, seq, created_at, thread_root_id)
         VALUES
            ('msg-dm-reply', 'conv-dm', 'agent', 'agent-1', 'done in thread', 2, 2, 'msg-dm-root')",
    )
    .execute(&mut c)
    .await
    .unwrap();
    c.close().await.unwrap();
    assert_eq!(
        store
            .task_stream_target(&dm_conv, Some(&dm_root), &agent)
            .await
            .unwrap(),
        TaskStreamTarget {
            target: "dm:@shiki/thread:msg-dm-root".to_owned(),
            thread_has_replies: Some(true),
        }
    );
}
