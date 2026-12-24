use super::*;
use std::sync::atomic::AtomicBool;

mod account_profile;
mod member_eviction;
mod port_forward;
mod world_backups;

pub(crate) async fn test_state() -> AppState {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    AppState {
        repo: Arc::new(repo),
        config: Arc::new(Config::default()),
        setup_token: None,
        initialized: Arc::new(AtomicBool::new(false)),
        ws: crate::ws::WsState::new(),
        upload_rate: Arc::new(assets::UploadRateLimiter::new()),
        uploads: Arc::new(assets::uploads::UploadSessions::new()),
        auth_throttle: Arc::new(throttle::AuthThrottle::new()),
        write_barrier: Arc::new(tokio::sync::RwLock::new(())),
        preview_fetch_locks: Arc::new(dashmap::DashMap::new()),
        file_permits: Arc::new(crate::http::assets::permits::StreamedFilePermits::production()),
        tls: crate::tls::TlsRuntime::disabled(),
        portmap: crate::portmap::PortMapRuntime::disabled(),
        trash: Arc::new(crate::trash::Trash::new(
            std::env::temp_dir(),
            crate::trash::TrashRetention::Disabled,
        )),
    }
}

/// A `test_state` with the init gate already open — for exercising
/// normal (post-setup) routes without walking the first-run flow.
pub(crate) async fn initialized_state() -> AppState {
    let state = test_state().await;
    state
        .initialized
        .store(true, std::sync::atomic::Ordering::Relaxed);
    state
}

use crate::auth::password::hash_password;
use crate::auth::role::ServerRole;

async fn server_with_user(
    username: &str,
    password: &str,
    role: ServerRole,
) -> axum_test::TestServer {
    let state = initialized_state().await;
    let hash = hash_password(password).unwrap();
    state
        .repo
        .create_user(username, Some(&hash), role, 0)
        .await
        .unwrap();
    axum_test::TestServer::builder()
        .save_cookies()
        .build(router(state).await)
        .unwrap()
}

async fn fresh_server() -> axum_test::TestServer {
    // Uninitialized state, open token window (loopback default).
    let state = test_state().await;
    axum_test::TestServer::builder()
        .save_cookies()
        .build(router(state).await)
        .unwrap()
}

#[tokio::test]
async fn setup_creates_admin_then_closes() {
    let server = fresh_server().await;

    let setup = server
        .post("/api/setup")
        .json(&serde_json::json!({
            "username": "admin", "password": "pw-admin-12345"
        }))
        .await;
    setup.assert_status(axum::http::StatusCode::NO_CONTENT);

    // Now initialized: a second setup is a conflict.
    server
        .post("/api/setup")
        .json(&serde_json::json!({
            "username": "x", "password": "y"
        }))
        .await
        .assert_status(axum::http::StatusCode::CONFLICT);

    // The created admin can log in.
    server
        .post("/api/login")
        .json(&serde_json::json!({
            "username": "admin", "password": "pw-admin-12345"
        }))
        .await
        .assert_status(axum::http::StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn setup_requires_token_when_policy_demands_it() {
    let mut state = test_state().await;
    // Force a required token regardless of bind.
    let cfg = crate::config::Config {
        setup_token: "the-token".into(),
        ..crate::config::Config::default()
    };
    state.config = std::sync::Arc::new(cfg.clone());
    state.setup_token = AppState::resolve_setup_token(&cfg);
    let server = axum_test::TestServer::builder()
        .save_cookies()
        .build(router(state).await)
        .unwrap();

    server
        .post("/api/setup")
        .json(&serde_json::json!({
            "username": "admin", "password": "pw"
        }))
        .await
        .assert_status(axum::http::StatusCode::FORBIDDEN);

    server
        .post("/api/setup")
        .json(&serde_json::json!({
            "username": "admin", "password": "pw-admin-12345", "token": "the-token"
        }))
        .await
        .assert_status(axum::http::StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn login_success_then_me_then_logout() {
    let server = server_with_user("gm-1", "pw-correct", ServerRole::User).await;

    server
        .get("/api/me")
        .await
        .assert_status(axum::http::StatusCode::UNAUTHORIZED);

    let login = server
        .post("/api/login")
        .json(&serde_json::json!({
            "username": "gm-1", "password": "pw-correct"
        }))
        .await;
    login.assert_status(axum::http::StatusCode::NO_CONTENT);

    let me = server.get("/api/me").await;
    me.assert_status_ok();
    assert!(me.text().contains("gm-1"));

    server
        .post("/api/logout")
        .await
        .assert_status(axum::http::StatusCode::NO_CONTENT);
    server
        .get("/api/me")
        .await
        .assert_status(axum::http::StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn list_worlds_returns_only_callers_worlds() {
    let state = initialized_state().await;
    seed_user(&state, "a").await;
    seed_user(&state, "b").await;
    let a = login_server(&state, "a").await;
    let b = login_server(&state, "b").await;

    // a creates world1 (GM); b creates world2 (GM).
    a.post("/api/worlds")
        .json(&serde_json::json!({ "name": "world1" }))
        .await
        .assert_status_ok();
    b.post("/api/worlds")
        .json(&serde_json::json!({ "name": "world2" }))
        .await
        .assert_status_ok();

    // a sees exactly world1, as gm.
    let worlds: serde_json::Value = a.get("/api/worlds").await.json();
    let arr = worlds.as_array().unwrap();
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0]["name"], "world1");
    assert_eq!(arr[0]["role"], "gm");
    assert!(arr[0]["id"].is_string());

    // a never sees b's world.
    assert!(!worlds.to_string().contains("world2"));
}

#[tokio::test]
async fn config_reports_initialized_state_and_is_public_pre_init() {
    // Uninitialized: reachable (not redirected to setup) and reports false.
    let fresh = fresh_server().await;
    let res = fresh.get("/api/config").await;
    res.assert_status_ok();
    assert_eq!(res.json::<serde_json::Value>()["initialized"], false);

    // Initialized: reports true.
    let server = axum_test::TestServer::new(router(initialized_state().await).await).unwrap();
    let res = server.get("/api/config").await;
    res.assert_status_ok();
    assert_eq!(res.json::<serde_json::Value>()["initialized"], true);
}

#[tokio::test]
async fn config_publishes_onboarding_enabled_from_the_server_configuration() {
    let server = axum_test::TestServer::new(router(initialized_state().await).await).unwrap();
    let body = server.get("/api/config").await.json::<serde_json::Value>();
    assert_eq!(body["onboarding_enabled"], true);

    let mut state = initialized_state().await;
    state.config = std::sync::Arc::new(crate::config::Config {
        onboarding_enabled: false,
        ..Default::default()
    });
    let server = axum_test::TestServer::new(router(state).await).unwrap();
    let body = server.get("/api/config").await.json::<serde_json::Value>();
    assert_eq!(body["onboarding_enabled"], false);
}

#[tokio::test]
async fn ui_state_get_put_round_trip_and_validation() {
    let state = initialized_state().await;
    seed_user(&state, "u").await;
    let u = login_server(&state, "u").await;

    // Unauthenticated GET is rejected.
    let anon = axum_test::TestServer::builder()
        .save_cookies()
        .build(router(state.clone()).await)
        .unwrap();
    anon.get("/api/me/ui-state")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);

    // Default is an empty object.
    let got: serde_json::Value = u.get("/api/me/ui-state").await.json();
    assert_eq!(got, serde_json::json!({}));

    // Store an object, read it back.
    u.put("/api/me/ui-state")
        .json(&serde_json::json!({ "global": { "locale": "en" } }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    let got: serde_json::Value = u.get("/api/me/ui-state").await.json();
    assert_eq!(got["global"]["locale"], "en");

    // A worlds-only patch merges: the stored global slice survives.
    u.put("/api/me/ui-state")
        .json(&serde_json::json!({ "worlds": { "w1": { "panelLayout": { "v": 1 } } } }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    let got: serde_json::Value = u.get("/api/me/ui-state").await.json();
    assert_eq!(got["global"]["locale"], "en");
    assert_eq!(got["worlds"]["w1"]["panelLayout"]["v"], 1);

    // A second world-slice patch touching only `chatRead` merges INSIDE
    // w1 — `panelLayout` (a different key owner) survives alongside it.
    u.put("/api/me/ui-state")
        .json(&serde_json::json!({ "worlds": { "w1": { "chatRead": { "general": 2 } } } }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    let got: serde_json::Value = u.get("/api/me/ui-state").await.json();
    assert_eq!(got["worlds"]["w1"]["panelLayout"]["v"], 1);
    assert_eq!(got["worlds"]["w1"]["chatRead"]["general"], 2);

    // A non-object body is rejected.
    u.put("/api/me/ui-state")
        .json(&serde_json::json!([1, 2, 3]))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // A non-object `worlds` value is rejected.
    u.put("/api/me/ui-state")
        .json(&serde_json::json!({ "worlds": [1] }))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // A non-object `modules` value is rejected.
    u.put("/api/me/ui-state")
        .json(&serde_json::json!({ "modules": [1] }))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // A `modules` patch merges inside one module's slice over the wire.
    u.put("/api/me/ui-state")
        .json(&serde_json::json!({ "modules": { "m1": { "foo": 1 } } }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    u.put("/api/me/ui-state")
        .json(&serde_json::json!({ "modules": { "m1": { "bar": 2 } } }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    let got: serde_json::Value = u.get("/api/me/ui-state").await.json();
    assert_eq!(
        got["modules"]["m1"],
        serde_json::json!({ "foo": 1, "bar": 2 })
    );

    // An over-cap body is rejected.
    let big = "x".repeat(70 * 1024);
    u.put("/api/me/ui-state")
        .json(&serde_json::json!({ "blob": big }))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // A `worlds.w1: null` PUT removes the stored w1 entry — confirmed via
    // a subsequent GET.
    u.put("/api/me/ui-state")
        .json(&serde_json::json!({ "worlds": { "w1": null } }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    let got: serde_json::Value = u.get("/api/me/ui-state").await.json();
    assert_eq!(got["worlds"].get("w1"), None);

    // A patch well under MAX_UI_STATE_BYTES on its own (60KB) can still
    // land a small follow-up patch (6KB, also well under the cap alone)
    // that pushes the MERGED result over 64KB — this is the case only
    // the in-tx merged-size check catches, distinct from the route-level
    // pre-check on the patch's own size covered by the over-cap-body
    // case above.
    let near_cap = "x".repeat(60 * 1024);
    u.put("/api/me/ui-state")
        .json(&serde_json::json!({ "nearCap": near_cap }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    let small_push = "y".repeat(6 * 1024);
    u.put("/api/me/ui-state")
        .json(&serde_json::json!({ "push": small_push }))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn login_rejects_wrong_password_and_unknown_user_identically() {
    let server = server_with_user("gm-1", "pw-correct", ServerRole::User).await;

    let bad_pw = server
        .post("/api/login")
        .json(&serde_json::json!({
            "username": "gm-1", "password": "pw-wrong"
        }))
        .await;
    let unknown = server
        .post("/api/login")
        .json(&serde_json::json!({
            "username": "ghost", "password": "whatever"
        }))
        .await;

    bad_pw.assert_status(axum::http::StatusCode::UNAUTHORIZED);
    unknown.assert_status(axum::http::StatusCode::UNAUTHORIZED);
    assert_eq!(
        bad_pw.text(),
        unknown.text(),
        "no user enumeration via body"
    );
}

#[tokio::test]
async fn login_throttles_identity_after_budget_spending_no_argon2() {
    use crate::auth::password::verify_count;
    use crate::http::throttle::LOGIN_PER_MIN_PER_IDENTITY;
    let server = server_with_user("gm-1", "pw-correct", ServerRole::User).await;

    // Unknown identity: exhaust the budget, then assert 429 + zero verifies.
    for _ in 0..LOGIN_PER_MIN_PER_IDENTITY {
        server
            .post("/api/login")
            .json(&serde_json::json!({ "username": "ghost", "password": "x" }))
            .await
            .assert_status(axum::http::StatusCode::UNAUTHORIZED);
    }
    let before = verify_count();
    let ghost_throttled = server
        .post("/api/login")
        .json(&serde_json::json!({ "username": "ghost", "password": "x" }))
        .await;
    ghost_throttled.assert_status(axum::http::StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        verify_count() - before,
        0,
        "throttled attempt must spend no Argon2"
    );

    // Known identity: identical throttle shape (status AND body) — no oracle.
    for _ in 0..LOGIN_PER_MIN_PER_IDENTITY {
        server
            .post("/api/login")
            .json(&serde_json::json!({ "username": "gm-1", "password": "wrong" }))
            .await
            .assert_status(axum::http::StatusCode::UNAUTHORIZED);
    }
    let known_throttled = server
        .post("/api/login")
        .json(&serde_json::json!({ "username": "gm-1", "password": "wrong" }))
        .await;
    known_throttled.assert_status(axum::http::StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        ghost_throttled.text(),
        known_throttled.text(),
        "uniform 429 body"
    );
}

#[tokio::test]
async fn create_world_throttles_per_account_after_budget_spent() {
    use crate::http::throttle::WORLD_CREATE_PER_MIN_PER_ACCOUNT;
    let server = server_with_user("world-spammer", "pw", ServerRole::User).await;
    server
        .post("/api/login")
        .json(&serde_json::json!({ "username": "world-spammer", "password": "pw" }))
        .await
        .assert_status(axum::http::StatusCode::NO_CONTENT);

    for i in 0..WORLD_CREATE_PER_MIN_PER_ACCOUNT {
        server
            .post("/api/worlds")
            .json(&serde_json::json!({ "name": format!("world-{i}") }))
            .await
            .assert_status_ok();
    }
    server
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "one-too-many" }))
        .await
        .assert_status(axum::http::StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn world_create_throttle_budget_is_config_tunable() {
    // A configured `world_create_per_min_per_account` overrides the built-in
    // constant default — a budget BELOW the default (well under
    // `WORLD_CREATE_PER_MIN_PER_ACCOUNT`) trips on the 3rd attempt, proving the
    // configured value, not the constant, gates.
    let mut state = initialized_state().await;
    state.config = std::sync::Arc::new(crate::config::Config {
        world_create_per_min_per_account: Some(2),
        ..crate::config::Config::default()
    });
    let hash = hash_password("pw").unwrap();
    state
        .repo
        .create_user("world-spammer-cfg", Some(&hash), ServerRole::User, 0)
        .await
        .unwrap();
    let server = axum_test::TestServer::builder()
        .save_cookies()
        .build(router(state).await)
        .unwrap();
    server
        .post("/api/login")
        .json(&serde_json::json!({ "username": "world-spammer-cfg", "password": "pw" }))
        .await
        .assert_status(axum::http::StatusCode::NO_CONTENT);

    for i in 0..2 {
        server
            .post("/api/worlds")
            .json(&serde_json::json!({ "name": format!("world-cfg-{i}") }))
            .await
            .assert_status_ok();
    }
    server
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "one-too-many-cfg" }))
        .await
        .assert_status(axum::http::StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn login_throttle_budget_is_config_tunable() {
    // A configured `login_per_min_per_identity` overrides the built-in
    // constant default — the ops-facing knob this test pins.
    let mut state = initialized_state().await;
    state.config = std::sync::Arc::new(crate::config::Config {
        login_per_min_per_identity: Some(2),
        ..crate::config::Config::default()
    });
    let hash = hash_password("pw-correct").unwrap();
    state
        .repo
        .create_user("gm-cfg", Some(&hash), ServerRole::User, 0)
        .await
        .unwrap();
    let server = axum_test::TestServer::builder()
        .save_cookies()
        .build(router(state).await)
        .unwrap();

    // Budget of 2 (well under the constant default of 10) trips on the
    // 3rd attempt — proves the configured value, not the constant, gates.
    for _ in 0..2 {
        server
            .post("/api/login")
            .json(&serde_json::json!({ "username": "gm-cfg", "password": "wrong" }))
            .await
            .assert_status(axum::http::StatusCode::UNAUTHORIZED);
    }
    server
        .post("/api/login")
        .json(&serde_json::json!({ "username": "gm-cfg", "password": "wrong" }))
        .await
        .assert_status(axum::http::StatusCode::TOO_MANY_REQUESTS);
}

/// A `TestServer` served over a REAL loopback TCP connection (not the
/// default mock transport), so `throttle::ClientIp` resolves an actual
/// `ConnMeta` via `http::into_service` — the mock
/// transport never populates `ConnectInfo`, which would leave the
/// per-IP throttle branches silently untested.
async fn real_transport_server(state: AppState) -> axum_test::TestServer {
    let app = crate::http::into_service(router(state).await);
    axum_test::TestServer::builder()
        .http_transport()
        .save_cookies()
        .build(app)
        .unwrap()
}

#[tokio::test]
async fn login_throttles_by_ip_over_real_transport() {
    use crate::auth::password::verify_count;
    use crate::http::throttle::LOGIN_PER_MIN_PER_IP;
    let server = real_transport_server(initialized_state().await).await;

    // Every request uses a distinct, never-reused unknown identity, so
    // the per-identity budget (10/min) cannot possibly be what trips —
    // only the per-IP budget (30/min) can, since all requests share one
    // real loopback address.
    for i in 0..LOGIN_PER_MIN_PER_IP {
        server
            .post("/api/login")
            .json(&serde_json::json!({ "username": format!("ghost-{i}"), "password": "x" }))
            .await
            .assert_status(axum::http::StatusCode::UNAUTHORIZED);
    }
    let before = verify_count();
    server
        .post("/api/login")
        .json(&serde_json::json!({ "username": "ghost-final", "password": "x" }))
        .await
        .assert_status(axum::http::StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        verify_count() - before,
        0,
        "IP-throttled attempt must spend no Argon2"
    );
}

#[tokio::test]
async fn login_rejects_user_without_password_hash() {
    let state = initialized_state().await;
    // A credential-less user (a row with no password hash set) must
    // never authenticate.
    state
        .repo
        .create_user("hashless", None, ServerRole::User, 0)
        .await
        .unwrap();
    let server = axum_test::TestServer::builder()
        .save_cookies()
        .build(router(state).await)
        .unwrap();
    server
        .post("/api/login")
        .json(&serde_json::json!({ "username": "hashless", "password": "anything" }))
        .await
        .assert_status(axum::http::StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn headless_bootstrap_closes_setup_and_allows_login() {
    // Mirror `auth::setup::bootstrap_admin`: bootstrap seeds the admin, then the gate is open.
    let state = test_state().await;
    let cfg = crate::config::Config {
        admin_user: Some("ops".into()),
        admin_password: Some("pw-boot-admin-1".into()),
        ..crate::config::Config::default()
    };
    assert!(crate::auth::setup::bootstrap_admin(&state.repo, &cfg)
        .await
        .unwrap());
    state
        .initialized
        .store(true, std::sync::atomic::Ordering::Relaxed);
    let server = axum_test::TestServer::builder()
        .save_cookies()
        .build(router(state).await)
        .unwrap();

    // Setup window is closed.
    server
        .post("/api/setup")
        .json(&serde_json::json!({ "username": "x", "password": "y" }))
        .await
        .assert_status(axum::http::StatusCode::CONFLICT);
    // The bootstrapped admin can log in.
    server
        .post("/api/login")
        .json(&serde_json::json!({ "username": "ops", "password": "pw-boot-admin-1" }))
        .await
        .assert_status(axum::http::StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn health_reports_db_connected() {
    let server = axum_test::TestServer::new(router(test_state().await).await).unwrap();
    let res = server.get("/health").await;
    res.assert_status_ok();
    let body: crate::health::HealthStatus = res.json();
    assert_eq!(body.status, "ok");
    assert!(body.db_connected);
}

#[tokio::test]
async fn export_world_requires_server_admin() {
    let state = initialized_state().await;
    let gm = seed_user(&state, "gm-user").await;
    let _stranger = seed_user(&state, "outsider").await;
    let _admin = seed_admin(&state, "admin-user").await;
    let world_id = state
        .repo
        .create_world_owned("Exportable", gm, 0)
        .await
        .unwrap()
        .id;

    // A non-member user cannot export it.
    let outsider = login_server(&state, "outsider").await;
    outsider
        .post(&format!("/api/worlds/{world_id}/export"))
        .await
        .assert_status(axum::http::StatusCode::FORBIDDEN);

    // The world's own GM — a genuine world member holding the GM role —
    // is ALSO rejected: export is server-admin-only (`AdminUser`), not
    // GM-gated, because `export_world_rows` has no `gm_role`-based
    // redaction (see this endpoint's own doc comment).
    let gm_server = login_server(&state, "gm-user").await;
    gm_server
        .post(&format!("/api/worlds/{world_id}/export"))
        .await
        .assert_status(axum::http::StatusCode::FORBIDDEN);

    // A server admin succeeds.
    let admin_server = login_server(&state, "admin-user").await;
    admin_server
        .post(&format!("/api/worlds/{world_id}/export"))
        .await
        .assert_status_ok();
}

#[tokio::test]
async fn export_world_streams_a_tar_for_the_admin() {
    let server = server_with_user("admin-export", "pw-admin2", ServerRole::Admin).await;
    server
        .post("/api/login")
        .json(&serde_json::json!({"username": "admin-export", "password": "pw-admin2"}))
        .await
        .assert_status_success();
    let world: crate::data::document::World = server
        .post("/api/worlds")
        .json(&serde_json::json!({"name": "Exportable2"}))
        .await
        .json();

    let resp = server
        .post(&format!("/api/worlds/{}/export", world.id))
        .await;
    resp.assert_status_ok();
    let bytes = resp.into_bytes();
    // A valid, parseable tar whose first entry is manifest.json.
    let mut archive = tar::Archive::new(bytes.as_ref());
    let mut first = archive.entries().unwrap().next().unwrap().unwrap();
    assert_eq!(first.path().unwrap().to_string_lossy(), "manifest.json");
    let mut buf = Vec::new();
    std::io::Read::read_to_end(&mut first, &mut buf).unwrap();
    let manifest: crate::data::world_bundle::BundleManifest = serde_json::from_slice(&buf).unwrap();
    assert_eq!(manifest.world_id, world.id);
}

#[tokio::test]
async fn import_world_requires_server_admin() {
    let server = server_with_user("non-admin", "pw-na", ServerRole::User).await;
    server
        .post("/api/login")
        .json(&serde_json::json!({"username": "non-admin", "password": "pw-na"}))
        .await
        .assert_status_success();
    server
        .post("/api/worlds/import")
        .multipart(
            axum_test::multipart::MultipartForm::new()
                .add_part("file", axum_test::multipart::Part::bytes(b"junk".to_vec())),
        )
        .await
        .assert_status(axum::http::StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn import_world_round_trips_over_http() {
    let server = server_with_user("admin-io", "pw-admin-io", ServerRole::Admin).await;
    server
        .post("/api/login")
        .json(&serde_json::json!({"username": "admin-io", "password": "pw-admin-io"}))
        .await
        .assert_status_success();
    let world: crate::data::document::World = server
        .post("/api/worlds")
        .json(&serde_json::json!({"name": "HTTP Round Trip"}))
        .await
        .json();

    let export_resp = server
        .post(&format!("/api/worlds/{}/export", world.id))
        .await;
    export_resp.assert_status_ok();
    let bundle_bytes = export_resp.into_bytes();

    // Delete the world so import onto the SAME server does not collide.
    server
        .delete(&format!("/api/worlds/{}", world.id))
        .await
        .assert_status_success();

    let import_resp = server
        .post("/api/worlds/import")
        .multipart(axum_test::multipart::MultipartForm::new().add_part(
            "file",
            axum_test::multipart::Part::bytes(bundle_bytes.to_vec()).file_name("world.tar"),
        ))
        .await;
    import_resp.assert_status_ok();
    let summary: crate::data::world_bundle::ImportSummary = import_resp.json();
    assert_eq!(summary.world_id, world.id);
}

/// A bundle tar with a manifest for `world`, every rows file empty except `rows`'s omissions, and
/// one asset entry. `with_rows` false leaves the rows files out, so reading the bundle fails.
fn bundle_with_one_asset(world: Uuid, with_rows: bool) -> Vec<u8> {
    let mut row_counts = std::collections::BTreeMap::new();
    for table in [
        "documents",
        "world_events",
        "world_members",
        "world_invites",
        "assets",
        "explored_fog",
        "settings",
    ] {
        row_counts.insert(table.to_string(), 0);
    }
    let manifest = crate::data::world_bundle::BundleManifest {
        schema_version: crate::data::world_bundle::BUNDLE_SCHEMA_VERSION,
        world_id: world,
        world_name: "Refused".to_string(),
        world_seq: 0,
        world_created_at: 0,
        world_updated_at: 0,
        exported_at_unix_ms: 0,
        row_counts,
    };
    let mut builder = tar::Builder::new(Vec::new());
    let mut entries: Vec<(String, Vec<u8>)> = vec![(
        "manifest.json".to_string(),
        serde_json::to_vec(&manifest).unwrap(),
    )];
    entries.push((format!("assets/{}", Uuid::new_v4()), b"ASSET".to_vec()));
    if with_rows {
        for table in [
            "documents",
            "world_events",
            "world_members",
            "world_invites",
            "assets",
            "explored_fog",
            "settings",
        ] {
            entries.push((format!("rows/{table}.jsonl"), Vec::new()));
        }
    }
    for (path, bytes) in entries {
        let mut header = tar::Header::new_gnu();
        header.set_size(bytes.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, path, bytes.as_slice())
            .unwrap();
    }
    builder.into_inner().unwrap()
}

/// POSTs `bytes` to the import route as `admin`.
async fn post_import(admin: &axum_test::TestServer, bytes: Vec<u8>) -> axum_test::TestResponse {
    admin
        .post("/api/worlds/import")
        .multipart(axum_test::multipart::MultipartForm::new().add_part(
            "file",
            axum_test::multipart::Part::bytes(bytes).file_name("world.tar"),
        ))
        .await
}

/// A real PNG's bytes, written by the encoder an ordinary tool uses.
fn real_png() -> Vec<u8> {
    let image = image::RgbaImage::from_pixel(4, 4, image::Rgba([10, 20, 30, 255]));
    let mut out = Vec::new();
    image
        .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png)
        .unwrap();
    out
}

/// A real PCM16 mono 8 kHz WAV, 0.2 s of silence.
fn real_wav() -> Vec<u8> {
    let data_len = 3_200u32;
    let mut wav = Vec::new();
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_len).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&8_000u32.to_le_bytes());
    wav.extend_from_slice(&16_000u32.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_len.to_le_bytes());
    wav.extend(std::iter::repeat_n(0u8, data_len as usize));
    wav
}

/// Uploads `bytes` to `world` as `name` and returns the new asset's id.
async fn upload_asset(
    admin: &axum_test::TestServer,
    world: Uuid,
    name: &str,
    mime: &str,
    bytes: Vec<u8>,
) -> Uuid {
    let res = admin
        .post(&format!("/api/worlds/{world}/assets"))
        .multipart(
            axum_test::multipart::MultipartForm::new().add_part(
                "file",
                axum_test::multipart::Part::bytes(bytes)
                    .file_name(name)
                    .mime_type(mime),
            ),
        )
        .await;
    res.assert_status_success();
    let body: serde_json::Value = res.json();
    body["id"].as_str().unwrap().parse().unwrap()
}

/// A copy of the tar `bundle` whose entry `path` holds `bytes` instead.
fn replace_tar_entry(bundle: &[u8], path: &str, bytes: &[u8]) -> Vec<u8> {
    let mut archive = tar::Archive::new(bundle);
    let mut builder = tar::Builder::new(Vec::new());
    for entry in archive.entries().unwrap() {
        let mut entry = entry.unwrap();
        let name = entry.path().unwrap().to_string_lossy().into_owned();
        let mut data = Vec::new();
        std::io::Read::read_to_end(&mut entry, &mut data).unwrap();
        if name == path {
            data = bytes.to_vec();
        }
        let mut header = tar::Header::new_gnu();
        header.set_size(data.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, &name, data.as_slice())
            .unwrap();
    }
    builder.into_inner().unwrap()
}

/// A world holding one real picture and one real sound, exported, deleted and re-imported: both
/// files pass the upload check, so nothing is left out and both assets come back.
#[tokio::test]
async fn importing_an_untouched_bundle_leaves_nothing_out() {
    let (state, _tmp) = file_backed_state().await;
    let admin_id = seed_admin(&state, "root").await;
    let world = state
        .repo
        .create_world_owned("Bundle", admin_id, 0)
        .await
        .unwrap()
        .id;
    let admin = login_server(&state, "root").await;
    let picture = upload_asset(&admin, world, "map.png", "image/png", real_png()).await;
    let sound = upload_asset(&admin, world, "tavern.wav", "audio/wav", real_wav()).await;
    let bundle = admin
        .post(&format!("/api/worlds/{world}/export"))
        .await
        .into_bytes();
    admin
        .delete(&format!("/api/worlds/{world}"))
        .await
        .assert_status_success();

    let res = post_import(&admin, bundle.to_vec()).await;
    res.assert_status_ok();
    let summary: crate::data::world_bundle::ImportSummary = res.json();

    assert!(summary.left_out.is_empty(), "{:?}", summary.left_out);
    assert!(state.repo.get_asset(picture).await.unwrap().is_some());
    assert!(state.repo.get_asset(sound).await.unwrap().is_some());
}

/// A bundle whose sound file has been replaced by bytes that are no sound still imports: the
/// summary names the sound and says why, the sound is not stored, and the picture beside it is.
#[tokio::test]
async fn importing_a_bundle_with_a_damaged_file_leaves_that_file_out_and_reports_it() {
    let (state, _tmp) = file_backed_state().await;
    let admin_id = seed_admin(&state, "root").await;
    let world = state
        .repo
        .create_world_owned("Bundle", admin_id, 0)
        .await
        .unwrap()
        .id;
    let admin = login_server(&state, "root").await;
    let picture = upload_asset(&admin, world, "map.png", "image/png", real_png()).await;
    let sound = upload_asset(&admin, world, "tavern.wav", "audio/wav", real_wav()).await;
    let bundle = admin
        .post(&format!("/api/worlds/{world}/export"))
        .await
        .into_bytes();
    let damaged = replace_tar_entry(
        &bundle,
        &format!("assets/{sound}"),
        b"RIFF not really a sound",
    );
    admin
        .delete(&format!("/api/worlds/{world}"))
        .await
        .assert_status_success();

    let res = post_import(&admin, damaged).await;
    res.assert_status_ok();
    let summary: crate::data::world_bundle::ImportSummary = res.json();

    assert_eq!(summary.left_out.len(), 1, "{:?}", summary.left_out);
    assert_eq!(summary.left_out[0].name, "tavern.wav");
    assert!(!summary.left_out[0].reason.is_empty());
    assert!(state.repo.get_asset(sound).await.unwrap().is_none());
    assert!(state.repo.get_asset(picture).await.unwrap().is_some());
}

/// A bundle refused because its world exists leaves none of its staged assets and not the folder
/// this import made. Fails if `import_world` returns an error without trashing the staged files
/// and that folder, or if `created_asset_dir` is not carried into the import data.
#[tokio::test]
async fn import_onto_an_existing_world_leaves_no_staged_asset_behind() {
    let (state, tmp) = file_backed_state().await;
    let admin_id = seed_admin(&state, "root").await;
    let world = state
        .repo
        .create_world_owned("Existing", admin_id, 0)
        .await
        .unwrap()
        .id;
    let admin = login_server(&state, "root").await;

    let res = post_import(&admin, bundle_with_one_asset(world, true)).await;
    res.assert_status(StatusCode::CONFLICT);

    let world_dir = tmp.path().join("assets").join(world.to_string());
    assert!(
        !world_dir.exists(),
        "neither a staged file nor the folder this import made stays behind"
    );
}

/// A bundle refused while being read leaves no staged asset and no folder for a world that does
/// not exist. Fails if `read_bundle` returns after its entry loop without trashing the staged
/// files and the folder it created.
#[tokio::test]
async fn import_refused_while_reading_leaves_no_asset_folder_behind() {
    let (state, tmp) = file_backed_state().await;
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;
    let world = Uuid::new_v4();

    let res = post_import(&admin, bundle_with_one_asset(world, false)).await;
    res.assert_status(StatusCode::BAD_REQUEST);

    assert!(!tmp.path().join("assets").join(world.to_string()).exists());
}

/// A file that is not a tar archive is the uploader's mistake: a 400 that says so, not a 500.
#[tokio::test]
async fn import_of_a_file_that_is_not_an_archive_is_a_plain_bad_request() {
    let server = server_with_user("admin-junk", "pw-admin-junk", ServerRole::Admin).await;
    server
        .post("/api/login")
        .json(&serde_json::json!({"username": "admin-junk", "password": "pw-admin-junk"}))
        .await
        .assert_status_success();

    let res = post_import(&server, b"junk bytes, not a tar".repeat(100)).await;
    res.assert_status(StatusCode::BAD_REQUEST);
    assert!(
        res.text().contains("not a world archive"),
        "body: {}",
        res.text()
    );
}

/// A world file cut short after its first entry is the uploader's mistake: a 400 that says the
/// file is damaged, not a 500.
#[tokio::test]
async fn import_of_a_cut_short_archive_is_a_plain_bad_request() {
    let server = server_with_user("admin-cut", "pw-admin-cut", ServerRole::Admin).await;
    server
        .post("/api/login")
        .json(&serde_json::json!({"username": "admin-cut", "password": "pw-admin-cut"}))
        .await
        .assert_status_success();

    // The manifest entry takes 1024 bytes (header and padded body); the cut lands inside the
    // asset entry's body.
    let mut bytes = bundle_with_one_asset(Uuid::new_v4(), true);
    bytes.truncate(1024 + 512 + 2);
    let res = post_import(&server, bytes).await;
    res.assert_status(StatusCode::BAD_REQUEST);
    assert!(
        res.text().contains("damaged or cut short"),
        "body: {}",
        res.text()
    );
}

/// A browser that goes away while an import is waiting does not cancel it. The write barrier is
/// held so the import is still waiting when the request is dropped (what hyper does when the
/// connection closes); once the barrier is released the world must exist. Fails if the import
/// runs inside the request's own future.
#[tokio::test]
async fn timed_import_finishes_when_the_browser_goes_away() {
    use crate::data::repository::Repository;
    let local = tokio::task::LocalSet::new();
    local
        .run_until(async {
            let state = initialized_state().await;
            let admin = seed_admin(&state, "gone-import-admin").await;
            let world_id = state
                .repo
                .create_world_owned("GoneImport", admin, 0)
                .await
                .unwrap()
                .id;
            let admin_server = login_server(&state, "gone-import-admin").await;
            let export_resp = admin_server
                .post(&format!("/api/worlds/{world_id}/export"))
                .await;
            export_resp.assert_status_ok();
            let bundle_bytes = export_resp.into_bytes();
            admin_server
                .delete(&format!("/api/worlds/{world_id}"))
                .await
                .assert_status_success();

            let quiesce = state.write_barrier.write().await;
            let attempt = tokio::task::spawn_local(async move {
                post_import(&admin_server, bundle_bytes.to_vec()).await;
            });
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            assert!(!attempt.is_finished(), "the held barrier stalls the import");
            attempt.abort();
            let _ = attempt.await;
            drop(quiesce);

            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
            while state.repo.get_world(world_id).await.unwrap().is_none() {
                assert!(
                    std::time::Instant::now() < deadline,
                    "the world was never imported after the browser went away"
                );
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
        })
        .await;
}

/// A document write whose browser goes away after the save still reaches the room: the save is
/// committed, then the room's scene is updated and the event is broadcast. A read guard on the
/// room's scene holds that update back, so the request is dropped between the save and the
/// broadcast. Fails if the write runs inside the request's own future: the event is then never
/// broadcast.
#[tokio::test]
async fn timed_a_document_write_whose_browser_goes_away_is_still_shown_to_the_room() {
    use crate::ws::room::RoomEvent;
    let local = tokio::task::LocalSet::new();
    local
        .run_until(async {
            let state = initialized_state().await;
            seed_admin(&state, "gone-doc-admin").await;
            let admin = login_server(&state, "gone-doc-admin").await;
            let world: serde_json::Value = admin
                .post("/api/worlds")
                .json(&serde_json::json!({ "name": "GoneDoc" }))
                .await
                .json();
            let world_id = world["id"].as_str().unwrap().to_string();
            let room = state
                .ws
                .rooms
                .get_or_create(&*state.repo, world_id.parse().unwrap())
                .await
                .unwrap()
                .unwrap();
            let (mut seen_by_other_client, _) = room.subscribe();

            let doc_id = crate::test_ids::test_uuid(9100);
            let doc = doc_json(
                doc_id,
                &world_id,
                serde_json::json!({ "hp": 1 }),
                gm_only_perms(),
            );
            let path = format!("/api/worlds/{world_id}/documents");
            let holding_back = room.scene().read().await;
            let attempt = tokio::task::spawn_local(async move {
                admin.post(&path).json(&doc).await;
            });
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            assert!(
                !attempt.is_finished(),
                "the held scene guard stalls the broadcast"
            );
            attempt.abort();
            let _ = attempt.await;
            drop(holding_back);

            let event = tokio::time::timeout(
                std::time::Duration::from_secs(10),
                seen_by_other_client.recv(),
            )
            .await
            .expect("the saved document was never shown to the room")
            .unwrap();
            let RoomEvent::Event(stored) = event else {
                panic!("expected a document event");
            };
            assert!(stored.command.ops.iter().any(|op| match op {
                crate::data::command::Operation::Create { doc } => doc.id == doc_id,
                _ => false,
            }));
        })
        .await;
}

/// Sends `request` over a new connection with `Connection: close` and returns the whole answer.
async fn raw_request(addr: std::net::SocketAddr, request: &str) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut conn = tokio::net::TcpStream::connect(addr).await.unwrap();
    conn.write_all(request.as_bytes()).await.unwrap();
    let mut answer = String::new();
    conn.read_to_string(&mut answer).await.unwrap();
    answer
}

/// A chunk whose body stops arriving half way leaves its upload session usable: the same chunk
/// sent again is accepted. Runs over a real connection to the whole router.
#[tokio::test]
async fn timed_a_chunk_cut_half_way_leaves_the_upload_session_usable() {
    use tokio::io::AsyncWriteExt;
    let (state, _tmp) = file_backed_state().await;
    let gm = seed_admin(&state, "cut-chunk-admin").await;
    let world = state
        .repo
        .create_world_owned("CutChunk", gm, 0)
        .await
        .unwrap()
        .id;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = router(state.clone()).await;
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let login_body = r#"{"username":"cut-chunk-admin","password":"pw"}"#;
    let login = raw_request(
        addr,
        &format!(
            "POST /api/login HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{login_body}",
            login_body.len()
        ),
    )
    .await;
    let cookie = login
        .lines()
        .find(|l| l.to_ascii_lowercase().starts_with("set-cookie:"))
        .and_then(|l| l.split_once(':'))
        .and_then(|(_, v)| v.trim().split(';').next())
        .unwrap()
        .to_string();

    let create_body =
        r#"{"name":"cut.bin","content_type":"application/octet-stream","byte_size":10}"#;
    let created = raw_request(
        addr,
        &format!(
            "POST /api/worlds/{world}/assets/uploads HTTP/1.1\r\nHost: x\r\nConnection: close\r\nCookie: {cookie}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{create_body}",
            create_body.len()
        ),
    )
    .await;
    let answer: serde_json::Value =
        serde_json::from_str(created.split("\r\n\r\n").nth(1).unwrap().trim()).unwrap();
    let upload_id = answer["upload_id"].as_str().unwrap().to_string();

    // The body promises 10 bytes and delivers 4 before the connection closes.
    let mut conn = tokio::net::TcpStream::connect(addr).await.unwrap();
    conn.write_all(
        format!("PUT /api/assets/uploads/{upload_id}/0 HTTP/1.1\r\nHost: x\r\nCookie: {cookie}\r\nContent-Length: 10\r\n\r\n0123")
            .as_bytes(),
    )
    .await
    .unwrap();
    drop(conn);
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;

    let retry = raw_request(
        addr,
        &format!(
            "PUT /api/assets/uploads/{upload_id}/0 HTTP/1.1\r\nHost: x\r\nConnection: close\r\nCookie: {cookie}\r\nContent-Length: 10\r\n\r\n0123456789"
        ),
    )
    .await;
    assert!(retry.starts_with("HTTP/1.1 204"), "retry answer: {retry}");
}

/// Logs in over a raw connection and returns the `name=value` session cookie.
async fn raw_login_cookie(addr: std::net::SocketAddr, username: &str) -> String {
    let login_body = format!(r#"{{"username":"{username}","password":"pw"}}"#);
    let login = raw_request(
        addr,
        &format!(
            "POST /api/login HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{login_body}",
            login_body.len()
        ),
    )
    .await;
    login
        .lines()
        .find(|l| l.to_ascii_lowercase().starts_with("set-cookie:"))
        .and_then(|l| l.split_once(':'))
        .and_then(|(_, v)| v.trim().split(';').next())
        .unwrap()
        .to_string()
}

/// A multipart body with one `file` part, as bytes. `closed` ends the form; otherwise the body
/// stops right after the part's closing boundary line.
fn file_form(filename: &str, content: &[u8], closed: bool) -> Vec<u8> {
    let mut body = format!(
        "--B\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(content);
    body.extend_from_slice(if closed {
        b"\r\n--B--\r\n"
    } else {
        b"\r\n--B\r\n"
    });
    body
}

/// An operation that fails after its browser went away logs a reason an operator can read, even
/// when the browser asked for a compressed answer. Fails if the detaching layer sits outside the
/// compression layer: the logged reason is then compressed bytes.
#[tokio::test]
async fn timed_a_failure_after_the_browser_left_is_logged_readable() {
    use tokio::io::AsyncWriteExt;
    let sink = crate::backup::tests::LogSink::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(sink.clone())
        .with_ansi(false)
        .finish();
    let _guard = tracing::subscriber::set_default(subscriber);
    let (state, _tmp) = file_backed_state().await;
    let admin = seed_admin(&state, "gone-log-admin").await;
    let world = state
        .repo
        .create_world_owned("GoneLog", admin, 0)
        .await
        .unwrap()
        .id;
    // The world still exists, so importing its own export is refused after the barrier opens.
    let exported = login_server(&state, "gone-log-admin")
        .await
        .post(&format!("/api/worlds/{world}/export"))
        .await
        .into_bytes();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = router(state.clone()).await;
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let cookie = raw_login_cookie(addr, "gone-log-admin").await;

    let body = file_form("world.tar", &exported, true);
    let quiesce = state.write_barrier.write().await;
    let mut conn = tokio::net::TcpStream::connect(addr).await.unwrap();
    conn.write_all(
        format!(
            "POST /api/worlds/import HTTP/1.1\r\nHost: x\r\nCookie: {cookie}\r\nAccept-Encoding: gzip\r\nContent-Type: multipart/form-data; boundary=B\r\nContent-Length: {}\r\n\r\n",
            body.len()
        )
        .as_bytes(),
    )
    .await
    .unwrap();
    conn.write_all(&body).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    drop(conn);
    drop(quiesce);

    for _ in 0..100 {
        let log = String::from_utf8_lossy(&sink.0.lock().unwrap()).into_owned();
        if log.contains("a request failed after its client went away") {
            assert!(log.contains("already exists"), "log was: {log}");
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("the failure was never logged");
}

/// An upload whose body breaks off after the file part is refused, stores no asset and leaves no
/// staged file behind. A complete upload of the same kind is stored first, so a server that
/// refuses every upload cannot pass. Fails if the staged file is not discarded.
#[tokio::test]
async fn an_upload_cut_after_its_file_part_stores_nothing() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    const SVG: &[u8] = br#"<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>"#;
    let (state, _tmp) = file_backed_state().await;
    let gm = seed_admin(&state, "cut-form-admin").await;
    let world = state
        .repo
        .create_world_owned("CutForm", gm, 0)
        .await
        .unwrap()
        .id;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = router(state.clone()).await;
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let cookie = raw_login_cookie(addr, "cut-form-admin").await;
    let head = |length: usize| {
        format!(
            "POST /api/worlds/{world}/assets HTTP/1.1\r\nHost: x\r\nConnection: close\r\nCookie: {cookie}\r\nContent-Type: multipart/form-data; boundary=B\r\nContent-Length: {length}\r\n\r\n"
        )
    };

    // A complete form is stored.
    let whole = file_form("whole.svg", SVG, true);
    let request = format!("{}{}", head(whole.len()), String::from_utf8(whole).unwrap());
    let answer = raw_request(addr, &request).await;
    assert!(answer.starts_with("HTTP/1.1 200"), "answer: {answer}");
    assert!(state
        .repo
        .asset_id_by_name(world, "whole.svg")
        .await
        .unwrap()
        .is_some());

    // The form promises more bytes than arrive: the client stops sending after the file part but
    // keeps listening for the answer.
    let cut = file_form("cut.svg", SVG, false);
    let mut conn = tokio::net::TcpStream::connect(addr).await.unwrap();
    conn.write_all(head(cut.len() + 200).as_bytes())
        .await
        .unwrap();
    conn.write_all(&cut).await.unwrap();
    conn.shutdown().await.unwrap();
    let mut answer = String::new();
    conn.read_to_string(&mut answer).await.unwrap();
    assert!(answer.starts_with("HTTP/1.1 400"), "answer: {answer}");

    assert!(state
        .repo
        .asset_id_by_name(world, "cut.svg")
        .await
        .unwrap()
        .is_none());
    let staged: Vec<_> = std::fs::read_dir(state.config.assets_path().join(world.to_string()))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.ends_with(".tmp"))
        .collect();
    assert!(staged.is_empty(), "staged files left: {staged:?}");
}

/// Regression coverage for `export_world` actually acquiring
/// `state.write_barrier`'s read side (not just holding SOME lock — a
/// future edit that accidentally dropped the guard early would compile
/// and pass every other test here). Mirrors
/// `timed_write_barrier_blocks_asset_writes_while_backup_holds_it`'s
/// external-write-side-held pattern, but through the real HTTP handler.
///
/// `axum_test::TestServer`'s request future is not `Send` (it holds a
/// `dyn Future` internally), so this runs under a `LocalSet` and
/// `spawn_local` rather than plain `tokio::spawn` — `tokio::test`'s
/// default current-thread runtime still supports a `LocalSet` driven
/// from the test's own top-level future.
#[tokio::test]
async fn timed_export_world_blocks_while_write_barrier_held() {
    let local = tokio::task::LocalSet::new();
    local
        .run_until(async {
            let state = initialized_state().await;
            let admin = seed_admin(&state, "wb-export-admin").await;
            let world_id = state
                .repo
                .create_world_owned("WriteBarrierExport", admin, 0)
                .await
                .unwrap()
                .id;
            let admin_server = login_server(&state, "wb-export-admin").await;

            // Simulates a concurrent `POST /api/admin/backup` snapshot.
            let quiesce = state.write_barrier.write().await;
            let attempt = tokio::task::spawn_local(async move {
                admin_server
                    .post(&format!("/api/worlds/{world_id}/export"))
                    .await
                    .assert_status_ok();
            });
            // Give the request time to clear session lookup + admin
            // authz and reach `export_world`'s own
            // `write_barrier.clone().read_owned()`.
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            assert!(
                !attempt.is_finished(),
                "export_world must block on write_barrier's read side while a write is held"
            );

            drop(quiesce);
            tokio::time::timeout(std::time::Duration::from_secs(5), attempt)
                .await
                .expect("export_world did not complete after the write_barrier released")
                .unwrap();
        })
        .await;
}

/// Same write-barrier coverage as `timed_export_world_blocks_while_write_barrier_held`,
/// for `import_world`. Same `LocalSet`/`spawn_local` reasoning applies.
#[tokio::test]
async fn timed_import_world_blocks_while_write_barrier_held() {
    let local = tokio::task::LocalSet::new();
    local
        .run_until(async {
            let state = initialized_state().await;
            let admin = seed_admin(&state, "wb-import-admin").await;
            let world_id = state
                .repo
                .create_world_owned("WriteBarrierImport", admin, 0)
                .await
                .unwrap()
                .id;
            let admin_server = login_server(&state, "wb-import-admin").await;

            let export_resp = admin_server
                .post(&format!("/api/worlds/{world_id}/export"))
                .await;
            export_resp.assert_status_ok();
            let bundle_bytes = export_resp.into_bytes();
            admin_server
                .delete(&format!("/api/worlds/{world_id}"))
                .await
                .assert_status_success();

            let quiesce = state.write_barrier.write().await;
            let attempt = tokio::task::spawn_local(async move {
                admin_server
                    .post("/api/worlds/import")
                    .multipart(
                        axum_test::multipart::MultipartForm::new().add_part(
                            "file",
                            axum_test::multipart::Part::bytes(bundle_bytes.to_vec())
                                .file_name("world.tar"),
                        ),
                    )
                    .await
                    .assert_status_ok();
            });
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            assert!(
                !attempt.is_finished(),
                "import_world must block on write_barrier's read side while a write is held"
            );

            drop(quiesce);
            tokio::time::timeout(std::time::Duration::from_secs(5), attempt)
                .await
                .expect("import_world did not complete after the write_barrier released")
                .unwrap();
        })
        .await;
}

/// The per-file checks of an import run before the write barrier's read side is taken, so a backup
/// waiting for the write side does not hold other asset operations back for their length. With the
/// write side held, the import still checks the bundle: the damaged sound is left out and its files
/// reach the trash. Fails if the barrier is taken before the checks.
#[tokio::test]
async fn timed_import_world_checks_its_files_while_write_barrier_held() {
    let local = tokio::task::LocalSet::new();
    local
        .run_until(async {
            let (mut state, tmp) = file_backed_state().await;
            state.trash = Arc::new(crate::trash::Trash::new(
                tmp.path().join("trash"),
                crate::trash::TrashRetention::default(),
            ));
            let admin_id = seed_admin(&state, "wb-vet-admin").await;
            let world = state
                .repo
                .create_world_owned("WriteBarrierVet", admin_id, 0)
                .await
                .unwrap()
                .id;
            let admin = login_server(&state, "wb-vet-admin").await;
            let sound = upload_asset(&admin, world, "tavern.wav", "audio/wav", real_wav()).await;
            let bundle = admin
                .post(&format!("/api/worlds/{world}/export"))
                .await
                .into_bytes();
            let damaged = replace_tar_entry(
                &bundle,
                &format!("assets/{sound}"),
                b"RIFF not really a sound",
            );
            admin
                .delete(&format!("/api/worlds/{world}"))
                .await
                .assert_status_success();
            let trashed_before = state.trash.list().unwrap().len();

            let quiesce = state.write_barrier.write().await;
            let attempt = tokio::task::spawn_local(async move {
                let res = post_import(&admin, damaged).await;
                res.assert_status_ok();
                let summary: crate::data::world_bundle::ImportSummary = res.json();
                assert_eq!(summary.left_out.len(), 1, "{:?}", summary.left_out);
            });
            let mut checked = false;
            for _ in 0..100 {
                if state.trash.list().unwrap().len() > trashed_before {
                    checked = true;
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
            assert!(
                checked,
                "the import did not check its files while the write barrier was held"
            );
            assert!(
                !attempt.is_finished(),
                "the import must still wait to commit"
            );

            drop(quiesce);
            tokio::time::timeout(std::time::Duration::from_secs(10), attempt)
                .await
                .expect("import_world did not complete after the write_barrier released")
                .unwrap();
        })
        .await;
}

#[tokio::test]
async fn debug_rooms_requires_admin() {
    let server = server_with_user("u", "pw", ServerRole::User).await;
    server
        .post("/api/login")
        .json(&serde_json::json!({"username":"u","password":"pw"}))
        .await;
    server
        .get("/api/debug/rooms")
        .await
        .assert_status(axum::http::StatusCode::FORBIDDEN);
}

// --- World/document CRUD + permission HTTP surface ---

use axum::http::StatusCode;
use uuid::Uuid;

/// A TestServer over `state` with a logged-in session for `username`
/// (password "pw"). Multiple servers share the same Arc-backed state, so
/// they act as different users against one repository.
async fn login_server(state: &AppState, username: &str) -> axum_test::TestServer {
    let server = axum_test::TestServer::builder()
        .save_cookies()
        .build(router(state.clone()).await)
        .unwrap();
    server
        .post("/api/login")
        .json(&serde_json::json!({ "username": username, "password": "pw" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    server
}

async fn seed_user(state: &AppState, username: &str) -> Uuid {
    let hash = hash_password("pw").unwrap();
    state
        .repo
        .create_user(username, Some(&hash), ServerRole::User, 0)
        .await
        .unwrap()
}

#[tokio::test]
async fn create_world_seeds_every_config_singleton() {
    use crate::data::repository::Repository;
    let state = initialized_state().await;
    seed_user(&state, "gm").await;
    let gm = login_server(&state, "gm").await;
    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world_id: Uuid = world["id"].as_str().unwrap().parse().unwrap();
    // Every config singleton exists without any client dispatch.
    let types: Vec<&str> = crate::data::world_seed::CONFIG_SINGLETON_DOC_TYPES.to_vec();
    let docs = state
        .repo
        .query_documents_by_types(world_id, &types)
        .await
        .unwrap();
    assert_eq!(docs.len(), types.len(), "all ten config singletons exist");
    for ty in types {
        assert!(
            docs.iter().any(|d| d.doc_type == ty),
            "missing config singleton {ty}"
        );
    }
}

async fn seed_admin(state: &AppState, username: &str) -> Uuid {
    let hash = hash_password("pw").unwrap();
    state
        .repo
        .create_user(username, Some(&hash), ServerRole::Admin, 0)
        .await
        .unwrap()
}

/// An unauthenticated TestServer over `state` (no login performed).
async fn anon_server(state: &AppState) -> axum_test::TestServer {
    axum_test::TestServer::builder()
        .save_cookies()
        .build(router(state.clone()).await)
        .unwrap()
}

#[tokio::test]
async fn user_delete_authz_and_guards() {
    let state = initialized_state().await;
    let admin_id = seed_admin(&state, "root").await;
    let u = seed_user(&state, "u").await;
    let peon = seed_user(&state, "peon").await;

    // Non-admin caller → 403 (server tier, not world role).
    let us = login_server(&state, "u").await;
    us.delete(&format!("/api/users/{peon}"))
        .await
        .assert_status(StatusCode::FORBIDDEN);

    let root = login_server(&state, "root").await;
    // Admin deletes an ordinary user → 204; row gone.
    root.delete(&format!("/api/users/{u}"))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    assert!(state.repo.user_by_id(u).await.unwrap().is_none());
    // Admin deletes THEMSELVES → 409 with a client-actionable message.
    let res = root.delete(&format!("/api/users/{admin_id}")).await;
    res.assert_status(StatusCode::CONFLICT);
    res.assert_json(&serde_json::json!({ "error": "cannot delete your own account" }));
    // Admin, unknown id → 404.
    root.delete(&format!("/api/users/{}", Uuid::new_v4()))
        .await
        .assert_status(StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn user_password_reset_by_admin_succeeds_and_old_password_stops_working() {
    let state = initialized_state().await;
    seed_admin(&state, "root").await;
    let target = seed_user(&state, "target").await;

    // The old password logs in fine before the reset.
    let target_before = login_server(&state, "target").await;
    target_before
        .post("/api/logout")
        .await
        .assert_status(StatusCode::NO_CONTENT);

    let root = login_server(&state, "root").await;
    root.post(&format!("/api/users/{target}/password"))
        .json(&serde_json::json!({ "password": "a-new-password" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    // The old password no longer authenticates.
    let anon = anon_server(&state).await;
    anon.post("/api/login")
        .json(&serde_json::json!({ "username": "target", "password": "pw" }))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    // The new password does.
    anon.post("/api/login")
        .json(&serde_json::json!({ "username": "target", "password": "a-new-password" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn user_password_reset_by_non_admin_gets_the_same_rejection_as_create_user() {
    let state = initialized_state().await;
    seed_user(&state, "not-admin").await;
    let target = seed_user(&state, "target").await;
    let not_admin = login_server(&state, "not-admin").await;

    let reset = not_admin
        .post(&format!("/api/users/{target}/password"))
        .json(&serde_json::json!({ "password": "a-new-password" }))
        .await;
    let create = not_admin
        .post("/api/users")
        .json(&serde_json::json!({ "username": "new-user", "password": "a-new-password" }))
        .await;
    reset.assert_status(StatusCode::FORBIDDEN);
    create.assert_status(StatusCode::FORBIDDEN);
    assert_eq!(reset.text(), create.text(), "same rejection as create_user");
}

#[tokio::test]
async fn user_password_reset_unknown_id_is_not_found() {
    let state = initialized_state().await;
    seed_admin(&state, "root").await;
    let root = login_server(&state, "root").await;
    root.post(&format!("/api/users/{}/password", Uuid::new_v4()))
        .json(&serde_json::json!({ "password": "a-new-password" }))
        .await
        .assert_status(StatusCode::NOT_FOUND);
}

/// An admin resetting their OWN password is not exempted from the same live-eviction rule
/// `set_user_password` applies to any other target: their own session dies in the same
/// transaction as the hash update, so the very server instance that just performed the reset
/// is authenticated no longer. Pins the intent `reset_user_password`'s own doc states.
#[tokio::test]
async fn user_password_reset_by_admin_on_their_own_account_evicts_their_own_session() {
    let state = initialized_state().await;
    let root_id = seed_admin(&state, "root").await;
    let root = login_server(&state, "root").await;

    // Sanity: the admin's own session authenticates an admin-only route before the reset.
    root.get("/api/users").await.assert_status(StatusCode::OK);

    root.post(&format!("/api/users/{root_id}/password"))
        .json(&serde_json::json!({ "password": "a-new-password" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    // The same server instance's cookie is now for a purged session.
    root.get("/api/users")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn change_own_password_succeeds_revokes_the_session_and_swaps_the_credential() {
    let state = initialized_state().await;
    seed_user(&state, "self-user").await;
    let me = login_server(&state, "self-user").await;
    me.get("/api/me").await.assert_status(StatusCode::OK);

    me.post("/api/account/password")
        .json(&serde_json::json!({ "current_password": "pw", "new_password": "a-new-password" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    // Every session for the account is revoked, the caller's own included.
    me.get("/api/me")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    let anon = anon_server(&state).await;
    anon.post("/api/login")
        .json(&serde_json::json!({ "username": "self-user", "password": "pw" }))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    anon.post("/api/login")
        .json(&serde_json::json!({ "username": "self-user", "password": "a-new-password" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
}

/// Skipping the current-password check would turn a stolen session into an account takeover:
/// the wrong current password must be refused and the stored hash must stay as it was.
#[tokio::test]
async fn change_own_password_with_the_wrong_current_password_is_401_and_changes_nothing() {
    let state = initialized_state().await;
    let id = seed_user(&state, "self-user").await;
    let me = login_server(&state, "self-user").await;
    let hash_before = state
        .repo
        .user_by_id(id)
        .await
        .unwrap()
        .unwrap()
        .password_hash;

    me.post("/api/account/password")
        .json(
            &serde_json::json!({ "current_password": "not-it", "new_password": "a-new-password" }),
        )
        .await
        .assert_status(StatusCode::UNAUTHORIZED);

    let hash_after = state
        .repo
        .user_by_id(id)
        .await
        .unwrap()
        .unwrap()
        .password_hash;
    assert_eq!(hash_before, hash_after, "a refused change writes nothing");
    // The session survives a refused change.
    me.get("/api/me").await.assert_status(StatusCode::OK);
}

#[tokio::test]
async fn change_own_password_rejects_a_policy_failure_with_422_and_changes_nothing() {
    let state = initialized_state().await;
    seed_user(&state, "self-user").await;
    let me = login_server(&state, "self-user").await;

    me.post("/api/account/password")
        .json(&serde_json::json!({ "current_password": "pw", "new_password": "short" }))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    let anon = anon_server(&state).await;
    anon.post("/api/login")
        .json(&serde_json::json!({ "username": "self-user", "password": "pw" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn change_own_password_requires_authentication() {
    let state = initialized_state().await;
    anon_server(&state)
        .await
        .post("/api/account/password")
        .json(&serde_json::json!({ "current_password": "pw", "new_password": "a-new-password" }))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
}

/// One Argon2 verify per change, on the same constant-cost path `login` uses; a refused
/// change must not skip it and a policy failure is decided after it.
#[tokio::test]
async fn change_own_password_spends_exactly_one_verify_per_call() {
    use crate::auth::password::verify_count;
    let state = initialized_state().await;
    seed_user(&state, "self-user").await;
    let me = login_server(&state, "self-user").await;

    let before = verify_count();
    me.post("/api/account/password")
        .json(
            &serde_json::json!({ "current_password": "not-it", "new_password": "a-new-password" }),
        )
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(verify_count() - before, 1, "wrong current password");

    let before = verify_count();
    me.post("/api/account/password")
        .json(&serde_json::json!({ "current_password": "pw", "new_password": "short" }))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(verify_count() - before, 1, "policy failure");
}

/// Fails if the route drops its `AuthThrottle` check: the wrong-password guesses would never
/// reach 429.
#[tokio::test]
async fn change_own_password_wrong_guesses_exhaust_the_budget_into_429() {
    use crate::http::throttle::PASSWORD_CHANGE_PER_MIN_PER_ACCOUNT;
    let state = initialized_state().await;
    let id = seed_user(&state, "self-user").await;
    let me = login_server(&state, "self-user").await;
    let body =
        serde_json::json!({ "current_password": "not-it", "new_password": "a-new-password" });
    for _ in 0..PASSWORD_CHANGE_PER_MIN_PER_ACCOUNT {
        me.post("/api/account/password")
            .json(&body)
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
    }
    me.post("/api/account/password")
        .json(&body)
        .await
        .assert_status(StatusCode::TOO_MANY_REQUESTS);
    // Even the correct password is refused once the budget is spent, and nothing changes.
    me.post("/api/account/password")
        .json(&serde_json::json!({ "current_password": "pw", "new_password": "a-new-password" }))
        .await
        .assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert!(state.repo.user_by_id(id).await.unwrap().is_some());
    anon_server(&state)
        .await
        .post("/api/login")
        .json(&serde_json::json!({ "username": "self-user", "password": "pw" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
}

/// Fails if the throttle check moves after the verify: a 429 call would then spend Argon2 work.
#[tokio::test]
async fn change_own_password_429_runs_no_verify() {
    use crate::auth::password::verify_count;
    use crate::http::throttle::PASSWORD_CHANGE_PER_MIN_PER_ACCOUNT;
    let state = initialized_state().await;
    let id = seed_user(&state, "self-user").await;
    let me = login_server(&state, "self-user").await;
    let now = crate::auth::setup::now_millis();
    for _ in 0..PASSWORD_CHANGE_PER_MIN_PER_ACCOUNT {
        assert!(state.auth_throttle.check(
            &format!("password_change:u:{id}"),
            now,
            PASSWORD_CHANGE_PER_MIN_PER_ACCOUNT
        ));
    }

    let before = verify_count();
    me.post("/api/account/password")
        .json(&serde_json::json!({ "current_password": "pw", "new_password": "a-new-password" }))
        .await
        .assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        verify_count() - before,
        0,
        "a throttled call verifies nothing"
    );
}

/// Fails if the budget is too tight to use: the last in-budget call, correct password, succeeds.
#[tokio::test]
async fn change_own_password_succeeds_on_the_last_attempt_within_budget() {
    use crate::http::throttle::PASSWORD_CHANGE_PER_MIN_PER_ACCOUNT;
    let state = initialized_state().await;
    seed_user(&state, "self-user").await;
    let me = login_server(&state, "self-user").await;
    for _ in 0..PASSWORD_CHANGE_PER_MIN_PER_ACCOUNT - 1 {
        me.post("/api/account/password")
            .json(&serde_json::json!({ "current_password": "not-it", "new_password": "a-new-password" }))
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
    }
    me.post("/api/account/password")
        .json(&serde_json::json!({ "current_password": "pw", "new_password": "a-new-password" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn world_delete_authz_matrix() {
    use crate::data::document::WorldRole;
    use crate::data::repository::Repository;
    let state = initialized_state().await;
    let gm = seed_user(&state, "gm").await;
    let player = seed_user(&state, "player").await;
    let _stranger = seed_user(&state, "stranger").await;
    let _admin = seed_admin(&state, "root").await;
    let w1 = state.repo.create_world_owned("w1", gm, 0).await.unwrap().id;
    let w2 = state.repo.create_world_owned("w2", gm, 0).await.unwrap().id;
    state
        .repo
        .add_member(w1, player, WorldRole::Player)
        .await
        .unwrap();

    // Player member → 403; row survives.
    let ps = login_server(&state, "player").await;
    ps.delete(&format!("/api/worlds/{w1}"))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    // Non-member non-admin → 403; row survives.
    let ss = login_server(&state, "stranger").await;
    ss.delete(&format!("/api/worlds/{w1}"))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    assert!(state.repo.get_world(w1).await.unwrap().is_some());

    // GM of the world → 204; row gone.
    let gs = login_server(&state, "gm").await;
    gs.delete(&format!("/api/worlds/{w1}"))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    assert!(state.repo.get_world(w1).await.unwrap().is_none());

    // Server admin who is NOT a member → 204 on another world.
    let admin_srv = login_server(&state, "root").await;
    admin_srv
        .delete(&format!("/api/worlds/{w2}"))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    assert!(state.repo.get_world(w2).await.unwrap().is_none());

    // Admin, unknown world id → 404.
    admin_srv
        .delete(&format!("/api/worlds/{}", Uuid::new_v4()))
        .await
        .assert_status(StatusCode::NOT_FOUND);
}

// --- Account administration (`/api/users`) ---

/// Seats a world-GM, a plain player, and an anonymous caller against one
/// admin, so every authz assertion below shares one fixture.
struct UserRoutesFixture {
    state: AppState,
    admin: axum_test::TestServer,
    gm: axum_test::TestServer,
    player: axum_test::TestServer,
    anon: axum_test::TestServer,
    world_id: String,
}

async fn user_routes_fixture() -> UserRoutesFixture {
    let state = initialized_state().await;
    seed_admin(&state, "root-admin").await;
    seed_user(&state, "world-gm").await;
    let player_id = seed_user(&state, "plain-player").await;
    let admin = login_server(&state, "root-admin").await;
    let gm = login_server(&state, "world-gm").await;
    let player = login_server(&state, "plain-player").await;
    let anon = anon_server(&state).await;

    // `world-gm` is a GM of a real world — the point of the matrix is that
    // world-tier authority never satisfies the server-tier admin gate.
    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world_id = world["id"].as_str().unwrap().to_string();
    gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": player_id, "role": "player" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    UserRoutesFixture {
        state,
        admin,
        gm,
        player,
        anon,
        world_id,
    }
}

#[tokio::test]
async fn create_user_is_admin_only_and_never_returns_a_hash() {
    let f = user_routes_fixture().await;
    let body = serde_json::json!({ "username": "new-player", "password": "pw-new-player" });

    // A world GM, a plain player, and an anonymous caller are each rejected.
    f.gm.post("/api/users")
        .json(&body)
        .await
        .assert_status(StatusCode::FORBIDDEN);
    f.player
        .post("/api/users")
        .json(&body)
        .await
        .assert_status(StatusCode::FORBIDDEN);
    f.anon
        .post("/api/users")
        .json(&body)
        .await
        .assert_status(StatusCode::UNAUTHORIZED);

    // ...and none of them created anything.
    assert!(f
        .state
        .repo
        .user_by_username("new-player")
        .await
        .unwrap()
        .is_none());

    // The admin is allowed.
    let res = f.admin.post("/api/users").json(&body).await;
    res.assert_status_ok();
    let created: serde_json::Value = res.json();
    assert_eq!(created["username"], "new-player");
    assert_eq!(created["server_role"], "user");
    assert!(created["id"].is_string());

    // No credential material anywhere in the response.
    let text = res.text();
    assert!(
        !text.contains("password"),
        "response leaks a password field"
    );
    assert!(!text.contains("hash"), "response leaks a hash field");
    assert!(!text.contains("$argon2"), "response leaks a PHC hash");

    // The account is real: it can authenticate.
    anon_server(&f.state)
        .await
        .post("/api/login")
        .json(&serde_json::json!({
            "username": "new-player", "password": "pw-new-player"
        }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn list_users_is_admin_only() {
    let f = user_routes_fixture().await;

    f.gm.get("/api/users")
        .await
        .assert_status(StatusCode::FORBIDDEN);
    f.player
        .get("/api/users")
        .await
        .assert_status(StatusCode::FORBIDDEN);
    f.anon
        .get("/api/users")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);

    let res = f.admin.get("/api/users").await;
    res.assert_status_ok();
    let users: Vec<serde_json::Value> = res.json();
    let names: Vec<&str> = users
        .iter()
        .map(|u| u["username"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"root-admin"));
    assert!(names.contains(&"world-gm"));
    assert!(names.contains(&"plain-player"));
    // The listing projects only the non-secret columns.
    assert!(!res.text().contains("$argon2"), "listing leaks a PHC hash");
    for u in &users {
        assert!(u.get("password_hash").is_none());
    }
}

#[tokio::test]
async fn create_user_can_mint_an_admin_but_only_for_an_admin_caller() {
    let f = user_routes_fixture().await;
    let body = serde_json::json!({
        "username": "second-admin", "password": "pw-second-admin", "server_role": "admin"
    });

    // A GM cannot mint an admin (rejected at the extractor, before the body).
    f.gm.post("/api/users")
        .json(&body)
        .await
        .assert_status(StatusCode::FORBIDDEN);

    let created: serde_json::Value = f.admin.post("/api/users").json(&body).await.json();
    assert_eq!(created["server_role"], "admin");
    assert_eq!(
        f.state
            .repo
            .user_by_username("second-admin")
            .await
            .unwrap()
            .unwrap()
            .server_role,
        ServerRole::Admin
    );
}

#[tokio::test]
async fn create_user_rejects_duplicate_usernames_case_insensitively() {
    let f = user_routes_fixture().await;
    f.admin
        .post("/api/users")
        .json(&serde_json::json!({ "username": "dup-user", "password": "pw-dup-user" }))
        .await
        .assert_status_ok();

    // Exact duplicate, and a case variant that would otherwise be able to
    // impersonate the first account in a roster — both a clean 409, never a
    // 500 from the unique constraint.
    for name in ["dup-user", "DUP-User"] {
        f.admin
            .post("/api/users")
            .json(&serde_json::json!({ "username": name, "password": "pw-other-user" }))
            .await
            .assert_status(StatusCode::CONFLICT);
    }
    // Colliding with an account created outside this route is also rejected.
    f.admin
        .post("/api/users")
        .json(&serde_json::json!({ "username": "World-GM", "password": "pw-other-user" }))
        .await
        .assert_status(StatusCode::CONFLICT);

    let all = f.state.repo.list_users().await.unwrap();
    assert_eq!(
        all.iter()
            .filter(|(_, n, _)| n.eq_ignore_ascii_case("dup-user"))
            .count(),
        1
    );
}

#[tokio::test]
async fn create_user_enforces_the_username_and_password_policy() {
    let f = user_routes_fixture().await;
    let bad_names = [
        "ab",            // too short
        &"a".repeat(33), // too long
        "has space",     // whitespace inside
        "sla/sh",        // path-ish punctuation
        "adm\u{0131}n",  // non-ASCII homoglyph
        "",              // empty
    ];
    for name in bad_names {
        f.admin
            .post("/api/users")
            .json(&serde_json::json!({ "username": name, "password": "pw-valid-1" }))
            .await
            .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    }

    // Surrounding whitespace is normalized away, not rejected.
    let created: serde_json::Value = f
        .admin
        .post("/api/users")
        .json(&serde_json::json!({ "username": "  trimmed  ", "password": "pw-valid-1" }))
        .await
        .json();
    assert_eq!(created["username"], "trimmed");

    // Password floor and ceiling.
    f.admin
        .post("/api/users")
        .json(&serde_json::json!({ "username": "short-pw", "password": "1234567" }))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    f.admin
        .post("/api/users")
        .json(&serde_json::json!({ "username": "long-pw", "password": "x".repeat(257) }))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
}

// --- GM member-add (by user id only) ---

#[tokio::test]
async fn add_member_seats_by_user_id_and_refuses_to_name_an_account() {
    let f = user_routes_fixture().await;
    let world_id = &f.world_id;
    let seated_id = seed_user(&f.state, "seated").await;

    f.gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": seated_id, "role": "player" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    let members: Vec<serde_json::Value> =
        f.gm.get(&format!("/api/worlds/{world_id}/members"))
            .await
            .json();
    assert_eq!(
        members
            .iter()
            .find(|m| m["username"] == "seated")
            .expect("seated by id")["role"],
        "player"
    );

    // The same call is an idempotent role change, not a duplicate seat.
    f.gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": seated_id, "role": "spectator" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    let members: Vec<serde_json::Value> =
        f.gm.get(&format!("/api/worlds/{world_id}/members"))
            .await
            .json();
    assert_eq!(
        members.iter().filter(|m| m["username"] == "seated").count(),
        1
    );
    assert_eq!(
        members.iter().find(|m| m["username"] == "seated").unwrap()["role"],
        "spectator"
    );

    // The by-name form is GONE: naming an account made this route a
    // username-existence oracle (a hit seats the target, observable through
    // list_members), and any authenticated user can create a world to
    // become a GM. A username body is now simply an unparseable request,
    // and it seats nobody.
    let by_name =
        f.gm.post(&format!("/api/worlds/{world_id}/members"))
            .json(&serde_json::json!({ "username": "plain-player", "role": "player" }))
            .await;
    assert_eq!(by_name.status_code(), StatusCode::UNPROCESSABLE_ENTITY);
    // An unknown name is rejected identically to a known one — no oracle.
    let unknown_name =
        f.gm.post(&format!("/api/worlds/{world_id}/members"))
            .json(&serde_json::json!({ "username": "no-such-user", "role": "player" }))
            .await;
    assert_eq!(unknown_name.status_code(), by_name.status_code());

    // A non-GM member cannot seat anyone; nor can an anonymous caller.
    f.player
        .post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": seated_id, "role": "gm" }))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    f.anon
        .post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": seated_id, "role": "gm" }))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn add_member_cannot_escalate_a_server_role() {
    let f = user_routes_fixture().await;
    let world_id = &f.world_id;
    let victim_id = seed_user(&f.state, "victim").await;

    // `role` deserializes as WorldRole, a closed gm/player/spectator enum:
    // no server-tier token is representable on this path.
    for escalation in [
        serde_json::json!({ "user": victim_id, "role": "admin" }),
        serde_json::json!({ "user": victim_id, "role": "user" }),
        // A stray server_role field is not part of the request shape.
        serde_json::json!({ "user": victim_id, "role": "player", "server_role": "admin" }),
    ] {
        let res =
            f.gm.post(&format!("/api/worlds/{world_id}/members"))
                .json(&escalation)
                .await;
        assert_ne!(
            res.status_code(),
            StatusCode::INTERNAL_SERVER_ERROR,
            "escalation attempt must not fault the server"
        );
        // Whatever the outcome, the account's SERVER role is unchanged.
        assert_eq!(
            f.state
                .repo
                .user_by_username("victim")
                .await
                .unwrap()
                .unwrap()
                .server_role,
            ServerRole::User,
            "world-membership write must never touch the server tier"
        );
    }

    // Even the maximal legitimate outcome — world GM — leaves the server
    // tier alone: the seated account still cannot reach an admin route.
    f.gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": victim_id, "role": "gm" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    assert_eq!(
        f.state
            .repo
            .user_by_username("victim")
            .await
            .unwrap()
            .unwrap()
            .server_role,
        ServerRole::User
    );
    let victim = login_server(&f.state, "victim").await;
    victim
        .get("/api/users")
        .await
        .assert_status(StatusCode::FORBIDDEN);
    victim
        .post("/api/users")
        .json(&serde_json::json!({ "username": "minted", "password": "pw-minted" }))
        .await
        .assert_status(StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn add_member_rejects_unknown_and_absent_targets() {
    let f = user_routes_fixture().await;
    let world_id = &f.world_id;

    // An unknown uuid would otherwise trip the world_members foreign key
    // and surface as a 500.
    f.gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": crate::test_ids::test_uuid(4242), "role": "player" }))
        .await
        .assert_status(StatusCode::NOT_FOUND);

    // A body with no target at all is unparseable.
    f.gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "role": "player" }))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
}

// --- World invites (mint / list / revoke / redeem) ---

/// A GM with a world, a second GM with their OWN world, an outsider with
/// no world, and an anonymous caller.
struct InviteFixture {
    state: AppState,
    gm: axum_test::TestServer,
    other_gm: axum_test::TestServer,
    outsider: axum_test::TestServer,
    anon: axum_test::TestServer,
    world_id: String,
    other_world_id: String,
}

async fn invite_fixture() -> InviteFixture {
    let state = initialized_state().await;
    seed_user(&state, "gm-alpha").await;
    seed_user(&state, "gm-beta").await;
    seed_user(&state, "outsider").await;
    let gm = login_server(&state, "gm-alpha").await;
    let other_gm = login_server(&state, "gm-beta").await;
    let outsider = login_server(&state, "outsider").await;
    let anon = anon_server(&state).await;

    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "Alpha" }))
        .await
        .json();
    let other: serde_json::Value = other_gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "Beta" }))
        .await
        .json();

    InviteFixture {
        state,
        gm,
        other_gm,
        outsider,
        anon,
        world_id: world["id"].as_str().unwrap().to_string(),
        other_world_id: other["id"].as_str().unwrap().to_string(),
    }
}

/// Mint an invite for `world` as `gm`, returning `(code_id, code)`.
async fn mint_invite(gm: &axum_test::TestServer, world: &str, role: &str) -> (String, String) {
    let res = gm
        .post(&format!("/api/worlds/{world}/invites"))
        .json(&serde_json::json!({ "role": role }))
        .await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    (
        body["id"].as_str().unwrap().to_string(),
        body["code"].as_str().unwrap().to_string(),
    )
}

#[tokio::test]
async fn accept_invite_throttles_per_account_spending_no_argon2() {
    use crate::auth::password::verify_count;
    use crate::http::throttle::INVITE_PER_MIN_PER_ACCOUNT;
    let f = invite_fixture().await;
    for _ in 0..INVITE_PER_MIN_PER_ACCOUNT {
        f.other_gm
            .post("/api/invites/accept")
            .json(&serde_json::json!({ "code": "not-a-real-code" }))
            .await
            .assert_status(axum::http::StatusCode::NOT_FOUND);
    }
    let before = verify_count();
    let throttled = f
        .other_gm
        .post("/api/invites/accept")
        .json(&serde_json::json!({ "code": "not-a-real-code" }))
        .await;
    throttled.assert_status(axum::http::StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(verify_count() - before, 0);
}

/// Like `login_server`, but served over a REAL loopback TCP connection
/// (`real_transport_server`) so `throttle::ClientIp` resolves an actual
/// address instead of `None`.
async fn real_login_server(state: &AppState, username: &str) -> axum_test::TestServer {
    let server = real_transport_server(state.clone()).await;
    server
        .post("/api/login")
        .json(&serde_json::json!({ "username": username, "password": "pw" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    server
}

#[tokio::test]
async fn accept_invite_throttles_by_ip_over_real_transport() {
    use crate::auth::password::verify_count;
    use crate::http::throttle::INVITE_PER_MIN_PER_ACCOUNT;
    let state = initialized_state().await;
    for name in ["acct-a", "acct-b", "acct-c", "acct-d"] {
        seed_user(&state, name).await;
    }
    // Three accounts each spend their FULL per-account budget (10) over
    // one shared loopback IP, totalling exactly the per-IP budget (30) —
    // no single account's own check can explain a 429 here.
    for name in ["acct-a", "acct-b", "acct-c"] {
        let server = real_login_server(&state, name).await;
        for _ in 0..INVITE_PER_MIN_PER_ACCOUNT {
            server
                .post("/api/invites/accept")
                .json(&serde_json::json!({ "code": "not-a-real-code" }))
                .await
                .assert_status(axum::http::StatusCode::NOT_FOUND);
        }
    }
    // A brand-new account (zero prior attempts), same loopback IP — only
    // the shared per-IP key can explain the 429 below.
    let server = real_login_server(&state, "acct-d").await;
    let before = verify_count();
    server
        .post("/api/invites/accept")
        .json(&serde_json::json!({ "code": "not-a-real-code" }))
        .await
        .assert_status(axum::http::StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        verify_count() - before,
        0,
        "IP-throttled attempt must spend no Argon2"
    );
}

#[tokio::test]
async fn minting_listing_and_revoking_require_gm_of_that_world() {
    let f = invite_fixture().await;
    let w = &f.world_id;
    let mint = serde_json::json!({ "role": "player" });

    // The world's own GM may mint.
    let (code_id, _) = mint_invite(&f.gm, w, "player").await;

    // A GM of ANOTHER world is a non-member here: mint, list, and revoke
    // are each refused, and the refusal is the same as for any outsider.
    for caller in [&f.other_gm, &f.outsider] {
        caller
            .post(&format!("/api/worlds/{w}/invites"))
            .json(&mint)
            .await
            .assert_status(StatusCode::FORBIDDEN);
        caller
            .get(&format!("/api/worlds/{w}/invites"))
            .await
            .assert_status(StatusCode::FORBIDDEN);
        caller
            .delete(&format!("/api/worlds/{w}/invites/{code_id}"))
            .await
            .assert_status(StatusCode::FORBIDDEN);
    }
    // An anonymous caller is unauthenticated on every one.
    f.anon
        .post(&format!("/api/worlds/{w}/invites"))
        .json(&mint)
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    f.anon
        .get(&format!("/api/worlds/{w}/invites"))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    f.anon
        .delete(&format!("/api/worlds/{w}/invites/{code_id}"))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);

    // A seated PLAYER of this world is still not a GM.
    let player_id = seed_user(&f.state, "seated-player").await;
    let player = login_server(&f.state, "seated-player").await;
    f.gm.post(&format!("/api/worlds/{w}/members"))
        .json(&serde_json::json!({ "user": player_id, "role": "player" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    player
        .post(&format!("/api/worlds/{w}/invites"))
        .json(&mint)
        .await
        .assert_status(StatusCode::FORBIDDEN);
    player
        .get(&format!("/api/worlds/{w}/invites"))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    player
        .delete(&format!("/api/worlds/{w}/invites/{code_id}"))
        .await
        .assert_status(StatusCode::FORBIDDEN);

    // The invite survived every rejected revoke: it still redeems.
    let listing: Vec<serde_json::Value> =
        f.gm.get(&format!("/api/worlds/{w}/invites")).await.json();
    assert_eq!(listing.len(), 1);
    assert!(listing[0]["revoked_at"].is_null());
}

#[tokio::test]
async fn a_gm_of_one_world_cannot_revoke_another_worlds_invite() {
    let f = invite_fixture().await;
    let (code_id, code) = mint_invite(&f.gm, &f.world_id, "player").await;

    // gm-beta is the GM of their OWN world, so `require_gm` passes for that
    // world — the invite must still be untouchable, because the revoke is
    // scoped to the world in SQL.
    let other = &f.other_world_id;
    f.other_gm
        .delete(&format!("/api/worlds/{other}/invites/{code_id}"))
        .await
        .assert_status(StatusCode::NOT_FOUND);

    // Indistinguishable from an id that exists nowhere.
    let ghost = Uuid::new_v4();
    f.other_gm
        .delete(&format!("/api/worlds/{other}/invites/{ghost}"))
        .await
        .assert_status(StatusCode::NOT_FOUND);

    // ...and the invite still works.
    f.outsider
        .post("/api/invites/accept")
        .json(&serde_json::json!({ "code": code }))
        .await
        .assert_status_ok();
}

#[tokio::test]
async fn redeeming_an_invite_seats_the_caller_at_the_invited_role() {
    let f = invite_fixture().await;
    let (_, code) = mint_invite(&f.gm, &f.world_id, "spectator").await;

    // Before redeeming, the outsider sees no worlds and is refused the roster.
    let worlds: Vec<serde_json::Value> = f.outsider.get("/api/worlds").await.json();
    assert!(worlds.is_empty());
    f.outsider
        .get(&format!("/api/worlds/{}/members", f.world_id))
        .await
        .assert_status(StatusCode::FORBIDDEN);

    let res = f
        .outsider
        .post("/api/invites/accept")
        .json(&serde_json::json!({ "code": code }))
        .await;
    res.assert_status_ok();
    let entry: serde_json::Value = res.json();
    assert_eq!(entry["id"], f.world_id);
    assert_eq!(entry["name"], "Alpha");
    assert_eq!(entry["role"], "spectator");

    // The seat is real and at the invited role.
    let members: Vec<serde_json::Value> =
        f.gm.get(&format!("/api/worlds/{}/members", f.world_id))
            .await
            .json();
    let seated = members
        .iter()
        .find(|m| m["username"] == "outsider")
        .expect("redeemer seated");
    assert_eq!(seated["role"], "spectator");
}

#[tokio::test]
async fn every_unusable_code_fails_identically() {
    let f = invite_fixture().await;
    let w = &f.world_id;

    // Baseline: a well-formed code for an invite that never existed.
    let unknown = format!("{}.{}", Uuid::new_v4().simple(), "ab".repeat(16));

    // Already consumed.
    let (_, consumed) = mint_invite(&f.gm, w, "player").await;
    f.outsider
        .post("/api/invites/accept")
        .json(&serde_json::json!({ "code": consumed }))
        .await
        .assert_status_ok();

    // Revoked.
    let (revoked_id, revoked) = mint_invite(&f.gm, w, "player").await;
    f.gm.delete(&format!("/api/worlds/{w}/invites/{revoked_id}"))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    // Expired: written directly with a past expiry (no clock to wind).
    let expired_mint = crate::auth::invite::mint().unwrap();
    let gm_id = f
        .state
        .repo
        .user_by_username("gm-alpha")
        .await
        .unwrap()
        .unwrap()
        .id;
    assert!(f
        .state
        .repo
        .create_invite(
            crate::data::sqlite::NewInvite {
                id: expired_mint.id,
                world: Uuid::parse_str(w).unwrap(),
                secret_hash: &expired_mint.secret_hash,
                role: crate::data::document::WorldRole::Player,
                created_by: gm_id,
                now: 1,
                expires_at: 2,
            },
            64,
        )
        .await
        .unwrap());
    let expired = expired_mint.code.clone();

    // Right selector, wrong secret.
    let (live_id, _) = mint_invite(&f.gm, w, "player").await;
    let wrong_secret = format!("{}.{}", live_id.replace('-', ""), "cd".repeat(16));

    let malformed = "not-a-code";
    let empty_secret = format!("{}.", Uuid::new_v4().simple());

    // The response shape is only half the property. The other half is the
    // WORK done: a plain uniform 404 that skipped the verify when no row
    // matched would satisfy the (status, body) assertions below while
    // reinstating the timing oracle this whole design exists to remove. So
    // each request also asserts EXACTLY ONE Argon2 verify — a counter, not
    // wall-clock timing, which is not portable across the CI matrix.
    use crate::auth::password::verify_count;

    let mut seen: Vec<(StatusCode, String)> = Vec::new();
    for (i, code) in [
        unknown.as_str(),
        consumed.as_str(),
        revoked.as_str(),
        expired.as_str(),
        wrong_secret.as_str(),
        malformed,
        empty_secret.as_str(),
    ]
    .into_iter()
    .enumerate()
    {
        let before = verify_count();
        let res = f
            .other_gm
            .post("/api/invites/accept")
            .json(&serde_json::json!({ "code": code }))
            .await;
        assert_eq!(
            verify_count() - before,
            1,
            "failure shape {i} did not cost exactly one verify"
        );
        seen.push((res.status_code(), res.text()));
    }
    let first = seen[0].clone();
    for (i, got) in seen.iter().enumerate() {
        assert_eq!(
            *got, first,
            "redemption failure {i} is distinguishable from the baseline"
        );
    }
    assert_eq!(first.0, StatusCode::NOT_FOUND);

    // ...and the SUCCESS path costs the same one verify, so success and
    // failure are not separable by work either.
    let (_, good) = mint_invite(&f.gm, w, "player").await;
    let before = verify_count();
    f.outsider
        .post("/api/invites/accept")
        .json(&serde_json::json!({ "code": good }))
        .await
        .assert_status_ok();
    assert_eq!(
        verify_count() - before,
        1,
        "the success path did not cost exactly one verify"
    );
    // Nothing about the world behind an unusable code is disclosed, and the
    // caller is not seated anywhere by a failed redemption.
    assert!(!first.1.contains("Alpha"));
    assert!(!first.1.contains(w.as_str()));
    let worlds: Vec<serde_json::Value> = f.other_gm.get("/api/worlds").await.json();
    assert_eq!(worlds.len(), 1, "only gm-beta's own world");
    assert_eq!(worlds[0]["name"], "Beta");
}

#[tokio::test]
async fn a_re_typed_code_redeems_regardless_of_hex_case() {
    let f = invite_fixture().await;
    let (_, code) = mint_invite(&f.gm, &f.world_id, "player").await;
    // Hex case carries no information, so an auto-capitalized or re-typed
    // code must not fall into the (undiagnosable) uniform-failure bucket.
    f.outsider
        .post("/api/invites/accept")
        .json(&serde_json::json!({ "code": code.to_uppercase() }))
        .await
        .assert_status_ok();
}

#[tokio::test]
async fn an_invite_is_single_use_even_for_a_different_caller() {
    let f = invite_fixture().await;
    let (_, code) = mint_invite(&f.gm, &f.world_id, "player").await;

    f.outsider
        .post("/api/invites/accept")
        .json(&serde_json::json!({ "code": code }))
        .await
        .assert_status_ok();
    // The same code, presented by anyone, is spent.
    f.outsider
        .post("/api/invites/accept")
        .json(&serde_json::json!({ "code": code }))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    f.other_gm
        .post("/api/invites/accept")
        .json(&serde_json::json!({ "code": code }))
        .await
        .assert_status(StatusCode::NOT_FOUND);

    // gm-beta was never seated by the refused redemption.
    let members: Vec<serde_json::Value> =
        f.gm.get(&format!("/api/worlds/{}/members", f.world_id))
            .await
            .json();
    assert!(!members.iter().any(|m| m["username"] == "gm-beta"));
}

#[tokio::test]
async fn revocation_takes_effect_immediately() {
    let f = invite_fixture().await;
    let w = &f.world_id;
    let (code_id, code) = mint_invite(&f.gm, w, "player").await;

    f.gm.delete(&format!("/api/worlds/{w}/invites/{code_id}"))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    f.outsider
        .post("/api/invites/accept")
        .json(&serde_json::json!({ "code": code }))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    assert!(f
        .state
        .repo
        .member_role(
            Uuid::parse_str(w).unwrap(),
            f.state
                .repo
                .user_by_username("outsider")
                .await
                .unwrap()
                .unwrap()
                .id
        )
        .await
        .unwrap()
        .is_none());

    // Revoking twice is not a second success.
    f.gm.delete(&format!("/api/worlds/{w}/invites/{code_id}"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn an_invite_cannot_carry_a_server_role() {
    let f = invite_fixture().await;
    let w = &f.world_id;

    // `role` is a WorldRole: a server tier is not expressible in the body.
    for bad in ["admin", "user"] {
        f.gm.post(&format!("/api/worlds/{w}/invites"))
            .json(&serde_json::json!({ "role": bad }))
            .await
            .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    }
    // A stray server_role field is not part of the request shape.
    let res =
        f.gm.post(&format!("/api/worlds/{w}/invites"))
            .json(&serde_json::json!({ "role": "gm", "server_role": "admin" }))
            .await;
    res.assert_status_ok();
    let code = res.json::<serde_json::Value>()["code"]
        .as_str()
        .unwrap()
        .to_string();

    // Redeeming the maximal invite (world GM) leaves the server tier alone.
    f.outsider
        .post("/api/invites/accept")
        .json(&serde_json::json!({ "code": code }))
        .await
        .assert_status_ok();
    assert_eq!(
        f.state
            .repo
            .user_by_username("outsider")
            .await
            .unwrap()
            .unwrap()
            .server_role,
        ServerRole::User
    );
    f.outsider
        .get("/api/users")
        .await
        .assert_status(StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn redeeming_never_demotes_an_existing_membership() {
    let f = invite_fixture().await;
    let w = &f.world_id;
    // The world's own GM redeems a spectator invite for their own world.
    let (_, code) = mint_invite(&f.gm, w, "spectator").await;
    f.gm.post("/api/invites/accept")
        .json(&serde_json::json!({ "code": code }))
        .await
        .assert_status_ok();

    let members: Vec<serde_json::Value> =
        f.gm.get(&format!("/api/worlds/{w}/members")).await.json();
    assert_eq!(
        members
            .iter()
            .find(|m| m["username"] == "gm-alpha")
            .unwrap()["role"],
        "gm",
        "an invite may grant access, never change a role already held"
    );
}

#[tokio::test]
async fn the_listing_never_exposes_a_code_or_its_hash() {
    let f = invite_fixture().await;
    let w = &f.world_id;
    let (code_id, code) = mint_invite(&f.gm, w, "player").await;
    let secret = code.split_once('.').unwrap().1;

    let res = f.gm.get(&format!("/api/worlds/{w}/invites")).await;
    res.assert_status_ok();
    let text = res.text();
    assert!(!text.contains(secret), "listing leaks the invite secret");
    assert!(!text.contains("$argon2"), "listing leaks a PHC hash");
    assert!(!text.contains("secret"), "listing exposes a secret field");

    let entries: Vec<serde_json::Value> = res.json();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["id"], code_id);
    assert_eq!(entries[0]["role"], "player");
    assert!(entries[0]["consumed_at"].is_null());
    assert!(entries[0].get("code").is_none());

    // After redemption the listing reports it consumed, still without a code.
    f.outsider
        .post("/api/invites/accept")
        .json(&serde_json::json!({ "code": code }))
        .await
        .assert_status_ok();
    let entries: Vec<serde_json::Value> =
        f.gm.get(&format!("/api/worlds/{w}/invites")).await.json();
    assert!(entries[0]["consumed_at"].is_number());
    assert!(!f
        .gm
        .get(&format!("/api/worlds/{w}/invites"))
        .await
        .text()
        .contains(secret));
}

#[tokio::test]
async fn active_invites_per_world_are_capped() {
    let f = invite_fixture().await;
    let w = &f.world_id;
    let world = Uuid::parse_str(w).unwrap();
    let gm_id = f
        .state
        .repo
        .user_by_username("gm-alpha")
        .await
        .unwrap()
        .unwrap()
        .id;
    // Seed the cap through the repository with a fixed dummy hash: minting
    // 64 codes over HTTP would run 64 real Argon2id hashes (~a minute of
    // CPU) to set up a check that is about the COUNT, not the KDF.
    for _ in 0..64 {
        assert!(f
            .state
            .repo
            .create_invite(
                crate::data::sqlite::NewInvite {
                    id: Uuid::new_v4(),
                    world,
                    secret_hash: "phc",
                    role: crate::data::document::WorldRole::Player,
                    created_by: gm_id,
                    now: 1,
                    expires_at: i64::MAX,
                },
                64,
            )
            .await
            .unwrap());
    }
    let over =
        f.gm.post(&format!("/api/worlds/{w}/invites"))
            .json(&serde_json::json!({ "role": "player" }))
            .await;
    over.assert_status(StatusCode::CONFLICT);

    // Revoking one frees a slot; the cap counts LIVE invites only.
    let listing: Vec<serde_json::Value> =
        f.gm.get(&format!("/api/worlds/{w}/invites")).await.json();
    let victim = listing[0]["id"].as_str().unwrap();
    f.gm.delete(&format!("/api/worlds/{w}/invites/{victim}"))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    f.gm.post(&format!("/api/worlds/{w}/invites"))
        .json(&serde_json::json!({ "role": "player" }))
        .await
        .assert_status_ok();
}

#[tokio::test]
async fn accepting_requires_authentication() {
    let f = invite_fixture().await;
    let (_, code) = mint_invite(&f.gm, &f.world_id, "player").await;
    f.anon
        .post("/api/invites/accept")
        .json(&serde_json::json!({ "code": code }))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn setup_and_bootstrap_enforce_the_ascii_username_policy() {
    // `/api/setup` is an insertion path into `users` that bypassed
    // `validate_username`: a non-ASCII first admin is not case-folded by
    // SQLite's ASCII-only NOCASE, so a homoglyph account could not collide
    // with it and would be indistinguishable in a roster.
    for bad in ["\u{0430}dmin", "ab", "has space", &"a".repeat(33)] {
        let server = fresh_server().await;
        server
            .post("/api/setup")
            .json(&serde_json::json!({ "username": bad, "password": "pw-admin-12345" }))
            .await
            .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    }

    // Surrounding whitespace is normalized, matching `/api/users`.
    let server = fresh_server().await;
    server
        .post("/api/setup")
        .json(&serde_json::json!({ "username": "  ops-admin  ", "password": "pw-admin-12345" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    server
        .post("/api/login")
        .json(&serde_json::json!({ "username": "ops-admin", "password": "pw-admin-12345" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    // The headless bootstrap path is validated too, and a misconfigured
    // username fails startup rather than silently seeding no admin.
    let state = test_state().await;
    let cfg = crate::config::Config {
        admin_user: Some("\u{0430}dmin".into()),
        admin_password: Some("pw-boot-admin-1".into()),
        ..crate::config::Config::default()
    };
    assert!(crate::auth::setup::bootstrap_admin(&state.repo, &cfg)
        .await
        .is_err());
    assert!(!state.repo.admin_exists().await.unwrap());
}

fn doc_json(
    id: Uuid,
    world: &str,
    system: serde_json::Value,
    permissions: serde_json::Value,
) -> serde_json::Value {
    serde_json::json!({
        "id": id,
        "scope": { "kind": "world", "world_id": world },
        "doc_type": "actor",
        "schema_version": 1,
        "permissions": permissions,
        // "actor" is engine-defined; a minimal valid body so `Create`
        // clears the ingress gate. `system` above is what these HTTP
        // tests actually exercise (untouched).
        "engine": {
            "displayName": "Test",
            "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
            "size": { "w": 1.0, "h": 1.0 },
            "shape": "square",
            "faction": null,
            "conditions": [],
            "prototype": true
        },
        "system": system,
        "created_at": 0,
        "updated_at": 0,
    })
}

fn gm_only_perms() -> serde_json::Value {
    serde_json::json!({ "default": "none", "users": {}, "property_overrides": {} })
}

#[tokio::test]
async fn world_membership_and_document_authorization() {
    let state = initialized_state().await;
    seed_user(&state, "gm").await;
    let player_id = seed_user(&state, "pl").await;
    let stranger_id = seed_user(&state, "st").await;

    let gm = login_server(&state, "gm").await;
    let pl = login_server(&state, "pl").await;
    let st = login_server(&state, "st").await;

    // GM creates a world (becomes its GM).
    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world_id = world["id"].as_str().unwrap().to_string();

    let doc_id = crate::test_ids::test_uuid(10);
    let doc = doc_json(
        doc_id,
        &world_id,
        serde_json::json!({ "hp": 1 }),
        gm_only_perms(),
    );

    // Non-member cannot create a document in the world.
    st.post(&format!("/api/worlds/{world_id}/documents"))
        .json(&doc)
        .await
        .assert_status(StatusCode::FORBIDDEN);

    // GM creates it.
    gm.post(&format!("/api/worlds/{world_id}/documents"))
        .json(&doc)
        .await
        .assert_status_ok();

    // GM adds the player as a member.
    gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": player_id, "role": "player" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    // The player cannot write a GM-only document.
    pl.patch(&format!("/api/documents/{doc_id}"))
        .json(&serde_json::json!({ "changes": [
            { "path": "/system/hp", "old": 1, "new": 9 }
        ]}))
        .await
        .assert_status(StatusCode::FORBIDDEN);

    // A non-GM cannot manage membership.
    pl.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": stranger_id, "role": "player" }))
        .await
        .assert_status(StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn list_members_is_visible_to_every_member_but_not_outsiders() {
    let state = initialized_state().await;
    seed_user(&state, "gm").await;
    let player_id = seed_user(&state, "pl").await;
    let spectator_id = seed_user(&state, "sp").await;
    seed_user(&state, "outsider").await;
    let gm = login_server(&state, "gm").await;
    let pl = login_server(&state, "pl").await;
    let sp = login_server(&state, "sp").await;
    let outsider = login_server(&state, "outsider").await;

    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world_id = world["id"].as_str().unwrap().to_string();
    gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": player_id, "role": "player" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": spectator_id, "role": "spectator" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    // GM sees members with usernames.
    let members: serde_json::Value = gm
        .get(&format!("/api/worlds/{world_id}/members"))
        .await
        .json();
    let arr = members.as_array().unwrap();
    assert!(arr.iter().any(|m| m["username"] == "gm"));
    assert!(arr.iter().any(|m| m["username"] == "pl"));

    // A non-GM member also sees the roster: the chat card resolves user
    // ids to usernames for every viewer (author names, whisper recipient
    // labels), not just the GM's see-as labels.
    let members: serde_json::Value = pl
        .get(&format!("/api/worlds/{world_id}/members"))
        .await
        .json();
    let arr = members.as_array().unwrap();
    assert!(arr.iter().any(|m| m["username"] == "gm"));
    assert!(arr.iter().any(|m| m["username"] == "pl"));

    // A spectator sees the roster too.
    sp.get(&format!("/api/worlds/{world_id}/members"))
        .await
        .assert_status(StatusCode::OK);

    // An authenticated non-member is forbidden: the world id is
    // caller-supplied, so a membership denial here leaks nothing (unlike
    // the by-id document routes, which remap to 404 for existence-hiding).
    outsider
        .get(&format!("/api/worlds/{world_id}/members"))
        .await
        .assert_status(StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn by_id_routes_hide_existence_from_non_members() {
    let state = initialized_state().await;
    seed_user(&state, "gm").await;
    seed_user(&state, "st").await;
    let gm = login_server(&state, "gm").await;
    let st = login_server(&state, "st").await;

    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world_id = world["id"].as_str().unwrap().to_string();

    let doc_id = crate::test_ids::test_uuid(321);
    let doc = doc_json(
        doc_id,
        &world_id,
        serde_json::json!({ "hp": 1 }),
        gm_only_perms(),
    );
    gm.post(&format!("/api/worlds/{world_id}/documents"))
        .json(&doc)
        .await
        .assert_status_ok();

    // A non-member must not distinguish "exists but forbidden" (403) from
    // "nonexistent" (404): every by-id document route returns 404.
    st.get(&format!("/api/documents/{doc_id}"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    st.patch(&format!("/api/documents/{doc_id}"))
        .json(&serde_json::json!({ "changes": [] }))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    st.delete(&format!("/api/documents/{doc_id}"))
        .await
        .assert_status(StatusCode::NOT_FOUND);

    // World-scoped routes still return 403 to a non-member: the world id is
    // supplied by the caller, so a membership denial leaks nothing.
    st.get(&format!("/api/worlds/{world_id}/documents?type=actor"))
        .await
        .assert_status(StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn conflicting_patch_returns_conflict() {
    let state = initialized_state().await;
    seed_user(&state, "gm").await;
    let gm = login_server(&state, "gm").await;
    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world_id = world["id"].as_str().unwrap().to_string();

    let doc_id = crate::test_ids::test_uuid(42);
    let doc = doc_json(
        doc_id,
        &world_id,
        serde_json::json!({ "hp": 10 }),
        gm_only_perms(),
    );
    gm.post(&format!("/api/worlds/{world_id}/documents"))
        .json(&doc)
        .await
        .assert_status_ok();

    // First write commits (hp 10 -> 5).
    gm.patch(&format!("/api/documents/{doc_id}"))
        .json(&serde_json::json!({ "changes": [
            { "path": "/system/hp", "old": 10, "new": 5 }
        ]}))
        .await
        .assert_status_ok();
    // Stale pre-image (current is 5) -> 409.
    gm.patch(&format!("/api/documents/{doc_id}"))
        .json(&serde_json::json!({ "changes": [
            { "path": "/system/hp", "old": 10, "new": 7 }
        ]}))
        .await
        .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn get_document_strips_gm_only_for_player() {
    let state = initialized_state().await;
    seed_user(&state, "gm").await;
    let player_id = seed_user(&state, "pl").await;
    let gm = login_server(&state, "gm").await;
    let pl = login_server(&state, "pl").await;

    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world_id = world["id"].as_str().unwrap().to_string();
    gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": player_id, "role": "player" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    let doc_id = crate::test_ids::test_uuid(99);
    let perms = serde_json::json!({
        "default": "observer",
        "users": {},
        "property_overrides": { "/system/secret": "gm_only" }
    });
    let doc = doc_json(
        doc_id,
        &world_id,
        serde_json::json!({ "secret": 42, "public": 7 }),
        perms,
    );
    gm.post(&format!("/api/worlds/{world_id}/documents"))
        .json(&doc)
        .await
        .assert_status_ok();

    let got: serde_json::Value = pl.get(&format!("/api/documents/{doc_id}")).await.json();
    assert_eq!(got["system"]["public"], 7);
    assert!(
        got["system"].get("secret").is_none(),
        "GM-only property must be stripped for the player"
    );
}

#[tokio::test]
async fn read_routes_admit_the_inheriting_owner_of_a_default_none_token() {
    let state = initialized_state().await;
    seed_user(&state, "gm").await;
    let p_id = seed_user(&state, "pl").await;
    let _st_id = seed_user(&state, "st").await;
    let gm = login_server(&state, "gm").await;
    let pl = login_server(&state, "pl").await;
    let st = login_server(&state, "st").await;

    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world_id = world["id"].as_str().unwrap().to_string();
    gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": p_id, "role": "player" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": _st_id, "role": "player" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    // Actor owned by the player.
    let actor_id = crate::test_ids::test_uuid(501);
    let actor = serde_json::json!({
        "id": actor_id,
        "scope": { "kind": "world", "world_id": world_id },
        "doc_type": "actor",
        "schema_version": 1,
        "owner": p_id,
        "permissions": { "default": "observer", "users": {}, "property_overrides": {} },
        "engine": {
            "displayName": "Test",
            "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
            "size": { "w": 1.0, "h": 1.0 },
            "shape": "square",
            "faction": null,
            "conditions": [],
            "prototype": true
        },
        "system": {},
        "created_at": 0,
        "updated_at": 0,
    });
    gm.post(&format!("/api/worlds/{world_id}/documents"))
        .json(&actor)
        .await
        .assert_status_ok();

    // Token linked to the actor: no literal owner, default `none`, an
    // `owner_or_gm` property override on `/system/notes`.
    let token_id = crate::test_ids::test_uuid(502);
    let token = serde_json::json!({
        "id": token_id,
        "scope": { "kind": "world", "world_id": world_id },
        "doc_type": "token",
        "schema_version": 1,
        "permissions": {
            "default": "none",
            "users": {},
            "property_overrides": { "/system/notes": "owner_or_gm" }
        },
        "engine": {
            "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0, "rotation": 0.0,
            "actor_id": actor_id
        },
        "system": { "notes": "secret", "label": "pub" },
        "created_at": 0,
        "updated_at": 0,
    });
    gm.post(&format!("/api/worlds/{world_id}/documents"))
        .json(&token)
        .await
        .assert_status_ok();

    // The inheriting owner READS it via the linked actor's ownership...
    let got: serde_json::Value = pl.get(&format!("/api/documents/{token_id}")).await.json();
    assert_eq!(
        got["system"]["notes"], "secret",
        "OwnerOrGm tier visible to inheriting owner"
    );
    // ...the stranger gets a uniform 404 (existence hiding preserved)...
    st.get(&format!("/api/documents/{token_id}"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    // ...and the list route agrees.
    let listed: serde_json::Value = pl
        .get(&format!("/api/worlds/{world_id}/documents?type=token"))
        .await
        .json();
    assert_eq!(listed.as_array().unwrap().len(), 1);
    let listed_s: serde_json::Value = st
        .get(&format!("/api/worlds/{world_id}/documents?type=token"))
        .await
        .json();
    assert!(listed_s.as_array().unwrap().is_empty());
}

#[tokio::test]
async fn world_capability_defaults_enable_owner_embedded() {
    let state = initialized_state().await;
    seed_user(&state, "gm").await;
    let player_id = seed_user(&state, "pl").await;
    let gm = login_server(&state, "gm").await;
    let pl = login_server(&state, "pl").await;

    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world_id = world["id"].as_str().unwrap().to_string();
    gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": player_id, "role": "player" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    // A doc the player owns (so they hold the write_fields floor) but with no
    // per-document capability grant.
    let doc_id = crate::test_ids::test_uuid(700);
    let perms = serde_json::json!({
        "default": "none",
        "users": { player_id.to_string(): "owner" },
        "property_overrides": {}
    });
    let doc = doc_json(doc_id, &world_id, serde_json::json!({ "hp": 1 }), perms);
    gm.post(&format!("/api/worlds/{world_id}/documents"))
        .json(&doc)
        .await
        .assert_status_ok();

    let embed = serde_json::json!({ "changes": [
        { "path": "/embedded/items", "old": null, "new": [] }
    ]});

    // Without a grant the owner cannot manage embedded documents.
    pl.patch(&format!("/api/documents/{doc_id}"))
        .json(&embed)
        .await
        .assert_status(StatusCode::FORBIDDEN);

    // A non-GM cannot set world defaults.
    let defaults = serde_json::json!({
        "all": { "by_role": { "owner": ["core:manage_embedded"] }, "by_user": {} }
    });
    pl.put(&format!("/api/worlds/{world_id}/capability-defaults"))
        .json(&defaults)
        .await
        .assert_status(StatusCode::FORBIDDEN);

    // The GM sets a world default granting Owners core:manage_embedded.
    gm.put(&format!("/api/worlds/{world_id}/capability-defaults"))
        .json(&defaults)
        .await
        .assert_status(StatusCode::NO_CONTENT);

    // Now the owner may manage embedded documents.
    pl.patch(&format!("/api/documents/{doc_id}"))
        .json(&embed)
        .await
        .assert_status_ok();
}

#[tokio::test]
async fn contract_declarations_gm_crud_and_validation() {
    let state = initialized_state().await;
    seed_user(&state, "gm").await;
    let player_id = seed_user(&state, "pl").await;
    let gm = login_server(&state, "gm").await;
    let pl = login_server(&state, "pl").await;

    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world_id = world["id"].as_str().unwrap().to_string();
    gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": player_id, "role": "player" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    let valid = serde_json::json!([
        { "module_id": "sidebar", "version": "1.0.0",
          "provides": [{ "contract": "example.surface:widget", "cardinality": "singleton" }],
          "requires": [] },
        { "module_id": "combat", "version": "1.0.0",
          "provides": [], "requires": ["example.surface:widget"] }
    ]);

    // A non-GM cannot read or write.
    pl.put(&format!("/api/worlds/{world_id}/contracts"))
        .json(&valid)
        .await
        .assert_status(StatusCode::FORBIDDEN);
    pl.get(&format!("/api/worlds/{world_id}/contracts"))
        .await
        .assert_status(StatusCode::FORBIDDEN);

    // The GM sets a valid set and reads it back.
    gm.put(&format!("/api/worlds/{world_id}/contracts"))
        .json(&valid)
        .await
        .assert_status(StatusCode::NO_CONTENT);
    let got: serde_json::Value = gm
        .get(&format!("/api/worlds/{world_id}/contracts"))
        .await
        .json();
    assert_eq!(got[0]["provides"][0]["contract"], "example.surface:widget");

    // Dangling requires (no provider) is rejected.
    let dangling = serde_json::json!([
        { "module_id": "combat", "version": "1.0.0", "provides": [],
          "requires": ["shadowcat.surface:nonexistent"] }
    ]);
    gm.put(&format!("/api/worlds/{world_id}/contracts"))
        .json(&dangling)
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // Two singleton providers of the same contract is rejected.
    let dup_singleton = serde_json::json!([
        { "module_id": "a", "version": "1.0.0",
          "provides": [{ "contract": "example.surface:widget", "cardinality": "singleton" }], "requires": [] },
        { "module_id": "b", "version": "1.0.0",
          "provides": [{ "contract": "example.surface:widget", "cardinality": "singleton" }], "requires": [] }
    ]);
    gm.put(&format!("/api/worlds/{world_id}/contracts"))
        .json(&dup_singleton)
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // A malformed contract string is rejected.
    let malformed = serde_json::json!([
        { "module_id": "a", "version": "1.0.0",
          "provides": [{ "contract": "no-colon", "cardinality": "multi" }], "requires": [] }
    ]);
    gm.put(&format!("/api/worlds/{world_id}/contracts"))
        .json(&malformed)
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // The same contract declared singleton by one module and multi by another
    // is a cardinality contradiction and is rejected.
    let mixed_cardinality = serde_json::json!([
        { "module_id": "a", "version": "1.0.0",
          "provides": [{ "contract": "example.surface:widget", "cardinality": "singleton" }], "requires": [] },
        { "module_id": "b", "version": "1.0.0",
          "provides": [{ "contract": "example.surface:widget", "cardinality": "multi" }], "requires": [] }
    ]);
    gm.put(&format!("/api/worlds/{world_id}/contracts"))
        .json(&mixed_cardinality)
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // Two declarations for the same module_id (ambiguous topology) is rejected.
    let dup_module = serde_json::json!([
        { "module_id": "a", "version": "1.0.0", "provides": [], "requires": [] },
        { "module_id": "a", "version": "2.0.0", "provides": [], "requires": [] }
    ]);
    gm.put(&format!("/api/worlds/{world_id}/contracts"))
        .json(&dup_module)
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn world_capability_requirements_gm_only_crud() {
    let state = initialized_state().await;
    seed_user(&state, "gm").await;
    let player_id = seed_user(&state, "pl").await;
    let gm = login_server(&state, "gm").await;
    let pl = login_server(&state, "pl").await;

    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world_id = world["id"].as_str().unwrap().to_string();
    gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": player_id, "role": "player" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    let reqs = serde_json::json!([
        { "path_prefix": "/system/vision", "caps": ["dnd5e:gm_vision"] }
    ]);

    // A non-GM cannot set requirements.
    pl.put(&format!("/api/worlds/{world_id}/capability-requirements"))
        .json(&reqs)
        .await
        .assert_status(StatusCode::FORBIDDEN);

    // The GM sets them.
    gm.put(&format!("/api/worlds/{world_id}/capability-requirements"))
        .json(&reqs)
        .await
        .assert_status(StatusCode::NO_CONTENT);

    // ...and reads them back.
    let got: serde_json::Value = gm
        .get(&format!("/api/worlds/{world_id}/capability-requirements"))
        .await
        .json();
    assert_eq!(got[0]["path_prefix"], "/system/vision");

    // A malformed path_prefix is rejected.
    let bad = serde_json::json!([{ "path_prefix": "system", "caps": ["x:y"] }]);
    gm.put(&format!("/api/worlds/{world_id}/capability-requirements"))
        .json(&bad)
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // An empty caps list (a fail-open no-op rule) is rejected.
    let empty = serde_json::json!([{ "path_prefix": "/system/vision", "caps": [] }]);
    gm.put(&format!("/api/worlds/{world_id}/capability-requirements"))
        .json(&empty)
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // A prefix outside the writable namespaces (silently inert) is rejected.
    let dead = serde_json::json!([{ "path_prefix": "/nope", "caps": ["x:y"] }]);
    gm.put(&format!("/api/worlds/{world_id}/capability-requirements"))
        .json(&dead)
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // A trailing-slash prefix (unmatchable, silently inert) is rejected.
    let slash = serde_json::json!([{ "path_prefix": "/system/vision/", "caps": ["x:y"] }]);
    gm.put(&format!("/api/worlds/{world_id}/capability-requirements"))
        .json(&slash)
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn schema_declarations_gm_crud_and_validation() {
    let state = initialized_state().await;
    seed_user(&state, "gm").await;
    let player_id = seed_user(&state, "pl").await;
    let gm = login_server(&state, "gm").await;
    let pl = login_server(&state, "pl").await;

    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world_id = world["id"].as_str().unwrap().to_string();
    gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": player_id, "role": "player" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    let base = format!("/api/worlds/{world_id}/schemas");

    // Non-GM cannot read or write.
    pl.get(&base).await.assert_status(StatusCode::FORBIDDEN);
    pl.put(&base)
        .json(&serde_json::json!([]))
        .await
        .assert_status(StatusCode::FORBIDDEN);

    // GM: empty set is valid; default read is empty.
    gm.put(&base)
        .json(&serde_json::json!([]))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    let got: Vec<serde_json::Value> = gm.get(&base).await.json();
    assert!(got.is_empty());

    // Valid declaration accepted.
    let ok = serde_json::json!([{
        "module_id": "example-system", "version": "1.0.0", "schema_format": 1,
        "doc_type": "actor", "subtree_pointer": "/system/stats",
        "schema": { "type": "object", "additionalProperties": { "type": "object",
            "properties": { "kind": { "type": "string" } } } }
    }]);
    gm.put(&base)
        .json(&ok)
        .await
        .assert_status(StatusCode::NO_CONTENT);

    // Pointer not a strict /system descendant -> rejected.
    for bad_ptr in ["/engine/vision", "/permissions", "/name", "", "/system"] {
        let body = serde_json::json!([{
            "module_id": "m", "version": "1", "schema_format": 1, "doc_type": "actor",
            "subtree_pointer": bad_ptr, "schema": { "type": "object" }
        }]);
        gm.put(&base)
            .json(&body)
            .await
            .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    }

    // Overlapping pointers on one doc_type -> rejected.
    let overlap = serde_json::json!([
        { "module_id": "a", "version": "1", "schema_format": 1, "doc_type": "actor",
          "subtree_pointer": "/system/stats", "schema": { "type": "object" } },
        { "module_id": "b", "version": "1", "schema_format": 1, "doc_type": "actor",
          "subtree_pointer": "/system/stats/str", "schema": { "type": "object" } }
    ]);
    gm.put(&base)
        .json(&overlap)
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // Same module_id declaring two non-overlapping subtrees of the same
    // doc_type is accepted -- a SchemaDeclaration is a single
    // (doc_type, subtree_pointer, schema) triple, not a per-module bundle,
    // so one module legitimately governs several subtrees (e.g. a game-system
    // module declaring both of the reserved directories, `/system/stats` and
    // `/system/mechanics`).
    let same_module_disjoint_subtrees = serde_json::json!([
        { "module_id": "example-system", "version": "1", "schema_format": 1, "doc_type": "actor",
          "subtree_pointer": "/system/stats", "schema": {} },
        { "module_id": "example-system", "version": "1", "schema_format": 1, "doc_type": "actor",
          "subtree_pointer": "/system/mechanics", "schema": {} }
    ]);
    gm.put(&base)
        .json(&same_module_disjoint_subtrees)
        .await
        .assert_status(StatusCode::NO_CONTENT);

    // Same module_id declaring two DIFFERENT doc_types is also accepted.
    let same_module_different_doc_types = serde_json::json!([
        { "module_id": "example-system", "version": "1", "schema_format": 1, "doc_type": "actor",
          "subtree_pointer": "/system/stats", "schema": {} },
        { "module_id": "example-system", "version": "1", "schema_format": 1, "doc_type": "item",
          "subtree_pointer": "/system/stats", "schema": {} }
    ]);
    gm.put(&base)
        .json(&same_module_different_doc_types)
        .await
        .assert_status(StatusCode::NO_CONTENT);

    // Same module_id, same doc_type, OVERLAPPING subtree_pointer is still
    // rejected: ambiguity is prevented by the pointer-overlap check, not
    // by module_id uniqueness, and that check does not care whether the
    // two declarations share a module_id.
    let same_module_overlapping_subtrees = serde_json::json!([
        { "module_id": "a", "version": "1", "schema_format": 1, "doc_type": "actor",
          "subtree_pointer": "/system/x", "schema": {} },
        { "module_id": "a", "version": "2", "schema_format": 1, "doc_type": "actor",
          "subtree_pointer": "/system/x", "schema": {} }
    ]);
    gm.put(&base)
        .json(&same_module_overlapping_subtrees)
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // Unknown schema_format -> rejected.
    let bad_fmt = serde_json::json!([{
        "module_id": "m", "version": "1", "schema_format": 999, "doc_type": "actor",
        "subtree_pointer": "/system/x", "schema": {}
    }]);
    gm.put(&base)
        .json(&bad_fmt)
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // Malformed schema (unknown key) -> deserialize fails -> 4xx (not 204).
    let malformed = serde_json::json!([{
        "module_id": "m", "version": "1", "schema_format": 1, "doc_type": "actor",
        "subtree_pointer": "/system/x", "schema": { "type": "string", "enum": ["a"] }
    }]);
    assert_ne!(
        gm.put(&base).json(&malformed).await.status_code(),
        StatusCode::NO_CONTENT
    );

    // Cross-field-illegal schema (items on an object) -> rejected by validate_schema.
    let cross = serde_json::json!([{
        "module_id": "m", "version": "1", "schema_format": 1, "doc_type": "actor",
        "subtree_pointer": "/system/x",
        "schema": { "type": "object", "items": { "type": "number" } }
    }]);
    gm.put(&base)
        .json(&cross)
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
}

// --- Write-quiesce barrier + admin in-server backup ---

/// A file-backed `AppState` (real db + assets dir under a tempdir), unlike
/// `test_state`'s `sqlite::memory:` — `create_backup`'s `VACUUM INTO` needs
/// an actual file on disk. The returned `TempDir` must outlive the state.
async fn file_backed_state() -> (AppState, tempfile::TempDir) {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("shadowcat.db");
    let assets_dir = tmp.path().join("assets");
    std::fs::create_dir_all(&assets_dir).unwrap();
    let url = format!("sqlite://{}?mode=rwc", db_path.to_string_lossy());
    let repo = SqliteRepository::connect(&url).await.unwrap();
    let cfg = crate::config::Config {
        db: db_path.to_string_lossy().into_owned(),
        assets_dir: Some(assets_dir.to_string_lossy().into_owned()),
        backups_dir: Some(tmp.path().join("backups").to_string_lossy().into_owned()),
        ..crate::config::Config::default()
    };
    let state = AppState {
        repo: Arc::new(repo),
        config: Arc::new(cfg),
        setup_token: None,
        initialized: Arc::new(AtomicBool::new(true)),
        ws: crate::ws::WsState::new(),
        upload_rate: Arc::new(assets::UploadRateLimiter::new()),
        uploads: Arc::new(assets::uploads::UploadSessions::new()),
        auth_throttle: Arc::new(throttle::AuthThrottle::new()),
        write_barrier: Arc::new(tokio::sync::RwLock::new(())),
        preview_fetch_locks: Arc::new(dashmap::DashMap::new()),
        file_permits: Arc::new(crate::http::assets::permits::StreamedFilePermits::production()),
        tls: crate::tls::TlsRuntime::disabled(),
        portmap: crate::portmap::PortMapRuntime::disabled(),
        trash: Arc::new(crate::trash::Trash::new(
            std::env::temp_dir(),
            crate::trash::TrashRetention::Disabled,
        )),
    };
    (state, tmp)
}

#[tokio::test]
async fn admin_backup_is_admin_gated_and_writes_a_manifest() {
    let (state, _tmp) = file_backed_state().await;
    seed_admin(&state, "root").await;
    seed_user(&state, "pleb").await;
    let admin = login_server(&state, "root").await;
    let user = login_server(&state, "pleb").await;

    user.post("/api/admin/backup")
        .await
        .assert_status(StatusCode::FORBIDDEN);

    let res = admin.post("/api/admin/backup").await;
    res.assert_status_ok();
    let manifest: serde_json::Value = res.json();
    assert!(
        manifest
            .get("db_bytes")
            .and_then(|v| v.as_u64())
            .unwrap_or(0)
            > 0
    );
}

#[tokio::test]
async fn admin_backup_rejects_an_in_memory_database_as_unprocessable() {
    // An in-memory `config.db` is a caller-facing configuration mistake for a backup
    // request, distinct from a malformed `config.db` string (which stays an opaque
    // `AppError::Internal`). `initialized_state`'s underlying repository connection is
    // always its own separate `sqlite::memory:` pool regardless of `Config.db`'s value, so
    // `config.db` is set explicitly here to the in-memory form under test.
    let mut state = initialized_state().await;
    state.config = std::sync::Arc::new(crate::config::Config {
        db: "sqlite::memory:".into(),
        ..crate::config::Config::default()
    });
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;

    let res = admin.post("/api/admin/backup").await;
    res.assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    assert!(
        res.text()
            .contains("backup requires a file-backed database"),
        "body: {}",
        res.text()
    );
}

#[tokio::test]
async fn admin_backup_reports_a_malformed_database_string_as_an_internal_error() {
    // A `config.db` that `db::database_file` cannot parse is a server misconfiguration, not a
    // caller mistake: it surfaces as an opaque `AppError::Internal`, never the in-memory 422.
    let mut state = initialized_state().await;
    state.config = std::sync::Arc::new(crate::config::Config {
        db: "sqlite://a.db?bogus=1".into(),
        ..crate::config::Config::default()
    });
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;

    let res = admin.post("/api/admin/backup").await;
    res.assert_status(StatusCode::INTERNAL_SERVER_ERROR);
    assert!(
        !res.text().contains("file-backed database"),
        "a malformed db string must not be reported as the in-memory case; body: {}",
        res.text()
    );
}

/// Gives `state` a real, retaining trash inside `tmp`, so a deleted backup is observable there.
fn with_retaining_trash(state: &mut AppState, tmp: &tempfile::TempDir) {
    state.trash = Arc::new(crate::trash::Trash::new(
        tmp.path().join("trash"),
        crate::trash::TrashRetention::default(),
    ));
}

/// Creates one backup through the route and returns its id, spacing the calls so ids differ.
async fn post_backup(admin: &axum_test::TestServer) -> String {
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    admin.post("/api/admin/backup").await.assert_status_ok();
    let listing: serde_json::Value = admin.get("/api/admin/backups").await.json();
    listing["entries"][0]["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn every_backup_route_is_admin_only() {
    let (state, tmp) = file_backed_state().await;
    seed_admin(&state, "root").await;
    seed_user(&state, "pleb").await;
    let admin = login_server(&state, "root").await;
    let user = login_server(&state, "pleb").await;
    let id = post_backup(&admin).await;

    user.get("/api/admin/backups")
        .await
        .assert_status(StatusCode::FORBIDDEN);
    user.post("/api/admin/backups/prune")
        .await
        .assert_status(StatusCode::FORBIDDEN);
    user.delete(&format!("/api/admin/backups/{id}"))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    user.post(&format!("/api/admin/backups/{id}/restore"))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    // The refused restore stopped nothing and wrote no marker.
    assert!(!*state.ws.shutdown.borrow());
    assert!(!tmp.path().join("restore-pending.json").exists());
}

#[tokio::test]
async fn backup_list_returns_newest_first_with_policy_and_root() {
    let (mut state, tmp) = file_backed_state().await;
    state.config = Arc::new(crate::config::Config {
        backup_keep_last: Some(9),
        ..(*state.config).clone()
    });
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;
    let first = post_backup(&admin).await;
    let second = post_backup(&admin).await;
    assert_ne!(first, second);

    let listing: serde_json::Value = admin.get("/api/admin/backups").await.json();
    assert_eq!(listing["entries"][0]["id"], second.as_str());
    assert_eq!(listing["entries"][1]["id"], first.as_str());
    assert_eq!(listing["entries"][0]["manifest"]["kind"], "manual");
    assert!(listing["entries"][0]["total_bytes"].as_u64().unwrap() > 0);
    assert_eq!(listing["policy"]["keep_last"], 9);
    assert!(listing["policy"]["keep_days"].is_null());
    assert_eq!(
        listing["root"],
        tmp.path().join("backups").to_string_lossy().as_ref()
    );
}

#[tokio::test]
async fn backup_list_reports_a_failed_restore_marker() {
    let (state, tmp) = file_backed_state().await;
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;

    let none: serde_json::Value = admin.get("/api/admin/backups").await.json();
    assert!(none["restore_failed"].is_null());

    std::fs::write(
        tmp.path().join("restore-failed.json"),
        r#"{"id":"backup-7","requested_at_ms":42,"error":"copy failed"}"#,
    )
    .unwrap();
    let listing: serde_json::Value = admin.get("/api/admin/backups").await.json();
    assert_eq!(listing["restore_failed"]["id"], "backup-7");
    assert_eq!(listing["restore_failed"]["requested_at_ms"], 42);
    assert_eq!(listing["restore_failed"]["error"], "copy failed");

    // An unparsable marker never breaks the list.
    std::fs::write(tmp.path().join("restore-failed.json"), "not json").unwrap();
    let broken: serde_json::Value = admin.get("/api/admin/backups").await.json();
    assert!(broken["restore_failed"].is_null());
}

#[tokio::test]
async fn backup_dismissing_the_failed_restore_marker_trashes_it_and_is_idempotent() {
    let (mut state, tmp) = file_backed_state().await;
    with_retaining_trash(&mut state, &tmp);
    seed_admin(&state, "root").await;
    seed_user(&state, "pleb").await;
    let admin = login_server(&state, "root").await;
    let user = login_server(&state, "pleb").await;
    let marker = tmp.path().join("restore-failed.json");
    std::fs::write(
        &marker,
        r#"{"id":"backup-7","requested_at_ms":42,"error":"copy failed"}"#,
    )
    .unwrap();

    user.delete("/api/admin/backups/restore-failed")
        .await
        .assert_status(StatusCode::FORBIDDEN);
    assert!(marker.exists(), "a refused dismissal leaves the marker");
    assert!(state.trash.list().unwrap().is_empty());

    admin
        .delete("/api/admin/backups/restore-failed")
        .await
        .assert_status(StatusCode::NO_CONTENT);
    assert!(!marker.exists());
    assert_eq!(state.trash.list().unwrap().len(), 1, "moved, not deleted");
    let listing: serde_json::Value = admin.get("/api/admin/backups").await.json();
    assert!(listing["restore_failed"].is_null());

    admin
        .delete("/api/admin/backups/restore-failed")
        .await
        .assert_status(StatusCode::NO_CONTENT);
    assert_eq!(state.trash.list().unwrap().len(), 1);
}

#[tokio::test]
async fn delete_moves_the_backup_into_the_trash_and_unknown_ids_are_404() {
    let (mut state, tmp) = file_backed_state().await;
    with_retaining_trash(&mut state, &tmp);
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;
    let id = post_backup(&admin).await;

    admin
        .delete("/api/admin/backups/missing")
        .await
        .assert_status(StatusCode::NOT_FOUND);
    admin
        .delete("/api/admin/backups/has.dot")
        .await
        .assert_status(StatusCode::NOT_FOUND);
    admin
        .delete(&format!("/api/admin/backups/{id}"))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    let listing: serde_json::Value = admin.get("/api/admin/backups").await.json();
    assert!(listing["entries"].as_array().unwrap().is_empty());
    assert_eq!(state.trash.list().unwrap().len(), 1);
}

#[tokio::test]
async fn a_new_backup_prunes_down_to_the_configured_count() {
    let (mut state, tmp) = file_backed_state().await;
    with_retaining_trash(&mut state, &tmp);
    state.config = Arc::new(crate::config::Config {
        backup_keep_last: Some(2),
        ..(*state.config).clone()
    });
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;
    let mut ids = Vec::new();
    for _ in 0..3 {
        ids.push(post_backup(&admin).await);
    }
    let listing: serde_json::Value = admin.get("/api/admin/backups").await.json();
    let listed: Vec<&str> = listing["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["id"].as_str().unwrap())
        .collect();
    assert_eq!(listed, [ids[2].as_str(), ids[1].as_str()]);
    assert_eq!(state.trash.list().unwrap().len(), 1);
}

#[tokio::test]
async fn the_prune_route_applies_the_policy_now() {
    let (mut state, tmp) = file_backed_state().await;
    with_retaining_trash(&mut state, &tmp);
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;
    let oldest = post_backup(&admin).await;
    let middle = post_backup(&admin).await;
    let newest = post_backup(&admin).await;

    // No policy: nothing is removed.
    let none: serde_json::Value = admin.post("/api/admin/backups/prune").await.json();
    assert!(none["removed"].as_array().unwrap().is_empty());

    state.config = Arc::new(crate::config::Config {
        backup_keep_last: Some(1),
        ..(*state.config).clone()
    });
    let admin = login_server(&state, "root").await;
    let result: serde_json::Value = admin.post("/api/admin/backups/prune").await.json();
    let mut removed: Vec<String> = result["removed"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    removed.sort();
    let mut expected = vec![oldest, middle];
    expected.sort();
    assert_eq!(removed, expected);
    let listing: serde_json::Value = admin.get("/api/admin/backups").await.json();
    assert_eq!(listing["entries"][0]["id"], newest.as_str());
    assert_eq!(listing["entries"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn restore_takes_a_pre_restore_backup_writes_the_marker_and_requests_shutdown() {
    let (state, tmp) = file_backed_state().await;
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;
    let target = post_backup(&admin).await;
    assert!(!*state.ws.shutdown.borrow());

    let res = admin
        .post(&format!("/api/admin/backups/{target}/restore"))
        .await;
    res.assert_status_ok();
    let staged: serde_json::Value = res.json();
    assert_eq!(staged["staged"], true);
    let pre_id = staged["pre_restore_id"].as_str().unwrap().to_string();
    assert_ne!(pre_id, target);

    let marker: serde_json::Value =
        serde_json::from_slice(&std::fs::read(tmp.path().join("restore-pending.json")).unwrap())
            .unwrap();
    assert_eq!(marker["id"], target.as_str());
    assert!(marker["requested_at_ms"].as_u64().unwrap() > 0);
    assert!(!tmp.path().join("restore-pending.json.tmp").exists());
    assert!(
        *state.ws.shutdown.borrow(),
        "the server must be told to stop"
    );

    let listing = crate::backup::catalog::list_backups(&tmp.path().join("backups"));
    let pre = listing.iter().find(|e| e.id == pre_id).unwrap();
    assert_eq!(pre.manifest.kind, crate::backup::BackupKind::PreRestore);
    assert_eq!(
        pre.manifest.note.as_deref(),
        Some(format!("before restoring {target}").as_str())
    );
}

/// The safety backup a restore takes must not prune the backup being restored. Fails if
/// `create_in_app_backup` prunes after a `PreRestore` backup: with `backup_keep_last = 2` the
/// pre-restore backup and the newer one are kept and the older restore target is trashed.
#[tokio::test]
async fn restoring_the_oldest_backup_under_a_retention_limit_keeps_it_for_the_next_start() {
    let (mut state, tmp) = file_backed_state().await;
    with_retaining_trash(&mut state, &tmp);
    state.config = Arc::new(crate::config::Config {
        backup_keep_last: Some(2),
        ..(*state.config).clone()
    });
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;
    let oldest = post_backup(&admin).await;
    let _newer = post_backup(&admin).await;

    admin
        .post(&format!("/api/admin/backups/{oldest}/restore"))
        .await
        .assert_status_ok();

    let listing = crate::backup::catalog::list_backups(&tmp.path().join("backups"));
    assert!(
        listing.iter().any(|e| e.id == oldest),
        "the restore target survives the safety backup"
    );
    assert!(state.trash.list().unwrap().is_empty());
}

#[tokio::test]
async fn restore_of_an_unknown_id_changes_nothing() {
    let (state, tmp) = file_backed_state().await;
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;
    let only = post_backup(&admin).await;

    admin
        .post("/api/admin/backups/missing/restore")
        .await
        .assert_status(StatusCode::NOT_FOUND);
    assert!(!tmp.path().join("restore-pending.json").exists());
    assert!(!*state.ws.shutdown.borrow());
    let listing = crate::backup::catalog::list_backups(&tmp.path().join("backups"));
    assert_eq!(listing.len(), 1);
    assert_eq!(listing[0].id, only);
}

#[tokio::test]
async fn timed_serve_with_returns_once_the_server_requests_its_own_shutdown() {
    let state = initialized_state().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let ws = state.ws.clone();
    let serve = tokio::spawn(serve_with(
        listener,
        state,
        std::future::pending::<()>(),
        conn_serve::ConnLimits::default(),
    ));
    ws.trigger_shutdown();
    let outcome = tokio::time::timeout(std::time::Duration::from_secs(20), serve)
        .await
        .expect("serve_with must stop after trigger_shutdown")
        .unwrap();
    assert!(outcome.is_ok());
}

#[tokio::test]
async fn security_response_headers_are_set_on_every_response_without_hsts_by_default() {
    let server = fresh_server().await;
    let res = server.get("/health").await;
    res.assert_status_ok();
    assert_eq!(res.header(axum::http::header::X_FRAME_OPTIONS), "DENY");
    assert_eq!(
        res.header(axum::http::header::X_CONTENT_TYPE_OPTIONS),
        "nosniff"
    );
    assert_eq!(
        res.header(axum::http::header::REFERRER_POLICY),
        "same-origin"
    );
    // HSTS is opt-in (`Config.hsts_max_age_secs`): absent by default.
    assert!(res
        .maybe_header(axum::http::header::STRICT_TRANSPORT_SECURITY)
        .is_none());
}

/// Build a `test_state()`-shaped state (uninitialized repo, one seeded user) whose `Config` is
/// `mutate`d before the router is built, then log in and return the raw `set-cookie` header
/// value — exercises the real `session_layer(&repo, &config)` construction inside `router`.
/// The axum-test mock transport carries no `ConnectInfo`, so every request here is plain HTTP;
/// the per-scheme flavours are exercised in `scheme::tests`.
async fn login_set_cookie_header(mutate: impl FnOnce(&mut crate::config::Config)) -> String {
    let mut cfg = crate::config::Config::default();
    mutate(&mut cfg);
    let mut state = test_state().await;
    state.config = std::sync::Arc::new(cfg);
    state
        .initialized
        .store(true, std::sync::atomic::Ordering::Relaxed);
    state
        .repo
        .create_user(
            "u",
            Some(&hash_password("pw").unwrap()),
            ServerRole::User,
            0,
        )
        .await
        .unwrap();
    let server = axum_test::TestServer::builder()
        .build(router(state).await)
        .unwrap();
    let res = server
        .post("/api/login")
        .json(&serde_json::json!({ "username": "u", "password": "pw" }))
        .await;
    res.assert_status(axum::http::StatusCode::NO_CONTENT);
    res.header(axum::http::header::SET_COOKIE)
        .to_str()
        .unwrap()
        .to_string()
}

#[tokio::test]
async fn session_cookie_is_not_secure_on_a_plain_loopback_bind() {
    let set_cookie = login_set_cookie_header(|_| {}).await;
    assert!(
        !set_cookie.to_ascii_lowercase().contains("secure"),
        "unexpected Secure attribute: {set_cookie}"
    );
    assert!(set_cookie.starts_with("sc_sid="), "{set_cookie}");
}

#[tokio::test]
async fn session_cookie_is_not_secure_on_a_plain_non_loopback_bind() {
    // LAN play: browsers refuse to store a `Secure` cookie set over plain HTTP from a
    // non-loopback origin, so a plain-HTTP request never gets a `Secure` cookie.
    let set_cookie = login_set_cookie_header(|cfg| cfg.bind = "0.0.0.0:30000".into()).await;
    assert!(
        !set_cookie.to_ascii_lowercase().contains("secure"),
        "unexpected Secure attribute: {set_cookie}"
    );
}

#[tokio::test]
async fn a_compressed_response_carries_vary_accept_encoding() {
    let server = fresh_server().await;
    let res = server
        .get("/")
        .add_header(axum::http::header::ACCEPT_ENCODING, "gzip")
        .await;
    res.assert_status_ok();
    // The embedded SPA index is real built HTML, comfortably over the default 32-byte
    // compression floor, and `text/html` is not excluded by `AssetAndWsSafePredicate`.
    assert_eq!(
        res.header(axum::http::header::CONTENT_ENCODING)
            .to_str()
            .unwrap(),
        "gzip",
        "expected the response to actually be compressed for this assertion to be meaningful"
    );
    assert_eq!(
        res.header(axum::http::header::VARY).to_str().unwrap(),
        "accept-encoding",
        "a cache must know a compressed response varies by Accept-Encoding"
    );
}

#[tokio::test]
async fn timed_write_barrier_blocks_asset_writes_while_backup_holds_it() {
    let barrier = std::sync::Arc::new(tokio::sync::RwLock::<()>::new(()));
    let quiesce = barrier.write().await; // backup in progress
    let b2 = barrier.clone();
    let attempt = tokio::spawn(async move {
        let _w = b2.read().await; // the asset write's guard
        true
    });
    tokio::task::yield_now().await;
    assert!(
        !attempt.is_finished(),
        "asset write must wait behind the quiesce"
    );
    drop(quiesce);
    assert!(
        tokio::time::timeout(std::time::Duration::from_secs(1), attempt)
            .await
            .unwrap()
            .unwrap()
    );
}

/// `serve` takes its no-progress window from `Config::egress_window_secs`, as `serve_with`'s
/// callers do through `ConnLimits::for_config`. A window of zero is rejected by
/// `serve_router`, so a panic there proves the configured key reached it; a `serve` that ignored
/// the key would run on the default window and return.
#[tokio::test]
async fn serve_honours_the_configured_egress_window() {
    let mut state = test_state().await;
    state.config = Arc::new(Config {
        egress_window_secs: 0,
        ..Config::default()
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let limits = conn_serve::ConnLimits::for_config(&state.config);
    let outcome = tokio::spawn(serve_with(listener, state, async {}, limits)).await;
    let err = outcome.expect_err("serve ran on a window other than the configured one");
    assert!(err.is_panic(), "{err:?}");
}

/// An initialized state whose trash keeps what it receives, rooted in a fresh temp dir, plus three
/// discarded files (oldest `a.bin`, then `b.bin`, newest `c.bin`), their entry ids newest first,
/// and the dir guard.
async fn state_with_trashed_files() -> (AppState, tempfile::TempDir, Vec<String>) {
    let tmp = tempfile::tempdir().unwrap();
    let mut state = initialized_state().await;
    state.trash = Arc::new(crate::trash::Trash::new(
        tmp.path().join("trash"),
        crate::trash::TrashRetention::default(),
    ));
    for name in ["a.bin", "b.bin", "c.bin"] {
        let file = tmp.path().join(name);
        std::fs::write(&file, name.as_bytes()).unwrap();
        state.trash.discard_sync(&file).unwrap();
        // Distinct millisecond stamps so the newest-first order is unambiguous.
        std::thread::sleep(std::time::Duration::from_millis(3));
    }
    let ids = state
        .trash
        .list()
        .unwrap()
        .into_iter()
        .map(|e| e.id)
        .collect();
    (state, tmp, ids)
}

#[tokio::test]
async fn trash_routes_are_admin_only() {
    let (state, _tmp, ids) = state_with_trashed_files().await;
    seed_admin(&state, "root").await;
    seed_user(&state, "pleb").await;
    let user = login_server(&state, "pleb").await;
    let anon = anon_server(&state).await;

    for (server, want) in [
        (&user, StatusCode::FORBIDDEN),
        (&anon, StatusCode::UNAUTHORIZED),
    ] {
        server.get("/api/admin/trash").await.assert_status(want);
        server
            .post("/api/admin/trash/empty")
            .await
            .assert_status(want);
        server
            .delete(&format!("/api/admin/trash/{}", ids[0]))
            .await
            .assert_status(want);
    }
    // Nothing was removed by the rejected calls.
    assert_eq!(state.trash.list().unwrap().len(), 3);
}

#[tokio::test]
async fn list_trash_returns_entries_newest_first_with_their_manifest_fields() {
    let (state, _tmp, ids) = state_with_trashed_files().await;
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;

    let res = admin.get("/api/admin/trash").await;
    res.assert_status_ok();
    let body: Vec<serde_json::Value> = res.json();
    let listed: Vec<&str> = body.iter().map(|e| e["id"].as_str().unwrap()).collect();
    assert_eq!(listed, ids.iter().map(String::as_str).collect::<Vec<_>>());
    assert!(body[0]["original_path"]
        .as_str()
        .unwrap()
        .ends_with("c.bin"));
    assert_eq!(body[0]["kind"], "file");
    assert_eq!(body[0]["size_bytes"], 5);
    assert!(body[0]["trashed_at_ms"].as_u64().unwrap() > 0);
}

#[tokio::test]
async fn list_trash_pages_by_cursor_and_clamps_limit() {
    let (state, _tmp, ids) = state_with_trashed_files().await;
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;

    let first: Vec<serde_json::Value> = admin.get("/api/admin/trash?limit=2").await.json();
    assert_eq!(first.len(), 2);
    assert_eq!(first[1]["id"], ids[1]);
    let second: Vec<serde_json::Value> = admin
        .get(&format!("/api/admin/trash?limit=2&before={}", ids[1]))
        .await
        .json();
    assert_eq!(second.len(), 1);
    assert_eq!(second[0]["id"], ids[2]);
    // A limit of zero is clamped up to one entry, never rejected.
    let one: Vec<serde_json::Value> = admin.get("/api/admin/trash?limit=0").await.json();
    assert_eq!(one.len(), 1);
    // A cursor whose entry is gone still pages from its position.
    admin
        .delete(&format!("/api/admin/trash/{}", ids[1]))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    let after_gone: Vec<serde_json::Value> = admin
        .get(&format!("/api/admin/trash?before={}", ids[1]))
        .await
        .json();
    assert_eq!(after_gone.len(), 1);
    assert_eq!(after_gone[0]["id"], ids[2]);
    admin
        .get("/api/admin/trash?before=..%2Fx")
        .await
        .assert_status(StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn delete_trash_entry_removes_only_that_entry_and_a_second_delete_is_not_found() {
    let (state, _tmp, ids) = state_with_trashed_files().await;
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;

    admin
        .delete(&format!("/api/admin/trash/{}", ids[1]))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    let left: Vec<String> = state
        .trash
        .list()
        .unwrap()
        .into_iter()
        .map(|e| e.id)
        .collect();
    assert_eq!(left, vec![ids[0].clone(), ids[2].clone()]);
    admin
        .delete(&format!("/api/admin/trash/{}", ids[1]))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    admin
        .delete("/api/admin/trash/not-an-entry-id")
        .await
        .assert_status(StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn empty_trash_removes_every_entry_and_reports_the_totals() {
    let (state, _tmp, _ids) = state_with_trashed_files().await;
    seed_admin(&state, "root").await;
    let admin = login_server(&state, "root").await;

    let res = admin.post("/api/admin/trash/empty").await;
    res.assert_status_ok();
    let body: serde_json::Value = res.json();
    assert_eq!(body["entries"], 3);
    assert_eq!(body["bytes"], 15);
    assert!(state.trash.list().unwrap().is_empty());
    let again: serde_json::Value = admin.post("/api/admin/trash/empty").await.json();
    assert_eq!(again["entries"], 0);
}

#[tokio::test]
async fn setup_refuses_a_short_admin_password_naming_the_password_field() {
    let server = fresh_server().await;
    let res = server
        .post("/api/setup")
        .json(&serde_json::json!({ "username": "admin", "password": "elevenchars" }))
        .await;
    res.assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    let body: serde_json::Value = res.json();
    assert_eq!(body["field"], "password");
    assert_eq!(body["error"], "password must be at least 12 characters");

    // A bad username names its own field.
    let res = server
        .post("/api/setup")
        .json(&serde_json::json!({ "username": "ab", "password": "twelve-chars" }))
        .await;
    res.assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    let body: serde_json::Value = res.json();
    assert_eq!(body["field"], "username");

    server
        .post("/api/setup")
        .json(&serde_json::json!({ "username": "admin", "password": "twelve-chars" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn create_user_with_an_admin_role_needs_twelve_characters_and_a_player_needs_eight() {
    let f = user_routes_fixture().await;
    f.admin
        .post("/api/users")
        .json(&serde_json::json!({
            "username": "short-admin", "password": "elevenchars", "server_role": "admin"
        }))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    f.admin
        .post("/api/users")
        .json(&serde_json::json!({
            "username": "eleven-player", "password": "elevenchars", "server_role": "user"
        }))
        .await
        .assert_status(StatusCode::OK);
}

#[tokio::test]
async fn an_admin_changing_their_own_password_needs_twelve_characters() {
    let state = initialized_state().await;
    seed_admin(&state, "root").await;
    let root = login_server(&state, "root").await;
    let current = "pw";
    root.post("/api/account/password")
        .json(&serde_json::json!({ "current_password": current, "new_password": "elevenchars" }))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    root.post("/api/account/password")
        .json(&serde_json::json!({ "current_password": current, "new_password": "twelve-chars" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn resetting_an_admins_password_needs_twelve_characters_but_a_players_needs_eight() {
    let state = initialized_state().await;
    let admin_id = seed_admin(&state, "second").await;
    let player_id = seed_user(&state, "target").await;
    seed_admin(&state, "root").await;
    let root = login_server(&state, "root").await;
    root.post(&format!("/api/users/{admin_id}/password"))
        .json(&serde_json::json!({ "password": "elevenchars" }))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    root.post(&format!("/api/users/{player_id}/password"))
        .json(&serde_json::json!({ "password": "elevenchars" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);
}

#[test]
fn the_password_policy_floor_is_twelve_for_an_admin_and_eight_otherwise() {
    use crate::http::routes::validate_password_policy;
    assert!(validate_password_policy("elevenchars", true).is_err());
    assert!(validate_password_policy("twelve-chars", true).is_ok());
    assert!(validate_password_policy("eightchr", false).is_ok());
    assert!(validate_password_policy("sevench", false).is_err());
}
