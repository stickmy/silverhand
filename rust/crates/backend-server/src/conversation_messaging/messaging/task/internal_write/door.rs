//! The agent task-write DOOR shared by every by-ref face: which task a ref names
//! and whether the acting agent may reach it, plus the typed refusal envelope.
//!
//! Order (parity with the TS faces): by-id → conversation frame refused as
//! `task_not_found` (§4.5), actor exists, by-id capability; by-number → source
//! frame board, actor exists, [`resolve_write_board_with_source_board`], workspace
//! capabilities in order, number → id. The write UoW re-proves participation under
//! its own lock; the door only settles the target.

use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use silverhand_backend_core::conversation_messaging::messaging::task::{
    AgentExistenceReader, TaskByIdCapability, TaskId, TaskNumber, TaskNumberResolver,
    TaskStreamTarget, TaskWriteCapability, TaskWriteDoorReads, ThreadRootId,
    format_fallback_task_target,
};
use silverhand_backend_core::foundation::identity::{AgentId, ConversationId};

use super::selector::{
    BoardResolveRefusal, ResolvedBoard, WorkspaceSelector, resolve_write_board_with_source_board,
};
use crate::conversation_messaging::messaging::task::TaskSourcePlacementSnapshot;
use crate::foundation::http_error::plain_500 as safe_500;
use crate::foundation::wire_patch::empty_selector_as_none;

/// A single task ref: exactly one of a global id or a per-board number.
pub(crate) enum TaskRef {
    ById(TaskId),
    ByNumber {
        task_number: i64,
        selector: WorkspaceSelector,
    },
}

impl TaskRef {
    /// Exactly one of `task_number` / `task_id`; the selectors are mutually
    /// exclusive and barred on a by-id ref. Every refusal is the minimal `422`.
    pub(crate) fn from_wire(
        task_number: Option<i64>,
        task_id: Option<String>,
        workspace_id: Option<String>,
        workspace_name: Option<String>,
    ) -> Result<Self, ()> {
        let workspace_id = empty_selector_as_none(workspace_id);
        let workspace_name = empty_selector_as_none(workspace_name);
        match (task_number, task_id) {
            (Some(_), Some(_)) | (None, None) => Err(()),
            (Some(task_number), None) => {
                if workspace_id.is_some() && workspace_name.is_some() {
                    return Err(());
                }
                Ok(Self::ByNumber {
                    task_number: TaskNumber::new(task_number).map_err(|_| ())?.get(),
                    selector: WorkspaceSelector {
                        workspace_id,
                        workspace_name,
                    },
                })
            }
            (None, Some(raw_id)) => {
                if workspace_id.is_some() || workspace_name.is_some() {
                    return Err(());
                }
                Ok(Self::ById(TaskId::parse(raw_id).map_err(|_| ())?))
            }
        }
    }
}

/// The capabilities a face requires: on a workspace board, each token in order
/// (the first missing one is reported); on the by-id arm, the combined check.
#[derive(Clone, Copy)]
pub(crate) struct RequiredCapability {
    workspace: &'static [TaskWriteCapability],
    by_id: TaskByIdCapability,
}

impl RequiredCapability {
    pub(crate) const WRITE: Self = Self {
        workspace: &[TaskWriteCapability::Write],
        by_id: TaskByIdCapability::Write,
    };
    /// Edit returns the full definition, so it needs `read_tasks` too.
    pub(crate) const WRITE_AND_READ: Self = Self {
        workspace: &[TaskWriteCapability::Write, TaskWriteCapability::Read],
        by_id: TaskByIdCapability::WriteAndRead,
    };
}

/// Why the door refused, before any write.
pub(crate) enum DoorRefusal {
    TaskNotFound,
    AgentNotFound,
    ConversationNotFound,
    Board(BoardResolveRefusal),
    CapabilityDenied(&'static str),
    /// A store read failed — the caller answers the safe `500`.
    Internal,
}

impl DoorRefusal {
    /// The failure fields for the `{success:false, code, reason, ...}` envelope;
    /// `None` for [`DoorRefusal::Internal`].
    pub(crate) fn failure(&self) -> Option<(&str, String, Value)> {
        Some(match self {
            Self::TaskNotFound => ("task_not_found", "task not found".to_owned(), json!({})),
            Self::AgentNotFound => ("agent_not_found", "agent not found".to_owned(), json!({})),
            Self::ConversationNotFound => (
                "conversation_not_found",
                "conversation not found".to_owned(),
                json!({}),
            ),
            Self::Board(refusal) => (
                refusal.code(),
                refusal.reason().to_owned(),
                refusal.candidates().map_or_else(
                    || json!({}),
                    |candidates| {
                        json!({
                            "workspace_candidates":
                                candidates.iter().map(|w| w.as_str()).collect::<Vec<_>>(),
                        })
                    },
                ),
            ),
            Self::CapabilityDenied(capability) => (
                "capability_denied",
                format!("agent lacks the {capability} capability in the target workspace"),
                json!({ "capability": capability }),
            ),
            Self::Internal => return None,
        })
    }
}

impl IntoResponse for DoorRefusal {
    fn into_response(self) -> Response {
        match self.failure() {
            Some((code, reason, extra)) => mutation_failure(code, &reason, extra),
            None => safe_500(),
        }
    }
}

/// The task a single-ref face targets, with the source frame snapshot the
/// aftermath needs (set only on the by-number arm off a conversation frame).
pub(crate) struct Located {
    pub(crate) task_id: TaskId,
    pub(crate) source_snapshot: Option<TaskSourcePlacementSnapshot>,
}

pub(crate) async fn locate<D, N>(
    door: &D,
    numbers: &N,
    actor: &AgentId,
    source: Option<&ConversationId>,
    task: TaskRef,
    required: RequiredCapability,
) -> Result<Located, DoorRefusal>
where
    D: TaskWriteDoorReads + AgentExistenceReader + Clone,
    N: TaskNumberResolver,
{
    match task {
        TaskRef::ById(id) => {
            admit_by_id(door, actor, source, &id, required).await?;
            Ok(Located {
                task_id: id,
                source_snapshot: None,
            })
        }
        TaskRef::ByNumber {
            task_number,
            selector,
        } => {
            let board = number_board(door, actor, source, &selector, required).await?;
            match numbers
                .resolve_id_by_number(&board.board_key, task_number)
                .await
            {
                Ok(Some(task_id)) => Ok(Located {
                    task_id,
                    source_snapshot: board.source_snapshot,
                }),
                Ok(None) => Err(DoorRefusal::TaskNotFound),
                Err(_) => Err(DoorRefusal::Internal),
            }
        }
    }
}

/// The by-id gate: no by-id surface off a conversation frame (§4.5), then actor
/// existence, then the combined by-id capability.
pub(crate) async fn admit_by_id<D>(
    door: &D,
    actor: &AgentId,
    source: Option<&ConversationId>,
    id: &TaskId,
    required: RequiredCapability,
) -> Result<(), DoorRefusal>
where
    D: TaskWriteDoorReads + AgentExistenceReader + Clone,
{
    if source.is_some() {
        return Err(DoorRefusal::TaskNotFound);
    }
    ensure_agent(door, actor).await?;
    let mut door = door.clone();
    match door.may_mutate_task_by_id(id, actor, required.by_id).await {
        Ok(true) => Ok(()),
        Ok(false) => Err(DoorRefusal::TaskNotFound),
        Err(_) => Err(DoorRefusal::Internal),
    }
}

/// The board a by-number ref counts on, gated for the acting agent.
pub(crate) struct NumberBoard {
    pub(crate) board_key: String,
    pub(crate) source_snapshot: Option<TaskSourcePlacementSnapshot>,
}

pub(crate) async fn number_board<D>(
    door: &D,
    actor: &AgentId,
    source: Option<&ConversationId>,
    selector: &WorkspaceSelector,
    required: RequiredCapability,
) -> Result<NumberBoard, DoorRefusal>
where
    D: TaskWriteDoorReads + AgentExistenceReader + Clone,
{
    let mut door = door.clone();
    let (source_board, source_snapshot) = match source {
        Some(source) => match door.conversation_board(source).await {
            Ok(Some(board)) => {
                let snapshot = TaskSourcePlacementSnapshot::new(source.clone(), Some(&board));
                (Some(board), Some(snapshot))
            }
            Ok(None) => return Err(DoorRefusal::ConversationNotFound),
            Err(_) => return Err(DoorRefusal::Internal),
        },
        None => (None, None),
    };
    ensure_agent(&door, actor).await?;
    let resolved = match resolve_write_board_with_source_board(
        &mut door,
        actor,
        source,
        source_board.as_ref(),
        selector,
    )
    .await
    {
        Ok(Ok(resolved)) => resolved,
        Ok(Err(refusal)) => return Err(DoorRefusal::Board(refusal)),
        Err(_) => return Err(DoorRefusal::Internal),
    };
    let board_key = match resolved {
        ResolvedBoard::Workspace {
            board_key,
            workspace,
        } => {
            for capability in required.workspace {
                match door.has_capability(*capability, &workspace, actor).await {
                    Ok(true) => {}
                    Ok(false) => {
                        return Err(DoorRefusal::CapabilityDenied(capability_name(*capability)));
                    }
                    Err(_) => return Err(DoorRefusal::Internal),
                }
            }
            board_key
        }
        // A direct-pair board has no capability axis; participation is its gate.
        ResolvedBoard::DirectPair { board_key } => board_key,
    };
    Ok(NumberBoard {
        board_key,
        source_snapshot,
    })
}

async fn ensure_agent<D: AgentExistenceReader>(
    door: &D,
    actor: &AgentId,
) -> Result<(), DoorRefusal> {
    match door.agent_exists(actor).await {
        Ok(true) => Ok(()),
        Ok(false) => Err(DoorRefusal::AgentNotFound),
        Err(_) => Err(DoorRefusal::Internal),
    }
}

fn capability_name(capability: TaskWriteCapability) -> &'static str {
    match capability {
        TaskWriteCapability::Create => "create_tasks",
        TaskWriteCapability::Write => "write_tasks",
        TaskWriteCapability::Read => "read_tasks",
    }
}

/// `{ success: true }`.
pub(crate) fn success() -> Response {
    (StatusCode::OK, Json(json!({ "success": true }))).into_response()
}

/// Best-effort resolution of a task's canonical `--target` address (plus whether
/// a thread-bound task's thread already has at least one non-system reply) for
/// enriching agent CLI responses after a read/write has already succeeded.
///
/// Never fails a committed write or authorized read: if the lookup errors, falls
/// back to `#conv:<conversation_id>[/thread:<root>]` without a `hint`.
pub(crate) async fn resolve_agent_task_target<D>(
    door: &D,
    conversation: &ConversationId,
    thread_root: Option<&ThreadRootId>,
    actor: &AgentId,
) -> TaskStreamTarget
where
    D: TaskWriteDoorReads + Clone,
{
    let mut reader = door.clone();
    match reader
        .task_stream_target(conversation, thread_root, actor)
        .await
    {
        Ok(info) => info,
        Err(_) => TaskStreamTarget {
            target: format_fallback_task_target(conversation, thread_root),
            thread_has_replies: None,
        },
    }
}

/// Attach `target` (always) and `hint` (only when a thread-bound task's thread
/// currently has zero non-system replies) onto an agent task JSON object.
pub(crate) fn insert_target_fields(
    object: &mut serde_json::Map<String, Value>,
    info: &TaskStreamTarget,
) {
    object.insert("target".to_owned(), Value::String(info.target.clone()));
    if info.thread_has_replies == Some(false) {
        object.insert(
            "hint".to_owned(),
            Value::String(format!(
                "This thread has no replies yet and is not visible on the main line until a message is sent to {}.",
                info.target
            )),
        );
    }
}

/// `{ success: true, target, hint? }`.
pub(crate) fn success_with_target(info: &TaskStreamTarget) -> Response {
    let mut body = json!({ "success": true });
    if let Some(map) = body.as_object_mut() {
        insert_target_fields(map, info);
    }
    (StatusCode::OK, Json(body)).into_response()
}

#[cfg(test)]
mod target_tests {
    use super::*;
    use silverhand_backend_core::conversation_messaging::messaging::task::{
        BoardKey, WorkspaceMembership,
    };
    use silverhand_backend_core::foundation::identity::WorkspaceId;
    use silverhand_backend_core::foundation::persistence::PersistenceFailure;
    use silverhand_backend_core::identity_access::workspace_name::CanonicalWorkspaceName;

    #[derive(Clone)]
    struct StubDoor {
        result: Option<TaskStreamTarget>,
    }

    impl TaskWriteDoorReads for StubDoor {
        async fn may_mutate_task_by_id(
            &mut self,
            _: &TaskId,
            _: &AgentId,
            _: TaskByIdCapability,
        ) -> Result<bool, PersistenceFailure> {
            Ok(true)
        }
        async fn workspaces_named(
            &mut self,
            _: &CanonicalWorkspaceName,
        ) -> Result<Vec<WorkspaceId>, PersistenceFailure> {
            Ok(vec![])
        }
        async fn conversation_board(
            &mut self,
            _: &ConversationId,
        ) -> Result<Option<BoardKey>, PersistenceFailure> {
            Ok(None)
        }
        async fn workspace_membership(
            &mut self,
            _: &WorkspaceId,
            _: &AgentId,
        ) -> Result<WorkspaceMembership, PersistenceFailure> {
            Ok(WorkspaceMembership::Member)
        }
        async fn has_capability(
            &mut self,
            _: TaskWriteCapability,
            _: &WorkspaceId,
            _: &AgentId,
        ) -> Result<bool, PersistenceFailure> {
            Ok(true)
        }
        async fn task_stream_target(
            &mut self,
            _: &ConversationId,
            _: Option<&ThreadRootId>,
            _: &AgentId,
        ) -> Result<TaskStreamTarget, PersistenceFailure> {
            self.result.clone().ok_or_else(|| {
                PersistenceFailure::from_source(std::io::Error::other("simulated db failure"))
            })
        }
    }

    #[tokio::test]
    async fn insert_target_fields_emits_hint_only_for_unopened_thread() {
        let mut mainline = serde_json::Map::new();
        insert_target_fields(
            &mut mainline,
            &TaskStreamTarget {
                target: "dm:@shiki".to_owned(),
                thread_has_replies: None,
            },
        );
        assert_eq!(mainline["target"], "dm:@shiki");
        assert!(!mainline.contains_key("hint"));

        let mut active_thread = serde_json::Map::new();
        insert_target_fields(
            &mut active_thread,
            &TaskStreamTarget {
                target: "dm:@shiki/thread:m1".to_owned(),
                thread_has_replies: Some(true),
            },
        );
        assert_eq!(active_thread["target"], "dm:@shiki/thread:m1");
        assert!(!active_thread.contains_key("hint"));

        let mut empty_thread = serde_json::Map::new();
        insert_target_fields(
            &mut empty_thread,
            &TaskStreamTarget {
                target: "dm:@shiki/thread:m1".to_owned(),
                thread_has_replies: Some(false),
            },
        );
        assert_eq!(empty_thread["target"], "dm:@shiki/thread:m1");
        assert!(
            empty_thread["hint"]
                .as_str()
                .unwrap()
                .contains("dm:@shiki/thread:m1")
        );
    }

    #[tokio::test]
    async fn resolve_agent_task_target_falls_back_cleanly_on_lookup_error() {
        let door = StubDoor { result: None };
        let conv = ConversationId::parse("conv-1").unwrap();
        let root = ThreadRootId::parse("msg-root").unwrap();
        let actor = AgentId::parse("agent-1").unwrap();

        let info = resolve_agent_task_target(&door, &conv, Some(&root), &actor).await;
        assert_eq!(info.target, "#conv:conv-1/thread:msg-root");
        assert_eq!(info.thread_has_replies, None);
    }
}

/// The `{ success: false, code, reason, ...extra }` envelope, always `200` so the
/// CLI reads the outcome from the body.
pub(crate) fn mutation_failure(code: &str, reason: &str, extra: Value) -> Response {
    let mut body = json!({ "success": false, "code": code, "reason": reason });
    if let (Some(map), Value::Object(extra)) = (body.as_object_mut(), extra) {
        map.extend(extra);
    }
    (StatusCode::OK, Json(body)).into_response()
}

pub(crate) fn agent_not_found() -> Response {
    DoorRefusal::AgentNotFound.into_response()
}

pub(crate) fn task_not_found() -> Response {
    DoorRefusal::TaskNotFound.into_response()
}

pub(crate) fn conversation_readonly() -> Response {
    mutation_failure(
        "conversation_readonly",
        "the conversation is read-only: a direct-pair endpoint is gone",
        json!({}),
    )
}

pub(crate) fn task_done() -> Response {
    mutation_failure("task_done", "task is already done", json!({}))
}

pub(crate) fn task_closed() -> Response {
    mutation_failure("task_closed", "task is closed", json!({}))
}
