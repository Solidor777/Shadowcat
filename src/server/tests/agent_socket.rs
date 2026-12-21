//! The live stream opened with an agent key: what it carries, whose budget it spends, and when it
//! closes.

use futures_util::{SinkExt, StreamExt};
use reqwest::{Client, StatusCode};
use serde_json::{json, Value};
use shadowcat::data::document::WorldRole;
use shadowcat_test_support::{self as common, drain_until_event, drain_until_type, Harness};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Error, Message};
use uuid::Uuid;

type Ws =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// Makes a key from the login `cookie`: its id and the key.
async fn key_of(h: &Harness, cookie: &str) -> (Uuid, String) {
    let made = Client::new()
        .post(format!("http://{}/api/me/agent-keys", h.addr))
        .header("cookie", cookie)
        .json(&json!({ "label": "laptop" }));
    let made: Value = made.send().await.unwrap().json().await.unwrap();
    let id = made["id"].as_str().unwrap().parse().unwrap();
    (id, made["key"].as_str().unwrap().to_string())
}

/// Opens the stream of the harness world with `key` and no cookie.
async fn open(h: &Harness, key: &str) -> Result<Ws, Box<Error>> {
    let url = format!("ws://{}/ws?world={}", h.addr, h.world);
    let mut request = url.into_client_request().unwrap();
    let value = format!("Bearer {key}").parse().unwrap();
    request.headers_mut().insert("authorization", value);
    let opened = tokio_tungstenite::connect_async(request).await;
    opened.map(|(ws, _)| ws).map_err(Box::new)
}

/// Opens the stream with `key` and reads the `welcome`.
async fn stream_of(h: &Harness, key: &str) -> (Ws, Value) {
    let mut ws = open(h, key).await.unwrap();
    let welcome = drain_until_type(&mut ws, "welcome").await;
    (ws, welcome)
}

/// Sends `frame` as text.
async fn send(ws: &mut Ws, frame: Value) {
    ws.send(Message::Text(frame.to_string())).await.unwrap();
}

/// Waits until the server closes `ws`.
async fn closed(ws: &mut Ws) {
    let end = async {
        while let Some(Ok(frame)) = ws.next().await {
            if matches!(frame, Message::Close(_)) {
                return;
            }
        }
    };
    let limit = std::time::Duration::from_secs(5);
    let ended = tokio::time::timeout(limit, end).await;
    ended.expect("the stream stayed open");
}

#[tokio::test(flavor = "multi_thread")]
async fn timed_a_key_opens_the_stream() {
    let h = common::spawn().await;
    let (_, key) = key_of(&h, &h.cookie).await;
    let (mut program, welcome) = stream_of(&h, &key).await;
    assert_eq!(welcome["user_role"], "gm");
    assert_eq!(welcome["agent_users"], json!([h.user]));
    assert_eq!(welcome["online_users"], json!([]), "a program is no person");

    let mut tab = h.connect().await;
    drain_until_type(&mut tab, "welcome").await;
    let doc = common::create_scene_with_children(h.world, 9001, &[]);
    tab.send(doc).await.unwrap();
    let event = drain_until_event(&mut program).await;
    let made = &event["command"]["ops"][0]["doc"]["id"];
    assert_eq!(*made, json!(common::test_doc_id(9001)));

    // The person's tab closes: they go offline although their program stays.
    let (_, cookie) = h.add_player("p").await;
    let mut player = h.connect_as(&cookie).await;
    drain_until_type(&mut player, "welcome").await;
    drain_until_type(&mut player, "presence").await; // the player's own arrival
    tab.close(None).await.unwrap();
    let left = drain_until_type(&mut player, "presence").await;
    assert_eq!(
        (&left["user"], &left["online"]),
        (&json!(h.user), &json!(false))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn timed_a_key_socket_uses_the_agents_own_budget() {
    let h = common::spawn().await;
    let (_, key) = key_of(&h, &h.cookie).await;
    let mut tab = h.connect().await;
    drain_until_type(&mut tab, "welcome").await;
    let (mut program, _) = stream_of(&h, &key).await;
    let doc = common::create_scene_with_children(h.world, 9001, &[]);
    tab.send(doc).await.unwrap();
    drain_until_event(&mut program).await;

    let ping = |x: f64| json!({ "type": "scene_ping", "scene": common::test_doc_id(9001), "x": x, "y": 0.0 });
    for _ in 0..31 {
        send(&mut tab, ping(1.0)).await;
    }
    // Frames of one connection are handled in order, so the answer comes after every ping above.
    send(&mut tab, json!({ "type": "time_ping", "client_t0": 0 })).await;
    drain_until_type(&mut tab, "time_pong").await;
    send(&mut program, ping(2.0)).await;
    let mut of_the_person = 0;
    while drain_until_type(&mut program, "scene_ping").await["x"] == 1.0 {
        of_the_person += 1;
    }
    assert_eq!(of_the_person, 30, "the person's own budget is used up");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wrong_key_does_not_open_the_stream() {
    let h = common::spawn().await;
    let (_, player) = h.add_player("p").await;
    let players = key_of(&h, &player).await.1;
    let wrong = format!("sck_{}_{}", Uuid::new_v4().simple(), "0".repeat(64));
    for (key, status) in [
        (wrong, StatusCode::UNAUTHORIZED),
        (players, StatusCode::FORBIDDEN),
    ] {
        let Err(Error::Http(answer)) = open(&h, &key).await.map_err(|e| *e) else {
            panic!("the stream opened");
        };
        assert_eq!(answer.status().as_u16(), status.as_u16());
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn timed_revoking_the_key_closes_the_socket() {
    let h = common::spawn().await;
    let (id, key) = key_of(&h, &h.cookie).await;
    let (_, others) = key_of(&h, &h.cookie).await;
    let (mut program, _) = stream_of(&h, &key).await;
    let (mut other, _) = stream_of(&h, &others).await;
    let one = format!("http://{}/api/me/agent-keys/{id}", h.addr);
    let gone = h.client.delete(one).send().await.unwrap();
    assert_eq!(gone.status(), StatusCode::NO_CONTENT);
    closed(&mut program).await;

    send(&mut other, json!({ "type": "time_ping", "client_t0": 0 })).await;
    drain_until_type(&mut other, "time_pong").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn timed_demoting_the_gm_closes_the_socket() {
    let h = common::spawn().await;
    let (second, login) = h.add_player("second-gm").await;
    let gm = WorldRole::Gm;
    h.repo.upsert_member(h.world, second, gm).await.unwrap();
    let (_, key) = key_of(&h, &login).await;
    let (mut program, _) = stream_of(&h, &key).await;

    let members = format!("http://{}/api/worlds/{}/members", h.addr, h.world);
    let body = json!({ "user": second, "role": "player" });
    let demoted = h.client.post(members).json(&body).send().await.unwrap();
    assert_eq!(demoted.status(), StatusCode::NO_CONTENT);
    closed(&mut program).await;
    assert!(open(&h, &key).await.is_err());
}
