use super::{ConsoleState, QUERY_TIMEOUT, json_response, now_ms};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use silverhand_backend_core::application_orchestration::{
    changelogs::ChangelogStore,
    console_analytics::{
        ConsoleAnalyticsRead, ConsoleWorkspaceActivity, ConsoleWorkspacesQuery, TIME_ZONE,
        WORKSPACE_PAGE_SIZE,
    },
};

#[derive(Deserialize)]
pub(super) struct ListQuery {
    #[serde(default = "default_days")]
    days: i64,
    #[serde(default)]
    q: String,
    #[serde(default = "default_page")]
    page: i64,
}

fn default_days() -> i64 {
    7
}

fn default_page() -> i64 {
    1
}

pub(super) async fn list<R: ConsoleAnalyticsRead, C: ChangelogStore>(
    State(state): State<ConsoleState<R, C>>,
    Query(query): Query<ListQuery>,
) -> Response {
    let query = ConsoleWorkspacesQuery {
        days: query.days,
        search: query.q.trim().to_owned(),
        page: query.page,
    };
    if !query.is_valid() {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let Ok(_permit) = state.user_queries.try_acquire() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let Some(now_ms) = now_ms() else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let result = tokio::time::timeout(
        QUERY_TIMEOUT,
        state.read.read_workspaces(query.clone(), now_ms),
    )
    .await;
    match result {
        Ok(Ok(snapshot)) => json_response(serde_json::json!({
            "generated_at": snapshot.generated_at_ms,
            "time_zone": TIME_ZONE,
            "days": query.days,
            "page": query.page,
            "page_size": WORKSPACE_PAGE_SIZE,
            "total_matching": snapshot.total_matching,
            "workspaces": snapshot.workspaces.into_iter().map(workspace_json).collect::<Vec<_>>(),
        })),
        Ok(Err(_)) => {
            tracing::error!("operator console workspace list query failed");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

fn workspace_json(workspace: ConsoleWorkspaceActivity) -> serde_json::Value {
    serde_json::json!({
        "workspace_id": workspace.workspace_id,
        "name": workspace.name,
        "created_at": workspace.created_at,
        "archived_at": workspace.archived_at,
        "member_count": workspace.member_count,
        "agent_count": workspace.agent_count,
        "active_channels": workspace.active_channels,
        "archived_channels": workspace.archived_channels,
        "message_count": workspace.message_count,
        "last_message_at": workspace.last_message_at,
    })
}
