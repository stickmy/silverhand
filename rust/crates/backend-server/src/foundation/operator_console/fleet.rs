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
        ConsoleAgentItem, ConsoleAnalyticsRead, ConsoleComputerItem, FLEET_LIST_LIMIT, TIME_ZONE,
    },
};

#[derive(Deserialize)]
pub(super) struct FleetQuery {
    #[serde(default = "default_days")]
    days: i64,
}

fn default_days() -> i64 {
    7
}

pub(super) async fn summary<R: ConsoleAnalyticsRead, C: ChangelogStore>(
    State(state): State<ConsoleState<R, C>>,
    Query(query): Query<FleetQuery>,
) -> Response {
    if !matches!(query.days, 7 | 30) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let Ok(_permit) = state.user_queries.try_acquire() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let Some(now_ms) = now_ms() else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let result =
        tokio::time::timeout(QUERY_TIMEOUT, state.read.read_fleet(query.days, now_ms)).await;
    match result {
        Ok(Ok(snapshot)) => json_response(serde_json::json!({
            "generated_at": snapshot.generated_at_ms,
            "time_zone": TIME_ZONE,
            "days": snapshot.days,
            "limit": FLEET_LIST_LIMIT,
            "total_computers": snapshot.total_computers,
            "active_computers": snapshot.active_computers,
            "total_agents": snapshot.total_agents,
            "computers": snapshot.computers.into_iter().map(computer_json).collect::<Vec<_>>(),
            "agents": snapshot.agents.into_iter().map(agent_json).collect::<Vec<_>>(),
        })),
        Ok(Err(_)) => {
            tracing::error!("operator console fleet query failed");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

fn computer_json(computer: ConsoleComputerItem) -> serde_json::Value {
    serde_json::json!({
        "host_id": computer.host_id,
        "name": computer.name,
        "display_label": computer.display_label,
        "kind": computer.kind,
        "provisioning_source": computer.provisioning_source,
        "owner_name": computer.owner_name,
        "daemon_version": computer.daemon_version,
        "agent_count": computer.agent_count,
        "created_at": computer.created_at,
        "activated_at": computer.activated_at,
        "last_seen_at": computer.last_seen_at,
        "revoked_at": computer.revoked_at,
    })
}

fn agent_json(agent: ConsoleAgentItem) -> serde_json::Value {
    serde_json::json!({
        "agent_id": agent.agent_id,
        "name": agent.name,
        "display_name": agent.display_name,
        "runtime": agent.runtime,
        "model": agent.model,
        "session_scope": agent.session_scope,
        "materialization_status": agent.materialization_status,
        "host_id": agent.host_id,
        "host_name": agent.host_name,
        "owner_name": agent.owner_name,
        "message_count": agent.message_count,
        "last_activity_at": agent.last_activity_at,
        "created_at": agent.created_at,
    })
}
