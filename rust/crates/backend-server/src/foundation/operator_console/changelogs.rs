use super::{ConsoleState, QUERY_TIMEOUT, json_response, now_ms};
use crate::foundation::changelogs_http::changelog_json;
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use silverhand_backend_core::application_orchestration::{
    changelogs::{ChangelogPlatform, ChangelogStatus, ChangelogStore, UpsertChangelogInput},
    console_analytics::ConsoleAnalyticsRead,
};

#[derive(Deserialize)]
pub(super) struct UpsertChangelogBody {
    version: String,
    platform: String,
    title: String,
    body_markdown: String,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    published_at: Option<i64>,
}

pub(super) async fn list<R: ConsoleAnalyticsRead, C: ChangelogStore>(
    State(state): State<ConsoleState<R, C>>,
) -> Response {
    match tokio::time::timeout(QUERY_TIMEOUT, state.changelogs.list_all()).await {
        Ok(Ok(entries)) => json_response(serde_json::json!({
            "changelogs": entries.into_iter().map(changelog_json).collect::<Vec<_>>(),
        })),
        Ok(Err(error)) => {
            tracing::error!(
                error = crate::foundation::safe_log_field::safe_display(&error),
                "operator console changelogs list failed"
            );
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

pub(super) async fn upsert<R: ConsoleAnalyticsRead, C: ChangelogStore>(
    State(state): State<ConsoleState<R, C>>,
    Json(body): Json<UpsertChangelogBody>,
) -> Response {
    let Some(platform) = ChangelogPlatform::parse(body.platform.trim()) else {
        return bad_request("platform must be one of: all, desktop, ios");
    };
    let status = match body.status.as_deref().map(str::trim) {
        None | Some("") => ChangelogStatus::Published,
        Some(raw) => match ChangelogStatus::parse(raw) {
            Some(parsed) => parsed,
            None => return bad_request("status must be one of: draft, published"),
        },
    };
    let input = match (UpsertChangelogInput {
        version: body.version,
        platform,
        title: body.title,
        body_markdown: body.body_markdown,
        status,
        published_at: body.published_at,
    })
    .validate_and_normalize()
    {
        Ok(valid) => valid,
        Err(error) => return bad_request(error.message()),
    };

    let Some(now_ms) = now_ms() else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };

    match tokio::time::timeout(QUERY_TIMEOUT, state.changelogs.upsert(input, now_ms)).await {
        Ok(Ok(outcome)) => {
            let status_code = if outcome.created {
                StatusCode::CREATED
            } else {
                StatusCode::OK
            };
            let mut response = (
                status_code,
                Json(serde_json::json!({
                    "changelog": changelog_json(outcome.entry),
                    "created": outcome.created,
                })),
            )
                .into_response();
            response.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("no-store, private"),
            );
            response
        }
        Ok(Err(error)) => {
            tracing::error!(
                error = crate::foundation::safe_log_field::safe_display(&error),
                "operator console changelog upsert failed"
            );
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

pub(super) async fn remove<R: ConsoleAnalyticsRead, C: ChangelogStore>(
    State(state): State<ConsoleState<R, C>>,
    Path(id): Path<String>,
) -> Response {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return bad_request("changelog id is required");
    }
    match tokio::time::timeout(QUERY_TIMEOUT, state.changelogs.delete(trimmed)).await {
        Ok(Ok(true)) => json_response(serde_json::json!({ "deleted": true })),
        Ok(Ok(false)) => StatusCode::NOT_FOUND.into_response(),
        Ok(Err(error)) => {
            tracing::error!(
                error = crate::foundation::safe_log_field::safe_display(&error),
                "operator console changelog delete failed"
            );
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

fn bad_request(message: &str) -> Response {
    let mut response = (
        StatusCode::BAD_REQUEST,
        Json(serde_json::json!({ "error": message })),
    )
        .into_response();
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store, private"),
    );
    response
}
