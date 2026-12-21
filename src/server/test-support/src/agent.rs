//! A program at the agent door: a key, and calls made with it.

use reqwest::{Client, StatusCode};
use serde_json::{json, Value};

use crate::Harness;

/// Makes a key from the login `cookie`.
pub async fn key_of(h: &Harness, cookie: &str) -> String {
    let made = Client::new()
        .post(format!("http://{}/api/me/agent-keys", h.addr))
        .header("cookie", cookie)
        .json(&json!({ "label": "laptop" }));
    let made: Value = made.send().await.unwrap().json().await.unwrap();
    made["key"].as_str().unwrap().to_string()
}

/// The request that asks the door for `method`, without a key.
pub fn request(h: &Harness, method: &str, params: Value) -> reqwest::RequestBuilder {
    Client::new()
        .post(format!("http://{}/api/worlds/{}/mcp", h.addr, h.world))
        .header("accept", "application/json, text/event-stream")
        .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }))
}

/// Sends a request with `key` and reads the `result` of its answer.
pub async fn ask(h: &Harness, key: &str, method: &str, params: Value) -> Value {
    let res = request(h, method, params).bearer_auth(key).send().await;
    let res = res.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let mut body: Value = res.json().await.unwrap();
    body["result"].take()
}

/// Calls a tool: whether it was refused, and the text it answered.
pub async fn call_text(h: &Harness, key: &str, name: &str, input: Value) -> (bool, String) {
    let params = json!({ "name": name, "arguments": input });
    let result = ask(h, key, "tools/call", params).await;
    let text = result["content"][0]["text"].as_str().unwrap().to_string();
    (result["isError"] == true, text)
}

/// Calls a tool that must succeed and reads its answer.
pub async fn call(h: &Harness, key: &str, name: &str, input: Value) -> Value {
    let (refused, text) = call_text(h, key, name, input).await;
    assert!(!refused, "{name}: {text}");
    serde_json::from_str(&text).unwrap()
}

/// Calls a tool that must be refused and reads the refusal.
pub async fn refusal(h: &Harness, key: &str, name: &str, input: Value) -> Value {
    let (refused, text) = call_text(h, key, name, input).await;
    assert!(refused, "{name}: {text}");
    serde_json::from_str(&text).unwrap()
}
