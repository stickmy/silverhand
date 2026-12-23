//! Process-owned diagnostic output shared by embedded and standalone startup.
//! Use the existing redacting formatter once, then tee its bytes to file/stderr.
use std::{env, io, path::Path};
use tracing_appender::{
    non_blocking::{NonBlocking, NonBlockingBuilder, WorkerGuard},
    rolling::{RollingFileAppender, Rotation},
};

pub(super) fn open_from_env() -> io::Result<(NonBlocking, WorkerGuard)> {
    let directory = env::var_os("SILVERHAND_LOG_DIR")
        .filter(|value| !value.to_string_lossy().trim().is_empty())
        .ok_or_else(|| io::Error::other("SILVERHAND_LOG_DIR is required"))?;
    open(Path::new(&directory))
}

fn open(directory: &Path) -> io::Result<(NonBlocking, WorkerGuard)> {
    // The appender's initial retention scan expects the directory to exist.
    std::fs::create_dir_all(directory)?;
    let file = RollingFileAppender::builder()
        .rotation(Rotation::DAILY)
        .filename_prefix("rust-backend")
        .filename_suffix("log")
        .max_log_files(14)
        .build(directory)
        .map_err(io::Error::other)?;
    // Bounded queue with backpressure, not silent dropping under load. Ordinary
    // request threads do not perform filesystem I/O while the queue has room.
    Ok(NonBlockingBuilder::default()
        .buffered_lines_limit(4096)
        .lossy(false)
        .thread_name("backend-log-writer")
        .finish(file))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn guard_drains_to_file_and_restart_appends() {
        let directory = tempfile::tempdir().unwrap();
        for line in ["first\n", "second\n"] {
            let (mut writer, guard) = open(directory.path()).unwrap();
            writer.write_all(line.as_bytes()).unwrap();
            drop(guard);
        }
        let files: Vec<_> = std::fs::read_dir(directory.path()).unwrap().collect();
        assert_eq!(files.len(), 1);
        let content = std::fs::read_to_string(files[0].as_ref().unwrap().path()).unwrap();
        assert_eq!(content, "first\nsecond\n");
    }

    #[test]
    fn invalid_directory_refuses_startup() {
        let file = tempfile::NamedTempFile::new().unwrap();
        assert!(open(file.path()).is_err());
    }

    #[test]
    fn file_uses_the_existing_redaction_contract() {
        use silverhand_backend_app::production_json_layer;
        use silverhand_backend_server::{
            conversation_messaging::messaging::collaboration::conversation_log_debug::ProductionConversationLogDebugControl,
            foundation::{clock::SystemProcessClock, safe_log_field::safe_display},
        };
        use tracing_subscriber::{EnvFilter, layer::SubscriberExt};

        let directory = tempfile::tempdir().unwrap();
        let (writer, guard) = open(directory.path()).unwrap();
        let subscriber = tracing_subscriber::registry().with(production_json_layer(
            EnvFilter::new("error"),
            ProductionConversationLogDebugControl::process(),
            SystemProcessClock,
            writer,
        ));
        tracing::subscriber::with_default(subscriber, || {
            tracing::error!(
                env_token = "secret-marker",
                error_chain = safe_display("test failure"),
                cause = %std::io::Error::from_raw_os_error(24),
                "accept error: {}", std::io::Error::from_raw_os_error(24)
            );
        });
        drop(guard);
        let path = std::fs::read_dir(directory.path())
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let text = std::fs::read_to_string(path).unwrap();
        assert!(!text.contains("secret-marker"));
        let event: serde_json::Value = serde_json::from_str(text.trim()).unwrap();
        assert_eq!(event["fields"]["error_chain"], "test failure");
        let cause = std::io::Error::from_raw_os_error(24).to_string();
        assert_eq!(event["fields"]["cause"], cause);
        assert_eq!(event["fields"]["message"], format!("accept error: {cause}"));
        assert!(event["fields"]["redactedFieldCount"].as_u64().unwrap() > 0);
    }

    #[tokio::test]
    async fn client_telemetry_logs_redacted_account_hash_under_default_error_floor() {
        use silverhand_backend_app::production_json_layer;
        use silverhand_backend_core::foundation::{
            client_telemetry::{
                ClientInfoParseResult, ClientVersionObservation, ClientVersionStore,
                parse_client_info_header, redacted_account_hash,
            },
            identity::UserId,
            persistence::PersistenceFailure,
        };
        use silverhand_backend_server::{
            conversation_messaging::messaging::collaboration::conversation_log_debug::ProductionConversationLogDebugControl,
            foundation::{
                client_telemetry::{ClientTelemetryObserver, ProductionClientTelemetryObserver},
                clock::SystemProcessClock,
            },
        };
        use tracing_subscriber::{EnvFilter, layer::SubscriberExt};

        #[derive(Clone, Default)]
        struct NoopStore;
        impl ClientVersionStore for NoopStore {
            async fn record_client_version(
                &self,
                _observation: ClientVersionObservation,
            ) -> Result<(), PersistenceFailure> {
                Ok(())
            }
        }

        let directory = tempfile::tempdir().unwrap();
        let (writer, guard) = open(directory.path()).unwrap();
        let filter =
            EnvFilter::new("error").add_directive("client_telemetry=info".parse().unwrap());
        let subscriber = tracing_subscriber::registry().with(production_json_layer(
            filter,
            ProductionConversationLogDebugControl::process(),
            SystemProcessClock,
            writer,
        ));
        let observer = ProductionClientTelemetryObserver::production(NoopStore);
        let viewer = UserId::parse("user-raw-secret-id").unwrap();
        let valid_raw = serde_json::json!({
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
        .to_string();
        let valid_parsed = parse_client_info_header([Some(valid_raw.as_str())]);
        let invalid_parsed = parse_client_info_header([Some("raw-hostile-header-marker")]);
        assert_eq!(invalid_parsed, ClientInfoParseResult::Invalid);

        tracing::subscriber::with_default(subscriber, || {
            observer.on_authenticated_connect(&viewer, &valid_parsed, true);
            observer.on_authenticated_connect(&viewer, &invalid_parsed, true);
        });
        drop(guard);

        let path = std::fs::read_dir(directory.path())
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let text = std::fs::read_to_string(path).unwrap();
        assert!(!text.contains("user-raw-secret-id"));
        assert!(!text.contains("raw-hostile-header-marker"));
        let lines: Vec<serde_json::Value> = text
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(lines.len(), 2);
        let expected_hash = redacted_account_hash(&viewer);
        assert_eq!(lines[0]["target"], "client_telemetry");
        assert_eq!(lines[0]["fields"]["account_hash"], expected_hash);
        assert_eq!(lines[0]["fields"]["client_info_status"], "valid");
        assert_eq!(lines[0]["fields"]["client_surface"], "desktop");
        assert_eq!(lines[0]["fields"]["platform"], "darwin");
        assert_eq!(lines[0]["fields"]["app_version"], "0.5.7");
        assert_eq!(lines[1]["fields"]["account_hash"], expected_hash);
        assert_eq!(lines[1]["fields"]["client_info_status"], "invalid");
        assert!(lines[1]["fields"].get("app_version").is_none());
    }
}
