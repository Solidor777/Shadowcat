//! These tests check what the receive loop does with frames the server already holds when the
//! send loop ends first: it applies each of them, in order, unless the connection ended because
//! the user was evicted, and it still ends however long the client keeps sending.

use std::time::Duration;

use futures_util::SinkExt;
use tokio_tungstenite::tungstenite::Message as ClientMessage;

use super::ingress_eviction::{next, note_intent, upgrade, Client, Seat};
use super::*;

/// Edits in one burst; each takes a database write, so the send loop can end while most of the
/// burst is still unread.
const BURST: u128 = 40;

/// A running test server, the room it serves and a client past its Welcome.
struct Joined {
    /// Server state the connection runs against.
    state: AppState,
    /// The room the client joined.
    room: Arc<crate::ws::room::Room>,
    /// The world joined.
    world: Uuid,
    /// The joining user.
    user: Uuid,
    /// The client end of the connection.
    ws: Client,
    /// The server task; aborted on drop of the test.
    server: tokio::task::JoinHandle<()>,
}

/// Starts a server with one world, connects a GM to it and waits for the Welcome.
async fn join() -> Joined {
    let state = crate::http::tests::initialized_state().await;
    let user = state
        .repo
        .create_user("MOCK_GM", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = state
        .repo
        .create_world_owned("W", user, 0)
        .await
        .unwrap()
        .id;
    let room = state
        .ws
        .rooms
        .get_or_create(state.repo.as_ref(), world)
        .await
        .unwrap()
        .unwrap();
    let seat = Seat {
        state: state.clone(),
        user,
        world,
    };
    let app = axum::Router::new()
        .route("/ws", axum::routing::get(upgrade))
        .with_state(seat);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/ws"))
        .await
        .unwrap();
    loop {
        let m = next(&mut ws).await.unwrap().unwrap();
        if m.to_text().unwrap_or("").contains("\"welcome\"") {
            break;
        }
    }
    Joined {
        state,
        room,
        world,
        user,
        ws,
        server,
    }
}

/// Sends `BURST` edits, then waits for the first confirmation, which shows the send loop is
/// running and the receive loop is partway through the burst.
async fn send_burst_and_wait_for_first_event(j: &mut Joined) {
    for n in 1..=BURST {
        j.ws.send(ClientMessage::text(note_intent(j.world, n)))
            .await
            .unwrap();
    }
    loop {
        let m = next(&mut j.ws).await.unwrap().unwrap();
        if m.to_text().unwrap_or("").contains("\"type\":\"event\"") {
            return;
        }
    }
}

/// Reads until the server ends the connection.
async fn until_closed(ws: &mut Client) {
    loop {
        match next(ws).await {
            None | Some(Err(_)) | Some(Ok(ClientMessage::Close(_))) => return,
            Some(Ok(_)) => {}
        }
    }
}

/// Every edit the server already received is applied when the send loop ends first (here by
/// server shutdown, which ends it at once and for certain).
#[tokio::test]
async fn every_received_edit_is_applied_after_the_send_loop_ended() {
    let mut j = join().await;
    let before = j.room.current_seq();
    send_burst_and_wait_for_first_event(&mut j).await;
    j.state.ws.trigger_shutdown();
    until_closed(&mut j.ws).await;
    // The connection task ends after its last applied edit.
    tokio::time::timeout(Duration::from_secs(10), async {
        while j.room.stats.connections.load(Ordering::Acquire) != 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the connection never left the room");
    assert_eq!(
        j.room.current_seq() - before,
        BURST as i64,
        "edits the server had already received were dropped"
    );
    j.server.abort();
}

/// Edits received before an eviction but not yet applied stay unapplied: the send loop ends
/// on the eviction and the receive loop does not run them.
#[tokio::test]
async fn edits_still_unread_at_an_eviction_are_not_applied() {
    let mut j = join().await;
    let before = j.room.current_seq();
    send_burst_and_wait_for_first_event(&mut j).await;
    j.room.raise_eviction_epoch(j.user);
    until_closed(&mut j.ws).await;
    tokio::time::timeout(Duration::from_secs(10), async {
        while j.room.stats.connections.load(Ordering::Acquire) != 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the connection never left the room");
    let applied = j.room.current_seq() - before;
    assert!(
        applied < BURST as i64,
        "every edit was applied after the eviction"
    );
    j.server.abort();
}

/// A client that keeps sending after the server ended the send loop cannot keep the connection
/// open: the receive loop handles only what it already held.
#[tokio::test]
async fn a_client_that_keeps_sending_cannot_hold_an_ended_connection_open() {
    let mut j = join().await;
    send_burst_and_wait_for_first_event(&mut j).await;
    j.state.ws.trigger_shutdown();
    let room = j.room.clone();
    let world = j.world;
    let mut ws = j.ws;
    let flood = tokio::spawn(async move {
        let mut n = BURST;
        while ws
            .send(ClientMessage::text(note_intent(world, n)))
            .await
            .is_ok()
        {
            n += 1;
            tokio::task::yield_now().await;
        }
    });
    tokio::time::timeout(Duration::from_secs(10), async {
        while room.stats.connections.load(Ordering::Acquire) != 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("a client that kept sending held the connection open");
    flood.abort();
    j.server.abort();
}
