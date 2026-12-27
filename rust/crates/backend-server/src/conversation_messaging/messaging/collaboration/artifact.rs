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
    routing::{get, post},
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
            ARTIFACT_MAX_FILE_BYTES, ARTIFACT_MAX_FILES, ARTIFACT_MAX_TOTAL_BYTES,
            ARTIFACT_NOTE_MAX_CHARS, ARTIFACT_TITLE_MAX_CHARS, ArtifactAgentSelector,
            ArtifactChangedFact, ArtifactChangedPublisher, ArtifactChangedReason,
            ArtifactDetailRecord, ArtifactFileInput, ArtifactFileRecord, ArtifactKind,
            ArtifactStatus, ArtifactStorePort, ArtifactStoreRefusal, ArtifactSummaryRecord,
            ArtifactVersionRecord, ArtifactWriteActor, CreateArtifactCommand, NormalizedRelPath,
            PreviewTicketKey, PushArtifactVersionCommand, SettleArtifactCommand, build_preview_csp,
        },
    },
    foundation::{
        blob_store::{BlobNamespace, BlobReadOutcome, BlobStore, StoredBlob},
        identity::{AgentId, ConversationId, UserId},
    },
    host_runtime::runtime_credential::RuntimePrincipal,
};

use crate::foundation::http_error::{coded_error, json_error, plain_500};

pub const HUMAN_CONVERSATION_ARTIFACTS_PATH: &str = "/api/conversations/{id}/artifacts";
pub const HUMAN_ARTIFACT_BY_NUMBER_PATH: &str = "/api/artifacts/by-number";
pub const HUMAN_ARTIFACT_DETAIL_PATH: &str = "/api/artifacts/{id}";
pub const HUMAN_ARTIFACT_VERSIONS_PATH: &str = "/api/artifacts/{id}/versions";
pub const HUMAN_ARTIFACT_FILE_PATH: &str =
    "/api/artifacts/{id}/versions/{version}/files/{*rel_path}";
pub const HUMAN_ARTIFACT_PREVIEW_TICKET_PATH: &str =
    "/api/artifacts/{id}/versions/{version}/preview-ticket";
pub const HUMAN_ARTIFACT_SETTLE_PATH: &str = "/api/artifacts/{id}/settle";

pub const INTERNAL_AGENT_ARTIFACTS_LIST_PATH: &str = "/internal/agents/{aid}/artifacts";
pub const INTERNAL_AGENT_ARTIFACTS_PUSH_PATH: &str = "/internal/agents/{aid}/artifacts/push";
pub const INTERNAL_AGENT_ARTIFACTS_DETAIL_PATH: &str = "/internal/agents/{aid}/artifacts/detail";
pub const INTERNAL_AGENT_ARTIFACTS_FILE_PATH: &str = "/internal/agents/{aid}/artifacts/{id}/file";
pub const INTERNAL_AGENT_ARTIFACTS_SETTLE_PATH: &str = "/internal/agents/{aid}/artifacts/settle";

pub const PUBLIC_ARTIFACT_PREVIEW_PATH: &str = "/artifacts/t/{ticket}/{*rel_path}";

const MULTIPART_ENVELOPE_MAX_BYTES: usize = ARTIFACT_MAX_TOTAL_BYTES + 2 * 1024 * 1024;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn mint_artifact_id() -> Result<String, Response> {
    let mut bytes = [0u8; 12];
    getrandom::fill(&mut bytes).map_err(|_| plain_500())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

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
        "created_at": s.created_at,
        "updated_at": s.updated_at,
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
    }
    obj
}

fn refusal_response(err: ArtifactStoreRefusal) -> Response {
    match err {
        ArtifactStoreRefusal::NotFound => {
            coded_error(StatusCode::NOT_FOUND, "artifact not found", "not_found")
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
        } => (
            StatusCode::CONFLICT,
            Json(json!({
                "error": format!(
                    "artifact has advanced to v{current_version} (expected base_version v{expected_version}); pull before pushing"
                ),
                "code": "artifact_conflict",
                "details": {
                    "expected_version": expected_version,
                    "current_version": current_version,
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
    reused_manifest: Vec<ManifestReuseEntry>,
    uploaded_files: Vec<(NormalizedRelPath, String, Vec<u8>)>,
}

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
    let mut reused_manifest = Vec::new();
    let mut uploaded_files: Vec<(NormalizedRelPath, String, Vec<u8>)> = Vec::new();
    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut total_bytes: usize = 0;

    while let Some(field) = multipart.next_field().await.map_err(|e| {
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
            let bytes = field.bytes().await.map_err(|e| {
                coded_error(
                    StatusCode::BAD_REQUEST,
                    format!("failed reading file part: {e}"),
                    "validation_error",
                )
            })?;
            if bytes.len() > ARTIFACT_MAX_FILE_BYTES {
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
            total_bytes = total_bytes.saturating_add(bytes.len());
            if total_bytes > ARTIFACT_MAX_TOTAL_BYTES {
                return Err(coded_error(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    format!(
                        "artifact exceeds maximum total size of {ARTIFACT_MAX_TOTAL_BYTES} bytes"
                    ),
                    "artifact_too_large",
                ));
            }
            let ct = infer_content_type(rel_path.as_str(), declared_ct.as_deref());
            uploaded_files.push((rel_path, ct, bytes.to_vec()));
            continue;
        }

        let text = field.text().await.map_err(|e| {
            coded_error(
                StatusCode::BAD_REQUEST,
                format!("invalid text field '{name}': {e}"),
                "validation_error",
            )
        })?;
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
            "title" if !trimmed.is_empty() => {
                if trimmed.chars().count() > ARTIFACT_TITLE_MAX_CHARS {
                    return Err(coded_error(
                        StatusCode::BAD_REQUEST,
                        format!("title exceeds {ARTIFACT_TITLE_MAX_CHARS} characters"),
                        "validation_error",
                    ));
                }
                title = Some(trimmed);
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
            "reused_manifest" if !trimmed.is_empty() => {
                reused_manifest = serde_json::from_str(&trimmed).map_err(|e| {
                    coded_error(
                        StatusCode::BAD_REQUEST,
                        format!("invalid reused_manifest JSON: {e}"),
                        "validation_error",
                    )
                })?;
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
        reused_manifest,
        uploaded_files,
    })
}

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

async fn store_and_assemble_files<S, B>(
    store: &S,
    blobs: &B,
    artifact_id: &str,
    reused_manifest: &[ManifestReuseEntry],
    uploaded_files: Vec<(NormalizedRelPath, String, Vec<u8>)>,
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
        let upload_shas: Vec<String> = uploaded_files
            .iter()
            .map(|(_, _, b)| sha256_hex(b))
            .collect();
        if let Ok(found) = store.lookup_existing_blobs(artifact_id, &upload_shas).await {
            auto_reuse = found;
        }
    }

    let namespace =
        BlobNamespace::from_segments(["artifacts", artifact_id]).map_err(|_| plain_500())?;

    for (rel_path, ct, bytes) in uploaded_files {
        if !seen.insert(rel_path.as_str().to_owned()) {
            cleanup_blobs(blobs, &newly_written_blobs).await;
            return Err(coded_error(
                StatusCode::BAD_REQUEST,
                format!("duplicate file path '{}'", rel_path.as_str()),
                "validation_error",
            ));
        }
        let sha = sha256_hex(&bytes);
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
        let size = bytes.len() as i64;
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
        .route(HUMAN_ARTIFACT_DETAIL_PATH, get(human_detail::<S, B, P>))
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
    let title = parsed
        .title
        .unwrap_or_else(|| entry_path.as_str().to_owned());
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
            now_ms: now_ms(),
        })
        .await
    {
        Ok(detail) => {
            publish_detail_change(
                &state.0.publisher,
                &detail,
                ArtifactChangedReason::VersionPushed,
            );
            (StatusCode::CREATED, Json(detail_json(&detail))).into_response()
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

#[derive(Deserialize)]
struct SettleBody {
    status: String,
}

async fn human_settle<S, B, P>(
    State(state): State<SharedHumanState<S, B, P>>,
    Extension(viewer): Extension<UserId>,
    Path(artifact_id): Path<String>,
    Json(body): Json<SettleBody>,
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

// ── Agent Router (`/internal/agents/{aid}/artifacts...`) ───────────────────

struct AgentState<T, S, B, P> {
    targets: T,
    store: S,
    blobs: B,
    publisher: P,
}

struct SharedAgentState<T, S, B, P>(Arc<AgentState<T, S, B, P>>);

impl<T, S, B, P> Clone for SharedAgentState<T, S, B, P> {
    fn clone(&self) -> Self {
        Self(Arc::clone(&self.0))
    }
}

pub fn agent_artifacts_router<T, S, B, P>(targets: T, store: S, blobs: B, publisher: P) -> Router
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
        .layer(DefaultBodyLimit::max(MULTIPART_ENVELOPE_MAX_BYTES))
        .with_state(state)
}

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
        let resolved_artifact_id = if let Some(id) = parsed.artifact_id.clone() {
            id
        } else {
            let num = parsed.artifact_number.unwrap();
            let conv_id = if let Some(ref target_raw) = parsed.target {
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
                    Ok(Ok(stream)) => stream.conversation,
                    Ok(Err(refusal)) => return address_refusal_response(refusal),
                    Err(_) => return plain_500(),
                }
            } else if let Some(src) = source_conv {
                src
            } else {
                return coded_error(
                    StatusCode::BAD_REQUEST,
                    "target is required to resolve artifact_number",
                    "target_required",
                );
            };
            match state
                .0
                .store
                .detail_for_agent(
                    &agent_id,
                    ArtifactAgentSelector::ByNumberInConversation {
                        conversation_id: conv_id,
                        artifact_number: num,
                    },
                    None,
                )
                .await
            {
                Ok(detail) => detail.summary.id,
                Err(err) => return refusal_response(err),
            }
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
                now_ms: now_ms(),
            })
            .await
        {
            Ok(detail) => {
                publish_detail_change(
                    &state.0.publisher,
                    &detail,
                    ArtifactChangedReason::VersionPushed,
                );
                (StatusCode::CREATED, Json(detail_json(&detail))).into_response()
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
    let title = parsed
        .title
        .unwrap_or_else(|| entry_path.as_str().to_owned());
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
    let selector = if let Some(id) = query.id.filter(|s| !s.trim().is_empty()) {
        ArtifactAgentSelector::ById(id)
    } else if let Some(num) = query.artifact_number {
        let conv_id =
            if let Some(target_raw) = query.target.as_deref().filter(|s| !s.trim().is_empty()) {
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
                    "target is required to resolve artifact_number",
                    "target_required",
                );
            };
        ArtifactAgentSelector::ByNumberInConversation {
            conversation_id: conv_id,
            artifact_number: num,
        }
    } else {
        return coded_error(
            StatusCode::BAD_REQUEST,
            "either id or artifact_number is required",
            "validation_error",
        );
    };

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
    let (agent_id, _) = match verify_agent_principal(principal, &params.aid) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let rel_path = match NormalizedRelPath::parse(&query.path) {
        Ok(p) => p,
        Err(e) => return coded_error(StatusCode::BAD_REQUEST, e, "validation_error"),
    };
    let file = match state
        .0
        .store
        .get_file_for_agent(&agent_id, &params.id, query.version, &rel_path)
        .await
    {
        Ok(f) => f,
        Err(err) => return refusal_response(err),
    };
    serve_authenticated_file(&state.0.blobs, &file).await
}

#[derive(Deserialize)]
struct AgentSettleBody {
    id: Option<String>,
    artifact_number: Option<i64>,
    target: Option<String>,
    status: String,
}

async fn agent_settle<T, S, B, P>(
    State(state): State<SharedAgentState<T, S, B, P>>,
    principal: Option<Extension<RuntimePrincipal>>,
    Path(aid): Path<String>,
    Json(body): Json<AgentSettleBody>,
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
    let artifact_id = if let Some(id) = body.id.filter(|s| !s.trim().is_empty()) {
        id
    } else if let Some(num) = body.artifact_number {
        let conv_id =
            if let Some(target_raw) = body.target.as_deref().filter(|s| !s.trim().is_empty()) {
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
                    Ok(Ok(stream)) => stream.conversation,
                    Ok(Err(refusal)) => return address_refusal_response(refusal),
                    Err(_) => return plain_500(),
                }
            } else if let Some(src) = source_conv {
                src
            } else {
                return coded_error(
                    StatusCode::BAD_REQUEST,
                    "target is required to resolve artifact_number",
                    "target_required",
                );
            };
        match state
            .0
            .store
            .detail_for_agent(
                &agent_id,
                ArtifactAgentSelector::ByNumberInConversation {
                    conversation_id: conv_id,
                    artifact_number: num,
                },
                None,
            )
            .await
        {
            Ok(detail) => detail.summary.id,
            Err(err) => return refusal_response(err),
        }
    } else {
        return coded_error(
            StatusCode::BAD_REQUEST,
            "either id or artifact_number is required",
            "validation_error",
        );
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

async fn serve_preview_file<S, B>(
    State(state): State<SharedPreviewState<S, B>>,
    headers: HeaderMap,
    Path(params): Path<PreviewPathParams>,
) -> Response
where
    S: ArtifactStorePort,
    B: BlobStore,
{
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

    let mut resp = (StatusCode::OK, Body::from(bytes)).into_response();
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
        HeaderValue::from_static("private, max-age=31536000, immutable"),
    );

    let lower = file.rel_path.to_ascii_lowercase();
    let is_html = lower.ends_with(".html")
        || lower.ends_with(".htm")
        || file
            .content_type
            .to_ascii_lowercase()
            .starts_with("text/html");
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
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=31536000, immutable"),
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
        let html_blob = blobs
            .put(&ns, "text/html", html_bytes.clone())
            .await
            .unwrap();
        let js_blob = blobs
            .put(&ns, "application/javascript", js_bytes.clone())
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
                ],
                now_ms: 2000,
            })
            .await
            .unwrap();
        assert_eq!(created.summary.artifact_number, 1);
        assert_eq!(created.summary.current_version, 1);
        assert_eq!(created.files.len(), 2);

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

        // 4. Fetch relative JS subresource with the same ticket
        let req = Request::builder()
            .method("GET")
            .uri(format!("/artifacts/t/{ticket}/app.js"))
            .body(Body::empty())
            .unwrap();
        let resp = preview_router.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(
            resp.headers()
                .get(header::CONTENT_SECURITY_POLICY)
                .is_none()
        );
        assert_eq!(read_body_bytes(resp).await, js_bytes);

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
                now_ms: 3100,
            })
            .await
            .unwrap_err();
        assert!(matches!(
            push_err,
            ArtifactStoreRefusal::ArtifactSettled { current_version: 1 }
        ));
    }
}
