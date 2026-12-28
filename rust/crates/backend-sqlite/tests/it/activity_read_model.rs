use silverhand_backend_core::{
    conversation_messaging::messaging::collaboration::activity::{
        ActivityLocation, ActivityReadModel, ActivitySalience, ActivitySource,
    },
    foundation::identity::{UserId, WorkspaceId},
};
use silverhand_backend_sqlite::conversation_messaging::messaging::MessagingStore;
use sqlx::Connection;
use std::error::Error;

use crate::current_schema;

async fn seed(path: &std::path::Path) {
    let mut db = current_schema::create_current_schema(path).await;
    for sql in [
        "INSERT INTO users(id,name,display_name,created_at,updated_at) VALUES \
         ('u','viewer-activity','Viewer',1,1),('other','other-activity','Other',1,2)",
        "INSERT INTO workspaces(id,name,name_key,created_at,updated_at) VALUES \
         ('w','Workspace','workspace-activity',1,1)",
        "INSERT INTO workspace_users(workspace_id,user_id,joined_at) VALUES('w','u',1)",
        seed_channel!(
            id = "c",
            workspace_id = "w",
            title = "General",
            title_key = "general-activity",
            latest_message_seq = 2,
        ),
        "INSERT INTO conversation_users(conversation_id,user_id,joined_at) VALUES('c','u',1)",
        "INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,seq,created_at,\
         author_id,author_name,author_display_name) VALUES \
         ('m-mention','c','user','other','  directed   text  ',1,1,'other','other-activity','Other'),\
         ('m-plain','c','user','other','plain unread',2,2,'other','other-activity','Other')",
        "INSERT INTO conversation_stream_heads(conversation_id,thread_root_id,latest_seq) VALUES('c',NULL,2)",
        "INSERT INTO notifications(id,kind,user_id,workspace_id,conversation_id,message_id,payload,created_at) VALUES \
         ('n-old','mention_self','u','w','c','m-mention','{}',2),\
         ('n-new','mention_self','u','w','c','m-mention','{}',3),\
         ('n-fail','agent_start_failed','u','w','c',NULL,'{\"agent_name\":\"Alice\",\"error\":\"runtime down\"}',4)",
        seed_direct_pair!(
            id = "pair",
            created_at = 2,
            updated_at = 2,
            latest_message_seq = 1,
            endpoint_a_kind = "human",
            endpoint_a_id = "other",
            endpoint_b_kind = "human",
            endpoint_b_id = "u",
        ),
        "INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,seq,created_at,\
         author_id,author_name,author_display_name) VALUES \
         ('m-pair','pair','user','other','pair unread',1,2,'other','other-activity','Other')",
        "INSERT INTO conversation_stream_heads(conversation_id,thread_root_id,latest_seq) VALUES('pair',NULL,1)",
    ] {
        sqlx::query(sql).execute(&mut db).await.unwrap();
    }
    db.close().await.unwrap();
}

#[tokio::test]
async fn ordered_sources_dedupe_and_subtract_in_one_complete_projection() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("activity.sqlite");
    seed(&path).await;
    let read = MessagingStore::open(&path)
        .await
        .unwrap()
        .activity_read_model();
    let viewer = UserId::parse("u").unwrap();

    let list = read.list_activity(&viewer, None).await.unwrap();
    assert_eq!(list.items().len(), 3);
    assert!(matches!(
        list.items()[0].source(),
        ActivitySource::AgentFailed { notification }
            if notification.as_str() == "n-fail"
    ));
    assert!(matches!(
        list.items()[1].source(),
        ActivitySource::Stream { message, unread, mentions }
            if message.as_str() == "m-pair" && unread.get() == 1 && mentions.get() == 0
    ));
    assert_eq!(list.items()[1].salience(), ActivitySalience::Directed);
    assert!(matches!(
        list.items()[1].location(),
        ActivityLocation::DirectPair { .. }
    ));
    // The channel's mention and its plain unread are one stream row, anchored at the
    // mention; two notifications for one message count once.
    assert!(matches!(
        list.items()[2].source(),
        ActivitySource::Stream { message, unread, mentions }
            if message.as_str() == "m-mention" && unread.get() == 2 && mentions.get() == 1
    ));
    assert_eq!(list.items()[2].salience(), ActivitySalience::Directed);
    assert_eq!(list.items()[2].preview().unwrap().as_str(), "directed text");
    assert!(list.items()[2].preview_sender().is_some());

    let scoped = read
        .list_activity(&viewer, Some(&WorkspaceId::parse("w").unwrap()))
        .await
        .unwrap();
    assert_eq!(scoped.items().len(), 2);
    assert!(scoped.items().iter().all(|item| matches!(
        item.location(),
        ActivityLocation::WorkspaceChannel { workspace, .. } if workspace.as_str() == "w"
    )));
}

#[tokio::test]
async fn mixed_archive_rows_preserve_activity_and_complete_publication() {
    use silverhand_backend_core::{
        conversation_messaging::messaging::unread::{UnreadAudience, UnreadReadModel},
        foundation::identity::ConversationId,
    };
    use silverhand_backend_sqlite::viewer_read_model::unread_read::SqliteUnreadReadModel;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mixed-archive.sqlite");
    seed(&path).await;
    let read = MessagingStore::open(&path)
        .await
        .unwrap()
        .activity_read_model();
    let publication = SqliteUnreadReadModel::open(&path).await.unwrap();
    let viewer = UserId::parse("u").unwrap();
    let workspace = WorkspaceId::parse("w").unwrap();
    let c = ConversationId::parse("c").unwrap();
    let before = read.list_activity(&viewer, Some(&workspace)).await.unwrap();
    let before_publication = publication.unread_audience(&c).await.unwrap().unwrap();
    let mut db = sqlx::SqliteConnection::connect(&format!("sqlite:{}", path.display()))
        .await
        .unwrap();
    // A non-NULL zero is archived too; do not replace IS NULL with truthiness.
    sqlx::raw_sql(concat!(
                      seed_channel!(
                          id = "hidden",
                          workspace_id = "w",
                          title = "Hidden",
                          title_key = "hidden-archive",
                          latest_message_seq = 1,
                          archived_at = 0,
                      ),
                      "; ",
                      "INSERT INTO conversation_users(conversation_id,user_id,joined_at) VALUES('hidden','u',1); ",
                      "INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,seq,created_at,author_id,author_name,author_display_name) VALUES('m-hidden','hidden','user','other','hidden unread',1,1,'other','other-activity','Other'); ",
                      "INSERT INTO conversation_stream_heads(conversation_id,thread_root_id,latest_seq) VALUES('hidden',NULL,1); ",
                  ))
        .execute(&mut db).await.unwrap();
    assert_eq!(
        read.list_activity(&viewer, Some(&workspace)).await.unwrap(),
        before
    );
    assert_eq!(
        publication.unread_audience(&c).await.unwrap().unwrap(),
        before_publication
    );
    sqlx::query("UPDATE conversations SET archived_at=NULL WHERE id='hidden'")
        .execute(&mut db)
        .await
        .unwrap();
    let opened = read.list_activity(&viewer, Some(&workspace)).await.unwrap();
    assert_eq!(opened.items().len(), before.items().len() + 1);
    let UnreadAudience::Workspace { viewers, .. } =
        publication.unread_audience(&c).await.unwrap().unwrap()
    else {
        panic!("workspace publication");
    };
    assert_eq!(viewers.len(), 1);
    assert_eq!(viewers[0].conversation_unread_count, 2);
    assert_eq!(viewers[0].workspace_unread_count, 3);
    assert_eq!(viewers[0].badge_count, 3);
    assert_eq!(
        viewers[0].latest_unread.as_ref().unwrap().message.as_str(),
        "m-plain"
    );
    sqlx::query("UPDATE conversations SET archived_at=7 WHERE id='c'")
        .execute(&mut db)
        .await
        .unwrap();
    let remaining = read.list_activity(&viewer, Some(&workspace)).await.unwrap();
    assert_eq!(remaining.items().len(), 1);
    assert_eq!(remaining.items()[0].conversation().as_str(), "hidden");
    let UnreadAudience::Workspace { viewers, .. } =
        publication.unread_audience(&c).await.unwrap().unwrap()
    else {
        panic!("workspace publication");
    };
    assert_eq!(viewers[0].conversation_unread_count, 0);
    assert_eq!(viewers[0].workspace_unread_count, 1);
    assert_eq!(viewers[0].badge_count, 1);
    assert!(viewers[0].latest_unread.is_none());
    db.close().await.unwrap();
}

#[tokio::test]
async fn cursor_archive_and_attention_tier_drive_both_sources_without_mutating_claims() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("activity.sqlite");
    seed(&path).await;
    let read = MessagingStore::open(&path)
        .await
        .unwrap()
        .activity_read_model();
    let viewer = UserId::parse("u").unwrap();
    let mut db = sqlx::SqliteConnection::connect(&format!("sqlite:{}", path.display()))
        .await
        .unwrap();

    sqlx::query("INSERT INTO conversation_reads(user_id,conversation_id,thread_root_id,last_read_seq,read_at) VALUES('u','c',NULL,1,5)")
        .execute(&mut db)
        .await
        .unwrap();
    let after_cursor = read.list_activity(&viewer, None).await.unwrap();
    assert!(after_cursor.items().iter().any(|item| matches!(
        item.source(),
        ActivitySource::Stream { message, unread, mentions }
            if message.as_str() == "m-plain" && unread.get() == 1 && mentions.get() == 0
    ) && item.salience()
        == ActivitySalience::Ambient));

    sqlx::query("INSERT INTO channel_attention_preferences(user_id,conversation_id,mode,updated_at) VALUES('u','c','mentions',6)")
        .execute(&mut db)
        .await
        .unwrap();
    let mentions_only = read.list_activity(&viewer, None).await.unwrap();
    assert!(
        !mentions_only
            .items()
            .iter()
            .any(|item| item.conversation().as_str() == "c"
                && matches!(item.source(), ActivitySource::Stream { .. }))
    );
    assert!(
        mentions_only
            .items()
            .iter()
            .any(|item| matches!(item.source(), ActivitySource::AgentFailed { .. }))
    );

    sqlx::query("UPDATE conversations SET archived_at=7 WHERE id='c'")
        .execute(&mut db)
        .await
        .unwrap();
    let archived = read.list_activity(&viewer, None).await.unwrap();
    assert!(
        archived
            .items()
            .iter()
            .all(|item| item.conversation().as_str() != "c")
    );
    let still_unread: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM notifications WHERE read_at IS NULL")
            .fetch_one(&mut db)
            .await
            .unwrap();
    assert_eq!(still_unread, 3, "cold projection never clears its sources");
}

#[tokio::test]
async fn malformed_placement_fails_the_whole_snapshot_with_a_source_chain() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("activity.sqlite");
    seed(&path).await;
    let read = MessagingStore::open(&path)
        .await
        .unwrap()
        .activity_read_model();
    let viewer = UserId::parse("u").unwrap();
    let mut db = sqlx::SqliteConnection::connect(&format!("sqlite:{}", path.display()))
        .await
        .unwrap();
    sqlx::query("PRAGMA ignore_check_constraints=ON")
        .execute(&mut db)
        .await
        .unwrap();
    sqlx::query("DROP TRIGGER trg_conversations_endpoints_immutable")
        .execute(&mut db)
        .await
        .unwrap();
    sqlx::query("UPDATE conversations SET endpoint_a_kind='device' WHERE id='pair'")
        .execute(&mut db)
        .await
        .unwrap();

    let error = read.list_activity(&viewer, None).await.unwrap_err();
    assert!(error.source().is_some());
    assert!(format!("{error:?}").contains("UnknownEndpointKind"));
}

#[tokio::test]
async fn duplicate_winner_and_timestamp_ties_use_persistent_coordinates() {
    for ids in [["n-b", "n-a"], ["n-a", "n-b"]] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("activity-order.sqlite");
        seed(&path).await;
        let mut db = sqlx::SqliteConnection::connect(&format!("sqlite:{}", path.display()))
            .await
            .unwrap();
        sqlx::query("DELETE FROM notifications WHERE kind='mention_self'")
            .execute(&mut db)
            .await
            .unwrap();
        for id in ids {
            sqlx::query("INSERT INTO notifications(id,kind,user_id,workspace_id,conversation_id,message_id,payload,created_at) VALUES(?,'mention_self','u','w','c','m-mention','{}',2)")
                .bind(id)
                .execute(&mut db)
                .await
                .unwrap();
        }

        sqlx::query("INSERT INTO users(id,name,display_name,created_at,updated_at) VALUES('other-b','other-b-activity','Other B',1,2)")
            .execute(&mut db)
            .await
            .unwrap();
        sqlx::query(seed_direct_pair!(
            id = "pair-b",
            created_at = 2,
            updated_at = 2,
            latest_message_seq = 1,
            endpoint_a_kind = "human",
            endpoint_a_id = "other-b",
            endpoint_b_kind = "human",
            endpoint_b_id = "u",
        ))
        .execute(&mut db)
        .await
        .unwrap();
        sqlx::query("INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,seq,created_at,author_id,author_name,author_display_name) VALUES('m-pair-b','pair-b','user','other-b','pair b unread',1,2,'other-b','other-b-activity','Other B')")
            .execute(&mut db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO conversation_stream_heads(conversation_id,thread_root_id,latest_seq) VALUES('pair-b',NULL,1)")
            .execute(&mut db)
            .await
            .unwrap();
        db.close().await.unwrap();

        let list = MessagingStore::open(&path)
            .await
            .unwrap()
            .activity_read_model()
            .list_activity(&UserId::parse("u").unwrap(), None)
            .await
            .unwrap();
        assert!(list.items().iter().any(|item| matches!(
            item.source(),
            ActivitySource::Stream { message, mentions, .. }
                if message.as_str() == "m-mention" && mentions.get() == 1
        )));
        let tied = list
            .items()
            .iter()
            .filter(|item| {
                item.salience() == ActivitySalience::Directed && item.timestamp_ms() == 2
            })
            .collect::<Vec<_>>();
        assert_eq!(tied.len(), 2);
        assert_eq!(tied[0].conversation().as_str(), "pair");
        assert_eq!(tied[1].conversation().as_str(), "pair-b");
    }
}

#[tokio::test]
async fn a_mention_alone_brings_its_stream_in() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("activity-mention-only.sqlite");
    seed(&path).await;
    let mut db = sqlx::SqliteConnection::connect(&format!("sqlite:{}", path.display()))
        .await
        .unwrap();
    for sql in [
        "INSERT INTO channel_attention_preferences(user_id,conversation_id,mode,updated_at) \
         VALUES('u','c','mentions',6)",
        "INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,seq,created_at,\
         thread_root_id,author_id,author_name,author_display_name) VALUES \
         ('m-reply','c','user','other','thread ping',3,3,'m-plain','other','other-activity','Other')",
        "INSERT INTO conversation_stream_heads(conversation_id,thread_root_id,latest_seq) \
         VALUES('c','m-plain',3)",
        "INSERT INTO notifications(id,kind,user_id,workspace_id,conversation_id,message_id,\
         payload,created_at) VALUES('n-thread','mention_self','u','w','c','m-reply','{}',3)",
    ] {
        sqlx::query(sql).execute(&mut db).await.unwrap();
    }
    db.close().await.unwrap();

    let list = MessagingStore::open(&path)
        .await
        .unwrap()
        .activity_read_model()
        .list_activity(
            &UserId::parse("u").unwrap(),
            Some(&WorkspaceId::parse("w").unwrap()),
        )
        .await
        .unwrap();
    let streams = list
        .items()
        .iter()
        .filter_map(|item| match item.source() {
            ActivitySource::Stream {
                message,
                unread,
                mentions,
            } => Some((
                item.thread_root().map(|root| root.as_str().to_owned()),
                message.as_str().to_owned(),
                unread.get(),
                mentions.get(),
                item.salience(),
            )),
            ActivitySource::AgentFailed { .. } | ActivitySource::Artifact { .. } => None,
        })
        .collect::<Vec<_>>();
    // A quiet channel's main line and an unfollowed thread enter only through their
    // mentions, and count only those.
    assert_eq!(
        streams,
        vec![
            (
                Some("m-plain".to_owned()),
                "m-reply".to_owned(),
                1,
                1,
                ActivitySalience::Directed
            ),
            (
                None,
                "m-mention".to_owned(),
                1,
                1,
                ActivitySalience::Directed
            ),
        ]
    );
}

#[tokio::test]
async fn every_selected_candidate_is_strictly_decoded_before_dedupe() {
    #[derive(Clone, Copy)]
    enum Corruption {
        PairOpen,
        WorkspaceEndpoint,
    }

    for (name, corruption) in [
        ("pair-open", Corruption::PairOpen),
        ("workspace-endpoint", Corruption::WorkspaceEndpoint),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(format!("activity-corrupt-{name}.sqlite"));
        seed(&path).await;
        let mut db = sqlx::SqliteConnection::connect(&format!("sqlite:{}", path.display()))
            .await
            .unwrap();
        sqlx::query("PRAGMA ignore_check_constraints=ON")
            .execute(&mut db)
            .await
            .unwrap();
        sqlx::query("DROP TRIGGER trg_conversations_endpoints_immutable")
            .execute(&mut db)
            .await
            .unwrap();
        sqlx::query("DROP TRIGGER conversations_placement_immutable")
            .execute(&mut db)
            .await
            .unwrap();
        match corruption {
            Corruption::PairOpen => {
                sqlx::query("UPDATE conversations SET roster_policy='open' WHERE id='pair'")
                    .execute(&mut db)
                    .await
                    .unwrap();
            }
            Corruption::WorkspaceEndpoint => {
                sqlx::query("UPDATE conversations SET endpoint_a_kind='human',endpoint_a_id='other' WHERE id='c'")
                    .execute(&mut db)
                    .await
                    .unwrap();
            }
        }
        db.close().await.unwrap();

        let error = MessagingStore::open(&path)
            .await
            .unwrap()
            .activity_read_model()
            .list_activity(&UserId::parse("u").unwrap(), None)
            .await
            .unwrap_err();
        assert!(error.source().is_some(), "{name}");
        assert!(
            format!("{error:?}").contains("MalformedPlacement"),
            "{name}"
        );
    }
}
