//! The agent door over HTTP: which tools it offers, what a call answers, and whose rights apply.

use futures_util::SinkExt;
use reqwest::{Client, StatusCode};
use serde_json::{json, Value};
use shadowcat::data::document::WorldRole;
use shadowcat::data::repository::Repository;
use shadowcat_test_support::{self as common, drain_until_event, drain_until_type, Harness, Ws};
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

/// Makes a key from the login `cookie`.
async fn key_of(h: &Harness, cookie: &str) -> String {
    let made = Client::new()
        .post(format!("http://{}/api/me/agent-keys", h.addr))
        .header("cookie", cookie)
        .json(&json!({ "label": "laptop" }));
    let made: Value = made.send().await.unwrap().json().await.unwrap();
    made["key"].as_str().unwrap().to_string()
}

/// A second GM of the harness world: their id and a key of theirs.
async fn second_gm(h: &Harness) -> (Uuid, String) {
    let (user, login) = h.add_player("second-gm").await;
    let gm = WorldRole::Gm;
    h.repo.upsert_member(h.world, user, gm).await.unwrap();
    (user, key_of(h, &login).await)
}

/// Makes `user` a player, as a GM does in the members screen.
async fn demote(h: &Harness, user: Uuid) {
    let members = format!("http://{}/api/worlds/{}/members", h.addr, h.world);
    let body = json!({ "user": user, "role": "player" });
    let demoted = h.client.post(members).json(&body).send().await.unwrap();
    assert_eq!(demoted.status(), StatusCode::NO_CONTENT);
}

/// The request that asks the door for `method`, without a key.
fn request(h: &Harness, method: &str, params: Value) -> reqwest::RequestBuilder {
    Client::new()
        .post(format!("http://{}/api/worlds/{}/mcp", h.addr, h.world))
        .header("accept", "application/json, text/event-stream")
        .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }))
}

/// Sends a request with `key` and reads the `result` of its answer.
async fn ask(h: &Harness, key: &str, method: &str, params: Value) -> Value {
    let res = request(h, method, params).bearer_auth(key).send().await;
    let res = res.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let mut body: Value = res.json().await.unwrap();
    body["result"].take()
}

/// Calls a tool: whether it was refused, and the text it answered.
async fn call_text(h: &Harness, key: &str, name: &str, input: Value) -> (bool, String) {
    let params = json!({ "name": name, "arguments": input });
    let result = ask(h, key, "tools/call", params).await;
    let text = result["content"][0]["text"].as_str().unwrap().to_string();
    (result["isError"] == true, text)
}

/// Calls a tool that must succeed and reads its answer.
async fn call(h: &Harness, key: &str, name: &str, input: Value) -> Value {
    let (refused, text) = call_text(h, key, name, input).await;
    assert!(!refused, "{text}");
    serde_json::from_str(&text).unwrap()
}

/// Calls a tool that must be refused and reads the refusal.
async fn refusal(h: &Harness, key: &str, name: &str, input: Value) -> Value {
    let (refused, text) = call_text(h, key, name, input).await;
    assert!(refused, "{text}");
    serde_json::from_str(&text).unwrap()
}

/// Sends `frame` on a tab's stream.
async fn send(tab: &mut Ws, frame: Value) {
    tab.send(Message::Text(frame.to_string())).await.unwrap();
}

/// The input of an `intent` that makes the scene `id`.
fn new_scene(h: &Harness, id: u128) -> Value {
    json!({ "ops": [common::create_doc_op(h.world, id, None, "scene")] })
}

#[tokio::test(flavor = "multi_thread")]
async fn the_door_refuses_a_request_with_no_key() {
    let h = common::spawn().await;
    let list = || request(&h, "tools/list", json!({}));
    let bare = list().send().await.unwrap();
    assert_eq!(bare.status(), StatusCode::UNAUTHORIZED);
    // A login cookie is not enough: any web page can make a browser send it.
    let login = list().header("cookie", &h.cookie).send().await.unwrap();
    assert_eq!(login.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test(flavor = "multi_thread")]
async fn plumbing_is_not_offered() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let list = ask(&h, &key, "tools/list", json!({})).await;
    let names: Vec<&str> = list["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    for name in ["intent", "search", "events_wait", "read_rest"] {
        assert!(names.contains(&name), "{name} is missing");
    }
    for name in [
        "hello",
        "pong",
        "resync_request",
        "scene_subscribe",
        "audio_listen_as",
    ] {
        assert!(!names.contains(&name), "{name} is offered");
        let refused = refusal(&h, &key, name, json!({})).await;
        assert_eq!(refused["reason"], "unknown_tool");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_intent_returns_the_command_it_caused() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let made = call(&h, &key, "intent", new_scene(&h, 1)).await;
    assert_eq!(made["commands"].as_array().unwrap().len(), 1);
    let room = h.ws.rooms.get(h.world).unwrap();
    assert_eq!(made["commands"][0]["seq"], room.current_seq());
    assert_eq!(made["commands"][0]["author"], json!(h.user));
    let stored = h.repo.get_document(common::test_doc_id(1)).await.unwrap();
    assert!(stored.is_some());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_read_returns_its_reply() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let mut op = common::create_doc_op(h.world, 1, None, "item");
    op["doc"]["name"] = json!("lantern");
    call(&h, &key, "intent", json!({ "ops": [op] })).await;
    let found = call(
        &h,
        &key,
        "search",
        json!({ "query": "lantern", "limit": 5 }),
    )
    .await;
    let id = &found["reply"]["hits"][0]["document"]["id"];
    assert_eq!(*id, json!(common::test_doc_id(1)), "{found}");
    assert_eq!(found["commands"], json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_old_value_that_is_wrong_is_a_conflict() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let mut op = common::create_doc_op(h.world, 1, None, "item");
    op["doc"]["system"] = json!({ "hp": 5 });
    call(&h, &key, "intent", json!({ "ops": [op] })).await;
    let change = json!({ "path": "/system/hp", "old": 4, "new": 9, "remove": false });
    let update = json!({ "op": "update", "doc_id": common::test_doc_id(1), "changes": [change] });
    let refused = refusal(&h, &key, "intent", json!({ "ops": [update] })).await;
    assert_eq!(refused["reason"], "conflict");
    let stored = h.repo.get_document(common::test_doc_id(1)).await.unwrap();
    assert_eq!(stored.unwrap().system["hp"], 5);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_input_that_does_not_fit_is_invalid() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let refused = refusal(&h, &key, "intent", json!({ "ops": "all" })).await;
    assert_eq!(refused["reason"], "invalid");
    assert!(refused["detail"].is_string());
}

/// A program that asks for a dry run must never cause a real change.
#[tokio::test(flavor = "multi_thread")]
async fn a_dry_run_changes_nothing() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let mut input = new_scene(&h, 1);
    input["dry_run"] = json!(true);
    call_text(&h, &key, "intent", input).await;
    let stored = h.repo.get_document(common::test_doc_id(1)).await.unwrap();
    assert!(stored.is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_demoted_gm_is_refused_on_the_next_call() {
    let h = common::spawn().await;
    let (user, key) = second_gm(&h).await;
    call(&h, &key, "intent", new_scene(&h, 1)).await;
    demote(&h, user).await;
    let next = request(&h, "tools/list", json!({})).bearer_auth(&key);
    assert_eq!(next.send().await.unwrap().status(), StatusCode::FORBIDDEN);
}

#[tokio::test(flavor = "multi_thread")]
async fn timed_a_demoted_gm_loses_a_waiting_call() {
    let h = common::spawn().await;
    let (user, key) = second_gm(&h).await;
    let now = call(&h, &key, "events_wait", json!({ "after_seq": 0 })).await;
    let wait = json!({ "after_seq": now["data"]["current_seq"], "wait_ms": 30_000 });
    let began = std::time::Instant::now();
    let waiting = refusal(&h, &key, "events_wait", wait);
    let demotion = async {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        demote(&h, user).await;
    };
    let (refused, ()) = tokio::join!(waiting, demotion);
    assert_eq!(refused["reason"], "forbidden");
    assert!(began.elapsed() < std::time::Duration::from_secs(10));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_large_answer_is_cut_and_the_rest_can_be_read() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    // Two bytes a letter, so a cut can fall inside one.
    let text = "é".repeat(80_000);
    let mut op = common::create_doc_op(h.world, 1, None, "item");
    op["doc"]["system"] = json!({ "text": text });
    let (refused, mut part) = call_text(&h, &key, "intent", json!({ "ops": [op] })).await;
    assert!(!refused);

    let mut joined = String::new();
    // The answer is JSON on one line, so a second line is the note about the rest.
    while let Some((piece, note)) = part.split_once('\n') {
        assert!(piece.len() <= 60_000, "{}", piece.len());
        joined.push_str(piece);
        assert!(note.contains("read_rest"), "{note}");
        let next = &note[note.find('{').unwrap()..=note.rfind('}').unwrap()];
        let next: Value = serde_json::from_str(next).unwrap();
        assert_eq!(next["offset"], joined.len());
        let (refused, more) = call_text(&h, &key, "read_rest", next).await;
        assert!(!refused, "{more}");
        part = more;
    }
    joined.push_str(&part);
    let whole: Value = serde_json::from_str(&joined).unwrap();
    assert_eq!(
        whole["commands"][0]["ops"][0]["doc"]["system"]["text"],
        text
    );

    let other = json!({ "call_id": Uuid::new_v4(), "offset": 0 });
    let refused = refusal(&h, &key, "read_rest", other).await;
    assert_eq!(refused["reason"], "not_found");
}

/// An event is told by the rights its documents had when it was made. A whisper this GM could not
/// read stays hidden in the event that made it, after the message is opened to everyone.
#[tokio::test(flavor = "multi_thread")]
async fn timed_events_wait_uses_the_rights_of_the_time() {
    let h = common::spawn().await;
    let (_, others) = second_gm(&h).await;
    let (player, _) = h.add_player("p").await;
    let mut tab = h.connect().await;
    drain_until_type(&mut tab, "welcome").await;
    let hello = json!({ "type": "hello", "world": h.world, "last_seq": null });
    let clock = json!({ "type": "time_ping", "client_t0": 0 });
    for frame in [hello, clock] {
        send(&mut tab, frame).await;
    }
    drain_until_type(&mut tab, "time_pong").await;

    let key = key_of(&h, &h.cookie).await;
    let before = call(&h, &key, "events_wait", json!({ "after_seq": 0 })).await;
    let start = before["data"]["current_seq"].as_i64().unwrap();
    let whisper = json!({
        "channel": "general",
        "content": "the vault code",
        "audience": { "kind": "whisper", "recipients": [player] },
    });
    let sent = call(&h, &others, "send_message", whisper).await;
    let message = &sent["commands"][0]["ops"][0]["doc"]["id"];
    let open = json!({ "message_id": message, "audience": { "kind": "public" } });
    call(&h, &others, "revise_audience", open).await;

    let events = call(&h, &key, "events_wait", json!({ "after_seq": start })).await;
    let told: Vec<&Value> = events["data"]["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|event| &event["ops"])
        .collect();
    assert!(!told[0].to_string().contains("the vault code"), "{events}");

    let resync = json!({ "type": "resync_request", "from_seq": start + 1 });
    send(&mut tab, resync).await;
    drain_until_type(&mut tab, "resync_begin").await;
    for ops in &told {
        let event = drain_until_event(&mut tab).await;
        assert_eq!(event["command"]["ops"], **ops);
    }
    drain_until_type(&mut tab, "resync_end").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn events_wait_reports_a_gap() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    call(&h, &key, "intent", new_scene(&h, 1)).await;
    let from_the_start = call(&h, &key, "events_wait", json!({ "after_seq": 0 })).await;
    let page = &from_the_start["data"];
    assert_eq!(page["gap"], false);
    let ahead = page["current_seq"].as_i64().unwrap() + 1;
    let beyond = call(&h, &key, "events_wait", json!({ "after_seq": ahead })).await;
    assert_eq!(beyond["data"]["gap"], true);
}

#[tokio::test(flavor = "multi_thread")]
async fn events_wait_reads_in_pages() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    for id in 1..=3 {
        call(&h, &key, "intent", new_scene(&h, id)).await;
    }
    let all = call(&h, &key, "events_wait", json!({ "after_seq": 0 })).await;
    let now = all["data"]["current_seq"].as_i64().unwrap();
    let page = json!({ "after_seq": now - 3, "limit": 2 });
    let page = call(&h, &key, "events_wait", page).await;
    let seqs = [
        &page["data"]["events"][0]["seq"],
        &page["data"]["events"][1]["seq"],
    ];
    assert_eq!(seqs, [now - 2, now - 1]);
    assert!(page["data"]["events"][2].is_null());
}

#[tokio::test(flavor = "multi_thread")]
async fn timed_events_wait_wakes_for_a_new_event() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    call(&h, &key, "intent", new_scene(&h, 1)).await;
    let all = call(&h, &key, "events_wait", json!({ "after_seq": 0 })).await;
    let now = all["data"]["current_seq"].as_i64().unwrap();
    let wait = json!({ "after_seq": now, "wait_ms": 30_000 });
    // Written late, so that the wait has begun.
    let write = async {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        call(&h, &key, "intent", new_scene(&h, 2)).await;
    };
    let began = std::time::Instant::now();
    let (woken, ()) = tokio::join!(call(&h, &key, "events_wait", wait), write);
    assert!(began.elapsed() < std::time::Duration::from_secs(10));
    assert_eq!(woken["data"]["events"][0]["seq"], now + 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn events_wait_ends_a_page_that_is_long_enough() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    // The first call completes the settings of the world, which is a change too.
    call(&h, &key, "search", json!({ "query": "x", "limit": 5 })).await;
    let start = h.ws.rooms.get(h.world).unwrap().current_seq();
    for id in 1..=3 {
        let mut op = common::create_doc_op(h.world, id, None, "item");
        op["doc"]["system"] = json!({ "text": "x".repeat(40_000) });
        call(&h, &key, "intent", json!({ "ops": [op] })).await;
    }
    let mut seqs = Vec::new();
    let mut pages = 0;
    while seqs.len() < 3 {
        let after = start + seqs.len() as i64;
        let wait = json!({ "after_seq": after });
        let (_, text) = call_text(&h, &key, "events_wait", wait).await;
        let page: Value = serde_json::from_str(text.lines().next().unwrap())
            .expect("the page fits in one answer");
        assert_eq!(page["data"]["current_seq"], start + 3);
        let events = page["data"]["events"].as_array().unwrap();
        assert!(!events.is_empty(), "a page always goes on");
        seqs.extend(events.iter().map(|e| e["seq"].as_i64().unwrap()));
        pages += 1;
    }
    assert_eq!(seqs, [start + 1, start + 2, start + 3]);
    assert!(pages > 1, "everything came at once");
}

/// More sounds than a world plays at once: those that fit start, and the call is refused for the
/// rest. The refusal must not read as if nothing had happened.
#[tokio::test(flavor = "multi_thread")]
async fn a_refusal_names_what_was_saved_before_it() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let track = |n: u128| json!({ "asset": common::test_doc_id(1_000 + n), "gain": 1.0, "loop": false, "synced": false });
    let mut op = common::create_doc_op(h.world, 1, None, "playlist");
    let tracks: Vec<Value> = (0..200).map(track).collect();
    op["doc"]["engine"] = json!({ "tracks": tracks, "mode": "soundboard", "channel": "sfx" });
    call(&h, &key, "intent", json!({ "ops": [op] })).await;
    let room = h.ws.rooms.get(h.world).unwrap();
    let before = room.current_seq();
    let play = json!({ "op": { "type": "play", "playlist": common::test_doc_id(1) } });
    let refused = refusal(&h, &key, "audio_transport", play).await;
    assert_eq!(room.current_seq(), before + 1, "{refused}");
    let detail = refused["detail"].as_str().unwrap();
    assert!(detail.contains(&(before + 1).to_string()), "{refused}");
}

/// A move is answered by the frame that every browser gets.
#[tokio::test(flavor = "multi_thread")]
async fn a_move_returns_the_walk() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let token = common::create_owned_token_op(h.world, 2, 1, h.user, 50.0, 50.0);
    let scene = common::create_doc_op(h.world, 1, None, "scene");
    call(&h, &key, "intent", json!({ "ops": [scene, token] })).await;
    let path = json!([[50.0, 50.0], [150.0, 50.0]]);
    let (scene, token) = (common::test_doc_id(1), common::test_doc_id(2));
    let input = json!({ "scene": scene, "token_id": token, "path": path });
    let moved = call(&h, &key, "move_request", input).await;
    assert_eq!(moved["reply"]["type"], "move_stream", "{moved}");
    assert_eq!(moved["reply"]["token_id"], json!(token));
    assert_eq!(moved["commands"].as_array().unwrap().len(), 1);
    let stored = h.repo.get_document(token).await.unwrap().unwrap();
    assert_eq!(stored.engine.unwrap()["x"], 150.0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_large_file_goes_through_an_upload_session_with_a_key() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let file = json!({ "text": "x".repeat(10 * 1024 * 1024) }).to_string();
    let about = json!({
        "name": "atlas.json",
        "content_type": "application/json",
        "byte_size": file.len(),
    });
    let begun = call(&h, &key, "asset_upload_start", about).await;
    let size = begun["data"]["chunk_size"].as_u64().unwrap() as usize;
    let address = begun["data"]["chunk_address"].as_str().unwrap();

    for (i, part) in file.as_bytes().chunks(size).enumerate() {
        let path = address.replace("{offset}", &(i * size).to_string());
        let sent = Client::new()
            .put(format!("http://{}{path}", h.addr))
            .bearer_auth(&key)
            .body(part.to_vec());
        assert_eq!(sent.send().await.unwrap().status(), 204);
    }
    let id = json!({ "id": begun["data"]["upload_id"] });
    let stored = call(&h, &key, "asset_upload_finish", id).await;
    assert_eq!(stored["data"]["byte_size"], file.len());

    let path = stored["data"]["id"].as_str().unwrap();
    let served = Client::new().get(format!("http://{}/api/assets/{path}", h.addr));
    let served = served.bearer_auth(&key).send().await.unwrap();
    assert!(served.text().await.unwrap() == file, "the file came back");
}
