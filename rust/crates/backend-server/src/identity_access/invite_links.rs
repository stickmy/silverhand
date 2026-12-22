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
        avatar::{AvatarBlobStore, AvatarFetchOutcome, AvatarStorageRefRead, fetch_avatar},
        invite_links::{
            InviteAcceptance, InviteCode, InviteCreateRequest, InviteFailure, InviteFieldEdit,
            InviteLinkRecord, InviteLinkStore, InviteListFilter, InviteManageRefusal, InvitePatch,
            InvitePreview, InviteScopeKind,
        },
    },
};

use crate::{
    foundation::{
        error,
        http_error::{coded_error, json_error, logged_500},
        scope_event_transport::ScopeEventHub,
        wire_admission::{self, ValidatedJson, ValidatedJsonRejection},
        wire_patch::PatchField,
    },
    identity_access::users::serve_avatar,
};

pub const WORKSPACE_INVITES_PATH: &str = "/api/workspaces/{workspace_id}/invites";
pub const WORKSPACE_INVITE_PATH: &str = "/api/workspaces/{workspace_id}/invites/{invite_id}";
pub const INVITE_PREVIEW_PATH: &str = "/api/invites/{code}";
pub const INVITE_AVATAR_PATH: &str = "/api/invites/{code}/avatar";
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
struct PublicState<S, C, Refs, Blob> {
    deps: InviteLinksDeps<S, C>,
    avatar_refs: Refs,
    blobs: Blob,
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
pub fn public_router<S, C, Refs, Blob>(
    deps: InviteLinksDeps<S, C>,
    avatar_refs: Refs,
    blobs: Blob,
) -> Router
where
    S: InviteLinkStore,
    C: SessionClock,
    Refs: AvatarStorageRefRead,
    Blob: AvatarBlobStore,
{
    let state = PublicState {
        deps,
        avatar_refs,
        blobs,
        rate_limiter: Arc::new(IpRateLimiter::new()),
    };
    Router::new()
        .route(INVITE_PREVIEW_PATH, get(preview_invite::<S, C, Refs, Blob>))
        .route(
            INVITE_AVATAR_PATH,
            get(invite_inviter_avatar::<S, C, Refs, Blob>),
        )
        .route(
            INVITE_LANDING_PATH,
            get(invite_landing_page::<S, C, Refs, Blob>),
        )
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

async fn preview_invite<S, C, Refs, Blob>(
    State(state): State<PublicState<S, C, Refs, Blob>>,
    headers: HeaderMap,
    Path(code_raw): Path<String>,
) -> Response
where
    S: InviteLinkStore,
    C: SessionClock,
    Refs: AvatarStorageRefRead,
    Blob: AvatarBlobStore,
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

/// Capability-scoped public inviter avatar fetch (`GET /api/invites/{code}/avatar`).
/// Requires an active, valid invite code — never leaks arbitrary user avatars or user IDs,
/// and automatically stops serving once the invite is revoked or expired.
async fn invite_inviter_avatar<S, C, Refs, Blob>(
    State(state): State<PublicState<S, C, Refs, Blob>>,
    headers: HeaderMap,
    Path(code_raw): Path<String>,
) -> Response
where
    S: InviteLinkStore,
    C: SessionClock,
    Refs: AvatarStorageRefRead,
    Blob: AvatarBlobStore,
{
    if !state.rate_limiter.admit(&client_rate_key(&headers)) {
        return coded_error(
            StatusCode::TOO_MANY_REQUESTS,
            "too many invite requests; try again later",
            "rate_limited",
        );
    }
    let Ok(code) = InviteCode::parse(&code_raw) else {
        return json_error(StatusCode::NOT_FOUND, "avatar not found");
    };
    let now_ms = state.deps.clock.now_unix_millis();
    let preview = match state.deps.store.preview_invite(&code, now_ms).await {
        Ok(Ok(preview)) => preview,
        Ok(Err(_)) => return json_error(StatusCode::NOT_FOUND, "avatar not found"),
        Err(cause) => return logged_500(cause, "resolve invite avatar failed"),
    };
    let Some(user_id) = preview.inviter_user_id else {
        return json_error(StatusCode::NOT_FOUND, "avatar not found");
    };
    match fetch_avatar(&state.avatar_refs, &state.blobs, &user_id).await {
        Ok(AvatarFetchOutcome::Found {
            bytes,
            content_type,
            filename,
        }) => serve_avatar(bytes, content_type, &filename),
        Ok(AvatarFetchOutcome::NotFound) => json_error(StatusCode::NOT_FOUND, "avatar not found"),
        Ok(AvatarFetchOutcome::StorageUnavailable { cause }) => {
            if let Some(failure) = cause {
                tracing::error!(
                    error_chain = %error::describe(&failure),
                    "invite inviter avatar blob read failed"
                );
            } else {
                tracing::error!("invite inviter avatar row points at missing blob");
            }
            (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response()
        }
        Err(cause) => logged_500(cause, "fetch invite inviter avatar failed"),
    }
}

async fn invite_landing_page<S, C, Refs, Blob>(
    State(state): State<PublicState<S, C, Refs, Blob>>,
    headers: HeaderMap,
    Path(code_raw): Path<String>,
) -> Response
where
    S: InviteLinkStore,
    C: SessionClock,
    Refs: AvatarStorageRefRead,
    Blob: AvatarBlobStore,
{
    let (lang, has_accept_lang) = detect_landing_lang(&headers);
    if !state.rate_limiter.admit(&client_rate_key(&headers)) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Html(render_error_html(
                ("Too many requests", "请求过于频繁"),
                ("Please wait a moment and try again.", "请稍候再试。"),
                lang,
                has_accept_lang,
            )),
        )
            .into_response();
    }
    let Ok(code) = InviteCode::parse(&code_raw) else {
        return (
            StatusCode::NOT_FOUND,
            Html(render_error_html(
                ("Invite link not found", "邀请链接不存在"),
                (
                    "This invite link is invalid or has expired.",
                    "该邀请链接无效或已过期。",
                ),
                lang,
                has_accept_lang,
            )),
        )
            .into_response();
    };
    let now_ms = state.deps.clock.now_unix_millis();
    match state.deps.store.preview_invite(&code, now_ms).await {
        Ok(Ok(preview)) => {
            let origin = resolve_public_origin(&headers, state.deps.fallback_origin.as_deref());
            Html(render_invite_html(
                &preview,
                origin.as_deref(),
                lang,
                has_accept_lang,
            ))
            .into_response()
        }
        Ok(Err(failure)) => {
            let status = match failure {
                InviteFailure::NotFound => StatusCode::NOT_FOUND,
                _ => StatusCode::GONE,
            };
            let (title, subtitle) = match failure {
                InviteFailure::NotFound => (
                    ("Invite link not found", "邀请链接不存在"),
                    (
                        "Check that you copied the full link or ask for a new one.",
                        "请确认链接完整，或联系发送者获取新链接。",
                    ),
                ),
                InviteFailure::Revoked => (
                    ("Invite link revoked", "邀请链接已撤销"),
                    ("This invite link has been revoked.", "该邀请链接已被撤销。"),
                ),
                InviteFailure::Expired => (
                    ("Invite link expired", "邀请链接已过期"),
                    (
                        "This invite link is no longer valid. Ask for a new link.",
                        "该邀请链接已失效，请联系发送者获取新链接。",
                    ),
                ),
                InviteFailure::Exhausted => (
                    ("Invite limit reached", "邀请次数已达上限"),
                    (
                        "This invite link has reached its maximum uses.",
                        "该邀请链接已达到最大使用次数。",
                    ),
                ),
                InviteFailure::TargetUnavailable => (
                    ("Target unavailable", "目标不可用"),
                    (
                        "This project or channel is no longer available.",
                        "对应的项目或频道已不可用。",
                    ),
                ),
            };
            (
                status,
                Html(render_error_html(title, subtitle, lang, has_accept_lang)),
            )
                .into_response()
        }
        Err(cause) => logged_500(cause, "render invite landing page failed"),
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum LandingLang {
    En,
    Zh,
}

impl LandingLang {
    fn code(self) -> &'static str {
        match self {
            Self::En => "en",
            Self::Zh => "zh",
        }
    }

    fn html_lang(self) -> &'static str {
        match self {
            Self::En => "en",
            Self::Zh => "zh-CN",
        }
    }

    fn pick<'a>(self, pair: (&'a str, &'a str)) -> &'a str {
        match self {
            Self::En => pair.0,
            Self::Zh => pair.1,
        }
    }
}

/// Detect preferred landing-page language from HTTP `Accept-Language`.
/// Returns `(lang, explicit)` where `explicit` is true when a `zh` or `en` tag was matched.
fn detect_landing_lang(headers: &HeaderMap) -> (LandingLang, bool) {
    let Some(raw) = headers
        .get(axum::http::header::ACCEPT_LANGUAGE)
        .and_then(|v| v.to_str().ok())
    else {
        return (LandingLang::En, false);
    };

    let mut best: Option<(LandingLang, f32)> = None;
    for part in raw.split(',') {
        let mut segments = part.trim().split(';');
        let Some(tag) = segments.next().map(|s| s.trim().to_ascii_lowercase()) else {
            continue;
        };
        if tag.is_empty() {
            continue;
        }
        let lang = if tag == "zh" || tag.starts_with("zh-") {
            LandingLang::Zh
        } else if tag == "en" || tag.starts_with("en-") {
            LandingLang::En
        } else {
            continue;
        };
        let mut q = 1.0_f32;
        for param in segments {
            let trimmed = param.trim();
            if let Some(val) = trimmed
                .strip_prefix("q=")
                .or_else(|| trimmed.strip_prefix("Q="))
                && let Ok(parsed) = val.trim().parse::<f32>()
            {
                q = parsed.clamp(0.0, 1.0);
            }
        }
        if q <= 0.0 {
            continue;
        }
        if best.is_none_or(|(_, best_q)| q > best_q) {
            best = Some((lang, q));
        }
    }
    match best {
        Some((lang, _)) => (lang, true),
        None => (LandingLang::En, false),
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

fn inviter_avatar_url(preview: &InvitePreview) -> Option<String> {
    let rev = preview.inviter_avatar?;
    preview.inviter_user_id.as_ref()?;
    Some(format!(
        "/api/invites/{}/avatar?v={}",
        preview.code.as_str(),
        rev.cache_buster()
    ))
}

fn render_invite_html(
    preview: &InvitePreview,
    origin: Option<&str>,
    lang: LandingLang,
    has_accept_lang: bool,
) -> String {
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

    let (badge_pair, headline_html, title_plain, context_en, context_zh) =
        match (preview.scope_kind, &preview.conversation_title) {
            (InviteScopeKind::Conversation, Some(title)) => {
                let is_private = preview.conversation_visibility.as_deref() == Some("private");
                let glyph = if is_private {
                    r#"<svg class="channel-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="3"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>"#
                } else {
                    r#"<span class="channel-hash" aria-hidden="true">#</span>"#
                };
                (
                    ("Channel Invite", "频道邀请"),
                    format!(r#"{glyph}<span>{}</span>"#, escape_html(title)),
                    format!("#{title}"),
                    format!("in {}", preview.workspace_name),
                    format!("所属项目：{}", preview.workspace_name),
                )
            }
            _ => (
                ("Project Invite", "项目邀请"),
                escape_html(&preview.workspace_name),
                preview.workspace_name.clone(),
                server_host.to_owned(),
                server_host.to_owned(),
            ),
        };

    let inviter_avatar_url = inviter_avatar_url(preview);
    let inviter_html = match &preview.inviter_display_name {
        Some(name) if !name.trim().is_empty() => {
            let esc_name = escape_html(name);
            let avatar_el = match inviter_avatar_url {
                Some(ref url) => format!(
                    r#"<img class="inviter-avatar" src="{}" alt="" />"#,
                    escape_html(url)
                ),
                None => r#"<span class="inviter-avatar inviter-avatar-fallback" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/></svg></span>"#.to_owned(),
            };
            let inviter_en = format!("Invited by {esc_name}");
            let inviter_zh = format!("由 {esc_name} 邀请");
            let initial_inviter = lang.pick((&inviter_en, &inviter_zh));
            format!(
                r#"<div class="inviter">{avatar_el}<span data-i18n-en="{inviter_en}" data-i18n-zh="{inviter_zh}">{initial_inviter}</span></div>"#
            )
        }
        _ => String::new(),
    };

    let html_lang = lang.html_lang();
    let ssr_lang_attr = if has_accept_lang { lang.code() } else { "" };
    let title_en = escape_html(&format!("Join {title_plain} · Silverhand"));
    let title_zh = escape_html(&format!("加入 {title_plain} · Silverhand"));
    let initial_title = lang.pick((&title_en, &title_zh));
    let badge_en = escape_html(badge_pair.0);
    let badge_zh = escape_html(badge_pair.1);
    let initial_badge = lang.pick((&badge_en, &badge_zh));
    let esc_context_en = escape_html(&context_en);
    let esc_context_zh = escape_html(&context_zh);
    let initial_context = lang.pick((&esc_context_en, &esc_context_zh));
    let esc_server = escape_html(server_host);
    let esc_deep = escape_html(&deep_link);
    let esc_share = escape_html(&share_url);

    let open_en = "Open in Silverhand";
    let open_zh = "在 Silverhand 中打开";
    let copy_en = "Copy Invite Link";
    let copy_zh = "复制邀请链接";
    let hint_en = "If Silverhand didn&#39;t open automatically, copy this link and choose Join via invite link in the bottom-left corner of the app.";
    let hint_zh = "如果未自动打开 Silverhand，可复制链接后在应用左下角选择「通过邀请链接加入」。";
    let toggle_label = match lang {
        LandingLang::En => "中文",
        LandingLang::Zh => "EN",
    };

    format!(
        r#"<!doctype html>
<html lang="{html_lang}" data-ssr-lang="{ssr_lang_attr}" data-title-en="{title_en}" data-title-zh="{title_zh}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{initial_title}</title>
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
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Segoe UI", Roboto, sans-serif;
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
  .card-head {{
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 10px;
  }}
  .badge {{
    display: inline-block;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--muted);
  }}
  .lang-toggle {{
    appearance: none;
    background: transparent;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 2px 8px;
    font-size: 12px;
    font-weight: 500;
    color: var(--muted);
    cursor: pointer;
    line-height: 1.5;
  }}
  .lang-toggle:hover {{
    color: var(--fg);
  }}
  h1 {{
    margin: 0 0 6px;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 22px;
    line-height: 1.25;
    word-break: break-word;
  }}
  .channel-glyph {{
    width: 20px;
    height: 20px;
    flex-shrink: 0;
    color: var(--muted);
  }}
  .channel-hash {{
    color: var(--muted);
    font-weight: 600;
  }}
  .context {{
    margin: 0 0 16px;
    font-size: 14px;
    color: var(--muted);
  }}
  .inviter {{
    margin: 0 0 22px;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
    color: var(--muted);
  }}
  .inviter-avatar {{
    width: 22px;
    height: 22px;
    border-radius: 6px;
    object-fit: cover;
    flex-shrink: 0;
  }}
  .inviter-avatar-fallback {{
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--btn-secondary);
    color: var(--muted);
  }}
  .inviter-avatar-fallback svg {{
    width: 13px;
    height: 13px;
  }}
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
    <div class="card-head">
      <div class="badge" data-i18n-en="{badge_en}" data-i18n-zh="{badge_zh}">{initial_badge}</div>
      <button class="lang-toggle" id="lang-toggle" type="button" aria-label="Switch language">{toggle_label}</button>
    </div>
    <h1>{headline_html}</h1>
    <p class="context" data-i18n-en="{esc_context_en}" data-i18n-zh="{esc_context_zh}">{initial_context}</p>
    {inviter_html}
    <div class="actions">
      <a class="btn btn-primary" id="open-app" href="{esc_deep}" data-i18n-en="{open_en}" data-i18n-zh="{open_zh}">{open_initial}</a>
      <button class="btn btn-secondary" id="copy-link" type="button" data-url="{esc_share}" data-i18n-en="{copy_en}" data-i18n-zh="{copy_zh}">{copy_initial}</button>
    </div>
    <p class="hint" data-i18n-en="{hint_en}" data-i18n-zh="{hint_zh}">{hint_initial}</p>
    <div class="meta">
      <span>Silverhand</span>
      <span>{esc_server}</span>
    </div>
  </main>
  <script>
    (function () {{
      var KEY = 'silverhand-invite-lang';
      var root = document.documentElement;
      var toggle = document.getElementById('lang-toggle');
      var copyBtn = document.getElementById('copy-link');
      var copiedTimer = null;
      var currentLang = 'en';

      function detectInitialLang() {{
        try {{
          var saved = localStorage.getItem(KEY);
          if (saved === 'zh' || saved === 'en') return saved;
        }} catch (_) {{}}
        var ssr = root.getAttribute('data-ssr-lang');
        if (ssr === 'zh' || ssr === 'en') return ssr;
        var nav = (navigator.language || (navigator.languages && navigator.languages[0]) || '').toLowerCase();
        return nav.indexOf('zh') === 0 ? 'zh' : 'en';
      }}

      function applyLang(next) {{
        currentLang = next === 'zh' ? 'zh' : 'en';
        root.lang = currentLang === 'zh' ? 'zh-CN' : 'en';
        var titleAttr = root.getAttribute('data-title-' + currentLang);
        if (titleAttr) document.title = titleAttr;
        var nodes = document.querySelectorAll('[data-i18n-en]');
        for (var i = 0; i < nodes.length; i++) {{
          var val = nodes[i].getAttribute('data-i18n-' + currentLang);
          if (val !== null) nodes[i].textContent = val;
        }}
        if (toggle) toggle.textContent = currentLang === 'zh' ? 'EN' : '中文';
      }}

      applyLang(detectInitialLang());

      if (toggle) {{
        toggle.addEventListener('click', function () {{
          var next = currentLang === 'zh' ? 'en' : 'zh';
          try {{ localStorage.setItem(KEY, next); }} catch (_) {{}}
          applyLang(next);
        }});
      }}

      if (copyBtn) {{
        var url = window.location.href || copyBtn.getAttribute('data-url') || '';
        copyBtn.addEventListener('click', function () {{
          if (navigator.clipboard && navigator.clipboard.writeText) {{
            navigator.clipboard.writeText(url).then(function () {{
              if (copiedTimer) clearTimeout(copiedTimer);
              copyBtn.textContent = currentLang === 'zh' ? '已复制' : 'Copied';
              copiedTimer = setTimeout(function () {{
                copyBtn.textContent = copyBtn.getAttribute('data-i18n-' + currentLang) || '';
              }}, 1800);
            }}).catch(function () {{}});
          }}
        }});
      }}
    }})();
  </script>
</body>
</html>"#,
        open_initial = lang.pick((open_en, open_zh)),
        copy_initial = lang.pick((copy_en, copy_zh)),
        hint_initial = lang.pick((hint_en, hint_zh)),
    )
}

fn render_error_html(
    title: (&str, &str),
    subtitle: (&str, &str),
    lang: LandingLang,
    has_accept_lang: bool,
) -> String {
    let html_lang = lang.html_lang();
    let ssr_lang_attr = if has_accept_lang { lang.code() } else { "" };
    let esc_title_en = escape_html(title.0);
    let esc_title_zh = escape_html(title.1);
    let esc_sub_en = escape_html(subtitle.0);
    let esc_sub_zh = escape_html(subtitle.1);
    let initial_title = lang.pick((&esc_title_en, &esc_title_zh));
    let initial_sub = lang.pick((&esc_sub_en, &esc_sub_zh));
    let toggle_label = match lang {
        LandingLang::En => "中文",
        LandingLang::Zh => "EN",
    };

    format!(
        r#"<!doctype html>
<html lang="{html_lang}" data-ssr-lang="{ssr_lang_attr}" data-title-en="{esc_title_en} · Silverhand" data-title-zh="{esc_title_zh} · Silverhand">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{initial_title} · Silverhand</title>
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
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Segoe UI", Roboto, sans-serif;
  }}
  .card {{
    width: 100%;
    max-width: 400px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 16px;
    padding: 28px;
  }}
  .card-head {{
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
  }}
  .lang-toggle {{
    appearance: none;
    background: transparent;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 2px 8px;
    font-size: 12px;
    font-weight: 500;
    color: var(--muted);
    cursor: pointer;
    line-height: 1.5;
    flex-shrink: 0;
  }}
  .lang-toggle:hover {{ color: var(--fg); }}
  h1 {{ margin: 0; font-size: 20px; }}
  p {{ margin: 0; font-size: 14px; line-height: 1.5; color: var(--muted); }}
</style>
</head>
<body>
  <main class="card">
    <div class="card-head">
      <h1 data-i18n-en="{esc_title_en}" data-i18n-zh="{esc_title_zh}">{initial_title}</h1>
      <button class="lang-toggle" id="lang-toggle" type="button" aria-label="Switch language">{toggle_label}</button>
    </div>
    <p data-i18n-en="{esc_sub_en}" data-i18n-zh="{esc_sub_zh}">{initial_sub}</p>
  </main>
  <script>
    (function () {{
      var KEY = 'silverhand-invite-lang';
      var root = document.documentElement;
      var toggle = document.getElementById('lang-toggle');
      var currentLang = 'en';

      function detectInitialLang() {{
        try {{
          var saved = localStorage.getItem(KEY);
          if (saved === 'zh' || saved === 'en') return saved;
        }} catch (_) {{}}
        var ssr = root.getAttribute('data-ssr-lang');
        if (ssr === 'zh' || ssr === 'en') return ssr;
        var nav = (navigator.language || (navigator.languages && navigator.languages[0]) || '').toLowerCase();
        return nav.indexOf('zh') === 0 ? 'zh' : 'en';
      }}

      function applyLang(next) {{
        currentLang = next === 'zh' ? 'zh' : 'en';
        root.lang = currentLang === 'zh' ? 'zh-CN' : 'en';
        var titleAttr = root.getAttribute('data-title-' + currentLang);
        if (titleAttr) document.title = titleAttr;
        var nodes = document.querySelectorAll('[data-i18n-en]');
        for (var i = 0; i < nodes.length; i++) {{
          var val = nodes[i].getAttribute('data-i18n-' + currentLang);
          if (val !== null) nodes[i].textContent = val;
        }}
        if (toggle) toggle.textContent = currentLang === 'zh' ? 'EN' : '中文';
      }}

      applyLang(detectInitialLang());

      if (toggle) {{
        toggle.addEventListener('click', function () {{
          var next = currentLang === 'zh' ? 'en' : 'zh';
          try {{ localStorage.setItem(KEY, next); }} catch (_) {{}}
          applyLang(next);
        }});
      }}
    }})();
  </script>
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
    avatar_url: Option<String>,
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
        let avatar_url = inviter_avatar_url(&p);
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
            .map(|display_name| InvitePreviewInviterDto {
                display_name,
                avatar_url,
            });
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
