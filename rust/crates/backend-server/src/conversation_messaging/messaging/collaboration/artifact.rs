//! HTTP adapters for versioned, multi-file Artifacts (`#task:3383`).
//!
//! Three routers on three distinct auth perimeters:
//! 1. `human_artifacts_router` — behind `require_human_session` (`/api/...`).
//! 2. `agent_artifacts_router` — behind `audit_cli_invocations` + `require_runtime_credential` (`/internal/agents/{aid}/artifacts...`).
//! 3. `artifact_preview_router` — mounted at top level WITHOUT session auth (`/artifacts/t/{ticket}/{*rel_path}`),
//!    authenticating solely via short-lived HMAC-SHA256 `PreviewTicket` and strictly ignoring cookies/bearers.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, Extension, Multipart, Path, Query, State},
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use silverhand_backend_core::{
    conversation_messaging::messaging::{
        AddressRefusal, DeliveryIntent, DirectPairAllocation, TargetAddress,
        collaboration::artifact::{
            ARTIFACT_COMMENTS_MAX_LIMIT, ARTIFACT_MAX_FILE_BYTES, ARTIFACT_MAX_FILES,
            ARTIFACT_MAX_TOTAL_BYTES, ARTIFACT_NOTE_MAX_CHARS, ARTIFACT_TITLE_MAX_CHARS,
            ArtifactAgentSelector, ArtifactChangedFact, ArtifactChangedPublisher,
            ArtifactChangedReason, ArtifactCommentRecord, ArtifactCommentState,
            ArtifactCommentStatus, ArtifactCommentsPageRecord, ArtifactCommentsQuery,
            ArtifactDetailRecord, ArtifactFileInput, ArtifactFileRecord, ArtifactKind,
            ArtifactNoticeWaker, ArtifactStatus, ArtifactStorePort, ArtifactStoreRefusal,
            ArtifactSummaryRecord, ArtifactVersionRecord, ArtifactWriteActor,
            CreateArtifactCommand, CreateArtifactCommentCommand, DeleteArtifactCommentCommand,
            NormalizedRelPath, PreviewTicketKey, PushArtifactVersionCommand, RenameArtifactCommand,
            ResolveArtifactCommentCommand, SetArtifactFollowCommand, SettleArtifactCommand,
            SubmitArtifactReviewCommand, UpdateArtifactCommentCommand, build_preview_csp,
            validate_artifact_title,
        },
    },
    foundation::{
        blob_store::{BlobNamespace, BlobReadOutcome, BlobStore, StoredBlob},
        identity::{AgentId, ConversationId, UserId},
    },
    host_runtime::runtime_credential::RuntimePrincipal,
};
use tokio::io::AsyncWriteExt as _;

use crate::foundation::http_error::{coded_error, json_error, plain_500};
use crate::foundation::wire_admission::ValidatedJson;
use garde::Validate;

pub const HUMAN_CONVERSATION_ARTIFACTS_PATH: &str = "/api/conversations/{id}/artifacts";
pub const HUMAN_ARTIFACT_BY_NUMBER_PATH: &str = "/api/artifacts/by-number";
pub const HUMAN_ARTIFACT_DETAIL_PATH: &str = "/api/artifacts/{id}";
pub const HUMAN_ARTIFACT_VERSIONS_PATH: &str = "/api/artifacts/{id}/versions";
pub const HUMAN_ARTIFACT_FILE_PATH: &str =
    "/api/artifacts/{id}/versions/{version}/files/{*rel_path}";
pub const HUMAN_ARTIFACT_PREVIEW_TICKET_PATH: &str =
    "/api/artifacts/{id}/versions/{version}/preview-ticket";
pub const HUMAN_ARTIFACT_SETTLE_PATH: &str = "/api/artifacts/{id}/settle";
pub const HUMAN_ARTIFACT_COMMENTS_PATH: &str = "/api/artifacts/{id}/comments";
pub const HUMAN_ARTIFACT_COMMENT_PATH: &str = "/api/artifacts/{id}/comments/{comment_id}";
pub const HUMAN_ARTIFACT_COMMENT_RESOLVE_PATH: &str =
    "/api/artifacts/{id}/comments/{comment_id}/resolve";
pub const HUMAN_ARTIFACT_REVIEWS_PATH: &str = "/api/artifacts/{id}/reviews";
pub const HUMAN_ARTIFACT_FOLLOW_PATH: &str = "/api/artifacts/{id}/follow";

pub const INTERNAL_AGENT_ARTIFACTS_LIST_PATH: &str = "/internal/agents/{aid}/artifacts";
pub const INTERNAL_AGENT_ARTIFACTS_PUSH_PATH: &str = "/internal/agents/{aid}/artifacts/push";
pub const INTERNAL_AGENT_ARTIFACTS_DETAIL_PATH: &str = "/internal/agents/{aid}/artifacts/detail";
pub const INTERNAL_AGENT_ARTIFACTS_FILE_PATH: &str = "/internal/agents/{aid}/artifacts/{id}/file";
pub const INTERNAL_AGENT_ARTIFACTS_SETTLE_PATH: &str = "/internal/agents/{aid}/artifacts/settle";
pub const INTERNAL_AGENT_ARTIFACTS_COMMENTS_PATH: &str =
    "/internal/agents/{aid}/artifacts/comments";
pub const INTERNAL_AGENT_ARTIFACTS_COMMENT_PATH: &str = "/internal/agents/{aid}/artifacts/comment";
pub const INTERNAL_AGENT_ARTIFACTS_RESOLVE_PATH: &str = "/internal/agents/{aid}/artifacts/resolve";
pub const INTERNAL_AGENT_ARTIFACTS_FOLLOW_PATH: &str = "/internal/agents/{aid}/artifacts/follow";
pub const INTERNAL_AGENT_ARTIFACTS_UNFOLLOW_PATH: &str =
    "/internal/agents/{aid}/artifacts/unfollow";

pub const PUBLIC_ARTIFACT_PREVIEW_PATH: &str = "/artifacts/t/{ticket}/{*rel_path}";

const MULTIPART_ENVELOPE_MAX_BYTES: usize = ARTIFACT_MAX_TOTAL_BYTES + 2 * 1024 * 1024;
const MULTIPART_TEXT_FIELD_MAX_BYTES: usize = 1024 * 1024;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[allow(clippy::result_large_err)]
fn mint_artifact_id() -> Result<String, Response> {
    let mut bytes = [0u8; 12];
    getrandom::fill(&mut bytes).map_err(|_| plain_500())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

#[cfg(test)]
fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn infer_content_type(rel_path: &str, declared: Option<&str>) -> String {
    let lower = rel_path.to_ascii_lowercase();
    if lower.ends_with(".html") || lower.ends_with(".htm") {
        return "text/html; charset=utf-8".to_owned();
    }
    if lower.ends_with(".md") || lower.ends_with(".markdown") {
        return "text/markdown; charset=utf-8".to_owned();
    }
    if lower.ends_with(".css") {
        return "text/css; charset=utf-8".to_owned();
    }
    if lower.ends_with(".js") || lower.ends_with(".mjs") {
        return "application/javascript; charset=utf-8".to_owned();
    }
    if lower.ends_with(".json") {
        return "application/json; charset=utf-8".to_owned();
    }
    if lower.ends_with(".svg") {
        return "image/svg+xml".to_owned();
    }
    if lower.ends_with(".png") {
        return "image/png".to_owned();
    }
    if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        return "image/jpeg".to_owned();
    }
    if lower.ends_with(".webp") {
        return "image/webp".to_owned();
    }
    if lower.ends_with(".gif") {
        return "image/gif".to_owned();
    }
    if lower.ends_with(".pdf") {
        return "application/pdf".to_owned();
    }
    if lower.ends_with(".woff2") {
        return "font/woff2".to_owned();
    }
    if lower.ends_with(".woff") {
        return "font/woff".to_owned();
    }
    if lower.ends_with(".ttf") {
        return "font/ttf".to_owned();
    }
    if lower.ends_with(".txt") {
        return "text/plain; charset=utf-8".to_owned();
    }
    if lower.ends_with(".csv") {
        return "text/csv; charset=utf-8".to_owned();
    }
    if lower.ends_with(".wasm") {
        return "application/wasm".to_owned();
    }
    if let Some(raw) = declared {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && trimmed != "application/octet-stream" {
            return trimmed.to_owned();
        }
    }
    "application/octet-stream".to_owned()
}

fn blob_put_mime(content_type: &str) -> &str {
    content_type
        .split(';')
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("application/octet-stream")
}

pub(crate) fn changed_event(fact: &ArtifactChangedFact) -> Value {
    json!({
        "artifact_id": fact.artifact_id,
        "artifact_number": fact.artifact_number,
        "home_conversation_id": fact.home_conversation_id.as_str(),
        "current_version": fact.current_version,
        "status": fact.status.as_str(),
        "reason": fact.reason.as_str(),
    })
}

fn summary_json(s: &ArtifactSummaryRecord) -> Value {
    json!({
        "id": s.id,
        "workspace_id": s.workspace_id.as_ref().map(|w| w.as_str()),
        "artifact_number": s.artifact_number,
        "home_conversation_id": s.home_conversation_id.as_str(),
        "thread_root_id": s.thread_root_id,
        "title": s.title,
        "status": s.status.as_str(),
        "current_version": s.current_version,
        "entry_path": s.entry_path,
        "kind": s.kind.as_str(),
        "file_count": s.file_count,
        "total_bytes": s.total_bytes,
        "creator": {
            "kind": s.creator.kind.as_str(),
            "id": s.creator.id,
            "name": s.creator.name,
        },
        "settled_at": s.settled_at,
        "settled_version": s.settled_version,
        "open_comment_count": s.open_comment_count,
        "has_unread": s.has_unread,
        "unread_mention_count": s.unread_mention_count,
        "has_new_version": s.has_new_version,
        "created_at": s.created_at,
        "updated_at": s.updated_at,
    })
}

fn comment_json(c: &ArtifactCommentRecord) -> Value {
    let anchor = c
        .anchor_json
        .as_deref()
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok());
    json!({
        "id": c.id,
        "artifact_id": c.artifact_id,
        "comment_seq": c.comment_seq,
        "version": c.version,
        "parent_comment_id": c.parent_comment_id,
        "review_id": c.review_id,
        "anchor": anchor,
        "body": c.body,
        "attachment_ids": c.attachment_ids,
        "state": c.state.as_str(),
        "status": c.status.as_str(),
        "author": {
            "kind": c.author.kind.as_str(),
            "id": c.author.id,
            "name": c.author.name,
        },
        "resolved_at": c.resolved_at,
        "resolved_version": c.resolved_version,
        "resolved_by": c.resolved_by.as_ref().map(|a| json!({
            "kind": a.kind.as_str(),
            "id": a.id,
            "name": a.name,
        })),
        "created_at": c.created_at,
        "updated_at": c.updated_at,
    })
}

fn comments_page_json(p: &ArtifactCommentsPageRecord) -> Value {
    json!({
        "artifact_id": p.artifact_id,
        "artifact_number": p.artifact_number,
        "current_version": p.current_version,
        "comments": p.comments.iter().map(comment_json).collect::<Vec<_>>(),
        "drafts": p.drafts.iter().map(comment_json).collect::<Vec<_>>(),
        "open_comment_count": p.open_comment_count,
        "following": p.following,
        "has_more": p.has_more,
        "next_after_seq": p.next_after_seq,
    })
}

fn version_json(v: &ArtifactVersionRecord) -> Value {
    json!({
        "version": v.version,
        "entry_path": v.entry_path,
        "kind": v.kind.as_str(),
        "note": v.note,
        "file_count": v.file_count,
        "total_bytes": v.total_bytes,
        "created_by": {
            "kind": v.created_by.kind.as_str(),
            "id": v.created_by.id,
            "name": v.created_by.name,
        },
        "created_at": v.created_at,
    })
}

fn file_json(f: &ArtifactFileRecord) -> Value {
    json!({
        "rel_path": f.rel_path,
        "content_type": f.content_type,
        "size": f.size,
        "sha256": f.sha256,
    })
}

fn detail_json(d: &ArtifactDetailRecord) -> Value {
    let mut obj = summary_json(&d.summary);
    if let Some(map) = obj.as_object_mut() {
        map.insert(
            "versions".to_owned(),
            Value::Array(d.versions.iter().map(version_json).collect()),
        );
        map.insert("files_version".to_owned(), json!(d.files_version));
        map.insert(
            "files".to_owned(),
            Value::Array(d.files.iter().map(file_json).collect()),
        );
        map.insert(
            "followers".to_owned(),
            Value::Array(
                d.followers
                    .iter()
                    .map(|f| {
                        json!({
                            "kind": f.kind.as_str(),
                            "id": f.id,
                            "name": f.name,
                        })
                    })
                    .collect(),
            ),
        );
    }
    obj
}

fn refusal_response(err: ArtifactStoreRefusal) -> Response {
    match err {
        ArtifactStoreRefusal::NotFound => {
            coded_error(StatusCode::NOT_FOUND, "artifact not found", "not_found")
        }
        ArtifactStoreRefusal::CommentNotFound => {
            coded_error(StatusCode::NOT_FOUND, "comment not found", "comment_not_found")
        }
        ArtifactStoreRefusal::Forbidden => {
            coded_error(StatusCode::FORBIDDEN, "forbidden", "forbidden")
        }
        ArtifactStoreRefusal::ReadOnly => coded_error(
            StatusCode::FORBIDDEN,
            "conversation is read-only",
            "conversation_read_only",
        ),
        ArtifactStoreRefusal::InvalidInput(msg) => {
            coded_error(StatusCode::BAD_REQUEST, msg, "validation_error")
        }
        ArtifactStoreRefusal::TooManyFiles { max } => coded_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("artifact exceeds maximum of {max} files"),
            "artifact_too_many_files",
        ),
        ArtifactStoreRefusal::TotalBytesTooLarge { max } => coded_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("artifact exceeds maximum total size of {max} bytes"),
            "artifact_too_large",
        ),
        ArtifactStoreRefusal::ArtifactSettled { current_version } => (
            StatusCode::CONFLICT,
            Json(json!({
                "error": format!("artifact is settled at v{current_version}; reopen before pushing"),
                "code": "artifact_settled",
                "details": { "current_version": current_version },
            })),
        )
            .into_response(),
        ArtifactStoreRefusal::BaseVersionConflict {
            expected_version,
            current_version,
            conflicting_files,
        } => {
            if expected_version == 0 {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({
                        "error": format!(
                            "base_version is required when updating an artifact (current version is v{current_version}); pass --base-version <n>: the version this edit started from (`silverhand artifact read` shows current_version)"
                        ),
                        "code": "artifact_base_required",
                        "details": {
                            "current_version": current_version,
                        },
                    })),
                )
                    .into_response();
            }
            let conflict_hint = if conflicting_files.is_empty() {
                String::new()
            } else {
                format!(" (conflicting files: {})", conflicting_files.join(", "))
            };
            (
                StatusCode::CONFLICT,
                Json(json!({
                    "error": format!(
                        "artifact has advanced to v{current_version} (expected base_version v{expected_version}){conflict_hint}; move local edits aside or pull into a clean directory (`silverhand artifact pull`), then merge and push again"
                    ),
                    "code": "artifact_conflict",
                    "details": {
                        "expected_version": expected_version,
                        "current_version": current_version,
                        "conflicting_files": conflicting_files,
                    },
                })),
            )
                .into_response()
        }
        ArtifactStoreRefusal::FreshnessHold {
            artifact_number,
            unread_count,
            unread_comments,
        } => (
            StatusCode::CONFLICT,
            Json(json!({
                "error": format!(
                    "artifact #{artifact_number} has {unread_count} unread review comment(s); run `silverhand artifact comments '#artifact:{artifact_number}'` before pushing"
                ),
                "code": "artifact_stale",
                "details": {
                    "artifact_number": artifact_number,
                    "unread_count": unread_count,
                    "unread_comments": unread_comments.iter().map(|c| json!({
                        "id": c.id,
                        "comment_seq": c.comment_seq,
                        "version": c.version,
                        "author_name": c.author_name,
                        "body_excerpt": c.body_excerpt,
                        "anchor_summary": c.anchor_summary,
                        "created_at": c.created_at,
                    })).collect::<Vec<_>>(),
                },
            })),
        )
            .into_response(),
        ArtifactStoreRefusal::Persistence(cause) => {
            tracing::error!(
                error_chain = crate::foundation::safe_log_field::safe_display(
                    &crate::foundation::error::describe(&cause)
                ),
                "artifact persistence failure"
            );
            plain_500()
        }
    }
}

fn address_refusal_response(refusal: AddressRefusal) -> Response {
    let (status, message, code) = match refusal {
        AddressRefusal::Malformed => (
            StatusCode::BAD_REQUEST,
            "target does not match a valid delivery address",
            "target_malformed",
        ),
        AddressRefusal::SelfPair => (
            StatusCode::BAD_REQUEST,
            "a direct message needs another participant",
            "self_direct_pair",
        ),
        AddressRefusal::DirectMessageScope => (
            StatusCode::FORBIDDEN,
            "conversation-scoped agents cannot use DMs",
            "direct_message_scope_forbidden",
        ),
        AddressRefusal::Unresolved => (
            StatusCode::NOT_FOUND,
            "target names no stream you can use",
            "target_unresolved",
        ),
        AddressRefusal::ThreadNotInTarget => (
            StatusCode::NOT_FOUND,
            "target names no reply cluster of that conversation",
            "thread_not_in_target",
        ),
    };
    coded_error(status, message, code)
}

#[derive(Deserialize)]
struct ManifestReuseEntry {
    rel_path: String,
    sha256: String,
    #[serde(default)]
    content_type: Option<String>,
}

struct SpooledUploadFile {
    rel_path: NormalizedRelPath,
    content_type: String,
    size: usize,
    sha256: String,
    temp_file: tempfile::NamedTempFile,
}

struct ParsedPushMultipart {
    target: Option<String>,
    artifact_id: Option<String>,
    artifact_number: Option<i64>,
    base_version: Option<i64>,
    title: Option<String>,
    entry_path: Option<String>,
    note: String,
    thread_root_id: Option<String>,
    source_message_id: Option<String>,
    single_file_mode: bool,
    reused_manifest: Vec<ManifestReuseEntry>,
    deleted_paths: Vec<NormalizedRelPath>,
    uploaded_files: Vec<SpooledUploadFile>,
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

#[allow(clippy::result_large_err)]
async fn read_capped_text_field(
    mut field: axum::extract::multipart::Field<'_>,
    name: &str,
) -> Result<String, Response> {
    let mut buf = Vec::new();
    while let Some(chunk) = field.chunk().await.map_err(|e| {
        coded_error(
            StatusCode::BAD_REQUEST,
            format!("invalid text field '{name}': {e}"),
            "validation_error",
        )
    })? {
        if buf.len().saturating_add(chunk.len()) > MULTIPART_TEXT_FIELD_MAX_BYTES {
            return Err(coded_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                format!("text field '{name}' exceeds maximum size"),
                "validation_error",
            ));
        }
        buf.extend_from_slice(&chunk);
    }
    String::from_utf8(buf).map_err(|_| {
        coded_error(
            StatusCode::BAD_REQUEST,
            format!("text field '{name}' must be valid UTF-8"),
            "validation_error",
        )
    })
}

#[allow(clippy::result_large_err)]
async fn parse_push_multipart(mut multipart: Multipart) -> Result<ParsedPushMultipart, Response> {
    let mut target = None;
    let mut artifact_id = None;
    let mut artifact_number = None;
    let mut base_version = None;
    let mut title = None;
    let mut entry_path = None;
    let mut note = String::new();
    let mut thread_root_id = None;
    let mut source_message_id = None;
    let mut single_file_mode = false;
    let mut reused_manifest = Vec::new();
    let mut deleted_paths: Vec<NormalizedRelPath> = Vec::new();
    let mut uploaded_files: Vec<SpooledUploadFile> = Vec::new();
    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut total_bytes: usize = 0;

    while let Some(mut field) = multipart.next_field().await.map_err(|e| {
        coded_error(
            StatusCode::BAD_REQUEST,
            format!("invalid multipart: {e}"),
            "validation_error",
        )
    })? {
        let name = field.name().unwrap_or("").to_owned();
        if name == "file" || name == "files" {
            let raw_path = field.file_name().map(str::to_owned).ok_or_else(|| {
                coded_error(
                    StatusCode::BAD_REQUEST,
                    "file part missing filename",
                    "validation_error",
                )
            })?;
            let rel_path = NormalizedRelPath::parse(&raw_path)
                .map_err(|e| coded_error(StatusCode::BAD_REQUEST, e, "validation_error"))?;
            if !seen_paths.insert(rel_path.as_str().to_owned()) {
                return Err(coded_error(
                    StatusCode::BAD_REQUEST,
                    format!("duplicate file path '{}'", rel_path.as_str()),
                    "validation_error",
                ));
            }
            if uploaded_files.len() >= ARTIFACT_MAX_FILES {
                return Err(coded_error(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    format!("artifact exceeds maximum of {ARTIFACT_MAX_FILES} files"),
                    "artifact_too_many_files",
                ));
            }
            let declared_ct = field.content_type().map(str::to_owned);
            let temp_file = tempfile::NamedTempFile::new().map_err(|_| plain_500())?;
            let mut async_file = tokio::fs::File::from_std(
                temp_file.reopen().map_err(|_| plain_500())?,
            );
            let mut hasher = Sha256::new();
            let mut part_bytes: usize = 0;
            while let Some(chunk) = field.chunk().await.map_err(|e| {
                coded_error(
                    StatusCode::BAD_REQUEST,
                    format!("failed reading file part: {e}"),
                    "validation_error",
                )
            })? {
                part_bytes = part_bytes.saturating_add(chunk.len());
                if part_bytes > ARTIFACT_MAX_FILE_BYTES {
                    return Err(coded_error(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        format!(
                            "file '{}' exceeds maximum size of {} bytes",
                            rel_path.as_str(),
                            ARTIFACT_MAX_FILE_BYTES
                        ),
                        "artifact_file_too_large",
                    ));
                }
                total_bytes = total_bytes.saturating_add(chunk.len());
                if total_bytes > ARTIFACT_MAX_TOTAL_BYTES {
                    return Err(coded_error(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        format!(
                            "artifact exceeds maximum total size of {ARTIFACT_MAX_TOTAL_BYTES} bytes"
                        ),
                        "artifact_too_large",
                    ));
                }
                hasher.update(&chunk);
                async_file.write_all(&chunk).await.map_err(|_| plain_500())?;
            }
            async_file.flush().await.map_err(|_| plain_500())?;
            drop(async_file);

            let ct = infer_content_type(rel_path.as_str(), declared_ct.as_deref());
            uploaded_files.push(SpooledUploadFile {
                rel_path,
                content_type: ct,
                size: part_bytes,
                sha256: hex_lower(&hasher.finalize()),
                temp_file,
            });
            continue;
        }

        let text = read_capped_text_field(field, &name).await?;
        let trimmed = text.trim().to_owned();
        match name.as_str() {
            "target" if !trimmed.is_empty() => target = Some(trimmed),
            "artifact_id" if !trimmed.is_empty() => artifact_id = Some(trimmed),
            "artifact_number" if !trimmed.is_empty() => {
                let n = trimmed.parse::<i64>().map_err(|_| {
                    coded_error(
                        StatusCode::BAD_REQUEST,
                        "invalid artifact_number",
                        "validation_error",
                    )
                })?;
                if n < 1 {
                    return Err(coded_error(
                        StatusCode::BAD_REQUEST,
                        "artifact_number must be positive",
                        "validation_error",
                    ));
                }
                artifact_number = Some(n);
            }
            "base_version" if !trimmed.is_empty() => {
                let n = trimmed.parse::<i64>().map_err(|_| {
                    coded_error(
                        StatusCode::BAD_REQUEST,
                        "invalid base_version",
                        "validation_error",
                    )
                })?;
                if n < 1 {
                    return Err(coded_error(
                        StatusCode::BAD_REQUEST,
                        "base_version must be positive",
                        "validation_error",
                    ));
                }
                base_version = Some(n);
            }
            "title" if !text.is_empty() => {
                let validated = validate_artifact_title(&text)
                    .map_err(|msg| coded_error(StatusCode::BAD_REQUEST, msg, "validation_error"))?;
                title = Some(validated);
            }
            "entry_path" if !trimmed.is_empty() => entry_path = Some(trimmed),
            "note" => {
                if trimmed.chars().count() > ARTIFACT_NOTE_MAX_CHARS {
                    return Err(coded_error(
                        StatusCode::BAD_REQUEST,
                        format!("note exceeds {ARTIFACT_NOTE_MAX_CHARS} characters"),
                        "validation_error",
                    ));
                }
                note = trimmed;
            }
            "thread_root_id" if !trimmed.is_empty() => thread_root_id = Some(trimmed),
            "source_message_id" if !trimmed.is_empty() => source_message_id = Some(trimmed),
            "single_file" if trimmed == "1" || trimmed.eq_ignore_ascii_case("true") => {
                single_file_mode = true;
            }
            "reused_manifest" if !trimmed.is_empty() => {
                reused_manifest = serde_json::from_str(&trimmed).map_err(|e| {
                    coded_error(
                        StatusCode::BAD_REQUEST,
                        format!("invalid reused_manifest JSON: {e}"),
                        "validation_error",
                    )
                })?;
            }
            "deleted_paths" if !trimmed.is_empty() => {
                let raw_list: Vec<String> = serde_json::from_str(&trimmed).map_err(|e| {
                    coded_error(
                        StatusCode::BAD_REQUEST,
                        format!("invalid deleted_paths JSON: {e}"),
                        "validation_error",
                    )
                })?;
                for raw in raw_list {
                    let parsed_path = NormalizedRelPath::parse(&raw)
                        .map_err(|e| coded_error(StatusCode::BAD_REQUEST, e, "validation_error"))?;
                    deleted_paths.push(parsed_path);
                }
            }
            _ => {}
        }
    }

    Ok(ParsedPushMultipart {
        target,
        artifact_id,
        artifact_number,
        base_version,
        title,
        entry_path,
        note,
        thread_root_id,
        source_message_id,
        single_file_mode,
        reused_manifest,
        deleted_paths,
        uploaded_files,
    })
}

#[allow(clippy::result_large_err)]
fn choose_entry_path(
    explicit: Option<&str>,
    files: &[ArtifactFileInput],
) -> Result<NormalizedRelPath, Response> {
    if let Some(raw) = explicit {
        let parsed = NormalizedRelPath::parse(raw)
            .map_err(|e| coded_error(StatusCode::BAD_REQUEST, e, "validation_error"))?;
        if !files.iter().any(|f| f.rel_path == parsed) {
            return Err(coded_error(
                StatusCode::BAD_REQUEST,
                format!(
                    "entry_path '{}' not found in uploaded files",
                    parsed.as_str()
                ),
                "validation_error",
            ));
        }
        return Ok(parsed);
    }

    if let Some(index) = files.iter().find(|f| f.rel_path.as_str() == "index.html") {
        return Ok(index.rel_path.clone());
    }
    if files.len() == 1 {
        return Ok(files[0].rel_path.clone());
    }
    if let Some(html) = files
        .iter()
        .find(|f| f.rel_path.as_str().to_ascii_lowercase().ends_with(".html"))
    {
        return Ok(html.rel_path.clone());
    }
    if let Some(md) = files
        .iter()
        .find(|f| f.rel_path.as_str().to_ascii_lowercase().ends_with(".md"))
    {
        return Ok(md.rel_path.clone());
    }
    Ok(files[0].rel_path.clone())
}

#[allow(clippy::result_large_err)]
async fn store_and_assemble_files<S, B>(
    store: &S,
    blobs: &B,
    artifact_id: &str,
    reused_manifest: &[ManifestReuseEntry],
    uploaded_files: Vec<SpooledUploadFile>,
    allow_reuse: bool,
) -> Result<(Vec<ArtifactFileInput>, Vec<StoredBlob>), Response>
where
    S: ArtifactStorePort,
    B: BlobStore,
{
    let total_count = reused_manifest.len() + uploaded_files.len();
    if total_count == 0 {
        return Err(coded_error(
            StatusCode::BAD_REQUEST,
            "at least one file is required",
            "validation_error",
        ));
    }
    if total_count > ARTIFACT_MAX_FILES {
        return Err(coded_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("artifact exceeds maximum of {ARTIFACT_MAX_FILES} files"),
            "artifact_too_many_files",
        ));
    }

    let mut assembled: Vec<ArtifactFileInput> = Vec::with_capacity(total_count);
    let mut newly_written_blobs: Vec<StoredBlob> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    if !reused_manifest.is_empty() {
        if !allow_reuse {
            return Err(coded_error(
                StatusCode::BAD_REQUEST,
                "reused_manifest is only valid when updating an existing artifact",
                "validation_error",
            ));
        }
        let shas: Vec<String> = reused_manifest.iter().map(|m| m.sha256.clone()).collect();
        let existing = store
            .lookup_existing_blobs(artifact_id, &shas)
            .await
            .map_err(refusal_response)?;
        for entry in reused_manifest {
            let rel_path = NormalizedRelPath::parse(&entry.rel_path)
                .map_err(|e| coded_error(StatusCode::BAD_REQUEST, e, "validation_error"))?;
            if !seen.insert(rel_path.as_str().to_owned()) {
                return Err(coded_error(
                    StatusCode::BAD_REQUEST,
                    format!("duplicate file path '{}'", rel_path.as_str()),
                    "validation_error",
                ));
            }
            let Some((storage, storage_key, size, existing_ct)) = existing.get(&entry.sha256)
            else {
                return Err(coded_error(
                    StatusCode::BAD_REQUEST,
                    format!(
                        "cannot reuse missing blob sha256 '{}' for '{}'",
                        entry.sha256,
                        rel_path.as_str()
                    ),
                    "artifact_blob_missing",
                ));
            };
            let ct = infer_content_type(
                rel_path.as_str(),
                entry.content_type.as_deref().or(Some(existing_ct.as_str())),
            );
            assembled.push(ArtifactFileInput {
                rel_path,
                content_type: ct,
                size: *size,
                sha256: entry.sha256.clone(),
                storage: *storage,
                storage_key: storage_key.clone(),
            });
        }
    }

    // Check if any newly uploaded file matches an existing sha256 on update so we reuse storage automatically!
    let mut auto_reuse = HashMap::new();
    if allow_reuse && !uploaded_files.is_empty() {
        let upload_shas: Vec<String> = uploaded_files.iter().map(|f| f.sha256.clone()).collect();
        if let Ok(found) = store.lookup_existing_blobs(artifact_id, &upload_shas).await {
            auto_reuse = found;
        }
    }

    let namespace =
        BlobNamespace::from_segments(["artifacts", artifact_id]).map_err(|_| plain_500())?;

    for spooled in uploaded_files {
        let SpooledUploadFile {
            rel_path,
            content_type: ct,
            size: size_usize,
            sha256: sha,
            temp_file,
        } = spooled;
        if !seen.insert(rel_path.as_str().to_owned()) {
            cleanup_blobs(blobs, &newly_written_blobs).await;
            return Err(coded_error(
                StatusCode::BAD_REQUEST,
                format!("duplicate file path '{}'", rel_path.as_str()),
                "validation_error",
            ));
        }
        if let Some((storage, storage_key, size, _)) = auto_reuse.get(&sha) {
            assembled.push(ArtifactFileInput {
                rel_path,
                content_type: ct,
                size: *size,
                sha256: sha,
                storage: *storage,
                storage_key: storage_key.clone(),
            });
            continue;
        }
        let bytes = match tokio::fs::read(temp_file.path()).await {
            Ok(b) => b,
            Err(_) => {
                cleanup_blobs(blobs, &newly_written_blobs).await;
                return Err(plain_500());
            }
        };
        drop(temp_file);
        let size = size_usize as i64;
        let put_res = blobs.put(&namespace, blob_put_mime(&ct), bytes).await;
        let stored = match put_res {
            Ok(blob) => blob,
            Err(err) => {
                tracing::error!(
                    error_chain = crate::foundation::safe_log_field::safe_display(
                        &crate::foundation::error::describe(&err)
                    ),
                    "artifact blob put failed"
                );
                cleanup_blobs(blobs, &newly_written_blobs).await;
                return Err(plain_500());
            }
        };
        newly_written_blobs.push(stored.clone());
        assembled.push(ArtifactFileInput {
            rel_path,
            content_type: ct,
            size,
            sha256: sha,
            storage: stored.storage(),
            storage_key: stored.key().clone(),
        });
    }

    let total_bytes: i64 = assembled.iter().map(|f| f.size).sum();
    if total_bytes as usize > ARTIFACT_MAX_TOTAL_BYTES {
        cleanup_blobs(blobs, &newly_written_blobs).await;
        return Err(coded_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("artifact exceeds maximum total size of {ARTIFACT_MAX_TOTAL_BYTES} bytes"),
            "artifact_too_large",
        ));
    }

    Ok((assembled, newly_written_blobs))
}

async fn cleanup_blobs<B: BlobStore>(blobs: &B, list: &[StoredBlob]) {
    for blob in list {
        let _ = blobs.delete(blob).await;
    }
}

fn publish_detail_change<P: ArtifactChangedPublisher>(
    publisher: &P,
    detail: &ArtifactDetailRecord,
    reason: ArtifactChangedReason,
) {
    publisher.publish_artifact_changed(&ArtifactChangedFact {
        artifact_id: detail.summary.id.clone(),
        artifact_number: detail.summary.artifact_number,
        home_conversation_id: detail.summary.home_conversation_id.clone(),
        current_version: detail.summary.current_version,
        status: detail.summary.status,
        reason,
    });
}

// ── Human Router (`/api/...`) ──────────────────────────────────────────────

struct HumanState<S, B, P> {
    store: S,
    blobs: B,
    publisher: P,
    waker: Arc<dyn ArtifactNoticeWaker>,
    ticket_key: PreviewTicketKey,
    preview_origin: Option<String>,
}

struct SharedHumanState<S, B, P>(Arc<HumanState<S, B, P>>);

impl<S, B, P> Clone for SharedHumanState<S, B, P> {
    fn clone(&self) -> Self {
        Self(Arc::clone(&self.0))
    }
}

pub fn human_artifacts_router<S, B, P>(
    store: S,
    blobs: B,
    publisher: P,
    waker: Arc<dyn ArtifactNoticeWaker>,
    ticket_key: PreviewTicketKey,
    preview_origin: Option<String>,
) -> Router
where
    S: ArtifactStorePort + Send + Sync + 'static,
    B: BlobStore + Send + Sync + 'static,
    P: ArtifactChangedPublisher + Send + Sync + 'static,
{
    let state = SharedHumanState(Arc::new(HumanState {
        store,
        blobs,
        publisher,
        waker,
        ticket_key,
        preview_origin: preview_origin.map(|s| s.trim_end_matches('/').to_owned()),
    }));
    Router::new()
        .route(
            HUMAN_CONVERSATION_ARTIFACTS_PATH,
            get(human_list::<S, B, P>).post(human_create::<S, B, P>),
        )
        .route(
            HUMAN_ARTIFACT_BY_NUMBER_PATH,
            get(human_by_number::<S, B, P>),
        )
        .route(
            HUMAN_ARTIFACT_DETAIL_PATH,
            get(human_detail::<S, B, P>).patch(human_rename::<S, B, P>),
        )
        .route(
            HUMAN_ARTIFACT_VERSIONS_PATH,
            post(human_push_version::<S, B, P>),
        )
        .route(HUMAN_ARTIFACT_FILE_PATH, get(human_read_file::<S, B, P>))
        .route(
            HUMAN_ARTIFACT_PREVIEW_TICKET_PATH,
            post(human_preview_ticket::<S, B, P>),
        )
        .route(HUMAN_ARTIFACT_SETTLE_PATH, post(human_settle::<S, B, P>))
        .route(
            HUMAN_ARTIFACT_COMMENTS_PATH,
            get(human_list_comments::<S, B, P>).post(human_create_comment::<S, B, P>),
        )
        .route(
            HUMAN_ARTIFACT_COMMENT_PATH,
            patch(human_update_comment::<S, B, P>).delete(human_delete_comment::<S, B, P>),
        )
        .route(
            HUMAN_ARTIFACT_COMMENT_RESOLVE_PATH,
            post(human_resolve_comment::<S, B, P>),
        )
        .route(
            HUMAN_ARTIFACT_REVIEWS_PATH,
            post(human_submit_review::<S, B, P>),
        )
        .route(
            HUMAN_ARTIFACT_FOLLOW_PATH,
            post(human_set_follow::<S, B, P>),
        )
        .layer(DefaultBodyLimit::max(MULTIPART_ENVELOPE_MAX_BYTES))
        .with_state(state)
}

#[derive(Deserialize)]
struct ListQuery {
    status: Option<String>,
}

async fn human_list<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(conversation_id): Path<String>,
    Query(query): Query<ListQuery>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let Ok(conv_id) = ConversationId::parse(conversation_id) else {
        return coded_error(StatusCode::NOT_FOUND, "conversation not found", "not_found");
    };
    let status = match query.status.as_deref() {
        None | Some("") => None,
        Some(raw) => match ArtifactStatus::parse(raw) {
            Some(s) => Some(s),
            None => {
                return coded_error(
                    StatusCode::BAD_REQUEST,
                    "status must be 'working' or 'settled'",
                    "validation_error",
                );
            }
        },
    };
    match state
        .0
        .store
        .list_for_human(&viewer, &conv_id, status)
        .await
    {
        Ok(list) => (
            StatusCode::OK,
            Json(json!({ "artifacts": list.iter().map(summary_json).collect::<Vec<_>>() })),
        )
            .into_response(),
        Err(err) => refusal_response(err),
    }
}

async fn human_create<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(conversation_id): Path<String>,
    multipart: Multipart,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let Ok(conv_id) = ConversationId::parse(conversation_id) else {
        return coded_error(StatusCode::NOT_FOUND, "conversation not found", "not_found");
    };
    let actor = ArtifactWriteActor::Human(viewer);
    if let Err(err) = state
        .0
        .store
        .assert_actor_can_write_conversation(&actor, &conv_id)
        .await
    {
        return refusal_response(err);
    }

    let parsed = match parse_push_multipart(multipart).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let artifact_id = match mint_artifact_id() {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let (files, written_blobs) = match store_and_assemble_files(
        &state.0.store,
        &state.0.blobs,
        &artifact_id,
        &parsed.reused_manifest,
        parsed.uploaded_files,
        false,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return resp,
    };

    let entry_path = match choose_entry_path(parsed.entry_path.as_deref(), &files) {
        Ok(p) => p,
        Err(resp) => {
            cleanup_blobs(&state.0.blobs, &written_blobs).await;
            return resp;
        }
    };
    let title = parsed.title.unwrap_or_else(|| {
        entry_path
            .as_str()
            .chars()
            .take(ARTIFACT_TITLE_MAX_CHARS)
            .collect()
    });
    let kind = ArtifactKind::infer(entry_path.as_str(), files.len());

    match state
        .0
        .store
        .create_artifact(CreateArtifactCommand {
            id: artifact_id,
            actor,
            home_conversation_id: conv_id,
            thread_root_id: parsed.thread_root_id,
            title,
            entry_path,
            kind,
            note: parsed.note,
            source_message_id: parsed.source_message_id,
            files,
            now_ms: now_ms(),
        })
        .await
    {
        Ok(detail) => {
            publish_detail_change(&state.0.publisher, &detail, ArtifactChangedReason::Created);
            (StatusCode::CREATED, Json(detail_json(&detail))).into_response()
        }
        Err(err) => {
            cleanup_blobs(&state.0.blobs, &written_blobs).await;
            refusal_response(err)
        }
    }
}

#[derive(Deserialize)]
struct VersionQuery {
    version: Option<i64>,
}

async fn human_detail<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(artifact_id): Path<String>,
    Query(query): Query<VersionQuery>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    match state
        .0
        .store
        .detail_for_human(&viewer, &artifact_id, query.version)
        .await
    {
        Ok(detail) => (StatusCode::OK, Json(detail_json(&detail))).into_response(),
        Err(err) => refusal_response(err),
    }
}

#[derive(Deserialize)]
struct ByNumberQuery {
    conversation_id: String,
    artifact_number: i64,
    version: Option<i64>,
}

async fn human_by_number<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Query(query): Query<ByNumberQuery>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let Ok(conv_id) = ConversationId::parse(query.conversation_id) else {
        return coded_error(StatusCode::NOT_FOUND, "artifact not found", "not_found");
    };
    if query.artifact_number < 1 {
        return coded_error(
            StatusCode::BAD_REQUEST,
            "artifact_number must be positive",
            "validation_error",
        );
    }
    match state
        .0
        .store
        .detail_by_number_for_human(&viewer, &conv_id, query.artifact_number, query.version)
        .await
    {
        Ok(detail) => (StatusCode::OK, Json(detail_json(&detail))).into_response(),
        Err(err) => refusal_response(err),
    }
}

async fn human_push_version<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(artifact_id): Path<String>,
    multipart: Multipart,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let actor = ArtifactWriteActor::Human(viewer);
    let (_, _, status) = match state
        .0
        .store
        .assert_actor_can_update_artifact(&actor, &artifact_id)
        .await
    {
        Ok(v) => v,
        Err(err) => return refusal_response(err),
    };
    if status == ArtifactStatus::Settled {
        return coded_error(
            StatusCode::CONFLICT,
            "artifact is settled; reopen before pushing",
            "artifact_settled",
        );
    }

    let parsed = match parse_push_multipart(multipart).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let (files, written_blobs) = match store_and_assemble_files(
        &state.0.store,
        &state.0.blobs,
        &artifact_id,
        &parsed.reused_manifest,
        parsed.uploaded_files,
        true,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return resp,
    };

    let entry_path = match choose_entry_path(parsed.entry_path.as_deref(), &files) {
        Ok(p) => p,
        Err(resp) => {
            cleanup_blobs(&state.0.blobs, &written_blobs).await;
            return resp;
        }
    };
    let kind = ArtifactKind::infer(entry_path.as_str(), files.len());

    match state
        .0
        .store
        .push_version(PushArtifactVersionCommand {
            artifact_id,
            actor,
            base_version: parsed.base_version,
            title: parsed.title,
            entry_path,
            kind,
            note: parsed.note,
            files,
            deleted_paths: parsed.deleted_paths,
            single_file_mode: parsed.single_file_mode,
            now_ms: now_ms(),
        })
        .await
    {
        Ok(outcome) => {
            publish_detail_change(
                &state.0.publisher,
                &outcome.detail,
                ArtifactChangedReason::VersionPushed,
            );
            state.0.publisher.publish_human_notices(&outcome.human_notices);
            state.0.waker.wake_agents(outcome.wakes);
            let mut body = detail_json(&outcome.detail);
            if let Some(map) = body.as_object_mut() {
                map.insert("merged_files".to_owned(), json!(outcome.merged_files));
            }
            (StatusCode::CREATED, Json(body)).into_response()
        }
        Err(err) => {
            cleanup_blobs(&state.0.blobs, &written_blobs).await;
            refusal_response(err)
        }
    }
}

#[derive(Deserialize)]
struct FilePathParams {
    id: String,
    version: i64,
    rel_path: String,
}

async fn human_read_file<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(params): Path<FilePathParams>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let rel_path = match NormalizedRelPath::parse(&params.rel_path) {
        Ok(p) => p,
        Err(e) => return coded_error(StatusCode::BAD_REQUEST, e, "validation_error"),
    };
    let file = match state
        .0
        .store
        .get_file_for_human(&viewer, &params.id, params.version, &rel_path)
        .await
    {
        Ok(f) => f,
        Err(err) => return refusal_response(err),
    };
    serve_authenticated_file(&state.0.blobs, &file).await
}

#[derive(Deserialize)]
struct TicketPathParams {
    id: String,
    version: i64,
}

async fn human_preview_ticket<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(params): Path<TicketPathParams>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let entry_path = match state
        .0
        .store
        .assert_human_can_preview(&viewer, &params.id, params.version)
        .await
    {
        Ok(ep) => ep,
        Err(err) => return refusal_response(err),
    };
    let (ticket, expires_at) = state
        .0
        .ticket_key
        .sign(&params.id, params.version, now_ms());
    let encoded_entry = entry_path
        .split('/')
        .map(|seg| form_urlencoded::byte_serialize(seg.as_bytes()).collect::<String>())
        .collect::<Vec<_>>()
        .join("/");
    let entry_url = match state.0.preview_origin.as_deref() {
        Some(origin) if !origin.is_empty() => {
            format!("{origin}/artifacts/t/{ticket}/{encoded_entry}")
        }
        _ => format!("/artifacts/t/{ticket}/{encoded_entry}"),
    };
    (
        StatusCode::OK,
        Json(json!({
            "ticket": ticket,
            "entry_url": entry_url,
            "expires_at": expires_at,
        })),
    )
        .into_response()
}

#[derive(Deserialize, Validate)]
struct RenameBody {
    #[garde(skip)]
    title: String,
}

async fn human_rename<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(artifact_id): Path<String>,
    ValidatedJson(body): ValidatedJson<RenameBody>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    match state
        .0
        .store
        .rename_artifact(RenameArtifactCommand {
            artifact_id,
            actor: ArtifactWriteActor::Human(viewer),
            title: body.title,
            now_ms: now_ms(),
        })
        .await
    {
        Ok(detail) => {
            publish_detail_change(&state.0.publisher, &detail, ArtifactChangedReason::Renamed);
            (StatusCode::OK, Json(detail_json(&detail))).into_response()
        }
        Err(err) => refusal_response(err),
    }
}

#[derive(Deserialize, Validate)]
struct SettleBody {
    #[garde(skip)]
    status: String,
}

async fn human_settle<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(artifact_id): Path<String>,
    ValidatedJson(body): ValidatedJson<SettleBody>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let Some(status) = ArtifactStatus::parse(&body.status) else {
        return coded_error(
            StatusCode::BAD_REQUEST,
            "status must be 'working' or 'settled'",
            "validation_error",
        );
    };
    match state
        .0
        .store
        .settle_artifact(SettleArtifactCommand {
            artifact_id,
            actor: ArtifactWriteActor::Human(viewer),
            status,
            now_ms: now_ms(),
        })
        .await
    {
        Ok(detail) => {
            let reason = match status {
                ArtifactStatus::Settled => ArtifactChangedReason::Settled,
                ArtifactStatus::Working => ArtifactChangedReason::Reopened,
            };
            publish_detail_change(&state.0.publisher, &detail, reason);
            (StatusCode::OK, Json(detail_json(&detail))).into_response()
        }
        Err(err) => refusal_response(err),
    }
}

// ── Human Comment, Review & Follow Handlers ───────────────────────────────

#[derive(Deserialize)]
struct CommentsQuery {
    status: Option<String>,
    after_seq: Option<i64>,
    limit: Option<usize>,
}

#[allow(clippy::result_large_err)]
fn parse_comments_pagination(
    after_seq: Option<i64>,
    limit: Option<usize>,
) -> Result<(Option<i64>, Option<usize>), Response> {
    if let Some(seq) = after_seq
        && seq < 0
    {
        return Err(coded_error(
            StatusCode::BAD_REQUEST,
            "after_seq must be non-negative",
            "validation_error",
        ));
    }
    if let Some(l) = limit
        && (l == 0 || l > ARTIFACT_COMMENTS_MAX_LIMIT)
    {
        return Err(coded_error(
            StatusCode::BAD_REQUEST,
            format!("limit must be between 1 and {ARTIFACT_COMMENTS_MAX_LIMIT}"),
            "validation_error",
        ));
    }
    Ok((after_seq, limit))
}

#[allow(clippy::result_large_err)]
fn parse_comment_status_filter(
    raw: Option<&str>,
) -> Result<Option<ArtifactCommentStatus>, Response> {
    match raw.map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
        None => Ok(None),
        Some(s) => ArtifactCommentStatus::parse(s).map(Some).ok_or_else(|| {
            coded_error(
                StatusCode::BAD_REQUEST,
                "invalid status filter (expected open, resolved, or all)",
                "validation_error",
            )
        }),
    }
}

async fn human_list_comments<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(artifact_id): Path<String>,
    Query(query): Query<CommentsQuery>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let status = match parse_comment_status_filter(query.status.as_deref()) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let (after_seq, limit) = match parse_comments_pagination(query.after_seq, query.limit) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    match state
        .0
        .store
        .list_comments_for_human(
            &viewer,
            &artifact_id,
            ArtifactCommentsQuery {
                status,
                after_seq,
                limit,
            },
        )
        .await
    {
        Ok(page) => (StatusCode::OK, Json(comments_page_json(&page))).into_response(),
        Err(err) => refusal_response(err),
    }
}

#[derive(Deserialize, Validate)]
struct CreateCommentBody {
    #[garde(skip)]
    body: String,
    #[garde(skip)]
    version: Option<i64>,
    #[garde(skip)]
    parent_comment_id: Option<String>,
    #[garde(skip)]
    anchor: Option<Value>,
    #[serde(default)]
    #[garde(skip)]
    attachment_ids: Vec<String>,
    #[serde(default)]
    #[garde(skip)]
    draft: bool,
}

async fn human_create_comment<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(artifact_id): Path<String>,
    ValidatedJson(payload): ValidatedJson<CreateCommentBody>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let comment_id = match mint_artifact_id() {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let anchor_json = payload.anchor.map(|v| v.to_string());
    let is_draft = payload.draft;
    match state
        .0
        .store
        .create_comment(CreateArtifactCommentCommand {
            id: comment_id,
            artifact_id,
            actor: ArtifactWriteActor::Human(viewer),
            version: payload.version,
            parent_comment_id: payload.parent_comment_id,
            anchor_json,
            body: payload.body,
            attachment_ids: payload.attachment_ids,
            draft: is_draft,
            resolve_comment_ids: Vec::new(),
            now_ms: now_ms(),
        })
        .await
    {
        Ok(outcome) => {
            if !is_draft {
                state
                    .0
                    .publisher
                    .publish_artifact_changed(&ArtifactChangedFact {
                        artifact_id: outcome.comment.artifact_id.clone(),
                        artifact_number: outcome.artifact_number,
                        home_conversation_id: outcome.home_conversation_id,
                        current_version: outcome.current_version,
                        status: outcome.artifact_status,
                        reason: ArtifactChangedReason::CommentAdded,
                    });
                state.0.publisher.publish_human_notices(&outcome.human_notices);
                state.0.waker.wake_agents(outcome.wakes);
            }
            (StatusCode::CREATED, Json(comment_json(&outcome.comment))).into_response()
        }
        Err(err) => refusal_response(err),
    }
}

#[derive(Deserialize)]
struct CommentPathParams {
    id: String,
    comment_id: String,
}

#[derive(Deserialize, Validate)]
struct UpdateCommentBody {
    #[garde(skip)]
    body: String,
}

async fn human_update_comment<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(params): Path<CommentPathParams>,
    ValidatedJson(payload): ValidatedJson<UpdateCommentBody>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    match state
        .0
        .store
        .update_comment(UpdateArtifactCommentCommand {
            artifact_id: params.id,
            comment_id: params.comment_id,
            actor: ArtifactWriteActor::Human(viewer),
            body: payload.body,
            now_ms: now_ms(),
        })
        .await
    {
        Ok(outcome) => {
            if outcome.comment.state == ArtifactCommentState::Published {
                state
                    .0
                    .publisher
                    .publish_artifact_changed(&ArtifactChangedFact {
                        artifact_id: outcome.comment.artifact_id.clone(),
                        artifact_number: outcome.artifact_number,
                        home_conversation_id: outcome.home_conversation_id,
                        current_version: outcome.current_version,
                        status: outcome.artifact_status,
                        reason: ArtifactChangedReason::CommentUpdated,
                    });
            }
            (StatusCode::OK, Json(comment_json(&outcome.comment))).into_response()
        }
        Err(err) => refusal_response(err),
    }
}

async fn human_delete_comment<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(params): Path<CommentPathParams>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    match state
        .0
        .store
        .delete_comment(DeleteArtifactCommentCommand {
            artifact_id: params.id,
            comment_id: params.comment_id,
            actor: ArtifactWriteActor::Human(viewer),
        })
        .await
    {
        Ok(maybe_fact) => {
            if let Some(fact) = maybe_fact {
                state.0.publisher.publish_artifact_changed(&fact);
            }
            (StatusCode::OK, Json(json!({ "deleted": true }))).into_response()
        }
        Err(err) => refusal_response(err),
    }
}

#[derive(Deserialize, Validate)]
struct ResolveCommentBody {
    #[serde(default = "default_resolved_status")]
    #[garde(skip)]
    status: String,
}

fn default_resolved_status() -> String {
    "resolved".to_owned()
}

async fn human_resolve_comment<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(params): Path<CommentPathParams>,
    ValidatedJson(payload): ValidatedJson<ResolveCommentBody>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let Some(status) = ArtifactCommentStatus::parse(payload.status.trim()) else {
        return coded_error(
            StatusCode::BAD_REQUEST,
            "status must be 'resolved' or 'open'",
            "validation_error",
        );
    };
    match state
        .0
        .store
        .resolve_comment(ResolveArtifactCommentCommand {
            artifact_id: params.id.clone(),
            comment_ids: vec![params.comment_id],
            actor: ArtifactWriteActor::Human(viewer),
            status,
            now_ms: now_ms(),
        })
        .await
    {
        Ok(outcome) => {
            let Some(comment) = outcome.comments.first() else {
                return plain_500();
            };
            state
                .0
                .publisher
                .publish_artifact_changed(&ArtifactChangedFact {
                    artifact_id: comment.artifact_id.clone(),
                    artifact_number: outcome.artifact_number,
                    home_conversation_id: outcome.home_conversation_id,
                    current_version: outcome.current_version,
                    status: outcome.artifact_status,
                    reason: ArtifactChangedReason::CommentResolved,
                });
            state.0.publisher.publish_human_notices(&outcome.human_notices);
            (StatusCode::OK, Json(comment_json(comment))).into_response()
        }
        Err(err) => refusal_response(err),
    }
}

async fn human_submit_review<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(artifact_id): Path<String>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let review_id = match mint_artifact_id() {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    match state
        .0
        .store
        .submit_review(SubmitArtifactReviewCommand {
            artifact_id: artifact_id.clone(),
            actor: ArtifactWriteActor::Human(viewer),
            review_id,
            now_ms: now_ms(),
        })
        .await
    {
        Ok(outcome) => {
            state
                .0
                .publisher
                .publish_artifact_changed(&ArtifactChangedFact {
                    artifact_id,
                    artifact_number: outcome.artifact_number,
                    home_conversation_id: outcome.home_conversation_id,
                    current_version: outcome.current_version,
                    status: outcome.artifact_status,
                    reason: ArtifactChangedReason::ReviewSubmitted,
                });
            state.0.publisher.publish_human_notices(&outcome.human_notices);
            state.0.waker.wake_agents(outcome.wakes);
            (
                StatusCode::CREATED,
                Json(json!({
                    "review_id": outcome.review_id,
                    "comments": outcome.comments.iter().map(comment_json).collect::<Vec<_>>(),
                })),
            )
                .into_response()
        }
        Err(err) => refusal_response(err),
    }
}

#[derive(Deserialize, Validate)]
struct SetFollowBody {
    #[garde(skip)]
    follow: bool,
}

async fn human_set_follow<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(artifact_id): Path<String>,
    ValidatedJson(payload): ValidatedJson<SetFollowBody>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    match state
        .0
        .store
        .set_follow(SetArtifactFollowCommand {
            artifact_id,
            actor: ArtifactWriteActor::Human(viewer),
            follow: payload.follow,
            now_ms: now_ms(),
        })
        .await
    {
        Ok(outcome) => {
            state.0.publisher.publish_artifact_changed(&outcome.fact);
            (
                StatusCode::OK,
                Json(json!({ "following": outcome.following })),
            )
                .into_response()
        }
        Err(err) => refusal_response(err),
    }
}

// ── Agent Router (`/internal/agents/{aid}/artifacts...`) ───────────────────

struct AgentState<T, S, B, P> {
    targets: T,
    store: S,
    blobs: B,
    publisher: P,
    waker: Arc<dyn ArtifactNoticeWaker>,
}

struct SharedAgentState<T, S, B, P>(Arc<AgentState<T, S, B, P>>);

impl<T, S, B, P> Clone for SharedAgentState<T, S, B, P> {
    fn clone(&self) -> Self {
        Self(Arc::clone(&self.0))
    }
}

pub fn agent_artifacts_router<T, S, B, P>(
    targets: T,
    store: S,
    blobs: B,
    publisher: P,
    waker: Arc<dyn ArtifactNoticeWaker>,
) -> Router
where
    T: TargetAddress + Send + Sync + 'static,
    S: ArtifactStorePort + Send + Sync + 'static,
    B: BlobStore + Send + Sync + 'static,
    P: ArtifactChangedPublisher + Send + Sync + 'static,
{
    let state = SharedAgentState(Arc::new(AgentState {
        targets,
        store,
        blobs,
        publisher,
        waker,
    }));
    Router::new()
        .route(
            INTERNAL_AGENT_ARTIFACTS_LIST_PATH,
            get(agent_list::<T, S, B, P>),
        )
        .route(
            INTERNAL_AGENT_ARTIFACTS_PUSH_PATH,
            post(agent_push::<T, S, B, P>),
        )
        .route(
            INTERNAL_AGENT_ARTIFACTS_DETAIL_PATH,
            get(agent_detail::<T, S, B, P>),
        )
        .route(
            INTERNAL_AGENT_ARTIFACTS_FILE_PATH,
            get(agent_download_file::<T, S, B, P>),
        )
        .route(
            INTERNAL_AGENT_ARTIFACTS_SETTLE_PATH,
            post(agent_settle::<T, S, B, P>),
        )
        .route(
            INTERNAL_AGENT_ARTIFACTS_COMMENTS_PATH,
            get(agent_list_comments::<T, S, B, P>),
        )
        .route(
            INTERNAL_AGENT_ARTIFACTS_COMMENT_PATH,
            post(agent_create_comment::<T, S, B, P>),
        )
        .route(
            INTERNAL_AGENT_ARTIFACTS_RESOLVE_PATH,
            post(agent_resolve_comment::<T, S, B, P>),
        )
        .route(
            INTERNAL_AGENT_ARTIFACTS_FOLLOW_PATH,
            post(agent_follow::<T, S, B, P>),
        )
        .route(
            INTERNAL_AGENT_ARTIFACTS_UNFOLLOW_PATH,
            post(agent_unfollow::<T, S, B, P>),
        )
        .layer(DefaultBodyLimit::max(MULTIPART_ENVELOPE_MAX_BYTES))
        .with_state(state)
}

#[allow(clippy::result_large_err)]
fn verify_agent_principal(
    principal: Option<Extension<RuntimePrincipal>>,
    aid: &str,
) -> Result<(AgentId, Option<ConversationId>), Response> {
    let Some(Extension(rp)) = principal else {
        return Err(json_error(StatusCode::UNAUTHORIZED, "unauthorized"));
    };
    if rp.agent().as_str() != aid {
        return Err(json_error(StatusCode::UNAUTHORIZED, "unauthorized"));
    }
    Ok((rp.agent().clone(), rp.source().cloned()))
}

/// When running under a conversation-scoped session (`source_conv` is `Some`),
/// raw-id access to an artifact must stay confined to that conversation unless
/// cross-conversation addressing is explicitly resolved via `--target`.
#[allow(clippy::result_large_err)]
fn enforce_agent_id_scope(
    source_conv: Option<&ConversationId>,
    home_conv: &ConversationId,
) -> Result<(), Response> {
    if let Some(src) = source_conv
        && src != home_conv
    {
        return Err(coded_error(
            StatusCode::FORBIDDEN,
            "this conversation-scoped session cannot access artifacts in another conversation by raw id; pass --target or run from that conversation",
            "slot_out_of_scope",
        ));
    }
    Ok(())
}

#[derive(Deserialize)]
struct AgentListQuery {
    target: Option<String>,
    status: Option<String>,
}

async fn agent_list<T, S, B, P>(
    State(state): State<SharedAgentState<T, S, B, P>>,
    principal: Option<Extension<RuntimePrincipal>>,
    Path(aid): Path<String>,
    Query(query): Query<AgentListQuery>,
) -> Response
where
    T: TargetAddress,
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let (agent_id, source_conv) = match verify_agent_principal(principal, &aid) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let status = match query.status.as_deref() {
        None | Some("") => None,
        Some(raw) => match ArtifactStatus::parse(raw) {
            Some(s) => Some(s),
            None => {
                return coded_error(
                    StatusCode::BAD_REQUEST,
                    "status must be 'working' or 'settled'",
                    "validation_error",
                );
            }
        },
    };
    let conv_id = if let Some(target_raw) = query.target.as_deref().filter(|s| !s.trim().is_empty())
    {
        match state
            .0
            .targets
            .resolve(
                &agent_id,
                target_raw,
                DirectPairAllocation::Forbidden,
                DeliveryIntent::Read,
            )
            .await
        {
            Ok(Ok(stream)) => stream.conversation,
            Ok(Err(refusal)) => return address_refusal_response(refusal),
            Err(_) => return plain_500(),
        }
    } else if let Some(src) = source_conv {
        src
    } else {
        return coded_error(
            StatusCode::BAD_REQUEST,
            "target is required for agent-scoped sessions",
            "target_required",
        );
    };

    match state
        .0
        .store
        .list_for_agent(&agent_id, &conv_id, status)
        .await
    {
        Ok(list) => (
            StatusCode::OK,
            Json(json!({ "artifacts": list.iter().map(summary_json).collect::<Vec<_>>() })),
        )
            .into_response(),
        Err(err) => refusal_response(err),
    }
}

async fn agent_push<T, S, B, P>(
    State(state): State<SharedAgentState<T, S, B, P>>,
    principal: Option<Extension<RuntimePrincipal>>,
    Path(aid): Path<String>,
    multipart: Multipart,
) -> Response
where
    T: TargetAddress,
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let (agent_id, source_conv) = match verify_agent_principal(principal, &aid) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let parsed = match parse_push_multipart(multipart).await {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let actor = ArtifactWriteActor::Agent(agent_id.clone());

    // Update mode when `artifact_id` or `artifact_number` is supplied
    if parsed.artifact_id.is_some() || parsed.artifact_number.is_some() {
        let resolved_artifact_id = match resolve_agent_artifact_id(
            &state,
            &agent_id,
            source_conv,
            parsed.artifact_id.clone(),
            parsed.artifact_number,
            parsed.target.as_deref(),
            DeliveryIntent::Write,
        )
        .await
        {
            Ok(id) => id,
            Err(resp) => return resp,
        };

        let (_, _, status) = match state
            .0
            .store
            .assert_actor_can_update_artifact(&actor, &resolved_artifact_id)
            .await
        {
            Ok(v) => v,
            Err(err) => return refusal_response(err),
        };
        if status == ArtifactStatus::Settled {
            return coded_error(
                StatusCode::CONFLICT,
                "artifact is settled; reopen before pushing",
                "artifact_settled",
            );
        }

        let (files, written_blobs) = match store_and_assemble_files(
            &state.0.store,
            &state.0.blobs,
            &resolved_artifact_id,
            &parsed.reused_manifest,
            parsed.uploaded_files,
            true,
        )
        .await
        {
            Ok(v) => v,
            Err(resp) => return resp,
        };
        let entry_path = match choose_entry_path(parsed.entry_path.as_deref(), &files) {
            Ok(p) => p,
            Err(resp) => {
                cleanup_blobs(&state.0.blobs, &written_blobs).await;
                return resp;
            }
        };
        let kind = ArtifactKind::infer(entry_path.as_str(), files.len());
        return match state
            .0
            .store
            .push_version(PushArtifactVersionCommand {
                artifact_id: resolved_artifact_id,
                actor,
                base_version: parsed.base_version,
                title: parsed.title,
                entry_path,
                kind,
                note: parsed.note,
                files,
                deleted_paths: parsed.deleted_paths,
                single_file_mode: parsed.single_file_mode,
                now_ms: now_ms(),
            })
            .await
        {
            Ok(outcome) => {
                publish_detail_change(
                    &state.0.publisher,
                    &outcome.detail,
                    ArtifactChangedReason::VersionPushed,
                );
                state.0.publisher.publish_human_notices(&outcome.human_notices);
                state.0.waker.wake_agents(outcome.wakes);
                let mut body = detail_json(&outcome.detail);
                if let Some(map) = body.as_object_mut() {
                    map.insert("merged_files".to_owned(), json!(outcome.merged_files));
                }
                (StatusCode::CREATED, Json(body)).into_response()
            }
            Err(err) => {
                cleanup_blobs(&state.0.blobs, &written_blobs).await;
                refusal_response(err)
            }
        };
    }

    // Create mode: resolve target conversation
    let (conv_id, thread_root_id) = if let Some(ref target_raw) = parsed.target {
        match state
            .0
            .targets
            .resolve(
                &agent_id,
                target_raw,
                DirectPairAllocation::Forbidden,
                DeliveryIntent::Write,
            )
            .await
        {
            Ok(Ok(stream)) => (
                stream.conversation,
                stream
                    .thread_root
                    .map(|t| t.as_str().to_owned())
                    .or(parsed.thread_root_id),
            ),
            Ok(Err(refusal)) => return address_refusal_response(refusal),
            Err(_) => return plain_500(),
        }
    } else if let Some(src) = source_conv {
        (src, parsed.thread_root_id)
    } else {
        return coded_error(
            StatusCode::BAD_REQUEST,
            "target is required when creating an artifact",
            "target_required",
        );
    };

    if let Err(err) = state
        .0
        .store
        .assert_actor_can_write_conversation(&actor, &conv_id)
        .await
    {
        return refusal_response(err);
    }

    let artifact_id = match mint_artifact_id() {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let (files, written_blobs) = match store_and_assemble_files(
        &state.0.store,
        &state.0.blobs,
        &artifact_id,
        &parsed.reused_manifest,
        parsed.uploaded_files,
        false,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let entry_path = match choose_entry_path(parsed.entry_path.as_deref(), &files) {
        Ok(p) => p,
        Err(resp) => {
            cleanup_blobs(&state.0.blobs, &written_blobs).await;
            return resp;
        }
    };
    let title = parsed.title.unwrap_or_else(|| {
        entry_path
            .as_str()
            .chars()
            .take(ARTIFACT_TITLE_MAX_CHARS)
            .collect()
    });
    let kind = ArtifactKind::infer(entry_path.as_str(), files.len());

    match state
        .0
        .store
        .create_artifact(CreateArtifactCommand {
            id: artifact_id,
            actor,
            home_conversation_id: conv_id,
            thread_root_id,
            title,
            entry_path,
            kind,
            note: parsed.note,
            source_message_id: parsed.source_message_id,
            files,
            now_ms: now_ms(),
        })
        .await
    {
        Ok(detail) => {
            publish_detail_change(&state.0.publisher, &detail, ArtifactChangedReason::Created);
            (StatusCode::CREATED, Json(detail_json(&detail))).into_response()
        }
        Err(err) => {
            cleanup_blobs(&state.0.blobs, &written_blobs).await;
            refusal_response(err)
        }
    }
}

#[derive(Deserialize)]
struct AgentDetailQuery {
    id: Option<String>,
    artifact_number: Option<i64>,
    target: Option<String>,
    version: Option<i64>,
}

async fn agent_detail<T, S, B, P>(
    State(state): State<SharedAgentState<T, S, B, P>>,
    principal: Option<Extension<RuntimePrincipal>>,
    Path(aid): Path<String>,
    Query(query): Query<AgentDetailQuery>,
) -> Response
where
    T: TargetAddress,
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let (agent_id, source_conv) = match verify_agent_principal(principal, &aid) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let artifact_id = match resolve_agent_artifact_id(
        &state,
        &agent_id,
        source_conv,
        query.id,
        query.artifact_number,
        query.target.as_deref(),
        DeliveryIntent::Read,
    )
    .await
    {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let selector = ArtifactAgentSelector::ById(artifact_id);

    match state
        .0
        .store
        .detail_for_agent(&agent_id, selector, query.version)
        .await
    {
        Ok(detail) => (StatusCode::OK, Json(detail_json(&detail))).into_response(),
        Err(err) => refusal_response(err),
    }
}

#[derive(Deserialize)]
struct AgentFilePath {
    aid: String,
    id: String,
}

#[derive(Deserialize)]
struct AgentFileQuery {
    version: i64,
    path: String,
    target: Option<String>,
}

async fn agent_download_file<T, S, B, P>(
    State(state): State<SharedAgentState<T, S, B, P>>,
    principal: Option<Extension<RuntimePrincipal>>,
    Path(params): Path<AgentFilePath>,
    Query(query): Query<AgentFileQuery>,
) -> Response
where
    T: TargetAddress,
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let (agent_id, source_conv) = match verify_agent_principal(principal, &params.aid) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let artifact_id = match resolve_agent_artifact_id(
        &state,
        &agent_id,
        source_conv,
        Some(params.id.clone()),
        None,
        query.target.as_deref(),
        DeliveryIntent::Read,
    )
    .await
    {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let rel_path = match NormalizedRelPath::parse(&query.path) {
        Ok(p) => p,
        Err(e) => return coded_error(StatusCode::BAD_REQUEST, e, "validation_error"),
    };
    let file = match state
        .0
        .store
        .get_file_for_agent(&agent_id, &artifact_id, query.version, &rel_path)
        .await
    {
        Ok(f) => f,
        Err(err) => return refusal_response(err),
    };
    serve_authenticated_file(&state.0.blobs, &file).await
}

#[derive(Deserialize, Validate)]
struct AgentSettleBody {
    #[garde(skip)]
    id: Option<String>,
    #[garde(skip)]
    artifact_number: Option<i64>,
    #[garde(skip)]
    target: Option<String>,
    #[garde(skip)]
    status: String,
}

async fn agent_settle<T, S, B, P>(
    State(state): State<SharedAgentState<T, S, B, P>>,
    principal: Option<Extension<RuntimePrincipal>>,
    Path(aid): Path<String>,
    ValidatedJson(body): ValidatedJson<AgentSettleBody>,
) -> Response
where
    T: TargetAddress,
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let (agent_id, source_conv) = match verify_agent_principal(principal, &aid) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let Some(status) = ArtifactStatus::parse(&body.status) else {
        return coded_error(
            StatusCode::BAD_REQUEST,
            "status must be 'working' or 'settled'",
            "validation_error",
        );
    };
    let artifact_id = match resolve_agent_artifact_id(
        &state,
        &agent_id,
        source_conv,
        body.id,
        body.artifact_number,
        body.target.as_deref(),
        DeliveryIntent::Write,
    )
    .await
    {
        Ok(id) => id,
        Err(resp) => return resp,
    };

    match state
        .0
        .store
        .settle_artifact(SettleArtifactCommand {
            artifact_id,
            actor: ArtifactWriteActor::Agent(agent_id),
            status,
            now_ms: now_ms(),
        })
        .await
    {
        Ok(detail) => {
            let reason = match status {
                ArtifactStatus::Settled => ArtifactChangedReason::Settled,
                ArtifactStatus::Working => ArtifactChangedReason::Reopened,
            };
            publish_detail_change(&state.0.publisher, &detail, reason);
            (StatusCode::OK, Json(detail_json(&detail))).into_response()
        }
        Err(err) => refusal_response(err),
    }
}

#[allow(clippy::result_large_err)]
async fn resolve_agent_artifact_id<T, S, B, P>(
    state: &SharedAgentState<T, S, B, P>,
    agent_id: &AgentId,
    source_conv: Option<ConversationId>,
    id: Option<String>,
    artifact_number: Option<i64>,
    target: Option<&str>,
    intent: DeliveryIntent,
) -> Result<String, Response>
where
    T: TargetAddress,
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    if let Some(id) = id.filter(|s| !s.trim().is_empty()) {
        let (resolved_id, home) = state
            .0
            .store
            .resolve_agent_artifact_home(agent_id, ArtifactAgentSelector::ById(id))
            .await
            .map_err(refusal_response)?;
        if let Some(target_raw) = target.filter(|s| !s.trim().is_empty()) {
            let target_conv = match state
                .0
                .targets
                .resolve(
                    agent_id,
                    target_raw,
                    DirectPairAllocation::Forbidden,
                    intent,
                )
                .await
            {
                Ok(Ok(stream)) => stream.conversation,
                Ok(Err(refusal)) => return Err(address_refusal_response(refusal)),
                Err(_) => return Err(plain_500()),
            };
            if target_conv != home {
                return Err(coded_error(
                    StatusCode::NOT_FOUND,
                    "artifact not found in target conversation",
                    "not_found",
                ));
            }
        } else {
            enforce_agent_id_scope(source_conv.as_ref(), &home)?;
        }
        return Ok(resolved_id);
    }
    let Some(num) = artifact_number else {
        return Err(coded_error(
            StatusCode::BAD_REQUEST,
            "either id or artifact_number is required",
            "validation_error",
        ));
    };
    let conv_id = if let Some(target_raw) = target.filter(|s| !s.trim().is_empty()) {
        match state
            .0
            .targets
            .resolve(
                agent_id,
                target_raw,
                DirectPairAllocation::Forbidden,
                intent,
            )
            .await
        {
            Ok(Ok(stream)) => stream.conversation,
            Ok(Err(refusal)) => return Err(address_refusal_response(refusal)),
            Err(_) => return Err(plain_500()),
        }
    } else if let Some(src) = source_conv {
        src
    } else {
        return Err(coded_error(
            StatusCode::BAD_REQUEST,
            "target is required to resolve artifact_number",
            "target_required",
        ));
    };
    state
        .0
        .store
        .resolve_agent_artifact_home(
            agent_id,
            ArtifactAgentSelector::ByNumberInConversation {
                conversation_id: conv_id,
                artifact_number: num,
            },
        )
        .await
        .map(|(id, _)| id)
        .map_err(refusal_response)
}

#[derive(Deserialize)]
struct AgentCommentsQuery {
    id: Option<String>,
    artifact_number: Option<i64>,
    target: Option<String>,
    status: Option<String>,
    after_seq: Option<i64>,
    limit: Option<usize>,
}

async fn agent_list_comments<T, S, B, P>(
    State(state): State<SharedAgentState<T, S, B, P>>,
    principal: Option<Extension<RuntimePrincipal>>,
    Path(aid): Path<String>,
    Query(query): Query<AgentCommentsQuery>,
) -> Response
where
    T: TargetAddress,
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let (agent_id, source_conv) = match verify_agent_principal(principal, &aid) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let status = match parse_comment_status_filter(query.status.as_deref()) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let (after_seq, limit) = match parse_comments_pagination(query.after_seq, query.limit) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let artifact_id = match resolve_agent_artifact_id(
        &state,
        &agent_id,
        source_conv,
        query.id,
        query.artifact_number,
        query.target.as_deref(),
        DeliveryIntent::Read,
    )
    .await
    {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let selector = ArtifactAgentSelector::ById(artifact_id);

    match state
        .0
        .store
        .list_comments_for_agent(
            &agent_id,
            selector,
            ArtifactCommentsQuery {
                status,
                after_seq,
                limit,
            },
            now_ms(),
        )
        .await
    {
        Ok(page) => (StatusCode::OK, Json(comments_page_json(&page))).into_response(),
        Err(err) => refusal_response(err),
    }
}

#[derive(Deserialize, Validate)]
struct AgentCreateCommentBody {
    #[garde(skip)]
    id: Option<String>,
    #[garde(skip)]
    artifact_number: Option<i64>,
    #[garde(skip)]
    target: Option<String>,
    #[garde(skip)]
    body: String,
    #[garde(skip)]
    version: Option<i64>,
    #[garde(skip)]
    parent_comment_id: Option<String>,
    #[garde(skip)]
    anchor: Option<Value>,
    #[serde(default)]
    #[garde(skip)]
    attachment_ids: Vec<String>,
    #[serde(default)]
    #[garde(skip)]
    resolve_comment_ids: Vec<String>,
}

async fn agent_create_comment<T, S, B, P>(
    State(state): State<SharedAgentState<T, S, B, P>>,
    principal: Option<Extension<RuntimePrincipal>>,
    Path(aid): Path<String>,
    ValidatedJson(payload): ValidatedJson<AgentCreateCommentBody>,
) -> Response
where
    T: TargetAddress,
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let (agent_id, source_conv) = match verify_agent_principal(principal, &aid) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let artifact_id = match resolve_agent_artifact_id(
        &state,
        &agent_id,
        source_conv,
        payload.id,
        payload.artifact_number,
        payload.target.as_deref(),
        DeliveryIntent::Write,
    )
    .await
    {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let comment_id = match mint_artifact_id() {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let anchor_json = payload.anchor.map(|v| v.to_string());
    match state
        .0
        .store
        .create_comment(CreateArtifactCommentCommand {
            id: comment_id,
            artifact_id,
            actor: ArtifactWriteActor::Agent(agent_id),
            version: payload.version,
            parent_comment_id: payload.parent_comment_id,
            anchor_json,
            body: payload.body,
            attachment_ids: payload.attachment_ids,
            draft: false,
            resolve_comment_ids: payload.resolve_comment_ids,
            now_ms: now_ms(),
        })
        .await
    {
        Ok(outcome) => {
            state
                .0
                .publisher
                .publish_artifact_changed(&ArtifactChangedFact {
                    artifact_id: outcome.comment.artifact_id.clone(),
                    artifact_number: outcome.artifact_number,
                    home_conversation_id: outcome.home_conversation_id,
                    current_version: outcome.current_version,
                    status: outcome.artifact_status,
                    reason: ArtifactChangedReason::CommentAdded,
                });
            state.0.publisher.publish_human_notices(&outcome.human_notices);
            state.0.waker.wake_agents(outcome.wakes);
            let mut body = comment_json(&outcome.comment);
            if !outcome.resolved_comments.is_empty()
                && let Some(map) = body.as_object_mut()
            {
                map.insert(
                    "resolved_comments".to_owned(),
                    json!(
                        outcome
                            .resolved_comments
                            .iter()
                            .map(comment_json)
                            .collect::<Vec<_>>()
                    ),
                );
            }
            (StatusCode::CREATED, Json(body)).into_response()
        }
        Err(err) => refusal_response(err),
    }
}

#[derive(Deserialize, Validate)]
struct AgentResolveCommentBody {
    #[garde(skip)]
    id: Option<String>,
    #[garde(skip)]
    artifact_number: Option<i64>,
    #[garde(skip)]
    target: Option<String>,
    #[garde(skip)]
    comment_id: Option<String>,
    #[serde(default)]
    #[garde(skip)]
    comment_ids: Vec<String>,
    #[serde(default = "default_resolved_status")]
    #[garde(skip)]
    status: String,
}

async fn agent_resolve_comment<T, S, B, P>(
    State(state): State<SharedAgentState<T, S, B, P>>,
    principal: Option<Extension<RuntimePrincipal>>,
    Path(aid): Path<String>,
    ValidatedJson(payload): ValidatedJson<AgentResolveCommentBody>,
) -> Response
where
    T: TargetAddress,
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let (agent_id, source_conv) = match verify_agent_principal(principal, &aid) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let Some(status) = ArtifactCommentStatus::parse(payload.status.trim()) else {
        return coded_error(
            StatusCode::BAD_REQUEST,
            "status must be 'resolved' or 'open'",
            "validation_error",
        );
    };
    let is_batch_request = !payload.comment_ids.is_empty();
    let mut comment_ids = Vec::new();
    if let Some(cid) = payload.comment_id {
        let trimmed = cid.trim();
        if !trimmed.is_empty() {
            comment_ids.push(trimmed.to_owned());
        }
    }
    for cid in payload.comment_ids {
        let trimmed = cid.trim();
        if !trimmed.is_empty() {
            comment_ids.push(trimmed.to_owned());
        }
    }
    if comment_ids.is_empty() {
        return coded_error(
            StatusCode::BAD_REQUEST,
            "comment_id or comment_ids is required",
            "validation_error",
        );
    }
    let artifact_id = match resolve_agent_artifact_id(
        &state,
        &agent_id,
        source_conv,
        payload.id,
        payload.artifact_number,
        payload.target.as_deref(),
        DeliveryIntent::Write,
    )
    .await
    {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    match state
        .0
        .store
        .resolve_comment(ResolveArtifactCommentCommand {
            artifact_id,
            comment_ids,
            actor: ArtifactWriteActor::Agent(agent_id),
            status,
            now_ms: now_ms(),
        })
        .await
    {
        Ok(outcome) => {
            let Some(first) = outcome.comments.first() else {
                return plain_500();
            };
            state
                .0
                .publisher
                .publish_artifact_changed(&ArtifactChangedFact {
                    artifact_id: first.artifact_id.clone(),
                    artifact_number: outcome.artifact_number,
                    home_conversation_id: outcome.home_conversation_id,
                    current_version: outcome.current_version,
                    status: outcome.artifact_status,
                    reason: ArtifactChangedReason::CommentResolved,
                });
            state.0.publisher.publish_human_notices(&outcome.human_notices);
            if is_batch_request {
                (
                    StatusCode::OK,
                    Json(json!({
                        "comments": outcome.comments.iter().map(comment_json).collect::<Vec<_>>(),
                    })),
                )
                    .into_response()
            } else {
                (StatusCode::OK, Json(comment_json(first))).into_response()
            }
        }
        Err(err) => refusal_response(err),
    }
}

#[derive(Deserialize, Validate)]
struct AgentFollowBody {
    #[garde(skip)]
    id: Option<String>,
    #[garde(skip)]
    artifact_number: Option<i64>,
    #[garde(skip)]
    target: Option<String>,
    #[serde(default)]
    #[garde(skip)]
    follow: Option<bool>,
}

async fn agent_follow<T, S, B, P>(
    State(state): State<SharedAgentState<T, S, B, P>>,
    principal: Option<Extension<RuntimePrincipal>>,
    Path(aid): Path<String>,
    ValidatedJson(payload): ValidatedJson<AgentFollowBody>,
) -> Response
where
    T: TargetAddress,
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let follow = payload.follow.unwrap_or(true);
    handle_agent_follow(state, principal, aid, payload, follow).await
}

async fn agent_unfollow<T, S, B, P>(
    State(state): State<SharedAgentState<T, S, B, P>>,
    principal: Option<Extension<RuntimePrincipal>>,
    Path(aid): Path<String>,
    ValidatedJson(payload): ValidatedJson<AgentFollowBody>,
) -> Response
where
    T: TargetAddress,
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    handle_agent_follow(state, principal, aid, payload, false).await
}

async fn handle_agent_follow<T, S, B, P>(
    state: SharedAgentState<T, S, B, P>,
    principal: Option<Extension<RuntimePrincipal>>,
    aid: String,
    payload: AgentFollowBody,
    follow: bool,
) -> Response
where
    T: TargetAddress,
    S: ArtifactStorePort,
    B: BlobStore,
    P: ArtifactChangedPublisher,
{
    let (agent_id, source_conv) = match verify_agent_principal(principal, &aid) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let artifact_id = match resolve_agent_artifact_id(
        &state,
        &agent_id,
        source_conv,
        payload.id,
        payload.artifact_number,
        payload.target.as_deref(),
        DeliveryIntent::Write,
    )
    .await
    {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    match state
        .0
        .store
        .set_follow(SetArtifactFollowCommand {
            artifact_id,
            actor: ArtifactWriteActor::Agent(agent_id),
            follow,
            now_ms: now_ms(),
        })
        .await
    {
        Ok(outcome) => {
            state.0.publisher.publish_artifact_changed(&outcome.fact);
            (
                StatusCode::OK,
                Json(json!({ "following": outcome.following })),
            )
                .into_response()
        }
        Err(err) => refusal_response(err),
    }
}

// ── Public Unauthenticated Preview Router (`/artifacts/t/{ticket}/{*rel_path}`) ──

struct PreviewState<S, B> {
    store: S,
    blobs: B,
    ticket_key: PreviewTicketKey,
    preview_origin: Option<String>,
    allowed_origins: Vec<String>,
}

struct SharedPreviewState<S, B>(Arc<PreviewState<S, B>>);

impl<S, B> Clone for SharedPreviewState<S, B> {
    fn clone(&self) -> Self {
        Self(Arc::clone(&self.0))
    }
}

pub fn artifact_preview_router<S, B>(
    store: S,
    blobs: B,
    ticket_key: PreviewTicketKey,
    preview_origin: Option<String>,
    allowed_origins: Vec<String>,
) -> Router
where
    S: ArtifactStorePort + Send + Sync + 'static,
    B: BlobStore + Send + Sync + 'static,
{
    let state = SharedPreviewState(Arc::new(PreviewState {
        store,
        blobs,
        ticket_key,
        preview_origin: preview_origin.map(|s| s.trim_end_matches('/').to_owned()),
        allowed_origins: allowed_origins
            .into_iter()
            .map(|s| s.trim_end_matches('/').to_owned())
            .collect(),
    }));
    Router::new()
        .route(
            PUBLIC_ARTIFACT_PREVIEW_PATH,
            get(serve_preview_file::<S, B>),
        )
        .with_state(state)
}

#[derive(Deserialize)]
struct PreviewPathParams {
    ticket: String,
    rel_path: String,
}

fn sanitize_host_origin(
    headers: &HeaderMap,
    preview_origin: Option<&str>,
    allowed_origins: &[String],
) -> Option<String> {
    if let Some(configured) = preview_origin.filter(|s| !s.is_empty()) {
        return Some(configured.to_owned());
    }
    let raw_host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)?;
    if raw_host.is_empty()
        || !raw_host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']'))
    {
        return None;
    }
    // Recover true external scheme (e.g. https:// behind an HTTP-listening Nginx proxy)
    // whenever Host matches a configured allowed origin.
    let lower_host = raw_host.to_ascii_lowercase();
    for allowed in allowed_origins {
        if let Some((_scheme, rest)) = allowed.split_once("://")
            && rest.to_ascii_lowercase() == lower_host
        {
            return Some(allowed.clone());
        }
    }
    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| raw.split(',').next())
        .map(str::trim)
        .filter(|p| *p == "http" || *p == "https")
        .unwrap_or_else(|| {
            if lower_host.starts_with("127.0.0.1")
                || lower_host.starts_with("localhost")
                || lower_host.starts_with("[::1]")
            {
                "http"
            } else {
                "https"
            }
        });
    Some(format!("{proto}://{raw_host}"))
}

const PREVIEW_HOST_BRIDGE_SCRIPT: &str = r##"<script data-silverhand-host-bridge="1">(function(){if(window.parent===window)return;var m=/(?:^|[#&])__sh_bridge=([A-Za-z0-9_-]+)/.exec(location.hash||"");if(!m)return;var T=m[1],pick=false,hoverEl=null,hoverBox=null,hoverTag=null,hiTimer=0,hiNodes=[];function post(type,extra){var msg={type:type,token:T};if(extra){for(var k in extra)msg[k]=extra[k];}window.parent.postMessage(msg,"*");}function cssEsc(s){return (window.CSS&&CSS.escape)?CSS.escape(s):String(s).replace(/([^\w-])/g,"\\$1");}function buildSelector(el){if(!el||el.nodeType!==1)return "";if(el.id)return "#"+cssEsc(el.id);var tid=el.getAttribute("data-testid");if(tid)return '[data-testid="'+cssEsc(tid)+'"]';var parts=[],cur=el,depth=0;while(cur&&cur.nodeType===1&&cur!==document.body&&cur!==document.documentElement&&depth<4){var tag=cur.tagName.toLowerCase();if(cur.id){parts.unshift("#"+cssEsc(cur.id));break;}var idx=1,sib=cur.previousElementSibling;while(sib){if(sib.tagName===cur.tagName)idx++;sib=sib.previousElementSibling;}parts.unshift(tag+":nth-of-type("+idx+")");cur=cur.parentElement;depth++;}return parts.join(" > ")||el.tagName.toLowerCase();}function elemLabel(el){var aria=el.getAttribute("aria-label")||el.getAttribute("title")||el.getAttribute("alt")||"";if(aria.trim())return aria.trim().slice(0,80);var txt=(el.innerText||el.textContent||"").replace(/\s+/g," ").trim();if(txt)return txt.slice(0,60);var tag=el.tagName.toLowerCase();return el.id?tag+"#"+el.id:"<"+tag+">";}function ensureHover(){if(!hoverBox){hoverBox=document.createElement("div");hoverBox.setAttribute("data-sh-bridge-ui","1");hoverBox.style.cssText="position:fixed;pointer-events:none;z-index:2147483646;border:1.5px solid #d99b00;background:rgba(255,215,94,0.18);box-shadow:0 0 0 3px rgba(255,215,94,0.28);border-radius:5px;box-sizing:border-box;display:none;";hoverTag=document.createElement("div");hoverTag.style.cssText="position:absolute;top:-22px;left:-1.5px;background:#18181b;color:#ffd75e;font:500 11px/16px ui-monospace,SFMono-Regular,Menlo,monospace;padding:1px 6px;border-radius:4px;white-space:nowrap;max-width:220px;overflow:hidden;text-overflow:ellipsis;";hoverBox.appendChild(hoverTag);document.documentElement.appendChild(hoverBox);}}function setPickMode(on){pick=!!on;document.documentElement.style.cursor=pick?"crosshair":"";if(!pick){hoverEl=null;if(hoverBox)hoverBox.style.display="none";}else{ensureHover();post("sh:artifact:selection-clear");}}function collectText(){var w=document.createTreeWalker(document.body||document.documentElement,NodeFilter.SHOW_TEXT),segs=[],full="",n;while((n=w.nextNode())){var p=n.parentElement;if(p&&(p.tagName==="SCRIPT"||p.tagName==="STYLE"||p.closest("[data-sh-bridge-ui]")))continue;var v=n.nodeValue||"";if(v.length){segs.push({node:n,start:full.length,end:full.length+v.length});full+=v;}}return {full:full,segs:segs};}function emitSelection(){if(pick)return;var sel=window.getSelection();if(!sel||sel.isCollapsed||sel.rangeCount===0){post("sh:artifact:selection-clear");return;}var text=sel.toString().trim();if(!text){post("sh:artifact:selection-clear");return;}var range=sel.getRangeAt(0),r=range.getBoundingClientRect();if(r.width===0&&r.height===0){post("sh:artifact:selection-clear");return;}var quote=text.slice(0,240),prefix="",suffix="";var col=collectText(),idx=col.full.indexOf(quote);if(idx>=0){prefix=col.full.slice(Math.max(0,idx-32),idx).replace(/\s+/g," ").trimStart();suffix=col.full.slice(idx+quote.length,idx+quote.length+32).replace(/\s+/g," ").trimEnd();}post("sh:artifact:selection",{quote:quote,prefix:prefix,suffix:suffix,rect:{top:r.top,bottom:r.bottom,left:r.left,right:r.right}});}function clearHi(){if(hiTimer){clearTimeout(hiTimer);hiTimer=0;}for(var i=0;i<hiNodes.length;i++){if(hiNodes[i].parentNode)hiNodes[i].parentNode.removeChild(hiNodes[i]);}hiNodes=[];}function safeColor(c){return (typeof c==="string"&&/^(#[0-9a-fA-F]{3,8}|rgb\([0-9,.\s%]+\))$/.test(c.trim()))?c.trim():"#ffd75e";}function flashRects(rects,isText,color){clearHi();var c=safeColor(color);for(var i=0;i<rects.length;i++){var r=rects[i];if(!r||r.width<=0||r.height<=0)continue;var padX=isText?2:3,padY=isText?1:3;var d=document.createElement("div");d.setAttribute("data-sh-bridge-ui","1");d.style.cssText="position:fixed;pointer-events:none;z-index:2147483645;left:"+(r.left-padX)+"px;top:"+(r.top-padY)+"px;width:"+(r.width+padX*2)+"px;height:"+(r.height+padY*2)+"px;opacity:0;transition:opacity 240ms ease;"+(isText?"background:color-mix(in srgb,"+c+" 52%,transparent);box-shadow:0 0 0 1px color-mix(in srgb,"+c+" 80%,transparent);border-radius:3px;":"background:color-mix(in srgb,"+c+" 28%,transparent);box-shadow:inset 0 0 0 2px "+c+",0 0 0 4px color-mix(in srgb,"+c+" 30%,transparent);border-radius:6px;");document.documentElement.appendChild(d);hiNodes.push(d);}requestAnimationFrame(function(){for(var k=0;k<hiNodes.length;k++)hiNodes[k].style.opacity="1";});hiTimer=setTimeout(function(){for(var j=0;j<hiNodes.length;j++){hiNodes[j].style.transition="opacity 420ms ease";hiNodes[j].style.opacity="0";}hiTimer=setTimeout(clearHi,450);},2000);}function findQuoteRange(anchor){var needle=(anchor.quote||"").trim();if(!needle)return null;var col=collectText(),full=col.full,segs=col.segs,start=-1,end=-1,cands=[],from=0;while(from<=full.length){var i=full.indexOf(needle,from);if(i<0)break;cands.push(i);from=i+Math.max(1,needle.length);}if(cands.length===1){start=cands[0];end=start+needle.length;}else if(cands.length>1){var wp=(anchor.prefix||"").trim(),ws=(anchor.suffix||"").trim(),best=cands[0],bs=-1;for(var k=0;k<cands.length;k++){var ci=cands[k],sc=0;if(wp&&full.slice(Math.max(0,ci-40),ci).replace(/\s+/g," ").trimEnd().endsWith(wp))sc+=2;if(ws&&full.slice(ci+needle.length,ci+needle.length+40).replace(/\s+/g," ").trimStart().startsWith(ws))sc+=2;if(sc>bs){bs=sc;best=ci;}}start=best;end=best+needle.length;}else{var nc=[],map=[],sp=false;for(var j=0;j<full.length;j++){var ch=full[j];if(/\s/.test(ch)){if(!sp&&nc.length){nc.push(" ");map.push(j);sp=true;}}else{nc.push(ch.toLowerCase());map.push(j);sp=false;}}var nn=needle.replace(/\s+/g," ").toLowerCase(),hit=nc.join("").indexOf(nn);if(hit>=0){start=map[hit];end=map[Math.min(map.length-1,hit+nn.length-1)]+1;}}if(start<0||end<=start)return null;var sn=null,so=0,en=null,eo=0;for(var s=0;s<segs.length;s++){var g=segs[s];if(!sn&&g.end>start){sn=g.node;so=Math.max(0,start-g.start);}if(g.end>=end){en=g.node;eo=Math.max(0,end-g.start);break;}}if(!sn||!en)return null;var rng=document.createRange();rng.setStart(sn,so);rng.setEnd(en,eo);return rng;}function highlightAnchor(anchor,color){if(!anchor)return false;if(anchor.kind==="element"){var el=null;try{el=document.querySelector(anchor.selector);}catch(e){}if(el){el.scrollIntoView({behavior:"smooth",block:"center"});setTimeout(function(){flashRects([el.getBoundingClientRect()],false,color);},220);return true;}if(anchor.point&&typeof anchor.point.x==="number"&&typeof anchor.point.y==="number"){var docW=Math.max(document.documentElement.scrollWidth,window.innerWidth),docH=Math.max(document.documentElement.scrollHeight,window.innerHeight);var px=anchor.point.x*docW,py=anchor.point.y*docH;window.scrollTo({top:Math.max(0,py-window.innerHeight/2),behavior:"smooth"});setTimeout(function(){flashRects([{left:px-window.scrollX-14,top:py-window.scrollY-14,width:28,height:28}],false,color);},220);return true;}return false;}if(anchor.kind==="text_quote"){var rng=findQuoteRange(anchor);if(!rng)return false;var pe=rng.startContainer.nodeType===3?rng.startContainer.parentElement:rng.startContainer;if(pe&&pe.scrollIntoView)pe.scrollIntoView({behavior:"smooth",block:"center"});setTimeout(function(){var list=rng.getClientRects(),arr=[];for(var i=0;i<list.length;i++)arr.push(list[i]);if(arr.length===0)arr.push(rng.getBoundingClientRect());flashRects(arr,true,color);},220);return true;}return false;}var mouseDown=false,selTimer=0;function scheduleSel(){if(selTimer)clearTimeout(selTimer);selTimer=setTimeout(function(){selTimer=0;emitSelection();},180);}document.addEventListener("mousedown",function(){mouseDown=true;});document.addEventListener("mouseup",function(){mouseDown=false;if(selTimer){clearTimeout(selTimer);selTimer=0;}setTimeout(emitSelection,0);});document.addEventListener("touchend",function(){if(!pick)scheduleSel();},{passive:true});document.addEventListener("keyup",function(e){if(e.shiftKey)setTimeout(emitSelection,0);});document.addEventListener("selectionchange",function(){var s=window.getSelection();if(!s||s.isCollapsed){if(selTimer){clearTimeout(selTimer);selTimer=0;}post("sh:artifact:selection-clear");return;}if(!pick&&!mouseDown)scheduleSel();});document.addEventListener("scroll",function(){if(!window.matchMedia||window.matchMedia("(pointer: fine)").matches)post("sh:artifact:selection-clear");},true);document.addEventListener("mousemove",function(e){if(!pick)return;var el=document.elementFromPoint(e.clientX,e.clientY);if(!el||el.closest("[data-sh-bridge-ui]")){if(hoverBox)hoverBox.style.display="none";hoverEl=null;return;}hoverEl=el;ensureHover();var r=el.getBoundingClientRect();hoverBox.style.display="block";hoverBox.style.left=r.left+"px";hoverBox.style.top=r.top+"px";hoverBox.style.width=r.width+"px";hoverBox.style.height=r.height+"px";hoverTag.textContent=elemLabel(el);},true);document.addEventListener("click",function(e){if(!pick)return;e.preventDefault();e.stopPropagation();var el=hoverEl||document.elementFromPoint(e.clientX,e.clientY);setPickMode(false);if(!el)return;var docW=Math.max(document.documentElement.scrollWidth,window.innerWidth)||1;var docH=Math.max(document.documentElement.scrollHeight,window.innerHeight)||1;var excerpt=(el.innerText||el.textContent||"").replace(/\s+/g," ").trim().slice(0,120);var er=el.getBoundingClientRect();post("sh:artifact:element-picked",{selector:buildSelector(el),label:elemLabel(el),text_excerpt:excerpt,rect:{top:er.top,bottom:er.bottom,left:er.left,right:er.right},point:{x:Math.min(1,Math.max(0,(e.clientX+window.scrollX)/docW)),y:Math.min(1,Math.max(0,(e.clientY+window.scrollY)/docH))}});},true);document.addEventListener("keydown",function(e){if(e.key==="Escape"){if(pick){setPickMode(false);post("sh:artifact:pick-mode-ended");}else{post("sh:artifact:selection-clear");}}},true);window.addEventListener("message",function(e){var d=e.data;if(!d||typeof d!=="object"||d.token!==T)return;if(d.type==="sh:artifact:pick-mode"){setPickMode(!!d.enabled);}else if(d.type==="sh:artifact:highlight"){var ok=highlightAnchor(d.anchor,d.color);post("sh:artifact:highlight-result",{found:ok});}});post("sh:artifact:ready");})();</script>"##;

fn inject_preview_host_bridge(bytes: Vec<u8>) -> Vec<u8> {
    let Ok(html) = String::from_utf8(bytes.clone()) else {
        return bytes;
    };
    let lower = html.to_ascii_lowercase();
    let insert_at = lower
        .rfind("</body>")
        .or_else(|| lower.rfind("</html>"))
        .unwrap_or(html.len());
    let mut out = String::with_capacity(html.len() + PREVIEW_HOST_BRIDGE_SCRIPT.len());
    out.push_str(&html[..insert_at]);
    out.push_str(PREVIEW_HOST_BRIDGE_SCRIPT);
    out.push_str(&html[insert_at..]);
    out.into_bytes()
}

/// Whitelist of MIME types allowed to render inline on the preview route.
/// Active XML/SVG/XHTML and unknown declared types are forced to download (`attachment`).
fn is_preview_inline_safe(content_type: &str) -> bool {
    let mime = content_type
        .split(';')
        .next()
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        mime.as_str(),
        "text/html"
            | "text/css"
            | "application/javascript"
            | "text/javascript"
            | "application/json"
            | "text/plain"
            | "text/markdown"
            | "text/csv"
            | "image/png"
            | "image/jpeg"
            | "image/webp"
            | "image/gif"
            | "image/avif"
            | "image/x-icon"
            | "font/woff2"
            | "font/woff"
            | "font/ttf"
            | "font/otf"
            | "application/wasm"
    )
}

fn request_matches_configured_origin(headers: &HeaderMap, configured_origin: &str) -> bool {
    let Some((_, configured_host)) = configured_origin.split_once("://") else {
        return false;
    };
    let configured_host = configured_host.trim_end_matches('/').to_ascii_lowercase();
    let Some(req_host) = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_ascii_lowercase())
    else {
        return false;
    };
    !req_host.is_empty() && req_host == configured_host
}

async fn serve_preview_file<S, B>(
    State(state): State<SharedPreviewState<S, B>>,
    headers: HeaderMap,
    Path(params): Path<PreviewPathParams>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
{
    // When a dedicated preview origin is configured, refuse preview traffic on
    // any other host (e.g. the main API host) so untrusted content stays isolated.
    if let Some(configured) = state.0.preview_origin.as_deref().filter(|s| !s.is_empty())
        && !request_matches_configured_origin(&headers, configured)
    {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    }
    // Deliberately ignores Cookie / Authorization headers — ticket is the sole authority.
    let Some(claims) = state.0.ticket_key.verify(&params.ticket, now_ms()) else {
        return (StatusCode::FORBIDDEN, "invalid or expired preview ticket").into_response();
    };
    let rel_path = match NormalizedRelPath::parse(&params.rel_path) {
        Ok(p) => p,
        Err(_) => return (StatusCode::BAD_REQUEST, "invalid file path").into_response(),
    };
    let (file, _entry_path) = match state
        .0
        .store
        .get_file_for_preview(&claims.artifact_id, claims.version, &rel_path)
        .await
    {
        Ok(v) => v,
        Err(ArtifactStoreRefusal::NotFound) => {
            return (StatusCode::NOT_FOUND, "not found").into_response();
        }
        Err(err) => return refusal_response(err),
    };

    let stored = StoredBlob::new(file.storage, file.storage_key.clone());
    let bytes = match state.0.blobs.read(&stored).await {
        Ok(BlobReadOutcome::Found(blob)) => blob.into_bytes(),
        Ok(BlobReadOutcome::Missing) => {
            return (StatusCode::NOT_FOUND, "blob not found").into_response();
        }
        Err(err) => {
            tracing::error!(
                error_chain = crate::foundation::safe_log_field::safe_display(
                    &crate::foundation::error::describe(&err)
                ),
                "artifact preview blob read failed"
            );
            return plain_500();
        }
    };

    let lower = file.rel_path.to_ascii_lowercase();
    let is_html = lower.ends_with(".html")
        || lower.ends_with(".htm")
        || file
            .content_type
            .to_ascii_lowercase()
            .starts_with("text/html");
    let body_bytes = if is_html {
        inject_preview_host_bridge(bytes)
    } else {
        bytes
    };

    let mut resp = (StatusCode::OK, Body::from(body_bytes)).into_response();
    let h = resp.headers_mut();
    if let Ok(ct) = HeaderValue::from_str(&file.content_type) {
        h.insert(header::CONTENT_TYPE, ct);
    }
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    h.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    h.insert(
        HeaderName::from_static("cross-origin-resource-policy"),
        HeaderValue::from_static("cross-origin"),
    );
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );

    if is_html {
        let origin = sanitize_host_origin(
            &headers,
            state.0.preview_origin.as_deref(),
            &state.0.allowed_origins,
        )
        .unwrap_or_else(|| "http://127.0.0.1".to_owned());
        let ticket_prefix = format!("{origin}/artifacts/t/{}/", params.ticket);
        let csp = build_preview_csp(&ticket_prefix);
        if let Ok(csp_val) = HeaderValue::from_str(&csp) {
            h.insert(header::CONTENT_SECURITY_POLICY, csp_val);
        }
    } else {
        // Every non-HTML preview response also gets a strict sandbox CSP so active
        // payloads (SVG/XML/etc.) can never execute same-origin scripts.
        h.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'none'; sandbox"),
        );
        if !is_preview_inline_safe(&file.content_type) {
            h.insert(
                header::CONTENT_DISPOSITION,
                HeaderValue::from_static("attachment"),
            );
        }
    }
    resp
}

async fn serve_authenticated_file<B: BlobStore>(blobs: &B, file: &ArtifactFileRecord) -> Response {
    let stored = StoredBlob::new(file.storage, file.storage_key.clone());
    let bytes = match blobs.read(&stored).await {
        Ok(BlobReadOutcome::Found(blob)) => blob.into_bytes(),
        Ok(BlobReadOutcome::Missing) => {
            return coded_error(
                StatusCode::NOT_FOUND,
                "artifact file blob missing",
                "not_found",
            );
        }
        Err(err) => {
            tracing::error!(
                error_chain = crate::foundation::safe_log_field::safe_display(
                    &crate::foundation::error::describe(&err)
                ),
                "artifact file blob read failed"
            );
            return plain_500();
        }
    };
    let mut resp = (StatusCode::OK, Body::from(bytes)).into_response();
    let h = resp.headers_mut();
    if let Ok(ct) = HeaderValue::from_str(&file.content_type) {
        h.insert(header::CONTENT_TYPE, ct);
    }
    h.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_static("attachment"),
    );
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; sandbox"),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    resp
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::Request;
    use http_body::Body as _;
    use silverhand_backend_core::foundation::blob_store::StorageKind;
    use silverhand_backend_filesystem::foundation::blob_store::LocalBlobStore;
    use silverhand_backend_sqlite::conversation_messaging::messaging::collaboration::artifact::SqliteArtifactStore;
    use silverhand_backend_sqlite::foundation::database::open_shared;
    use silverhand_backend_sqlite::foundation::database_startup::prepare_database;
    use std::sync::Mutex;
    use tower::ServiceExt;

    #[derive(Clone, Default)]
    struct RecordingPublisher(Arc<Mutex<Vec<ArtifactChangedFact>>>);

    impl ArtifactChangedPublisher for RecordingPublisher {
        fn publish_artifact_changed(&self, fact: &ArtifactChangedFact) {
            self.0.lock().unwrap().push(fact.clone());
        }
    }

    async fn read_body_bytes(resp: Response) -> Vec<u8> {
        let mut body = resp.into_body();
        let mut out = Vec::new();
        while let Some(Ok(frame)) =
            std::future::poll_fn(|cx| std::pin::Pin::new(&mut body).poll_frame(cx)).await
        {
            if let Ok(data) = frame.into_data() {
                out.extend_from_slice(&data);
            }
        }
        out
    }

    #[tokio::test]
    async fn full_artifact_lifecycle_and_ticket_preview_isolation() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("db.sqlite");
        prepare_database(&db_path, false).await.unwrap();
        let pool = open_shared(&db_path).await.unwrap();
        let blobs = LocalBlobStore::open(&tmp.path().join("blobs"))
            .await
            .unwrap();

        // Seed minimal workspace + channel + human member
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        sqlx::query(
            "INSERT INTO users (id, name, display_name, created_at, updated_at) \
             VALUES ('u1', 'shiki', 'Shiki', 1000, 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO workspaces (id, name, name_key, created_at, updated_at, owner_user_id) \
             VALUES ('ws1', 'silverhand', 'silverhand', 1000, 1000, 'u1')",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO workspace_users (workspace_id, user_id, role, joined_at) \
             VALUES ('ws1', 'u1', 'owner', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversations (id, workspace_id, placement_kind, title, title_key, visibility, roster_policy, created_at, updated_at) \
             VALUES ('conv1', 'ws1', 'workspace', 'general', 'general', 'public', 'open', 1000, 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversation_users (conversation_id, user_id, joined_at) \
             VALUES ('conv1', 'u1', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();

        let store = SqliteArtifactStore::from_pool(pool);
        let publisher = RecordingPublisher::default();
        let key = PreviewTicketKey::generate(
            &silverhand_backend_core::host_runtime::environment::OsEntropy,
        )
        .unwrap();
        let human_router = human_artifacts_router(
            store.clone(),
            blobs.clone(),
            publisher.clone(),
            Arc::new(silverhand_backend_core::conversation_messaging::messaging::collaboration::artifact::NoopArtifactNoticeWaker),
            key.clone(),
            None,
        );
        let preview_router = artifact_preview_router(
            store.clone(),
            blobs.clone(),
            key.clone(),
            None,
            vec!["https://silverhand.taobao.net".to_owned()],
        );

        // 1. Create multi-file bundle via store + blobs
        let ns = BlobNamespace::from_segments(["artifacts", "art_test_1"]).unwrap();
        let html_bytes = b"<!doctype html><script type='module' src='./app.js'></script>".to_vec();
        let js_bytes = b"console.log('hi');".to_vec();
        let svg_bytes =
            b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>".to_vec();
        let html_blob = blobs
            .put(&ns, "text/html", html_bytes.clone())
            .await
            .unwrap();
        let js_blob = blobs
            .put(&ns, "application/javascript", js_bytes.clone())
            .await
            .unwrap();
        let svg_blob = blobs
            .put(&ns, "image/svg+xml", svg_bytes.clone())
            .await
            .unwrap();

        let created = store
            .create_artifact(CreateArtifactCommand {
                id: "art_test_1".to_owned(),
                actor: ArtifactWriteActor::Human(UserId::parse("u1").unwrap()),
                home_conversation_id: ConversationId::parse("conv1").unwrap(),
                thread_root_id: None,
                title: "Prototype".to_owned(),
                entry_path: NormalizedRelPath::parse("index.html").unwrap(),
                kind: ArtifactKind::Bundle,
                note: "v1".to_owned(),
                source_message_id: None,
                files: vec![
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("index.html").unwrap(),
                        content_type: "text/html; charset=utf-8".to_owned(),
                        size: html_bytes.len() as i64,
                        sha256: sha256_hex(&html_bytes),
                        storage: StorageKind::Local,
                        storage_key: html_blob.key().clone(),
                    },
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("app.js").unwrap(),
                        content_type: "application/javascript; charset=utf-8".to_owned(),
                        size: js_bytes.len() as i64,
                        sha256: sha256_hex(&js_bytes),
                        storage: StorageKind::Local,
                        storage_key: js_blob.key().clone(),
                    },
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("icon.svg").unwrap(),
                        content_type: "image/svg+xml".to_owned(),
                        size: svg_bytes.len() as i64,
                        sha256: sha256_hex(&svg_bytes),
                        storage: StorageKind::Local,
                        storage_key: svg_blob.key().clone(),
                    },
                ],
                now_ms: 2000,
            })
            .await
            .unwrap();
        assert_eq!(created.summary.artifact_number, 1);
        assert_eq!(created.summary.current_version, 1);
        assert_eq!(created.files.len(), 3);

        // 2. Mint preview ticket via human route (Extension<UserId>)
        let mut req = Request::builder()
            .method("POST")
            .uri("/api/artifacts/art_test_1/versions/1/preview-ticket")
            .body(Body::empty())
            .unwrap();
        req.extensions_mut().insert(UserId::parse("u1").unwrap());
        let resp = human_router.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let ticket_json: Value = serde_json::from_slice(&read_body_bytes(resp).await).unwrap();
        let entry_url = ticket_json["entry_url"].as_str().unwrap();
        let ticket = ticket_json["ticket"].as_str().unwrap();
        assert!(entry_url.starts_with("/artifacts/t/"));
        assert!(entry_url.ends_with("/index.html"));

        // 3. Fetch HTML via public preview route — simulates 80-port Nginx sending X-Forwarded-Proto: http
        //    and proves allowed_origins recovers https://silverhand.taobao.net in CSP!
        let req = Request::builder()
            .method("GET")
            .uri(entry_url)
            .header(header::HOST, "silverhand.taobao.net")
            .header("x-forwarded-proto", "http")
            .header(header::COOKIE, "sh_session=SHOULD_BE_IGNORED")
            .body(Body::empty())
            .unwrap();
        let resp = preview_router.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let csp = resp
            .headers()
            .get(header::CONTENT_SECURITY_POLICY)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(csp.starts_with("sandbox allow-scripts allow-forms; "));
        assert!(csp.contains(&format!(
            "connect-src https://silverhand.taobao.net/artifacts/t/{ticket}/;"
        )));
        assert_eq!(
            resp.headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .unwrap(),
            "*"
        );
        assert_eq!(
            resp.headers().get(header::REFERRER_POLICY).unwrap(),
            "no-referrer"
        );

        // 4. Fetch relative JS subresource with the same ticket (non-HTML still gets sandbox CSP + no-store)
        let req = Request::builder()
            .method("GET")
            .uri(format!("/artifacts/t/{ticket}/app.js"))
            .body(Body::empty())
            .unwrap();
        let resp = preview_router.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get(header::CONTENT_SECURITY_POLICY).unwrap(),
            "default-src 'none'; sandbox"
        );
        assert_eq!(
            resp.headers().get(header::CACHE_CONTROL).unwrap(),
            "private, no-store"
        );
        assert!(resp.headers().get(header::CONTENT_DISPOSITION).is_none());
        assert_eq!(read_body_bytes(resp).await, js_bytes);

        // 4a. Active SVG preview is forced to attachment + strict sandbox CSP + nosniff
        let svg_req = Request::builder()
            .method("GET")
            .uri(format!("/artifacts/t/{ticket}/icon.svg"))
            .body(Body::empty())
            .unwrap();
        let resp = preview_router.clone().oneshot(svg_req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get(header::CONTENT_DISPOSITION).unwrap(),
            "attachment"
        );
        assert_eq!(
            resp.headers().get(header::CONTENT_SECURITY_POLICY).unwrap(),
            "default-src 'none'; sandbox"
        );
        assert_eq!(
            resp.headers().get(header::X_CONTENT_TYPE_OPTIONS).unwrap(),
            "nosniff"
        );
        assert_eq!(
            resp.headers().get(header::CACHE_CONTROL).unwrap(),
            "private, no-store"
        );

        // 4b. Configured preview origin refuses requests arriving on the main API host
        let isolated_preview_router = artifact_preview_router(
            store.clone(),
            blobs.clone(),
            key.clone(),
            Some("https://preview.silverhand.build".to_owned()),
            vec!["https://api.silverhand.build".to_owned()],
        );
        let wrong_host_req = Request::builder()
            .method("GET")
            .uri(format!("/artifacts/t/{ticket}/index.html"))
            .header(header::HOST, "api.silverhand.build")
            .body(Body::empty())
            .unwrap();
        let resp = isolated_preview_router
            .clone()
            .oneshot(wrong_host_req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        let right_host_req = Request::builder()
            .method("GET")
            .uri(format!("/artifacts/t/{ticket}/index.html"))
            .header(header::HOST, "preview.silverhand.build")
            .body(Body::empty())
            .unwrap();
        let resp = isolated_preview_router
            .oneshot(right_host_req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // 4c. Authenticated file endpoint forces attachment + sandbox CSP + no-store
        let auth_file_req = Request::builder()
            .method("GET")
            .uri("/api/artifacts/art_test_1/versions/1/files/index.html")
            .body(Body::empty())
            .unwrap();
        let mut auth_file_req = auth_file_req;
        auth_file_req
            .extensions_mut()
            .insert(UserId::parse("u1").unwrap());
        let resp = human_router.clone().oneshot(auth_file_req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get(header::CONTENT_DISPOSITION).unwrap(),
            "attachment"
        );
        assert_eq!(
            resp.headers().get(header::CONTENT_SECURITY_POLICY).unwrap(),
            "default-src 'none'; sandbox"
        );
        assert_eq!(
            resp.headers().get(header::CACHE_CONTROL).unwrap(),
            "private, no-store"
        );

        // 5. Reject tampered ticket with 403
        let req = Request::builder()
            .method("GET")
            .uri(format!("/artifacts/t/{ticket}tampered/index.html"))
            .body(Body::empty())
            .unwrap();
        let resp = preview_router.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // 6. Settle artifact -> reject subsequent push with ArtifactSettled
        let settled = store
            .settle_artifact(SettleArtifactCommand {
                artifact_id: "art_test_1".to_owned(),
                actor: ArtifactWriteActor::Human(UserId::parse("u1").unwrap()),
                status: ArtifactStatus::Settled,
                now_ms: 3000,
            })
            .await
            .unwrap();
        assert_eq!(settled.summary.status, ArtifactStatus::Settled);
        let push_err = store
            .push_version(PushArtifactVersionCommand {
                artifact_id: "art_test_1".to_owned(),
                actor: ArtifactWriteActor::Human(UserId::parse("u1").unwrap()),
                base_version: Some(1),
                title: None,
                entry_path: NormalizedRelPath::parse("index.html").unwrap(),
                kind: ArtifactKind::Html,
                note: "blocked".to_owned(),
                files: vec![ArtifactFileInput {
                    rel_path: NormalizedRelPath::parse("index.html").unwrap(),
                    content_type: "text/html; charset=utf-8".to_owned(),
                    size: html_bytes.len() as i64,
                    sha256: sha256_hex(&html_bytes),
                    storage: StorageKind::Local,
                    storage_key: html_blob.key().clone(),
                }],
                deleted_paths: Vec::new(),
                single_file_mode: false,
                now_ms: 3100,
            })
            .await
            .unwrap_err();
        assert!(matches!(
            push_err,
            ArtifactStoreRefusal::ArtifactSettled { current_version: 1 }
        ));
    }

    #[tokio::test]
    async fn m2_comments_drafts_out_of_channel_notices_freshness_and_merge() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("db.sqlite");
        prepare_database(&db_path, false).await.unwrap();
        let pool = open_shared(&db_path).await.unwrap();
        let blobs = LocalBlobStore::open(&tmp.path().join("blobs"))
            .await
            .unwrap();

        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        sqlx::query(
            "INSERT INTO users (id, name, display_name, created_at, updated_at) \
             VALUES ('u1', 'shiki', 'Shiki', 1000, 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO hosts (id, name, kind, created_at) \
             VALUES ('h1', 'mac', 'local', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agents (id, host_id, name, display_name, runtime, created_by_user_id, created_at, updated_at) \
             VALUES ('a1', 'h1', 'Shannon', 'Shannon', 'claude', 'u1', 1000, 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO workspaces (id, name, name_key, created_at, updated_at, owner_user_id) \
             VALUES ('ws1', 'silverhand', 'silverhand', 1000, 1000, 'u1')",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO workspace_users (workspace_id, user_id, role, joined_at) \
             VALUES ('ws1', 'u1', 'owner', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversations (id, workspace_id, placement_kind, title, title_key, visibility, roster_policy, created_at, updated_at) \
             VALUES ('conv1', 'ws1', 'workspace', 'general', 'general', 'public', 'open', 1000, 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversation_users (conversation_id, user_id, joined_at) \
             VALUES ('conv1', 'u1', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversation_agents (conversation_id, agent_id, joined_at) \
             VALUES ('conv1', 'a1', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();

        let store = SqliteArtifactStore::from_pool(pool.clone());
        let ns = BlobNamespace::from_segments(["artifacts", "art_m2"]).unwrap();
        let f1_v1 = b"# Spec v1".to_vec();
        let f2_v1 = b"const x = 1;".to_vec();
        let b1 = blobs
            .put(&ns, "text/markdown", f1_v1.clone())
            .await
            .unwrap();
        let b2 = blobs
            .put(&ns, "application/javascript", f2_v1.clone())
            .await
            .unwrap();

        let a1 = AgentId::parse("a1").unwrap();
        let u1 = UserId::parse("u1").unwrap();
        let conv1 = ConversationId::parse("conv1").unwrap();

        // 1. Agent creates 2-file artifact (auto-follows a1).
        store
            .create_artifact(CreateArtifactCommand {
                id: "art_m2".to_owned(),
                actor: ArtifactWriteActor::Agent(a1.clone()),
                home_conversation_id: conv1.clone(),
                thread_root_id: None,
                title: "Spec".to_owned(),
                entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                kind: ArtifactKind::Markdown,
                note: "v1".to_owned(),
                source_message_id: None,
                files: vec![
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("spec.md").unwrap(),
                        content_type: "text/markdown; charset=utf-8".to_owned(),
                        size: f1_v1.len() as i64,
                        sha256: sha256_hex(&f1_v1),
                        storage: StorageKind::Local,
                        storage_key: b1.key().clone(),
                    },
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("app.js").unwrap(),
                        content_type: "application/javascript".to_owned(),
                        size: f2_v1.len() as i64,
                        sha256: sha256_hex(&f2_v1),
                        storage: StorageKind::Local,
                        storage_key: b2.key().clone(),
                    },
                ],
                now_ms: 2000,
            })
            .await
            .unwrap();

        // 2. Human saves 2 drafts: zero notices, zero wakes, zero messages.
        for (cid, body) in [("c_d1", "Tighten title"), ("c_d2", "Fix spacing")] {
            let out = store
                .create_comment(CreateArtifactCommentCommand {
                    id: cid.to_owned(),
                    artifact_id: "art_m2".to_owned(),
                    actor: ArtifactWriteActor::Human(u1.clone()),
                    version: Some(1),
                    parent_comment_id: None,
                    anchor_json: Some(
                        json!({"file":"spec.md","kind":"text_quote","quote":"Spec v1"}).to_string(),
                    ),
                    body: body.to_owned(),
                    attachment_ids: Vec::new(),
                    draft: true,
                    resolve_comment_ids: Vec::new(),
                    now_ms: 2100,
                })
                .await
                .unwrap();
            assert!(out.wakes.is_empty());
        }
        let inbox_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conversation_inboxes")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(inbox_count, 0);

        // 3. Human submits review -> 1 combined turn notice in conversation_inboxes, 0 rows in messages.
        let review = store
            .submit_review(SubmitArtifactReviewCommand {
                artifact_id: "art_m2".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                review_id: "rev_1".to_owned(),
                now_ms: 2200,
            })
            .await
            .unwrap();
        assert_eq!(review.comments.len(), 2);
        assert_eq!(review.wakes.len(), 1);
        assert_eq!(review.wakes[0].agent_id, a1);

        let msg_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            msg_count, 0,
            "artifact review must NOT insert channel messages"
        );
        let notice_row: (Option<String>, Option<String>, Option<String>) = sqlx::query_as(
            "SELECT message_id, notice_kind, delivery_kind FROM conversation_inboxes",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(notice_row.0, None);
        assert_eq!(notice_row.1.as_deref(), Some("artifact"));
        assert_eq!(notice_row.2.as_deref(), Some("turn"));

        // 4. Agent tries to push without reading comments -> FreshnessHold (artifact_stale).
        let f1_v2 = b"# Spec v2".to_vec();
        let b1_v2 = blobs
            .put(&ns, "text/markdown", f1_v2.clone())
            .await
            .unwrap();
        let stale = store
            .push_version(PushArtifactVersionCommand {
                artifact_id: "art_m2".to_owned(),
                actor: ArtifactWriteActor::Agent(a1.clone()),
                base_version: Some(1),
                title: None,
                entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                kind: ArtifactKind::Markdown,
                note: "v2".to_owned(),
                files: vec![
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("spec.md").unwrap(),
                        content_type: "text/markdown; charset=utf-8".to_owned(),
                        size: f1_v2.len() as i64,
                        sha256: sha256_hex(&f1_v2),
                        storage: StorageKind::Local,
                        storage_key: b1_v2.key().clone(),
                    },
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("app.js").unwrap(),
                        content_type: "application/javascript".to_owned(),
                        size: f2_v1.len() as i64,
                        sha256: sha256_hex(&f2_v1),
                        storage: StorageKind::Local,
                        storage_key: b2.key().clone(),
                    },
                ],
                deleted_paths: Vec::new(),
                single_file_mode: false,
                now_ms: 2300,
            })
            .await
            .unwrap_err();
        assert!(matches!(
            stale,
            ArtifactStoreRefusal::FreshnessHold {
                unread_count: 2,
                ..
            }
        ));

        // 4b. `detail_for_agent` (read/pull) must NOT clear comment FreshnessHold.
        let _detail = store
            .detail_for_agent(&a1, ArtifactAgentSelector::ById("art_m2".to_owned()), None)
            .await
            .unwrap();
        let still_stale = store
            .push_version(PushArtifactVersionCommand {
                artifact_id: "art_m2".to_owned(),
                actor: ArtifactWriteActor::Agent(a1.clone()),
                base_version: Some(1),
                title: None,
                entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                kind: ArtifactKind::Markdown,
                note: "v2".to_owned(),
                files: vec![
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("spec.md").unwrap(),
                        content_type: "text/markdown; charset=utf-8".to_owned(),
                        size: f1_v2.len() as i64,
                        sha256: sha256_hex(&f1_v2),
                        storage: StorageKind::Local,
                        storage_key: b1_v2.key().clone(),
                    },
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("app.js").unwrap(),
                        content_type: "application/javascript".to_owned(),
                        size: f2_v1.len() as i64,
                        sha256: sha256_hex(&f2_v1),
                        storage: StorageKind::Local,
                        storage_key: b2.key().clone(),
                    },
                ],
                deleted_paths: Vec::new(),
                single_file_mode: false,
                now_ms: 2320,
            })
            .await
            .unwrap_err();
        assert!(matches!(
            still_stale,
            ArtifactStoreRefusal::FreshnessHold {
                unread_count: 2,
                ..
            }
        ));

        // 4c. Updating without base_version is refused with BaseVersionConflict.
        let missing_base = store
            .push_version(PushArtifactVersionCommand {
                artifact_id: "art_m2".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                base_version: None,
                title: None,
                entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                kind: ArtifactKind::Markdown,
                note: "no base".to_owned(),
                files: vec![ArtifactFileInput {
                    rel_path: NormalizedRelPath::parse("spec.md").unwrap(),
                    content_type: "text/markdown; charset=utf-8".to_owned(),
                    size: f1_v2.len() as i64,
                    sha256: sha256_hex(&f1_v2),
                    storage: StorageKind::Local,
                    storage_key: b1_v2.key().clone(),
                }],
                deleted_paths: Vec::new(),
                single_file_mode: false,
                now_ms: 2330,
            })
            .await
            .unwrap_err();
        assert!(matches!(
            missing_base,
            ArtifactStoreRefusal::BaseVersionConflict {
                expected_version: 0,
                current_version: 1,
                ..
            }
        ));

        // 4d. Single-file push onto a multi-file bundle (2 files) is refused.
        let single_file_err = store
            .push_version(PushArtifactVersionCommand {
                artifact_id: "art_m2".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                base_version: Some(1),
                title: None,
                entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                kind: ArtifactKind::Markdown,
                note: "single file into bundle".to_owned(),
                files: vec![ArtifactFileInput {
                    rel_path: NormalizedRelPath::parse("spec.md").unwrap(),
                    content_type: "text/markdown; charset=utf-8".to_owned(),
                    size: f1_v2.len() as i64,
                    sha256: sha256_hex(&f1_v2),
                    storage: StorageKind::Local,
                    storage_key: b1_v2.key().clone(),
                }],
                deleted_paths: Vec::new(),
                single_file_mode: true,
                now_ms: 2340,
            })
            .await
            .unwrap_err();
        assert!(matches!(
            single_file_err,
            ArtifactStoreRefusal::InvalidInput(_)
        ));

        // 4e. Agent file download route honors conversation-slot scope:
        // raw id without target from another conversation is 403 `slot_out_of_scope`,
        // explicit matching `--target` is 200 OK, mismatched `--target` is 404,
        // and same-conversation raw id without target is 200 OK.
        #[derive(Clone, Copy)]
        struct StubTargets;
        impl TargetAddress for StubTargets {
            type Error = std::convert::Infallible;
            async fn resolve(
                &self,
                _agent: &AgentId,
                target: &str,
                _allocation: DirectPairAllocation,
                _intent: DeliveryIntent,
            ) -> Result<
                Result<
                    silverhand_backend_core::conversation_messaging::messaging::ResolvedStream,
                    AddressRefusal,
                >,
                Self::Error,
            > {
                use silverhand_backend_core::conversation_messaging::messaging::ResolvedStream;
                Ok(match target {
                    "#conv:conv1" => Ok(ResolvedStream {
                        conversation: ConversationId::parse("conv1").unwrap(),
                        thread_root: None,
                    }),
                    "#conv:conv_other" => Ok(ResolvedStream {
                        conversation: ConversationId::parse("conv_other").unwrap(),
                        thread_root: None,
                    }),
                    _ => Err(AddressRefusal::Unresolved),
                })
            }
        }
        let agent_router = agent_artifacts_router(
            StubTargets,
            store.clone(),
            blobs.clone(),
            RecordingPublisher::default(),
            Arc::new(
                silverhand_backend_core::conversation_messaging::messaging::collaboration::artifact::NoopArtifactNoticeWaker,
            ),
        );
        let custody =
            silverhand_backend_core::host_runtime::runtime_credential::RuntimeCustody::new(
                silverhand_backend_core::host_runtime::runtime_credential::RuntimeGeneration::new(
                    1,
                )
                .unwrap(),
                silverhand_backend_core::foundation::identity::DaemonInstanceId::parse("daemon-1")
                    .unwrap(),
            );
        let other_slot = RuntimePrincipal::for_scope(
            silverhand_backend_core::host_runtime::runtime_credential::RuntimeScope::ConversationSlot {
                agent: a1.clone(),
                source: ConversationId::parse("conv_other").unwrap(),
            },
            custody.clone(),
        );
        let home_slot = RuntimePrincipal::for_scope(
            silverhand_backend_core::host_runtime::runtime_credential::RuntimeScope::ConversationSlot {
                agent: a1.clone(),
                source: conv1.clone(),
            },
            custody,
        );

        let mut req_cross_no_target = Request::builder()
            .method("GET")
            .uri("/internal/agents/a1/artifacts/art_m2/file?version=1&path=spec.md")
            .body(Body::empty())
            .unwrap();
        req_cross_no_target
            .extensions_mut()
            .insert(other_slot.clone());
        let resp = agent_router
            .clone()
            .oneshot(req_cross_no_target)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        let body: Value = serde_json::from_slice(&read_body_bytes(resp).await).unwrap();
        assert_eq!(body["code"], "slot_out_of_scope");

        let mut req_cross_with_home_target = Request::builder()
            .method("GET")
            .uri("/internal/agents/a1/artifacts/art_m2/file?version=1&path=spec.md&target=%23conv%3Aconv1")
            .body(Body::empty())
            .unwrap();
        req_cross_with_home_target
            .extensions_mut()
            .insert(other_slot.clone());
        let resp = agent_router
            .clone()
            .oneshot(req_cross_with_home_target)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(read_body_bytes(resp).await, f1_v1);

        let mut req_cross_wrong_target = Request::builder()
            .method("GET")
            .uri("/internal/agents/a1/artifacts/art_m2/file?version=1&path=spec.md&target=%23conv%3Aconv_other")
            .body(Body::empty())
            .unwrap();
        req_cross_wrong_target.extensions_mut().insert(other_slot);
        let resp = agent_router
            .clone()
            .oneshot(req_cross_wrong_target)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);

        let mut req_same_no_target = Request::builder()
            .method("GET")
            .uri("/internal/agents/a1/artifacts/art_m2/file?version=1&path=spec.md")
            .body(Body::empty())
            .unwrap();
        req_same_no_target.extensions_mut().insert(home_slot);
        let resp = agent_router.oneshot(req_same_no_target).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(read_body_bytes(resp).await, f1_v1);

        // 5. Agent reads comments (advances read watermark), then pushes v2 (editing spec.md).
        let page = store
            .list_comments_for_agent(
                &a1,
                ArtifactAgentSelector::ById("art_m2".to_owned()),
                ArtifactCommentsQuery::default(),
                2350,
            )
            .await
            .unwrap();
        assert_eq!(page.comments.len(), 2);
        assert_eq!(page.open_comment_count, 2);

        let v2 = store
            .push_version(PushArtifactVersionCommand {
                artifact_id: "art_m2".to_owned(),
                actor: ArtifactWriteActor::Agent(a1.clone()),
                base_version: Some(1),
                title: None,
                entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                kind: ArtifactKind::Markdown,
                note: "v2".to_owned(),
                files: vec![
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("spec.md").unwrap(),
                        content_type: "text/markdown; charset=utf-8".to_owned(),
                        size: f1_v2.len() as i64,
                        sha256: sha256_hex(&f1_v2),
                        storage: StorageKind::Local,
                        storage_key: b1_v2.key().clone(),
                    },
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("app.js").unwrap(),
                        content_type: "application/javascript".to_owned(),
                        size: f2_v1.len() as i64,
                        sha256: sha256_hex(&f2_v1),
                        storage: StorageKind::Local,
                        storage_key: b2.key().clone(),
                    },
                ],
                deleted_paths: Vec::new(),
                single_file_mode: false,
                now_ms: 2400,
            })
            .await
            .unwrap();
        assert_eq!(v2.detail.summary.current_version, 2);

        // 6. Human pushes with stale base_version=1 editing ONLY app.js -> disjoint auto-merge preserves spec.md v2!
        let f2_v3 = b"const x = 2;".to_vec();
        let b2_v3 = blobs
            .put(&ns, "application/javascript", f2_v3.clone())
            .await
            .unwrap();
        let v3 = store
            .push_version(PushArtifactVersionCommand {
                artifact_id: "art_m2".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                base_version: Some(1),
                title: None,
                entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                kind: ArtifactKind::Markdown,
                note: "update js".to_owned(),
                files: vec![
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("spec.md").unwrap(),
                        content_type: "text/markdown; charset=utf-8".to_owned(),
                        size: f1_v1.len() as i64,
                        sha256: sha256_hex(&f1_v1),
                        storage: StorageKind::Local,
                        storage_key: b1.key().clone(),
                    },
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("app.js").unwrap(),
                        content_type: "application/javascript".to_owned(),
                        size: f2_v3.len() as i64,
                        sha256: sha256_hex(&f2_v3),
                        storage: StorageKind::Local,
                        storage_key: b2_v3.key().clone(),
                    },
                ],
                deleted_paths: Vec::new(),
                single_file_mode: false,
                now_ms: 2500,
            })
            .await
            .unwrap();
        assert_eq!(v3.detail.summary.current_version, 3);
        assert_eq!(v3.merged_files, vec!["spec.md".to_owned()]);

        // 7. Overlapping edit on spec.md from base_version=1 -> BaseVersionConflict naming spec.md!
        let f1_conflict = b"# Spec conflicting".to_vec();
        let b1_conflict = blobs
            .put(&ns, "text/markdown", f1_conflict.clone())
            .await
            .unwrap();
        let conflict = store
            .push_version(PushArtifactVersionCommand {
                artifact_id: "art_m2".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                base_version: Some(1),
                title: None,
                entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                kind: ArtifactKind::Markdown,
                note: "conflict".to_owned(),
                files: vec![
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("spec.md").unwrap(),
                        content_type: "text/markdown; charset=utf-8".to_owned(),
                        size: f1_conflict.len() as i64,
                        sha256: sha256_hex(&f1_conflict),
                        storage: StorageKind::Local,
                        storage_key: b1_conflict.key().clone(),
                    },
                    ArtifactFileInput {
                        rel_path: NormalizedRelPath::parse("app.js").unwrap(),
                        content_type: "application/javascript".to_owned(),
                        size: f2_v1.len() as i64,
                        sha256: sha256_hex(&f2_v1),
                        storage: StorageKind::Local,
                        storage_key: b2.key().clone(),
                    },
                ],
                deleted_paths: Vec::new(),
                single_file_mode: false,
                now_ms: 2600,
            })
            .await
            .unwrap_err();
        match &conflict {
            ArtifactStoreRefusal::BaseVersionConflict {
                conflicting_files, ..
            } => assert_eq!(conflicting_files, &vec!["spec.md".to_owned()]),
            other => panic!("expected BaseVersionConflict, got {other:?}"),
        }
        let conflict_resp = refusal_response(conflict);
        assert_eq!(conflict_resp.status(), StatusCode::CONFLICT);
        let conflict_json: Value =
            serde_json::from_slice(&read_body_bytes(conflict_resp).await).unwrap();
        assert_eq!(conflict_json["code"], "artifact_conflict");
        let conflict_msg = conflict_json["error"].as_str().unwrap_or_default();
        assert!(conflict_msg.contains("conflicting files: spec.md"));
        assert!(conflict_msg.contains("pull into a clean directory"));

        // 8. Pre-M2 artifact compatibility: clearing artifact_subscriptions rows simulates
        // an artifact created before v118. Its creator agent is still implicitly following
        // and gets woken on a human comment until they explicitly unfollow.
        sqlx::query("DELETE FROM artifact_subscriptions WHERE artifact_id = 'art_m2'")
            .execute(&pool)
            .await
            .unwrap();
        let pre_m2_page = store
            .list_comments_for_agent(
                &a1,
                ArtifactAgentSelector::ById("art_m2".to_owned()),
                ArtifactCommentsQuery::default(),
                2650,
            )
            .await
            .unwrap();
        assert!(pre_m2_page.following);

        let pre_m2_cmt = store
            .create_comment(CreateArtifactCommentCommand {
                id: "cmt_pre_m2".to_owned(),
                artifact_id: "art_m2".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                version: Some(3),
                parent_comment_id: None,
                anchor_json: None,
                body: "Can you see this on a pre-M2 artifact?".to_owned(),
                attachment_ids: Vec::new(),
                draft: false,
                resolve_comment_ids: Vec::new(),
                now_ms: 2700,
            })
            .await
            .unwrap();
        assert_eq!(pre_m2_cmt.wakes.len(), 1);
        assert_eq!(pre_m2_cmt.wakes[0].agent_id, a1);

        // Explicit unfollow silences even the creator's implicit follow.
        let follow_outcome = store
            .set_follow(SetArtifactFollowCommand {
                artifact_id: "art_m2".to_owned(),
                actor: ArtifactWriteActor::Agent(a1.clone()),
                follow: false,
                now_ms: 2750,
            })
            .await
            .unwrap();
        assert!(!follow_outcome.following);
        assert_eq!(
            follow_outcome.fact.reason,
            ArtifactChangedReason::FollowersChanged
        );
        let after_unfollow_detail = store.detail_for_human(&u1, "art_m2", None).await.unwrap();
        assert!(
            !after_unfollow_detail
                .followers
                .iter()
                .any(|f| f.id == a1.as_str()),
            "explicitly unfollowed agent must not appear in detail.followers"
        );
        assert!(
            after_unfollow_detail
                .followers
                .iter()
                .any(|f| f.id == u1.as_str()),
            "commenting human remains in detail.followers"
        );

        // Rename updates title and rejects blank titles.
        let renamed = store
            .rename_artifact(RenameArtifactCommand {
                artifact_id: "art_m2".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                title: "  Renamed M2 Spec  ".to_owned(),
                now_ms: 2780,
            })
            .await
            .unwrap();
        assert_eq!(renamed.summary.title, "Renamed M2 Spec");
        assert!(matches!(
            store
                .rename_artifact(RenameArtifactCommand {
                    artifact_id: "art_m2".to_owned(),
                    actor: ArtifactWriteActor::Human(u1.clone()),
                    title: "   ".to_owned(),
                    now_ms: 2790,
                })
                .await,
            Err(ArtifactStoreRefusal::InvalidInput(_))
        ));

        let after_unfollow = store
            .create_comment(CreateArtifactCommentCommand {
                id: "cmt_after_unfollow".to_owned(),
                artifact_id: "art_m2".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                version: Some(3),
                parent_comment_id: None,
                anchor_json: None,
                body: "Quiet comment without mention".to_owned(),
                attachment_ids: Vec::new(),
                draft: false,
                resolve_comment_ids: Vec::new(),
                now_ms: 2800,
            })
            .await
            .unwrap();
        assert!(after_unfollow.wakes.is_empty());
    }

    #[test]
    fn preview_host_bridge_injects_before_body_close_and_handles_fragments() {
        let full = b"<!doctype html><html><body><h1>Hi</h1></body></html>".to_vec();
        let injected = String::from_utf8(inject_preview_host_bridge(full)).unwrap();
        assert!(injected.contains(r#"data-silverhand-host-bridge="1""#));
        assert!(injected.ends_with("</body></html>"));

        let fragment = b"<div>fragment</div>".to_vec();
        let injected_frag = String::from_utf8(inject_preview_host_bridge(fragment)).unwrap();
        assert!(injected_frag.starts_with("<div>fragment</div>"));
        assert!(injected_frag.contains(r#"data-silverhand-host-bridge="1""#));

        // Non-UTF-8 bytes pass through untouched.
        let invalid = vec![0xff, 0xfe, 0x00];
        assert_eq!(inject_preview_host_bridge(invalid.clone()), invalid);
    }

    #[tokio::test]
    async fn artifact_validation_pagination_events_followers_and_blob_reclaim() {
        use silverhand_backend_core::identity_access::workspace_deletion::{
            WorkspaceDeletionOutcome, WorkspaceDeletionWrite,
        };
        use silverhand_backend_sqlite::identity_access::workspace_deletion::SqliteWorkspaceDeletion;

        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("cleanup.db");
        prepare_database(&db_path, false).await.unwrap();
        let pool = open_shared(&db_path).await.unwrap();
        let blobs = LocalBlobStore::open(&dir.path().join("blobs"))
            .await
            .unwrap();

        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        sqlx::query(
            "INSERT INTO users (id, name, display_name, created_at, updated_at) \
             VALUES ('u1', 'shiki', 'Shiki', 1000, 1000), ('u2', 'guest', 'Guest', 1000, 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO hosts (id, name, kind, created_at) \
             VALUES ('h1', 'mac', 'local', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agents (id, host_id, name, display_name, runtime, created_by_user_id, created_at, updated_at) \
             VALUES ('a1', 'h1', 'Shannon', 'Shannon', 'claude', 'u1', 1000, 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO workspaces (id, name, name_key, created_at, updated_at, owner_user_id) \
             VALUES ('ws1', 'silverhand', 'silverhand', 1000, 1000, 'u1')",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO workspace_users (workspace_id, user_id, role, joined_at) \
             VALUES ('ws1', 'u1', 'owner', 1000), ('ws1', 'u2', 'member', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversations (id, workspace_id, placement_kind, title, title_key, visibility, roster_policy, created_at, updated_at) \
             VALUES ('c1', 'ws1', 'workspace', 'general', 'general', 'public', 'open', 1000, 1000), \
                    ('c2', 'ws1', 'workspace', 'other', 'other', 'public', 'open', 1000, 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversation_users (conversation_id, user_id, joined_at) \
             VALUES ('c1', 'u1', 1000), ('c1', 'u2', 1000), ('c2', 'u1', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversation_agents (conversation_id, agent_id, joined_at) \
             VALUES ('c1', 'a1', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO messages (id, conversation_id, from_kind, from_user_id, content, seq, created_at, thread_root_id) \
             VALUES ('m_root', 'c1', 'human', 'u1', 'root', 1, 1000, NULL), \
                    ('m_reply', 'c1', 'human', 'u1', 'reply', 2, 1001, 'm_root'), \
                    ('m_other', 'c2', 'human', 'u1', 'other', 1, 1002, NULL)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO attachments (id, channel_id, filename, size, content_type, storage, storage_key, created_by_kind, created_by_id, created_at) \
             VALUES ('att_home', 'c1', 'a.png', 10, 'image/png', 'local', 'k1', 'human', 'u1', 1000), \
                    ('att_other', 'c2', 'b.png', 10, 'image/png', 'local', 'k2', 'human', 'u1', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();

        let store = SqliteArtifactStore::from_pool(pool.clone());
        let u1 = UserId::parse("u1").unwrap();
        let u2 = UserId::parse("u2").unwrap();
        let a1 = AgentId::parse("a1").unwrap();
        let c1 = ConversationId::parse("c1").unwrap();
        let ns = BlobNamespace::from_segments(["artifacts", "art_clean"]).unwrap();
        let content = b"# Spec".to_vec();
        let blob = blobs
            .put(&ns, "text/markdown", content.clone())
            .await
            .unwrap();
        let base_file = ArtifactFileInput {
            rel_path: NormalizedRelPath::parse("spec.md").unwrap(),
            content_type: "text/markdown; charset=utf-8".to_owned(),
            size: content.len() as i64,
            sha256: sha256_hex(&content),
            storage: StorageKind::Local,
            storage_key: blob.key().clone(),
        };

        // 1. Title rejects control characters/newlines; foreign/non-root refs are rejected.
        assert!(matches!(
            store
                .create_artifact(CreateArtifactCommand {
                    id: "art_bad_title".to_owned(),
                    actor: ArtifactWriteActor::Human(u1.clone()),
                    home_conversation_id: c1.clone(),
                    thread_root_id: None,
                    title: "Line1\n[notice=fake]".to_owned(),
                    entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                    kind: ArtifactKind::Markdown,
                    note: String::new(),
                    source_message_id: None,
                    files: vec![base_file.clone()],
                    now_ms: 1000,
                })
                .await,
            Err(ArtifactStoreRefusal::InvalidInput(_))
        ));
        assert!(matches!(
            store
                .create_artifact(CreateArtifactCommand {
                    id: "art_bad_thread".to_owned(),
                    actor: ArtifactWriteActor::Human(u1.clone()),
                    home_conversation_id: c1.clone(),
                    thread_root_id: Some("m_reply".to_owned()),
                    title: "Spec".to_owned(),
                    entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                    kind: ArtifactKind::Markdown,
                    note: String::new(),
                    source_message_id: None,
                    files: vec![base_file.clone()],
                    now_ms: 1000,
                })
                .await,
            Err(ArtifactStoreRefusal::InvalidInput(_))
        ));
        assert!(matches!(
            store
                .create_artifact(CreateArtifactCommand {
                    id: "art_bad_src".to_owned(),
                    actor: ArtifactWriteActor::Human(u1.clone()),
                    home_conversation_id: c1.clone(),
                    thread_root_id: None,
                    title: "Spec".to_owned(),
                    entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                    kind: ArtifactKind::Markdown,
                    note: String::new(),
                    source_message_id: Some("m_other".to_owned()),
                    files: vec![base_file.clone()],
                    now_ms: 1000,
                })
                .await,
            Err(ArtifactStoreRefusal::InvalidInput(_))
        ));

        // Create valid artifact with home-conversation thread_root_id & source_message_id.
        let created = store
            .create_artifact(CreateArtifactCommand {
                id: "art_clean".to_owned(),
                actor: ArtifactWriteActor::Agent(a1.clone()),
                home_conversation_id: c1.clone(),
                thread_root_id: Some("m_root".to_owned()),
                title: "Clean Spec".to_owned(),
                entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                kind: ArtifactKind::Markdown,
                note: String::new(),
                source_message_id: Some("m_root".to_owned()),
                files: vec![base_file.clone()],
                now_ms: 1000,
            })
            .await
            .unwrap();
        assert_eq!(created.summary.title, "Clean Spec");

        // 2. Foreign attachment_ids rejected; home attachment_id accepted and indentation preserved.
        assert!(matches!(
            store
                .create_comment(CreateArtifactCommentCommand {
                    id: "c_bad_att".to_owned(),
                    artifact_id: "art_clean".to_owned(),
                    actor: ArtifactWriteActor::Human(u1.clone()),
                    version: Some(1),
                    parent_comment_id: None,
                    anchor_json: None,
                    body: "bad attachment".to_owned(),
                    attachment_ids: vec!["att_other".to_owned()],
                    draft: false,
                    resolve_comment_ids: Vec::new(),
                    now_ms: 1100,
                })
                .await,
            Err(ArtifactStoreRefusal::InvalidInput(_))
        ));

        let indented = "    const x = 1;\n    return x;\n";
        let cmt1 = store
            .create_comment(CreateArtifactCommentCommand {
                id: "c1_indented".to_owned(),
                artifact_id: "art_clean".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                version: Some(1),
                parent_comment_id: None,
                anchor_json: None,
                body: indented.to_owned(),
                attachment_ids: vec!["att_home".to_owned()],
                draft: false,
                resolve_comment_ids: Vec::new(),
                now_ms: 1100,
            })
            .await
            .unwrap();
        assert_eq!(cmt1.comment.body, indented);

        let updated_body = "  let y = 2;";
        let publisher = RecordingPublisher::default();
        let key = PreviewTicketKey::generate(
            &silverhand_backend_core::host_runtime::environment::OsEntropy,
        )
        .unwrap();
        let human_router = human_artifacts_router(
            store.clone(),
            blobs.clone(),
            publisher.clone(),
            Arc::new(silverhand_backend_core::conversation_messaging::messaging::collaboration::artifact::NoopArtifactNoticeWaker),
            key,
            None,
        );
        let mut update_req = Request::builder()
            .method("PATCH")
            .uri("/api/artifacts/art_clean/comments/c1_indented")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "body": updated_body }).to_string(),
            ))
            .unwrap();
        update_req.extensions_mut().insert(u1.clone());
        let update_resp = human_router.oneshot(update_req).await.unwrap();
        assert_eq!(update_resp.status(), StatusCode::OK);
        let updated_json: Value = serde_json::from_slice(&read_body_bytes(update_resp).await).unwrap();
        assert_eq!(updated_json["body"], updated_body);
        assert!(
            publisher
                .0
                .lock()
                .unwrap()
                .iter()
                .any(|f| f.reason == ArtifactChangedReason::CommentUpdated),
            "PATCH published comment must publish CommentUpdated event"
        );

        // Add two more comments (one by u2) for pagination, follower filtering, and delete reason.
        store
            .create_comment(CreateArtifactCommentCommand {
                id: "c2_u2".to_owned(),
                artifact_id: "art_clean".to_owned(),
                actor: ArtifactWriteActor::Human(u2.clone()),
                version: Some(1),
                parent_comment_id: None,
                anchor_json: None,
                body: "second comment".to_owned(),
                attachment_ids: Vec::new(),
                draft: false,
                resolve_comment_ids: Vec::new(),
                now_ms: 1200,
            })
            .await
            .unwrap();
        store
            .create_comment(CreateArtifactCommentCommand {
                id: "c3_u1".to_owned(),
                artifact_id: "art_clean".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                version: Some(1),
                parent_comment_id: None,
                anchor_json: None,
                body: "third comment".to_owned(),
                attachment_ids: Vec::new(),
                draft: false,
                resolve_comment_ids: Vec::new(),
                now_ms: 1300,
            })
            .await
            .unwrap();

        // 3. Pagination: reading only the first page (limit=1) keeps freshness hold active for comments 2 & 3.
        let p1 = store
            .list_comments_for_agent(
                &a1,
                ArtifactAgentSelector::ById("art_clean".to_owned()),
                ArtifactCommentsQuery {
                    status: None,
                    after_seq: None,
                    limit: Some(1),
                },
                1350,
            )
            .await
            .unwrap();
        assert_eq!(p1.comments.len(), 1);
        assert!(p1.has_more);
        assert_eq!(p1.next_after_seq, Some(1));
        assert_eq!(p1.open_comment_count, 3);

        // Agent push is still held because comments 2 & 3 are unread.
        let held = store
            .push_version(PushArtifactVersionCommand {
                artifact_id: "art_clean".to_owned(),
                actor: ArtifactWriteActor::Agent(a1.clone()),
                base_version: Some(1),
                title: None,
                entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                kind: ArtifactKind::Markdown,
                note: String::new(),
                files: vec![base_file.clone()],
                deleted_paths: Vec::new(),
                single_file_mode: false,
                now_ms: 1360,
            })
            .await
            .unwrap_err();
        assert!(matches!(held, ArtifactStoreRefusal::FreshnessHold { unread_count: 2, .. }));

        // Out-of-range after_seq (> existing watermark) must not skip unread comments.
        let skipped_probe = store
            .list_comments_for_agent(
                &a1,
                ArtifactAgentSelector::ById("art_clean".to_owned()),
                ArtifactCommentsQuery {
                    status: None,
                    after_seq: Some(999),
                    limit: Some(5),
                },
                1365,
            )
            .await
            .unwrap();
        assert!(skipped_probe.comments.is_empty());
        assert!(!skipped_probe.has_more);
        let still_held = store
            .push_version(PushArtifactVersionCommand {
                artifact_id: "art_clean".to_owned(),
                actor: ArtifactWriteActor::Agent(a1.clone()),
                base_version: Some(1),
                title: None,
                entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                kind: ArtifactKind::Markdown,
                note: String::new(),
                files: vec![base_file.clone()],
                deleted_paths: Vec::new(),
                single_file_mode: false,
                now_ms: 1368,
            })
            .await
            .unwrap_err();
        assert!(matches!(
            still_held,
            ArtifactStoreRefusal::FreshnessHold { unread_count: 2, .. }
        ));

        // Reading the remaining page advances watermark to seq 3.
        let p2 = store
            .list_comments_for_agent(
                &a1,
                ArtifactAgentSelector::ById("art_clean".to_owned()),
                ArtifactCommentsQuery {
                    status: None,
                    after_seq: p1.next_after_seq,
                    limit: Some(5),
                },
                1370,
            )
            .await
            .unwrap();
        assert_eq!(p2.comments.len(), 2);
        assert!(!p2.has_more);
        assert_eq!(p2.next_after_seq, None);

        // 4. Delete comment emits CommentDeleted (not CommentResolved).
        let del_fact = store
            .delete_comment(DeleteArtifactCommentCommand {
                artifact_id: "art_clean".to_owned(),
                comment_id: "c3_u1".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
            })
            .await
            .unwrap()
            .expect("published delete emits change fact");
        assert_eq!(del_fact.reason, ArtifactChangedReason::CommentDeleted);

        // 5. Removing u2 from conversation removes u2 from detail.followers.
        let before_leave = store.detail_for_human(&u1, "art_clean", None).await.unwrap();
        assert!(before_leave.followers.iter().any(|f| f.id == "u2"));
        sqlx::query("DELETE FROM conversation_users WHERE conversation_id = 'c1' AND user_id = 'u2'")
            .execute(&pool)
            .await
            .unwrap();
        let after_leave = store.detail_for_human(&u1, "art_clean", None).await.unwrap();
        assert!(!after_leave.followers.iter().any(|f| f.id == "u2"));

        // 6. Post-merge ARTIFACT_MAX_FILES check rejects merged set exceeding 200 files.
        let mut many_remote = vec![base_file.clone()];
        for i in 0..150 {
            many_remote.push(ArtifactFileInput {
                rel_path: NormalizedRelPath::parse(&format!("r/f{i}.txt")).unwrap(),
                content_type: "text/plain".to_owned(),
                size: 1,
                sha256: base_file.sha256.clone(),
                storage: StorageKind::Local,
                storage_key: base_file.storage_key.clone(),
            });
        }
        store
            .push_version(PushArtifactVersionCommand {
                artifact_id: "art_clean".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                base_version: Some(1),
                title: None,
                entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                kind: ArtifactKind::Bundle,
                note: "add 150".to_owned(),
                files: many_remote,
                deleted_paths: Vec::new(),
                single_file_mode: false,
                now_ms: 1400,
            })
            .await
            .unwrap();
        let mut many_local = vec![base_file.clone()];
        for i in 0..60 {
            many_local.push(ArtifactFileInput {
                rel_path: NormalizedRelPath::parse(&format!("l/f{i}.txt")).unwrap(),
                content_type: "text/plain".to_owned(),
                size: 1,
                sha256: base_file.sha256.clone(),
                storage: StorageKind::Local,
                storage_key: base_file.storage_key.clone(),
            });
        }
        let merge_overflow = store
            .push_version(PushArtifactVersionCommand {
                artifact_id: "art_clean".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                base_version: Some(1),
                title: None,
                entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                kind: ArtifactKind::Bundle,
                note: "add 60 from v1".to_owned(),
                files: many_local,
                deleted_paths: Vec::new(),
                single_file_mode: false,
                now_ms: 1500,
            })
            .await
            .unwrap_err();
        assert!(matches!(merge_overflow, ArtifactStoreRefusal::TooManyFiles { .. }));

        // 7. Workspace deletion captures artifact blobs in its teardown plan.
        let ws_deleter = SqliteWorkspaceDeletion::from_pool(pool.clone());
        let ws_id = silverhand_backend_core::foundation::identity::WorkspaceId::parse("ws1").unwrap();
        let outcome = ws_deleter.delete_workspace(&u1, &ws_id).await.unwrap();
        match outcome {
            WorkspaceDeletionOutcome::Committed(plan) => {
                assert!(
                    plan.blobs.iter().any(|b| b.key() == blob.key()),
                    "workspace teardown plan must include artifact blob keys for post-commit sweep"
                );
            }
            other => panic!("expected Committed workspace deletion, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn delete_comment_cancels_unclaimed_notices_only() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("test.db");
        prepare_database(&db_path, false).await.unwrap();
        let pool = open_shared(&db_path).await.unwrap();
        let blobs = LocalBlobStore::open(&dir.path().join("blobs"))
            .await
            .unwrap();

        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        sqlx::query(
            "INSERT INTO users (id, name, display_name, created_at, updated_at) \
             VALUES ('u1', 'shiki', 'Shiki', 1000, 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO hosts (id, name, kind, created_at) \
             VALUES ('h1', 'mac', 'local', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agents (id, host_id, name, display_name, runtime, created_by_user_id, created_at, updated_at) \
             VALUES ('a1', 'h1', 'Leo', 'Leo', 'codex', 'u1', 1000, 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO workspaces (id, name, name_key, created_at, updated_at, owner_user_id) \
             VALUES ('ws1', 'silverhand', 'silverhand', 1000, 1000, 'u1')",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO workspace_users (workspace_id, user_id, role, joined_at) \
             VALUES ('ws1', 'u1', 'owner', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversations (id, workspace_id, placement_kind, title, title_key, visibility, roster_policy, created_at, updated_at) \
             VALUES ('c1', 'ws1', 'workspace', 'general', 'general', 'public', 'open', 1000, 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversation_users (conversation_id, user_id, joined_at) \
             VALUES ('c1', 'u1', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversation_agents (conversation_id, agent_id, joined_at) \
             VALUES ('c1', 'a1', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();

        let store = SqliteArtifactStore::from_pool(pool.clone());
        let conv = ConversationId::parse("c1").unwrap();
        let a1 = AgentId::parse("a1").unwrap();
        let u1 = UserId::parse("u1").unwrap();

        let ns = BlobNamespace::from_segments(["artifacts", "art_nc"]).unwrap();
        let raw = b"# Notice Cancel Test".to_vec();
        let blob = blobs.put(&ns, "text/markdown", raw.clone()).await.unwrap();
        store
            .create_artifact(CreateArtifactCommand {
                id: "art_nc".to_owned(),
                home_conversation_id: conv.clone(),
                thread_root_id: None,
                title: "Notice Cancel".to_owned(),
                entry_path: NormalizedRelPath::parse("spec.md").unwrap(),
                kind: ArtifactKind::Markdown,
                note: "v1".to_owned(),
                source_message_id: None,
                actor: ArtifactWriteActor::Agent(a1.clone()),
                files: vec![ArtifactFileInput {
                    rel_path: NormalizedRelPath::parse("spec.md").unwrap(),
                    content_type: "text/markdown; charset=utf-8".to_owned(),
                    size: raw.len() as i64,
                    sha256: sha256_hex(&raw),
                    storage: StorageKind::Local,
                    storage_key: blob.key().clone(),
                }],
                now_ms: 1000,
            })
            .await
            .unwrap();

        // 1. Single published comment -> unclaimed notice includes comment_ids and silent-ignore hint.
        store
            .create_comment(CreateArtifactCommentCommand {
                id: "nc_unclaimed".to_owned(),
                artifact_id: "art_nc".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                version: Some(1),
                parent_comment_id: None,
                anchor_json: None,
                body: "typo comment".to_owned(),
                attachment_ids: Vec::new(),
                draft: false,
                resolve_comment_ids: Vec::new(),
                now_ms: 1100,
            })
            .await
            .unwrap();

        let payload_raw: String = sqlx::query_scalar(
            "SELECT notice_payload FROM conversation_inboxes WHERE notice_kind = 'artifact'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let payload: serde_json::Value = serde_json::from_str(&payload_raw).unwrap();
        assert_eq!(payload["comment_ids"], serde_json::json!(["nc_unclaimed"]));
        assert!(
            payload["summary"]
                .as_str()
                .unwrap()
                .contains("ignore silently"),
            "comment notice must instruct agent to silently ignore if deleted"
        );

        // 2. Second published comment whose notice is already claimed (in-flight).
        store
            .create_comment(CreateArtifactCommentCommand {
                id: "nc_inflight".to_owned(),
                artifact_id: "art_nc".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                version: Some(1),
                parent_comment_id: None,
                anchor_json: None,
                body: "already claimed".to_owned(),
                attachment_ids: Vec::new(),
                draft: false,
                resolve_comment_ids: Vec::new(),
                now_ms: 1200,
            })
            .await
            .unwrap();
        sqlx::query(
            "UPDATE conversation_inboxes SET in_flight_owner = 'lease-1', in_flight_at = 1250 \
              WHERE json_extract(notice_payload, '$.comment_ids[0]') = 'nc_inflight'",
        )
        .execute(&pool)
        .await
        .unwrap();

        // 3. Non-comment notice (settle) must never be affected by comment deletion.
        store
            .settle_artifact(SettleArtifactCommand {
                artifact_id: "art_nc".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                status: ArtifactStatus::Settled,
                now_ms: 1300,
            })
            .await
            .unwrap();

        // Deleting unclaimed comment cancels its inbox row; deleting in-flight comment leaves its lease row intact.
        store
            .delete_comment(DeleteArtifactCommentCommand {
                artifact_id: "art_nc".to_owned(),
                comment_id: "nc_unclaimed".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
            })
            .await
            .unwrap();
        store
            .delete_comment(DeleteArtifactCommentCommand {
                artifact_id: "art_nc".to_owned(),
                comment_id: "nc_inflight".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
            })
            .await
            .unwrap();

        let remaining_reasons: Vec<String> = sqlx::query_scalar(
            "SELECT json_extract(notice_payload, '$.reason') FROM conversation_inboxes ORDER BY id ASC",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(remaining_reasons, vec!["comment", "settled"]);

        // 4. Multi-draft review notice stays until ALL referenced comments are deleted.
        for cid in ["rev_c1", "rev_c2"] {
            store
                .create_comment(CreateArtifactCommentCommand {
                    id: cid.to_owned(),
                    artifact_id: "art_nc".to_owned(),
                    actor: ArtifactWriteActor::Human(u1.clone()),
                    version: Some(1),
                    parent_comment_id: None,
                    anchor_json: None,
                    body: format!("draft {cid}"),
                    attachment_ids: Vec::new(),
                    draft: true,
                    resolve_comment_ids: Vec::new(),
                    now_ms: 1400,
                })
                .await
                .unwrap();
        }
        store
            .submit_review(SubmitArtifactReviewCommand {
                artifact_id: "art_nc".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                review_id: "rev_nc".to_owned(),
                now_ms: 1500,
            })
            .await
            .unwrap();

        let review_summary: String = sqlx::query_scalar(
            "SELECT json_extract(notice_payload, '$.summary') FROM conversation_inboxes \
              WHERE json_extract(notice_payload, '$.reason') = 'review'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(review_summary.contains("ignore silently"));

        // Deleting only rev_c1 leaves the review notice alive (rev_c2 still exists).
        store
            .delete_comment(DeleteArtifactCommentCommand {
                artifact_id: "art_nc".to_owned(),
                comment_id: "rev_c1".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
            })
            .await
            .unwrap();
        let review_count_after_first: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM conversation_inboxes \
              WHERE json_extract(notice_payload, '$.reason') = 'review'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(review_count_after_first, 1);

        // Deleting rev_c2 too removes the unclaimed review notice.
        store
            .delete_comment(DeleteArtifactCommentCommand {
                artifact_id: "art_nc".to_owned(),
                comment_id: "rev_c2".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
            })
            .await
            .unwrap();
        let review_count_after_second: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM conversation_inboxes \
              WHERE json_extract(notice_payload, '$.reason') = 'review'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(review_count_after_second, 0);
    }

    #[tokio::test]
    async fn batch_comment_resolve_and_human_artifact_activity_loop() {
        use silverhand_backend_core::conversation_messaging::messaging::alert::AlertReason;
        use silverhand_backend_core::conversation_messaging::messaging::collaboration::{
            activity::{
                ActivityReadModel, ActivitySalience, ActivitySource,
                observe::{ObservationChanges, ObservationPort, ObserveBatch, ObserveSource},
            },
            artifact::ArtifactActivityKind,
            attention_projection::AttentionProjectionPort,
        };
        use silverhand_backend_sqlite::conversation_messaging::messaging::MessagingStore;

        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("test.db");
        prepare_database(&db_path, false).await.unwrap();
        let pool = open_shared(&db_path).await.unwrap();
        let blob_store = LocalBlobStore::open(&dir.path().join("blobs"))
            .await
            .unwrap();

        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        sqlx::query(
            "INSERT INTO users (id, name, display_name, created_at, updated_at) \
             VALUES ('u1', 'shiki', 'Shiki', 1000, 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO hosts (id, name, kind, created_at) \
             VALUES ('h1', 'mac', 'local', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agents (id, host_id, name, display_name, runtime, created_by_user_id, created_at, updated_at) \
             VALUES ('a1', 'h1', 'Shannon', 'Shannon', 'codex', 'u1', 1000, 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO workspaces (id, name, name_key, created_at, updated_at, owner_user_id) \
             VALUES ('ws1', 'silverhand', 'silverhand', 1000, 1000, 'u1')",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO workspace_users (workspace_id, user_id, role, joined_at) \
             VALUES ('ws1', 'u1', 'owner', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversations (id, workspace_id, placement_kind, title, title_key, visibility, roster_policy, created_at, updated_at) \
             VALUES ('c1', 'ws1', 'workspace', 'version release', 'version release', 'public', 'open', 1000, 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversation_users (conversation_id, user_id, joined_at) \
             VALUES ('c1', 'u1', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversation_agents (conversation_id, agent_id, joined_at) \
             VALUES ('c1', 'a1', 1000)",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();

        let store = SqliteArtifactStore::from_pool(pool.clone());
        let messaging = MessagingStore::from_pool(pool.clone());
        let activity = messaging.activity_read_model();
        let badges = messaging.attention_projection();
        let observer = messaging.observation();

        let u1 = UserId::parse("u1").unwrap();
        let a1 = AgentId::parse("a1").unwrap();
        let conv = ConversationId::parse("c1").unwrap();

        let ns = BlobNamespace::from_segments(["artifacts", "art_act"]).unwrap();
        let md = b"# Release notes v1".to_vec();
        let blob = blob_store
            .put(&ns, "text/markdown", md.clone())
            .await
            .unwrap();
        store
            .create_artifact(CreateArtifactCommand {
                id: "art_act".to_owned(),
                actor: ArtifactWriteActor::Agent(a1.clone()),
                home_conversation_id: conv.clone(),
                thread_root_id: None,
                title: "Release Notes".to_owned(),
                entry_path: NormalizedRelPath::parse("notes.md").unwrap(),
                kind: ArtifactKind::Markdown,
                note: "v1".to_owned(),
                source_message_id: None,
                files: vec![ArtifactFileInput {
                    rel_path: NormalizedRelPath::parse("notes.md").unwrap(),
                    content_type: "text/markdown; charset=utf-8".to_owned(),
                    size: md.len() as i64,
                    sha256: sha256_hex(&md),
                    storage: StorageKind::Local,
                    storage_key: blob.key().clone(),
                }],
                now_ms: 1000,
            })
            .await
            .unwrap();

        // Human creates two comments (auto-follows artifact).
        for (cid, text, ts) in [("c_1", "Fix wording 1", 1100), ("c_2", "Fix wording 2", 1110)] {
            store
                .create_comment(CreateArtifactCommentCommand {
                    id: cid.to_owned(),
                    artifact_id: "art_act".to_owned(),
                    actor: ArtifactWriteActor::Human(u1.clone()),
                    version: Some(1),
                    parent_comment_id: None,
                    anchor_json: None,
                    body: text.to_owned(),
                    attachment_ids: Vec::new(),
                    draft: false,
                    resolve_comment_ids: Vec::new(),
                    now_ms: ts,
                })
                .await
                .unwrap();
        }

        // Agent pushes v2, then posts one summary comment mentioning @shiki and resolving both comments atomically.
        let md_v2 = b"# Release notes v2".to_vec();
        let blob_v2 = blob_store
            .put(&ns, "text/markdown", md_v2.clone())
            .await
            .unwrap();
        // Agent reads comments first to satisfy freshness gate.
        store
            .list_comments_for_agent(
                &a1,
                ArtifactAgentSelector::ById("art_act".to_owned()),
                ArtifactCommentsQuery::default(),
                1150,
            )
            .await
            .unwrap();
        let push_out = store
            .push_version(PushArtifactVersionCommand {
                artifact_id: "art_act".to_owned(),
                actor: ArtifactWriteActor::Agent(a1.clone()),
                base_version: Some(1),
                title: None,
                entry_path: NormalizedRelPath::parse("notes.md").unwrap(),
                kind: ArtifactKind::Markdown,
                note: "Apply feedback".to_owned(),
                files: vec![ArtifactFileInput {
                    rel_path: NormalizedRelPath::parse("notes.md").unwrap(),
                    content_type: "text/markdown; charset=utf-8".to_owned(),
                    size: md_v2.len() as i64,
                    sha256: sha256_hex(&md_v2),
                    storage: StorageKind::Local,
                    storage_key: blob_v2.key().clone(),
                }],
                deleted_paths: Vec::new(),
                single_file_mode: true,
                now_ms: 1200,
            })
            .await
            .unwrap();
        assert_eq!(push_out.human_notices.len(), 1);

        let reply_out = store
            .create_comment(CreateArtifactCommentCommand {
                id: "c_agent_summary".to_owned(),
                artifact_id: "art_act".to_owned(),
                actor: ArtifactWriteActor::Agent(a1.clone()),
                version: Some(2),
                parent_comment_id: None,
                anchor_json: None,
                body: "<silverhand://human/shiki> Updated to v2 and resolved both.".to_owned(),
                attachment_ids: Vec::new(),
                draft: false,
                resolve_comment_ids: vec!["c_1".to_owned(), "c_2".to_owned()],
                now_ms: 1250,
            })
            .await
            .unwrap();
        assert_eq!(reply_out.resolved_comments.len(), 2);
        assert!(
            reply_out
                .resolved_comments
                .iter()
                .all(|c| c.status == ArtifactCommentStatus::Resolved)
        );
        assert_eq!(reply_out.human_notices.len(), 1);
        assert_eq!(
            reply_out.human_notices[0].alert.as_ref().map(|a| a.reason),
            Some(AlertReason::Mention)
        );

        // Human summary, Activity (single aggregated directed item), and badges reflect unread artifact without phantom channel badge.
        let list_human = store.list_for_human(&u1, &conv, None).await.unwrap();
        assert_eq!(list_human.len(), 1);
        assert!(list_human[0].has_unread);
        assert_eq!(list_human[0].unread_mention_count, 1);
        assert!(list_human[0].has_new_version);

        let act = activity.list_activity(&u1, None).await.unwrap();
        assert_eq!(act.items().len(), 1);
        assert_eq!(act.items()[0].salience(), ActivitySalience::Directed);
        match act.items()[0].source() {
            ActivitySource::Artifact {
                artifact_id,
                version,
                has_new_version,
                activity_kind,
                mentions,
                ..
            } => {
                assert_eq!(artifact_id, "art_act");
                assert_eq!(*version, 2);
                assert!(*has_new_version);
                assert_eq!(*activity_kind, ArtifactActivityKind::CommentAdded);
                assert_eq!(mentions.get(), 1);
            }
            other => panic!("expected ActivitySource::Artifact, got {other:?}"),
        }

        let badge_rollup = badges.badges(&u1).await.unwrap();
        assert_eq!(badge_rollup.artifacts().get(), 1);
        assert_eq!(badge_rollup.total().get(), 1);
        assert!(badge_rollup.by_workspace().is_empty());

        // Observing the artifact clears unread, Activity, and badge count.
        let obs = observer
            .observe(
                u1.clone(),
                ObserveBatch::new(vec![ObserveSource::Artifact("art_act".to_owned())]).unwrap(),
            )
            .await
            .unwrap()
            .unwrap();
        assert_ne!(obs, ObservationChanges::unchanged());
        assert!(activity.list_activity(&u1, None).await.unwrap().items().is_empty());
        assert_eq!(badges.badges(&u1).await.unwrap().artifacts().get(), 0);
        let list_after = store.list_for_human(&u1, &conv, None).await.unwrap();
        assert!(!list_after[0].has_unread);

        // Silent batch resolve: enters Activity as Ambient with CommentResolved, but emits NO alert popup (`alert == None`).
        store
            .create_comment(CreateArtifactCommentCommand {
                id: "c_3".to_owned(),
                artifact_id: "art_act".to_owned(),
                actor: ArtifactWriteActor::Human(u1.clone()),
                version: Some(2),
                parent_comment_id: None,
                anchor_json: None,
                body: "One more nit".to_owned(),
                attachment_ids: Vec::new(),
                draft: false,
                resolve_comment_ids: Vec::new(),
                now_ms: 1300,
            })
            .await
            .unwrap();
        let res_out = store
            .resolve_comment(ResolveArtifactCommentCommand {
                artifact_id: "art_act".to_owned(),
                comment_ids: vec!["c_3".to_owned()],
                actor: ArtifactWriteActor::Agent(a1.clone()),
                status: ArtifactCommentStatus::Resolved,
                now_ms: 1350,
            })
            .await
            .unwrap();
        assert_eq!(res_out.comments.len(), 1);
        assert_eq!(res_out.human_notices.len(), 1);
        assert!(
            res_out.human_notices[0].alert.is_none(),
            "silent resolve must not emit an interruptive message_alert"
        );

        let act_silent = activity.list_activity(&u1, None).await.unwrap();
        assert_eq!(act_silent.items().len(), 1);
        assert_eq!(act_silent.items()[0].salience(), ActivitySalience::Ambient);
        match act_silent.items()[0].source() {
            ActivitySource::Artifact {
                activity_kind,
                resolved_count,
                has_new_version,
                ..
            } => {
                assert_eq!(*activity_kind, ArtifactActivityKind::CommentResolved);
                assert_eq!(*resolved_count, 1);
                assert!(!*has_new_version);
            }
            other => panic!("expected ActivitySource::Artifact, got {other:?}"),
        }
    }
}
