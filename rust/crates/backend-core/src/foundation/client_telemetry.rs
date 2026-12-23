//! Bounded parsing, account redaction, and persistence port for client release telemetry.
//!
//! Clients report their release identity on the authenticated event-WS upgrade via the
//! optional `x-silverhand-client-info` JSON header (originally introduced for Desktop in
//! `#task:1530`, extended to iOS in `#task:3364`). At the server boundary this header is
//! untrusted input: it is byte-capped and schema-validated into `Valid | Missing | Invalid`,
//! never echoed raw when invalid, and never allowed to block or fail WebSocket admission.

use std::future::Future;

use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::foundation::{identity::UserId, persistence::PersistenceFailure};

/// Request header carrying the JSON-encoded client release identity.
pub const CLIENT_INFO_HEADER: &str = "x-silverhand-client-info";

/// Hard UTF-8 byte cap applied before `serde_json::from_str`.
pub const CLIENT_INFO_HEADER_MAX_BYTES: usize = 1024;

const ACCOUNT_HASH_DOMAIN: &[u8] = b"silverhand-client-telemetry-v1:";

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum ClientSurface {
    Desktop,
    Ios,
}

impl ClientSurface {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Desktop => "desktop",
            Self::Ios => "ios",
        }
    }

    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "desktop" => Some(Self::Desktop),
            "ios" => Some(Self::Ios),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ClientDeployment {
    Embedded,
    RemoteOnly,
}

impl ClientDeployment {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Embedded => "embedded",
            Self::RemoteOnly => "remote-only",
        }
    }

    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "embedded" => Some(Self::Embedded),
            "remote-only" => Some(Self::RemoteOnly),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClientInfo {
    pub client_surface: ClientSurface,
    pub deployment: ClientDeployment,
    pub app_version: String,
    pub build_commit: String,
    pub build_dirty: bool,
    pub platform: String,
    pub arch: String,
    pub installation_id: String,
    pub desktop_api_epoch: Option<u32>,
    pub minimum_server_api_epoch: Option<u32>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ClientInfoParseResult {
    Valid(ClientInfo),
    Missing,
    Invalid,
}

impl ClientInfoParseResult {
    pub fn status(&self) -> &'static str {
        match self {
            Self::Valid(_) => "valid",
            Self::Missing => "missing",
            Self::Invalid => "invalid",
        }
    }
}

/// Deterministic, non-reversible 64-bit account fingerprint for structured telemetry logs.
///
/// Allows log-based aggregation to deduplicate accounts across reconnects and shared NAT IPs
/// without writing raw `user_id` or profile identifiers into log files.
pub fn redacted_account_hash(user_id: &UserId) -> String {
    let mut hasher = Sha256::new();
    hasher.update(ACCOUNT_HASH_DOMAIN);
    hasher.update(user_id.as_str().as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(16);
    for byte in &digest[..8] {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

/// Bounded parse of all `x-silverhand-client-info` header values on a single request.
///
/// - Zero headers or one whitespace-only value -> `Missing`
/// - Repeated header, non-UTF-8 value, oversized value, non-JSON, or schema mismatch -> `Invalid`
/// - Unknown JSON keys are ignored for forward compatibility across client releases.
pub fn parse_client_info_header<'a, I>(raw_values: I) -> ClientInfoParseResult
where
    I: IntoIterator<Item = Option<&'a str>>,
{
    let mut iter = raw_values.into_iter();
    let Some(first) = iter.next() else {
        return ClientInfoParseResult::Missing;
    };
    if iter.next().is_some() {
        return ClientInfoParseResult::Invalid;
    }
    let Some(raw) = first else {
        return ClientInfoParseResult::Invalid;
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return ClientInfoParseResult::Missing;
    }
    if trimmed.len() > CLIENT_INFO_HEADER_MAX_BYTES {
        return ClientInfoParseResult::Invalid;
    }
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(trimmed) else {
        return ClientInfoParseResult::Invalid;
    };

    let Some(client_surface) = map
        .get("client_surface")
        .and_then(Value::as_str)
        .and_then(ClientSurface::parse)
    else {
        return ClientInfoParseResult::Invalid;
    };
    let Some(deployment) = map
        .get("deployment")
        .and_then(Value::as_str)
        .and_then(ClientDeployment::parse)
    else {
        return ClientInfoParseResult::Invalid;
    };
    let Some(app_version) = map
        .get("app_version")
        .and_then(Value::as_str)
        .filter(|value| is_valid_semver(value))
        .map(str::to_owned)
    else {
        return ClientInfoParseResult::Invalid;
    };
    let Some(build_commit) = map
        .get("build_commit")
        .and_then(Value::as_str)
        .filter(|value| is_valid_build_commit(value))
        .map(str::to_owned)
    else {
        return ClientInfoParseResult::Invalid;
    };
    let Some(build_dirty) = map.get("build_dirty").and_then(Value::as_bool) else {
        return ClientInfoParseResult::Invalid;
    };
    let Some(platform) = map
        .get("platform")
        .and_then(Value::as_str)
        .filter(|value| is_valid_short_token(value))
        .map(str::to_owned)
    else {
        return ClientInfoParseResult::Invalid;
    };
    let Some(arch) = map
        .get("arch")
        .and_then(Value::as_str)
        .filter(|value| is_valid_short_token(value))
        .map(str::to_owned)
    else {
        return ClientInfoParseResult::Invalid;
    };
    let Some(installation_id) = map
        .get("installation_id")
        .and_then(Value::as_str)
        .filter(|value| is_valid_uuid(value))
        .map(str::to_owned)
    else {
        return ClientInfoParseResult::Invalid;
    };

    let desktop_api_epoch = match parse_optional_epoch(map.get("desktop_api_epoch")) {
        Ok(value) => value,
        Err(()) => return ClientInfoParseResult::Invalid,
    };
    let minimum_server_api_epoch = match parse_optional_epoch(map.get("minimum_server_api_epoch")) {
        Ok(value) => value,
        Err(()) => return ClientInfoParseResult::Invalid,
    };
    match (desktop_api_epoch, minimum_server_api_epoch) {
        (None, None) => {}
        (Some(current), Some(minimum)) if minimum <= current => {}
        _ => return ClientInfoParseResult::Invalid,
    }

    ClientInfoParseResult::Valid(ClientInfo {
        client_surface,
        deployment,
        app_version,
        build_commit,
        build_dirty,
        platform,
        arch,
        installation_id,
        desktop_api_epoch,
        minimum_server_api_epoch,
    })
}

fn parse_optional_epoch(raw: Option<&Value>) -> Result<Option<u32>, ()> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let Some(number) = value.as_u64() else {
        return Err(());
    };
    u32::try_from(number).map(Some).map_err(|_| ())
}

fn is_valid_short_token(value: &str) -> bool {
    (1..=16).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
}

fn is_valid_build_commit(value: &str) -> bool {
    value == "dev"
        || (value.len() == 40
            && value
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)))
}

fn is_valid_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    bytes.iter().enumerate().all(|(idx, byte)| match idx {
        8 | 13 | 18 | 23 => *byte == b'-',
        _ => byte.is_ascii_hexdigit(),
    })
}

/// Matches `^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,32})?(?:\+[0-9A-Za-z.-]{1,32})?$`
/// with total length <= 40 bytes.
fn is_valid_semver(value: &str) -> bool {
    if value.is_empty() || value.len() > 40 {
        return false;
    }
    let (without_build, build_meta) = match value.split_once('+') {
        Some((head, tail)) => (head, Some(tail)),
        None => (value, None),
    };
    if let Some(meta) = build_meta
        && !is_valid_semver_suffix(meta)
    {
        return false;
    }
    let (core, prerelease) = match without_build.split_once('-') {
        Some((head, tail)) => (head, Some(tail)),
        None => (without_build, None),
    };
    if let Some(pre) = prerelease
        && !is_valid_semver_suffix(pre)
    {
        return false;
    }
    let mut parts = core.split('.');
    let Some(major) = parts.next() else {
        return false;
    };
    let Some(minor) = parts.next() else {
        return false;
    };
    let Some(patch) = parts.next() else {
        return false;
    };
    if parts.next().is_some() {
        return false;
    }
    [major, minor, patch]
        .into_iter()
        .all(|part| (1..=6).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit()))
}

fn is_valid_semver_suffix(value: &str) -> bool {
    (1..=32).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'.' || byte == b'-')
}

/// Authenticated client version fact persisted for fleet distribution analytics.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClientVersionObservation {
    pub user_id: UserId,
    pub client_surface: ClientSurface,
    pub platform: String,
    pub arch: String,
    pub deployment: ClientDeployment,
    pub app_version: String,
    pub build_commit: String,
    pub desktop_api_epoch: Option<u32>,
    pub seen_at_ms: i64,
}

/// Persistence port for recording each account's latest observed client version per platform.
pub trait ClientVersionStore: Clone + Send + Sync + 'static {
    fn record_client_version(
        &self,
        observation: ClientVersionObservation,
    ) -> impl Future<Output = Result<(), PersistenceFailure>> + Send;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_json() -> serde_json::Value {
        serde_json::json!({
            "client_surface": "desktop",
            "deployment": "remote-only",
            "app_version": "0.5.7",
            "build_commit": "a".repeat(40),
            "build_dirty": false,
            "platform": "darwin",
            "arch": "arm64",
            "installation_id": "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
            "desktop_api_epoch": 4,
            "minimum_server_api_epoch": 4,
        })
    }

    #[test]
    fn parses_desktop_and_ios_payloads() {
        let desktop = valid_json().to_string();
        assert_eq!(
            parse_client_info_header([Some(desktop.as_str())]),
            ClientInfoParseResult::Valid(ClientInfo {
                client_surface: ClientSurface::Desktop,
                deployment: ClientDeployment::RemoteOnly,
                app_version: "0.5.7".to_owned(),
                build_commit: "a".repeat(40),
                build_dirty: false,
                platform: "darwin".to_owned(),
                arch: "arm64".to_owned(),
                installation_id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301".to_owned(),
                desktop_api_epoch: Some(4),
                minimum_server_api_epoch: Some(4),
            })
        );

        let mut ios = valid_json();
        ios["client_surface"] = serde_json::json!("ios");
        ios["platform"] = serde_json::json!("ios");
        ios["app_version"] = serde_json::json!("1.0.0");
        ios["build_commit"] = serde_json::json!("dev");
        let ios_str = ios.to_string();
        assert!(matches!(
            parse_client_info_header([Some(ios_str.as_str())]),
            ClientInfoParseResult::Valid(info)
                if info.client_surface == ClientSurface::Ios && info.platform == "ios"
        ));
    }

    #[test]
    fn reports_missing_for_absent_or_blank_header() {
        assert_eq!(
            parse_client_info_header(std::iter::empty()),
            ClientInfoParseResult::Missing
        );
        assert_eq!(
            parse_client_info_header([Some("")]),
            ClientInfoParseResult::Missing
        );
        assert_eq!(
            parse_client_info_header([Some("   ")]),
            ClientInfoParseResult::Missing
        );
    }

    #[test]
    fn rejects_duplicate_oversized_malformed_and_invalid_epoch_pairs() {
        let valid = valid_json().to_string();
        assert_eq!(
            parse_client_info_header([Some(valid.as_str()), Some(valid.as_str())]),
            ClientInfoParseResult::Invalid
        );
        assert_eq!(
            parse_client_info_header([None]),
            ClientInfoParseResult::Invalid
        );

        let padding = " ".repeat(CLIENT_INFO_HEADER_MAX_BYTES - valid.len());
        let at_limit = format!("{{{padding}{}", &valid[1..]);
        assert!(matches!(
            parse_client_info_header([Some(at_limit.as_str())]),
            ClientInfoParseResult::Valid(_)
        ));
        let over_limit = format!("{{ {at_limit}");
        assert_eq!(
            parse_client_info_header([Some(over_limit.as_str())]),
            ClientInfoParseResult::Invalid
        );

        for bad_version in ["abc", "1.2", "v0.5.7", "0.5.7 "] {
            let mut body = valid_json();
            body["app_version"] = serde_json::json!(bad_version);
            let encoded = body.to_string();
            assert_eq!(
                parse_client_info_header([Some(encoded.as_str())]),
                ClientInfoParseResult::Invalid,
                "version {bad_version}"
            );
        }

        let mut half_epoch = valid_json();
        half_epoch
            .as_object_mut()
            .unwrap()
            .remove("minimum_server_api_epoch");
        let encoded = half_epoch.to_string();
        assert_eq!(
            parse_client_info_header([Some(encoded.as_str())]),
            ClientInfoParseResult::Invalid
        );

        let mut inverted_epoch = valid_json();
        inverted_epoch["desktop_api_epoch"] = serde_json::json!(3);
        inverted_epoch["minimum_server_api_epoch"] = serde_json::json!(4);
        let encoded = inverted_epoch.to_string();
        assert_eq!(
            parse_client_info_header([Some(encoded.as_str())]),
            ClientInfoParseResult::Invalid
        );
    }

    #[test]
    fn account_hash_is_redacted_fixed_width_and_deterministic() {
        let first = UserId::parse("user-alice").unwrap();
        let second = UserId::parse("user-bob").unwrap();
        let hash_a1 = redacted_account_hash(&first);
        let hash_a2 = redacted_account_hash(&first);
        let hash_b = redacted_account_hash(&second);

        assert_eq!(hash_a1, hash_a2);
        assert_ne!(hash_a1, hash_b);
        assert_eq!(hash_a1.len(), 16);
        assert!(hash_a1.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert!(!hash_a1.contains("alice"));
    }
}
