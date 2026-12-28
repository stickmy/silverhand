//! Authenticated HTTP adapter for the viewer's Activity cold projection.

use axum::{
    Json, Router,
    extract::{Extension, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
};
use serde_json::{Value, json};
use silverhand_backend_core::{
    conversation_messaging::messaging::collaboration::activity::{
        ActivityItem, ActivityList, ActivityLocation, ActivityReadModel, ActivitySalience,
        ActivitySource,
    },
    foundation::identity::{UserId, WorkspaceId},
};
use std::sync::Arc;

use crate::{
    conversation_messaging::direct_pairs::counterpart_dto_value,
    conversation_messaging::messaging::author_wire::author_dto,
};

pub mod observe;

pub const ACTIVITY_PATH: &str = "/api/activity";

struct ActivityState<R>(Arc<R>);
impl<R> Clone for ActivityState<R> {
    fn clone(&self) -> Self {
        Self(Arc::clone(&self.0))
    }
}

pub fn router<R>(read_model: R) -> Router
where
    R: ActivityReadModel + Send + Sync + 'static,
{
    Router::new()
        .route(ACTIVITY_PATH, get(list::<R>))
        .with_state(ActivityState(Arc::new(read_model)))
}

async fn list<R: ActivityReadModel>(
    State(state): State<ActivityState<R>>,
    principal: Option<Extension<UserId>>,
    Query(query): Query<Vec<(String, String)>>,
) -> Response {
    let Some(Extension(viewer)) = principal else {
        tracing::error!("Activity route reached without its human principal fact");
        return internal();
    };
    // Hono's query(name) returns the first occurrence; the empty string is the
    // same as omission. Non-empty opaque coordinates remain valid filters and
    // produce an empty list if no visible conversation names them.
    let workspace = query
        .into_iter()
        .find_map(|(key, value)| (key == "workspace_id").then_some(value))
        .filter(|value| !value.is_empty())
        .and_then(|value| WorkspaceId::parse(value).ok());
    match state.0.list_activity(&viewer, workspace.as_ref()).await {
        Ok(value) => activity_wire(&value),
        Err(error) => {
            tracing::error!(
                error_chain = crate::foundation::safe_log_field::safe_display(
                    &(crate::foundation::error::describe(&error))
                ),
                "Activity projection failed"
            );
            internal()
        }
    }
}

fn activity_wire(value: &ActivityList) -> Response {
    Json(json!({
        "items": value.items().iter().map(item_wire).collect::<Vec<_>>()
    }))
    .into_response()
}

fn item_wire(item: &ActivityItem) -> Value {
    // A stream row keeps the wire kind `unread` from before mentions merged into
    // streams: renaming it would break every client parsing the closed kind enum.
    let (
        id,
        kind,
        message_id,
        notification_id,
        unread_count,
        mention_count,
        artifact_fields,
    ) = match item.source() {
        ActivitySource::AgentFailed { notification } => (
            format!("agent_failed:{}", notification.as_str()),
            "agent_failed",
            Value::Null,
            Value::from(notification.as_str()),
            Value::Null,
            Value::Null,
            None,
        ),
        ActivitySource::Stream {
            message,
            unread,
            mentions,
        } => (
            format!(
                "unread:{}::{}",
                item.conversation().as_str(),
                item.thread_root().map_or("", |root| root.as_str())
            ),
            "unread",
            Value::from(message.as_str()),
            Value::Null,
            Value::from(unread.get()),
            Value::from(mentions.get()),
            None,
        ),
        ActivitySource::Artifact {
            artifact_id,
            artifact_number,
            title,
            version,
            has_new_version,
            activity_kind,
            resolved_count,
            unread,
            mentions,
        } => (
            format!("artifact:{artifact_id}"),
            "artifact",
            Value::Null,
            Value::Null,
            Value::from(unread.get()),
            Value::from(mentions.get()),
            Some((
                artifact_id.as_str(),
                *artifact_number,
                title.as_str(),
                *version,
                *has_new_version,
                activity_kind.as_str(),
                *resolved_count,
            )),
        ),
    };
    let salience = match item.salience() {
        ActivitySalience::Directed => "directed",
        ActivitySalience::Ambient => "ambient",
    };
    let location = match item.location() {
        ActivityLocation::WorkspaceChannel { workspace, title } => json!({
            "kind": "workspace_channel",
            "workspace_id": workspace.as_str(),
            "title": title,
        }),
        ActivityLocation::DirectPair { counterpart } => json!({
            "kind": "direct_pair",
            "counterpart": counterpart_dto_value(counterpart),
        }),
    };
    let mut obj = json!({
        "id": id,
        "kind": kind,
        "salience": salience,
        "conversation_id": item.conversation().as_str(),
        "thread_root_id": item.thread_root().map(|root| root.as_str()),
        "message_id": message_id,
        "notification_id": notification_id,
        "location": location,
        "thread_root_preview": item.thread_root_preview().map(|preview| preview.as_str()),
        "preview": item.preview().map(|preview| preview.as_str()),
        "preview_sender": item.preview_sender().map(author_dto),
        "timestamp": item.timestamp_ms(),
        "unread_count": unread_count,
        "mention_count": mention_count,
    });
    if let Some((
        artifact_id,
        artifact_number,
        artifact_title,
        artifact_version,
        artifact_has_new_version,
        artifact_activity_kind,
        artifact_resolved_count,
    )) = artifact_fields
        && let Some(map) = obj.as_object_mut()
    {
        map.insert("artifact_id".to_owned(), Value::from(artifact_id));
        map.insert("artifact_number".to_owned(), Value::from(artifact_number));
        map.insert("artifact_title".to_owned(), Value::from(artifact_title));
        map.insert("artifact_version".to_owned(), Value::from(artifact_version));
        map.insert(
            "artifact_has_new_version".to_owned(),
            Value::from(artifact_has_new_version),
        );
        map.insert(
            "artifact_activity_kind".to_owned(),
            Value::from(artifact_activity_kind),
        );
        map.insert(
            "artifact_resolved_count".to_owned(),
            Value::from(artifact_resolved_count),
        );
    }
    obj
}

fn internal() -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({"error": "internal error"})),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use std::{
        convert::Infallible,
        sync::atomic::{AtomicUsize, Ordering},
    };

    use axum::{
        body::{Body, to_bytes},
        http::Request,
    };
    use silverhand_backend_core::{
        conversation_messaging::messaging::{
            NotificationId,
            collaboration::activity::{
                ActivityItem, ActivityList, ActivityLocation, ActivityReadModel,
            },
        },
        foundation::identity::{ConversationId, WorkspaceId},
    };
    use silverhand_backend_sqlite::conversation_messaging::messaging::MessagingStore;
    use sqlx::{Connection, Executor, SqliteConnection, sqlite::SqliteConnectOptions};
    use tower::ServiceExt;

    use super::*;

    #[derive(Clone)]
    struct Read {
        calls: Arc<AtomicUsize>,
    }
    impl ActivityReadModel for Read {
        type Error = Infallible;
        async fn list_activity(
            &self,
            _: &UserId,
            workspace: Option<&WorkspaceId>,
        ) -> Result<ActivityList, Self::Error> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let location = ActivityLocation::workspace_channel(
                workspace
                    .cloned()
                    .unwrap_or_else(|| WorkspaceId::parse("w-1").unwrap()),
                "General".to_owned(),
            );
            Ok(ActivityList::projected(vec![ActivityItem::agent_failed(
                NotificationId::parse("n-1").unwrap(),
                ConversationId::parse("c-1").unwrap(),
                location,
                None,
                7,
            )]))
        }
    }

    #[tokio::test]
    async fn auth_precedes_read_and_omitted_or_empty_first_filter_is_global() {
        let calls = Arc::new(AtomicUsize::new(0));
        let app = router(Read {
            calls: Arc::clone(&calls),
        });
        let unauth = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(ACTIVITY_PATH)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(calls.load(Ordering::SeqCst), 0);

        for uri in [
            "/api/activity",
            "/api/activity?workspace_id=&workspace_id=w-second",
        ] {
            let mut request = Request::builder().uri(uri).body(Body::empty()).unwrap();
            request
                .extensions_mut()
                .insert(UserId::parse("viewer").unwrap());
            let response = app.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let body: Value =
                serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap())
                    .unwrap();
            assert_eq!(body["items"][0]["location"]["workspace_id"], "w-1", "{uri}");
        }
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    async fn fixture_store(setup: &str) -> (tempfile::TempDir, MessagingStore) {
        const SCHEMA: &str = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../rust/test-fixtures/migration-baseline/schema-current.sql"
        ));
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("activity-wire.sqlite");
        let options = SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true)
            .foreign_keys(true);
        let mut db = SqliteConnection::connect_with(&options).await.unwrap();
        db.execute(sqlx::raw_sql(SCHEMA)).await.unwrap();
        sqlx::query("INSERT INTO users(id,name,display_name,created_at,updated_at) VALUES('local','local-activity','Local',1,1)")
            .execute(&mut db).await.unwrap();
        if setup == "pair" {
            for sql in [
                "INSERT INTO users(id,name,display_name,created_at,updated_at) VALUES('activity-other','other-activity','Other',1,2)",
                seed_direct_pair!(
                    id = "pair",
                    created_at = 2,
                    updated_at = 2,
                    latest_message_seq = 1,
                    endpoint_a_kind = "human",
                    endpoint_a_id = "activity-other",
                    endpoint_b_kind = "human",
                    endpoint_b_id = "local",
                ),
                "INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,seq,created_at,author_id,author_name,author_display_name) VALUES('m-pair','pair','user','activity-other','pair unread',1,2,'activity-other','other-activity','Other')",
                "INSERT INTO conversation_stream_heads(conversation_id,thread_root_id,latest_seq) VALUES('pair',NULL,1)",
            ] {
                sqlx::query(sql).execute(&mut db).await.unwrap();
            }
        } else if setup == "workspace" {
            for sql in [
                "INSERT INTO users(id,name,display_name,created_at,updated_at) VALUES('activity-other','other-activity','Other',1,2)",
                "INSERT INTO workspaces(id,name,name_key,created_at,updated_at) VALUES('w','Workspace','workspace-activity',1,1)",
                "INSERT INTO workspace_users(workspace_id,user_id,joined_at) VALUES('w','local',1)",
                seed_channel!(
                    id = "c",
                    workspace_id = "w",
                    title = "General",
                    title_key = "general-activity",
                    latest_message_seq = 2,
                ),
                "INSERT INTO conversation_users(conversation_id,user_id,joined_at) VALUES('c','local',1)",
                "INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,seq,created_at,author_id,author_name,author_display_name) VALUES('m-mention','c','user','activity-other','  directed   text  ',1,1,'activity-other','other-activity','Other'),('m-plain','c','user','activity-other','plain unread',2,2,'activity-other','other-activity','Other')",
                "INSERT INTO conversation_stream_heads(conversation_id,thread_root_id,latest_seq) VALUES('c',NULL,2)",
                "INSERT INTO notifications(id,kind,user_id,workspace_id,conversation_id,message_id,payload,created_at) VALUES('n-old','mention_self','local','w','c','m-mention','{}',2),('n-new','mention_self','local','w','c','m-mention','{}',3),('n-fail','agent_start_failed','local','w','c',NULL,'{\"agent_name\":\"Alice\",\"error\":\"runtime down\"}',4)",
            ] {
                sqlx::query(sql).execute(&mut db).await.unwrap();
            }
        }
        db.close().await.unwrap();
        let store = MessagingStore::open(&path).await.unwrap();
        (dir, store)
    }

    #[tokio::test]
    async fn production_sqlite_and_router_consume_the_ts_signed_activity_surface() {
        let fixture: Value = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../rust/test-fixtures/fixtures/activity-wire.json"
        )))
        .unwrap();
        for case in fixture.as_array().unwrap() {
            let setup = case["setup"].as_str().unwrap();
            let (_dir, store) = fixture_store(setup).await;
            let app = router(store.activity_read_model());
            let mut request = Request::builder()
                .uri(case["path"].as_str().unwrap())
                .body(Body::empty())
                .unwrap();
            request
                .extensions_mut()
                .insert(UserId::parse("local").unwrap());
            let response = app.oneshot(request).await.unwrap();
            assert_eq!(
                response.status().as_u16(),
                case["status"].as_u64().unwrap() as u16,
                "{}",
                case["name"]
            );
            let body: Value =
                serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap())
                    .unwrap();
            assert_eq!(body, case["body"], "{}", case["name"]);
        }
    }
}
