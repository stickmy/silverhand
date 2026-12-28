//! Versioned, multi-file deliverable artifacts (`#task:3383`).
//!
//! Permissions inherit from `home_conversation_id`; `workspace_id` is `None` for
//! direct-pair conversations. Single files and multi-file bundles share one
//! version-and-manifest representation, reusing blobs by `sha256` across versions.

use std::collections::HashMap;
use std::future::Future;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hmac::{KeyInit, Mac};
use sha2::Sha256;

use crate::{
    conversation_messaging::messaging::{MessageAuthor, alert::AlertReason},
    foundation::{
        blob_store::{BlobStorageKey, StorageKind},
        identity::{AgentId, ConversationId, UserId, WorkspaceId},
        persistence::PersistenceFailure,
    },
    host_runtime::environment::EntropySource,
};

pub const ARTIFACT_MAX_FILE_BYTES: usize = 25 * 1024 * 1024;
pub const ARTIFACT_MAX_TOTAL_BYTES: usize = 100 * 1024 * 1024;
pub const ARTIFACT_MAX_FILES: usize = 200;
pub const ARTIFACT_TITLE_MAX_CHARS: usize = 200;
pub const ARTIFACT_NOTE_MAX_CHARS: usize = 500;
pub const ARTIFACT_COMMENT_MAX_CHARS: usize = 10_000;
pub const ARTIFACT_ANCHOR_MAX_BYTES: usize = 8 * 1024;
pub const ARTIFACT_COMMENT_MAX_ATTACHMENTS: usize = 4;
pub const ARTIFACT_MAX_DRAFTS_PER_ACTOR: i64 = 50;
pub const ARTIFACT_COMMENTS_DEFAULT_LIMIT: usize = 200;
pub const ARTIFACT_COMMENTS_MAX_LIMIT: usize = 500;
pub const PREVIEW_TICKET_TTL_MS: i64 = 15 * 60 * 1000;

/// Validates an artifact title, rejecting empty strings, control characters
/// (including newlines that could forge system notice lines), and overlong values.
pub fn validate_artifact_title(raw: &str) -> Result<String, String> {
    if raw.chars().any(char::is_control) {
        return Err("title must not contain control characters or newlines".to_owned());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("title must not be empty".to_owned());
    }
    if trimmed.chars().count() > ARTIFACT_TITLE_MAX_CHARS {
        return Err(format!("title exceeds {ARTIFACT_TITLE_MAX_CHARS} characters"));
    }
    Ok(trimmed.to_owned())
}

/// Collapses control characters and whitespace into single spaces so values
/// interpolated into single-line system notices cannot forge framing lines.
pub fn sanitize_notice_inline(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

const PREVIEW_TICKET_PURPOSE: &[u8] = b"silverhand.artifact-preview-ticket.v1";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ArtifactStatus {
    Working,
    Settled,
}

impl ArtifactStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Working => "working",
            Self::Settled => "settled",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "working" => Some(Self::Working),
            "settled" => Some(Self::Settled),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ArtifactKind {
    Markdown,
    Html,
    Pdf,
    Bundle,
}

impl ArtifactKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Markdown => "markdown",
            Self::Html => "html",
            Self::Pdf => "pdf",
            Self::Bundle => "bundle",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "markdown" => Some(Self::Markdown),
            "html" => Some(Self::Html),
            "pdf" => Some(Self::Pdf),
            "bundle" => Some(Self::Bundle),
            _ => None,
        }
    }

    pub fn infer(entry_path: &str, file_count: usize) -> Self {
        let lower = entry_path.to_ascii_lowercase();
        if file_count > 1 {
            return Self::Bundle;
        }
        if lower.ends_with(".md") || lower.ends_with(".markdown") {
            Self::Markdown
        } else if lower.ends_with(".html") || lower.ends_with(".htm") {
            Self::Html
        } else if lower.ends_with(".pdf") {
            Self::Pdf
        } else {
            Self::Bundle
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum ArtifactActorKind {
    User,
    Agent,
}

impl ArtifactActorKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Agent => "agent",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "user" => Some(Self::User),
            "agent" => Some(Self::Agent),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactActor {
    pub kind: ArtifactActorKind,
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ArtifactWriteActor {
    Human(UserId),
    Agent(AgentId),
}

impl ArtifactWriteActor {
    pub const fn kind(&self) -> ArtifactActorKind {
        match self {
            Self::Human(_) => ArtifactActorKind::User,
            Self::Agent(_) => ArtifactActorKind::Agent,
        }
    }

    pub fn id_str(&self) -> &str {
        match self {
            Self::Human(id) => id.as_str(),
            Self::Agent(id) => id.as_str(),
        }
    }
}

/// Canonical POSIX relative path inside an artifact version.
/// Rejects traversal (`..`, `.`), leading/trailing slashes, backslashes, and control bytes.
#[derive(Clone, Debug, Eq, PartialEq, Hash)]
pub struct NormalizedRelPath(String);

impl NormalizedRelPath {
    pub fn parse(raw: &str) -> Result<Self, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.len() > 1024 {
            return Err("file path must be 1..=1024 bytes".to_owned());
        }
        if trimmed.starts_with('/') || trimmed.ends_with('/') {
            return Err("file path must be relative without leading or trailing slash".to_owned());
        }
        if trimmed.contains('\\') || trimmed.bytes().any(|b| b < 0x20 || b == 0x7f) {
            return Err("file path contains disallowed characters".to_owned());
        }
        let mut segments = Vec::new();
        for seg in trimmed.split('/') {
            if seg.is_empty() || seg == "." || seg == ".." || seg.len() > 255 {
                return Err(format!("invalid path segment in '{trimmed}'"));
            }
            segments.push(seg);
        }
        Ok(Self(segments.join("/")))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactFileRecord {
    pub rel_path: String,
    pub content_type: String,
    pub size: i64,
    pub sha256: String,
    pub storage: StorageKind,
    pub storage_key: BlobStorageKey,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactVersionRecord {
    pub version: i64,
    pub entry_path: String,
    pub kind: ArtifactKind,
    pub note: String,
    pub file_count: i64,
    pub total_bytes: i64,
    pub created_by: ArtifactActor,
    pub created_at: i64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactSummaryRecord {
    pub id: String,
    pub workspace_id: Option<WorkspaceId>,
    pub artifact_number: i64,
    pub home_conversation_id: ConversationId,
    pub thread_root_id: Option<String>,
    pub title: String,
    pub status: ArtifactStatus,
    pub current_version: i64,
    pub entry_path: String,
    pub kind: ArtifactKind,
    pub file_count: i64,
    pub total_bytes: i64,
    pub creator: ArtifactActor,
    pub settled_at: Option<i64>,
    pub settled_version: Option<i64>,
    pub open_comment_count: i64,
    pub has_unread: bool,
    pub unread_mention_count: i64,
    pub has_new_version: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ArtifactActivityKind {
    VersionPushed,
    CommentAdded,
    CommentResolved,
}

impl ArtifactActivityKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::VersionPushed => "version_pushed",
            Self::CommentAdded => "comment_added",
            Self::CommentResolved => "comment_resolved",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "version_pushed" => Some(Self::VersionPushed),
            "comment_added" => Some(Self::CommentAdded),
            "comment_resolved" => Some(Self::CommentResolved),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactAlertDispatch {
    pub alert_id: String,
    pub reason: AlertReason,
    pub sender: Option<MessageAuthor>,
    pub excerpt: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactHumanNotice {
    pub user_id: UserId,
    pub conversation_id: ConversationId,
    pub workspace_id: Option<WorkspaceId>,
    pub conversation_title: Option<String>,
    pub artifact_id: String,
    pub artifact_title: String,
    /// `Some` when the human should also receive an interrupt alert (`message_alert`);
    /// `None` for silent resolves (which still enter Activity & dots without OS popup).
    pub alert: Option<ArtifactAlertDispatch>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ArtifactCommentState {
    Draft,
    Published,
}

impl ArtifactCommentState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Published => "published",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "draft" => Some(Self::Draft),
            "published" => Some(Self::Published),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ArtifactCommentStatus {
    Open,
    Resolved,
}

impl ArtifactCommentStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Resolved => "resolved",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "open" => Some(Self::Open),
            "resolved" => Some(Self::Resolved),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactCommentRecord {
    pub id: String,
    pub artifact_id: String,
    pub comment_seq: i64,
    pub version: i64,
    pub parent_comment_id: Option<String>,
    pub review_id: Option<String>,
    pub anchor_json: Option<String>,
    pub body: String,
    pub attachment_ids: Vec<String>,
    pub state: ArtifactCommentState,
    pub status: ArtifactCommentStatus,
    pub author: ArtifactActor,
    pub resolved_at: Option<i64>,
    pub resolved_version: Option<i64>,
    pub resolved_by: Option<ArtifactActor>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ArtifactCommentsQuery {
    pub status: Option<ArtifactCommentStatus>,
    pub after_seq: Option<i64>,
    pub limit: Option<usize>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactCommentsPageRecord {
    pub artifact_id: String,
    pub artifact_number: i64,
    pub current_version: i64,
    pub comments: Vec<ArtifactCommentRecord>,
    pub drafts: Vec<ArtifactCommentRecord>,
    pub open_comment_count: i64,
    pub following: bool,
    pub has_more: bool,
    pub next_after_seq: Option<i64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnreadArtifactCommentExcerpt {
    pub id: String,
    pub comment_seq: i64,
    pub version: i64,
    pub author_name: String,
    pub body_excerpt: String,
    pub anchor_summary: Option<String>,
    pub created_at: i64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactNoticeTarget {
    pub conversation_id: ConversationId,
    pub agent_id: AgentId,
}

pub trait ArtifactNoticeWaker: Send + Sync {
    fn wake_agents(&self, targets: Vec<ArtifactNoticeTarget>);
}

#[derive(Clone, Debug, Default)]
pub struct NoopArtifactNoticeWaker;

impl ArtifactNoticeWaker for NoopArtifactNoticeWaker {
    fn wake_agents(&self, _targets: Vec<ArtifactNoticeTarget>) {}
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactPushOutcome {
    pub detail: ArtifactDetailRecord,
    pub merged_files: Vec<String>,
    pub wakes: Vec<ArtifactNoticeTarget>,
    pub human_notices: Vec<ArtifactHumanNotice>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactCommentMutationOutcome {
    pub comment: ArtifactCommentRecord,
    pub resolved_comments: Vec<ArtifactCommentRecord>,
    pub home_conversation_id: ConversationId,
    pub artifact_number: i64,
    pub current_version: i64,
    pub artifact_status: ArtifactStatus,
    pub wakes: Vec<ArtifactNoticeTarget>,
    pub human_notices: Vec<ArtifactHumanNotice>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactResolveCommentsOutcome {
    pub comments: Vec<ArtifactCommentRecord>,
    pub home_conversation_id: ConversationId,
    pub artifact_number: i64,
    pub current_version: i64,
    pub artifact_status: ArtifactStatus,
    pub wakes: Vec<ArtifactNoticeTarget>,
    pub human_notices: Vec<ArtifactHumanNotice>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactReviewOutcome {
    pub review_id: String,
    pub comments: Vec<ArtifactCommentRecord>,
    pub home_conversation_id: ConversationId,
    pub artifact_number: i64,
    pub current_version: i64,
    pub artifact_status: ArtifactStatus,
    pub wakes: Vec<ArtifactNoticeTarget>,
    pub human_notices: Vec<ArtifactHumanNotice>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactDetailRecord {
    pub summary: ArtifactSummaryRecord,
    pub versions: Vec<ArtifactVersionRecord>,
    pub files_version: i64,
    pub files: Vec<ArtifactFileRecord>,
    pub followers: Vec<ArtifactActor>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactFollowOutcome {
    pub following: bool,
    pub fact: ArtifactChangedFact,
}

#[derive(Clone, Debug)]
pub struct ArtifactFileInput {
    pub rel_path: NormalizedRelPath,
    pub content_type: String,
    pub size: i64,
    pub sha256: String,
    pub storage: StorageKind,
    pub storage_key: BlobStorageKey,
}

#[derive(Clone, Debug)]
pub struct CreateArtifactCommand {
    pub id: String,
    pub actor: ArtifactWriteActor,
    pub home_conversation_id: ConversationId,
    pub thread_root_id: Option<String>,
    pub title: String,
    pub entry_path: NormalizedRelPath,
    pub kind: ArtifactKind,
    pub note: String,
    pub source_message_id: Option<String>,
    pub files: Vec<ArtifactFileInput>,
    pub now_ms: i64,
}

#[derive(Clone, Debug)]
pub struct PushArtifactVersionCommand {
    pub artifact_id: String,
    pub actor: ArtifactWriteActor,
    pub base_version: Option<i64>,
    pub title: Option<String>,
    pub entry_path: NormalizedRelPath,
    pub kind: ArtifactKind,
    pub note: String,
    pub files: Vec<ArtifactFileInput>,
    pub deleted_paths: Vec<NormalizedRelPath>,
    /// True when the caller pushed a single file rather than a full directory manifest.
    /// Multi-file bundles (`file_count > 1`) refuse single-file pushes to prevent accidental deletion.
    pub single_file_mode: bool,
    pub now_ms: i64,
}

#[derive(Clone, Debug)]
pub struct SettleArtifactCommand {
    pub artifact_id: String,
    pub actor: ArtifactWriteActor,
    pub status: ArtifactStatus,
    pub now_ms: i64,
}

#[derive(Clone, Debug)]
pub struct RenameArtifactCommand {
    pub artifact_id: String,
    pub actor: ArtifactWriteActor,
    pub title: String,
    pub now_ms: i64,
}

#[derive(Clone, Debug)]
pub struct CreateArtifactCommentCommand {
    pub id: String,
    pub artifact_id: String,
    pub actor: ArtifactWriteActor,
    pub version: Option<i64>,
    pub parent_comment_id: Option<String>,
    pub anchor_json: Option<String>,
    pub body: String,
    pub attachment_ids: Vec<String>,
    pub draft: bool,
    pub resolve_comment_ids: Vec<String>,
    pub now_ms: i64,
}

#[derive(Clone, Debug)]
pub struct UpdateArtifactCommentCommand {
    pub artifact_id: String,
    pub comment_id: String,
    pub actor: ArtifactWriteActor,
    pub body: String,
    pub now_ms: i64,
}

#[derive(Clone, Debug)]
pub struct DeleteArtifactCommentCommand {
    pub artifact_id: String,
    pub comment_id: String,
    pub actor: ArtifactWriteActor,
}

#[derive(Clone, Debug)]
pub struct SubmitArtifactReviewCommand {
    pub artifact_id: String,
    pub actor: ArtifactWriteActor,
    pub review_id: String,
    pub now_ms: i64,
}

#[derive(Clone, Debug)]
pub struct ResolveArtifactCommentCommand {
    pub artifact_id: String,
    pub comment_ids: Vec<String>,
    pub actor: ArtifactWriteActor,
    pub status: ArtifactCommentStatus,
    pub now_ms: i64,
}

#[derive(Clone, Debug)]
pub struct SetArtifactFollowCommand {
    pub artifact_id: String,
    pub actor: ArtifactWriteActor,
    pub follow: bool,
    pub now_ms: i64,
}

#[derive(Clone, Debug)]
pub enum ArtifactAgentSelector {
    ById(String),
    ByNumberInConversation {
        conversation_id: ConversationId,
        artifact_number: i64,
    },
    ByNumberInWorkspace {
        workspace_id: WorkspaceId,
        artifact_number: i64,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ArtifactChangedReason {
    Created,
    VersionPushed,
    Renamed,
    Settled,
    Reopened,
    CommentAdded,
    CommentUpdated,
    CommentDeleted,
    CommentResolved,
    ReviewSubmitted,
    FollowersChanged,
}

impl ArtifactChangedReason {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Created => "created",
            Self::VersionPushed => "version_pushed",
            Self::Renamed => "renamed",
            Self::Settled => "settled",
            Self::Reopened => "reopened",
            Self::CommentAdded => "comment_added",
            Self::CommentUpdated => "comment_updated",
            Self::CommentDeleted => "comment_deleted",
            Self::CommentResolved => "comment_resolved",
            Self::ReviewSubmitted => "review_submitted",
            Self::FollowersChanged => "followers_changed",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactChangedFact {
    pub artifact_id: String,
    pub artifact_number: i64,
    pub home_conversation_id: ConversationId,
    pub current_version: i64,
    pub status: ArtifactStatus,
    pub reason: ArtifactChangedReason,
}

pub trait ArtifactChangedPublisher: Send + Sync {
    fn publish_artifact_changed(&self, fact: &ArtifactChangedFact);

    fn publish_human_notices(&self, _notices: &[ArtifactHumanNotice]) {}
}

#[derive(Debug, thiserror::Error)]
pub enum ArtifactStoreRefusal {
    #[error("artifact or conversation not found")]
    NotFound,
    #[error("comment not found")]
    CommentNotFound,
    #[error("forbidden")]
    Forbidden,
    #[error("conversation is read-only")]
    ReadOnly,
    #[error("{0}")]
    InvalidInput(String),
    #[error("artifact exceeds maximum of {max} files")]
    TooManyFiles { max: usize },
    #[error("artifact exceeds maximum total size of {max} bytes")]
    TotalBytesTooLarge { max: usize },
    #[error("artifact is settled at version {current_version}; reopen before pushing")]
    ArtifactSettled { current_version: i64 },
    #[error(
        "artifact base_version {expected_version} does not match current version {current_version}"
    )]
    BaseVersionConflict {
        expected_version: i64,
        current_version: i64,
        conflicting_files: Vec<String>,
    },
    #[error(
        "artifact #{artifact_number} has {unread_count} unread review comment(s); read them before pushing"
    )]
    FreshnessHold {
        artifact_number: i64,
        unread_count: i64,
        unread_comments: Vec<UnreadArtifactCommentExcerpt>,
    },
    #[error(transparent)]
    Persistence(#[from] PersistenceFailure),
}

/// Process-memory HMAC-SHA256 signing key for short-lived artifact preview tickets.
/// Never persisted or logged.
#[derive(Clone)]
pub struct PreviewTicketKey([u8; 32]);

impl std::fmt::Debug for PreviewTicketKey {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("PreviewTicketKey([REDACTED])")
    }
}

#[derive(Debug, thiserror::Error)]
#[error("preview ticket entropy source failed")]
pub struct PreviewTicketEntropyFailure(#[source] Box<dyn std::error::Error + Send + Sync>);

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PreviewTicketClaims {
    pub artifact_id: String,
    pub version: i64,
    pub exp_ms: i64,
}

impl PreviewTicketKey {
    pub fn generate<E: EntropySource>(entropy: &E) -> Result<Self, PreviewTicketEntropyFailure> {
        let mut key = [0u8; 32];
        entropy
            .fill(&mut key)
            .map_err(|error| PreviewTicketEntropyFailure(Box::new(error)))?;
        Ok(Self(key))
    }

    #[cfg(test)]
    pub fn from_test_bytes(bytes: [u8; 32]) -> Self {
        Self(bytes)
    }

    pub fn sign(&self, artifact_id: &str, version: i64, now_ms: i64) -> (String, i64) {
        let exp_ms = now_ms.saturating_add(PREVIEW_TICKET_TTL_MS);
        let payload = serde_json::json!({
            "aid": artifact_id,
            "ver": version,
            "exp": exp_ms,
        });
        let encoded_payload = URL_SAFE_NO_PAD.encode(payload.to_string().as_bytes());
        let sig = self.mac_tag(encoded_payload.as_bytes());
        (format!("{encoded_payload}.{sig}"), exp_ms)
    }

    pub fn verify(&self, ticket: &str, now_ms: i64) -> Option<PreviewTicketClaims> {
        let (encoded_payload, sig) = ticket.split_once('.')?;
        if sig.contains('.') {
            return None;
        }
        let expected_sig = self.mac_tag(encoded_payload.as_bytes());
        if !constant_time_eq(sig.as_bytes(), expected_sig.as_bytes()) {
            return None;
        }
        let raw_bytes = URL_SAFE_NO_PAD.decode(encoded_payload).ok()?;
        let parsed: serde_json::Value = serde_json::from_slice(&raw_bytes).ok()?;
        let artifact_id = parsed.get("aid")?.as_str()?.to_owned();
        let version = parsed.get("ver")?.as_i64()?;
        let exp_ms = parsed.get("exp")?.as_i64()?;
        if artifact_id.is_empty() || version < 1 || now_ms > exp_ms {
            return None;
        }
        Some(PreviewTicketClaims {
            artifact_id,
            version,
            exp_ms,
        })
    }

    fn mac_tag(&self, payload: &[u8]) -> String {
        let mut mac = hmac::Hmac::<Sha256>::new_from_slice(&self.0).expect("any key length");
        mac.update(PREVIEW_TICKET_PURPOSE);
        mac.update(&(payload.len() as u64).to_be_bytes());
        mac.update(payload);
        URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Builds the M0-verified sandboxed Content-Security-Policy header for ticket-served HTML.
/// `ticket_prefix` must be `<origin>/artifacts/t/<ticket>/` (with trailing slash).
pub fn build_preview_csp(ticket_prefix: &str) -> String {
    [
        "sandbox allow-scripts allow-forms".to_owned(),
        "default-src 'none'".to_owned(),
        format!("script-src 'unsafe-inline' 'unsafe-eval' {ticket_prefix} https: data: blob:"),
        format!("style-src 'unsafe-inline' {ticket_prefix} https: data: blob:"),
        format!("img-src {ticket_prefix} https: data: blob:"),
        format!("font-src {ticket_prefix} https: data: blob:"),
        format!("media-src {ticket_prefix} https: data: blob:"),
        format!("connect-src {ticket_prefix}"),
        "form-action 'none'".to_owned(),
        format!("base-uri {ticket_prefix}"),
        "object-src 'none'".to_owned(),
        "frame-src 'none'".to_owned(),
        "child-src 'none'".to_owned(),
    ]
    .join("; ")
}

/// Existing blob metadata keyed by `sha256` for cross-version reuse.
pub type ReusableBlobMap = HashMap<String, (StorageKind, BlobStorageKey, i64, String)>;

pub trait ArtifactStorePort: Send + Sync {
    fn list_for_human(
        &self,
        viewer: &UserId,
        conversation_id: &ConversationId,
        status: Option<ArtifactStatus>,
    ) -> impl Future<Output = Result<Vec<ArtifactSummaryRecord>, ArtifactStoreRefusal>> + Send;

    fn list_for_agent(
        &self,
        agent_id: &AgentId,
        conversation_id: &ConversationId,
        status: Option<ArtifactStatus>,
    ) -> impl Future<Output = Result<Vec<ArtifactSummaryRecord>, ArtifactStoreRefusal>> + Send;

    fn detail_for_human(
        &self,
        viewer: &UserId,
        artifact_id: &str,
        version: Option<i64>,
    ) -> impl Future<Output = Result<ArtifactDetailRecord, ArtifactStoreRefusal>> + Send;

    fn detail_by_number_for_human(
        &self,
        viewer: &UserId,
        conversation_id: &ConversationId,
        artifact_number: i64,
        version: Option<i64>,
    ) -> impl Future<Output = Result<ArtifactDetailRecord, ArtifactStoreRefusal>> + Send;

    fn detail_for_agent(
        &self,
        agent_id: &AgentId,
        selector: ArtifactAgentSelector,
        version: Option<i64>,
    ) -> impl Future<Output = Result<ArtifactDetailRecord, ArtifactStoreRefusal>> + Send;

    /// Read-only resolution of an agent's artifact selector to `(artifact_id, home_conversation_id)`
    /// after verifying read access, without advancing read cursors.
    fn resolve_agent_artifact_home(
        &self,
        agent_id: &AgentId,
        selector: ArtifactAgentSelector,
    ) -> impl Future<Output = Result<(String, ConversationId), ArtifactStoreRefusal>> + Send;

    fn get_file_for_human(
        &self,
        viewer: &UserId,
        artifact_id: &str,
        version: i64,
        rel_path: &NormalizedRelPath,
    ) -> impl Future<Output = Result<ArtifactFileRecord, ArtifactStoreRefusal>> + Send;

    fn get_file_for_agent(
        &self,
        agent_id: &AgentId,
        artifact_id: &str,
        version: i64,
        rel_path: &NormalizedRelPath,
    ) -> impl Future<Output = Result<ArtifactFileRecord, ArtifactStoreRefusal>> + Send;

    fn get_file_for_preview(
        &self,
        artifact_id: &str,
        version: i64,
        rel_path: &NormalizedRelPath,
    ) -> impl Future<Output = Result<(ArtifactFileRecord, String), ArtifactStoreRefusal>> + Send;

    fn assert_human_can_preview(
        &self,
        viewer: &UserId,
        artifact_id: &str,
        version: i64,
    ) -> impl Future<Output = Result<String, ArtifactStoreRefusal>> + Send;

    fn assert_actor_can_write_conversation(
        &self,
        actor: &ArtifactWriteActor,
        conversation_id: &ConversationId,
    ) -> impl Future<Output = Result<(), ArtifactStoreRefusal>> + Send;

    fn assert_actor_can_update_artifact(
        &self,
        actor: &ArtifactWriteActor,
        artifact_id: &str,
    ) -> impl Future<Output = Result<(ConversationId, i64, ArtifactStatus), ArtifactStoreRefusal>> + Send;

    fn lookup_existing_blobs(
        &self,
        artifact_id: &str,
        sha256s: &[String],
    ) -> impl Future<Output = Result<ReusableBlobMap, ArtifactStoreRefusal>> + Send;

    fn create_artifact(
        &self,
        cmd: CreateArtifactCommand,
    ) -> impl Future<Output = Result<ArtifactDetailRecord, ArtifactStoreRefusal>> + Send;

    fn push_version(
        &self,
        cmd: PushArtifactVersionCommand,
    ) -> impl Future<Output = Result<ArtifactPushOutcome, ArtifactStoreRefusal>> + Send;

    fn settle_artifact(
        &self,
        cmd: SettleArtifactCommand,
    ) -> impl Future<Output = Result<ArtifactDetailRecord, ArtifactStoreRefusal>> + Send;

    fn rename_artifact(
        &self,
        cmd: RenameArtifactCommand,
    ) -> impl Future<Output = Result<ArtifactDetailRecord, ArtifactStoreRefusal>> + Send;

    fn list_comments_for_human(
        &self,
        viewer: &UserId,
        artifact_id: &str,
        query: ArtifactCommentsQuery,
    ) -> impl Future<Output = Result<ArtifactCommentsPageRecord, ArtifactStoreRefusal>> + Send;

    fn list_comments_for_agent(
        &self,
        agent_id: &AgentId,
        selector: ArtifactAgentSelector,
        query: ArtifactCommentsQuery,
        now_ms: i64,
    ) -> impl Future<Output = Result<ArtifactCommentsPageRecord, ArtifactStoreRefusal>> + Send;

    fn create_comment(
        &self,
        cmd: CreateArtifactCommentCommand,
    ) -> impl Future<Output = Result<ArtifactCommentMutationOutcome, ArtifactStoreRefusal>> + Send;

    fn update_comment(
        &self,
        cmd: UpdateArtifactCommentCommand,
    ) -> impl Future<Output = Result<ArtifactCommentMutationOutcome, ArtifactStoreRefusal>> + Send;

    fn delete_comment(
        &self,
        cmd: DeleteArtifactCommentCommand,
    ) -> impl Future<Output = Result<Option<ArtifactChangedFact>, ArtifactStoreRefusal>> + Send;

    fn submit_review(
        &self,
        cmd: SubmitArtifactReviewCommand,
    ) -> impl Future<Output = Result<ArtifactReviewOutcome, ArtifactStoreRefusal>> + Send;

    fn resolve_comment(
        &self,
        cmd: ResolveArtifactCommentCommand,
    ) -> impl Future<Output = Result<ArtifactResolveCommentsOutcome, ArtifactStoreRefusal>> + Send;

    fn set_follow(
        &self,
        cmd: SetArtifactFollowCommand,
    ) -> impl Future<Output = Result<ArtifactFollowOutcome, ArtifactStoreRefusal>> + Send;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rel_path_normalization_rejects_traversal_and_control_bytes() {
        assert_eq!(
            NormalizedRelPath::parse("assets/logo.png")
                .unwrap()
                .as_str(),
            "assets/logo.png"
        );
        assert!(NormalizedRelPath::parse("../secret.json").is_err());
        assert!(NormalizedRelPath::parse("a/../b").is_err());
        assert!(NormalizedRelPath::parse("/etc/passwd").is_err());
        assert!(NormalizedRelPath::parse("a\\b.js").is_err());
        assert!(NormalizedRelPath::parse("a//b.js").is_err());
        assert!(NormalizedRelPath::parse("").is_err());
    }

    #[test]
    fn preview_ticket_roundtrip_and_expiry() {
        let key = PreviewTicketKey::from_test_bytes([7u8; 32]);
        let (ticket, exp) = key.sign("art_123", 2, 1_000);
        assert_eq!(exp, 1_000 + PREVIEW_TICKET_TTL_MS);

        let claims = key.verify(&ticket, 2_000).expect("valid ticket");
        assert_eq!(claims.artifact_id, "art_123");
        assert_eq!(claims.version, 2);

        assert!(key.verify(&ticket, exp + 1).is_none(), "expired ticket");
        let tampered = format!("{ticket}x");
        assert!(key.verify(&tampered, 2_000).is_none(), "tampered ticket");
    }

    #[test]
    fn preview_csp_scopes_connect_src_to_ticket_prefix() {
        let csp = build_preview_csp("http://127.0.0.1:4000/artifacts/t/tok/");
        assert!(csp.starts_with("sandbox allow-scripts allow-forms; "));
        assert!(csp.contains("connect-src http://127.0.0.1:4000/artifacts/t/tok/;"));
        assert!(!csp.contains("allow-same-origin"));
    }
}
