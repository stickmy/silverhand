//! Token-gated operator metrics and bounded read analytics API.

mod changelogs;
mod fleet;
mod users;
mod workspaces;

use crate::{
    application_orchestration::daemon_delivery::OUTBOUND_PROTOCOL_VERSION,
    foundation::scope_event_transport::{DESKTOP_SERVER_API_EPOCH, MINIMUM_CLIENT_API_EPOCH},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get},
};
use sha2::{Digest, Sha256};
use silverhand_backend_core::application_orchestration::{
    changelogs::ChangelogStore,
    console_analytics::{ConsoleAnalyticsRead, ConsoleAnalyticsSnapshot, TIME_ZONE},
};
use std::{
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::{Mutex, Semaphore};

const CACHE_TTL: Duration = Duration::from_secs(30);
const QUERY_TIMEOUT: Duration = Duration::from_secs(5);
const CHANGELOG_MAX_BODY_BYTES: usize = 128 * 1024;

#[derive(Clone)]
struct ConsoleState<R, C> {
    token_hash: [u8; 32],
    read: R,
    changelogs: C,
    cache: Arc<Mutex<Option<CachedSnapshot>>>,
    user_queries: Arc<Semaphore>,
}

struct CachedSnapshot {
    loaded_at: Instant,
    value: serde_json::Value,
}

pub fn router<R, C>(read: R, changelogs: C, token_hash: [u8; 32]) -> Router
where
    R: ConsoleAnalyticsRead,
    C: ChangelogStore,
{
    let state = ConsoleState {
        token_hash,
        read,
        changelogs,
        cache: Arc::new(Mutex::new(None)),
        user_queries: Arc::new(Semaphore::new(1)),
    };

    Router::new()
        .route("/console/api/overview", get(overview::<R, C>))
        .route("/console/api/users", get(users::list::<R, C>))
        .route("/console/api/users/{user_id}", get(users::detail::<R, C>))
        .route("/console/api/workspaces", get(workspaces::list::<R, C>))
        .route("/console/api/fleet", get(fleet::summary::<R, C>))
        .route(
            "/console/api/changelogs",
            get(changelogs::list::<R, C>)
                .put(changelogs::upsert::<R, C>)
                .layer(DefaultBodyLimit::max(CHANGELOG_MAX_BODY_BYTES)),
        )
        .route(
            "/console/api/changelogs/{id}",
            delete(changelogs::remove::<R, C>),
        )
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            authorize::<R, C>,
        ))
        .with_state(state)
}

pub(super) fn now_ms() -> Option<i64> {
    i64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis(),
    )
    .ok()
}

async fn authorize<R, C>(
    State(state): State<ConsoleState<R, C>>,
    request: Request,
    next: Next,
) -> Response
where
    R: ConsoleAnalyticsRead,
    C: ChangelogStore,
{
    let offered = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(|value| Sha256::digest(value.as_bytes()));
    let accepted = offered.is_some_and(|offered| constant_time_equal(&offered, &state.token_hash));
    metrics::counter!("silverhand_console_auth_requests_total", "result" => if accepted { "accepted" } else { "rejected" }).increment(1);
    if accepted {
        let mut response = next.run(request).await;
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store, private"),
        );
        return response;
    }

    // A fixed audit event deliberately omits token, headers, URI/query and user ID.
    tracing::warn!(target: "operator_console_access", authorized = false, "console authorization rejected");
    let mut response = StatusCode::UNAUTHORIZED.into_response();
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store, private"),
    );
    response.headers_mut().insert(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Bearer realm=\"silverhand-console\""),
    );
    response
}

fn constant_time_equal(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }

    left.iter()
        .zip(right)
        .fold(0_u8, |difference, (left, right)| {
            difference | (left ^ right)
        })
        == 0
}

async fn overview<R, C>(State(state): State<ConsoleState<R, C>>) -> Response
where
    R: ConsoleAnalyticsRead,
    C: ChangelogStore,
{
    let mut cache = state.cache.lock().await;
    if let Some(cached) = cache.as_ref()
        && cached.loaded_at.elapsed() < CACHE_TTL
    {
        return json_response(cached.value.clone());
    }

    let Some(now_ms) = now_ms() else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let snapshot = match tokio::time::timeout(QUERY_TIMEOUT, state.read.read_snapshot(now_ms)).await
    {
        Ok(Ok(snapshot)) => snapshot,
        Ok(Err(error)) => {
            tracing::error!(
                error = crate::foundation::safe_log_field::safe_display(&error),
                "operator console analytics query failed"
            );
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
        Err(_) => {
            tracing::warn!("operator console analytics query timed out");
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        }
    };
    let value = snapshot_json(snapshot);
    *cache = Some(CachedSnapshot {
        loaded_at: Instant::now(),
        value: value.clone(),
    });

    json_response(value)
}

fn json_response(value: serde_json::Value) -> Response {
    let mut response = Json(value).into_response();
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store, private"),
    );
    response
}

fn snapshot_json(snapshot: ConsoleAnalyticsSnapshot) -> serde_json::Value {
    let totals = snapshot.totals;
    serde_json::json!({
        "generated_at": snapshot.generated_at_ms,
        "time_zone": TIME_ZONE,
        "cache_ttl_seconds": CACHE_TTL.as_secs(),
        "totals": {
            "users": totals.users,
            "agents": totals.agents,
            "regular_workspaces": totals.regular_workspaces,
            "active_channels": totals.active_channels,
            "archived_channels": totals.archived_channels,
            "messages": totals.messages,
            "active_computers": totals.active_computers,
        },
        "activity_windows": snapshot.windows.into_iter().map(|window| serde_json::json!({
            "days": window.days,
            "authenticated_users": window.authenticated_users,
            "speaking_users": window.speaking_users,
            "human_messages": window.human_messages,
            "agent_messages": window.agent_messages,
        })).collect::<Vec<_>>(),
        "daily_activity": snapshot.daily_activity.into_iter().map(|day| serde_json::json!({
            "date": day.date,
            "speaking_users": day.speaking_users,
            "human_messages": day.human_messages,
            "agent_messages": day.agent_messages,
        })).collect::<Vec<_>>(),
        "agent_runtimes": snapshot.agent_runtimes.into_iter().map(|runtime| serde_json::json!({
            "runtime": runtime.category,
            "count": runtime.count,
        })).collect::<Vec<_>>(),
        "client_versions": snapshot.client_versions.into_iter().map(|entry| serde_json::json!({
            "client_surface": entry.client_surface,
            "platform": entry.platform,
            "app_version": entry.app_version,
            "users_7d": entry.users_7d,
            "users_30d": entry.users_30d,
            "users_total": entry.users_total,
        })).collect::<Vec<_>>(),
        "daemon_versions": snapshot.daemon_versions.into_iter().map(|entry| serde_json::json!({
            "daemon_version": entry.daemon_version,
            "computers_7d": entry.computers_7d,
            "computers_30d": entry.computers_30d,
            "computers_total": entry.computers_total,
            "owners_total": entry.owners_total,
        })).collect::<Vec<_>>(),
        "server_contract": {
            "current_desktop_api_epoch": DESKTOP_SERVER_API_EPOCH,
            "minimum_client_api_epoch": MINIMUM_CLIENT_API_EPOCH,
            "outbound_protocol_version": OUTBOUND_PROTOCOL_VERSION,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::Request};
    use silverhand_backend_core::{
        application_orchestration::console_analytics::{
            ActivityWindow, CategoryCount, ConsoleTotals, DailyActivity,
        },
        foundation::persistence::PersistenceFailure,
    };
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tower::ServiceExt;

    #[derive(Clone)]
    struct FakeRead(Arc<AtomicUsize>);

    #[derive(Clone, Default)]
    struct FakeChangelogs;

    impl ChangelogStore for FakeChangelogs {
        async fn list_published(
            &self,
            _platform: Option<
                silverhand_backend_core::application_orchestration::changelogs::ChangelogPlatform,
            >,
            _limit: i64,
        ) -> Result<
            Vec<silverhand_backend_core::application_orchestration::changelogs::ChangelogEntry>,
            PersistenceFailure,
        > {
            Ok(vec![])
        }

        async fn list_all(
            &self,
        ) -> Result<
            Vec<silverhand_backend_core::application_orchestration::changelogs::ChangelogEntry>,
            PersistenceFailure,
        > {
            Ok(vec![])
        }

        async fn upsert(
            &self,
            input: silverhand_backend_core::application_orchestration::changelogs::UpsertChangelogInput,
            now_ms: i64,
        ) -> Result<
            silverhand_backend_core::application_orchestration::changelogs::UpsertChangelogOutcome,
            PersistenceFailure,
        > {
            Ok(
                silverhand_backend_core::application_orchestration::changelogs::UpsertChangelogOutcome {
                    entry: silverhand_backend_core::application_orchestration::changelogs::ChangelogEntry {
                        id: "cl-1".to_owned(),
                        version: input.version,
                        platform: input.platform,
                        title: input.title,
                        body_markdown: input.body_markdown,
                        status: input.status,
                        published_at: Some(now_ms),
                        created_at: now_ms,
                        updated_at: now_ms,
                    },
                    created: true,
                },
            )
        }

        async fn delete(&self, id: &str) -> Result<bool, PersistenceFailure> {
            Ok(id == "cl-1")
        }
    }

    impl ConsoleAnalyticsRead for FakeRead {
        async fn read_users(&self, _query: silverhand_backend_core::application_orchestration::console_analytics::ConsoleUsersQuery, now_ms: i64) -> Result<silverhand_backend_core::application_orchestration::console_analytics::ConsoleUsersSnapshot, PersistenceFailure>{
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(silverhand_backend_core::application_orchestration::console_analytics::ConsoleUsersSnapshot {
                generated_at_ms: now_ms, total_matching: 0, users: vec![], top_users: vec![],
            })
        }

        async fn read_user(&self, _user_id: String, _days: i64, _now_ms: i64) -> Result<Option<silverhand_backend_core::application_orchestration::console_analytics::ConsoleUserDetail>, PersistenceFailure>{
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(None)
        }

        async fn read_snapshot(
            &self,
            now_ms: i64,
        ) -> Result<ConsoleAnalyticsSnapshot, PersistenceFailure> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(ConsoleAnalyticsSnapshot {
                generated_at_ms: now_ms,
                totals: ConsoleTotals {
                    users: 2,
                    agents: 3,
                    regular_workspaces: 1,
                    active_channels: 4,
                    archived_channels: 0,
                    messages: 7,
                    active_computers: 2,
                },
                windows: vec![ActivityWindow {
                    days: 7,
                    authenticated_users: 2,
                    speaking_users: 1,
                    human_messages: 5,
                    agent_messages: 2,
                }],
                daily_activity: vec![DailyActivity {
                    date: "2026-09-09".to_owned(),
                    speaking_users: 1,
                    human_messages: 5,
                    agent_messages: 2,
                }],
                agent_runtimes: vec![CategoryCount {
                    category: "pi".to_owned(),
                    count: 3,
                }],
                client_versions: vec![
                    silverhand_backend_core::application_orchestration::console_analytics::ClientVersionCount {
                        client_surface: "desktop".to_owned(),
                        platform: "darwin".to_owned(),
                        app_version: "0.5.7".to_owned(),
                        users_7d: 2,
                        users_30d: 2,
                        users_total: 2,
                    },
                ],
                daemon_versions: vec![
                    silverhand_backend_core::application_orchestration::console_analytics::DaemonVersionCount {
                        daemon_version: "0.5.7".to_owned(),
                        computers_7d: 1,
                        computers_30d: 2,
                        computers_total: 2,
                        owners_total: 2,
                    },
                ],
            })
        }

        async fn read_workspaces(
            &self,
            _query: silverhand_backend_core::application_orchestration::console_analytics::ConsoleWorkspacesQuery,
            now_ms: i64,
        ) -> Result<
            silverhand_backend_core::application_orchestration::console_analytics::ConsoleWorkspacesSnapshot,
            PersistenceFailure,
        >{
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(silverhand_backend_core::application_orchestration::console_analytics::ConsoleWorkspacesSnapshot {
                generated_at_ms: now_ms,
                total_matching: 0,
                workspaces: vec![],
            })
        }

        async fn read_fleet(
            &self,
            days: i64,
            now_ms: i64,
        ) -> Result<
            silverhand_backend_core::application_orchestration::console_analytics::ConsoleFleetSnapshot,
            PersistenceFailure,
        >{
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(silverhand_backend_core::application_orchestration::console_analytics::ConsoleFleetSnapshot {
                generated_at_ms: now_ms,
                days,
                total_computers: 0,
                active_computers: 0,
                total_agents: 0,
                computers: vec![],
                agents: vec![],
            })
        }
    }

    #[tokio::test]
    async fn overview_requires_the_exact_token_and_reuses_the_cached_snapshot() {
        let token = "01234567890123456789012345678901";
        let hash = Sha256::digest(token.as_bytes()).into();
        let calls = Arc::new(AtomicUsize::new(0));
        let app = router(FakeRead(calls.clone()), FakeChangelogs, hash);

        for offered in [
            None,
            Some(""),
            Some("Bearer wrong-token"),
            Some("Bearer 01234567890123456789012345678900"),
            Some("Basic 01234567890123456789012345678901"),
        ] {
            let mut request = Request::builder().uri("/console/api/overview");
            if let Some(value) = offered {
                request = request.header(header::AUTHORIZATION, value);
            }
            let unauthorized = app
                .clone()
                .oneshot(request.body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
            assert_eq!(
                unauthorized.headers()[header::CACHE_CONTROL],
                "no-store, private"
            );
            assert_eq!(
                unauthorized.headers()[header::WWW_AUTHENTICATE],
                "Bearer realm=\"silverhand-console\""
            );
            assert_eq!(
                calls.load(Ordering::SeqCst),
                0,
                "denied requests must not read analytics"
            );
        }

        for _ in 0..2 {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/console/api/overview")
                        .header(header::AUTHORIZATION, format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let body = axum::body::to_bytes(response.into_body(), 1_000_000)
                .await
                .unwrap();
            let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(value["totals"]["messages"], 7);
            assert_eq!(value["agent_runtimes"][0]["runtime"], "pi");
            assert_eq!(value["client_versions"][0]["app_version"], "0.5.7");
            assert_eq!(value["client_versions"][0]["users_total"], 2);
            assert_eq!(value["daemon_versions"][0]["daemon_version"], "0.5.7");
            assert_eq!(value["daemon_versions"][0]["computers_total"], 2);
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn backend_serves_only_console_api_and_not_static_html() {
        let calls = Arc::new(AtomicUsize::new(0));
        let app = router(FakeRead(calls.clone()), FakeChangelogs, [7; 32]);
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/console")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn workspaces_and_fleet_routes_enforce_auth_and_validation() {
        let token = "01234567890123456789012345678901";
        let calls = Arc::new(AtomicUsize::new(0));
        let app = router(
            FakeRead(calls.clone()),
            FakeChangelogs,
            Sha256::digest(token.as_bytes()).into(),
        );

        for path in ["/console/api/workspaces", "/console/api/fleet"] {
            let unauth = app
                .clone()
                .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED, "{path}");
        }
        assert_eq!(calls.load(Ordering::SeqCst), 0);

        for invalid in [
            "/console/api/workspaces?days=90",
            "/console/api/workspaces?page=0",
            "/console/api/fleet?days=90",
        ] {
            let bad = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(invalid)
                        .header(header::AUTHORIZATION, format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad.status(), StatusCode::BAD_REQUEST, "{invalid}");
        }
        assert_eq!(calls.load(Ordering::SeqCst), 0);

        for valid in [
            "/console/api/workspaces?days=30&page=1",
            "/console/api/fleet?days=7",
        ] {
            let ok = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(valid)
                        .header(header::AUTHORIZATION, format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(ok.status(), StatusCode::OK, "{valid}");
            assert_eq!(ok.headers()[header::CACHE_CONTROL], "no-store, private");
        }
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn user_routes_are_authorized_validated_and_never_cache_identity_responses() {
        let token = "01234567890123456789012345678901";
        let calls = Arc::new(AtomicUsize::new(0));
        let app = router(
            FakeRead(calls.clone()),
            FakeChangelogs,
            Sha256::digest(token.as_bytes()).into(),
        );
        for path in ["/console/api/users", "/console/api/users/u1?days=7"] {
            let response = app
                .clone()
                .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        }
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        for path in [
            "/console/api/users?days=365",
            "/console/api/users?page=0",
            "/console/api/users?page=10001",
            "/console/api/users/u1?days=1",
        ] {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(path)
                        .header(header::AUTHORIZATION, format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{path}");
            assert_eq!(
                response.headers()[header::CACHE_CONTROL],
                "no-store, private"
            );
        }
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        for path in [
            "/console/api/users?days=7&page=1&q=someone",
            "/console/api/users?days=30",
        ] {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(path)
                        .header(header::AUTHORIZATION, format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(
                response.headers()[header::CACHE_CONTROL],
                "no-store, private"
            );
            let bytes = axum::body::to_bytes(response.into_body(), 1_000_000)
                .await
                .unwrap();
            let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(value["page_size"], 25);
            assert_eq!(value["total_matching"], 0);
        }
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        let missing = app
            .oneshot(
                Request::builder()
                    .uri("/console/api/users/missing")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    }
}
