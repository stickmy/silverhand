//! Project (`workspace`) and Channel (`conversation`) invite links (#task:3355).
//!
//! Pure domain vocabulary and repository port — no SQL, HTTP, or wire DTOs.

use std::future::Future;

use crate::{
    conversation_messaging::messaging::AvatarRevision,
    foundation::{
        identity::{ConversationId, UserId, WorkspaceId},
        persistence::PersistenceFailure,
    },
};

/// Opaque 128-bit URL-safe invite code (`[A-Za-z0-9_-]`, 8..=128 chars).
#[derive(Clone, Debug, Eq, PartialEq, Hash)]
pub struct InviteCode(String);

impl InviteCode {
    pub fn parse(raw: impl AsRef<str>) -> Result<Self, ()> {
        let trimmed = raw.as_ref().trim();
        if !(8..=128).contains(&trimmed.len()) {
            return Err(());
        }
        if !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err(());
        }
        Ok(Self(trimmed.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// Scope of an invite link: either a Project (workspace) or a specific Channel inside it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InviteScopeKind {
    Workspace,
    Conversation,
}

impl InviteScopeKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Workspace => "workspace",
            Self::Conversation => "conversation",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "workspace" => Some(Self::Workspace),
            "conversation" => Some(Self::Conversation),
            _ => None,
        }
    }
}

/// Tri-state domain field edit for nullable invite settings.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InviteFieldEdit<T> {
    Unchanged,
    Clear,
    Set(T),
}

/// Stored invite link record returned to workspace governors (`owner` / `admin`).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InviteLinkRecord {
    pub id: String,
    pub code: InviteCode,
    pub scope_kind: InviteScopeKind,
    pub workspace_id: WorkspaceId,
    pub conversation_id: Option<ConversationId>,
    pub created_by_user_id: Option<UserId>,
    pub created_by_display_name: Option<String>,
    pub max_uses: Option<i64>,
    pub use_count: i64,
    pub expires_at: Option<i64>,
    pub revoked_at: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Safe anonymous preview of an active invite link (no private channel content or roster).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InvitePreview {
    pub code: InviteCode,
    pub scope_kind: InviteScopeKind,
    pub workspace_id: WorkspaceId,
    pub workspace_name: String,
    pub conversation_id: Option<ConversationId>,
    pub conversation_title: Option<String>,
    pub conversation_visibility: Option<String>,
    pub inviter_user_id: Option<UserId>,
    pub inviter_display_name: Option<String>,
    pub inviter_avatar: Option<AvatarRevision>,
    pub expires_at: Option<i64>,
    pub max_uses: Option<i64>,
    pub use_count: i64,
}

/// Request to create a Project or Channel invite link.
/// Defaults: `expires_at = None` (permanent), `max_uses = None` (unlimited).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InviteCreateRequest {
    pub workspace_id: WorkspaceId,
    pub conversation_id: Option<ConversationId>,
    pub expires_at: Option<i64>,
    pub max_uses: Option<i64>,
}

/// In-place edit of an active invite link's expiry or usage cap.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InvitePatch {
    pub expires_at: InviteFieldEdit<i64>,
    pub max_uses: InviteFieldEdit<i64>,
}

/// List filter for workspace/channel invite links.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InviteListFilter {
    pub conversation_id: Option<ConversationId>,
    pub include_revoked: bool,
}

/// Committed result of redeeming an invite link (either via `accept` or during `signup`).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InviteAcceptance {
    pub scope_kind: InviteScopeKind,
    pub workspace_id: WorkspaceId,
    pub conversation_id: Option<ConversationId>,
    pub already_member: bool,
    pub workspace_enrolled: bool,
    pub conversation_enrolled: bool,
}

/// Why an invite link cannot be previewed or redeemed.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InviteFailure {
    NotFound,
    Revoked,
    Expired,
    Exhausted,
    TargetUnavailable,
}

impl InviteFailure {
    pub fn error_code(self) -> &'static str {
        match self {
            Self::NotFound => "invite_not_found",
            Self::Revoked => "invite_revoked",
            Self::Expired => "invite_expired",
            Self::Exhausted => "invite_exhausted",
            Self::TargetUnavailable => "invite_target_unavailable",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::NotFound => "invite link not found",
            Self::Revoked => "invite link has been revoked",
            Self::Expired => "invite link has expired",
            Self::Exhausted => "invite link has reached its maximum number of uses",
            Self::TargetUnavailable => "invite target is no longer available",
        }
    }
}

/// Why a management operation (create/list/update/revoke) was refused.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InviteManageRefusal {
    WorkspaceNotFound,
    Forbidden,
    ConversationNotFound,
    InviteNotFound,
    AlreadyRevoked,
    InvalidInput,
}

/// Persistence port for invite link lifecycle and atomic redemption.
pub trait InviteLinkStore: Clone + Send + Sync + 'static {
    fn create_invite(
        &self,
        actor: &UserId,
        request: InviteCreateRequest,
        now_ms: i64,
    ) -> impl Future<Output = Result<Result<InviteLinkRecord, InviteManageRefusal>, PersistenceFailure>>
    + Send;

    fn list_invites(
        &self,
        actor: &UserId,
        workspace_id: &WorkspaceId,
        filter: InviteListFilter,
    ) -> impl Future<
        Output = Result<Result<Vec<InviteLinkRecord>, InviteManageRefusal>, PersistenceFailure>,
    > + Send;

    fn update_invite(
        &self,
        actor: &UserId,
        workspace_id: &WorkspaceId,
        invite_id: &str,
        patch: InvitePatch,
        now_ms: i64,
    ) -> impl Future<Output = Result<Result<InviteLinkRecord, InviteManageRefusal>, PersistenceFailure>>
    + Send;

    fn revoke_invite(
        &self,
        actor: &UserId,
        workspace_id: &WorkspaceId,
        invite_id: &str,
        now_ms: i64,
    ) -> impl Future<Output = Result<Result<InviteLinkRecord, InviteManageRefusal>, PersistenceFailure>>
    + Send;

    fn preview_invite(
        &self,
        code: &InviteCode,
        now_ms: i64,
    ) -> impl Future<Output = Result<Result<InvitePreview, InviteFailure>, PersistenceFailure>> + Send;

    fn accept_invite(
        &self,
        actor: &UserId,
        code: &InviteCode,
        now_ms: i64,
    ) -> impl Future<Output = Result<Result<InviteAcceptance, InviteFailure>, PersistenceFailure>>
    + Send;
}
