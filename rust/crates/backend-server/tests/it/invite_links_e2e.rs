//! End-to-end tests for Project & Channel Invite Links (#task:3355).

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
};
use serde_json::{Value, json};
use silverhand_backend_core::{
    host_runtime::environment::OsEntropy,
    identity_access::{
        auth::{EntropySessionTokenMint, HumanSessionAuthenticator, SessionClock, SessionTtl},
        credential::{
            Argon2idCost, PasswordHashError, PasswordHashParams, PasswordHasher,
            PreparedPasswordCredential, RustCalibration,
        },
        user_identity::{UserChangedAnnounceFailure, UserChangedSink},
    },
};
use silverhand_backend_server::{
    foundation::scope_event_transport::ScopeEventHub,
    identity_access::{
        auth::{PublicJsonUnauthorized, require_human_session},
        human_auth::{self, HumanAuthDeps},
        invite_links::{self, InviteLinksDeps},
    },
};
use silverhand_backend_sqlite::{
    foundation::database::open_shared,
    identity_access::{
        auth::SqliteSessionStore, credential::SqliteCredentialStore,
        handle_namespace::SqliteHandleNamespace, human_registration::SqliteHumanRegistration,
        invite_links::SqliteInviteLinkStore, user_identity::SqliteUserStore,
    },
};
use sqlx::{Connection, Executor};
use tempfile::TempDir;
use tower::ServiceExt;

const SESSION_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Clone)]
struct MutableClock(Arc<AtomicI64>);

impl MutableClock {
    fn new(now: i64) -> Self {
        Self(Arc::new(AtomicI64::new(now)))
    }

    fn set(&self, now: i64) {
        self.0.store(now, Ordering::SeqCst);
    }
}

impl SessionClock for MutableClock {
    fn now_unix_millis(&self) -> i64 {
        self.0.load(Ordering::SeqCst)
    }
}

#[derive(Clone)]
struct FakeHasher;

impl PasswordHasher for FakeHasher {
    async fn hash(&self, password: &str) -> Result<PreparedPasswordCredential, PasswordHashError> {
        Ok(PreparedPasswordCredential {
            phc: format!("$fake${password}"),
            params: PasswordHashParams {
                cost: Argon2idCost {
                    memory_cost_kib: 19 * 1024,
                    time_cost: 2,
                    parallelism: 1,
                    output_len: 32,
                },
                calibration: RustCalibration {
                    target_millis: 1,
                    measured_millis: 1,
                    floor_memory_cost_kib: 19 * 1024,
                    floor_time_cost: 2,
                    candidate_count: 1,
                },
            },
        })
    }

    async fn verify(&self, password: &str, phc: &str) -> Result<bool, PasswordHashError> {
        Ok(phc == format!("$fake${password}"))
    }

    async fn verify_dummy(&self, _password: &str) -> Result<(), PasswordHashError> {
        Ok(())
    }
}

#[derive(Clone)]
struct NoopUserSink;

impl UserChangedSink for NoopUserSink {
    async fn user_changed(
        &self,
        _user_id: &silverhand_backend_core::foundation::identity::UserId,
    ) -> Result<(), UserChangedAnnounceFailure> {
        Ok(())
    }
}

#[derive(Clone)]
struct FakeAvatarBlobs;

impl silverhand_backend_core::identity_access::avatar::AvatarBlobRead for FakeAvatarBlobs {
    async fn read(
        &self,
        pointer: &silverhand_backend_core::identity_access::avatar::AvatarBlobPointer,
    ) -> Result<
        silverhand_backend_core::identity_access::avatar::AvatarBlobReadOutcome,
        silverhand_backend_core::identity_access::avatar::AvatarStorageFailure,
    > {
        if pointer.as_str() == "users/u-owner/avatars/test.png" {
            Ok(
                silverhand_backend_core::identity_access::avatar::AvatarBlobReadOutcome::Found(
                    b"\x89PNG\r\n\x1a\nfake".to_vec(),
                ),
            )
        } else {
            Ok(silverhand_backend_core::identity_access::avatar::AvatarBlobReadOutcome::Missing)
        }
    }
}

impl silverhand_backend_core::identity_access::avatar::AvatarBlobStore for FakeAvatarBlobs {
    async fn put(
        &self,
        _user_id: &silverhand_backend_core::foundation::identity::UserId,
        _content_type: silverhand_backend_core::identity_access::avatar::AvatarContentType,
        _bytes: Vec<u8>,
    ) -> Result<
        silverhand_backend_core::identity_access::avatar::AvatarBlobPointer,
        silverhand_backend_core::identity_access::avatar::AvatarStorageFailure,
    > {
        unreachable!("invite_links_e2e does not upload avatars")
    }

    async fn delete(
        &self,
        _pointer: &silverhand_backend_core::identity_access::avatar::AvatarBlobPointer,
    ) -> Result<(), silverhand_backend_core::identity_access::avatar::AvatarStorageFailure> {
        Ok(())
    }
}

struct Harness {
    _dir: TempDir,
    router: Router,
    clock: MutableClock,
    owner_token: String,
    member_token: String,
    outsider_token: String,
    pool: silverhand_backend_sqlite::foundation::database::SqliteDatabase,
}

impl Harness {
    async fn new(signup_enabled: bool) -> Self {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("invites.db");
        let mut conn = crate::current_schema::create_current_schema(&path).await;
        conn.execute(sqlx::raw_sql(
            "INSERT INTO users (id, name, display_name, email, avatar_storage_key, avatar_content_type, created_at, updated_at) VALUES \
               ('u-owner', 'owner', 'Owner Alice', 'owner@example.com', 'users/u-owner/avatars/test.png', 'image/png', 1000, 1000), \
               ('u-member', 'member', 'Member Bob', 'member@example.com', NULL, NULL, 1000, 1000), \
               ('u-outsider', 'outsider', 'Outsider Eve', 'eve@example.com', NULL, NULL, 1000, 1000); \
             INSERT INTO workspaces (id, name, name_key, owner_user_id, created_at, updated_at) VALUES \
               ('ws-1', 'Alpha Project', 'alpha project', 'u-owner', 1000, 1000); \
             INSERT INTO workspace_users (workspace_id, user_id, joined_at, role) VALUES \
               ('ws-1', 'u-owner', 1000, 'owner'), \
               ('ws-1', 'u-member', 1000, 'member'); \
             INSERT INTO conversations (id, workspace_id, placement_kind, roster_policy, visibility, title, title_key, latest_message_seq, created_at, updated_at) VALUES \
               ('ch-pub', 'ws-1', 'workspace', 'open', 'public', 'general', 'general', 5, 1000, 1000), \
               ('ch-priv', 'ws-1', 'workspace', 'open', 'private', 'secret', 'secret', 3, 1000, 1000); \
             INSERT INTO conversation_users (conversation_id, user_id, joined_at) VALUES \
               ('ch-pub', 'u-owner', 1000), \
               ('ch-priv', 'u-owner', 1000);",
        ))
        .await
        .unwrap();
        conn.close().await.unwrap();

        let pool = open_shared(&path).await.unwrap();
        let clock = MutableClock::new(10_000);
        let hub = ScopeEventHub::production().unwrap();
        let sessions = SqliteSessionStore::from_pool(pool.clone());
        let users = SqliteUserStore::from_pool(pool.clone());
        let invite_store = SqliteInviteLinkStore::from_pool(pool.clone());

        let mint = EntropySessionTokenMint::new(OsEntropy);
        let issue = |uid: &str| {
            let sessions = sessions.clone();
            let mint = mint.clone();
            let uid = uid.to_owned();
            async move {
                use silverhand_backend_core::{
                    foundation::identity::UserId,
                    identity_access::auth::{SessionAudit, SessionIssue, SessionTokenMint},
                };
                let (secret, token_hash) = mint.mint().unwrap().into_parts();
                sessions
                    .issue(
                        &UserId::parse(uid).unwrap(),
                        token_hash,
                        &SessionAudit::capture(None, None),
                        10_000,
                    )
                    .await
                    .unwrap();
                secret.into_wire()
            }
        };
        let owner_token = issue("u-owner").await;
        let member_token = issue("u-member").await;
        let outsider_token = issue("u-outsider").await;

        let authority = HumanSessionAuthenticator::new(
            sessions.clone(),
            clock.clone(),
            SessionTtl::from_millis(SESSION_TTL_MS).unwrap(),
        );

        let invite_deps = InviteLinksDeps {
            store: invite_store,
            clock: clock.clone(),
            hub: hub.clone(),
            signup_enabled,
            fallback_origin: Some("https://chat.example.com".to_owned()),
        };

        let auth_router = human_auth::router(
            HumanAuthDeps {
                handles: SqliteHandleNamespace::from_pool(pool.clone()),
                emails: users.clone(),
                hasher: FakeHasher,
                registration: SqliteHumanRegistration::from_pool_with_entropy(
                    pool.clone(),
                    OsEntropy,
                ),
                mint,
                sessions: sessions.clone(),
                revoke: sessions,
                credentials: SqliteCredentialStore::from_pool(pool.clone()),
                reads: users.clone(),
                writes: users.clone(),
                user_changed: NoopUserSink,
                clock: clock.clone(),
                signup_enabled,
                invite_hub: Some(hub),
            },
            authority.clone(),
        );

        let protected = require_human_session(
            invite_links::authenticated_router(invite_deps.clone()),
            authority,
            PublicJsonUnauthorized,
        );

        let router = Router::new()
            .merge(protected)
            .merge(invite_links::public_router(
                invite_deps,
                users.clone(),
                FakeAvatarBlobs,
            ))
            .merge(auth_router);

        Self {
            _dir: dir,
            router,
            clock,
            owner_token,
            member_token,
            outsider_token,
            pool,
        }
    }

    async fn call(
        &self,
        method: &str,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, String) {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(tok) = token {
            builder = builder.header(header::AUTHORIZATION, format!("Bearer {tok}"));
        }
        let req = if let Some(json_body) = body {
            builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json_body.to_string()))
                .unwrap()
        } else {
            builder.body(Body::empty()).unwrap()
        };
        let res = self.router.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, String::from_utf8_lossy(&bytes).into_owned())
    }
}

#[tokio::test]
async fn project_and_channel_invite_lifecycle_atomic_join_and_idempotency() {
    let h = Harness::new(true).await;

    // Ordinary member cannot create invites.
    let (status, _) = h
        .call(
            "POST",
            "/api/workspaces/ws-1/invites",
            Some(&h.member_token),
            Some(json!({})),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Owner creates default channel invite (permanent + unlimited).
    let (status, body) = h
        .call(
            "POST",
            "/api/workspaces/ws-1/invites",
            Some(&h.owner_token),
            Some(json!({ "conversation_id": "ch-priv" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let created: Value = serde_json::from_str(&body).unwrap();
    let invite_id = created["id"].as_str().unwrap().to_owned();
    let code = created["code"].as_str().unwrap().to_owned();
    assert_eq!(created["scope_kind"], "conversation");
    assert_eq!(created["conversation_id"], "ch-priv");
    assert!(created["expires_at"].is_null());
    assert!(created["max_uses"].is_null());
    assert_eq!(created["use_count"], 0);

    // Anonymous preview works without bearer token.
    let (status, body) = h
        .call("GET", &format!("/api/invites/{code}"), None, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    let preview: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(preview["workspace"]["name"], "Alpha Project");
    assert_eq!(preview["conversation"]["title"], "secret");
    assert_eq!(preview["inviter"]["display_name"], "Owner Alice");
    let expected_avatar_url = format!("/api/invites/{code}/avatar?v=1000");
    assert_eq!(preview["inviter"]["avatar_url"], expected_avatar_url);

    // Capability-scoped inviter avatar works anonymously (200 OK) without leaking /api/users/:id.
    let (status, avatar_body) = h.call("GET", &expected_avatar_url, None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(avatar_body.starts_with("\u{89}PNG") || !avatar_body.is_empty());

    // Static HTML landing page contains deep link, invite-scoped avatar, and escaped title.
    let (status, html) = h.call("GET", &format!("/invite/{code}"), None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(html.contains("silverhand://invite?server="));
    assert!(html.contains(&expected_avatar_url));
    assert!(!html.contains("/api/users/"));
    assert!(html.contains(&code));
    assert!(html.contains("Alpha Project"));
    assert!(html.contains("bottom-left corner"));

    // Accept-Language: zh-CN serves Chinese copy directly on the landing page.
    let zh_req = Request::builder()
        .method("GET")
        .uri(&format!("/invite/{code}"))
        .header("accept-language", "zh-CN,zh;q=0.9,en;q=0.8")
        .body(Body::empty())
        .unwrap();
    let zh_resp = h.router.clone().oneshot(zh_req).await.unwrap();
    assert_eq!(zh_resp.status(), StatusCode::OK);
    let zh_bytes = axum::body::to_bytes(zh_resp.into_body(), 1024 * 1024)
        .await
        .unwrap();
    let zh_html = String::from_utf8_lossy(&zh_bytes);
    assert!(zh_html.contains("频道邀请"));
    assert!(zh_html.contains("在 Silverhand 中打开"));
    assert!(zh_html.contains("由 Owner Alice 邀请"));
    assert!(zh_html.contains("在应用左下角选择「通过邀请链接加入」"));

    // Owner edits invite to max_uses = 1, expires_at = 50_000.
    let (status, body) = h
        .call(
            "PATCH",
            &format!("/api/workspaces/ws-1/invites/{invite_id}"),
            Some(&h.owner_token),
            Some(json!({ "max_uses": 1, "expires_at": 50_000 })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let updated: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(updated["max_uses"], 1);
    assert_eq!(updated["expires_at"], 50_000);

    // Outsider accepts channel invite -> atomically enrolled into BOTH ws-1 and ch-priv!
    let (status, body) = h
        .call(
            "POST",
            &format!("/api/invites/{code}/accept"),
            Some(&h.outsider_token),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let accepted: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(accepted["workspace_id"], "ws-1");
    assert_eq!(accepted["conversation_id"], "ch-priv");
    assert_eq!(accepted["already_member"], false);
    assert_eq!(accepted["workspace_enrolled"], true);
    assert_eq!(accepted["conversation_enrolled"], true);

    // Verify conversation_reads baseline was seeded (latest_message_seq = 3).
    let read_seq: i64 = sqlx::query_scalar(
        "SELECT last_read_seq FROM conversation_reads \
         WHERE user_id = 'u-outsider' AND conversation_id = 'ch-priv' AND thread_root_id IS NULL",
    )
    .fetch_one(&h.pool)
    .await
    .unwrap();
    assert_eq!(read_seq, 3);

    // Re-accepting by same user is idempotent (succeeds even though max_uses=1 is now reached, no double count).
    let (status, body) = h
        .call(
            "POST",
            &format!("/api/invites/{code}/accept"),
            Some(&h.outsider_token),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let reaccepted: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(reaccepted["already_member"], true);

    // Another non-member hits max_uses exhaustion -> 410 invite_exhausted.
    let (status, body) = h
        .call(
            "POST",
            &format!("/api/invites/{code}/accept"),
            Some(&h.member_token),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::GONE);
    let err: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(err["code"], "invite_exhausted");

    // Owner clears limits back to unlimited + permanent.
    let (status, body) = h
        .call(
            "PATCH",
            &format!("/api/workspaces/ws-1/invites/{invite_id}"),
            Some(&h.owner_token),
            Some(json!({ "max_uses": null, "expires_at": null })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let cleared: Value = serde_json::from_str(&body).unwrap();
    assert!(cleared["max_uses"].is_null());
    assert!(cleared["expires_at"].is_null());

    // Now existing workspace member can join ch-priv via the same link.
    let (status, body) = h
        .call(
            "POST",
            &format!("/api/invites/{code}/accept"),
            Some(&h.member_token),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let accepted2: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(accepted2["workspace_enrolled"], false);
    assert_eq!(accepted2["conversation_enrolled"], true);

    // Revoke link -> preview and accept return 410 invite_revoked.
    let (status, _) = h
        .call(
            "DELETE",
            &format!("/api/workspaces/ws-1/invites/{invite_id}"),
            Some(&h.owner_token),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, body) = h
        .call("GET", &format!("/api/invites/{code}"), None, None)
        .await;
    assert_eq!(status, StatusCode::GONE);
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["code"], "invite_revoked");

    // Revoked invite stops serving inviter avatar (404) and renders concise revoked copy.
    let (status, _) = h.call("GET", &expected_avatar_url, None, None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, revoked_html) = h.call("GET", &format!("/invite/{code}"), None, None).await;
    assert_eq!(status, StatusCode::GONE);
    assert!(revoked_html.contains("This invite link has been revoked."));
    assert!(!revoked_html.contains("by a project admin"));
}

#[tokio::test]
async fn closed_signup_allows_atomic_registration_with_valid_invite_and_blocks_without() {
    let h = Harness::new(false).await;

    // Create channel invite as owner.
    let (status, body) = h
        .call(
            "POST",
            "/api/workspaces/ws-1/invites",
            Some(&h.owner_token),
            Some(json!({ "conversation_id": "ch-pub", "expires_at": 20_000 })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let code = serde_json::from_str::<Value>(&body).unwrap()["code"]
        .as_str()
        .unwrap()
        .to_owned();

    // Signup without invite_code -> 403 signup_disabled.
    let (status, _) = h
        .call(
            "POST",
            "/auth/signup",
            None,
            Some(json!({
                "email": "new@example.com",
                "password": "password123",
                "name": "newbie"
            })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Signup with invalid invite_code -> 404 invite_not_found and NO orphan user created.
    let (status, body) = h
        .call(
            "POST",
            "/auth/signup",
            None,
            Some(json!({
                "email": "new@example.com",
                "password": "password123",
                "name": "newbie",
                "invite_code": "invalid_code_12345"
            })),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["code"], "invite_not_found");
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE name = 'newbie'")
        .fetch_one(&h.pool)
        .await
        .unwrap();
    assert_eq!(count, 0);

    // Signup with valid invite_code -> 200, creates user + joins ws-1 & ch-pub atomically.
    let (status, body) = h
        .call(
            "POST",
            "/auth/signup",
            None,
            Some(json!({
                "email": "new@example.com",
                "password": "password123",
                "name": "newbie",
                "display_name": "Newbie",
                "invite_code": code
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let resp: Value = serde_json::from_str(&body).unwrap();
    let new_uid = resp["user"]["id"].as_str().unwrap();
    assert_eq!(resp["joined_invite"]["scope_kind"], "conversation");
    assert_eq!(resp["joined_invite"]["workspace_id"], "ws-1");
    assert_eq!(resp["joined_invite"]["conversation_id"], "ch-pub");

    let in_ws: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM workspace_users WHERE workspace_id = 'ws-1' AND user_id = ?)",
    )
    .bind(new_uid)
    .fetch_one(&h.pool)
    .await
    .unwrap();
    let in_ch: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM conversation_users WHERE conversation_id = 'ch-pub' AND user_id = ?)",
    )
    .bind(new_uid)
    .fetch_one(&h.pool)
    .await
    .unwrap();
    assert!(in_ws && in_ch);

    // Advance clock past expires_at -> signup with expired invite fails with 410 invite_expired.
    h.clock.set(25_000);
    let (status, body) = h
        .call(
            "POST",
            "/auth/signup",
            None,
            Some(json!({
                "email": "late@example.com",
                "password": "password123",
                "name": "latecomer",
                "invite_code": code
            })),
        )
        .await;
    assert_eq!(status, StatusCode::GONE);
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["code"], "invite_expired");
}
