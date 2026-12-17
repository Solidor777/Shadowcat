//! These integration-style tests drive the audio-monitor WS server.
//!
//! Each test spawns `run_with_monitor` on an ephemeral port against a `FakeMonitor`, then drives it
//! with a real `tokio_tungstenite` client, mirroring `shadowcat_test_support`'s spawn-then-connect
//! shape for the main `/ws` server.

use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message as TMessage;

use super::super::fake::FakeMonitor;
use super::super::{MonitorError, SessionLevel};
use super::{poll_failure_to_log, run_with_monitor};
use crate::config::AudioMonitorArgs;

/// Binds an ephemeral port and releases it again so `run_with_monitor` can rebind the SAME
/// port (its bound-port report goes to stdout, which this harness cannot capture).
async fn free_port() -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    port
}

#[tokio::test]
async fn timed_hello_then_levels_frames_are_watch_filtered() {
    let port = free_port().await;
    let args = AudioMonitorArgs {
        port,
        allow_origin: vec!["http://localhost:30000".to_string()],
        watch: vec!["discord".to_string()],
    };
    let monitor = FakeMonitor::new(vec![Ok(vec![
        SessionLevel {
            process: "discord".to_string(),
            peak: 0.5,
        },
        SessionLevel {
            process: "firefox".to_string(),
            peak: 0.9,
        },
    ])]);
    let server = tokio::spawn(run_with_monitor(
        args,
        true,
        None,
        Some(Box::new(monitor)),
        Arc::new(AtomicBool::new(false)),
    ));
    tokio::time::sleep(Duration::from_millis(100)).await; // give the bind a moment

    let mut req = format!("ws://127.0.0.1:{port}/levels")
        .into_client_request()
        .unwrap();
    req.headers_mut()
        .insert("Origin", "http://localhost:30000".parse().unwrap());
    let (mut ws, _) = tokio_tungstenite::connect_async(req)
        .await
        .expect("origin allowed");

    let hello = ws.next().await.unwrap().unwrap();
    let hello: serde_json::Value = serde_json::from_str(hello.to_text().unwrap()).unwrap();
    assert_eq!(hello["type"], "hello");
    assert_eq!(hello["supported"], true);

    let levels = ws.next().await.unwrap().unwrap();
    let levels: serde_json::Value = serde_json::from_str(levels.to_text().unwrap()).unwrap();
    assert_eq!(levels["type"], "levels");
    assert_eq!(levels["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(levels["sessions"][0]["process"], "discord");

    server.abort();
}

#[tokio::test]
async fn timed_an_oversized_watch_frame_is_dropped_and_the_previous_list_survives() {
    let port = free_port().await;
    let args = AudioMonitorArgs {
        port,
        allow_origin: vec!["http://localhost:30000".to_string()],
        watch: vec!["discord".to_string()],
    };
    let monitor = FakeMonitor::new(vec![Ok(vec![SessionLevel {
        process: "discord".to_string(),
        peak: 0.5,
    }])]);
    let server = tokio::spawn(run_with_monitor(
        args,
        true,
        None,
        Some(Box::new(monitor)),
        Arc::new(AtomicBool::new(false)),
    ));
    tokio::time::sleep(Duration::from_millis(100)).await;

    let mut req = format!("ws://127.0.0.1:{port}/levels")
        .into_client_request()
        .unwrap();
    req.headers_mut()
        .insert("Origin", "http://localhost:30000".parse().unwrap());
    let (mut ws, _) = tokio_tungstenite::connect_async(req).await.unwrap();
    let _hello = ws.next().await.unwrap().unwrap();

    let oversized: Vec<String> = (0..100).map(|i| format!("name{i}")).collect();
    ws.send(TMessage::Text(
        serde_json::json!({ "type": "watch", "names": oversized }).to_string(),
    ))
    .await
    .unwrap();

    // The oversized frame must be dropped: "discord" (the original watch list) keeps matching.
    let mut saw_discord = false;
    for _ in 0..10 {
        let msg = ws.next().await.unwrap().unwrap();
        let parsed: serde_json::Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
        if parsed["type"] == "levels"
            && parsed["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s["process"] == "discord")
        {
            saw_discord = true;
            break;
        }
    }
    assert!(
        saw_discord,
        "an oversized watch frame must be dropped, leaving the previous watch list in place"
    );

    server.abort();
}

#[tokio::test]
async fn timed_a_raw_frame_over_the_byte_cap_is_dropped_before_parsing_even_when_entry_shaped() {
    let port = free_port().await;
    let args = AudioMonitorArgs {
        port,
        allow_origin: vec!["http://localhost:30000".to_string()],
        watch: vec!["discord".to_string()],
    };
    let monitor = FakeMonitor::new(vec![Ok(vec![SessionLevel {
        process: "discord".to_string(),
        peak: 0.5,
    }])]);
    let server = tokio::spawn(run_with_monitor(
        args,
        true,
        None,
        Some(Box::new(monitor)),
        Arc::new(AtomicBool::new(false)),
    ));
    tokio::time::sleep(Duration::from_millis(100)).await;

    let mut req = format!("ws://127.0.0.1:{port}/levels")
        .into_client_request()
        .unwrap();
    req.headers_mut()
        .insert("Origin", "http://localhost:30000".parse().unwrap());
    let (mut ws, _) = tokio_tungstenite::connect_async(req).await.unwrap();
    let _hello = ws.next().await.unwrap().unwrap();

    // Right at MAX_WATCH_ENTRIES/MAX_WATCH_ENTRY_CHARS' own per-field boundary (64 entries of
    // 256 chars each), so `validate_watch_names` alone would accept this — only the raw
    // byte-size cap (JSON framing pushes the serialized frame past 16 KiB) can be catching it.
    let entry_shaped_but_oversized: Vec<String> = (0..64).map(|_| "y".repeat(256)).collect();
    let frame =
        serde_json::json!({ "type": "watch", "names": entry_shaped_but_oversized }).to_string();
    assert!(
        frame.len() > 16 * 1024,
        "test fixture must actually exceed the byte cap to exercise it"
    );
    ws.send(TMessage::Text(frame)).await.unwrap();

    let mut saw_discord = false;
    for _ in 0..10 {
        let msg = ws.next().await.unwrap().unwrap();
        let parsed: serde_json::Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
        if parsed["type"] == "levels"
            && parsed["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s["process"] == "discord")
        {
            saw_discord = true;
            break;
        }
    }
    assert!(
        saw_discord,
        "an over-byte-cap frame must be dropped before parsing, leaving the previous watch list in place"
    );

    server.abort();
}

#[tokio::test]
async fn timed_unlisted_origin_is_refused_before_the_hello_frame() {
    let port = free_port().await;
    let args = AudioMonitorArgs {
        port,
        allow_origin: vec!["http://localhost:30000".to_string()],
        watch: vec![],
    };
    let monitor = FakeMonitor::new(vec![Ok(vec![])]);
    let server = tokio::spawn(run_with_monitor(
        args,
        true,
        None,
        Some(Box::new(monitor)),
        Arc::new(AtomicBool::new(false)),
    ));
    tokio::time::sleep(Duration::from_millis(100)).await;

    let mut req = format!("ws://127.0.0.1:{port}/levels")
        .into_client_request()
        .unwrap();
    req.headers_mut()
        .insert("Origin", "http://evil.example".parse().unwrap());
    let err = tokio_tungstenite::connect_async(req).await;
    assert!(
        err.is_err(),
        "an unlisted origin must be refused, never upgraded"
    );

    server.abort();
}

#[tokio::test]
async fn timed_a_watch_frame_replaces_the_live_list_without_a_restart() {
    let port = free_port().await;
    let args = AudioMonitorArgs {
        port,
        allow_origin: vec!["http://localhost:30000".to_string()],
        watch: vec!["discord".to_string()],
    };
    let monitor = FakeMonitor::new(vec![Ok(vec![SessionLevel {
        process: "firefox".to_string(),
        peak: 0.9,
    }])]);
    let server = tokio::spawn(run_with_monitor(
        args,
        true,
        None,
        Some(Box::new(monitor)),
        Arc::new(AtomicBool::new(false)),
    ));
    tokio::time::sleep(Duration::from_millis(100)).await;

    let mut req = format!("ws://127.0.0.1:{port}/levels")
        .into_client_request()
        .unwrap();
    req.headers_mut()
        .insert("Origin", "http://localhost:30000".parse().unwrap());
    let (mut ws, _) = tokio_tungstenite::connect_async(req).await.unwrap();
    let _hello = ws.next().await.unwrap().unwrap();
    let first_levels = ws.next().await.unwrap().unwrap();
    let first_levels: serde_json::Value =
        serde_json::from_str(first_levels.to_text().unwrap()).unwrap();
    assert_eq!(first_levels["sessions"].as_array().unwrap().len(), 0); // "firefox" not watched yet

    ws.send(TMessage::Text(
        serde_json::json!({ "type": "watch", "names": ["firefox"] }).to_string(),
    ))
    .await
    .unwrap();
    // Drain frames until one reflects the new watch list (the exact next tick may race the
    // watch frame's processing).
    let mut saw_firefox = false;
    for _ in 0..10 {
        let msg = ws.next().await.unwrap().unwrap();
        let parsed: serde_json::Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
        if parsed["type"] == "levels"
            && parsed["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s["process"] == "firefox")
        {
            saw_firefox = true;
            break;
        }
    }
    assert!(
        saw_firefox,
        "a watch frame must replace the live list without a restart"
    );

    server.abort();
}

/// With no `--allow-origin`, every origin in `DEFAULT_ALLOWED_ORIGINS` (both schemes, both
/// loopback spellings) completes the upgrade and an unlisted one does not.
#[tokio::test]
async fn timed_the_default_allowlist_admits_all_four_default_origins() {
    let port = free_port().await;
    let args = AudioMonitorArgs {
        port,
        allow_origin: vec![],
        watch: vec![],
    };
    let server = tokio::spawn(run_with_monitor(
        args,
        true,
        None,
        Some(Box::new(FakeMonitor::new(vec![Ok(vec![])]))),
        Arc::new(AtomicBool::new(false)),
    ));
    tokio::time::sleep(Duration::from_millis(100)).await;

    for origin in super::DEFAULT_ALLOWED_ORIGINS {
        let mut req = format!("ws://127.0.0.1:{port}/levels")
            .into_client_request()
            .unwrap();
        req.headers_mut().insert("Origin", origin.parse().unwrap());
        let (mut ws, _) = tokio_tungstenite::connect_async(req)
            .await
            .unwrap_or_else(|e| panic!("{origin} refused: {e}"));
        let hello = ws.next().await.unwrap().unwrap();
        let hello: serde_json::Value = serde_json::from_str(hello.to_text().unwrap()).unwrap();
        assert_eq!(hello["type"], "hello", "{origin}");
    }
    let mut req = format!("ws://127.0.0.1:{port}/levels")
        .into_client_request()
        .unwrap();
    req.headers_mut()
        .insert("Origin", "https://evil.example".parse().unwrap());
    let refused = tokio_tungstenite::connect_async(req).await;
    let first = match refused {
        Err(_) => None,
        Ok((mut ws, _)) => ws.next().await,
    };
    assert!(
        !matches!(&first, Some(Ok(m)) if m.to_text().is_ok_and(|t| t.contains("hello"))),
        "an unlisted origin must never receive a hello frame"
    );
    server.abort();
}

#[test]
fn a_repeated_monitor_failure_is_logged_once() {
    let failed = Err(MonitorError::Backend("device gone".to_string()));
    let worked = Ok(Vec::new());
    let first = poll_failure_to_log(None, &failed);
    let text = first.expect("the first failure is logged");
    assert!(text.contains("device gone"), "{text}");
    assert_eq!(poll_failure_to_log(Some(&text), &failed), None);
    assert_eq!(poll_failure_to_log(Some(&text), &worked), None);
    assert_eq!(poll_failure_to_log(None, &failed), Some(text));
}
