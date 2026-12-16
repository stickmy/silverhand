use super::{ConsoleState, QUERY_TIMEOUT, json_response, now_ms};
use crate::{
    application_orchestration::daemon_delivery::OUTBOUND_PROTOCOL_VERSION,
    foundation::scope_event_transport::{DESKTOP_SERVER_API_EPOCH, MINIMUM_CLIENT_API_EPOCH},
};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use silverhand_backend_core::application_orchestration::console_analytics::{
    ConsoleAnalyticsRead, TIME_ZONE,
};

pub(super) async fn summary<R: ConsoleAnalyticsRead>(
    State(state): State<ConsoleState<R>>,
) -> Response {
    let Ok(_permit) = state.user_queries.try_acquire() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let Some(now_ms) = now_ms() else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let result = tokio::time::timeout(QUERY_TIMEOUT, state.read.read_system(now_ms)).await;
    match result {
        Ok(Ok(snapshot)) => json_response(serde_json::json!({
            "generated_at": snapshot.generated_at_ms,
            "time_zone": TIME_ZONE,
            "server_contract": {
                "current_desktop_api_epoch": DESKTOP_SERVER_API_EPOCH,
                "minimum_client_api_epoch": MINIMUM_CLIENT_API_EPOCH,
                "outbound_protocol_version": OUTBOUND_PROTOCOL_VERSION,
            },
            "inbox_health": {
                "pending": snapshot.inbox_health.pending,
                "in_flight": snapshot.inbox_health.in_flight,
                "failed_24h": snapshot.inbox_health.failed_24h,
                "failed_total": snapshot.inbox_health.failed_total,
                "recent_failure_reasons": snapshot.inbox_health.recent_failure_reasons.into_iter().map(|item| serde_json::json!({
                    "reason": item.reason,
                    "count": item.count,
                })).collect::<Vec<_>>(),
            },
            "schedule_health": {
                "pending": snapshot.schedule_health.pending,
                "firing": snapshot.schedule_health.firing,
                "done": snapshot.schedule_health.done,
                "cancelled": snapshot.schedule_health.cancelled,
                "failed": snapshot.schedule_health.failed,
                "overdue": snapshot.schedule_health.overdue,
            },
            "storage_summary": {
                "attachments_count": snapshot.storage_summary.attachments_count,
                "attachments_bytes": snapshot.storage_summary.attachments_bytes,
                "tasks_total": snapshot.storage_summary.tasks_total,
                "tasks_open": snapshot.storage_summary.tasks_open,
                "active_sessions_24h": snapshot.storage_summary.active_sessions_24h,
            },
        })),
        Ok(Err(_)) => {
            tracing::error!("operator console system health query failed");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}
