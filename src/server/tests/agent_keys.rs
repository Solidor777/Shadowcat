//! Agent keys over HTTP: which calls a key opens, which it never opens, and when it stops working.

use reqwest::{Client, Method, StatusCode};
use shadowcat::auth::role::ServerRole;
use shadowcat::data::document::WorldRole;
use shadowcat_test_support::{self as common, Harness};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use uuid::Uuid;

/// The answer to one call: its status and its body.
type Answer = (StatusCode, String);

/// Calls `path` with `key` and no cookie.
async fn call(h: &Harness, method: Method, path: &str, key: &str) -> Answer {
    let request = Client::new().request(method, format!("http://{}{path}", h.addr));
    answer(request.bearer_auth(key)).await
}

/// Sends a request and reads the answer.
async fn answer(request: reqwest::RequestBuilder) -> Answer {
    let res = request.send().await.unwrap();
    (res.status(), res.text().await.unwrap())
}

/// Reads the harness world with `key`.
async fn read_world(h: &Harness, key: &str) -> Answer {
    let path = format!("/api/worlds/{}/snapshot", h.world);
    call(h, Method::GET, &path, key).await
}

/// Makes a key from the login `cookie`.
async fn key_of(h: &Harness, cookie: &str) -> String {
    let made = Client::new()
        .post(format!("http://{}/api/me/agent-keys", h.addr))
        .header("cookie", cookie)
        .json(&serde_json::json!({ "label": "laptop" }));
    let (status, body) = answer(made).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let made: serde_json::Value = serde_json::from_str(&body).unwrap();
    made["key"].as_str().unwrap().to_string()
}

/// A server admin who has joined no world, logged in: the login cookie.
async fn add_admin(h: &Harness) -> String {
    let hash = shadowcat::auth::password::hash_password("pw").unwrap();
    h.repo
        .create_user("boss", Some(&hash), ServerRole::Admin, 0)
        .await
        .unwrap();
    let login = Client::new()
        .post(format!("http://{}/api/login", h.addr))
        .json(&serde_json::json!({ "username": "boss", "password": "pw" }));
    let res = login.send().await.unwrap();
    let cookie = res.headers()["set-cookie"].to_str().unwrap();
    cookie.split(';').next().unwrap().to_string()
}

/// `key` with another secret of the same length.
fn with_wrong_secret(key: &str) -> String {
    let (id, _) = key.rsplit_once('_').unwrap();
    format!("{id}_{}", "0".repeat(64))
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wrong_key_is_refused() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    assert_eq!(read_world(&h, &key).await.0, StatusCode::OK);

    let wrong = read_world(&h, &with_wrong_secret(&key)).await;
    assert_eq!(wrong.0, StatusCode::UNAUTHORIZED);
    let unknown = format!("sck_{}_{}", Uuid::new_v4().simple(), "0".repeat(64));
    assert_eq!(read_world(&h, &unknown).await, wrong);
    for malformed in ["sck_nonsense", "nonsense"] {
        assert_eq!(read_world(&h, malformed).await, wrong);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_player_reaches_no_backup() {
    let h = common::spawn().await;
    let (_, login) = h.add_player("pl").await;
    let world = format!("http://{}/api/worlds/{}", h.addr, h.world);
    let item = Uuid::new_v4();
    let scope = serde_json::json!({ "scope": { "kind": "world" } });
    let calls = [
        (Method::POST, "backups".to_string(), Some(scope)),
        (Method::GET, "backups".to_string(), None),
        (Method::GET, "backup-types".to_string(), None),
        (Method::GET, format!("backups/{item}/documents"), None),
        (
            Method::GET,
            format!("backups/{item}/documents/{item}"),
            None,
        ),
        (
            Method::PATCH,
            format!("backups/{item}"),
            Some(serde_json::json!({})),
        ),
        (
            Method::POST,
            format!("backups/{item}/restore"),
            Some(serde_json::json!({})),
        ),
        (Method::DELETE, format!("backups/{item}"), None),
    ];
    for (method, path, body) in calls {
        let mut request = Client::new()
            .request(method.clone(), format!("{world}/{path}"))
            .header("cookie", &login);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let (status, _) = answer(request).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{method} {path}");
    }
}

/// A key of someone who runs a world of their own and is a player in the harness world.
async fn key_of_another_gm(h: &Harness) -> String {
    let (other, login) = h.add_player("second-gm").await;
    let theirs = h.repo.create_world_owned("other", other, 0).await.unwrap();
    let key = key_of(h, &login).await;
    let path = format!("/api/worlds/{}/snapshot", theirs.id);
    assert_eq!(call(h, Method::GET, &path, &key).await.0, StatusCode::OK);
    key
}

/// Checks that the key of the harness GM reads `/api/{kind}/{id}`, and that the key of another GM gets
/// the same answer for it as for an id that nothing has.
async fn only_its_own_world(h: &Harness, kind: &str, id: Uuid) {
    let path = |id: Uuid| format!("/api/{kind}/{id}");
    let own = key_of(h, &h.cookie).await;
    assert_eq!(
        call(h, Method::GET, &path(id), &own).await.0,
        StatusCode::OK
    );
    let foreign = key_of_another_gm(h).await;
    let refused = call(h, Method::GET, &path(id), &foreign).await;
    assert_eq!(refused.0, StatusCode::FORBIDDEN);
    let nothing = call(h, Method::GET, &path(Uuid::new_v4()), &foreign).await;
    assert_eq!(nothing, refused);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_key_reads_the_documents_of_its_own_world_only() {
    let h = common::spawn().await;
    let id = Uuid::new_v4();
    let note = serde_json::json!({
        "id": id,
        "scope": { "kind": "world", "world_id": h.world },
        "doc_type": "note",
        "schema_version": 1,
        "engine": { "source": "The bridge is out." },
        "system": {},
        "permissions": { "default": "observer", "users": {}, "property_overrides": {} },
        "created_at": 0,
        "updated_at": 0,
    });
    let url = format!("http://{}/api/worlds/{}/documents", h.addr, h.world);
    let made = answer(h.client.post(url).json(&note)).await;
    assert_eq!(made.0, StatusCode::OK, "{}", made.1);
    only_its_own_world(&h, "documents", id).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_key_reads_the_assets_of_its_own_world_only() {
    let h = common::spawn().await;
    let sent = h.upload("map.png", "image/png", common::PNG_1X1.to_vec());
    let made: serde_json::Value = sent.await.json().await.unwrap();
    let id = made["id"].as_str().unwrap().parse().unwrap();
    only_its_own_world(&h, "assets", id).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_revoked_key_is_refused() {
    let h = common::spawn().await;
    let keys = format!("http://{}/api/me/agent-keys", h.addr);
    let body = serde_json::json!({ "label": "laptop" });
    let made = h.client.post(&keys).json(&body).send().await.unwrap();
    let made: serde_json::Value = made.json().await.unwrap();
    let key = made["key"].as_str().unwrap();
    assert_eq!(read_world(&h, key).await.0, StatusCode::OK);

    let one = format!("{keys}/{}", made["id"].as_str().unwrap());
    let (_, player) = h.add_player("p").await;
    let by_other = Client::new().delete(&one).header("cookie", player);
    assert_eq!(answer(by_other).await.0, StatusCode::NOT_FOUND);
    assert_eq!(read_world(&h, key).await.0, StatusCode::OK);

    let by_owner = answer(h.client.delete(&one)).await;
    assert_eq!(by_owner.0, StatusCode::NO_CONTENT);
    assert_eq!(read_world(&h, key).await.0, StatusCode::UNAUTHORIZED);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_password_change_revokes_every_key() {
    let h = common::spawn().await;
    let (other, others_login) = h.add_player("second-gm").await;
    let gm = WorldRole::Gm;
    h.repo.upsert_member(h.world, other, gm).await.unwrap();
    let others = key_of(&h, &others_login).await;
    let mine = [key_of(&h, &h.cookie).await, key_of(&h, &h.cookie).await];

    let url = format!("http://{}/api/account/password", h.addr);
    let body =
        serde_json::json!({ "current_password": "pw", "new_password": "mock-new-password-1" });
    let changed = answer(h.client.post(url).json(&body)).await;
    assert_eq!(changed.0, StatusCode::NO_CONTENT, "{}", changed.1);
    for key in &mine {
        assert_eq!(read_world(&h, key).await.0, StatusCode::UNAUTHORIZED);
    }
    assert_eq!(read_world(&h, &others).await.0, StatusCode::OK);

    // An admin sets the other GM's password.
    let reset = Client::new()
        .post(format!("http://{}/api/users/{other}/password", h.addr))
        .header("cookie", add_admin(&h).await)
        .json(&serde_json::json!({ "password": "mock-new-password-2" }));
    assert_eq!(answer(reset).await.0, StatusCode::NO_CONTENT);
    assert_eq!(read_world(&h, &others).await.0, StatusCode::UNAUTHORIZED);
}

/// The server asks for the body (`100 Continue`) once it has checked the login, so the password
/// changes exactly between that check and the insert.
#[tokio::test(flavor = "multi_thread")]
async fn a_key_asked_for_before_a_password_change_is_not_made_after_it() {
    let h = common::spawn().await;
    let mut stream = BufReader::new(TcpStream::connect(&h.addr).await.unwrap());
    let body = r#"{"label":"laptop"}"#;
    let head = format!(
        "POST /api/me/agent-keys HTTP/1.1\r\nhost: {}\r\ncookie: {}\r\n\
         content-type: application/json\r\ncontent-length: {}\r\n\
         expect: 100-continue\r\nconnection: close\r\n\r\n",
        h.addr,
        h.cookie,
        body.len()
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    let mut line = String::new();
    stream.read_line(&mut line).await.unwrap();
    assert!(line.starts_with("HTTP/1.1 100"), "{line}");

    h.repo.set_user_password(h.user, "mock-hash").await.unwrap();
    stream.write_all(body.as_bytes()).await.unwrap();
    let mut rest = String::new();
    stream.read_to_string(&mut rest).await.unwrap();
    assert!(rest.trim_start().starts_with("HTTP/1.1 401"), "{rest}");
    assert!(h.repo.list_agent_keys(h.user).await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_key_of_a_player_is_refused() {
    let h = common::spawn().await;
    let (_, player) = h.add_player("p").await;
    let key = key_of(&h, &player).await;
    assert_eq!(read_world(&h, &key).await.0, StatusCode::FORBIDDEN);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_key_stops_working_when_its_gm_is_demoted() {
    let h = common::spawn().await;
    let (second, login) = h.add_player("second-gm").await;
    let key = key_of(&h, &login).await;
    for (role, status) in [
        (WorldRole::Gm, StatusCode::OK),
        (WorldRole::Player, StatusCode::FORBIDDEN),
    ] {
        h.repo.upsert_member(h.world, second, role).await.unwrap();
        assert_eq!(read_world(&h, &key).await.0, status);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_admin_key_works_in_a_world_the_admin_never_joined() {
    let h = common::spawn().await;
    let key = key_of(&h, &add_admin(&h).await).await;
    assert_eq!(read_world(&h, &key).await.0, StatusCode::OK);

    let nowhere = format!("/api/worlds/{}/snapshot", Uuid::new_v4());
    let answer = call(&h, Method::GET, &nowhere, &key).await;
    assert_eq!(answer.0, StatusCode::FORBIDDEN);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_key_opens_no_account_admin_login_or_key_route() {
    let h = common::spawn().await;
    let key = key_of(&h, &add_admin(&h).await).await;
    let export = format!("/api/worlds/{}/export", h.world);
    for (method, path) in [
        (Method::GET, "/api/me"),
        (Method::POST, "/api/account/password"),
        (Method::PUT, "/api/account/profile"),
        (Method::GET, "/api/users"),
        (Method::GET, "/api/admin/trash"),
        (Method::POST, export.as_str()),
        (Method::GET, "/api/me/agent-keys"),
        (Method::POST, "/api/me/agent-keys"),
    ] {
        let answer = call(&h, method.clone(), path, &key).await;
        assert_eq!(answer.0, StatusCode::UNAUTHORIZED, "{method} {path}");
    }
    let login = Client::new()
        .post(format!("http://{}/api/login", h.addr))
        .bearer_auth(&key)
        .json(&serde_json::json!({ "username": "u", "password": "wrong" }));
    assert_eq!(answer(login).await.0, StatusCode::UNAUTHORIZED);
}

#[tokio::test(flavor = "multi_thread")]
async fn failed_keys_are_rate_limited_per_address() {
    let h = common::spawn_with(|c| c.login_per_min_per_ip = Some(3)).await;
    let good = key_of(&h, &h.cookie).await;
    for _ in 0..3 {
        // Another id each time, so that only the address can use up its failures.
        let unknown = format!("sck_{}_{}", Uuid::new_v4().simple(), "0".repeat(64));
        let refused = read_world(&h, &unknown).await;
        assert_eq!(refused.0, StatusCode::UNAUTHORIZED);
    }
    for key in ["sck_nonsense", &good] {
        let limited = read_world(&h, key).await;
        assert_eq!(limited.0, StatusCode::TOO_MANY_REQUESTS);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn wrong_secrets_are_rate_limited_per_key() {
    let h = common::spawn_with(|c| c.login_per_min_per_identity = Some(2)).await;
    let guessed = key_of(&h, &h.cookie).await;
    let spared = key_of(&h, &h.cookie).await;
    for status in [
        StatusCode::UNAUTHORIZED,
        StatusCode::UNAUTHORIZED,
        StatusCode::TOO_MANY_REQUESTS,
    ] {
        let answer = read_world(&h, &with_wrong_secret(&guessed)).await;
        assert_eq!(answer.0, status);
    }
    assert_eq!(read_world(&h, &spared).await.0, StatusCode::OK);
}

#[tokio::test(flavor = "multi_thread")]
async fn good_calls_do_not_use_up_the_failure_budget() {
    let h = common::spawn_with(|c| {
        c.login_per_min_per_ip = Some(3);
        c.login_per_min_per_identity = Some(3);
    })
    .await;
    let key = key_of(&h, &h.cookie).await;
    for _ in 0..5 {
        assert_eq!(read_world(&h, &key).await.0, StatusCode::OK);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bad_key_does_not_fall_back_to_the_cookie() {
    let h = common::spawn().await;
    let url = format!("http://{}/api/worlds/{}/snapshot", h.addr, h.world);
    let cookie_only = answer(h.client.get(&url)).await;
    assert_eq!(cookie_only.0, StatusCode::OK);
    for (header, status) in [
        ("Bearer sck_nonsense", StatusCode::UNAUTHORIZED),
        ("bearer sck_", StatusCode::UNAUTHORIZED),
        // What a proxy that signs people in can add to every call of a browser.
        ("Bearer mock-proxy-token", StatusCode::OK),
        ("Basic bW9jazptb2Nr", StatusCode::OK),
    ] {
        let both = h.client.get(&url).header("authorization", header);
        assert_eq!(answer(both).await.0, status, "{header}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_key_needs_a_label_of_1_to_64_characters() {
    let h = common::spawn().await;
    for (label, status) in [
        ("  ".to_string(), StatusCode::UNPROCESSABLE_ENTITY),
        ("é".repeat(65), StatusCode::UNPROCESSABLE_ENTITY),
        ("é".repeat(64), StatusCode::OK),
    ] {
        let request = h
            .client
            .post(format!("http://{}/api/me/agent-keys", h.addr))
            .json(&serde_json::json!({ "label": label }));
        assert_eq!(answer(request).await.0, status);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_good_call_stores_when_the_key_was_used() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let used = || async { h.repo.list_agent_keys(h.user).await.unwrap()[0].last_used_at };
    read_world(&h, &with_wrong_secret(&key)).await;
    assert_eq!(used().await, None);
    read_world(&h, &key).await;
    assert!(used().await.is_some());
}

/// The mark comes with the first call of a key, a late tab finds it in its `welcome`, and it goes
/// with the key.
#[tokio::test(flavor = "multi_thread")]
async fn timed_a_program_at_work_shows_on_the_roster() {
    let h = common::spawn().await;
    let (_, player) = h.add_player("p").await;
    let mut tab = h.connect_as(&player).await;
    let welcome = common::drain_until_type(&mut tab, "welcome").await;
    assert_eq!(welcome["agent_users"], serde_json::json!([]));

    let gm = h.user.to_string();
    let key = key_of(&h, &h.cookie).await;
    assert_eq!(read_world(&h, &key).await.0, StatusCode::OK);
    let came = common::drain_until_type(&mut tab, "agent_presence").await;
    assert_eq!(came["user"], gm.as_str());
    assert_eq!(came["connected"], true);
    let mut late = h.connect_as(&player).await;
    let welcome = common::drain_until_type(&mut late, "welcome").await;
    assert_eq!(welcome["agent_users"], serde_json::json!([gm]));
    assert!(!welcome["online_users"].to_string().contains(&gm));

    let id = h.repo.list_agent_keys(h.user).await.unwrap()[0].id;
    let one = format!("http://{}/api/me/agent-keys/{id}", h.addr);
    let gone = answer(h.client.delete(one)).await;
    assert_eq!(gone.0, StatusCode::NO_CONTENT);
    let left = common::drain_until_type(&mut tab, "agent_presence").await;
    assert_eq!(left["connected"], false);
}
