//! Server-authoritative release notes (changelogs) domain model and persistence port.

use crate::foundation::persistence::PersistenceFailure;
use std::future::Future;

pub const MAX_VERSION_LEN: usize = 64;
pub const MAX_TITLE_LEN: usize = 200;
pub const MAX_BODY_MARKDOWN_BYTES: usize = 65_536;
pub const DEFAULT_CHANGELOG_LIMIT: i64 = 50;
pub const MAX_CHANGELOG_LIMIT: i64 = 100;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChangelogPlatform {
    All,
    Desktop,
    Ios,
}

impl ChangelogPlatform {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Desktop => "desktop",
            Self::Ios => "ios",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "all" => Some(Self::All),
            "desktop" => Some(Self::Desktop),
            "ios" => Some(Self::Ios),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChangelogStatus {
    Draft,
    Published,
}

impl ChangelogStatus {
    pub fn as_str(self) -> &'static str {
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

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChangelogEntry {
    pub id: String,
    pub version: String,
    pub platform: ChangelogPlatform,
    pub title: String,
    pub body_markdown: String,
    pub status: ChangelogStatus,
    pub published_at: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UpsertChangelogInput {
    pub version: String,
    pub platform: ChangelogPlatform,
    pub title: String,
    pub body_markdown: String,
    pub status: ChangelogStatus,
    pub published_at: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UpsertChangelogOutcome {
    pub entry: ChangelogEntry,
    pub created: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChangelogValidationError {
    InvalidVersion,
    InvalidTitle,
    EmptyBody,
    BodyTooLarge,
}

impl ChangelogValidationError {
    pub fn message(&self) -> &'static str {
        match self {
            Self::InvalidVersion => {
                "version must be 1..=64 printable ASCII characters without spaces"
            }
            Self::InvalidTitle => "title must be 1..=200 characters",
            Self::EmptyBody => "body_markdown must not be empty",
            Self::BodyTooLarge => "body_markdown exceeds 64 KiB limit",
        }
    }
}

impl UpsertChangelogInput {
    pub fn validate_and_normalize(mut self) -> Result<Self, ChangelogValidationError> {
        self.version = self.version.trim().to_owned();
        if self.version.is_empty()
            || self.version.len() > MAX_VERSION_LEN
            || !self.version.bytes().all(|b| b.is_ascii_graphic())
        {
            return Err(ChangelogValidationError::InvalidVersion);
        }

        self.title = self.title.trim().to_owned();
        if self.title.is_empty() || self.title.chars().count() > MAX_TITLE_LEN {
            return Err(ChangelogValidationError::InvalidTitle);
        }

        if self.body_markdown.trim().is_empty() {
            return Err(ChangelogValidationError::EmptyBody);
        }
        if self.body_markdown.len() > MAX_BODY_MARKDOWN_BYTES {
            return Err(ChangelogValidationError::BodyTooLarge);
        }

        Ok(self)
    }
}

pub trait ChangelogStore: Clone + Send + Sync + 'static {
    fn list_published(
        &self,
        platform: Option<ChangelogPlatform>,
        limit: i64,
    ) -> impl Future<Output = Result<Vec<ChangelogEntry>, PersistenceFailure>> + Send;

    fn list_all(
        &self,
    ) -> impl Future<Output = Result<Vec<ChangelogEntry>, PersistenceFailure>> + Send;

    fn upsert(
        &self,
        input: UpsertChangelogInput,
        now_ms: i64,
    ) -> impl Future<Output = Result<UpsertChangelogOutcome, PersistenceFailure>> + Send;

    fn delete(&self, id: &str) -> impl Future<Output = Result<bool, PersistenceFailure>> + Send;
}
