//! These tests check what a connection does with the messages a client delivered before it closed
//! or before the server ended the connection: each is handled in the order sent, unless the user
//! was evicted, and the connection still ends however long the client keeps sending.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message as ClientMessage;

use super::ingress_eviction::{note_intent, upgrade, Seat};
use super::*;

/// Edits in one burst; each takes a database write, so the client can close while most of the
/// burst is still waiting to be handled.
const BURST: u128 = 100;

/// A client WebSocket carried over TLS.
type TlsClient =
    tokio_tungstenite::WebSocketStream<tokio_rustls::client::TlsStream<tokio::net::TcpStream>>;

/// A running HTTPS test server and the room it serves.
struct Joined {
    /// Server state the connection runs against.
    state: AppState,
    /// The room the client joined.
    room: Arc<crate::ws::room::Room>,
    /// The world joined.
    world: Uuid,
    /// The joining user.
    user: Uuid,
    /// The serve loop; each test aborts it when it ends.
    server: tokio::task::JoinHandle<crate::http::conn_serve::ServeOutcome>,
    /// The directory holding the server's certificate.
    _tls_dir: tempfile::TempDir,
}

/// Starts a server on the production serve loop and TLS listener with one world, connects a GM to
/// it over TLS and waits for the Welcome.
async fn join() -> (Joined, TlsClient) {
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
    let app = axum::Router::new()
        .route("/ws", axum::routing::get(upgrade))
        .with_state(Seat {
            state: state.clone(),
            user,
            world,
        });

    crate::tls::install_default_provider();
    let tls_dir = tempfile::tempdir().unwrap();
    let config = crate::config::Config {
        db: "sqlite::memory:".into(),
        tls_dir: Some(tls_dir.path().to_string_lossy().into_owned()),
        ..Default::default()
    };
    let runtime = crate::tls::TlsRuntime::start_with(
        &config,
        Arc::new(crate::tls::selfsigned::RcgenGenerator),
        crate::tls::selfsigned::SanSources::default(),
        time::OffsetDateTime::now_utc(),
    );
    let snapshot = runtime.resolver().expect("TLS is on").snapshot();
    let mut roots = rustls::RootCertStore::empty();
    for cert in [
        snapshot.fallback(),
        snapshot.public_fallback(),
        snapshot.host_fallback(),
    ] {
        roots.add(cert.certified_key().cert[0].clone()).unwrap();
    }
    let tls_config = rustls::ClientConfig::builder_with_provider(crate::tls::ring_provider())
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = tcp.local_addr().unwrap();
    let listener = crate::tls::listener::SniffListener::new(
        tcp,
        runtime,
        Arc::new(config),
        crate::tls::listener::Limits::default(),
    );
    let server = tokio::spawn(crate::http::conn_serve::serve_router(
        listener,
        app,
        std::future::pending::<()>(),
        crate::http::conn_serve::ConnLimits::default(),
        || {},
    ));

    let io = tokio::net::TcpStream::connect(addr).await.unwrap();
    let name = rustls::pki_types::ServerName::try_from("localhost").unwrap();
    let tls = tokio_rustls::TlsConnector::from(Arc::new(tls_config))
        .connect(name, io)
        .await
        .unwrap();
    let (mut ws, _) = tokio_tungstenite::client_async("wss://localhost/ws", tls)
        .await
        .unwrap();
    loop {
        let m = next(&mut ws).await.unwrap().unwrap();
        if m.to_text().unwrap_or("").contains("\"welcome\"") {
            break;
        }
    }
    let joined = Joined {
        state,
        room,
        world,
        user,
        server,
        _tls_dir: tls_dir,
    };
    (joined, ws)
}

/// The next frame from the server, or a failure after five seconds.
async fn next(
    ws: &mut TlsClient,
) -> Option<Result<ClientMessage, tokio_tungstenite::tungstenite::Error>> {
    tokio::time::timeout(Duration::from_secs(5), ws.next())
        .await
        .expect("no frame from the server")
}

/// Sends `BURST` edits and waits for the first confirmation, which shows the server is handling
/// the burst and is writing to the client.
async fn send_burst_and_wait_for_first_event(j: &Joined, ws: &mut TlsClient) {
    for n in 1..=BURST {
        ws.send(ClientMessage::text(note_intent(j.world, n)))
            .await
            .unwrap();
    }
    loop {
        let m = next(ws).await.unwrap().unwrap();
        if m.to_text().unwrap_or("").contains("\"type\":\"event\"") {
            return;
        }
    }
}

/// Waits until the connection has left the room, which is after its last handled message.
async fn until_left(room: &crate::ws::room::Room) {
    tokio::time::timeout(Duration::from_secs(20), async {
        while room.stats.connections.load(Ordering::Acquire) != 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the connection never left the room");
}

/// Reads until the server ends the connection.
async fn until_closed(ws: &mut TlsClient) {
    loop {
        match next(ws).await {
            None | Some(Err(_)) | Some(Ok(ClientMessage::Close(_))) => return,
            Some(Ok(_)) => {}
        }
    }
}

/// A client that sends a burst and closes the way a browser does, with a close frame and then the
/// socket, while the server is writing to it: every edit it sent is applied.
#[tokio::test]
async fn every_edit_is_applied_when_the_client_sends_a_close_frame_and_leaves() {
    let (j, mut ws) = join().await;
    let before = j.room.current_seq();
    send_burst_and_wait_for_first_event(&j, &mut ws).await;
    let _ = ws.close(None).await;
    drop(ws);
    until_left(&j.room).await;
    let applied = j.room.current_seq() - before;
    j.server.abort();
    assert_eq!(applied, BURST as i64, "edits the client sent were dropped");
}

/// A client whose socket goes away with no close frame, while the server is writing to it: every
/// edit it sent is applied.
#[tokio::test]
async fn every_edit_is_applied_when_the_clients_socket_just_goes_away() {
    let (j, mut ws) = join().await;
    let before = j.room.current_seq();
    send_burst_and_wait_for_first_event(&j, &mut ws).await;
    drop(ws);
    until_left(&j.room).await;
    let applied = j.room.current_seq() - before;
    j.server.abort();
    assert_eq!(applied, BURST as i64, "edits the client sent were dropped");
}

/// Edits applied after `evict` ran, with the connection partway through a burst.
async fn applied_after(evict: impl FnOnce(&Joined)) -> i64 {
    let (j, mut ws) = join().await;
    send_burst_and_wait_for_first_event(&j, &mut ws).await;
    evict(&j);
    let at_eviction = j.room.current_seq();
    until_closed(&mut ws).await;
    until_left(&j.room).await;
    let applied = j.room.current_seq() - at_eviction;
    j.server.abort();
    applied
}

/// After a user's eviction, at most the one edit already being handled is applied.
#[tokio::test]
async fn at_most_one_edit_is_applied_after_an_eviction() {
    let applied = applied_after(|j| j.room.raise_eviction_epoch(j.user)).await;
    assert!(
        applied <= 1,
        "{applied} edits were applied after the eviction"
    );
}

/// After the whole room is evicted, as when its world is deleted, at most the one edit already
/// being handled is applied.
#[tokio::test]
async fn at_most_one_edit_is_applied_after_the_whole_room_is_evicted() {
    let applied = applied_after(|j| j.room.evict_all()).await;
    assert!(
        applied <= 1,
        "{applied} edits were applied after the eviction"
    );
}

/// A client that keeps sending after the server ended the send loop cannot keep the connection
/// open: only the messages already queued are handled.
#[tokio::test]
async fn a_client_that_keeps_sending_cannot_hold_an_ended_connection_open() {
    let (j, mut ws) = join().await;
    send_burst_and_wait_for_first_event(&j, &mut ws).await;
    j.state.ws.trigger_shutdown();
    let world = j.world;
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
    until_left(&j.room).await;
    flood.abort();
    j.server.abort();
}

/// The reader queues frames up to its budget, then waits; handling a queued frame lets it queue
/// the next.
#[tokio::test]
async fn the_reader_holds_no_more_than_its_budget() {
    let frames =
        futures_util::stream::iter((0..4).map(|_| Ok::<_, axum::Error>(Message::Text("x".into()))));
    let budget = Arc::new(tokio::sync::Semaphore::new(2 * INBOUND_FRAME_MIN_COST));
    let (tx, mut rx) = mpsc::unbounded_channel();
    let reader = tokio::spawn(read_ahead(frames, tx, budget, Uuid::nil(), Uuid::nil()));
    let first = rx.recv().await.unwrap();
    let _second = rx.recv().await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(
        rx.try_recv().is_err(),
        "a third frame was queued past the budget"
    );
    assert!(!reader.is_finished());
    drop(first);
    let third = tokio::time::timeout(Duration::from_secs(5), rx.recv()).await;
    assert!(
        matches!(third, Ok(Some(_))),
        "the reader did not resume after a frame was handled"
    );
}
