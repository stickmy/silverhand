//! Authenticated client read surface for published release notes (`GET /api/changelogs`).

use axum::{
    Json, Router,
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
};
use serde::Deserialize;
use silverhand_backend_core::application_orchestration::changelogs::{
    ChangelogEntry, ChangelogPlatform, ChangelogStore, DEFAULT_CHANGELOG_LIMIT, MAX_CHANGELOG_LIMIT,
};

pub const CHANGELOGS_PATH: &str = "/api/changelogs";

#[derive(Deserialize)]
struct ListChangelogsQuery {
    platform: Option<String>,
    limit: Option<i64>,
}

pub fn router<S: ChangelogStore>(store: S) -> Router {
    Router::new()
        .route(CHANGELOGS_PATH, get(list_published::<S>))
        .with_state(store)
}

pub(crate) fn changelog_json(entry: ChangelogEntry) -> serde_json::Value {
    serde_json::json!({
        "id": entry.id,
        "version": entry.version,
        "platform": entry.platform.as_str(),
        "title": entry.title,
        "body_markdown": entry.body_markdown,
        "status": entry.status.as_str(),
        "published_at": entry.published_at,
        "created_at": entry.created_at,
        "updated_at": entry.updated_at,
    })
}

async fn list_published<S: ChangelogStore>(
    State(store): State<S>,
    Query(query): Query<ListChangelogsQuery>,
) -> Response {
    let platform = match query.platform.as_deref() {
        None | Some("") => None,
        Some("desktop") => Some(ChangelogPlatform::Desktop),
        Some("ios") => Some(ChangelogPlatform::Ios),
        Some("all") => Some(ChangelogPlatform::All),
        Some(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "invalid platform" })),
            )
                .into_response();
        }
    };

    let limit = match query.limit {
        None => DEFAULT_CHANGELOG_LIMIT,
        Some(value) if (1..=MAX_CHANGELOG_LIMIT).contains(&value) => value,
        Some(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "limit must be between 1 and 100" })),
            )
                .into_response();
        }
    };

    match store.list_published(platform, limit).await {
        Ok(entries) => Json(serde_json::json!({
            "changelogs": entries.into_iter().map(changelog_json).collect::<Vec<_>>(),
        }))
        .into_response(),
        Err(error) => {
            tracing::error!(
                error = crate::foundation::safe_log_field::safe_display(&error),
                "failed to list published changelogs"
            );
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}
