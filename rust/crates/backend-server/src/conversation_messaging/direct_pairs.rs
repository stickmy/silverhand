//! Authenticated cold face for the viewer's complete Direct Messages list.

use axum::{
    Json, Router,
    extract::{Extension, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, put},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use silverhand_backend_core::{
    conversation_messaging::direct_pair_read::{
        DirectPairCounterpart, DirectPairList, DirectPairListItem, DirectPairReadModel,
        DirectPairVisibilityPort, DirectPairVisibilityRefusal,
    },
    conversation_messaging::messaging::{
        ActiveAuthor, PrincipalIdentity, PrincipalKind, post_commit::DirectLineInvalidation,
    },
    foundation::identity::{ConversationId, UserId},
};

use crate::{
    conversation_messaging::messaging::author_wire::principal_avatar_url, foundation::error,
};

pub const DIRECT_PAIRS_PATH: &str = "/api/direct-pairs";
pub const DIRECT_PAIR_VISIBILITY_PATH: &str = "/api/direct-pairs/{id}/visibility";

pub fn router<R>(read_model: R) -> Router
where
    R: DirectPairReadModel + Clone + Send + Sync + 'static,
{
    Router::new()
        .route(DIRECT_PAIRS_PATH, get(list::<R>))
        .with_state(read_model)
}

#[derive(Clone)]
struct VisibilityRouterState<W, I> {
    store: W,
    invalidation: I,
}

pub fn visibility_router<W, I>(store: W, invalidation: I) -> Router
where
    W: DirectPairVisibilityPort + Clone + Send + Sync + 'static,
    I: DirectLineInvalidation + Clone + Send + Sync + 'static,
{
    Router::new()
        .route(DIRECT_PAIR_VISIBILITY_PATH, put(set_visibility::<W, I>))
        .with_state(VisibilityRouterState {
            store,
            invalidation,
        })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SetDirectPairVisibilityBody {
    hidden: bool,
}

#[derive(Serialize)]
struct SetDirectPairVisibilityResponse {
    conversation_id: String,
    hidden: bool,
    unstarred: bool,
    unread_cleared: bool,
}

async fn set_visibility<W, I>(
    State(state): State<VisibilityRouterState<W, I>>,
    Path(conversation_id): Path<String>,
    principal: Option<Extension<UserId>>,
    Json(body): Json<SetDirectPairVisibilityBody>,
) -> Response
where
    W: DirectPairVisibilityPort,
    I: DirectLineInvalidation,
{
    let Some(Extension(viewer)) = principal else {
        tracing::error!("direct-pair visibility route reached without its human principal fact");
        return (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response();
    };
    let Ok(conversation) = ConversationId::parse(conversation_id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Direct conversation not found" })),
        )
            .into_response();
    };
    match state
        .store
        .set_direct_pair_hidden(&viewer, &conversation, body.hidden)
        .await
    {
        Ok(Ok(outcome)) => {
            if outcome.any_effect()
                && let Err(cause) = state
                    .invalidation
                    .direct_lines_changed(&viewer, &conversation)
                    .await
            {
                tracing::warn!(
                    error_chain = crate::foundation::safe_log_field::safe_display(&(error::describe(&cause))),
                    "direct-pair visibility invalidation failed"
                );
            }
            (
                StatusCode::OK,
                Json(SetDirectPairVisibilityResponse {
                    conversation_id: conversation.into_inner(),
                    hidden: outcome.hidden,
                    unstarred: outcome.unstarred,
                    unread_cleared: outcome.unread_cleared,
                }),
            )
                .into_response()
        }
        Ok(Err(DirectPairVisibilityRefusal::NotFound)) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Direct conversation not found" })),
        )
            .into_response(),
        Ok(Err(DirectPairVisibilityRefusal::Forbidden)) => (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": "Forbidden" })),
        )
            .into_response(),
        Err(cause) => {
            tracing::error!(
                error_chain =
                    crate::foundation::safe_log_field::safe_display(&(error::describe(&cause))),
                "direct-pair visibility write failed"
            );
            (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response()
        }
    }
}

async fn list<R>(
    axum::extract::State(read_model): axum::extract::State<R>,
    principal: Option<Extension<UserId>>,
) -> Response
where
    R: DirectPairReadModel,
{
    let Some(Extension(viewer)) = principal else {
        tracing::error!("direct-pairs route reached without its human principal fact");
        return (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response();
    };
    match read_model.list_direct_pairs(&viewer).await {
        Ok(fact) => Json(DirectPairListResponse::from(&fact)).into_response(),
        Err(cause) => {
            tracing::error!(
                error_chain =
                    crate::foundation::safe_log_field::safe_display(&(error::describe(&cause))),
                "direct-pairs cold read failed"
            );
            (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response()
        }
    }
}

#[derive(Serialize)]
struct DirectPairListResponse {
    direct_pairs: Vec<DirectPairListItemDto>,
}

impl From<&DirectPairList> for DirectPairListResponse {
    fn from(fact: &DirectPairList) -> Self {
        Self {
            direct_pairs: fact
                .items()
                .iter()
                .map(DirectPairListItemDto::from)
                .collect(),
        }
    }
}

#[derive(Serialize)]
struct DirectPairListItemDto {
    conversation_id: String,
    counterpart: DirectPairCounterpartDto,
    unread_count: i64,
    read_only: bool,
    created_at: i64,
    hidden: bool,
}

impl From<&DirectPairListItem> for DirectPairListItemDto {
    fn from(item: &DirectPairListItem) -> Self {
        Self {
            conversation_id: item.conversation().as_str().to_owned(),
            counterpart: DirectPairCounterpartDto::from(item.counterpart()),
            unread_count: item.unread_count().get(),
            read_only: item.is_read_only(),
            created_at: item.created_at_ms(),
            hidden: item.is_hidden(),
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum DirectPairCounterpartDto {
    Active {
        kind: &'static str,
        id: String,
        name: String,
        display_name: String,
        avatar_url: Option<String>,
        runtime: Option<&'static str>,
    },
    Deleted {
        kind: &'static str,
        id: String,
    },
}

impl From<&DirectPairCounterpart> for DirectPairCounterpartDto {
    fn from(counterpart: &DirectPairCounterpart) -> Self {
        match counterpart {
            DirectPairCounterpart::Active(ActiveAuthor::Agent(agent)) => Self::Active {
                kind: "agent",
                id: agent.id().as_str().to_owned(),
                name: agent.name().to_owned(),
                display_name: agent.display_name().to_owned(),
                avatar_url: principal_avatar_url(
                    PrincipalKind::Agent,
                    agent.id().as_str(),
                    agent.avatar(),
                ),
                runtime: Some(agent.runtime().as_str()),
            },
            DirectPairCounterpart::Active(ActiveAuthor::Human(human)) => Self::Active {
                kind: "human",
                id: human.id().as_str().to_owned(),
                name: human.name().to_owned(),
                display_name: human.display_name().to_owned(),
                avatar_url: principal_avatar_url(
                    PrincipalKind::Human,
                    human.id().as_str(),
                    human.avatar(),
                ),
                runtime: None,
            },
            DirectPairCounterpart::Deleted(identity) => Self::Deleted {
                kind: principal_kind(identity),
                id: identity.as_str().to_owned(),
            },
        }
    }
}

/// The one counterpart wire authority, shared by the DM list and every other
/// surface that embeds the same value object.
pub(crate) fn counterpart_dto_value(counterpart: &DirectPairCounterpart) -> Value {
    serde_json::to_value(DirectPairCounterpartDto::from(counterpart))
        .expect("the closed counterpart DTO is always serializable")
}

fn principal_kind(identity: &PrincipalIdentity) -> &'static str {
    match identity {
        PrincipalIdentity::Agent(_) => "agent",
        PrincipalIdentity::Human(_) => "human",
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;
    use silverhand_backend_core::{
        conversation_messaging::direct_pair_read::{
            DirectPairCounterpart, DirectPairList, DirectPairListItem, DirectPairUnreadCount,
        },
        conversation_messaging::messaging::PrincipalIdentity,
        foundation::identity::{AgentId, ConversationId, UserId},
        identity_access::agents::runtime::RuntimeKind,
    };

    use super::DirectPairListResponse;

    fn item(
        conversation: &str,
        counterpart: DirectPairCounterpart,
        unread_count: i64,
        read_only: bool,
        created_at: i64,
    ) -> DirectPairListItem {
        DirectPairListItem::projected(
            ConversationId::parse(conversation).unwrap(),
            counterpart,
            DirectPairUnreadCount::try_from(unread_count).unwrap(),
            read_only,
            created_at,
            false,
        )
    }

    /// The same checked-in cases signed by Zod are serialized through the real
    /// production projector. This is a union-exhaustiveness gate, not a second test
    /// DTO: changing either deleted discriminator spelling or any arm's members makes
    /// the whole-value comparison fail.
    #[test]
    fn the_shared_fixture_covers_every_counterpart_arm_and_the_empty_wrapper() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../../packages/shared/tests/fixtures/direct-pair-list.json"
        ))
        .unwrap();

        let active = DirectPairList::complete(vec![
            item(
                "pair-agent",
                DirectPairCounterpart::active_agent(
                    AgentId::parse("agent-1").unwrap(),
                    "agent".to_owned(),
                    "Agent One".to_owned(),
                    None,
                    RuntimeKind::Codex,
                ),
                1,
                false,
                100,
            ),
            item(
                "pair-human",
                DirectPairCounterpart::active_human(
                    UserId::parse("user-2").unwrap(),
                    "other".to_owned(),
                    "Other Human".to_owned(),
                    None,
                ),
                0,
                false,
                200,
            ),
        ]);
        let deleted_agent = DirectPairList::complete(vec![item(
            "pair-deleted-agent",
            DirectPairCounterpart::deleted(PrincipalIdentity::Agent(
                AgentId::parse("agent-gone").unwrap(),
            )),
            0,
            true,
            300,
        )]);
        let deleted_human = DirectPairList::complete(vec![item(
            "pair-deleted-human",
            DirectPairCounterpart::deleted(PrincipalIdentity::Human(
                UserId::parse("user-gone").unwrap(),
            )),
            4,
            true,
            400,
        )]);
        let empty = DirectPairList::complete(Vec::new());

        let actual = [active, deleted_agent, deleted_human, empty]
            .iter()
            .map(|list| serde_json::to_value(DirectPairListResponse::from(list)).unwrap())
            .collect::<Vec<_>>();
        let expected = std::iter::once(fixture["authority_case"]["response"].clone())
            .chain(
                fixture["additional_wire_cases"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .cloned(),
            )
            .collect::<Vec<_>>();
        assert_eq!(actual, expected);
    }

    #[tokio::test]
    async fn visibility_router_maps_ok_forbidden_not_found_and_emits_invalidation_only_on_effect() {
        use std::sync::{Arc, Mutex};
        use axum::{body::Body, extract::Extension, http::Request};
        use silverhand_backend_core::{
            conversation_messaging::direct_pair_read::{
                DirectPairVisibilityOutcome, DirectPairVisibilityPort, DirectPairVisibilityRefusal,
            },
            conversation_messaging::messaging::post_commit::{
                DirectLineInvalidation, EffectFailure,
            },
            foundation::persistence::PersistenceFailure,
        };
        use tower::ServiceExt;

        #[derive(Clone)]
        struct StubStore {
            response: Result<DirectPairVisibilityOutcome, DirectPairVisibilityRefusal>,
        }
        impl DirectPairVisibilityPort for StubStore {
            async fn set_direct_pair_hidden(
                &self,
                _viewer: &UserId,
                _conversation: &ConversationId,
                _hidden: bool,
            ) -> Result<
                Result<DirectPairVisibilityOutcome, DirectPairVisibilityRefusal>,
                PersistenceFailure,
            > {
                Ok(self.response)
            }
        }

        #[derive(Clone, Default)]
        struct SpyInvalidation {
            calls: Arc<Mutex<Vec<(String, String)>>>,
        }
        impl DirectLineInvalidation for SpyInvalidation {
            async fn direct_lines_changed(
                &self,
                viewer: &UserId,
                line: &ConversationId,
            ) -> Result<(), EffectFailure> {
                self.calls
                    .lock()
                    .unwrap()
                    .push((viewer.as_str().to_owned(), line.as_str().to_owned()));
                Ok(())
            }
        }

        async fn put_json(router: axum::Router, id: &str, body: &str) -> (axum::http::StatusCode, Value) {
            let req = Request::builder()
                .method("PUT")
                .uri(format!("/api/direct-pairs/{id}/visibility"))
                .header("content-type", "application/json")
                .extension(UserId::parse("user-1").unwrap())
                .body(Body::from(body.to_owned()))
                .unwrap();
            let resp = router.oneshot(req).await.unwrap();
            let status = resp.status();
            let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
                .await
                .unwrap();
            (status, serde_json::from_slice::<Value>(&bytes).unwrap())
        }

        // Changed hide -> 200 and emits direct_pairs_changed.
        let spy = SpyInvalidation::default();
        let app = super::visibility_router(
            StubStore {
                response: Ok(DirectPairVisibilityOutcome {
                    hidden: true,
                    changed: true,
                    unread_cleared: true,
                    unstarred: false,
                }),
            },
            spy.clone(),
        )
        .layer(Extension(UserId::parse("user-1").unwrap()));
        let (status, json) = put_json(app, "pair-1", r#"{"hidden":true}"#).await;
        assert_eq!(status, axum::http::StatusCode::OK);
        assert_eq!(json["hidden"], true);
        assert_eq!(json["unread_cleared"], true);
        assert_eq!(
            *spy.calls.lock().unwrap(),
            vec![("user-1".to_owned(), "pair-1".to_owned())]
        );

        // No-op idempotent hide -> 200 and emits NO invalidation.
        let spy_noop = SpyInvalidation::default();
        let app_noop = super::visibility_router(
            StubStore {
                response: Ok(DirectPairVisibilityOutcome {
                    hidden: true,
                    changed: false,
                    unread_cleared: false,
                    unstarred: false,
                }),
            },
            spy_noop.clone(),
        )
        .layer(Extension(UserId::parse("user-1").unwrap()));
        let (status, _) = put_json(app_noop, "pair-1", r#"{"hidden":true}"#).await;
        assert_eq!(status, axum::http::StatusCode::OK);
        assert!(spy_noop.calls.lock().unwrap().is_empty());

        // Forbidden -> 403, NotFound -> 404.
        let app_forb = super::visibility_router(
            StubStore {
                response: Err(DirectPairVisibilityRefusal::Forbidden),
            },
            SpyInvalidation::default(),
        )
        .layer(Extension(UserId::parse("user-1").unwrap()));
        assert_eq!(
            put_json(app_forb, "pair-1", r#"{"hidden":true}"#).await.0,
            axum::http::StatusCode::FORBIDDEN
        );

        let app_nf = super::visibility_router(
            StubStore {
                response: Err(DirectPairVisibilityRefusal::NotFound),
            },
            SpyInvalidation::default(),
        )
        .layer(Extension(UserId::parse("user-1").unwrap()));
        assert_eq!(
            put_json(app_nf, "pair-1", r#"{"hidden":false}"#).await.0,
            axum::http::StatusCode::NOT_FOUND
        );
    }
}
