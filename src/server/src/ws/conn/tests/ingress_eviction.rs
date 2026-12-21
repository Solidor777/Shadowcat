//! This test checks that the connection's receive loop applies no frame once the user's eviction
//! count has risen, although no `Evicted` frame reached the send loop.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message as ClientMessage;

use super::*;

/// An intent creating one note, with intent id `n`.
pub(super) fn note_intent(world: Uuid, n: u128) -> String {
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

/// The client end of a test connection.
type Client =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// The next frame from the server, or a failure after five seconds.
async fn next(
    ws: &mut Client,
) -> Option<Result<ClientMessage, tokio_tungstenite::tungstenite::Error>> {
    tokio::time::timeout(Duration::from_secs(5), ws.next())
        .await
        .expect("no frame from the server")
}

/// The user and world a test socket joins, handed to the upgrade route.
#[derive(Clone)]
pub(super) struct Seat {
    /// Server state the connection runs against.
    pub(super) state: AppState,
    /// The joining user.
    pub(super) user: Uuid,
    /// The world joined.
    pub(super) world: Uuid,
}

/// The upgrade route: seats the connection as `Seat::user` with no login step.
pub(super) async fn upgrade(
    ws: axum::extract::WebSocketUpgrade,
    axum::extract::State(seat): axum::extract::State<Seat>,
) -> axum::response::Response {
    let guard = seat.state.ws.connection_guard();
    ws.on_upgrade(move |socket| async move {
        handle_socket(
            socket,
            seat.state,
            Joining {
                user: seat.user,
                role: ServerRole::User,
                program: None,
            },
            seat.world,
            guard,
            None,
        )
        .await
    })
}

/// A write that arrives after the user's eviction count rose is not applied, even though the send
/// loop never read an `Evicted` frame: the receive loop checks the count itself.
#[tokio::test]
async fn timed_a_write_after_a_silent_eviction_is_not_applied() {
    let state = crate::http::tests::initialized_state().await;
    let gm = state
        .repo
        .create_user("MOCK_GM", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = state.repo.create_world_owned("W", gm, 0).await.unwrap();
    let room = state
        .ws
        .rooms
        .get_or_create(state.repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let seat = Seat {
        state: state.clone(),
        user: gm,
        world: world.id,
    };
    let app = axum::Router::new()
        .route("/ws", axum::routing::get(upgrade))
        .with_state(seat);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await });
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/ws"))
        .await
        .unwrap();

    // The Welcome means the connection read its role and its count.
    loop {
        let m = next(&mut ws).await.unwrap().unwrap();
        if m.to_text().unwrap_or("").contains("\"welcome\"") {
            break;
        }
    }

    // Control: before any eviction this write is applied.
    let before = room.current_seq();
    ws.send(ClientMessage::text(note_intent(world.id, 1)))
        .await
        .unwrap();
    loop {
        let m = next(&mut ws).await.unwrap().unwrap();
        let text = m.to_text().unwrap_or("");
        assert!(
            !text.contains("\"reject\""),
            "the control write was refused: {text}"
        );
        if text.contains("\"type\":\"event\"") {
            break;
        }
    }
    assert_eq!(
        room.current_seq(),
        before + 1,
        "the control write was not applied"
    );

    // The count rises with no frame, so only the receive loop's own check can stop the next write.
    room.raise_eviction_epoch(gm);
    ws.send(ClientMessage::text(note_intent(world.id, 2)))
        .await
        .unwrap();
    loop {
        match next(&mut ws).await {
            None | Some(Err(_)) | Some(Ok(ClientMessage::Close(_))) => break,
            Some(Ok(_)) => {}
        }
    }
    assert_eq!(
        room.current_seq(),
        before + 1,
        "a write was applied after the eviction count rose"
    );
    server.abort();
}
