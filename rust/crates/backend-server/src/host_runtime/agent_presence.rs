//! Authenticated cold face for `GET /api/agents/{id}/presence`: whether this
//! agent currently has at least one live running runtime slot (`starting` or
//! `active`). Presence is public: any signed-in human reads it for an active
//! agent ([`agent_read_tier`]). An absent row, and a pending or failed one, are
//! one `404 {"error":"agent not found"}`; presence never widens the stage.
//!
//! The resolved row is bound to the requested id before the tier is decided: a
//! bundle decoded for another agent is a resolver defect and takes the lane's
//! safe `500`.
//!
//! Like availability and detail, the human principal is proof the authenticating
//! perimeter ran; its ABSENCE is a composition fault, not a product request, so
//! it takes a fail-closed `500` reading nothing.

use axum::{
    Json, Router,
    extract::{Extension, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
};
use serde::Serialize;
use silverhand_backend_core::{
    foundation::identity::{AgentId, UserId},
    host_runtime::agent_presence_read::{AgentPresenceFacts, AgentPresenceReadModel},
    identity_access::capability::{agent_view::VisibleStages, read_tier::agent_read_tier},
};

use crate::foundation::error;

/// The product route template, in axum's `{id}` capture syntax.
pub const AGENT_PRESENCE_PATH: &str = "/api/agents/{id}/presence";

/// The not-found refusal string, pinned to the TypeScript handler
/// (`c.json({ error: 'agent not found' }, 404)`).
const AGENT_NOT_FOUND: &str = "agent not found";

/// The unmapped-error body: a `500` with a bare `text/plain`
/// `Internal Server Error`, never a JSON envelope.
const INTERNAL_ERROR_BODY: &str = "Internal Server Error";

#[derive(Clone)]
struct PresenceState<R> {
    cold_read: R,
}

pub fn router<R>(cold_read: R) -> Router
where
    R: AgentPresenceReadModel + Clone + Send + Sync + 'static,
{
    Router::new()
        .route(AGENT_PRESENCE_PATH, get(agent_presence::<R>))
        .with_state(PresenceState { cold_read })
}

async fn agent_presence<R>(
    Path(agent_id): Path<String>,
    viewer: Option<Extension<UserId>>,
    State(state): State<PresenceState<R>>,
) -> Response
where
    R: AgentPresenceReadModel,
{
    let Some(Extension(viewer)) = viewer else {
        tracing::error!("agent-presence route reached without its human principal fact");
        return internal_error();
    };

    let Ok(agent) = AgentId::parse(agent_id) else {
        return not_found();
    };

    let presence = match state.cold_read.read_agent_presence(&agent).await {
        Ok(presence) => presence,
        Err(cause) => {
            tracing::error!(
                error_chain =
                    crate::foundation::safe_log_field::safe_display(&(error::describe(&cause))),
                "agent-presence read failed"
            );
            return internal_error();
        }
    };

    if let Some(presence) = presence.as_ref()
        && presence.source() != &agent
    {
        tracing::error!(
            requested = agent.as_str(),
            resolved = presence.source().as_str(),
            "agent-presence resolved for the wrong agent"
        );
        return internal_error();
    }

    let readable = agent_read_tier(
        &viewer,
        &agent,
        presence.as_ref().map(AgentPresenceFacts::visibility),
        &VisibleStages::active_only(),
    )
    .is_some();
    let Some(presence) = presence.filter(|_| readable) else {
        return not_found();
    };

    Json(AgentPresenceResponse {
        running: presence.running(),
    })
    .into_response()
}

/// The wire body: `{ "running": boolean }`, field-for-field the TypeScript
/// `AgentPresenceDto`.
#[derive(Serialize)]
struct AgentPresenceResponse {
    running: bool,
}

#[derive(Serialize)]
struct ErrorBody {
    error: &'static str,
}

fn not_found() -> Response {
    (
        StatusCode::NOT_FOUND,
        Json(ErrorBody {
            error: AGENT_NOT_FOUND,
        }),
    )
        .into_response()
}

fn internal_error() -> Response {
    (StatusCode::INTERNAL_SERVER_ERROR, INTERNAL_ERROR_BODY).into_response()
}

#[cfg(test)]
mod tests {
    use std::{
        io,
        sync::{
            Arc,
            atomic::{AtomicUsize, Ordering::SeqCst},
        },
    };

    use axum::{
        body::{Body, to_bytes},
        http::{Request, StatusCode},
    };
    use serde_json::{Value, json};
    use silverhand_backend_core::{
        foundation::identity::{AgentId, UserId},
        foundation::persistence::PersistenceFailure,
        host_runtime::agent_presence_read::{AgentPresenceFacts, AgentPresenceReadModel},
        identity_access::agent_lifecycle::MaterializationStatus,
        identity_access::capability::agent_view::{AgentViewerArms, AgentVisibility},
    };
    use tower::ServiceExt;

    use super::router;

    fn user(id: &str) -> UserId {
        UserId::parse(id).expect("user id")
    }

    fn agent(id: &str) -> AgentId {
        AgentId::parse(id).expect("agent id")
    }

    enum Arm {
        Creator,
        DirectPair,
        Workspace,
        NobodyRelevant,
    }

    fn arms(arm: Arm) -> (UserId, Vec<UserId>, Vec<UserId>) {
        match arm {
            Arm::Creator => (user("viewer-1"), vec![], vec![]),
            Arm::DirectPair => (user("creator-user"), vec![user("viewer-1")], vec![]),
            Arm::Workspace => (user("creator-user"), vec![], vec![user("viewer-1")]),
            Arm::NobodyRelevant => (
                user("someone-else"),
                vec![user("pair-peer")],
                vec![user("member")],
            ),
        }
    }

    fn facts_with(
        source: &str,
        arm: Arm,
        status: MaterializationStatus,
        running: bool,
    ) -> AgentPresenceFacts {
        let (creator, direct_pair, workspace) = arms(arm);
        AgentPresenceFacts::from_source(
            agent(source),
            AgentVisibility {
                viewers: AgentViewerArms::new(Some(creator), direct_pair, workspace),
                materialization_status: status,
            },
            running,
        )
    }

    fn admitting() -> AgentPresenceFacts {
        facts_with("a1", Arm::Creator, MaterializationStatus::Active, true)
    }

    #[derive(Clone)]
    enum ViewOutcome {
        Present(Box<AgentPresenceFacts>),
        Absent,
        Fails,
    }

    fn present(facts: AgentPresenceFacts) -> ViewOutcome {
        ViewOutcome::Present(Box::new(facts))
    }

    #[derive(Clone)]
    struct FakePresence {
        view: ViewOutcome,
        calls: Arc<AtomicUsize>,
    }

    impl AgentPresenceReadModel for FakePresence {
        async fn read_agent_presence(
            &self,
            _agent: &AgentId,
        ) -> Result<Option<AgentPresenceFacts>, PersistenceFailure> {
            self.calls.fetch_add(1, SeqCst);
            match &self.view {
                ViewOutcome::Present(facts) => Ok(Some(facts.as_ref().clone())),
                ViewOutcome::Absent => Ok(None),
                ViewOutcome::Fails => Err(PersistenceFailure::from_source(io::Error::other(
                    "presence gone",
                ))),
            }
        }
    }

    struct Reply {
        status: StatusCode,
        content_type: Option<String>,
        body: String,
        calls: usize,
    }

    async fn get(view: ViewOutcome, with_principal: bool) -> Reply {
        get_for(view, "a1", with_principal).await
    }

    async fn get_for(view: ViewOutcome, path_id: &str, with_principal: bool) -> Reply {
        let calls = Arc::new(AtomicUsize::new(0));
        let reads = FakePresence {
            view,
            calls: calls.clone(),
        };
        let uri = format!("/api/agents/{path_id}/presence");
        let mut request = Request::get(&uri);
        if with_principal {
            request = request.extension(user("viewer-1"));
        }
        let response = router(reads)
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let content_type = response
            .headers()
            .get("content-type")
            .map(|value| value.to_str().unwrap().to_owned());
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        Reply {
            status,
            content_type,
            body: String::from_utf8(body.to_vec()).unwrap(),
            calls: calls.load(SeqCst),
        }
    }

    fn parsed(body: &str) -> Value {
        serde_json::from_str::<Value>(body).unwrap()
    }

    #[tokio::test]
    async fn an_admitted_caller_gets_running_true() {
        let reply = get(present(admitting()), true).await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.content_type.as_deref(), Some("application/json"));
        assert_eq!(parsed(&reply.body), json!({ "running": true }));
        assert_eq!(reply.calls, 1);
    }

    #[tokio::test]
    async fn each_visibility_arm_admits_the_viewer_on_its_own() {
        for arm in [Arm::Creator, Arm::DirectPair, Arm::Workspace] {
            let reply = get(
                present(facts_with("a1", arm, MaterializationStatus::Active, true)),
                true,
            )
            .await;
            assert_eq!(reply.status, StatusCode::OK);
        }
    }

    #[tokio::test]
    async fn an_idle_agent_projects_running_false() {
        let reply = get(
            present(facts_with(
                "a1",
                Arm::Creator,
                MaterializationStatus::Active,
                false,
            )),
            true,
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(parsed(&reply.body), json!({ "running": false }));
    }

    #[tokio::test]
    async fn presence_is_public_for_an_active_agent() {
        let reply = get(
            present(facts_with(
                "a1",
                Arm::NobodyRelevant,
                MaterializationStatus::Active,
                false,
            )),
            true,
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(parsed(&reply.body), json!({ "running": false }));
    }

    #[tokio::test]
    async fn a_hidden_stage_is_a_404_to_a_viewer_in_no_arm() {
        let reply = get(
            present(facts_with(
                "a1",
                Arm::NobodyRelevant,
                MaterializationStatus::Failed,
                true,
            )),
            true,
        )
        .await;
        assert_eq!(reply.status, StatusCode::NOT_FOUND);
        assert_eq!(reply.content_type.as_deref(), Some("application/json"));
        assert_eq!(parsed(&reply.body), json!({ "error": "agent not found" }));
    }

    #[tokio::test]
    async fn an_absent_agent_is_the_same_404() {
        let reply = get(ViewOutcome::Absent, true).await;
        assert_eq!(reply.status, StatusCode::NOT_FOUND);
        assert_eq!(parsed(&reply.body), json!({ "error": "agent not found" }));
        assert_eq!(reply.calls, 1);
    }

    #[tokio::test]
    async fn a_hidden_stage_is_the_same_404_under_the_active_only_view() {
        for status in [
            MaterializationStatus::PendingMaterialization,
            MaterializationStatus::Failed,
        ] {
            let reply = get(present(facts_with("a1", Arm::Creator, status, true)), true).await;
            assert_eq!(reply.status, StatusCode::NOT_FOUND);
            assert_eq!(parsed(&reply.body), json!({ "error": "agent not found" }));
        }
    }

    #[tokio::test]
    async fn a_missing_principal_is_a_safe_500_that_never_reads() {
        let reply = get(present(admitting()), false).await;
        assert_eq!(reply.status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(reply.body, "Internal Server Error");
        assert_eq!(reply.calls, 0);
    }

    #[tokio::test]
    async fn a_presence_read_failure_is_a_safe_500_that_leaks_no_cause() {
        let reply = get(ViewOutcome::Fails, true).await;
        assert_eq!(reply.status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(reply.body, "Internal Server Error");
    }

    #[tokio::test]
    async fn a_bundle_resolved_for_another_agent_is_a_safe_500() {
        let spliced = facts_with("a2", Arm::Creator, MaterializationStatus::Active, true);
        let reply = get_for(present(spliced), "a1", true).await;
        assert_eq!(reply.status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(reply.body, "Internal Server Error");
    }
}
