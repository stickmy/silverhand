//! Project (`workspace`) and Channel (`conversation`) invite link HTTP routes and static landing page (#task:3355).

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::{delete, get, post},
};
use garde::Validate;
use serde::{Deserialize, Serialize};
use silverhand_backend_core::{
    foundation::identity::{ConversationId, UserId, WorkspaceId},
    identity_access::{
        access::WorkspaceRole,
        auth::SessionClock,
        invite_links::{
            InviteAcceptance, InviteCode, InviteCreateRequest, InviteFailure, InviteFieldEdit,
            InviteLinkRecord, InviteLinkStore, InviteListFilter, InviteManageRefusal, InvitePatch,
            InvitePreview, InviteScopeKind,
        },
    },
};

use crate::foundation::{
    error,
    http_error::{coded_error, json_error, logged_500},
    scope_event_transport::ScopeEventHub,
    wire_admission::{self, ValidatedJson, ValidatedJsonRejection},
    wire_patch::PatchField,
};

pub const WORKSPACE_INVITES_PATH: &str = "/api/workspaces/{workspace_id}/invites";
pub const WORKSPACE_INVITE_PATH: &str = "/api/workspaces/{workspace_id}/invites/{invite_id}";
pub const INVITE_PREVIEW_PATH: &str = "/api/invites/{code}";
pub const INVITE_ACCEPT_PATH: &str = "/api/invites/{code}/accept";
pub const INVITE_LANDING_PATH: &str = "/invite/{code}";

const PUBLIC_PREVIEW_PER_MINUTE: u32 = 60;
const RATE_WINDOW: Duration = Duration::from_secs(60);
const MAX_TRACKED_IPS: usize = 4096;

#[derive(Clone)]
pub struct InviteLinksDeps<S, C> {
    pub store: S,
    pub clock: C,
    pub hub: ScopeEventHub,
    pub signup_enabled: bool,
    pub fallback_origin: Option<String>,
}

#[derive(Clone)]
struct PublicState<S, C> {
    deps: InviteLinksDeps<S, C>,
    rate_limiter: Arc<IpRateLimiter>,
}

struct IpRateLimiter {
    buckets: Mutex<HashMap<String, (Instant, u32)>>,
}

impl IpRateLimiter {
    fn new() -> Self {
        Self {
            buckets: Mutex::new(HashMap::new()),
        }
    }

    fn admit(&self, key: &str) -> bool {
        let now = Instant::now();
        let mut map = self.buckets.lock().expect("invite rate limiter lock");
        if map.len() >= MAX_TRACKED_IPS {
            map.retain(|_, (started, _)| now.duration_since(*started) < RATE_WINDOW);
            if map.len() >= MAX_TRACKED_IPS {
                map.clear();
            }
        }
        let entry = map.entry(key.to_owned()).or_insert((now, 0));
        if now.duration_since(entry.0) >= RATE_WINDOW {
            *entry = (now, 0);
        }
        if entry.1 >= PUBLIC_PREVIEW_PER_MINUTE {
            return false;
        }
        entry.1 += 1;
        true
    }
}

/// Authenticated human invite routes — mounted inside `human_products` behind `require_human_session`.
pub fn authenticated_router<S, C>(deps: InviteLinksDeps<S, C>) -> Router
where
    S: InviteLinkStore,
    C: SessionClock,
{
    Router::new()
        .route(
            WORKSPACE_INVITES_PATH,
            get(list_invites::<S, C>).post(create_invite::<S, C>),
        )
        .route(
            WORKSPACE_INVITE_PATH,
            delete(revoke_invite::<S, C>).patch(update_invite::<S, C>),
        )
        .route(INVITE_ACCEPT_PATH, post(accept_invite::<S, C>))
        .with_state(deps)
}

/// Anonymous public invite routes — mounted at top level in `compose_after_audit`.
pub fn public_router<S, C>(deps: InviteLinksDeps<S, C>) -> Router
where
    S: InviteLinkStore,
    C: SessionClock,
{
    let state = PublicState {
        deps,
        rate_limiter: Arc::new(IpRateLimiter::new()),
    };
    Router::new()
        .route(INVITE_PREVIEW_PATH, get(preview_invite::<S, C>))
        .route(INVITE_LANDING_PATH, get(invite_landing_page::<S, C>))
        .with_state(state)
}

/// Emit post-commit realtime invalidations after an invite redemption (from `accept` or `signup`).
pub(crate) fn announce_invite_acceptance(
    hub: &ScopeEventHub,
    user_id: &UserId,
    accepted: &InviteAcceptance,
) {
    if accepted.workspace_enrolled {
        if let Err(err) =
            hub.publish_viewer_added_to_workspace(user_id, &accepted.workspace_id, WorkspaceRole::Member)
        {
            tracing::warn!(
                error = %error::describe(&err),
                "invite accept failed to publish viewer_workspaces_changed"
            );
        }
        if let Err(err) = hub.publish_workspace_members_changed(&accepted.workspace_id) {
            tracing::warn!(
                error = %error::describe(&err),
                "invite accept failed to publish workspace_members_changed"
            );
        }
    }
    if accepted.conversation_enrolled
        && let Some(conversation_id) = &accepted.conversation_id
    {
        if let Err(err) =
            hub.publish_conversation_members_changed(conversation_id, &accepted.workspace_id)
        {
            tracing::warn!(
                error = %error::describe(&err),
                "invite accept failed to publish conversation_members_changed"
            );
        }
        if let Err(err) =
            hub.publish_workspace_channels_changed(&accepted.workspace_id, conversation_id)
        {
            tracing::warn!(
                error = %error::describe(&err),
                "invite accept failed to publish workspace_channels_changed"
            );
        }
    }
}

pub(crate) fn invite_failure_response(failure: InviteFailure) -> Response {
    let status = match failure {
        InviteFailure::NotFound => StatusCode::NOT_FOUND,
        InviteFailure::Revoked
        | InviteFailure::Expired
        | InviteFailure::Exhausted
        | InviteFailure::TargetUnavailable => StatusCode::GONE,
    };
    coded_error(status, failure.message(), failure.error_code())
}

fn manage_refusal_response(refusal: InviteManageRefusal) -> Response {
    match refusal {
        InviteManageRefusal::WorkspaceNotFound => json_error(StatusCode::NOT_FOUND, "workspace not found"),
        InviteManageRefusal::Forbidden => json_error(
            StatusCode::FORBIDDEN,
            "only workspace owners and admins can manage invite links",
        ),
        InviteManageRefusal::ConversationNotFound => {
            json_error(StatusCode::NOT_FOUND, "channel not found")
        }
        InviteManageRefusal::InviteNotFound => json_error(StatusCode::NOT_FOUND, "invite link not found"),
        InviteManageRefusal::AlreadyRevoked => coded_error(
            StatusCode::CONFLICT,
            "invite link has already been revoked",
            "invite_revoked",
        ),
        InviteManageRefusal::InvalidInput => wire_admission::invalid_input(),
    }
}

// ===========================================================================
// Authenticated handlers
// ===========================================================================

#[derive(Debug, Deserialize)]
struct ListInvitesQuery {
    conversation_id: Option<String>,
    include_revoked: Option<bool>,
}

async fn list_invites<S, C>(
    State(deps): State<InviteLinksDeps<S, C>>,
    Extension(actor): Extension<UserId>,
    Path(workspace_id_raw): Path<String>,
    Query(query): Query<ListInvitesQuery>,
) -> Response
where
    S: InviteLinkStore,
    C: SessionClock,
{
    let Ok(workspace_id) = WorkspaceId::parse(workspace_id_raw) else {
        return json_error(StatusCode::NOT_FOUND, "workspace not found");
    };
    let conversation_id = match query.conversation_id.filter(|s| !s.is_empty()) {
        Some(raw) => match ConversationId::parse(raw) {
            Ok(cid) => Some(cid),
            Err(_) => return json_error(StatusCode::NOT_FOUND, "channel not found"),
        },
        None => None,
    };

    let filter = InviteListFilter {
        conversation_id,
        include_revoked: query.include_revoked.unwrap_or(false),
    };
    match deps.store.list_invites(&actor, &workspace_id, filter).await {
        Ok(Ok(records)) => Json(InviteLinksListDto {
            invites: records.into_iter().map(InviteLinkDto::from_record).collect(),
        })
        .into_response(),
        Ok(Err(refusal)) => manage_refusal_response(refusal),
        Err(cause) => logged_500(cause, "list invite links failed"),
    }
}

#[derive(Debug, Deserialize, Validate)]
struct CreateInviteRaw {
    #[serde(default)]
    #[garde(skip)]
    conversation_id: PatchField<String>,
    #[serde(default)]
    #[garde(skip)]
    expires_at: PatchField<i64>,
    #[serde(default)]
    #[garde(skip)]
    max_uses: PatchField<i64>,
}

async fn create_invite<S, C>(
    State(deps): State<InviteLinksDeps<S, C>>,
    Extension(actor): Extension<UserId>,
    Path(workspace_id_raw): Path<String>,
    body: Result<ValidatedJson<CreateInviteRaw>, ValidatedJsonRejection>,
) -> Response
where
    S: InviteLinkStore,
    C: SessionClock,
{
    let Ok(workspace_id) = WorkspaceId::parse(workspace_id_raw) else {
        return json_error(StatusCode::NOT_FOUND, "workspace not found");
    };
    let raw = match body {
        Ok(ValidatedJson(raw)) => raw,
        Err(rejection) => return rejection.into_response(),
    };

    let conversation_id = match raw.conversation_id {
        PatchField::Missing | PatchField::Null => None,
        PatchField::Value(id) => match ConversationId::parse(id) {
            Ok(cid) => Some(cid),
            Err(_) => return wire_admission::invalid_input(),
        },
    };
    let expires_at = match raw.expires_at {
        PatchField::Missing | PatchField::Null => None,
        PatchField::Value(ts) if ts > 0 => Some(ts),
        PatchField::Value(_) => return wire_admission::invalid_input(),
    };
    let max_uses = match raw.max_uses {
        PatchField::Missing | PatchField::Null => None,
        PatchField::Value(n) if n >= 1 => Some(n),
        PatchField::Value(_) => return wire_admission::invalid_input(),
    };

    let now_ms = deps.clock.now_unix_millis();
    let req = InviteCreateRequest {
        workspace_id,
        conversation_id,
        expires_at,
        max_uses,
    };
    match deps.store.create_invite(&actor, req, now_ms).await {
        Ok(Ok(record)) => (StatusCode::CREATED, Json(InviteLinkDto::from_record(record))).into_response(),
        Ok(Err(refusal)) => manage_refusal_response(refusal),
        Err(cause) => logged_500(cause, "create invite link failed"),
    }
}

#[derive(Debug, Deserialize, Validate)]
struct UpdateInviteRaw {
    #[serde(default)]
    #[garde(skip)]
    expires_at: PatchField<i64>,
    #[serde(default)]
    #[garde(skip)]
    max_uses: PatchField<i64>,
}

async fn update_invite<S, C>(
    State(deps): State<InviteLinksDeps<S, C>>,
    Extension(actor): Extension<UserId>,
    Path((workspace_id_raw, invite_id)): Path<(String, String)>,
    body: Result<ValidatedJson<UpdateInviteRaw>, ValidatedJsonRejection>,
) -> Response
where
    S: InviteLinkStore,
    C: SessionClock,
{
    let Ok(workspace_id) = WorkspaceId::parse(workspace_id_raw) else {
        return json_error(StatusCode::NOT_FOUND, "workspace not found");
    };
    let raw = match body {
        Ok(ValidatedJson(raw)) => raw,
        Err(rejection) => return rejection.into_response(),
    };
    if matches!(raw.expires_at, PatchField::Missing) && matches!(raw.max_uses, PatchField::Missing) {
        return wire_admission::invalid_input();
    }

    let expires_at = match raw.expires_at {
        PatchField::Missing => InviteFieldEdit::Unchanged,
        PatchField::Null => InviteFieldEdit::Clear,
        PatchField::Value(ts) if ts > 0 => InviteFieldEdit::Set(ts),
        PatchField::Value(_) => return wire_admission::invalid_input(),
    };
    let max_uses = match raw.max_uses {
        PatchField::Missing => InviteFieldEdit::Unchanged,
        PatchField::Null => InviteFieldEdit::Clear,
        PatchField::Value(n) if n >= 1 => InviteFieldEdit::Set(n),
        PatchField::Value(_) => return wire_admission::invalid_input(),
    };

    let now_ms = deps.clock.now_unix_millis();
    let patch = InvitePatch {
        expires_at,
        max_uses,
    };
    match deps
        .store
        .update_invite(&actor, &workspace_id, &invite_id, patch, now_ms)
        .await
    {
        Ok(Ok(record)) => Json(InviteLinkDto::from_record(record)).into_response(),
        Ok(Err(refusal)) => manage_refusal_response(refusal),
        Err(cause) => logged_500(cause, "update invite link failed"),
    }
}

async fn revoke_invite<S, C>(
    State(deps): State<InviteLinksDeps<S, C>>,
    Extension(actor): Extension<UserId>,
    Path((workspace_id_raw, invite_id)): Path<(String, String)>,
) -> Response
where
    S: InviteLinkStore,
    C: SessionClock,
{
    let Ok(workspace_id) = WorkspaceId::parse(workspace_id_raw) else {
        return json_error(StatusCode::NOT_FOUND, "workspace not found");
    };
    let now_ms = deps.clock.now_unix_millis();
    match deps
        .store
        .revoke_invite(&actor, &workspace_id, &invite_id, now_ms)
        .await
    {
        Ok(Ok(record)) => Json(InviteLinkDto::from_record(record)).into_response(),
        Ok(Err(refusal)) => manage_refusal_response(refusal),
        Err(cause) => logged_500(cause, "revoke invite link failed"),
    }
}

async fn accept_invite<S, C>(
    State(deps): State<InviteLinksDeps<S, C>>,
    Extension(actor): Extension<UserId>,
    Path(code_raw): Path<String>,
) -> Response
where
    S: InviteLinkStore,
    C: SessionClock,
{
    let Ok(code) = InviteCode::parse(&code_raw) else {
        return invite_failure_response(InviteFailure::NotFound);
    };
    let now_ms = deps.clock.now_unix_millis();
    match deps.store.accept_invite(&actor, &code, now_ms).await {
        Ok(Ok(accepted)) => {
            announce_invite_acceptance(&deps.hub, &actor, &accepted);
            Json(InviteAcceptResponseDto::from_acceptance(&accepted)).into_response()
        }
        Ok(Err(failure)) => invite_failure_response(failure),
        Err(cause) => logged_500(cause, "accept invite link failed"),
    }
}

// ===========================================================================
// Public preview + static HTML landing page
// ===========================================================================

fn client_rate_key(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| raw.split(',').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            headers
                .get("x-real-ip")
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("direct")
        .to_owned()
}

async fn preview_invite<S, C>(
    State(state): State<PublicState<S, C>>,
    headers: HeaderMap,
    Path(code_raw): Path<String>,
) -> Response
where
    S: InviteLinkStore,
    C: SessionClock,
{
    if !state.rate_limiter.admit(&client_rate_key(&headers)) {
        return coded_error(
            StatusCode::TOO_MANY_REQUESTS,
            "too many invite requests; try again later",
            "rate_limited",
        );
    }
    let Ok(code) = InviteCode::parse(&code_raw) else {
        return invite_failure_response(InviteFailure::NotFound);
    };
    let now_ms = state.deps.clock.now_unix_millis();
    match state.deps.store.preview_invite(&code, now_ms).await {
        Ok(Ok(preview)) => Json(InvitePreviewDto::from_preview(
            preview,
            state.deps.signup_enabled,
        ))
        .into_response(),
        Ok(Err(failure)) => invite_failure_response(failure),
        Err(cause) => logged_500(cause, "preview invite link failed"),
    }
}

async fn invite_landing_page<S, C>(
    State(state): State<PublicState<S, C>>,
    headers: HeaderMap,
    Path(code_raw): Path<String>,
) -> Response
where
    S: InviteLinkStore,
    C: SessionClock,
{
    if !state.rate_limiter.admit(&client_rate_key(&headers)) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Html(render_error_html(
                "Too many requests",
                "Please wait a moment and try opening this invite link again.",
            )),
        )
            .into_response();
    }
    let Ok(code) = InviteCode::parse(&code_raw) else {
        return (
            StatusCode::NOT_FOUND,
            Html(render_error_html(
                "Invite link not found",
                "This invite link is invalid or has expired.",
            )),
        )
            .into_response();
    };
    let now_ms = state.deps.clock.now_unix_millis();
    match state.deps.store.preview_invite(&code, now_ms).await {
        Ok(Ok(preview)) => {
            let origin = resolve_public_origin(&headers, state.deps.fallback_origin.as_deref());
            Html(render_invite_html(&preview, origin.as_deref())).into_response()
        }
        Ok(Err(failure)) => {
            let status = match failure {
                InviteFailure::NotFound => StatusCode::NOT_FOUND,
                _ => StatusCode::GONE,
            };
            let (title, subtitle) = match failure {
                InviteFailure::NotFound => (
                    "Invite link not found",
                    "Check that you copied the full link or ask the sender for a new one.",
                ),
                InviteFailure::Revoked => (
                    "Invite link revoked",
                    "This invite link has been revoked by a project admin.",
                ),
                InviteFailure::Expired => (
                    "Invite link expired",
                    "This invite link is no longer valid. Ask for a fresh link.",
                ),
                InviteFailure::Exhausted => (
                    "Invite limit reached",
                    "This invite link has reached its maximum number of uses.",
                ),
                InviteFailure::TargetUnavailable => (
                    "Target unavailable",
                    "The project or channel for this invite is no longer active.",
                ),
            };
            (status, Html(render_error_html(title, subtitle))).into_response()
        }
        Err(cause) => logged_500(cause, "render invite landing page failed"),
    }
}

fn sanitize_host_header(raw: &str) -> Option<String> {
    let trimmed = raw.split(',').next()?.trim();
    if trimmed.is_empty() || trimmed.len() > 255 {
        return None;
    }
    let valid = trimmed.bytes().all(|b| {
        b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']')
    });
    if !valid {
        return None;
    }
    Some(trimmed.to_owned())
}

fn is_loopback_host_header(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    let without_port = if lower.starts_with('[') {
        lower.split(']').next().unwrap_or(&lower)
    } else {
        lower.split(':').next().unwrap_or(&lower)
    };
    matches!(without_port, "localhost" | "127.0.0.1" | "[::1" | "::1")
}

fn resolve_public_origin(headers: &HeaderMap, fallback: Option<&str>) -> Option<String> {
    let raw_host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get("host"))
        .and_then(|v| v.to_str().ok())
        .and_then(sanitize_host_header);

    if let Some(host) = raw_host {
        let proto = headers
            .get("x-forwarded-proto")
            .and_then(|v| v.to_str().ok())
            .and_then(|raw| raw.split(',').next())
            .map(str::trim)
            .filter(|p| matches!(*p, "http" | "https"))
            .unwrap_or_else(|| {
                if is_loopback_host_header(&host) {
                    "http"
                } else {
                    "https"
                }
            });
        return Some(format!("{proto}://{host}"));
    }
    fallback.map(str::to_owned)
}

fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn percent_encode_query_value(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn render_invite_html(preview: &InvitePreview, origin: Option<&str>) -> String {
    let code = preview.code.as_str();
    let deep_link = match origin {
        Some(orig) => format!(
            "silverhand://invite?server={}&code={}",
            percent_encode_query_value(orig),
            percent_encode_query_value(code),
        ),
        None => format!("silverhand://invite?code={}", percent_encode_query_value(code)),
    };
    let share_url = match origin {
        Some(orig) => format!("{orig}/invite/{code}"),
        None => format!("/invite/{code}"),
    };
    let server_host = origin
        .and_then(|o| o.split("://").nth(1))
        .unwrap_or("Silverhand");

    let (badge, headline, context_line) = match (preview.scope_kind, &preview.conversation_title) {
        (InviteScopeKind::Conversation, Some(title)) => (
            "Channel Invite",
            format!("# {title}"),
            format!("in {}", preview.workspace_name),
        ),
        _ => (
            "Project Invite",
            preview.workspace_name.clone(),
            server_host.to_owned(),
        ),
    };

    let inviter_html = match &preview.inviter_display_name {
        Some(name) if !name.trim().is_empty() => format!(
            r#"<p class="inviter">Invited by <strong>{}</strong></p>"#,
            escape_html(name)
        ),
        _ => String::new(),
    };

    let esc_title = escape_html(&headline);
    let esc_context = escape_html(&context_line);
    let esc_badge = escape_html(badge);
    let esc_server = escape_html(server_host);
    let esc_deep = escape_html(&deep_link);
    let esc_share = escape_html(&share_url);

    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Join {esc_title} · Silverhand</title>
<style>
  :root {{
    color-scheme: light dark;
    --bg: #f6f6f7;
    --card: #ffffff;
    --border: rgba(15, 23, 42, 0.1);
    --fg: #111827;
    --muted: #6b7280;
    --accent: #111827;
    --accent-fg: #ffffff;
    --btn-secondary: #f3f4f6;
  }}
  @media (prefers-color-scheme: dark) {{
    :root {{
      --bg: #0f1115;
      --card: #171a21;
      --border: rgba(255, 255, 255, 0.1);
      --fg: #f3f4f6;
      --muted: #9ca3af;
      --accent: #f3f4f6;
      --accent-fg: #111827;
      --btn-secondary: #222631;
    }}
  }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 24px;
    background: var(--bg);
    color: var(--fg);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
    -webkit-font-smoothing: antialiased;
  }}
  .card {{
    width: 100%;
    max-width: 420px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 16px;
    padding: 28px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.08);
  }}
  .badge {{
    display: inline-block;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--muted);
    margin-bottom: 10px;
  }}
  h1 {{
    margin: 0 0 6px;
    font-size: 22px;
    line-height: 1.25;
    word-break: break-word;
  }}
  .context {{
    margin: 0 0 16px;
    font-size: 14px;
    color: var(--muted);
  }}
  .inviter {{
    margin: 0 0 22px;
    font-size: 14px;
    color: var(--muted);
  }}
  .inviter strong {{ color: var(--fg); font-weight: 600; }}
  .actions {{
    display: flex;
    flex-direction: column;
    gap: 10px;
  }}
  .btn {{
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 42px;
    border-radius: 10px;
    font-size: 14px;
    font-weight: 600;
    text-decoration: none;
    border: 1px solid transparent;
    cursor: pointer;
  }}
  .btn-primary {{
    background: var(--accent);
    color: var(--accent-fg);
  }}
  .btn-secondary {{
    background: var(--btn-secondary);
    color: var(--fg);
    border-color: var(--border);
  }}
  .meta {{
    margin-top: 18px;
    padding-top: 14px;
    border-top: 1px solid var(--border);
    font-size: 12px;
    color: var(--muted);
    display: flex;
    justify-content: space-between;
    gap: 12px;
  }}
  .hint {{
    margin: 12px 0 0;
    font-size: 12px;
    line-height: 1.5;
    color: var(--muted);
  }}
</style>
</head>
<body>
  <main class="card">
    <div class="badge">{esc_badge}</div>
    <h1>{esc_title}</h1>
    <p class="context">{esc_context}</p>
    {inviter_html}
    <div class="actions">
      <a class="btn btn-primary" id="open-app" href="{esc_deep}">Open in Silverhand</a>
      <button class="btn btn-secondary" id="copy-link" type="button" data-url="{esc_share}">Copy Invite Link</button>
    </div>
    <p class="hint">If Silverhand didn&rsquo;t open automatically, copy this link and choose <strong>Join via invite link</strong> inside the app.</p>
    <div class="meta">
      <span>Silverhand</span>
      <span>{esc_server}</span>
    </div>
  </main>
  <script>
    (function () {{
      var btn = document.getElementById('copy-link');
      if (!btn) return;
      var url = window.location.href || btn.getAttribute('data-url') || '';
      btn.addEventListener('click', function () {{
        if (navigator.clipboard && navigator.clipboard.writeText) {{
          navigator.clipboard.writeText(url).then(function () {{
            btn.textContent = 'Copied';
            setTimeout(function () {{ btn.textContent = 'Copy Invite Link'; }}, 1800);
          }}).catch(function () {{}});
        }}
      }});
    }})();
  </script>
</body>
</html>"#
    )
}

fn render_error_html(title: &str, subtitle: &str) -> String {
    let esc_title = escape_html(title);
    let esc_sub = escape_html(subtitle);
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{esc_title} · Silverhand</title>
<style>
  :root {{
    color-scheme: light dark;
    --bg: #f6f6f7;
    --card: #ffffff;
    --border: rgba(15, 23, 42, 0.1);
    --fg: #111827;
    --muted: #6b7280;
  }}
  @media (prefers-color-scheme: dark) {{
    :root {{
      --bg: #0f1115;
      --card: #171a21;
      --border: rgba(255, 255, 255, 0.1);
      --fg: #f3f4f6;
      --muted: #9ca3af;
    }}
  }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 24px;
    background: var(--bg);
    color: var(--fg);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
  }}
  .card {{
    width: 100%;
    max-width: 400px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 16px;
    padding: 28px;
  }}
  h1 {{ margin: 0 0 8px; font-size: 20px; }}
  p {{ margin: 0; font-size: 14px; line-height: 1.5; color: var(--muted); }}
</style>
</head>
<body>
  <main class="card">
    <h1>{esc_title}</h1>
    <p>{esc_sub}</p>
  </main>
</body>
</html>"#
    )
}

// ===========================================================================
// Wire DTOs
// ===========================================================================

#[derive(Serialize)]
struct InviteLinkDto {
    id: String,
    code: String,
    scope_kind: &'static str,
    workspace_id: String,
    conversation_id: Option<String>,
    created_by_user_id: Option<String>,
    created_by_display_name: Option<String>,
    max_uses: Option<i64>,
    use_count: i64,
    expires_at: Option<i64>,
    revoked_at: Option<i64>,
    created_at: i64,
    updated_at: i64,
}

impl InviteLinkDto {
    fn from_record(r: InviteLinkRecord) -> Self {
        Self {
            id: r.id,
            code: r.code.as_str().to_owned(),
            scope_kind: r.scope_kind.as_str(),
            workspace_id: r.workspace_id.as_str().to_owned(),
            conversation_id: r.conversation_id.map(|c| c.as_str().to_owned()),
            created_by_user_id: r.created_by_user_id.map(|u| u.as_str().to_owned()),
            created_by_display_name: r.created_by_display_name,
            max_uses: r.max_uses,
            use_count: r.use_count,
            expires_at: r.expires_at,
            revoked_at: r.revoked_at,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

#[derive(Serialize)]
struct InviteLinksListDto {
    invites: Vec<InviteLinkDto>,
}

#[derive(Serialize)]
struct InvitePreviewWorkspaceDto {
    id: String,
    name: String,
}

#[derive(Serialize)]
struct InvitePreviewConversationDto {
    id: String,
    title: String,
    visibility: String,
}

#[derive(Serialize)]
struct InvitePreviewInviterDto {
    display_name: String,
}

#[derive(Serialize)]
struct InvitePreviewDto {
    code: String,
    scope_kind: &'static str,
    workspace: InvitePreviewWorkspaceDto,
    conversation: Option<InvitePreviewConversationDto>,
    inviter: Option<InvitePreviewInviterDto>,
    expires_at: Option<i64>,
    max_uses: Option<i64>,
    use_count: i64,
    signup_enabled: bool,
}

impl InvitePreviewDto {
    fn from_preview(p: InvitePreview, signup_enabled: bool) -> Self {
        let conversation = match (p.conversation_id, p.conversation_title, p.conversation_visibility) {
            (Some(id), Some(title), Some(visibility)) => Some(InvitePreviewConversationDto {
                id: id.as_str().to_owned(),
                title,
                visibility,
            }),
            _ => None,
        };
        let inviter = p
            .inviter_display_name
            .filter(|s| !s.trim().is_empty())
            .map(|display_name| InvitePreviewInviterDto { display_name });
        Self {
            code: p.code.as_str().to_owned(),
            scope_kind: p.scope_kind.as_str(),
            workspace: InvitePreviewWorkspaceDto {
                id: p.workspace_id.as_str().to_owned(),
                name: p.workspace_name,
            },
            conversation,
            inviter,
            expires_at: p.expires_at,
            max_uses: p.max_uses,
            use_count: p.use_count,
            signup_enabled,
        }
    }
}

#[derive(Serialize)]
pub(crate) struct InviteJoinedSummaryDto {
    pub(crate) scope_kind: &'static str,
    pub(crate) workspace_id: String,
    pub(crate) conversation_id: Option<String>,
}

impl InviteJoinedSummaryDto {
    pub(crate) fn from_acceptance(a: &InviteAcceptance) -> Self {
        Self {
            scope_kind: a.scope_kind.as_str(),
            workspace_id: a.workspace_id.as_str().to_owned(),
            conversation_id: a.conversation_id.as_ref().map(|c| c.as_str().to_owned()),
        }
    }
}

#[derive(Serialize)]
struct InviteAcceptResponseDto {
    scope_kind: &'static str,
    workspace_id: String,
    conversation_id: Option<String>,
    already_member: bool,
    workspace_enrolled: bool,
    conversation_enrolled: bool,
}

impl InviteAcceptResponseDto {
    fn from_acceptance(a: &InviteAcceptance) -> Self {
        Self {
            scope_kind: a.scope_kind.as_str(),
            workspace_id: a.workspace_id.as_str().to_owned(),
            conversation_id: a.conversation_id.as_ref().map(|c| c.as_str().to_owned()),
            already_member: a.already_member,
            workspace_enrolled: a.workspace_enrolled,
            conversation_enrolled: a.conversation_enrolled,
        }
    }
}
