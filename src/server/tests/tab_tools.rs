//! The tools of open browser tabs: a call from the agent door or from a browser reaches a tab of
//! its own user, and ends when the tab answers, closes or says nothing. A plain socket is the tab.

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use shadowcat_test_support::agent::{ask, call, key_of, refusal};
use shadowcat_test_support::{self as common, Harness, Ws};
use tokio_tungstenite::tungstenite::Message;

/// The tool every test tab offers.
const ECHO: &str = "probe__echo";

/// Sends `frame` on a tab's socket.
async fn send(tab: &mut Ws, frame: Value) {
    tab.send(Message::Text(frame.to_string())).await.unwrap();
}

/// Reads frames until one of the kind `ty`. It waits without a clock of its own.
async fn until(tab: &mut Ws, ty: &str) -> Value {
    loop {
        let frame = tab.next().await.unwrap().unwrap();
        let frame: Value = serde_json::from_str(frame.to_text().unwrap()).unwrap_or_default();
        if frame["type"] == ty {
            return frame;
        }
    }
}

/// The declaration of a tool called `name`.
fn declared(name: &str) -> Value {
    let input = json!({ "type": "object", "properties": { "text": { "type": "string" } } });
    json!({ "name": name, "description": "A tab's own.", "input": input, "changes": false })
}

/// A socket of `cookie` that offers `tools`, and the id of its tab.
async fn tab_of(h: &Harness, cookie: &str, tools: &[&str]) -> (Ws, Value) {
    let mut tab = h.connect_as(cookie).await;
    let tools: Vec<Value> = tools.iter().map(|name| declared(name)).collect();
    send(&mut tab, json!({ "type": "tab_register", "tools": tools })).await;
    let registered = until(&mut tab, "tab_registered").await;
    (tab, registered["tab_id"].clone())
}

/// Waits for the tab to be called, answers `value` and returns the call.
async fn serve(tab: &mut Ws, value: &str) -> Value {
    let called = until(tab, "tab_call").await;
    let result = json!({ "ok": true, "value": value });
    let answer = json!({ "type": "tab_result", "call_id": called["call_id"], "result": result });
    send(tab, answer).await;
    called
}

/// Waits until the server has handled everything `tab` sent.
async fn settled(tab: &mut Ws) {
    send(tab, json!({ "type": "time_ping", "client_t0": 0 })).await;
    until(tab, "time_pong").await;
}

/// The names of the tools the agent door offers to `key`.
async fn offered(h: &Harness, key: &str) -> Vec<String> {
    let list = ask(h, key, "tools/list", json!({})).await;
    let tools = list["tools"].as_array().unwrap().iter();
    tools.map(|t| t["name"].as_str().unwrap().into()).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_reaches_the_tab_and_its_answer_comes_back() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let (mut tab, _) = tab_of(&h, &h.cookie, &[ECHO]).await;
    let names = offered(&h, &key).await;
    assert!(names.iter().any(|n| n == ECHO), "{names:?}");
    assert!(names.iter().any(|n| n == "audio_listen_as"), "{names:?}");

    // A dry run reaches no tab: the first call the tab sees is the real one.
    let dry = call(&h, &key, ECHO, json!({ "text": "dry", "dry_run": true })).await;
    assert_eq!(dry["dry_run"], json!({ "applies": false }));
    let (answer, called) = tokio::join!(
        call(&h, &key, ECHO, json!({ "text": "hello" })),
        serve(&mut tab, "heard")
    );
    assert_eq!(called["tool"], ECHO);
    assert_eq!(called["input"], json!({ "text": "hello" }));
    assert_eq!(answer["data"], "heard");

    let (_, called) = tokio::join!(
        call(&h, &key, "audio_listen_as", json!({ "token": null })),
        serve(&mut tab, "listening")
    );
    assert_eq!(called["tool"], "audio_listen_as");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_newest_focus_wins() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let (mut a, _) = tab_of(&h, &h.cookie, &[ECHO]).await;
    let (mut b, _) = tab_of(&h, &h.cookie, &[ECHO]).await;
    for first in [true, false, true] {
        let tab = if first { &mut a } else { &mut b };
        send(tab, json!({ "type": "tab_focus" })).await;
        settled(tab).await;
    }
    let (answer, _) = tokio::join!(call(&h, &key, ECHO, json!({})), serve(&mut a, "a"));
    assert_eq!(answer["data"], "a");
}

/// After the connection comes back every tab registers anew, in any order: what each says of its
/// focus decides, not who registered last.
#[tokio::test(flavor = "multi_thread")]
async fn a_tab_that_registers_anew_keeps_its_focus() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let mut tabs = Vec::new();
    for ago in [Some(1_000), Some(60_000), None] {
        let mut tab = h.connect_as(&h.cookie).await;
        let tools = json!([declared(ECHO)]);
        let frame = json!({ "type": "tab_register", "tools": tools, "focused_ms_ago": ago });
        send(&mut tab, frame).await;
        until(&mut tab, "tab_registered").await;
        tabs.push(tab);
    }
    let (answer, _) = tokio::join!(
        call(&h, &key, ECHO, json!({})),
        serve(&mut tabs[0], "seen last")
    );
    assert_eq!(answer["data"], "seen last");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_named_tab_gets_the_call() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let (mut a, a_id) = tab_of(&h, &h.cookie, &[ECHO]).await;
    let (_b, _) = tab_of(&h, &h.cookie, &[ECHO]).await;
    let input = json!({ "tab": a_id });
    let (answer, called) = tokio::join!(call(&h, &key, ECHO, input), serve(&mut a, "a"));
    assert_eq!(answer["data"], "a");
    assert_eq!(called["input"], json!({}), "the tab's id is not the tool's");
    let unknown = json!({ "tab": uuid::Uuid::new_v4() });
    let refused = refusal(&h, &key, ECHO, unknown).await;
    assert_eq!(refused["reason"], "not_found");
}

#[tokio::test(flavor = "multi_thread")]
async fn no_tab_is_an_error() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    for (name, says) in [
        (ECHO, "There is no tool called probe__echo here."),
        ("audio_listen_as", "Open this world in a browser tab first"),
    ] {
        let refused = refusal(&h, &key, name, json!({})).await;
        assert_eq!(refused["reason"], "no_tab", "{name}");
        let detail = refused["detail"].as_str().unwrap();
        assert!(detail.starts_with(says), "{detail}");
        assert!(detail.ends_with("read the tool list again."), "{detail}");
    }
}

/// A tool whose input the tool list cannot take is left out, and the tab is told.
#[tokio::test(flavor = "multi_thread")]
async fn a_tool_with_a_broken_input_is_refused() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let mut tab = h.connect_as(&h.cookie).await;
    let tools: Vec<Value> = [
        ("list_props", json!([])),
        ("own_dry_run", json!({ "dry_run": { "type": "boolean" } })),
        ("fine", json!({})),
    ]
    .into_iter()
    .map(|(name, properties)| {
        let input = json!({ "type": "object", "properties": properties });
        json!({ "name": name, "description": "x", "input": input, "changes": true })
    })
    .collect();
    send(&mut tab, json!({ "type": "tab_register", "tools": tools })).await;
    let error = until(&mut tab, "error").await;
    let message = error["message"].as_str().unwrap();
    assert!(message.contains("`list_props`"), "{message}");
    assert!(message.contains("`own_dry_run`"), "{message}");
    assert!(message.contains("`tab` or `dry_run`"), "{message}");
    let names = offered(&h, &key).await;
    assert!(names.iter().any(|n| n == "fine"), "{names:?}");
    assert!(!names
        .iter()
        .any(|n| n == "list_props" || n == "own_dry_run"));
}

#[tokio::test(flavor = "multi_thread")]
async fn timed_a_silent_tab_runs_out_of_time_and_the_room_goes_on() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let (mut tab, _) = tab_of(&h, &h.cookie, &[ECHO]).await;
    let waiting = async {
        let refused = refusal(&h, &key, ECHO, json!({})).await;
        (refused, std::time::Instant::now())
    };
    let chatting = async {
        until(&mut tab, "tab_call").await;
        let message = json!({
            "type": "send_message",
            "request_id": uuid::Uuid::new_v4(),
            "channel": "general",
            "content": "still here",
            "actor_owner": null,
        });
        send(&mut tab, message).await;
        until(&mut tab, "event").await;
        std::time::Instant::now()
    };
    let ((refused, ended), arrived) = tokio::join!(waiting, chatting);
    assert_eq!(refused["reason"], "tab_timeout");
    let detail = refused["detail"].as_str().unwrap();
    assert!(detail.ends_with("The work may have been done."), "{detail}");
    assert!(arrived < ended);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_tab_that_closes_ends_the_call() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let (mut tab, _) = tab_of(&h, &h.cookie, &[ECHO]).await;
    let closing = async {
        until(&mut tab, "tab_call").await;
        tab.close(None).await.unwrap();
    };
    let (refused, ()) = tokio::join!(refusal(&h, &key, ECHO, json!({})), closing);
    assert_eq!(refused["reason"], "tab_closed");
    let detail = refused["detail"].as_str().unwrap();
    assert!(detail.ends_with("The work may have been done."), "{detail}");
}

#[tokio::test(flavor = "multi_thread")]
async fn another_users_tab_is_never_called() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let (_, player) = h.add_player("p").await;
    let (_theirs, theirs_id) = tab_of(&h, &player, &[ECHO]).await;
    assert!(!offered(&h, &key).await.iter().any(|n| n == ECHO));
    let refused = refusal(&h, &key, ECHO, json!({})).await;
    assert_eq!(refused["reason"], "no_tab");
    let (_own, _) = tab_of(&h, &h.cookie, &[]).await;
    let refused = refusal(&h, &key, ECHO, json!({ "tab": theirs_id })).await;
    assert_eq!(refused["reason"], "unknown_tool");
    let listed = call(&h, &key, "tab_list", json!({})).await;
    assert_eq!(listed["data"].as_array().unwrap().len(), 1, "{listed}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_tab_cannot_take_a_built_in_name() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let (mut tab, _) = tab_of(&h, &h.cookie, &["intent", ECHO]).await;
    // The refusal comes before the answer to anything the tab sends next.
    send(&mut tab, json!({ "type": "time_ping", "client_t0": 0 })).await;
    let error = loop {
        let frame = tab.next().await.unwrap().unwrap();
        let frame: Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
        assert_ne!(frame["type"], "time_pong", "no error frame came");
        if frame["type"] == "error" {
            break frame;
        }
    };
    assert!(
        error["message"].as_str().unwrap().contains("`intent`"),
        "{error}"
    );
    let names = offered(&h, &key).await;
    assert_eq!(names.iter().filter(|n| *n == "intent").count(), 1);
    assert!(names.iter().any(|n| n == ECHO), "{names:?}");
}

/// A picture is a block of its own beside the text, which does not carry its bytes.
#[tokio::test(flavor = "multi_thread")]
async fn a_tools_picture_reaches_the_program_as_a_picture() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let (mut tab, _) = tab_of(&h, &h.cookie, &[ECHO]).await;
    let picture = json!({ "mime_type": "image/png", "data": "iVBORw0KGgo=" });
    let asked = json!({ "name": ECHO, "arguments": {} });
    let answering = async {
        let called = until(&mut tab, "tab_call").await;
        let result = json!({ "ok": true, "value": { "width": 4 }, "image": picture });
        let frame = json!({ "type": "tab_result", "call_id": called["call_id"], "result": result });
        send(&mut tab, frame).await;
    };
    let (answer, ()) = tokio::join!(ask(&h, &key, "tools/call", asked), answering);
    let content = answer["content"].as_array().unwrap();
    assert_eq!(content.len(), 2, "{content:?}");
    let text = content[0]["text"].as_str().unwrap();
    assert!(!text.contains("iVBORw0KGgo="), "{text}");
    let text: Value = serde_json::from_str(text).unwrap();
    assert_eq!(text["data"], json!({ "width": 4 }));
    assert_eq!(content[1]["type"], "image");
    assert_eq!(content[1]["mimeType"], "image/png");
    assert_eq!(content[1]["data"], "iVBORw0KGgo=");
}

/// The tab that calls is the tab that answers, so its socket must be read while its call waits.
#[tokio::test(flavor = "multi_thread")]
async fn a_browser_calls_a_run_time_entry() {
    let h = common::spawn().await;
    let (mut tab, _) = tab_of(&h, &h.cookie, &[ECHO]).await;
    let request = uuid::Uuid::new_v4();
    let asked = |name: &str| json!({ "type": "call_command", "request_id": request, "name": name, "input": {} });
    send(&mut tab, asked(ECHO)).await;
    serve(&mut tab, "mine").await;
    let answer = until(&mut tab, "call_command_result").await;
    assert_eq!(answer["request_id"], json!(request));
    assert_eq!(answer["result"], json!({ "ok": true, "value": "mine" }));
    send(&mut tab, asked("intent")).await;
    let answer = until(&mut tab, "call_command_result").await;
    assert_eq!(answer["result"]["reason"], "invalid");
}
