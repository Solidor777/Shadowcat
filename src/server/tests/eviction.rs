//! `ServerMsg::Evicted` delivery: per-user targeting and terminal close.
use shadowcat_test_support as common;

use common::drain_until_type;
use futures_util::{SinkExt, StreamExt};
use shadowcat::ws::protocol::ServerMsg;
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

#[tokio::test]
async fn world_delete_removes_asset_dir_and_room() {
    let h = common::spawn().await;
    let res = h
        .upload("a.png", "image/png", common::PNG_1X1.to_vec())
        .await;
    assert!(res.status().is_success(), "seed upload: {}", res.status());
    let mut ws = h.connect().await;
    drain_until_type(&mut ws, "welcome").await;

    let world_dir = h.assets_dir.join(h.world.to_string());
    assert!(
        std::fs::metadata(&world_dir).is_ok(),
        "world asset dir exists after upload"
    );

    // The seeded user is the world's GM; require_gm admits them.
    let res = h
        .client
        .delete(format!("http://{}/api/worlds/{}", h.addr, h.world))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), reqwest::StatusCode::NO_CONTENT);

    // Rows first, files second: the world's asset directory is gone.
    assert!(std::fs::metadata(&world_dir).is_err());
    // Room dropped from the registry, and re-creation is refused because the
    // world ROW is gone while the tombstone has been lifted (finish_delete ran).
    assert!(h.ws.rooms.get(h.world).is_none());
    assert!(h
        .ws
        .rooms
        .get_or_create(h.repo.as_ref(), h.world)
        .await
        .unwrap()
        .is_none());

    // The live socket received the world-wide eviction, then closed.
    let evicted = drain_until_type(&mut ws, "evicted").await;
    assert!(evicted["user"].is_null());
    assert!(
        evicted.get("reason").is_none(),
        "a deleted world names no reason: {evicted}"
    );
    let next = tokio::time::timeout(std::time::Duration::from_secs(5), ws.next())
        .await
        .expect("socket should close promptly after the evicted frame");
    match next {
        None | Some(Ok(Message::Close(_))) | Some(Err(_)) => {}
        Some(Ok(other)) => panic!("expected close after evicted frame, got {other:?}"),
    }
}

#[tokio::test]
async fn world_delete_failure_lifts_tombstone() {
    let h = common::spawn().await;
    let hash = shadowcat::auth::password::hash_password("pw").unwrap();
    h.repo
        .create_user(
            "root",
            Some(&hash),
            shadowcat::auth::role::ServerRole::Admin,
            0,
        )
        .await
        .unwrap();
    let admin = reqwest::Client::builder()
        .cookie_store(true)
        .build()
        .unwrap();
    let res = admin
        .post(format!("http://{}/api/login", h.addr))
        .json(&serde_json::json!({ "username": "root", "password": "pw" }))
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success());

    let ghost = Uuid::new_v4();
    let res = admin
        .delete(format!("http://{}/api/worlds/{ghost}", h.addr))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), reqwest::StatusCode::NOT_FOUND);

    // The failed delete tombstoned `ghost` on entry; the failure path must
    // lift it. Materialize a world under that SAME id — a leaked tombstone
    // would refuse room creation here.
    sqlx::query(
        "INSERT INTO worlds (id, name, seq, created_at, updated_at) VALUES (?, 'G', 0, 0, 0)",
    )
    .bind(ghost.to_string())
    .execute(h.repo.pool())
    .await
    .unwrap();
    assert!(h
        .ws
        .rooms
        .get_or_create(h.repo.as_ref(), ghost)
        .await
        .unwrap()
        .is_some());
    // Live worlds were never affected.
    assert!(h
        .ws
        .rooms
        .get_or_create(h.repo.as_ref(), h.world)
        .await
        .unwrap()
        .is_some());
}

#[tokio::test]
async fn user_delete_revokes_sessions_and_kicks() {
    let h = common::spawn().await;
    let (player_id, player_cookie) = h.add_player("victim").await;
    // The session is live before the deletion.
    let victim = reqwest::Client::new();
    let me = victim
        .get(format!("http://{}/api/me", h.addr))
        .header("cookie", &player_cookie)
        .send()
        .await
        .unwrap();
    assert!(me.status().is_success());
    let mut ws = h.connect_as(&player_cookie).await;
    drain_until_type(&mut ws, "welcome").await;

    // An admin performs the deletion.
    let hash = shadowcat::auth::password::hash_password("pw").unwrap();
    h.repo
        .create_user(
            "root",
            Some(&hash),
            shadowcat::auth::role::ServerRole::Admin,
            0,
        )
        .await
        .unwrap();
    let admin = reqwest::Client::builder()
        .cookie_store(true)
        .build()
        .unwrap();
    let res = admin
        .post(format!("http://{}/api/login", h.addr))
        .json(&serde_json::json!({ "username": "root", "password": "pw" }))
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success());
    let res = admin
        .delete(format!("http://{}/api/users/{player_id}", h.addr))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), reqwest::StatusCode::NO_CONTENT);

    // The cookie died inside the delete transaction.
    let me = victim
        .get(format!("http://{}/api/me", h.addr))
        .header("cookie", &player_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(me.status(), reqwest::StatusCode::UNAUTHORIZED);

    // The live socket received a TARGETED eviction, then closed.
    let evicted = drain_until_type(&mut ws, "evicted").await;
    assert_eq!(
        evicted["user"].as_str(),
        Some(player_id.to_string().as_str())
    );
    assert!(
        evicted.get("reason").is_none(),
        "a deleted account names no reason: {evicted}"
    );
    let next = tokio::time::timeout(std::time::Duration::from_secs(5), ws.next())
        .await
        .expect("socket should close promptly after the evicted frame");
    match next {
        None | Some(Ok(Message::Close(_))) | Some(Err(_)) => {}
        Some(Ok(other)) => panic!("expected close after evicted frame, got {other:?}"),
    }
}

#[tokio::test]
async fn evicted_frame_targets_and_closes() {
    let h = common::spawn().await;
    let mut ws = h.connect().await;
    drain_until_type(&mut ws, "welcome").await;

    let room = h.ws.rooms.get(h.world).expect("room exists after join");

    // Targeted at a DIFFERENT user: must not be delivered and must not close
    // this connection.
    room.broadcast_aux(ServerMsg::Evicted {
        user: Some(Uuid::new_v4()),
        reason: None,
    });
    // Targeted at nobody (world deletion): delivered to everyone, then closed.
    room.broadcast_aux(ServerMsg::Evicted {
        user: None,
        reason: None,
    });

    // The next evicted frame this connection sees must be the world-wide one —
    // a delivered targeted-at-other frame would surface here with a non-null
    // user and fail the assert.
    let evicted = drain_until_type(&mut ws, "evicted").await;
    assert!(
        evicted["user"].is_null(),
        "targeted frame leaked to a non-target: {evicted}"
    );

    // The connection terminates right after: a Close frame or stream end.
    let next = tokio::time::timeout(std::time::Duration::from_secs(5), ws.next())
        .await
        .expect("socket should close promptly after the evicted frame");
    match next {
        None | Some(Ok(Message::Close(_))) | Some(Err(_)) => {}
        Some(Ok(other)) => panic!("expected close after evicted frame, got {other:?}"),
    }
}

/// Drives one GM-side membership change against a connected player and asserts the player's open
/// socket receives a targeted eviction naming `reason` and closes, so it cannot keep acting on
/// the old role.
async fn assert_membership_change_closes_player_socket(change: &str, reason: &str) {
    let h = common::spawn().await;
    let (player_id, player_cookie) = h.add_player("MOCK_USER_A").await;
    let mut ws = h.connect_as(&player_cookie).await;
    drain_until_type(&mut ws, "welcome").await;

    let members = format!("http://{}/api/worlds/{}/members", h.addr, h.world);
    let res = if change == "remove" {
        h.client
            .delete(format!("{members}/{player_id}"))
            .send()
            .await
            .unwrap()
    } else {
        h.client
            .post(&members)
            .json(&serde_json::json!({ "user": player_id, "role": "spectator" }))
            .send()
            .await
            .unwrap()
    };
    assert_eq!(res.status(), reqwest::StatusCode::NO_CONTENT);

    let evicted = drain_until_type(&mut ws, "evicted").await;
    assert_eq!(
        evicted["user"].as_str(),
        Some(player_id.to_string().as_str())
    );
    assert_eq!(evicted["reason"].as_str(), Some(reason));
    let next = tokio::time::timeout(std::time::Duration::from_secs(5), ws.next())
        .await
        .expect("socket should close promptly after the evicted frame");
    match next {
        None | Some(Ok(Message::Close(_))) | Some(Err(_)) => {}
        Some(Ok(other)) => panic!("expected close after evicted frame, got {other:?}"),
    }
}

#[tokio::test]
async fn removing_a_member_closes_their_open_socket() {
    assert_membership_change_closes_player_socket("remove", "removed").await;
}

#[tokio::test]
async fn changing_a_members_role_closes_their_open_socket() {
    assert_membership_change_closes_player_socket("role", "role_changed").await;
}

/// The second connected player's socket stays open, and receives no eviction, while another
/// member of the same world is removed.
#[tokio::test]
async fn removing_a_member_leaves_other_members_of_the_world_connected() {
    let h = common::spawn().await;
    let (removed_id, removed_cookie) = h.add_player("MOCK_USER_A").await;
    let (_kept_id, kept_cookie) = h.add_player("MOCK_USER_B").await;
    let mut removed = h.connect_as(&removed_cookie).await;
    drain_until_type(&mut removed, "welcome").await;
    let mut kept = h.connect_as(&kept_cookie).await;
    drain_until_type(&mut kept, "welcome").await;

    let res = h
        .client
        .delete(format!(
            "http://{}/api/worlds/{}/members/{removed_id}",
            h.addr, h.world
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), reqwest::StatusCode::NO_CONTENT);
    drain_until_type(&mut removed, "evicted").await;

    assert_stays_open(&mut kept).await;
}

/// Waits briefly and fails if the socket closes or receives an `evicted` frame.
async fn assert_stays_open<S>(ws: &mut S)
where
    S: futures_util::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(500);
    loop {
        match tokio::time::timeout_at(deadline, ws.next()).await {
            Err(_) => return,
            Ok(Some(Ok(Message::Text(t)))) => {
                assert!(!t.contains("\"evicted\""), "unexpected eviction: {t}");
            }
            Ok(Some(Ok(_))) => {}
            Ok(other) => panic!("socket closed: {other:?}"),
        }
    }
}

/// Saving the role a member already has leaves them connected.
#[tokio::test]
async fn saving_a_members_current_role_leaves_them_connected() {
    let h = common::spawn().await;
    let (player_id, player_cookie) = h.add_player("MOCK_USER_A").await;
    let mut ws = h.connect_as(&player_cookie).await;
    drain_until_type(&mut ws, "welcome").await;
    let room = h.ws.rooms.get(h.world).expect("room exists after join");

    let res = h
        .client
        .post(format!("http://{}/api/worlds/{}/members", h.addr, h.world))
        .json(&serde_json::json!({ "user": player_id, "role": "player" }))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), reqwest::StatusCode::NO_CONTENT);

    assert_eq!(room.eviction_epoch(player_id), 0);
    assert_stays_open(&mut ws).await;
}

/// An intent creating one note, with intent id `n`.
fn note_intent(world: Uuid, n: u128) -> String {
    serde_json::json!({
        "type": "intent",
        "intent_id": Uuid::from_u128(n),
        "ops": [{
            "op": "create",
            "doc": {
                "id": Uuid::new_v4(),
                "scope": { "kind": "world", "world_id": world },
                "doc_type": "note",
                "schema_version": 1,
                "permissions": { "default": "none", "users": {}, "property_overrides": {},
                                 "capabilities": { "by_role": {}, "by_user": {} } },
                "engine": { "source": "x", "body": [ { "kind": "text", "text": "x" } ], "sort": 0 },
                "system": {},
                "created_at": 0,
                "updated_at": 0,
            }
        }],
    })
    .to_string()
}

/// A write sent right after a role change is never applied: the connection checks the room's
/// eviction count itself before applying a frame.
#[tokio::test]
async fn an_unread_eviction_still_stops_the_next_write() {
    let h = common::spawn().await;
    // A second GM, so the first can be demoted: the last GM cannot be.
    let (member, cookie) = h.add_player("MOCK_USER_A").await;
    let members = format!("http://{}/api/worlds/{}/members", h.addr, h.world);
    let res = h
        .client
        .post(&members)
        .json(&serde_json::json!({ "user": member, "role": "gm" }))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), reqwest::StatusCode::NO_CONTENT);
    let mut ws = h.connect_as(&cookie).await;
    drain_until_type(&mut ws, "welcome").await;
    let room = h.ws.rooms.get(h.world).expect("room exists after join");

    // Control: before any eviction this write is applied.
    let before = room.current_seq();
    ws.send(Message::text(note_intent(h.world, 1)))
        .await
        .unwrap();
    loop {
        let m = tokio::time::timeout(std::time::Duration::from_secs(5), ws.next())
            .await
            .expect("no reply to the control write")
            .unwrap()
            .unwrap();
        let v: serde_json::Value =
            serde_json::from_str(m.to_text().unwrap_or("")).unwrap_or_default();
        assert_ne!(v["type"], "reject", "the control write was refused: {v}");
        if v["type"] == "event" {
            break;
        }
    }
    assert_eq!(
        room.current_seq(),
        before + 1,
        "the control write was not applied"
    );

    // A real role change: the count rises before the request returns, so the next write meets it.
    let res = h
        .client
        .post(format!("http://{}/api/worlds/{}/members", h.addr, h.world))
        .json(&serde_json::json!({ "user": member, "role": "player" }))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), reqwest::StatusCode::NO_CONTENT);
    ws.send(Message::text(note_intent(h.world, 2)))
        .await
        .unwrap();
    loop {
        let next = tokio::time::timeout(std::time::Duration::from_secs(5), ws.next())
            .await
            .expect("the connection stayed open after an eviction");
        match next {
            None | Some(Ok(Message::Close(_))) | Some(Err(_)) => break,
            Some(Ok(_)) => {}
        }
    }
    assert_eq!(
        room.current_seq(),
        before + 1,
        "a write was applied after an eviction"
    );
}
