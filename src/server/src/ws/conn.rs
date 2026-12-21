//! WebSocket upgrade and per-connection ingress/egress tasks.
//!
//! All socket writes happen in the egress task (it owns the sink). The ingress
//! task parses client frames and forwards intents to egress over an mpsc
//! channel, or publishes directly to the room. The egress task multiplexes the
//! lossy broadcast stream (with a sequence guard + lag-driven resync) and the
//! ingress intent channel onto the one socket.

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two deny attributes below.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::sync::atomic::Ordering;
use std::sync::Arc;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::response::Response;
use axum::Extension;
use futures_util::stream::StreamExt;
use futures_util::{Sink, SinkExt, Stream};
use serde::Deserialize;
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::auth::role::ServerRole;
use crate::auth::session::AuthUser;
use crate::data::command::WriteOrigin;
use crate::data::document::WorldCapDefaults;
use crate::data::membership::PermissionContext;
use crate::data::repository::Repository;
use crate::data::sqlite::SqliteRepository;
use crate::http::AppState;
use crate::ws::bounded_sink::CLOSE_SEND_TIMEOUT;
use crate::ws::protocol::{
    AudioListenAsInput, AudioTransportInput, ChoosePortalInput, ClientMsg, DeleteMessageInput,
    DrawTableInput, EditMessageInput, EmoteInput, HelloInput, IntentInput, MoveRequestInput,
    MoveStreamReply, OpenPortalInput, PathErrorReason, PathResultReply, PathfindInput,
    PlaceEffectInput, PlayVfxInput, PresentNoteInput, RecalcRollInput, RejectReason,
    ResetExploredFogInput, ResyncRequestInput, ReviseAudienceInput, RulerUpdateInput,
    ScenePingInput, SceneSubscribeInput, SceneUnsubscribeInput, SearchInput, SearchResultReply,
    SendMessageInput, ServerMsg, TimePingInput, ToggleDoorInput, UnsubscribeInput, WsErrorCode,
};
use crate::ws::room::Room;
use crate::ws::ruler::{canonical, origin_admissible, points_admissible, RULER_RATE_PER_MIN};
use crate::ws::scene_broadcast_permitted;
use crate::ws::time::now_millis;
use crate::ws::MESSAGE_RATE_PER_MIN;

/// Query parameters of the `/ws` upgrade request.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::conn::WsQuery;
///
/// let q: WsQuery = serde_json::from_value(serde_json::json!({
///     "world": "00000000-0000-0000-0000-000000000000"
/// })).unwrap();
/// assert_eq!(q.world, uuid::Uuid::nil());
/// ```
#[derive(Debug, Deserialize)]
pub struct WsQuery {
    /// The world the connection joins.
    pub world: Uuid,
}

/// Intents the ingress task hands to the egress task (which owns the sink).
enum Egress {
    /// Deliver a ready frame to this connection.
    Frame(Arc<ServerMsg>),
    /// Send a time-calibration reply.
    TimePong {
        /// Echo of the ping's client send time.
        client_t0: i64,
        /// Server wall-clock at reply, ms.
        server_t: i64,
    },
    /// Run a resync replay from this seq.
    Resync(i64),
    /// Register a live search subscription (the egress task owns the registry).
    Subscribe {
        /// Subscription correlation token.
        request_id: Uuid,
        /// The live query text.
        query: String,
        /// Top-N size.
        limit: u32,
        /// Narrows the live query to the listed doc_types (empty = every
        /// type); already cap-checked by the ingress arm before this is sent.
        doc_types: Vec<String>,
    },
    /// Cancel a live search subscription.
    Unsubscribe {
        /// The subscription to cancel.
        request_id: Uuid,
    },
    /// Register a derived scene-channel subscription (egress-owned). `as_user` (GM-only
    /// see-as-player) is authorized + resolved in the egress handler.
    SceneSubscribe {
        /// Subscription correlation token.
        request_id: Uuid,
        /// Channel name.
        channel: String,
        /// GM-only see-as-player target (authorized in the egress handler).
        as_user: Option<Uuid>,
        /// The level explored-fog accumulation/emission is scoped to (`None` = implicit
        /// ground; normalized to `""` at insertion — see `SceneSub::level`).
        level: Option<String>,
    },
    /// Cancel a derived scene-channel subscription.
    SceneUnsubscribe {
        /// The subscription to cancel.
        request_id: Uuid,
    },
    /// Set (or clear) the connection's spatial-audio listening override (`ClientMsg::
    /// AudioListenAs`'s forward); the egress task owns the value every `compute_derived`
    /// call this connection makes reads.
    AudioListenAs {
        /// The token to listen as, or `None` to clear the override.
        token: Option<Uuid>,
    },
}

/// Per-block cap (`system`, `engine`, `base`) a single document body can carry,
/// enforced at `data::validation::validate_system_size`. A Create op's document
/// therefore fits in at most three such blocks before counting embedded children.
const MAX_DOCUMENT_BLOCK_BYTES: usize = crate::data::validation::MAX_SYSTEM_BYTES;

/// Sizing assumption for the largest *legitimate* client-authored `Intent` frame this
/// protocol admits: one document at its three-block cap (`system`+`engine`+`base`, see
/// `MAX_DOCUMENT_BLOCK_BYTES`). This crate places no explicit cap on `ClientMsg::Intent.ops`'s
/// length or on embedded-child count/depth, so a batch of several such documents (e.g. a
/// multi-select move/duplicate) is the realistic upper bound a legitimate client sends in one
/// frame — sized generously below at `WS_MAX_MESSAGE_BYTES`, never assumed unbounded.
const MAX_INTENT_DOCS: usize = 16;

/// Upper bound on one WebSocket message/frame, in bytes, set on both `max_message_size` and
/// `max_frame_size` in `ws_handler`'s `WebSocketUpgrade`. Derived from `MAX_INTENT_DOCS`
/// documents each at `3 * MAX_DOCUMENT_BLOCK_BYTES`, plus 64 KiB of headroom for JSON
/// structural overhead (field names, string escaping, the frame envelope) — never a bare
/// magic number. Well below `config::Config::default`'s `upload_max_bytes` (25 MiB): a WS
/// frame is never the transport for a large asset, which uploads over HTTP instead.
const WS_MAX_MESSAGE_BYTES: usize = MAX_INTENT_DOCS * 3 * MAX_DOCUMENT_BLOCK_BYTES + 64 * 1024;

/// Interval between server-initiated `ServerMsg::Ping` heartbeats on an otherwise-idle
/// connection, driven by `egress_loop`'s periodic timer arm.
const PING_INTERVAL: std::time::Duration = std::time::Duration::from_secs(30);
/// Liveness timeout: a connection with no inbound frame of ANY kind (a `ClientMsg::Pong`
/// reply or anything else — `handle_socket`'s ingress arm stamps `EgressConnState.
/// last_activity` on every frame it receives, not only recognized ones) for this long is
/// treated as dead; `egress_loop` sends a Close frame and exits so the room stops fanning
/// out to a socket nobody is reading. Set to exactly 3x `PING_INTERVAL`: a client that misses
/// one heartbeat still gets a second full interval to answer (covering a transient network
/// stall or a slow event loop) before the connection is dropped, while staying tight enough
/// that a genuinely dead socket is reclaimed within three heartbeat periods rather than
/// lingering indefinitely.
const PING_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(90);

/// Max live search subscriptions per connection; a subscribe beyond this is
/// rejected with `SearchError`.
const MAX_SUBSCRIPTIONS: usize = 16;
/// Max derived scene-channel subscriptions per connection.
const MAX_SCENE_SUBSCRIPTIONS: usize = 16;
/// Coalescing window: a burst of Events triggers at most one re-run per window.
const SEARCH_DEBOUNCE: std::time::Duration = std::time::Duration::from_millis(150);

/// A live search subscription's stored state.
struct Sub {
    /// The live query text.
    query: String,
    /// Top-N size.
    limit: u32,
    /// Narrows the live query to the listed doc_types (empty = every type).
    doc_types: Vec<String>,
    /// Last delivered result identity, in rank order. Used to suppress a push
    /// when re-evaluation yields an identical top-N.
    fingerprint: Vec<(Uuid, u64, i64)>,
}

/// A derived scene-channel subscription's stored state. `fingerprint` is the
/// last delivered payload; a re-eval pushes only when it changes. `view_ctx` is the effective
/// context the channel is computed for: the connection's own ctx, or — for a GM see-as-player
/// subscription — the server-resolved target player's context.
struct SceneSub {
    /// Channel name.
    channel: String,
    /// Last delivered payload; a re-eval pushes only on change.
    fingerprint: Option<serde_json::Value>,
    /// The context the channel is computed for (own, or GM see-as target).
    view_ctx: PermissionContext,
    /// The level explored-fog accumulation/emission is scoped to (`""` = implicit ground —
    /// the `None` spelling is normalized away at insertion, so every reader sees one form).
    level: String,
}

/// A cheap, order-sensitive identity of a result page for no-op suppression:
/// `(doc_id, score-bits, updated_at)` per hit. Including `updated_at` makes a
/// content edit that leaves rank/score unchanged still push a fresh snippet.
fn search_fingerprint(hits: &[crate::data::search::SearchHit]) -> Vec<(Uuid, u64, i64)> {
    hits.iter()
        .map(|h| (h.document.id, h.score.to_bits(), h.document.updated_at))
        .collect()
}

/// Session-gated upgrade. `AuthUser` enforces authentication (401 without a
/// session) before the socket is established.
///
/// # Examples
///
/// ```
/// use std::sync::atomic::AtomicBool;
/// use std::sync::Arc;
/// use shadowcat::config::Config;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::{router, AppState};
///
/// # #[tokio::main] async fn main() {
/// let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let state = AppState {
///     repo,
///     config: Arc::new(Config::default()),
///     setup_token: None,
///     initialized: Arc::new(AtomicBool::new(true)),
///     ws: shadowcat::ws::WsState::new(),
///     upload_rate: Arc::new(shadowcat::http::assets::UploadRateLimiter::new()),
///     uploads: Arc::new(shadowcat::http::assets::uploads::UploadSessions::new()),
///     auth_throttle: Arc::new(shadowcat::http::throttle::AuthThrottle::new()),
///     write_barrier: Arc::new(tokio::sync::RwLock::new(())),
///     preview_fetch_locks: Arc::new(dashmap::DashMap::new()),
///     file_permits: Arc::new(shadowcat::http::assets::permits::StreamedFilePermits::production()),
///     tls: shadowcat::tls::TlsRuntime::disabled(),
///     portmap: shadowcat::portmap::PortMapRuntime::disabled(),
///     trash: std::sync::Arc::new(shadowcat::trash::Trash::new(std::env::temp_dir(), shadowcat::trash::TrashRetention::Disabled)),
/// };
/// // `router` wires this handler at `GET /ws` (HTTP/1.1 upgrade) and `CONNECT /ws` (RFC 8441,
/// // WebSockets over HTTP/2); see `http::router`'s own example.
/// // A real socket is required: `WebSocketUpgrade` extraction needs hyper's
/// // actual upgrade machinery, absent from the in-process mock transport.
/// let server = axum_test::TestServer::builder()
///     .http_transport()
///     .build(router(state).await)
///     .unwrap();
///
/// // `AuthUser` runs after the upgrade headers parse, so a well-formed-but-
/// // unauthenticated upgrade attempt is refused with 401 before any socket
/// // is established.
/// let resp = server
///     .get(&format!("/ws?world={}", uuid::Uuid::nil()))
///     .add_header(axum::http::header::CONNECTION, "upgrade")
///     .add_header(axum::http::header::UPGRADE, "websocket")
///     .add_header("sec-websocket-version", "13")
///     .add_header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
///     .await;
/// resp.assert_status_unauthorized();
/// # }
/// ```
pub async fn ws_handler(
    ws: WebSocketUpgrade,
    user: AuthUser,
    State(state): State<AppState>,
    Query(q): Query<WsQuery>,
    lease: Option<Extension<crate::http::conn_serve::ConnLease>>,
    tunnel: Option<Extension<crate::http::conn_serve::TunnelProbe>>,
) -> Response {
    // The connection's lease (absent when the router is not served through
    // `http::conn_serve::serve_router`) moves into the session task: hyper runs an HTTP/2
    // WebSocket as a detached upgrade, so this lease is the only thing that keeps the
    // connection counted as busy (HTTP/2 idle bound) and its cap slot held while the session
    // lives.
    let lease = lease.map(|Extension(l)| l);
    // The session's own HTTP/2 stream (absent over HTTP/1): lets the sink see how far ahead of the
    // wire the session is, which hyper's tunnel task never reports.
    let tunnel = tunnel.map(|Extension(t)| t);
    // Acquired HERE, synchronously, still within the HTTP request cycle hyper's own
    // graceful-shutdown accounting tracks — never inside the task `on_upgrade` spawns. That
    // task starts running strictly AFTER the 101 response is written, so if the guard were
    // taken there instead, `WsState::live_connection_count` could read zero and
    // `WsState::wait_for_drain` could return before the spawned task has run its first line —
    // the exact drain-accounting gap this ordering closes. Moved into the upgrade closure so
    // `handle_socket` holds it for the connection's whole lifetime; `handle_socket` must never
    // acquire a second one.
    let connection_guard = state.ws.connection_guard();
    ws.max_message_size(WS_MAX_MESSAGE_BYTES)
        .max_frame_size(WS_MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| async move {
            let _lease = lease;
            handle_socket(
                socket,
                state,
                user.id,
                user.role,
                q.world,
                connection_guard,
                tunnel,
            )
            .await
        })
}

/// Serialize a server frame to a text WS message. Serializing our own types
/// never fails.
fn text(msg: &ServerMsg) -> Message {
    Message::Text(serde_json::to_string(msg).unwrap().into())
}

/// Map a write-path error to the client-actionable reject category, plus an optional
/// player-presentable detail string carried on `ServerMsg::Reject.detail`.
fn reject_reason(e: &crate::data::DataError) -> (RejectReason, Option<String>) {
    use crate::data::DataError::*;
    match e {
        Forbidden => (RejectReason::Forbidden, None),
        Conflict(_) => (RejectReason::Conflict, None),
        OpFailed(m) => (RejectReason::Invalid, Some(m.clone())),
        Validator(fault) => (
            RejectReason::Invalid,
            Some(format!("validator {} faulted", fault.module)),
        ),
        _ => (RejectReason::Invalid, None),
    }
}

/// Redact a `StoredCommand`-carrying `Event` frame for `ctx` (per-recipient, seq-preserving)
/// and send it, reduced to the plain wire `ServerMsg::Event` at this — the ONLY — point where it
/// is serialized. Used for live broadcast delivery AND replay (the same path).
async fn send_filtered_event<S>(
    sink: &mut S,
    repo: &dyn Repository,
    room: &Room,
    ctx: &PermissionContext,
    world_defaults: &WorldCapDefaults,
    stored: &crate::data::snapshot::StoredCommand,
) -> Result<(), ()>
where
    S: Sink<Message> + Unpin,
{
    // Loads complete BEFORE the guard: no lock across await. The guard is held only around the
    // synchronous core — the same short-read-guard discipline as clip_move_stream.
    let current = crate::data::permission::load_current_docs(repo, &stored.command).await;
    let filtered = {
        let ecs = room.scene().read().await;
        crate::data::permission::filter_command(
            &stored.command,
            &stored.snapshot,
            ctx,
            world_defaults,
            &current,
            |id| ecs.actor(id),
        )
    };
    // The intent id is the author's correlation token and goes to the author only.
    let intent_id = stored
        .intent_id
        .filter(|_| stored.command.author == ctx.user_id);
    let out = ServerMsg::Event {
        command: filtered,
        intent_id,
    };
    sink.send(text(&out)).await.map_err(|_| ())
}

/// Sends a Close frame, giving up after `CLOSE_SEND_TIMEOUT`. The result is ignored by every
/// caller: the session is ending either way.
async fn send_close<S>(sink: &mut S)
where
    S: Sink<Message> + Unpin,
{
    let _ = tokio::time::timeout(CLOSE_SEND_TIMEOUT, sink.send(Message::Close(None))).await;
}

/// Sends one error frame and then a Close frame. Every send is bounded by the sink
/// (`BoundedSink`), so a peer that is not reading cannot hold the session task here. A failed
/// error send ends the refusal without a Close: a send fails only when the peer stopped reading
/// or the socket is dead, and the Close would wait on the same condition, so once shutdown is
/// signalled the whole refusal stays inside one `CLOSE_SEND_TIMEOUT`.
async fn reject_join<S>(sink: &mut S, code: WsErrorCode, message: &str)
where
    S: Sink<Message> + Unpin,
{
    let sent = sink
        .send(text(&ServerMsg::Error {
            code,
            message: message.into(),
        }))
        .await;
    if sent.is_err() {
        return;
    }
    send_close(sink).await;
}

/// The refusal frame a `DataError` from the join path maps to, as `(code, message)`.
///
/// Only a real `Forbidden` (a non-member) reads as a membership refusal, which the client treats
/// as terminal; every other error (a database or serialization failure) is `Internal`, which the
/// client treats as transient and retries. This function never produces `WorldNotFound`: that
/// answer has one source, `RoomRegistry::get_or_create`'s `Ok(None)`, which `handle_socket`
/// replies to itself.
fn join_refusal(e: &crate::data::DataError) -> (WsErrorCode, &'static str) {
    match e {
        crate::data::DataError::Forbidden => (WsErrorCode::Forbidden, "not a member of this world"),
        _ => (WsErrorCode::Internal, "internal"),
    }
}

/// Reads and discards inbound frames until the peer's Close or the end of the stream. A refused
/// client has already sent its `hello`; closing a TCP socket that still holds unread data makes
/// the OS reset the connection, which discards the refusal frame still in flight to the peer.
/// Draining first lets the Close handshake finish.
///
/// Two bounds end the wait: `CLOSE_SEND_TIMEOUT` from the start (a silent peer), and the shutdown
/// signal (`shutdown` set, now or later), which ends it at once. Once sessions are told to close,
/// the server is going away and the drain only spares the peer a connection reset, so it must not
/// add a wait after the refusal's own bounded sends.
async fn drain_inbound<R>(stream: &mut R, mut shutdown: tokio::sync::watch::Receiver<bool>)
where
    R: Stream<Item = Result<Message, axum::Error>> + Unpin,
{
    let read_to_close = async {
        while let Some(Ok(frame)) = stream.next().await {
            if matches!(frame, Message::Close(_)) {
                break;
            }
        }
    };
    let signalled = async {
        let _ = shutdown.wait_for(|set| *set).await;
    };
    let _ = tokio::time::timeout(CLOSE_SEND_TIMEOUT, async {
        tokio::select! {
            () = read_to_close => {}
            () = signalled => {}
        }
    })
    .await;
}

/// Sends the `(code, message)` refusal frame and a Close through `sink` (`reject_join`), then
/// drains the peer's inbound frames from `stream` (`drain_inbound`). The sink and the stream are
/// the two halves of one socket; the caller drops them after this returns.
async fn refuse_streams<S, R>(
    sink: &mut S,
    stream: &mut R,
    shutdown: tokio::sync::watch::Receiver<bool>,
    code: WsErrorCode,
    message: &str,
) where
    S: Sink<Message> + Unpin,
    R: Stream<Item = Result<Message, axum::Error>> + Unpin,
{
    reject_join(sink, code, message).await;
    drain_inbound(stream, shutdown).await;
}

/// Refuses a join on `socket`: splits it, bounds the sink (`WsState::bounded_sink`) and refuses
/// through the halves (`refuse_streams`) before the socket drops.
async fn refuse_socket(
    state: &AppState,
    socket: WebSocket,
    tunnel: Option<crate::http::conn_serve::TunnelProbe>,
    code: WsErrorCode,
    message: &str,
) {
    let (sink, mut stream) = socket.split();
    let mut sink = state.ws.bounded_sink(sink, &state.config, tunnel);
    refuse_streams(
        &mut sink,
        &mut stream,
        state.ws.shutdown.clone(),
        code,
        message,
    )
    .await;
}

/// Maps a join-path `DataError` through `join_refusal`, logs it (a membership refusal at info,
/// anything else at warn with the error), replies with the refusal frame and a Close, and drains
/// the peer's inbound frames before the socket drops (`refuse_socket`).
async fn refuse_join(
    state: &AppState,
    socket: WebSocket,
    tunnel: Option<crate::http::conn_serve::TunnelProbe>,
    world_id: Uuid,
    user_id: Uuid,
    e: &crate::data::DataError,
) {
    let (code, message) = join_refusal(e);
    if code == WsErrorCode::Forbidden {
        tracing::info!(world = %world_id, user = %user_id, "ws join denied: not a member");
    } else {
        tracing::warn!(world = %world_id, user = %user_id, error = %e, "ws join failed");
    }
    refuse_socket(state, socket, tunnel, code, message).await;
}

/// Send a non-`Event` broadcast frame unchanged. `MoveStream` must never reach here — it
/// requires per-recipient clipping in the egress loop (`clip_move_stream`); this guard catches a
/// future routing regression at test time.
async fn send_plain<S>(sink: &mut S, msg: &ServerMsg) -> Result<(), ()>
where
    S: Sink<Message> + Unpin,
{
    debug_assert!(
        !matches!(msg, ServerMsg::MoveStream(_)),
        "MoveStream must be clipped per-recipient in egress_loop, not sent via send_plain"
    );
    sink.send(text(msg)).await.map_err(|_| ())
}

/// Dispatch a `RoomEvent` to its wire representation: `Event` frames are redacted per-recipient
/// via `send_filtered_event`; every other frame passes through `send_plain` unchanged. Shared by
/// live broadcast delivery and replay (`replay`).
async fn send_room_event<S>(
    sink: &mut S,
    repo: &dyn Repository,
    room: &Room,
    ctx: &PermissionContext,
    world_defaults: &WorldCapDefaults,
    ev: &crate::ws::room::RoomEvent,
) -> Result<(), ()>
where
    S: Sink<Message> + Unpin,
{
    match ev {
        crate::ws::room::RoomEvent::Event(stored) => {
            send_filtered_event(sink, repo, room, ctx, world_defaults, stored).await
        }
        crate::ws::room::RoomEvent::Other(msg) => send_plain(sink, msg.as_ref()).await,
    }
}

/// One connection's lifetime: splits the socket into an ingress task (parses
/// frames, applies intents through the one write path) and an egress task
/// (owns the sink + subscription registries). A third task, `read_ahead`, takes frames off the
/// socket into a queue limited to `INBOUND_QUEUE_BYTES`. The receive loop handles the queued frames
/// in order; it ends when the queue is empty and the socket has closed, when a Close frame is
/// handled, or when the user is evicted. When the send loop ends first, reading stops and the
/// frames already queued are still handled, with their replies dropped.
///
/// # Examples
///
/// ```text
/// // Spawned by the /ws upgrade handler once auth + world membership pass.
/// ```
async fn handle_socket(
    socket: WebSocket,
    state: AppState,
    user_id: Uuid,
    user_role: ServerRole,
    world_id: Uuid,
    _connection_guard: crate::ws::ConnectionGuard,
    tunnel: Option<crate::http::conn_serve::TunnelProbe>,
) {
    // Held for this whole task's lifetime (every `return` path below drops it, including a
    // panic unwind): this is what makes this connection observable to
    // `WsState::wait_for_drain` during graceful shutdown. Acquired by the CALLER
    // (`ws_handler`), synchronously, before `on_upgrade` ever spawns this task — see
    // `ws_handler`'s own doc for why acquiring it in here instead would leave a window where
    // `wait_for_drain` can return before this task has run its first line.
    let repo = state.repo.clone();
    let shutdown = state.ws.shutdown.clone();
    let room = match state.ws.rooms.get_or_create(repo.as_ref(), world_id).await {
        Ok(Some(r)) => r,
        Ok(None) => {
            refuse_socket(
                &state,
                socket,
                tunnel,
                WsErrorCode::WorldNotFound,
                "world not found",
            )
            .await;
            return;
        }
        Err(e) => {
            refuse_join(&state, socket, tunnel, world_id, user_id, &e).await;
            return;
        }
    };

    // Membership gate: a non-member non-admin cannot build a PermissionContext,
    // so cannot join. The context, resolved once here, authorizes writes and
    // filters every outgoing frame for the rest of the connection.
    // Read before the role so an eviction that commits after the role read is seen as a count
    // change, and one that committed earlier makes the role read below fail or return the new role.
    let joined_epoch = room.eviction_epoch(user_id);
    let ctx = match repo.permission_context(world_id, user_id, user_role).await {
        Ok(c) => c,
        Err(e) => {
            refuse_join(&state, socket, tunnel, world_id, user_id, &e).await;
            return;
        }
    };

    // Lazy world-config reseed: backfills a pre-existing world and self-heals
    // a deleted singleton on the next join; a failed pass (a lost seed race
    // is swallowed inside) degrades to a log line — a join never fails here.
    if let Err(e) = reseed_world_config(&room, repo.as_ref(), &state.config.modules_path()).await {
        tracing::warn!(world = %world_id, error = %e, "world-config reseed failed; continuing join");
    }

    room.stats.connections.fetch_add(1, Ordering::AcqRel);
    tracing::info!(world = %world_id, user = %user_id, "ws connected");
    let (rx, current_seq) = room.subscribe();
    // Subscribed before the announce so the opening connection receives its own online frame.
    if room.presence_connect(user_id) {
        room.broadcast_aux(ServerMsg::Presence {
            user: user_id,
            online: true,
        });
        // A world whose sounds were stopped starts its scene background for the first arrival.
        let now = crate::ws::time::now_millis();
        if room.audio_note_entry(now) {
            room.restart_audio(repo.as_ref(), now).await;
        }
    }
    let (sink, stream) = socket.split();
    let (etx, erx) = mpsc::channel::<Egress>(64);

    // Egress task owns the sink: sends Welcome, then multiplexes broadcast +
    // ingress intents with a per-connection sequence guard.
    let egress_room = room.clone();
    let egress_repo = repo.clone();
    let modules_dir = state.config.modules_path();
    let module_scan_cache = state.ws.module_scan_cache.clone();
    // Seeded at connect time, not the epoch: a freshly-opened connection must not read as
    // already-silent before its first inbound frame has had a chance to arrive. `std::time::
    // Instant`, never `SystemTime`/`now_millis` — a wall-clock step (an NTP correction, a
    // manual clock change) must not be able to fabricate or erase silence. A `std::sync::Mutex`
    // (never a `tokio::sync::Mutex`) is enough: the guard is never held across an `.await`,
    // just a synchronous read-or-write of one `Instant`.
    let last_activity = Arc::new(std::sync::Mutex::new(std::time::Instant::now()));
    let egress_last_activity = last_activity.clone();
    let mut egress = tokio::spawn(egress_loop(
        state.ws.bounded_sink(sink, &state.config, tunnel),
        rx,
        erx,
        EgressConnState {
            room: egress_room,
            repo: egress_repo,
            ctx,
            joined_epoch,
            current_seq,
            modules_dir,
            module_scan_cache,
            shutdown,
            last_activity: egress_last_activity,
        },
    ));

    // Ingress: parse client frames, forward intents to egress / publish.
    // Per-user ping budget (shared across this user's connections; survives reconnect).
    let ping_rate = state.ws.ping_rate.clone();
    // Per-user emote budget (shared across this user's connections) — a SEPARATE bucket
    // from `ping_rate`, so neither relay can starve the other.
    let emote_rate = state.ws.emote_rate.clone();
    // Per-user chat flood budget (shared across this user's connections).
    let message_rate = state.ws.message_rate.clone();
    // Per-user audio-transport budget (shared across this user's connections) — its own
    // bucket, so transport spam cannot starve pings/emotes/chat and vice versa.
    let audio_rate = state.ws.audio_rate.clone();
    // Per-user VFX one-shot budget (shared across this user's connections) — a SEPARATE
    // bucket from ping/emote/message, so a VFX burst cannot starve any other relay.
    let vfx_rate = state.ws.vfx_rate.clone();
    // Per-user shared-ruler budget (shared across this user's connections) — its own bucket, so
    // a live ruler drag cannot starve any other relay and vice versa.
    let ruler_rate = state.ws.ruler_rate.clone();
    // Link-preview fetch client and budget (shared across all connections and worlds) and the
    // outcome cache (keyed by world and URL).
    let preview_client = state.ws.link_preview_client.clone();
    let preview_cache = state.ws.link_preview_cache.clone();
    let preview_rate = state.ws.preview_rate.clone();
    // Set once the send loop has ended; replies then have nowhere to go and are dropped.
    let mut egress_ended = false;
    // `read_ahead` takes frames off the socket in its own task, so what the client already
    // delivered leaves the operating system's receive buffer while a handler is still working.
    // Bytes the operating system still holds unread when the connection resets can be lost: no
    // code in this process can take them back.
    let (itx, mut irx) = mpsc::unbounded_channel();
    let reader_waiting = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let reader = tokio::spawn(read_ahead(
        stream,
        itx,
        Arc::new(tokio::sync::Semaphore::new(INBOUND_QUEUE_BYTES)),
        reader_waiting.clone(),
        room.clone(),
        user_id,
    ));
    loop {
        tokio::select! {
                    biased;
                    // The send loop ended (a dead or stalled socket, a close, a shutdown, an
                    // eviction). Reading stops here; the frames already queued are still handled
                    // in order, at most `INBOUND_QUEUE_BYTES` of them, so a client that keeps
                    // sending cannot hold the connection open. An eviction is caught by the epoch
                    // check below, which applies to every frame.
                    _ = &mut egress, if !egress_ended => {
                        egress_ended = true;
                        // An eviction drops what the reader holds on purpose; any other end drops
                        // a message the reader holds while the queue is full, and everything
                        // behind it.
                        log_dropped_inbound(
                            reader_waiting.load(Ordering::Acquire),
                            room.eviction_epoch(user_id) != joined_epoch,
                            world_id,
                            user_id,
                        );
                        reader.abort();
                    }
                    frame = irx.recv() => {
                        // `_queued` returns the frame's bytes to the queue limit once it is handled.
                        let Some((frame, _queued)) = frame else { break };
                        // A revoked role applies no further frame, whether or not egress has
                        // read the `Evicted` frame yet.
                        if room.eviction_epoch(user_id) != joined_epoch {
                            break;
                        }
                        // Liveness stamp: ANY inbound frame counts, not only a recognized
                        // `ClientMsg::Pong` -- a client that is merely quiet on the heartbeat
                        // reply but actively sending other traffic (intents, search, etc.) is
                        // just as alive as one that dutifully answers pings. Monotonic
                        // (`std::time::Instant`), never wall-clock — see `last_activity`'s doc.
                        // A poisoned mutex still yields its last-written value via `into_inner`:
                        // a stale liveness stamp is not an invariant worth ending this task over.
                        *last_activity
                            .lock()
                            .unwrap_or_else(|e| e.into_inner()) = std::time::Instant::now();
                        match frame {
                            Message::Text(t) => {
                                let parsed = client_frame::parse_client_msg(t.as_str());
                                // A paused session refuses a non-GM's move request, accepting
                                // portal choice and combat intents here, before any handler
                                // resolves them, so one rule (`session_pause::blocks_msg`)
                                // decides for all of them.
                                if let Ok(m) = &parsed {
                                    if let Some(f) =
                                        crate::ws::session_pause::msg_refusal(&room, &ctx, m).await
                                    {
                                        let _ = etx.send(Egress::Frame(f)).await;
                                        continue;
                                    }
                                }
                                match parsed {
                                Ok(ClientMsg::Intent(IntentInput { intent_id, ops })) => {
                                    // Structural admission chokepoint for `MAX_INTENT_DOCS`:
                                    // `WS_MAX_MESSAGE_BYTES` derives the frame-size cap FROM
                                    // this constant, on the invariant that no admitted intent
                                    // carries more ops than this — enforced here, before any op
                                    // is authorized or applied, so a frame under the byte cap
                                    // cannot still carry an unbounded `ops.len()` of tiny
                                    // documents; both caps bound the same quantity.
                                    if ops.len() > MAX_INTENT_DOCS {
                                        let _ = etx
                                            .send(Egress::Frame(Arc::new(ServerMsg::Reject {
                                                intent_id,
                                                reason: RejectReason::Invalid,
                                                detail: Some(format!(
                                                    "intent carries {} ops, exceeding the {MAX_INTENT_DOCS}-op limit",
                                                    ops.len()
                                                )),
                                            })))
                                            .await;
                                        continue;
                                    }
                                    // Every WS-originated write always publishes as
                                    // `WriteOrigin::Client` below — `ClientMsg::Intent`
                                    // carries no field a client could set to select
                                    // `WriteOrigin::ServerMessageRevision` or
                                    // `WriteOrigin::CombatTransition`; both are
                                    // constructed only by trusted internal callers.
                                    // Messages are server-authored via SendMessage only;
                                    // a client-authored message op is always rejected here,
                                    // never reaching apply_intent.
                                    if crate::chat::ops_target_message(&ops) {
                                        let _ = etx
                                            .send(Egress::Frame(Arc::new(ServerMsg::Reject {
                                                intent_id,
                                                reason: RejectReason::Forbidden,
                                                detail: None,
                                            })))
                                            .await;
                                        continue;
                                    }
                                    // A paused session refuses a non-GM's token position write or
                                    // combat-document write with `RejectReason::Paused`.
                                    if let Some(f) = crate::ws::session_pause::intent_refusal(
                                        &room,
                                        repo.as_ref(),
                                        &ctx,
                                        intent_id,
                                        &ops,
                                    )
                                    .await
                                    {
                                        let _ = etx.send(Egress::Frame(f)).await;
                                        continue;
                                    }
                                    // Success is confirmed by the broadcast echo of the
                                    // authored Event; only a rejection is sent directly.
                                    // A validator fault over the auto-disable limit is
                                    // acted on inside `Room::commit_ops_locked`'s error
                                    // arm (the one funnel every guarded write path
                                    // shares), never here.
                                    match room.publish_intent(repo.as_ref(), &ctx, intent_id, ops, now_millis(), WriteOrigin::Client).await {
                                        Ok(_cmd) => {}
                                        Err(e) => {
                                            let (reason, detail) = reject_reason(&e);
                                            tracing::debug!(world = %world_id, %intent_id, ?reason, error = ?e, "intent rejected");
                                            let _ = etx
                                                .send(Egress::Frame(Arc::new(ServerMsg::Reject {
                                                    intent_id,
                                                    reason,
                                                    detail,
                                                })))
                                                .await;
                                        }
                                    }
                                }
                                Ok(ClientMsg::TimePing(TimePingInput { client_t0 })) => {
                                    let _ = etx
                                        .send(Egress::TimePong { client_t0, server_t: now_millis() })
                                        .await;
                                }
                                Ok(ClientMsg::ResyncRequest(ResyncRequestInput { from_seq })) => {
                                    let _ = etx.send(Egress::Resync(from_seq)).await;
                                }
                                Ok(ClientMsg::Search(SearchInput { request_id, query, limit, doc_types })) => {
                                    if doc_types.len() > crate::data::search::MAX_SEARCH_DOC_TYPES {
                                        // Checked here, before the repository call, reading the
                                        // same constant as the repository's own refusal (data::sqlite::SqliteRepository::search)
                                        // stays as defense in depth rather than the only gate.
                                        let f = ServerMsg::SearchError { request_id, message: "too many doc types".into() };
                                        let _ = etx.send(Egress::Frame(Arc::new(f))).await;
                                    } else {
                                        // Subscriptions are owned by the egress task (it has
                                        // the registry, the broadcast, and the sink).
                                        let _ = etx.send(Egress::Subscribe { request_id, query, limit, doc_types }).await;
                                    }
                                }
                                Ok(ClientMsg::Unsubscribe(UnsubscribeInput { request_id })) => {
                                    let _ = etx.send(Egress::Unsubscribe { request_id }).await;
                                }
                                Ok(ClientMsg::Hello(HelloInput { last_seq, .. })) => {
                                    // `world` is redundant here: the connection's own
                                    // `world_id`/`room` were already resolved from the WS
                                    // upgrade route/auth, not from this frame — `Hello` only
                                    // signals cold-start-vs-reconnect in-band. `None` establishes
                                    // this user's resync floor at the room's current seq;
                                    // `Some(_)` (a reconnect reporting real progress) does not
                                    // touch it.
                                    if last_seq.is_none() {
                                        room.establish_resync_floor(ctx.user_id).await;
                                    }
                                }
                                Ok(ClientMsg::Pong) => {}
                                Ok(ClientMsg::SceneSubscribe(SceneSubscribeInput { request_id, channel, as_user, level })) => {
                                    let _ = etx
                                        .send(Egress::SceneSubscribe { request_id, channel, as_user, level })
                                        .await;
                                }
                                Ok(ClientMsg::SceneUnsubscribe(SceneUnsubscribeInput { request_id })) => {
                                    let _ = etx
                                        .send(Egress::SceneUnsubscribe { request_id })
                                        .await;
                                }
                                Ok(ClientMsg::ScenePing(ScenePingInput { scene, x, y })) => {
                                    // Out-of-band relay to the world room, stamped with the sender.
                                    // Membership is already gated (a non-member never reaches here);
                                    // coordinates are not validated. Guard order: cheap rate check
                                    // first, then the authz lookup (one doc read per admitted ping,
                                    // bounded at 30/min/user). Over-budget and unauthorized pings both
                                    // drop silently — no error frame, so a non-reader never learns
                                    // whether `scene` exists.
                                    if ping_rate.check(user_id, now_millis(), 30)
                                        && scene_broadcast_permitted(scene, &ctx, world_id, repo.as_ref())
                                            .await
                                    {
                                        room.broadcast_aux(ServerMsg::ScenePing {
                                            scene,
                                            x,
                                            y,
                                            user: user_id,
                                        });
                                    }
                                }
                                Ok(ClientMsg::Emote(EmoteInput { scene, token, emote })) => {
                                    // Out-of-band relay over a token, same shape as `ScenePing`
                                    // (silent drop on any denial — no error frame to oracle
                                    // against), but authorized on the TOKEN: it must be parented
                                    // to `scene` AND effectively owned by the sender (the same
                                    // `token_effective_owner` rule the presence gate and
                                    // write-authz use — never a forked, looser test; a GM is
                                    // exempt from the ownership half, not the scene-membership
                                    // half). Guard order mirrors ping: the cheap rate check first
                                    // (its own bucket, so emotes can't starve pings), then the
                                    // authz lookup, then the payload bound — 1..=16 bytes covers
                                    // 1–4 emoji graphemes and caps relay frame size.
                                    if emote_rate.check(user_id, now_millis(), 30)
                                        && token_emote_permitted(&room, scene, token, &ctx).await
                                        && !emote.is_empty()
                                        && emote.len() <= EMOTE_MAX_BYTES
                                    {
                                        room.broadcast_aux(ServerMsg::Emote {
                                            scene,
                                            token,
                                            user: user_id,
                                            emote,
                                        });
                                    }
                                }
                                Ok(ClientMsg::RulerUpdate(RulerUpdateInput { scene, points, active, origin })) => {
                                    // Out-of-band relay, same shape as `ScenePing` (silent drop on
                                    // any denial — no error frame, so a non-reader never learns
                                    // whether `scene` exists). Guard order: cheap rate check first
                                    // (its own bucket), then the payload bounds (no I/O), then the
                                    // authz lookup (one doc read per admitted frame). The sender is
                                    // server-stamped; every connection in the room receives the
                                    // frame in its `canonical` form (no `egress_loop` arm), the
                                    // sender's own included, and `origin` lets the originating
                                    // client drop it. An over-cap `points` list or a non-finite
                                    // coordinate never reaches this arm: it fails to deserialize
                                    // and takes the generic `BadMessage` reply.
                                    if ruler_rate.check(user_id, now_millis(), RULER_RATE_PER_MIN)
                                        && points_admissible(&points)
                                        && origin_admissible(&origin)
                                        && scene_broadcast_permitted(scene, &ctx, world_id, repo.as_ref())
                                            .await
                                    {
                                        let (points, active) = canonical(points, active);
                                        room.broadcast_aux(ServerMsg::Ruler {
                                            from: user_id,
                                            scene,
                                            points,
                                            active,
                                            origin,
                                        });
                                    }
                                }
                                Ok(ClientMsg::ResetExploredFog(ResetExploredFogInput { scene, user, level })) => {
                                    // GM-only fog purge: on success no reply is sent to the
                                    // requester's etx — the room broadcast (delivered to this
                                    // connection too) is the confirmation, mirroring
                                    // `handle_move_request`'s broadcast-not-requester shape.
                                    if let Some(err_frame) = handle_reset_explored_fog(
                                        &room,
                                        repo.as_ref(),
                                        &ctx,
                                        world_id,
                                        scene,
                                        user,
                                        level,
                                    )
                                    .await
                                    {
                                        let _ = etx.send(Egress::Frame(Arc::new(err_frame))).await;
                                    }
                                }
                                Ok(ClientMsg::AudioTransport(AudioTransportInput { op })) => {
                                    // Fire-and-forget on the wire: no reply frame on success (the
                                    // broadcast Event echo of the audio-state Update IS the
                                    // success signal); a refusal is a connection-local AudioError.
                                    // Rate check first (own budget — see WsState::audio_rate),
                                    // then the GM/state/op checks inside handle_transport itself.
                                    if !audio_rate.check(user_id, now_millis(), crate::ws::AUDIO_RATE_PER_MIN) {
                                        let _ = etx
                                            .send(Egress::Frame(Arc::new(ServerMsg::AudioError {
                                                reason: "too many audio commands".into(),
                                            })))
                                            .await;
                                    } else if let Err(e) = crate::audio::transport::handle_transport(
                                        repo.as_ref(),
                                        &ctx,
                                        &room,
                                        op,
                                        now_millis(),
                                    )
                                    .await
                                    {
                                        let _ = etx
                                            .send(Egress::Frame(Arc::new(ServerMsg::AudioError {
                                                reason: e.to_string(),
                                            })))
                                            .await;
                                    }
                                }
                                Ok(ClientMsg::AudioListenAs(AudioListenAsInput { token })) => {
                                    // GM-only preview seam (see the type's own doc comment):
                                    // silent drop on a non-GM sender, same shape as
                                    // `ScenePing`/`Emote` (no error frame, so a non-GM never
                                    // learns the check ran). The egress task owns the value
                                    // (every `compute_derived` call lives there) — forward like
                                    // every other connection-local scene control.
                                    if audio_listen_as_permitted(&ctx) {
                                        let _ = etx.send(Egress::AudioListenAs { token }).await;
                                    }
                                }
                                Ok(ClientMsg::PlayVfx(PlayVfxInput { scene, asset, x, y, scale, rotation, duration_ms, sound, elevation })) => {
                                    // Out-of-band relay, same shape as `ScenePing`/`Emote`
                                    // (silent drop on any denial — no error frame, so a
                                    // non-reader never learns whether `scene` exists).
                                    // Guard order: cheap rate check first (its own bucket —
                                    // a VFX burst cannot starve ping/emote/message), then
                                    // bounds (no I/O), then the authz lookup (one doc read).
                                    let req = crate::ws::vfx::VfxRequest {
                                        scene,
                                        asset: asset.clone(),
                                        x,
                                        y,
                                        scale,
                                        rotation,
                                        duration_ms,
                                        sound: sound.clone(),
                                        elevation,
                                    };
                                    if vfx_rate.check(user_id, now_millis(), crate::ws::VFX_RATE_PER_MIN)
                                        && crate::ws::vfx::validate_bounds(&req)
                                        && crate::ws::vfx::vfx_permitted(scene, &ctx, world_id, repo.as_ref()).await
                                    {
                                        room.broadcast_aux(ServerMsg::Vfx {
                                            scene,
                                            user: user_id,
                                            asset,
                                            x,
                                            y,
                                            scale,
                                            rotation,
                                            duration_ms,
                                            sound,
                                            elevation,
                                            id: Uuid::new_v4(),
                                        });
                                    }
                                }
                                Ok(ClientMsg::MoveRequest(MoveRequestInput { request_id, scene, token_id, path })) => {
                                    // Server-authoritative move execution. On success, broadcasts
                                    // MoveStream out-of-band to the room — no etx reply to the requester.
                                    // On failure, returns MoveError to etx only (no geometry leak).
                                    // INVARIANT (broadcast-not-requester): the atomic position Event
                                    // from commit_ops_locked + the MoveStream broadcast are the
                                    // notifications; no success frame is sent to the requester's etx.
                                    if let Some(err_frame) = handle_move_request(
                                        &room,
                                        repo.as_ref(),
                                        &ctx,
                                        scene,
                                        token_id,
                                        path,
                                        request_id,
                                    )
                                    .await
                                    {
                                        let _ = etx.send(Egress::Frame(Arc::new(err_frame))).await;
                                    }
                                }
                                Ok(ClientMsg::ToggleDoor(ToggleDoorInput { request_id, scene_id, wall_id, to })) => {
                                    // The door toggle's gate + commit live in `Room::toggle_door`
                                    // (the `SceneEcs` read-guard scope every positional query
                                    // needs). Reply shape mirrors `handle_move_request`:
                                    // `None` on success (the broadcast Event echo of the wall's
                                    // Update is the confirmation); a rejection is a correlated
                                    // `DoorToggleError` to this connection only, never broadcast.
                                    if let Some(err_frame) = handle_toggle_door(
                                        &room,
                                        repo.as_ref(),
                                        &ctx,
                                        crate::ws::room::ToggleDoorInputs {
                                            request_id,
                                            scene_id,
                                            wall_id,
                                            to,
                                            ts: now_millis(),
                                        },
                                    )
                                    .await
                                    {
                                        let _ = etx.send(Egress::Frame(Arc::new(err_frame))).await;
                                    }
                                }
                                Ok(ClientMsg::PlaceEffect(PlaceEffectInput { request_id, module, placement, scene_id, shape, caster })) => {
                                    // The placement's authorization, area clamp and commit live in
                                    // `Room::place_effect`. Reply shape mirrors `ToggleDoor`: `None`
                                    // on success (the broadcast `Event` of the region Create is the
                                    // confirmation); a rejection is a correlated `PlaceEffectError`
                                    // to this connection only. Spends the shared per-user write
                                    // budget before any module scan.
                                    if let Some(err_frame) = handle_place_effect(
                                        &room,
                                        repo.as_ref(),
                                        &ctx,
                                        &state.config.modules_path(),
                                        &state.ws.module_scan_cache,
                                        &message_rate,
                                        crate::ws::room::PlaceEffectInputs {
                                            request_id,
                                            module,
                                            placement,
                                            scene_id,
                                            shape,
                                            caster,
                                            ts: now_millis(),
                                        },
                                    )
                                    .await
                                    {
                                        let _ = etx.send(Egress::Frame(Arc::new(err_frame))).await;
                                    }
                                }
                                Ok(ClientMsg::ChoosePortal(ChoosePortalInput { request_id, offer_id, choice })) => {
                                    // The answer's validation + commit live in
                                    // `Room::handle_choose_portal`; success is the broadcast
                                    // `Event` of the teleport (a decline commits nothing). A
                                    // refusal is a correlated `PortalChoiceError` to this
                                    // connection only.
                                    let outcome = match portal_rate_check(&message_rate, user_id) {
                                        Ok(()) => {
                                            room.handle_choose_portal(
                                                repo.as_ref(),
                                                &ctx,
                                                offer_id,
                                                choice,
                                                now_millis(),
                                            )
                                            .await
                                        }
                                        Err(e) => Err(e),
                                    };
                                    if let Some(err_frame) = portal_error_frame(request_id, outcome, &ctx) {
                                        let _ = etx.send(Egress::Frame(Arc::new(err_frame))).await;
                                    }
                                }
                                Ok(ClientMsg::OpenPortal(OpenPortalInput { request_id, token })) => {
                                    // Success is the addressed `PortalOffer` broadcast.
                                    let outcome = match portal_rate_check(&message_rate, user_id) {
                                        Ok(()) => {
                                            room.handle_open_portal(repo.as_ref(), &ctx, token, now_millis())
                                                .await
                                        }
                                        Err(e) => Err(e),
                                    };
                                    if let Some(err_frame) = portal_error_frame(request_id, outcome, &ctx) {
                                        let _ = etx.send(Egress::Frame(Arc::new(err_frame))).await;
                                    }
                                }
                                Ok(ClientMsg::SendMessage(SendMessageInput { request_id, channel, content, actor_owner, audience, system })) => {
                                    // Server-authoritative chat ingest: flood-limit, validate, CONSTRUCT
                                    // the message doc, and publish. Success is confirmed by the broadcast
                                    // echo of the authored Event (like Intent). On rejection, a
                                    // `ChatError` correlated by `request_id` is sent to the sender ONLY
                                    // (never broadcast) so the failure is surfaced instead of vanishing;
                                    // `message` is the classified, no-leak `Display` text. A non-empty
                                    // pending-enrichment list is run AFTER publish returns, off the
                                    // request path (`chat::post_publish::run_pending_enrichments`).
                                    match crate::chat::handle_send_message(
            crate::chat::MessageRequestCtx {
                room: &room,
                repo: repo.as_ref(),
                ctx: &ctx,
                rate: &message_rate,
                vfx_rate: &vfx_rate,

                preview: crate::chat::LinkPreviewDeps { client: &preview_client, cache: &preview_cache, rate: &preview_rate },
                now: now_millis(),
                budget_per_min: MESSAGE_RATE_PER_MIN,
            },
            channel,
            content,
            actor_owner,
            audience,
            system,
        )
                                    .await
                                    {
                                        Ok(Some((cmd, pending))) => {
                                            if !pending.is_empty() {
                                                if let Some(message_id) = crate::chat::command_message_id(&cmd) {
                                                    tokio::spawn(crate::chat::run_pending_enrichments(
                                                        crate::chat::PostPublishDeps {
                                                            room: room.clone(),
                                                            repo: repo.clone(),
                                                            client: preview_client.clone(),
                                                            assets_root: state.config.assets_path(),
                                                            retain_originals: state.config.retain_originals,
                                                            max_image_bytes: state.config.image_max_bytes,
                                                            write_barrier: state.write_barrier.clone(),
                                                            preview_fetch_locks: state.preview_fetch_locks.clone(),
                                                            trash: state.trash.clone(),
                                                        },
                                                        message_id,
                                                        world_id,
                                                        pending,
                                                    ));
                                                }
                                            }
                                        }
                                        // A successful `/fx`: no message document, no
                                        // enrichment, no reply frame (the broadcast `vfx`
                                        // echo IS the confirmation).
                                        Ok(None) => {}
                                        Err(e) => {
                                            tracing::debug!(world = %world_id, user = %user_id, ?e, "message rejected");
                                            let _ = etx.send(Egress::Frame(Arc::new(ServerMsg::ChatError {
                                                request_id,
                                                message: e.to_string(),
                                            }))).await;
                                        }
                                    }
                                }
                                Ok(ClientMsg::EditMessage(EditMessageInput { request_id, message_id: edit_message_id, content })) => {
                                    // Same confirm-by-broadcast-echo shape as SendMessage; a rejection is
                                    // surfaced to the sender only via a `request_id`-correlated `ChatError`.
                                    // A non-empty pending-enrichment list is run AFTER publish returns,
                                    // off the request path, same as SendMessage.
                                    match crate::chat::handle_edit_message(
            crate::chat::MessageRequestCtx {
                room: &room,
                repo: repo.as_ref(),
                ctx: &ctx,
                rate: &message_rate,
                vfx_rate: &vfx_rate,

                preview: crate::chat::LinkPreviewDeps { client: &preview_client, cache: &preview_cache, rate: &preview_rate },
                now: now_millis(),
                budget_per_min: MESSAGE_RATE_PER_MIN,
            },
            edit_message_id,
            content,
        )
                                    .await
                                    {
                                        Ok((cmd, pending)) => {
                                            if !pending.is_empty() {
                                                if let Some(message_id) = crate::chat::command_message_id(&cmd) {
                                                    tokio::spawn(crate::chat::run_pending_enrichments(
                                                        crate::chat::PostPublishDeps {
                                                            room: room.clone(),
                                                            repo: repo.clone(),
                                                            client: preview_client.clone(),
                                                            assets_root: state.config.assets_path(),
                                                            retain_originals: state.config.retain_originals,
                                                            max_image_bytes: state.config.image_max_bytes,
                                                            write_barrier: state.write_barrier.clone(),
                                                            preview_fetch_locks: state.preview_fetch_locks.clone(),
                                                            trash: state.trash.clone(),
                                                        },
                                                        message_id,
                                                        world_id,
                                                        pending,
                                                    ));
                                                }
                                            }
                                        }
                                        Err(e) => {
                                            tracing::debug!(world = %world_id, user = %user_id, ?e, "edit rejected");
                                            let _ = etx.send(Egress::Frame(Arc::new(ServerMsg::ChatError {
                                                request_id,
                                                message: e.to_string(),
                                            }))).await;
                                        }
                                    }
                                }
                                Ok(ClientMsg::DeleteMessage(DeleteMessageInput { request_id, message_id })) => {
                                    // Same confirm-by-broadcast-echo shape as SendMessage/EditMessage; a
                                    // rejection is surfaced to the sender only via a correlated `ChatError`.
                                    if let Err(e) = crate::chat::handle_delete_message(
                                        &room,
                                        repo.as_ref(),
                                        &ctx,
                                        &message_rate,
                                        message_id,
                                        now_millis(),
                                        MESSAGE_RATE_PER_MIN,
                                    )
                                    .await
                                    {
                                        tracing::debug!(world = %world_id, user = %user_id, ?e, "delete rejected");
                                        let _ = etx.send(Egress::Frame(Arc::new(ServerMsg::ChatError {
                                            request_id,
                                            message: e.to_string(),
                                        }))).await;
                                    }
                                }
                                Ok(ClientMsg::RecalcRoll(RecalcRollInput {
                                    request_id,
                                    message_id,
                                    roll_id,
                                    ops,
                                })) => {
                                    // Same confirm-by-broadcast-echo shape as
                                    // SendMessage/EditMessage/DeleteMessage; a
                                    // rejection is surfaced to the sender only via a
                                    // correlated `ChatError`.
                                    if let Err(e) = crate::chat::handle_recalc_roll(
                                        crate::chat::RecalcRollRequestCtx {
                                            room: &room,
                                            repo: repo.as_ref(),
                                            ctx: &ctx,
                                            rate: &message_rate,
                                            now: now_millis(),
                                            budget_per_min: MESSAGE_RATE_PER_MIN,
                                        },
                                        message_id,
                                        roll_id,
                                        ops.into_iter()
                                            .map(crate::chat::WireRecalcOp::into_recalc_op)
                                            .collect(),
                                    )
                                    .await
                                    {
                                        tracing::debug!(world = %world_id, user = %user_id, ?e, "recalc rejected");
                                        let _ = etx.send(Egress::Frame(Arc::new(ServerMsg::ChatError {
                                            request_id,
                                            message: e.to_string(),
                                        }))).await;
                                    }
                                }
                                Ok(ClientMsg::ReviseAudience(ReviseAudienceInput {
                                    request_id,
                                    message_id,
                                    audience,
                                })) => {
                                    // Same confirm-by-broadcast-echo shape as the other
                                    // chat mutation frames; a rejection is surfaced to the
                                    // sender only via a correlated `ChatError`.
                                    if let Err(e) = crate::chat::handle_revise_audience(
                                        crate::chat::RecalcRollRequestCtx {
                                            room: &room,
                                            repo: repo.as_ref(),
                                            ctx: &ctx,
                                            rate: &message_rate,
                                            now: now_millis(),
                                            budget_per_min: MESSAGE_RATE_PER_MIN,
                                        },
                                        message_id,
                                        audience,
                                    )
                                    .await
                                    {
                                        tracing::debug!(world = %world_id, user = %user_id, ?e, "revise audience rejected");
                                        let _ = etx.send(Egress::Frame(Arc::new(ServerMsg::ChatError {
                                            request_id,
                                            message: e.to_string(),
                                        }))).await;
                                    }
                                }
                                Ok(ClientMsg::DrawTable(DrawTableInput {
                                    request_id,
                                    table_id,
                                    channel,
                                    count,
                                    actor_owner,
                                    audience,
                                })) => {
                                    // Same confirm-by-broadcast-echo shape as
                                    // SendMessage/EditMessage/DeleteMessage/RecalcRoll; a
                                    // rejection is surfaced to the sender only via a
                                    // correlated `ChatError`. A non-empty pending-enrichment
                                    // list is run AFTER publish returns, off the request path
                                    // (same as SendMessage/EditMessage).
                                    match crate::tables::handle_draw_table(
                                        crate::tables::DrawTableRequestCtx {
                                            room: &room,
                                            repo: repo.as_ref(),
                                            ctx: &ctx,
                                            rate: &message_rate,
                                            preview: crate::chat::LinkPreviewDeps { client: &preview_client, cache: &preview_cache, rate: &preview_rate },
                                            now: now_millis(),
                                            budget_per_min: MESSAGE_RATE_PER_MIN,
                                            #[cfg(test)]
                                            seed: None,
                                        },
                                        table_id,
                                        channel,
                                        count,
                                        actor_owner,
                                        audience,
                                    )
                                    .await
                                    {
                                        Ok((cmd, pending)) => {
                                            if !pending.is_empty() {
                                                if let Some(message_id) = crate::chat::command_message_id(&cmd) {
                                                    tokio::spawn(crate::chat::run_pending_enrichments(
                                                        crate::chat::PostPublishDeps {
                                                            room: room.clone(),
                                                            repo: repo.clone(),
                                                            client: preview_client.clone(),
                                                            assets_root: state.config.assets_path(),
                                                            retain_originals: state.config.retain_originals,
                                                            max_image_bytes: state.config.image_max_bytes,
                                                            write_barrier: state.write_barrier.clone(),
                                                            preview_fetch_locks: state.preview_fetch_locks.clone(),
                                                            trash: state.trash.clone(),
                                                        },
                                                        message_id,
                                                        world_id,
                                                        pending,
                                                    ));
                                                }
                                            }
                                        }
                                        Err(e) => {
                                            tracing::debug!(world = %world_id, user = %user_id, ?e, "draw_table rejected");
                                            let _ = etx.send(Egress::Frame(Arc::new(ServerMsg::ChatError {
                                                request_id,
                                                message: e.to_string(),
                                            }))).await;
                                        }
                                    }
                                }
                                Ok(ClientMsg::PresentNote(PresentNoteInput { request_id, note_id })) => {
                                    // Out-of-band focus signal; success is the broadcast
                                    // `PresentNote` echo, a refusal is a correlated `ChatError`
                                    // to this connection only (same asymmetric reply protocol as
                                    // SendMessage). Spends the shared `vfx_rate` bucket.
                                    if let Err(e) = crate::notes::handle_present_note(
                                        &room,
                                        repo.as_ref(),
                                        &ctx,
                                        &vfx_rate,
                                        note_id,
                                        now_millis(),
                                    )
                                    .await
                                    {
                                        tracing::debug!(world = %world_id, user = %user_id, ?e, "present_note rejected");
                                        let _ = etx.send(Egress::Frame(Arc::new(ServerMsg::ChatError {
                                            request_id,
                                            message: e.to_string(),
                                        }))).await;
                                    }
                                }
                                Ok(
                                    m @ ClientMsg::CombatStart(_)
                                    | m @ ClientMsg::CombatPause(_)
                                    | m @ ClientMsg::CombatEnd(_)
                                    | m @ ClientMsg::CombatAdvance(_)
                                    | m @ ClientMsg::CombatRewind(_)
                                    | m @ ClientMsg::CombatAdvanceRound(_)
                                    | m @ ClientMsg::CombatRewindRound(_)
                                    | m @ ClientMsg::CombatSort(_)
                                    | m @ ClientMsg::CombatRoll(_)
                                    | m @ ClientMsg::CombatResource(_),
                                ) => {
                                    // Dispatch, authz, dice-context resolution and the one-command
                                    // commit all live in `combat::handle_combat_intent`. It answers
                                    // the sender with a correlated `CombatResult` carrying the
                                    // committed seq on success and a correlated `CombatError` on a
                                    // rejection; the broadcast `Event` notifies everyone else.
                                    // Reuses `message_rate` (the same per-user flood budget every
                                    // other server-authored write handler shares) — checked inside
                                    // `handle_combat_intent` itself, before its snapshot doc read.
                                    if let Some(f) = crate::combat::handle_combat_intent(
                                        &room,
                                        repo.as_ref(),
                                        &ctx,
                                        m,
                                        now_millis(),
                                        &message_rate,
                                    )
                                    .await
                                    {
                                        let _ = etx.send(Egress::Frame(Arc::new(f))).await;
                                    }
                                }
                                Ok(
                                    m @ ClientMsg::MergePull(_)
                                    | m @ ClientMsg::MergePush(_)
                                    | m @ ClientMsg::MergeRevert(_),
                                ) => {
                                    // Plan computation, authorization derivation against the
                                    // computed Update, and the `WriteOrigin::TemplateMerge`
                                    // commit all live in `conn::merge_intents`. Unlike the
                                    // combat arm, a merge intent ALWAYS replies to the
                                    // originator (`MergeResult`/`MergeError`): the outcome
                                    // carries conflict sets the broadcast `Event` echo cannot
                                    // represent.
                                    if let Some(f) = merge_intents::handle_merge_intent(
                                        &room,
                                        repo.as_ref(),
                                        &ctx,
                                        m,
                                        now_millis(),
                                    )
                                    .await
                                    {
                                        let _ = etx.send(Egress::Frame(Arc::new(f))).await;
                                    }
                                }
                                Ok(ClientMsg::Pathfind(PathfindInput { request_id, scene, start, waypoints, footprint_radius, token })) => {
                                    // One-shot pathfinding: resolve GM status, fetch explored off the lock for
                                    // non-GM Revealed, call SceneEcs::pathfind, reply to this connection only.
                                    // INVARIANT (one-shot-to-requester): reply goes to etx only, never broadcast.
                                    let req = PathfindRequest { request_id, scene, start, waypoints, footprint_radius, token };
                                    let frame = handle_pathfind(req, &ctx, &room, repo.as_ref()).await;
                                    let _ = etx.send(Egress::Frame(Arc::new(frame))).await;
                                }
                                Err(_) => {
                                    let _ = etx
                                        .send(Egress::Frame(Arc::new(ServerMsg::Error {
                                            code: WsErrorCode::BadMessage,
                                            message: "malformed frame".into(),
                                        })))
                                        .await;
                                }
                            }
                            },
                            Message::Close(_) => break,
                            _ => {}
                        }
                    }
                }
    }

    egress.abort();
    reader.abort();
    room.stats.connections.fetch_sub(1, Ordering::AcqRel);
    if room.presence_disconnect(user_id) {
        room.broadcast_aux(ServerMsg::Presence {
            user: user_id,
            online: false,
        });
        room.audio_note_empty(crate::ws::time::now_millis());
    }
    state.ws.rooms.reap_if_empty(world_id);
    tracing::info!(world = %world_id, user = %user_id, "ws disconnected");
}

/// Bytes of received client frames the receive loop may have queued and not yet handled. It is one
/// maximum-size message, so a message of any admitted size fits. It bounds what is queued, not
/// everything a client that closes can still cause: while the send loop runs, a paused reader
/// resumes as the queue empties and takes what the system still holds. After the send loop ended
/// reading stops, and this bounds the work that remains.
const INBOUND_QUEUE_BYTES: usize = WS_MAX_MESSAGE_BYTES;

/// The least a queued frame is charged against `INBOUND_QUEUE_BYTES`, so a stream of empty frames
/// cannot queue without bound.
const INBOUND_FRAME_MIN_COST: usize = 256;

/// Reads `stream` to its end, queueing each frame with a hold on its cost in `budget`; the receive
/// loop releases the hold when it has handled the frame. When the queue is full the read waits for
/// the receive loop, which is the usual back-pressure on the client, and the first time that
/// happens on a connection is logged. `waiting` is true while a frame is held and waits for room.
/// A Close frame, a read error and the end of the stream each end the task; the queued frames stay
/// for the receive loop.
///
/// # Examples
///
/// ```text
/// // Spawned once per connection by handle_socket.
/// ```
async fn read_ahead<R>(
    mut stream: R,
    queue: mpsc::UnboundedSender<(Message, tokio::sync::OwnedSemaphorePermit)>,
    budget: Arc<tokio::sync::Semaphore>,
    waiting: Arc<std::sync::atomic::AtomicBool>,
    room: Arc<Room>,
    user_id: Uuid,
) where
    R: futures_util::Stream<Item = Result<Message, axum::Error>> + Unpin,
{
    let mut full_logged = false;
    while let Some(Ok(frame)) = stream.next().await {
        #[cfg(test)]
        room.frames_read.fetch_add(1, Ordering::AcqRel);
        let bytes = match &frame {
            Message::Text(t) => t.len(),
            Message::Binary(b) | Message::Ping(b) | Message::Pong(b) => b.len(),
            Message::Close(_) => 0,
        };
        let cost = u32::try_from(bytes.max(INBOUND_FRAME_MIN_COST)).unwrap_or(u32::MAX);
        let hold = match budget.clone().try_acquire_many_owned(cost) {
            Ok(hold) => hold,
            Err(_) => {
                if !full_logged {
                    full_logged = true;
                    tracing::warn!(
                        world = %room.world_id,
                        user = %user_id,
                        limit_bytes = INBOUND_QUEUE_BYTES,
                        "inbound queue full; reading paused until queued messages are handled"
                    );
                }
                waiting.store(true, Ordering::Release);
                let hold = budget.clone().acquire_many_owned(cost).await;
                waiting.store(false, Ordering::Release);
                match hold {
                    Ok(hold) => hold,
                    Err(_) => break,
                }
            }
        };
        let closing = matches!(frame, Message::Close(_));
        if queue.send((frame, hold)).is_err() || closing {
            break;
        }
    }
}

/// Writes the log line for messages the server process holds and drops when a connection's send
/// loop ends: `reader_waiting` is true while `read_ahead` holds a message that waits for room in a
/// full queue, and the reader's abort then drops it and every message behind it. Says nothing for
/// an eviction (`evicted`), which drops them on purpose, or when no message is held.
///
/// # Examples
///
/// ```text
/// log_dropped_inbound(reader_waiting.load(Ordering::Acquire), evicted, world_id, user_id);
/// ```
fn log_dropped_inbound(reader_waiting: bool, evicted: bool, world_id: Uuid, user_id: Uuid) {
    if reader_waiting && !evicted {
        tracing::warn!(
            world = %world_id,
            user = %user_id,
            "connection ended with a received message waiting for room in the inbound queue; it and the messages behind it are dropped"
        );
    }
}

/// Whether `ctx` may send `ClientMsg::AudioListenAs`: a GM-only preview seam (see that type's
/// own doc comment), no scene/token lookup needed. Denial is a silent drop at the call site,
/// same convention as `scene_broadcast_permitted`/`token_emote_permitted`.
fn audio_listen_as_permitted(ctx: &crate::data::membership::PermissionContext) -> bool {
    ctx.world_role == crate::data::document::WorldRole::Gm
}

/// Whether `scene` may be targeted by `ClientMsg::ResetExploredFog`: the doc must exist, be a
/// `"scene"` document, and belong to THIS room's world — mirrors `scene_broadcast_permitted`'s
/// scene-ownership check (no `cap::READ` requirement: the caller is already known to be a GM,
/// who has full authority over the world's own scenes).
async fn reset_explored_fog_scene_ok(
    scene: Uuid,
    world_id: Uuid,
    repo: &dyn crate::data::repository::Repository,
) -> bool {
    let Ok(Some(doc)) = repo.get_document(scene).await else {
        return false;
    };
    doc.doc_type == "scene" && crate::data::document::world_of(&doc) == Some(world_id)
}

/// Resolve and apply a GM-only explored-fog reset (`ClientMsg::ResetExploredFog`). Refused with
/// the same generic `ServerMsg::Error { code: Forbidden }` frame for a non-GM sender and for a
/// scene absent from this world — mirroring the uniform-rejection shape every other GM-only
/// intent uses, even though a GM's own action naming a scene in their own world discloses
/// nothing new to them. **A `user`-scoped reset is additionally refused outright, with its own
/// distinct `BadMessage` (never `Forbidden` — this is a semantic conflict with the scene's
/// current mode, not an authorization failure) error, when the scene resolves to
/// `FogPooling::Shared`.** Under Shared pooling there is only ONE explored memory for the whole
/// scene — a per-user row is never read (`ws::conn::enrich_vision_explored`'s own key derivation
/// never keys on `user` there), so `Repository::reset_explored_fog(scene, level, Some(user))`
/// would match zero rows while this function still reported success and broadcast
/// `ServerMsg::ExploredFogReset`, letting a GM believe they wiped one player's memory when they
/// changed nothing. The alternative of silently remapping the requested `user` onto the pool
/// sentinel is REJECTED on purpose: "reset this one player" wiping every player's shared memory
/// is worse than refusing outright. The UNSCOPED path (`user: None`) is unaffected and stays
/// exactly as it was — it already deletes every row for the scene regardless of `user_id`,
/// which already includes the pool's own nil-sentinel row. The mode is resolved through the
/// SAME `SceneEcs::resolve_scene` the live `\"vision\"` read path folds `fog_pooling` through
/// (never a second way to learn a scene's mode) — this is GM-gated already (the check above),
/// so the refusal discloses nothing a GM may not already know about their own scene. On success
/// the matching `explored_fog` rows are deleted and `ServerMsg::ExploredFogReset` is broadcast
/// out-of-band to the room via `Room::broadcast_aux` (no seq, mirrors `ScenePing`);
/// `egress_loop`'s dedicated arm arms every connection's own debounced scene-channel re-eval on
/// receipt, so the next `"vision"` push (for every affected connection, including the resetting
/// GM's own) reflects the cleared rows.
async fn handle_reset_explored_fog(
    room: &crate::ws::room::Room,
    repo: &SqliteRepository,
    ctx: &crate::data::membership::PermissionContext,
    world_id: Uuid,
    scene: Uuid,
    user: Option<Uuid>,
    level: Option<String>,
) -> Option<ServerMsg> {
    let forbidden = ServerMsg::Error {
        code: WsErrorCode::Forbidden,
        message: "not authorized to reset explored fog".into(),
    };
    if ctx.world_role != crate::data::document::WorldRole::Gm {
        return Some(forbidden);
    }
    if !reset_explored_fog_scene_ok(scene, world_id, repo).await {
        return Some(forbidden);
    }
    if user.is_some() {
        let pooling = room.scene().read().await.resolve_scene(scene).fog_pooling;
        if pooling == crate::data::engine::FogPooling::Shared {
            return Some(ServerMsg::Error {
                code: WsErrorCode::BadMessage,
                message: "cannot reset one player's explored fog on a shared-pooling scene; \
                          reset the whole scene instead"
                    .into(),
            });
        }
    }
    if repo
        .reset_explored_fog(scene, level.as_deref(), user)
        .await
        .is_err()
    {
        return Some(ServerMsg::Error {
            code: WsErrorCode::Internal,
            message: "failed to reset explored fog".into(),
        });
    }
    room.broadcast_aux(ServerMsg::ExploredFogReset { scene, user, level });
    None
}

/// Whether `egress_loop` may deliver a `ServerMsg::ScrollingText { gm_only, .. }` frame to a
/// connection holding `world_role`: `true` for every recipient when the frame is not `gm_only`,
/// and `true` for a GM recipient regardless — `false` (drop, no error frame) only for a non-GM
/// connection when `gm_only` is set. This is the exact secrecy-forcing decision
/// `Room::apply_region_trigger_effects` computes `gm_only` FOR (a region not visible to every
/// world member), enforced here per connection since the frame itself is a room-wide broadcast
/// with no per-recipient document to filter through the ordinary redaction path. Extracted as a
/// pure, I/O-free predicate (no `Room`/`Repository` access) so this decision is directly
/// unit-testable, mirroring the intent behind `ServerMsg::Evicted`'s and `ServerMsg::MoveStream`'s
/// own per-connection decisions in `egress_loop` without requiring a full connection/room fixture.
fn scrolling_text_admitted(gm_only: bool, world_role: crate::data::document::WorldRole) -> bool {
    !gm_only || world_role == crate::data::document::WorldRole::Gm
}

/// Whether `egress_loop` may deliver a `ServerMsg::PortalOffer` to a connection of `user_id`
/// holding `world_role`: every GM, and — for an offer that is not `gm_only` — the token's
/// effective `owner`. Anyone else never receives the frame, so a player who does not control the
/// token cannot see the destinations, and a secret portal never reaches a non-GM. A pure
/// predicate for the same reason `scrolling_text_admitted` is.
fn portal_offer_admitted(
    gm_only: bool,
    owner: Option<Uuid>,
    user_id: Uuid,
    world_role: crate::data::document::WorldRole,
) -> bool {
    world_role == crate::data::document::WorldRole::Gm || (!gm_only && owner == Some(user_id))
}

/// Spends one hit of `user_id`'s shared write budget (`WsState::message_rate`) for a
/// `ClientMsg::OpenPortal` or `ClientMsg::ChoosePortal`, before the request takes the world's
/// `publish_guard`. Refuses with `PortalChoiceError::RateLimited` once the budget is spent, so a
/// request loop cannot stall every other write in the world.
fn portal_rate_check(
    rate: &crate::ws::PingRateLimiter,
    user_id: Uuid,
) -> Result<(), crate::ws::room::PortalChoiceError> {
    if rate.check(user_id, now_millis(), crate::ws::MESSAGE_RATE_PER_MIN) {
        Ok(())
    } else {
        Err(crate::ws::room::PortalChoiceError::RateLimited)
    }
}

/// The refusal frame for a portal request's outcome: `None` on success, else a correlated
/// `PortalChoiceError` whose text is role-conditioned through `portal_choice_wire_message`
/// (uniform for a non-GM).
fn portal_error_frame(
    request_id: Uuid,
    outcome: Result<(), crate::ws::room::PortalChoiceError>,
    ctx: &crate::data::membership::PermissionContext,
) -> Option<ServerMsg> {
    outcome.err().map(|e| ServerMsg::PortalChoiceError {
        request_id,
        message: crate::ws::room::portal_choice_wire_message(&e, ctx.world_role),
        reason: None,
    })
}

/// The `ClientMsg::Emote` payload's maximum byte length (minimum 1, enforced at the call
/// site): 16 bytes covers 1–4 emoji graphemes (a 4-byte code point plus variation
/// selector/ZWJ joiners) while capping the relayed frame size.
const EMOTE_MAX_BYTES: usize = 16;

/// Whether `ctx` may emote over `token` on `scene`: the token must be known to the room's
/// scene ECS, parented to `scene`, and effectively owned by the sender (a GM is exempt from
/// the ownership half, not the scene-membership half). Ownership routes through the SAME
/// `token_effective_owner` rule `handle_pathfind`'s token gate and the write-authz path use —
/// never a forked, looser test. Unlike `scene_broadcast_permitted` this reads the room's in-memory
/// ECS (zero pool reads), and unlike ping a token-less member has NO standing here. Denial is
/// a SILENT drop at the call site, so a non-owner never learns whether `token` exists.
async fn token_emote_permitted(
    room: &Room,
    scene: Uuid,
    token: Uuid,
    ctx: &crate::data::membership::PermissionContext,
) -> bool {
    let is_gm = ctx.world_role == crate::data::document::WorldRole::Gm;
    let s = room.scene().read().await;
    match s.token_scene_and_effective_owner(token) {
        Some((t_scene, owner)) => t_scene == scene && (is_gm || owner == Some(ctx.user_id)),
        None => false,
    }
}

/// The `ClientMsg::Pathfind` frame's payload, carried as one value from the ingress match arm
/// into `handle_pathfind`.
///
/// INVARIANT: every field is CLIENT-SUPPLIED and unauthorized at construction. `handle_pathfind`
/// is where each earns trust: `scene` via the non-GM presence gate
/// (`SceneEcs::user_owns_token_in_scene`), `token` via the effective-ownership plus
/// same-scene-parent check, and `footprint_radius` only when no `token` is named — a named token
/// REPLACES it with `SceneEcs::resolve_token_footprint`'s value, so a route preview and the
/// authoritative gate cannot disagree about the mover's size.
///
/// This is deliberately NOT the same type as `scene::RouteRequester` or the parameters of
/// `SceneEcs::pathfind`, even though `scene`/`start`/`waypoints`/`footprint_radius` reach that
/// call: these are the pre-authorization values, and one shared type across the boundary would
/// let a caller forward the frame straight through, skipping the token-derived footprint override.
struct PathfindRequest {
    /// Correlation id echoed on the `PathResult`/`PathError` reply.
    request_id: Uuid,
    /// The scene to route in. Not proof of presence — see the struct INVARIANT.
    scene: Uuid,
    /// The mover's current position, the route's first point.
    start: (f64, f64),
    /// Ordered leg list whose last element is the goal.
    waypoints: Vec<(f64, f64)>,
    /// Hypothetical footprint radius in cells; IGNORED when `token` is `Some`.
    footprint_radius: f64,
    /// Optional footprint source. Authorized before use, and never a presence proof.
    token: Option<Uuid>,
}

/// Builds the `PathError` reply for `reason`, deriving the presentable text from the reason so the
/// two cannot disagree.
fn path_error(request_id: Uuid, reason: PathErrorReason) -> ServerMsg {
    ServerMsg::PathError {
        request_id,
        message: reason.message().to_string(),
        reason,
    }
}

impl From<crate::scene::pathfinding::PathFail> for PathErrorReason {
    /// The one mapping from a pathfinder failure to the wire reason: every `PathFail` reaches the
    /// wire through it, so the presentable text and the typed reason cannot disagree.
    fn from(fail: crate::scene::pathfinding::PathFail) -> Self {
        use crate::scene::pathfinding::PathFail;
        match fail {
            PathFail::Invalid => PathErrorReason::Invalid,
            PathFail::Unreachable => PathErrorReason::Unreachable,
            PathFail::Exceeded => PathErrorReason::Exceeded,
        }
    }
}

/// Resolve and execute a one-shot grid pathfind request.
///
/// INVARIANT (no-lock-across-await): the scene read guard is taken twice — once to read
/// `movement_restriction` (then dropped), and once to call `pathfind` (then dropped again) —
/// so `get_explored` can be awaited between them without holding the lock.
/// INVARIANT (one-shot-to-requester): the reply is placed directly on `etx`; it is never
/// broadcast to the room.
/// INVARIANT (scene presence): a non-GM requester must control a token in the named scene. A
/// `Pathfind` frame MAY name a token (`token`), but that is a footprint source, not a presence
/// proof — it is separately authorized (owned + parented to this scene) and never substitutes for
/// this scan. Without the scan a player can route-preview inside a scene they have never entered:
/// an `unrestricted` scene has no visibility mask to fail closed on, and the returned polyline
/// discloses that scene's `blocksMove` wall layout.
async fn handle_pathfind(
    req: PathfindRequest,
    ctx: &crate::data::membership::PermissionContext,
    room: &crate::ws::room::Room,
    repo: &dyn crate::data::repository::Repository,
) -> ServerMsg {
    let PathfindRequest {
        request_id,
        scene,
        start,
        waypoints,
        footprint_radius,
        token,
    } = req;
    let is_gm = ctx.world_role == crate::data::document::WorldRole::Gm;
    // The non-GM presence gate, ahead of any routing work. `user_owns_token_in_scene` is a
    // document scan routed through `token_effective_owner`, so ownership is the same rule the
    // write-authz and vision paths enforce (per-token override, else the linked actor's owner) —
    // and it costs no raycast, which matters because `Pathfind` is unrate-limited and fires
    // repeatedly during a drag preview. The reply is the same generic `PathError` an out-of-mask
    // route gets: it discloses nothing about whether the scene exists, is walled, or is merely
    // unreachable.
    //
    // Deliberate asymmetry — do NOT "fix" it by forking a looser ownership test: this gate keys
    // on effective OWNERSHIP, while the visibility mask additionally unions tokens the requester
    // holds whole-document `cap::READ` on when `observerVision` is on. A user whose only vision
    // in a scene comes from that observer tier therefore
    // has a mask there but is refused a route preview. That is the fail-closed direction (a route
    // preview is a precursor to moving a token, which observer tier does not grant), and matching
    // the mask's wider source here would hand route previews — and the wall geometry they
    // disclose — to a user who controls nothing in the scene. The below authorization of a named
    // `token` keys on the SAME effective-ownership rule, for the same reason: it is a footprint
    // source, not a wider presence grant.
    if !is_gm {
        let present = {
            let s = room.scene().read().await;
            s.user_owns_token_in_scene(ctx.user_id, scene)
        };
        if !present {
            return path_error(request_id, PathErrorReason::Unreachable);
        }
    }
    // The world's capability grants — an input to the movement-budget clamp's `cap::READ`
    // resolution (`budget_gate_for_token`) and to the mask's observer-vision source admission
    // (`gather_vision_sources_in_scene` via `RouteRequester`), fetched ahead of any scene read
    // guard exactly as
    // `Room::execute_move` fetches it (no await under a guard). Unconditional for the same
    // reason there: whether a combat is running is only knowable under the guard. Fails closed
    // like the executor — an unresolvable authority input refuses the preview generically.
    let world_defaults = match repo.world_cap_defaults(room.world_id).await {
        Ok(wd) => wd,
        Err(_) => {
            return path_error(request_id, PathErrorReason::Unreachable);
        }
    };
    // Check movement_restriction under a short read guard, then drop it. The grid kind is
    // captured in the SAME guard from the `ResolvedScene` already being resolved, so the decode
    // below never re-acquires the lock for it. The mover's level is captured here too: explored
    // memory is keyed per level, and a token-less hypothetical preview routes (and remembers) at
    // ground.
    let (need_explored, grid_kind, mover_level, explored_key) = {
        let s = room.scene().read().await;
        let resolved = s.resolve_scene(scene);
        let levels = s.scene_levels(scene);
        let mover_elevation = match token {
            Some(t) => s.token_mover_elevation(t),
            None => crate::scene::elevation::GROUND,
        };
        (
            !is_gm
                && matches!(
                    resolved.movement_restriction,
                    crate::scene::MovementRestriction::Revealed
                ),
            resolved.grid_kind,
            crate::scene::elevation::level_of(&levels, mover_elevation)
                .map(|l| l.id.clone())
                .unwrap_or_default(),
            crate::scene::explored::explored_fog_key(resolved.fog_pooling, ctx.user_id),
        )
    };
    // Fetch explored (if needed) after the lock is dropped.
    let explored = if need_explored {
        match repo.get_explored(scene, &mover_level, explored_key).await {
            Ok(Some(blob)) => Some(crate::scene::explored::ExploredSet::from_bytes(
                &blob, grid_kind,
            )),
            // Fail closed: Revealed degrades to visible-only on any error/miss.
            _ => None,
        }
    } else {
        None
    };
    // Take a fresh read guard to authorize/derive a named token's footprint (if any) and
    // call pathfind — folded into the SAME guard so the read count is unchanged.
    //
    // The named token is authorized before it is used: effective ownership (the same
    // `token_effective_owner` rule the presence gate and write-authz use — never a forked, looser
    // test) AND membership in the named scene. A caller-supplied token id that skipped either check
    // would be a size oracle, and a cross-scene id would source a footprint from a scene the
    // requester has no presence in. Failure returns the SAME generic PathError an unreachable route
    // gets, disclosing nothing about the token's existence. A GM is exempt from the ownership half
    // (they control the scene) but not from the scene-membership half.
    let s = room.scene().read().await;
    // The mover's resolved locomotion traits, computed ONCE here from the SAME authorized token
    // the footprint derives from (a hypothetical-footprint preview names no mover and is
    // non-exempt; an unauthorized token id fails closed behind the generic error before any
    // tag resolution happens). The router never re-derives them — `PathInputs.traits`'s doc.
    let mut traits = crate::scene::pathfinding::MoveTraits::default();
    let footprint_radius = match token {
        Some(t) => {
            let derived = match s.token_scene_and_effective_owner(t) {
                Some((t_scene, _)) if t_scene != scene => None,
                Some((_, owner)) if !is_gm && owner != Some(ctx.user_id) => None,
                Some(_) => s.resolve_token_footprint(t, scene),
                None => None,
            };
            match derived {
                Some(r) => {
                    let mover_tags = s.token_movement_tags(t);
                    traits = crate::scene::pathfinding::MoveTraits {
                        ignore_terrain: crate::scene::movement_tags::ignores_terrain_cost(
                            &mover_tags,
                        ),
                        tags: mover_tags,
                    };
                    r
                }
                None => {
                    return path_error(request_id, PathErrorReason::Unreachable);
                }
            }
        }
        None => footprint_radius,
    };
    // The movement-budget preview clamp, resolved through the SAME gate the executor uses
    // (`budget_gate_for_token` + `resolve_budget`) for a named, authorized token — a
    // hypothetical-footprint preview names no combatant identity and is never clamped.
    // `NotYourTurn`/`Unresolvable` mirror the executor's refusals behind the one generic
    // wording; `Resolved` yields a ceiling only for an enforced Hard caller, so GM/Warn/
    // None/exempt previews pass no budget and are untouched. The decrement half of a
    // resolution is ignored: a preview commits nothing.
    let mut budget_cells: Option<f64> = None;
    // The reply value disclosed as `PathResult.budget_cells`: present whenever the caller is
    // `enforced` on the named combatant (GM included), regardless of enforcement mode — distinct
    // from `budget_cells` above, which stays the `Hard`-only truncation ceiling `s.pathfind(..)`
    // consumes. The two locals must never share a binding: reusing `budget_cells` for the reply
    // would truncate `Warn`/`None` previews that must render in full.
    let mut reply_budget_cells: Option<f64> = None;
    if let Some(t) = token {
        if let Some(bg) = crate::ws::room::budget_gate_for_token(&s, scene, t, ctx, &world_defaults)
        {
            let enforced = bg.enforced();
            match crate::ws::room::resolve_budget(&bg, is_gm) {
                crate::ws::room::BudgetResolution::NotYourTurn
                | crate::ws::room::BudgetResolution::Unresolvable => {
                    return path_error(request_id, PathErrorReason::Unreachable);
                }
                crate::ws::room::BudgetResolution::Resolved {
                    budget_cells: b,
                    decrement,
                } => {
                    budget_cells = b;
                    if enforced {
                        reply_budget_cells = decrement.map(|d| d.resource_cells());
                    }
                }
            }
        }
    }
    match s.pathfind(
        crate::scene::RouteRequester {
            user: ctx.user_id,
            is_gm,
            world_role: ctx.world_role,
            world_defaults: &world_defaults,
            explored: explored.as_ref(),
        },
        scene,
        start,
        &waypoints,
        crate::scene::RouteMover {
            footprint_radius,
            budget_cells,
            traits,
            // The mover's floor: resolved off the named token's stored elevation (the same
            // re-resolution `footprint_radius` gets above), never the wire's claim; a token-less
            // hypothetical preview routes at ground.
            elevation: match token {
                Some(t) => s.token_mover_elevation(t),
                None => crate::scene::elevation::GROUND,
            },
            token,
        },
    ) {
        Ok(outcome) => ServerMsg::PathResult(PathResultReply {
            request_id,
            path: outcome.path,
            cost: outcome.cost,
            arrested: outcome.arrested,
            truncated: outcome.truncated,
            budget_cells: reply_budget_cells,
        }),
        Err(e) => path_error(request_id, e.into()),
    }
}

/// Resolve and execute a server-authoritative one-shot move request.
///
/// INVARIANT (broadcast-not-requester): on success, broadcasts `MoveStream` out-of-band to the
/// room via `Room::broadcast_aux_shared` (no seq, mirrors `ScenePing`). No success frame is
/// returned to the requester's `etx` — the broadcast IS the notification. The atomic position
/// `Event` from `commit_ops_locked` carries the authoritative position update for
/// document-store sync.
/// INVARIANT (no-geometry-leak): on any `execute_move` failure the reply is a generic
/// `MoveError { message: "move rejected" }` to `etx` only — no path geometry or vision state
/// is disclosed.
/// INVARIANT (mover_vision): `exec.frame`'s `ServerMsg::MoveStream.mover_vision` is `None` for
/// GM movers (no fog to sweep) and `Some` for player movers; the mapping to wire `VisionSample`
/// (per-polygon vertex capping, fail-closed under-reveal) lives in `Room::execute_move`'s frame
/// construction.
async fn handle_move_request(
    room: &crate::ws::room::Room,
    repo: &dyn crate::data::repository::Repository,
    ctx: &crate::data::membership::PermissionContext,
    scene_id: Uuid,
    token_id: Uuid,
    // Ordered cell-center scene points: start … goal as `[f64; 2]` wire arrays.
    path: Vec<[f64; 2]>,
    request_id: Uuid,
) -> Option<ServerMsg> {
    // Convert wire `[f64; 2]` arrays to the internal `(f64, f64)` tuple representation
    // expected by `Room::execute_move`.
    let path_tuples: Vec<(f64, f64)> = path.iter().map(|p| (p[0], p[1])).collect();
    // Single clock capture: `now` is used both as the committed event timestamp and as
    // `start_server_ms` so the animation origin equals the commit instant — a second
    // `now_millis()` call after `execute_move` returns (after the DB write) would drift
    // `start_server_ms` forward from the actual commit timestamp.
    let now = now_millis();
    match room
        .execute_move(
            repo,
            ctx,
            crate::ws::room::MoveRequestInputs {
                scene_id,
                token: token_id,
                path: path_tuples,
                ts: now,
                request_id,
            },
        )
        .await
    {
        Ok(exec) => {
            room.broadcast_aux_shared(exec.frame);
            // No success frame to the requester: the broadcast is the notification.
            None
        }
        Err(_) => Some(ServerMsg::MoveError {
            request_id,
            message: "move rejected".into(),
            reason: None,
        }),
    }
}

/// Resolve and apply a door-toggle request (`ClientMsg::ToggleDoor`). The gate + commit live
/// in `Room::toggle_door`; this wrapper owns only the reply shape: on success, NOTHING is
/// returned to the requester's `etx` — the broadcast `Event` echo of the wall's Update is the
/// confirmation (the chat-ops asymmetric pattern, mirrored from `SendMessage`); on rejection,
/// a `DoorToggleError` to this connection only, whose message is role-conditioned through
/// `door_toggle_wire_message` (uniform "door rejected" for a non-GM — the variant itself would
/// disclose wall existence/reach/visibility/lock state the requester may not learn).
async fn handle_toggle_door(
    room: &crate::ws::room::Room,
    repo: &dyn crate::data::repository::Repository,
    ctx: &crate::data::membership::PermissionContext,
    req: crate::ws::room::ToggleDoorInputs,
) -> Option<ServerMsg> {
    let request_id = req.request_id;
    match room.toggle_door(repo, ctx, req).await {
        Ok(()) => None,
        Err(e) => Some(ServerMsg::DoorToggleError {
            request_id,
            message: crate::ws::room::door_toggle_wire_message(&e, ctx.world_role),
        }),
    }
}

/// Resolve and apply a module-placed effect request (`ClientMsg::PlaceEffect`). The gate and
/// commit live in `Room::place_effect`; this wrapper owns the rate check and the reply shape: on
/// success NOTHING is returned (the broadcast `Event` of the region Create is the confirmation);
/// on rejection a `PlaceEffectError` to this connection only, whose message is role-conditioned
/// through `place_effect_wire_message`.
///
/// # Examples
///
/// ```text
/// let reply = handle_place_effect(&room, repo, &ctx, &modules_dir, &cache, &rate, req).await;
/// ```
async fn handle_place_effect(
    room: &crate::ws::room::Room,
    repo: &dyn crate::data::repository::Repository,
    ctx: &crate::data::membership::PermissionContext,
    modules_dir: &std::path::Path,
    cache: &Arc<crate::modules::ModuleScanCache>,
    rate: &crate::ws::PingRateLimiter,
    req: crate::ws::room::PlaceEffectInputs,
) -> Option<ServerMsg> {
    let request_id = req.request_id;
    let result = if rate.check(ctx.user_id, req.ts, crate::ws::MESSAGE_RATE_PER_MIN) {
        room.place_effect(repo, ctx, modules_dir, cache, req).await
    } else {
        Err(crate::ws::room::PlaceEffectError::RateLimited)
    };
    match result {
        Ok(()) => None,
        Err(e) => Some(ServerMsg::PlaceEffectError {
            request_id,
            message: crate::ws::room::place_effect_wire_message(&e, ctx.world_role),
        }),
    }
}

/// The recipient identity + scene-geometry inputs every `enrich_vision_explored` call this
/// connection makes shares: the grid/shape maps captured under the ECS read lock (once per
/// egress pass), and the repository + world/user identity `get_explored`/`set_explored` persist
/// against. Grouped into one struct so the function's own per-call arguments (`level`,
/// `accumulate`) stay legible alongside it.
struct ExploredCtx<'a> {
    /// Each subscribed scene's cell size, captured under the same ECS read lock as `grid_shapes`.
    grid: &'a std::collections::HashMap<Uuid, f64>,
    /// Each subscribed scene's resolved grid shape (hex axial on a hex scene, square otherwise);
    /// `+ Send + Sync` so the borrow may live across the `get_explored`/`set_explored` awaits.
    grid_shapes: &'a std::collections::HashMap<
        Uuid,
        Box<dyn crate::scene::grid_shape::GridShape + Send + Sync>,
    >,
    /// Each subscribed scene's resolved `FogPooling` mode, captured under the same ECS read lock
    /// as `grid`/`grid_shapes` (`SceneEcs::scene_fog_pooling`).
    fog_pooling: &'a std::collections::HashMap<Uuid, crate::data::engine::FogPooling>,
    /// The repository `get_explored`/`set_explored` persist explored-fog blobs through.
    repo: &'a SqliteRepository,
    /// The world the explored-fog blob is persisted under.
    world: Uuid,
    /// The recipient whose explored-fog memory is read/grown.
    user: Uuid,
}

/// Inject the player's scene-tagged `explored` cell sets into a `vision` **masked** payload, and —
/// when `accumulate` — mark the currently-VISIBLE cells (the payload's `lit` set: line of sight
/// ∩ illumination, the cells the recipient can actually see, never a line-of-sight polygon on
/// its own) into the player's stored explored and persist on growth. No-op for a GM
/// (`mode:"all"`) or any payload without a masked `lit` set. Runs after the ECS read lock is
/// dropped (it does async DB I/O); `ctx.grid` carries each scene's cell size, captured under
/// that lock. Explored is emitted only for scenes the player currently has a vision source in
/// (the payload's `lit` groups) — a token-less player gets no explored. `accumulate` is FALSE
/// for a GM see-as-player view: it is a read-only observer that emits the target's stored
/// explored but must NOT grow the target's memory from the GM's session.
///
/// Explored is keyed per (scene, LEVEL, user): it is accumulated into the level of its SOURCE
/// TOKEN (the `level` each `lit` group carries) and emitted for the recipient's VIEWED level
/// (`level`, the connection's requested level from `ClientMsg::SceneSubscribe::level`, `""` =
/// implicit ground) only — a floor a player cannot currently see still remembers what THAT
/// floor's tokens saw, but the wire payload never restates a floor the client is not rendering.
async fn enrich_vision_explored(
    payload: &mut serde_json::Value,
    ctx: ExploredCtx<'_>,
    level: &str,
    accumulate: bool,
) {
    let ExploredCtx {
        grid,
        grid_shapes,
        fog_pooling,
        repo,
        world,
        user,
    } = ctx;
    if payload.get("mode").and_then(|m| m.as_str()) != Some("masked") {
        return;
    }
    // The recipient's visible cells by (scene, level), read back from the payload's own `lit`
    // groups (`compute_derived`'s 5-int packing: `[i, j, band, tint, hint]` per cell; the
    // group's `level` tags the source token's floor, `""` = ground).
    let lit = payload
        .get("lit")
        .and_then(|l| l.as_array())
        .cloned()
        .unwrap_or_default();
    let mut by_scene: std::collections::HashMap<(Uuid, String), Vec<(i32, i32)>> =
        std::collections::HashMap::new();
    for group in &lit {
        let Some(scene) = group
            .get("scene")
            .and_then(|s| s.as_str())
            .and_then(|s| Uuid::parse_str(s).ok())
        else {
            continue;
        };
        let group_level = group
            .get("level")
            .and_then(|l| l.as_str())
            .unwrap_or("")
            .to_string();
        let cells: Vec<i64> = group
            .get("cells")
            .and_then(|c| c.as_array())
            .map(|a| a.iter().filter_map(|v| v.as_i64()).collect())
            .unwrap_or_default();
        let entry = by_scene.entry((scene, group_level)).or_default();
        for c in cells.as_chunks::<5>().0 {
            if let (Ok(i), Ok(j)) = (i32::try_from(c[0]), i32::try_from(c[1])) {
                entry.push((i, j));
            }
        }
    }
    let mut explored_out: Vec<serde_json::Value> = Vec::with_capacity(by_scene.len());
    for ((scene, group_level), visible) in by_scene {
        // Index this scene's explored fog through its own resolved grid shape (hex axial on a hex
        // scene, byte-identical square math otherwise) so the accumulated cells compose with the
        // `Revealed` gate's hex `line_traversal` move-cells. A scene absent from either map has no
        // live scene document — skip it (fail closed: the client masks everything outside
        // `polygons`, so a skipped scene simply contributes no explored). Never synthesize a grid
        // no scene declared.
        let Some(cell) = grid.get(&scene).copied() else {
            continue;
        };
        // `+ Send + Sync` so the borrow may live across the `get_explored` await below (the egress
        // task future must be `Send`).
        let Some(shape) = grid_shapes
            .get(&scene)
            .map(|b| b.as_ref() as &(dyn crate::scene::grid_shape::GridShape + Send + Sync))
        else {
            continue;
        };
        // The bucket this recipient reads/writes for THIS scene: their own `user` id under
        // `Individual` pooling, or the reserved shared-pool sentinel under
        // `Shared` — computed once, consumed by BOTH calls below, never `user` directly. Absent
        // from `fog_pooling` cannot happen alongside a present `grid`/`grid_shapes` entry (both
        // maps are built from the same live-scene scan under the same ECS read lock), but falls
        // back to `Individual` rather than panicking if that parity is ever broken.
        let pooling = fog_pooling
            .get(&scene)
            .copied()
            .unwrap_or(crate::data::engine::FogPooling::Individual);
        let key = crate::scene::explored::explored_fog_key(pooling, user);
        let mut set = match repo.get_explored(scene, &group_level, key).await {
            Ok(Some(blob)) => crate::scene::explored::ExploredSet::from_bytes(&blob, shape.kind()),
            _ => crate::scene::explored::ExploredSet::new(),
        };
        if accumulate && set.mark_cells(visible) > 0 {
            let _ = repo
                .set_explored(world, scene, &group_level, key, &set.to_bytes(shape.kind()))
                .await;
        }
        // Emission is scoped to the recipient's VIEWED level: every level's memory grew above,
        // but only the level the client renders is restated on the wire.
        if group_level != level {
            continue;
        }
        let cells: Vec<i32> = set.iter().flat_map(|(i, j)| [i, j]).collect();
        explored_out.push(
            serde_json::json!({ "scene": scene, "level": group_level, "cell": cell, "cells": cells }),
        );
    }
    payload["explored"] = serde_json::json!(explored_out);
}

/// Per-recipient `MoveStream` clip — the egress secrecy boundary.
///
/// Returns `Some(clipped)` when the recipient may see ≥1 position sample OR receives ≥1
/// carried-light sample, `None` to suppress the frame entirely.
///
/// Discrimination:
/// - **Mover** (`ctx.user_id == frame.mover`): full frame forwarded unchanged (all
///   samples + `mover_vision` + `mover_light` + `cost`).
/// - **GM** (world role) with NO applicable see-as: all samples, the full light timeline and
///   the true `cost` forwarded (trusted, full information), `mover_vision` nulled, full `stop`
///   and `duration_ms` preserved.
/// - **GM with an active see-as-player preview** (`see_as = Some(target)`) whose target has
///   a vision source in the move's scene: the GM's OWN view is narrowed to exactly what the
///   previewed target would see, via the SAME clip path a real observer gets (keyed on the
///   target's sight, not the GM's). A see-as whose target has no source in the move's scene
///   does not apply → full GM stream. This branch can only ever NARROW the GM's own view.
/// - **Observer**: only samples the recipient PERCEIVES are forwarded — inside a source's line
///   of sight AND lit for that source at that instant (`InstantSight::sees`, the lit mask's own
///   predicate), or within reach of a source's creature sense (`InstantSight::sees_token`, the
///   decision `player_perceived_tokens` makes for the token at rest — a tremorsense observer
///   keeps a grounded token walking through walls and darkness; a flying one is not felt);
///   `mover_light` reduced to the samples whose glow lights a cell they see;
///   `mover_vision` AND `cost` nulled. A frame with no visible position sample but an admitted
///   glow is a GLOW-ONLY frame (`samples` empty, `mover_light` present): the recipient sees the
///   light approach without ever seeing its bearer. Neither → `None`. `stop` and `duration_ms`
///   are clipped to the LAST sample the recipient receives — the last visible position sample,
///   or for a glow-only frame the last admitted light sample (whose `pos` the sample already
///   discloses) — so the true final position and full travel distance are not disclosed.
///
/// INVARIANT (mover_vision-isolation): `mover_vision` reaches only the mover's socket.
/// INVARIANT (no-cost-leak): the true `cost` reaches only the mover and GM sockets; a
///   clipped observer receives `None` (mirrors mover_vision-isolation) so hidden
///   (`gm_only`) region terrain cannot be inferred by diffing visible distance vs. cost.
/// INVARIANT (fail-closed): no derivable sight → empty clip → suppress.
/// INVARIANT (no-stale-cache): the recipient's sight is always read from the authoritative
///   ECS (`SceneEcs::recipient_sight`), never from a rendering-cache fingerprint (a stale wider
///   polygon or lit set would admit a now-hidden sample). One ECS read per MoveStream per
///   recipient is acceptable for a security gate.
/// INVARIANT (no-lock-across-await): the ECS read guard is held only for the synchronous
///   `recipient_sight` call and is dropped before any await.
/// INVARIANT (instant-clip): each sample is judged against the clip target's sight AT THAT
///   SAMPLE'S INSTANT (`ws::move_clip::ClipInputs::at`) — the target's own in-flight tokens at
///   their timeline viewpoints (`Room::scene_streams`), and every in-flight torch composed into
///   the field at its timeline position (its committed emission is excluded from the field
///   first, since a committed position is the move's END). The viewpoints are the target's OWN
///   sweep (already sent to them), so this never admits a sample their fog will not show. A
///   registered move contributes at every instant, started or not: before it starts its
///   FIRST sample is the token's (and its torch's) true position, never the committed END.
///   A target whose move is registered AFTER this frame was clipped, or a torch that enters
///   the scene after it, is served by the egress re-emit (`egress_loop`'s `MoveStream` arm),
///   not by this function.
async fn clip_move_stream(
    msg: &ServerMsg,
    ctx: &PermissionContext,
    see_as: Option<PermissionContext>,
    room: &crate::ws::room::Room,
    world_defaults: &WorldCapDefaults,
) -> Option<ServerMsg> {
    let ServerMsg::MoveStream(MoveStreamReply {
        request_id,
        token_id,
        mover,
        scene,
        start_server_ms,
        duration_ms,
        stop,
        samples,
        mover_vision: _, // forwarded only to the mover via msg.clone(); observers get None
        mover_light,
        cost,
        truncated,
    }) = msg
    else {
        return None;
    };

    // Mover receives their own stream unchanged (all samples + mover_vision). Keyed on the
    // REAL connection user_id, never the see-as target: a GM previewing as someone else is
    // not "the mover" unless the GM's own token is what moves.
    if ctx.user_id == *mover {
        return Some(msg.clone());
    }

    // The full, unclipped GM stream: all position samples pass, mover sightlines and the
    // authoritative cost are trusted-full. This is the GM's default (they are authorized to
    // see everything) and the fallback whenever no see-as clip applies.
    let full_gm_stream = || {
        ServerMsg::MoveStream(MoveStreamReply {
            request_id: *request_id,
            token_id: *token_id,
            mover: *mover,
            scene: *scene,
            start_server_ms: *start_server_ms,
            duration_ms: *duration_ms,
            stop: *stop,
            samples: samples.clone(),
            mover_vision: None,
            // Full information, like `cost`: a GM has nothing to hide the glow from.
            mover_light: mover_light.clone(),
            cost: *cost,
            truncated: *truncated,
        })
    };

    // Choose whose authoritative sight this recipient's samples are clipped against — or
    // return the full GM stream when no clip applies.
    //
    // INVARIANT (see-as-narrowing-only): the see-as branch is reached ONLY for a GM
    //   (`world_role == Gm`); the observer and mover branches are structurally untouched by
    //   `see_as`, so threading a see-as target can NEVER widen what a non-GM recipient
    //   receives. Every see-as outcome (full stream, clipped, or suppressed) is `<=` what the
    //   plain-GM fallthrough would disclose.
    // INVARIANT (see-as-server-resolved): `see_as` carries the SERVER-RESOLVED target context
    //   the caller read from this connection's own `scene_subs` (populated only by the
    //   `SceneSubscribe` handler, which gates `as_user` to a GM and resolves the target role
    //   via `member_role`). It is never client-trusted geometry.
    // INVARIANT (see-as-scene-exact): the target's sight is computed for the move's EXACT
    //   `scene` via `recipient_sight` (committed sources) and `Room::scene_streams` (in-flight
    //   timelines), both keyed by that scene id. A see-as whose target has NO vision source in
    //   the move's scene (e.g. their token is in a different scene) → the see-as does not apply
    //   → the GM keeps the full stream. A target WITH a source in
    //   the scene but no visible sample is suppressed, exactly like a real observer.
    let target = if ctx.world_role == crate::data::document::WorldRole::Gm {
        match see_as {
            Some(target) => target,
            None => return Some(full_gm_stream()),
        }
    } else {
        *ctx
    };
    let now = crate::ws::time::now_millis();
    // Every in-flight move in the scene (the frame being clipped is registered before it is
    // broadcast, so it is normally among them; a frame absent from the registry — expired, or a
    // zero-progress move — is appended below so its own torch still lights its bearer).
    let registered = room.scene_streams(*scene, now).await;
    let mut in_flight: Vec<crate::ws::move_clip::InFlight<'_>> = registered
        .iter()
        .filter(|(token, _)| token != token_id)
        .filter_map(|(token, frame)| in_flight_of(*token, frame))
        .collect();
    in_flight.extend(in_flight_of(*token_id, msg));
    // Every in-flight mover's carried emission leaves the committed field (its committed
    // position is its move's end); `ClipInputs::at` composes each back in per instant.
    let exclude: Vec<Uuid> = in_flight.iter().map(|m| m.token).collect();
    // Authoritative ECS read, dropped before this function's caller awaits `sink.send`. The
    // mover's floor is resolved here too (its OWN stored elevation, never the frame's say-so):
    // the position clip's level conjunct and each composed torch's level both read it.
    let (sight, mover_level, mover_elevation) = {
        let ecs = room.scene().read().await;
        let mover_elevation = ecs.token_mover_elevation(*token_id);
        let mover_level =
            crate::scene::elevation::level_of(&ecs.scene_levels(*scene), mover_elevation)
                .map(|l| l.id.clone())
                .unwrap_or_default();
        for m in in_flight.iter_mut() {
            m.mover_elevation = ecs.token_mover_elevation(m.token);
        }
        (
            ecs.recipient_sight(&target, world_defaults, *scene, &exclude, *token_id),
            mover_level,
            mover_elevation,
        )
    };
    if ctx.world_role == crate::data::document::WorldRole::Gm && !sight.has_sources() {
        // See-as target has no vision source in this scene → not applicable → full GM stream.
        // An in-flight move of theirs changes nothing here: `ClipInputs::at` substitutes a
        // viewpoint only for a token that IS one of their sources, so a source-less target
        // (a GM walking an NPC, say) still sees nothing through the clip.
        return Some(full_gm_stream());
    }
    let inputs = crate::ws::move_clip::ClipInputs {
        sight: &sight,
        in_flight: &in_flight,
        target: target.user_id,
        mover_level,
        mover_elevation,
    };
    // Both gates from ONE resolution of each distinct instant: a position sample stays where
    // the target perceives it, a light sample where its glow lights a cell the target sees;
    // no light admitted ⇒ `None`, never an empty timeline.
    let (visible, admitted_light) = crate::ws::move_clip::clip_frame(
        samples,
        mover_light.as_deref(),
        *start_server_ms,
        &inputs,
    );
    // Clip stop and duration_ms to the last sample the recipient receives so the observer
    // learns neither the true final position (which may be behind a wall) nor the full travel
    // distance. The authoritative position Event (from commit_ops_locked) delivers the real stop
    // coordinate later, gated by the client's fog and darkness layers.
    // INVARIANT: at least one of `visible`/`admitted_light` is non-empty past this point (else
    // the frame is suppressed) — the wire invariant `ServerMsg::MoveStream.samples` states.
    let (clipped_stop, clipped_duration_ms) = match (visible.last(), admitted_light.as_deref()) {
        (Some(s), _) => (s.pos, s.t_ms),
        (None, Some(light)) => match light.last() {
            Some(l) => (l.pos, l.t_ms),
            None => return None,
        },
        (None, None) => return None, // SUPPRESS: nothing seen and no glow reaches (fail-closed)
    };
    Some(ServerMsg::MoveStream(MoveStreamReply {
        request_id: *request_id,
        token_id: *token_id,
        mover: *mover,
        scene: *scene,
        start_server_ms: *start_server_ms,
        duration_ms: clipped_duration_ms,
        stop: clipped_stop,
        samples: visible,
        mover_vision: None, // INVARIANT: mover_vision strictly mover-only
        mover_light: admitted_light,
        // INVARIANT (no-cost-leak): the authoritative `cost` may include secret (`gm_only`)
        // region terrain the observer's clipped `samples` never reveal; disclosing it would
        // let an observer detect/estimate hidden terrain by comparing the visible portion of
        // the move against the reported total. Mirrors `mover_vision`'s null-for-observers
        // treatment above.
        // `cost` is a whole-move scalar: Some for mover/GM, None for a clipped observer —
        // engine-agnostic (grid or continuous), because a continuous weighted cost may
        // reflect gm_only terrain.
        cost: None,
        // INVARIANT (no-truncation-leak): same whole-move-scalar rule as `cost`. The
        // observer's `samples` and `stop` are already clipped to what they witnessed, so a
        // truthful `truncated` would answer a question their clipped view cannot: whether
        // anything stopped the token BEYOND their vision. Disclosing it reveals the presence
        // of a wall or a `gm_only` region they cannot see — and a region-arrest on the final
        // step is invisible to geometry, so this flag is the ONLY channel carrying it.
        truncated: None,
    }))
}

/// The clip's view of one in-flight `MoveStream` frame (`ws::move_clip::InFlight`); `None`
/// for any other frame kind.
fn in_flight_of(token: Uuid, frame: &ServerMsg) -> Option<crate::ws::move_clip::InFlight<'_>> {
    match frame {
        ServerMsg::MoveStream(MoveStreamReply {
            mover,
            start_server_ms,
            samples,
            mover_light,
            ..
        }) => Some(crate::ws::move_clip::InFlight {
            start_server_ms: *start_server_ms,
            mover: *mover,
            token,
            // Overwritten with the token's resolved elevation under the caller's ECS read guard
            // (`clip_move_stream`); the frame itself carries no elevation.
            mover_elevation: crate::scene::elevation::GROUND,
            positions: samples,
            light: mover_light.as_deref(),
        }),
        _ => None,
    }
}

/// Union `world_reqs` (GM-authored, unchanged) with the `requirements`
/// declared by each of the world's currently ENABLED installed modules —
/// enabling a module publishes its manifest requirements through the
/// capability machinery. Non-destructive: `world_cap_requirements` itself is
/// NEVER mutated by enable/disable; this union is recomputed fresh on every
/// `Welcome`, so a mid-session enable/disable takes effect on the affected
/// world's next (re)connect. Re-checks `engine_compat_ok` per enabled module (not
/// just at enable time) so a module that has gone incompatible since being
/// enabled (server downgrade, on-disk manifest edit) stops contributing.
///
/// ADVISORY ONLY: the returned union is the client's advisory copy for
/// showing/hiding write controls (the client's `canEdit`). It is
/// NOT the server-side write-enforcement input — `apply_intent`
/// consults only the GM-authored `world_cap_requirements`
/// record, never a module's declared `requirements`.
async fn welcome_capability_requirements(
    repo: &dyn Repository,
    world_id: Uuid,
    modules_dir: &std::path::Path,
    cache: &Arc<crate::modules::ModuleScanCache>,
) -> Vec<crate::data::document::CapabilityRequirement> {
    // Keyed by path_prefix so a GM-authored requirement and a module-declared
    // requirement on the same prefix union their caps into one entry instead
    // of the client seeing two separate entries for the same prefix.
    let mut by_prefix: std::collections::BTreeMap<String, std::collections::BTreeSet<String>> =
        std::collections::BTreeMap::new();
    let world_reqs = match repo.world_cap_requirements(world_id).await {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!(world = %world_id, error = %e, "capability requirements unreadable; sending empty");
            Vec::new()
        }
    };
    for r in world_reqs {
        by_prefix.entry(r.path_prefix).or_default().extend(r.caps);
    }
    let enabled = match repo.world_enabled_modules(world_id).await {
        Ok(e) => e,
        Err(e) => {
            tracing::warn!(world = %world_id, error = %e, "enabled modules unreadable; skipping module-published requirements");
            Vec::new()
        }
    };
    if !enabled.is_empty() {
        // Blocking std::fs I/O; run off the async worker on every WS-connect
        // Welcome path, matching the spawn_blocking convention in `hash_password_async`.
        // A panicked scan (JoinError) degrades to an empty Vec, matching the
        // missing-modules_dir behavior already in scan_installed_modules.
        let dir = modules_dir.to_path_buf();
        let cache = cache.clone();
        let installed = tokio::task::spawn_blocking(move || cache.get_or_scan(&dir))
            .await
            .unwrap_or_default();
        for entry in &enabled {
            // Re-check engine-compat here (not just at enable time): a module
            // enabled while compatible can go stale after a server downgrade
            // or an on-disk manifest edit. Engine-compat is enforced at BOTH
            // enable and load — a continuous property, not a one-time gate —
            // so a now-incompatible enabled module must not publish requirements.
            if let Some(m) = installed
                .iter()
                .find(|m| m.id == entry.id && crate::modules::engine_compat_ok(m))
            {
                for r in &m.requirements {
                    by_prefix
                        .entry(r.path_prefix.clone())
                        .or_default()
                        .extend(r.caps.iter().cloned());
                }
            }
        }
    }
    by_prefix
        .into_iter()
        .map(
            |(path_prefix, caps)| crate::data::document::CapabilityRequirement {
                path_prefix,
                caps,
            },
        )
        .collect()
}

/// What a connection knows about its world, fixed for the connection's
/// duration: the room it publishes/subscribes through, the document
/// repository, the caller's resolved identity and role, the resync watermark
/// `egress_loop` starts from, the installed-modules directory used to
/// build the Welcome capability requirements, and the shared module-scan
/// cache backing it.
struct EgressConnState {
    /// The world's room — the authoritative publish/subscribe path.
    room: Arc<Room>,
    /// The document repository.
    repo: Arc<SqliteRepository>,
    /// The caller's authenticated identity and world role, resolved once at
    /// connect time and reused for every outgoing frame's per-recipient filter.
    ctx: PermissionContext,
    /// The user's `Room::eviction_epoch`, read before `ctx` was resolved. Both halves of the
    /// connection end once the room's count differs, so a role revoked after `ctx` was read is
    /// never used again whether or not the `ServerMsg::Evicted` frame arrives.
    joined_epoch: u64,
    /// The resync watermark `egress_loop` starts delivering from.
    current_seq: i64,
    /// The installed-modules directory scanned for the Welcome frame's
    /// capability requirements.
    modules_dir: std::path::PathBuf,
    /// Shared cache for the installed-module scan behind the Welcome frame's
    /// capability requirements — see `crate::modules::ModuleScanCache`.
    module_scan_cache: Arc<crate::modules::ModuleScanCache>,
    /// Server-wide graceful-shutdown signal, cloned from `WsState::shutdown`. `egress_loop`
    /// selects on it and exits (sending a Close frame) once `WsState::trigger_shutdown` fires.
    shutdown: tokio::sync::watch::Receiver<bool>,
    /// Monotonic timestamp of the most recent inbound frame of ANY kind, updated by
    /// `handle_socket`'s ingress arm on every frame it receives (never gated on which
    /// `ClientMsg` variant it parses into, or on parsing succeeding at all). Deliberately
    /// `std::time::Instant`, never wall-clock `now_millis`/`SystemTime`: a wall-clock step
    /// backward (an NTP correction, a manual clock change) would never register as silence,
    /// and a step forward could close a perfectly healthy connection instantly.
    /// `egress_loop`'s periodic ping timer reads `Instant::elapsed()` against this value to
    /// decide whether the connection has gone silent past `PING_TIMEOUT`. Shared (not moved)
    /// because `handle_socket`'s ingress loop and `egress_loop` run as two separate tasks over
    /// the same logical connection; a `std::sync::Mutex` (not `tokio::sync::Mutex`) is enough
    /// since every access is a synchronous read-or-write never held across an `.await`.
    /// Document timestamps (`ServerMsg`/`StoredCommand` fields) keep using `now_millis` — this
    /// field is heartbeat-liveness-only.
    last_activity: Arc<std::sync::Mutex<std::time::Instant>>,
}

/// The egress half: fans room broadcasts into this connection with
/// per-recipient filtering, serves resyncs/time-pongs, and owns the live
/// search + scene-channel subscription registries (re-evaluated on events,
/// debounced, fingerprint-suppressed).
///
/// # Examples
///
/// ```text
/// // One egress_loop per connection; it exits when the socket or room closes.
/// ```
async fn egress_loop<S>(
    mut sink: S,
    mut rx: tokio::sync::broadcast::Receiver<crate::ws::room::RoomEvent>,
    mut erx: mpsc::Receiver<Egress>,
    conn: EgressConnState,
) where
    S: Sink<Message> + Unpin,
{
    let EgressConnState {
        room,
        repo,
        ctx,
        joined_epoch,
        current_seq,
        modules_dir,
        module_scan_cache,
        mut shutdown,
        last_activity,
    } = conn;
    let world_id = room.world_id;
    // Loaded once per connection (not per event): a per-event read would contend
    // with apply_intent on the single-writer pool. A defaults change mid-session
    // takes effect on the client's next (re)connect.
    let world_defaults = repo.world_cap_defaults(world_id).await.unwrap_or_default();
    // Fail open for the advisory client copy only; server-side enforcement
    // reads requirements freshly per intent and fails closed.
    let world_reqs =
        welcome_capability_requirements(repo.as_ref(), world_id, &modules_dir, &module_scan_cache)
            .await;
    let world_contracts = match repo.world_contract_declarations(world_id).await {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!(world = %world_id, error = %e, "contract declarations unreadable; sending empty");
            Vec::new()
        }
    };
    // Informational/parity for the client (the structural-schema gate is server-enforced; the
    // client Zod gate validates client-side). Fail open to empty for the advisory copy.
    let world_schemas = match repo.world_schema_declarations(world_id).await {
        Ok(s) => s,
        Err(e) => {
            tracing::warn!(world = %world_id, error = %e, "schema declarations unreadable; sending empty");
            Vec::new()
        }
    };
    // Project the world grants to only what this actor needs to self-gate; other
    // users' UUIDs and grants must not cross to the client.
    let actor_grants =
        crate::data::permission::project_grants_for(&world_defaults.all, ctx.user_id);
    let role_capabilities =
        crate::data::permission::project_role_caps_for(&world_defaults.role_caps, ctx.world_role);
    // What this client has been told about who is online: the Welcome snapshot plus every
    // `Presence` frame sent since. A broadcast lag compares it with the room to resend what was lost.
    let online_users = room.presence_online();
    let mut told_online: std::collections::HashSet<Uuid> = online_users.iter().copied().collect();
    if sink
        .send(text(&ServerMsg::Welcome {
            world: world_id,
            current_seq,
            server_time: now_millis(),
            server_version: env!("CARGO_PKG_VERSION").to_string(),
            world_default_grants: actor_grants,
            user_role: ctx.world_role,
            capability_requirements: world_reqs,
            contract_declarations: world_contracts,
            schema_declarations: world_schemas,
            role_capabilities,
            online_users,
        }))
        .await
        .is_err()
    {
        return;
    }

    // Live search subscriptions owned by this connection. Each authoritative
    // Event arms a debounce; on fire, every subscription is re-run against the
    // current state with THIS connection's ctx (so per-recipient filtering and
    // the visibility-split index apply) and pushed only if its result changed.
    let mut subs: std::collections::HashMap<Uuid, Sub> = std::collections::HashMap::new();
    let mut scene_subs: std::collections::HashMap<Uuid, SceneSub> =
        std::collections::HashMap::new();
    let mut reeval_deadline: Option<tokio::time::Instant> = None;
    // The connection's spatial-audio listening override (`ClientMsg::AudioListenAs`); read by
    // every `compute_derived` call this connection makes, for every channel (only the
    // `"audibility"` arm consults it — passing it uniformly avoids a channel-name branch here).
    let mut listen_as: Option<Uuid> = None;

    let mut next_expected = current_seq + 1;
    // Heartbeat: fires every `PING_INTERVAL` to send a `ServerMsg::Ping` and check
    // `last_activity` against `PING_TIMEOUT`. `Delay` (not the default `Burst`) means a tick
    // delayed by a slow poll doesn't fire a burst of catch-up ticks once polling resumes —
    // irrelevant to correctness here (the timeout check reads a live timestamp, not a tick
    // count) but avoids a pointless flurry of Ping sends. The immediate first tick is
    // consumed up front so the connection isn't pinged the instant it opens.
    let mut ping_timer = tokio::time::interval(PING_INTERVAL);
    ping_timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    ping_timer.tick().await;
    loop {
        // An eviction ends the connection here, before anything more is read or sent with the
        // role it held, even when the `Evicted` frame was dropped by a lag or sent before this
        // connection subscribed.
        if room.eviction_epoch(ctx.user_id) != joined_epoch {
            let _ = send_close(&mut sink).await;
            break;
        }
        // `biased` — `erx` (this connection's own direct replies: `Reject`, `TimePong`, resync
        // and subscribe requests, correlated results) is drained ahead of `rx` (the room
        // broadcast, incl. this connection's own self-authored `Event` echoes) whenever both
        // are ready. A direct reply is therefore never queued behind a broadcast backlog, and
        // an explicit `Egress::Resync` replay advances `next_expected` before the already
        // queued broadcasts are read, so the `seq < next_expected` check in the `rx` arm
        // skips them instead of re-sending them. The client does not rely on the order between
        // a reply and an `Event`: it matches each `Event` (`Event.intent_id`, author only)
        // and each `Reject` to its pending intent by intent id (`OptimisticClient.applyCommand`,
        // `OptimisticClient.reject`), and a `CombatResult` may arrive before or after its
        // `Event`.
        tokio::select! {
            biased;
            // Graceful shutdown is checked FIRST, ahead of `erx`/`rx`/the search-reeval timer:
            // a busy room keeps both of those arms ready on nearly every poll, and an
            // unbiased-by-position ordering after them would let a sustained broadcast/intent
            // stream defer this connection's close indefinitely once shutdown has been
            // requested. `changed()` (not `wait_for`) deliberately — `wait_for`'s `Ref` return
            // type wraps a `std::sync::RwLockReadGuard`, which is `!Send`, and
            // `tokio::select!`'s generated state machine keeps every branch's output type live
            // across the whole function's suspension points, making the spawned task's future
            // itself `!Send`. `changed()` returns a plain `Result<(), _>`; the boolean is read
            // and the borrow dropped synchronously via `borrow_and_update`, before the `.await`
            // below, so nothing non-`Send` is ever held across it. A `Recv` error (the sender —
            // `WsState`'s own field — dropped) is treated the same as a real shutdown signal,
            // since there is then nobody left who could ever flip it.
            res = shutdown.changed() => {
                let should_close = res.is_err() || *shutdown.borrow_and_update();
                if should_close {
                    let _ = send_close(&mut sink).await;
                    break;
                }
            }
            // Heartbeat is checked SECOND, immediately after shutdown and ahead of
            // `erx`/`rx`/the search-reeval timer, for the same reason shutdown is first: a
            // room that broadcasts continuously keeps `rx` ready on nearly every poll, and a
            // `biased` select tries arms strictly in listed order, so an arm listed after an
            // always-ready one starves — with this arm last, a continuously-broadcasting room
            // could defer Ping emission and dead-peer detection indefinitely, exactly the
            // failure mode `biased` exists to prevent for the other arms. Past `PING_TIMEOUT`
            // of silence, the connection is dead -- close it so the room stops fanning
            // broadcasts out to a socket nobody is reading. Otherwise, send the next
            // `ServerMsg::Ping`; a client that is still alive answers with `ClientMsg::Pong`
            // (or any other frame), which stamps `last_activity` on the ingress side and
            // resets this connection's silence clock.
            _ = ping_timer.tick() => {
                // A poisoned mutex still yields its last-written value via `into_inner`: a
                // stale liveness stamp is not an invariant worth ending this task over.
                let idle = last_activity.lock().unwrap_or_else(|e| e.into_inner()).elapsed();
                if idle >= PING_TIMEOUT {
                    let _ = send_close(&mut sink).await;
                    break;
                }
                if sink.send(text(&ServerMsg::Ping)).await.is_err() {
                    break;
                }
            }
            cmd = erx.recv() => match cmd {
                Some(Egress::Frame(f)) => {
                    if send_plain(&mut sink, f.as_ref()).await.is_err() { break; }
                }
                Some(Egress::TimePong { client_t0, server_t }) => {
                    if sink.send(text(&ServerMsg::TimePong { client_t0, server_t })).await.is_err() { break; }
                }
                Some(Egress::Resync(from)) => {
                    // Clamp an EXPLICIT client-driven resync against this user's floor —
                    // closes the "any member can request the entire world history
                    // unvalidated" gap. Deliberately NOT applied to the `Lagged`-driven
                    // auto-resync below: that path replays from this connection's own
                    // live-tracked `next_expected` watermark, not an untrusted
                    // client-supplied `from_seq`, so it is not the reachability gap this
                    // clamp exists for. Gated by `Room::resync_floor_enforced` — see its
                    // doc for why production leaves it off until the client sends a
                    // cold-start `Hello`.
                    let from = if room.resync_floor_enforced() {
                        from.max(room.resync_floor(ctx.user_id).await)
                    } else {
                        from
                    };
                    match replay(&mut sink, &room, repo.as_ref(), &ctx, &world_defaults, from).await {
                        Ok(to_seq) => next_expected = (to_seq + 1).max(next_expected),
                        Err(_) => break,
                    }
                }
                Some(Egress::Subscribe { request_id, query, limit, doc_types }) => {
                    if subs.contains_key(&request_id) {
                        // A duplicate id would silently orphan the prior sub.
                        let f = ServerMsg::SearchError { request_id, message: "duplicate subscription id".into() };
                        if sink.send(text(&f)).await.is_err() { break; }
                    } else if subs.len() >= MAX_SUBSCRIPTIONS {
                        let f = ServerMsg::SearchError { request_id, message: "too many subscriptions".into() };
                        if sink.send(text(&f)).await.is_err() { break; }
                    } else {
                        match repo.search(&ctx, world_id, &query, limit, &doc_types).await {
                            Ok(hits) => {
                                let fp = search_fingerprint(&hits);
                                let f = ServerMsg::SearchResult(SearchResultReply { request_id, hits });
                                if sink.send(text(&f)).await.is_err() { break; }
                                subs.insert(request_id, Sub { query, limit, doc_types, fingerprint: fp });
                            }
                            Err(e) => {
                                tracing::debug!(world = %world_id, %request_id, error = %e, "subscribe search failed");
                                let f = ServerMsg::SearchError { request_id, message: "search failed".into() };
                                if sink.send(text(&f)).await.is_err() { break; }
                            }
                        }
                    }
                }
                Some(Egress::Unsubscribe { request_id }) => {
                    subs.remove(&request_id);
                }
                Some(Egress::AudioListenAs { token }) => {
                    listen_as = token;
                    // Fire the existing debounced scene-channel re-eval on the very next loop
                    // iteration (never later than an already-armed in-flight window — bringing
                    // it forward is always safe, since the recompute reads the now-updated
                    // `listen_as` regardless of when it fires).
                    reeval_deadline = Some(tokio::time::Instant::now());
                }
                Some(Egress::SceneSubscribe { request_id, channel, as_user, level }) => {
                    if scene_subs.contains_key(&request_id) {
                        // A duplicate id would silently orphan the prior sub (mirrors the search path).
                        let f = ServerMsg::SceneError { request_id, message: "duplicate subscription id".into() };
                        if sink.send(text(&f)).await.is_err() { break; }
                    } else if scene_subs.len() >= MAX_SCENE_SUBSCRIPTIONS {
                        let f = ServerMsg::SceneError { request_id, message: "too many subscriptions".into() };
                        if sink.send(text(&f)).await.is_err() { break; }
                    } else {
                        // `None` (implicit ground) normalizes to the ONE internal spelling here,
                        // so `SceneSub::level` and `enrich_vision_explored` never handle two.
                        let level = level.unwrap_or_default();
                        // Resolve the effective view context. `as_user` (see-as-player) is
                        // GM-ONLY, and the target's role is resolved SERVER-SIDE — a non-GM can never
                        // view as another user, and a client-supplied role/scope is never trusted.
                        // This is the player-to-player access boundary.
                        let view_ctx = match as_user {
                            None => ctx,
                            Some(target) => {
                                if ctx.world_role != crate::data::document::WorldRole::Gm {
                                    let f = ServerMsg::SceneError { request_id, message: "not authorized to view as another user".into() };
                                    if sink.send(text(&f)).await.is_err() { break; }
                                    continue;
                                }
                                match repo.member_role(world_id, target).await {
                                    Ok(Some(role)) => PermissionContext { user_id: target, world_role: role },
                                    _ => {
                                        let f = ServerMsg::SceneError { request_id, message: "target user is not a member of this world".into() };
                                        if sink.send(text(&f)).await.is_err() { break; }
                                        continue;
                                    }
                                }
                            }
                        };
                        // Persist explored only for the connection's OWN view; a GM see-as is a
                        // read-only observer that must not grow the target player's memory.
                        let accumulate = view_ctx.user_id == ctx.user_id;
                        // Read the ECS and the seq it reflects under one borrow, then drop it before
                        // awaiting the sink. Grid sizes are captured under the same lock for the
                        // post-lock explored step. Computed for `view_ctx` (own, or the see-as target).
                        let (payload, seq, grid, grid_shapes, fog_pooling) = {
                            let ecs = room.scene().read().await;
                            (crate::scene::compute_derived(&channel, &ecs, &view_ctx, &world_defaults, listen_as), ecs.committed_seq(), ecs.scene_grid_sizes(), ecs.scene_grid_shapes(), ecs.scene_fog_pooling())
                        };
                        match payload {
                            Some(mut p) => {
                                if channel == "vision" {
                                    enrich_vision_explored(&mut p, ExploredCtx { grid: &grid, grid_shapes: &grid_shapes, fog_pooling: &fog_pooling, repo: repo.as_ref(), world: world_id, user: view_ctx.user_id }, &level, accumulate).await;
                                }
                                let f = ServerMsg::SceneDerived {
                                    request_id,
                                    channel: channel.clone(),
                                    computed_at_seq: seq,
                                    payload: p.clone(),
                                };
                                if sink.send(text(&f)).await.is_err() { break; }
                                scene_subs.insert(request_id, SceneSub { channel, fingerprint: Some(p), view_ctx, level });
                            }
                            None => {
                                let f = ServerMsg::SceneError { request_id, message: format!("unknown channel: {channel}") };
                                if sink.send(text(&f)).await.is_err() { break; }
                            }
                        }
                    }
                }
                Some(Egress::SceneUnsubscribe { request_id }) => {
                    scene_subs.remove(&request_id);
                }
                None => break, // ingress gone
            },
            msg = rx.recv() => match msg {
                Ok(msg) => {
                    if let Some(seq) = msg.event_seq() {
                        if seq < next_expected {
                            continue; // already delivered via a resync
                        }
                        if seq > next_expected {
                            room.stats.gaps_detected.fetch_add(1, Ordering::Relaxed);
                            tracing::debug!(world = %world_id, expected = next_expected, got = seq, "gap detected");
                            match replay(&mut sink, &room, repo.as_ref(), &ctx, &world_defaults, next_expected).await {
                                Ok(to_seq) => next_expected = to_seq + 1,
                                Err(_) => break,
                            }
                            if seq < next_expected { continue; }
                        }
                        if send_room_event(&mut sink, repo.as_ref(), &room, &ctx, &world_defaults, &msg).await.is_err() { break; }
                        next_expected = seq + 1;
                        // A world change may affect live subscriptions. Arm the
                        // coalescing window on the LEADING edge only: re-arming
                        // on every Event would push the deadline forward forever
                        // under a sustained stream (starving updates). Arming
                        // only when idle fires ~150ms after the first Event of a
                        // burst, then re-arms on the next Event after it fires.
                        if (!subs.is_empty() || !scene_subs.is_empty())
                            && reeval_deadline.is_none()
                        {
                            reeval_deadline = Some(tokio::time::Instant::now() + SEARCH_DEBOUNCE);
                        }
                    } else {
                        // Non-Event, non-sequenced out-of-band frame. `MoveStream` requires
                        // per-recipient egress clipping (the secrecy boundary); every other
                        // frame passes through the generic permission filter unchanged.
                        let crate::ws::room::RoomEvent::Other(inner) = &msg else {
                            unreachable!("event_seq() is Some for every RoomEvent::Event");
                        };
                        let should_break = match inner.as_ref() {
                            ServerMsg::MoveStream(_) => {
                                // Resolve this connection's active see-as-player target, if any:
                                // a `vision`-channel scene subscription whose resolved `view_ctx`
                                // is a DIFFERENT user than the connection's own (a GM see-as).
                                // Only a GM can hold such a sub — the `SceneSubscribe` handler gates
                                // `as_user` to a GM and server-resolves the target role — so the
                                // `world_role == Gm` guard here is belt-and-suspenders. Vision subs
                                // are world-wide (not scene-scoped); scene-exactness is enforced
                                // inside `clip_move_stream` by computing the target's vision for the
                                // move's own `scene`. The client maintains a single see-as target,
                                // so `find` (first match) is deterministic in practice.
                                let see_as = if ctx.world_role
                                    == crate::data::document::WorldRole::Gm
                                {
                                    scene_subs
                                        .values()
                                        .find(|s| {
                                            s.channel == "vision"
                                                && s.view_ctx.user_id != ctx.user_id
                                        })
                                        .map(|s| s.view_ctx)
                                } else {
                                    None
                                };
                                let mut failed = match clip_move_stream(inner.as_ref(), &ctx, see_as, &room, &world_defaults).await {
                                    Some(out) => sink.send(text(&out)).await.is_err(),
                                    None => false, // suppressed: do not send
                                };
                                // Re-emit: the clip target's sight just changed, so every OTHER in-flight
                                // stream in this scene is re-clipped against it and re-sent under its
                                // original token_id (the client overwrites playback keyed by token_id in
                                // place). Serves the ordering where the change lands AFTER the other stream
                                // was clipped — the clip itself cannot widen a frame already sent.
                                // Delivered only to this connection; other recipients' timelines are
                                // unchanged. Two triggers, both read off the triggering frame:
                                //   - OWN MOVE: the target's own `mover_vision: Some(_)` — their viewpoint
                                //     timeline came into existence. A zero-progress move (never registered
                                //     in `moving`, so never a source of concurrent re-clips) and a GM mover's
                                //     own move (`mover_vision: None`) cannot have produced one — skipping
                                //     them avoids driving the re-emit loop at request rate off a move that
                                //     could never populate a timeline.
                                //   - TORCH: any mover's `mover_light: Some(_)` — a carried light entered
                                //     the field, and a bystander's in-flight walk through its glow is
                                //     visible per instant only once re-clipped with that light composed in.
                                // Neither applies to a plain GM (no see-as): a GM's stream is never clipped,
                                // so a re-emit would only repeat full frames.
                                if !failed {
                                    if let ServerMsg::MoveStream(MoveStreamReply {
                                        mover,
                                        scene,
                                        mover_vision,
                                        mover_light,
                                        ..
                                    }) = inner.as_ref()
                                    {
                                        let clip_target = see_as.map(|t| t.user_id).unwrap_or(ctx.user_id);
                                        let clipped_recipient = ctx.world_role != crate::data::document::WorldRole::Gm || see_as.is_some();
                                        let own_move = mover_vision.is_some() && *mover == clip_target;
                                        if clipped_recipient && (own_move || mover_light.is_some()) {
                                            let now = crate::ws::time::now_millis();
                                            for other in room.concurrent_streams(*scene, clip_target, now).await {
                                                if let Some(out) =
                                                    clip_move_stream(other.as_ref(), &ctx, see_as, &room, &world_defaults).await
                                                {
                                                    if sink.send(text(&out)).await.is_err() {
                                                        failed = true;
                                                        break;
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                                failed
                            }
                            ServerMsg::ExploredFogReset { .. } => {
                                // A GM's reset may affect OTHER users' connections; `reeval_deadline`
                                // is per-connection state, so every connection arms its OWN debounced
                                // re-eval on receipt (mirrors `AudioListenAs`'s leading-edge arm) —
                                // this makes the affected subscription's next "vision" push read
                                // `explored_fog` fresh and show the now-empty set. Forwarded
                                // unredacted (no geometry, no explored-cell contents) to every
                                // connection including the resetting GM's own, so their client sees
                                // the reset too.
                                reeval_deadline = Some(tokio::time::Instant::now());
                                send_plain(&mut sink, inner.as_ref()).await.is_err()
                            }
                            ServerMsg::ScrollingText { gm_only, .. } => {
                                // Per-connection secrecy filter, mirroring the `Evicted`
                                // per-recipient decision shape above: a `gm_only` overlay is
                                // silently dropped for a non-GM connection (not a failure — the
                                // frame simply never reaches this sink), exactly like a forced
                                // `GmOnly` `ChatNotice`'s own audience restriction. The actual
                                // admit/drop decision lives in `scrolling_text_admitted`, a pure
                                // predicate pinned by its own unit test.
                                if scrolling_text_admitted(*gm_only, ctx.world_role) {
                                    send_plain(&mut sink, inner.as_ref()).await.is_err()
                                } else {
                                    false
                                }
                            }
                            ServerMsg::PortalOffer { gm_only, owner, .. } => {
                                // Addressed delivery: only the connections
                                // `portal_offer_admitted` names ever see the frame; the rest
                                // drop it silently.
                                if portal_offer_admitted(*gm_only, *owner, ctx.user_id, ctx.world_role) {
                                    send_plain(&mut sink, inner.as_ref()).await.is_err()
                                } else {
                                    false
                                }
                            }
                            ServerMsg::AudioError { .. } => {
                                // A broadcast `AudioError` is the server's own notice (background
                                // sounds that did not fit under the cap); only a GM connection
                                // receives it. A refused transport op never takes this path: it is
                                // sent to its own connection as an `Egress::Frame`.
                                if ctx.world_role == crate::data::document::WorldRole::Gm {
                                    send_plain(&mut sink, inner.as_ref()).await.is_err()
                                } else {
                                    false
                                }
                            }
                            ServerMsg::Evicted { user, .. } => {
                                // Targeted eviction. Delivery of the frame is
                                // best-effort; the Close and the `break` are the
                                // point — the ingress loop tears the connection
                                // down when this egress task exits.
                                if user.is_none() || *user == Some(ctx.user_id) {
                                    let _ = sink.send(text(inner.as_ref())).await;
                                    let _ = send_close(&mut sink).await;
                                    true
                                } else {
                                    false
                                }
                            }
                            ServerMsg::Presence { user, online } => {
                                if *online {
                                    told_online.insert(*user);
                                } else {
                                    told_online.remove(user);
                                }
                                send_plain(&mut sink, inner.as_ref()).await.is_err()
                            }
                            other => send_plain(&mut sink, other).await.is_err(),
                        };
                        if should_break {
                            break;
                        }
                    }
                }
                Err(RecvError::Lagged(n)) => {
                    room.stats.lagged_drops.fetch_add(n, Ordering::Relaxed);
                    tracing::warn!(world = %world_id, dropped = n, "broadcast lagged");
                    match replay(&mut sink, &room, repo.as_ref(), &ctx, &world_defaults, next_expected).await {
                        Ok(to_seq) => next_expected = to_seq + 1,
                        Err(_) => break,
                    }
                    // The replay covers sequenced events only, so a dropped `Presence` frame is
                    // made up for here. Frames still in the ring arrive after this in order and
                    // end on the room's latest state.
                    let online: std::collections::HashSet<Uuid> =
                        room.presence_online().into_iter().collect();
                    let mut dead = false;
                    for user in told_online.symmetric_difference(&online) {
                        let frame = ServerMsg::Presence {
                            user: *user,
                            online: online.contains(user),
                        };
                        if send_plain(&mut sink, &frame).await.is_err() {
                            dead = true;
                            break;
                        }
                    }
                    if dead {
                        break;
                    }
                    told_online = online;
                }
                Err(RecvError::Closed) => break,
            },
            // Coalesced live-search re-evaluation: fires ~one debounce window
            // after the first Event of a burst. Re-runs each subscription with
            // this actor's ctx and pushes only when the result changed (no-op
            // suppression). Cost is bounded — at most MAX_SUBSCRIPTIONS searches,
            // each capped by the search scan budget, at most once per window —
            // but it runs inline on the egress task. TODO: offload re-eval reads
            // off the egress path (a read pool / spawned task) if busy worlds
            // show broadcast lag from this coupling.
            _ = tokio::time::sleep_until(reeval_deadline.unwrap_or_else(tokio::time::Instant::now)),
                if reeval_deadline.is_some() =>
            {
                reeval_deadline = None;
                let mut dead: Vec<Uuid> = Vec::new();
                for (id, sub) in subs.iter_mut() {
                    match repo
                        .search(&ctx, world_id, &sub.query, sub.limit, &sub.doc_types)
                        .await
                    {
                        Ok(hits) => {
                            let fp = search_fingerprint(&hits);
                            if fp != sub.fingerprint {
                                sub.fingerprint = fp;
                                let f = ServerMsg::SearchUpdate { request_id: *id, hits };
                                // `return` (not `break`): a bare break would only
                                // exit this inner for-loop, leaving the egress
                                // loop running on a dead sink. Other arms `break`
                                // the egress loop directly; here the send is
                                // nested, so end the task outright.
                                if sink.send(text(&f)).await.is_err() { return; }
                            }
                        }
                        Err(e) => {
                            tracing::debug!(world = %world_id, subscription = %id, error = %e, "live re-eval failed");
                            let f = ServerMsg::SearchError { request_id: *id, message: "search failed".into() };
                            let _ = sink.send(text(&f)).await;
                            dead.push(*id);
                        }
                    }
                }
                for id in dead {
                    subs.remove(&id);
                }
                // Re-evaluate derived scene subscriptions against the current ECS, each with its
                // own effective view ctx (own, or a GM see-as target); push only when a channel's
                // payload changed. The read borrow is dropped before awaiting the sink.
                let (seq, snapshot, grid, grid_shapes, fog_pooling) = {
                    let ecs = room.scene().read().await;
                    let mut out = Vec::new();
                    for (id, s) in scene_subs.iter() {
                        out.push((
                            *id,
                            s.channel.clone(),
                            s.view_ctx,
                            s.level.clone(),
                            crate::scene::compute_derived(&s.channel, &ecs, &s.view_ctx, &world_defaults, listen_as),
                        ));
                    }
                    (ecs.committed_seq(), out, ecs.scene_grid_sizes(), ecs.scene_grid_shapes(), ecs.scene_fog_pooling())
                };
                for (id, channel, view_ctx, level, payload) in snapshot {
                    if let Some(mut p) = payload {
                        if channel == "vision" {
                            // See-as (view_ctx != own) is read-only: emit the target's explored, never persist.
                            let accumulate = view_ctx.user_id == ctx.user_id;
                            enrich_vision_explored(&mut p, ExploredCtx { grid: &grid, grid_shapes: &grid_shapes, fog_pooling: &fog_pooling, repo: repo.as_ref(), world: world_id, user: view_ctx.user_id }, &level, accumulate).await;
                        }
                        if let Some(sub) = scene_subs.get_mut(&id) {
                            if sub.fingerprint.as_ref() != Some(&p) {
                                sub.fingerprint = Some(p.clone());
                                let f = ServerMsg::SceneDerived {
                                    request_id: id,
                                    channel,
                                    computed_at_seq: seq,
                                    payload: p,
                                };
                                if sink.send(text(&f)).await.is_err() {
                                    return;
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/// Replay `[from_seq, to_seq]` to the sink as ResyncBegin .. Event* .. ResyncEnd,
/// where `to_seq` is the last seq actually sent (a point-in-time snapshot taken by
/// `resync_range`). Returns `to_seq` so the caller advances its watermark to
/// exactly what was delivered — NOT a fresh `current_seq` read, which can race
/// ahead of the snapshot and silently drop events published during this replay's
/// I/O. `ResyncEnd.current_seq` reports the same `to_seq` so the client's
/// watermark matches; events after `to_seq` arrive via normal live delivery. Callers that
/// need `from_seq` clamped against a resync floor (the `Egress::Resync` handler) must do
/// so BEFORE calling this — the `Lagged`-driven auto-resync call site deliberately clamps
/// nothing, since it replays from this connection's own live-tracked watermark, not an
/// untrusted client-supplied `from_seq`.
async fn replay<S>(
    sink: &mut S,
    room: &Room,
    repo: &dyn Repository,
    ctx: &PermissionContext,
    world_defaults: &WorldCapDefaults,
    from_seq: i64,
) -> Result<i64, ()>
where
    S: Sink<Message> + Unpin,
{
    let frames = room.resync_range(repo, from_seq).await.map_err(|_| ())?;
    let to_seq = frames
        .last()
        .and_then(|m| m.event_seq())
        .unwrap_or(from_seq - 1);
    tracing::debug!(from_seq, to_seq, "resync served");
    sink.send(text(&ServerMsg::ResyncBegin { from_seq }))
        .await
        .map_err(|_| ())?;
    // Replayed events are redacted per recipient, identically to live delivery.
    for f in &frames {
        send_room_event(sink, repo, room, ctx, world_defaults, f).await?;
    }
    sink.send(text(&ServerMsg::ResyncEnd {
        current_seq: to_seq,
    }))
    .await
    .map_err(|_| ())?;
    Ok(to_seq)
}

/// Bring `room`'s world-config singleton set current under
/// `WriteOrigin::ConfigSeed`: creates whatever `missing_config_ops` finds
/// absent and refreshes a drifted `system-defaults` body from the enabled
/// system package. Attributed to the world's first GM (`seed_author`); a
/// world with no GM is a no-op Ok. A `Conflict` from a lost seed race (a
/// concurrent join seeded first) is swallowed — the winner's docs are live
/// and this pass has nothing left to do; any other error propagates for the
/// caller to log (a join must never fail on a reseed).
pub(crate) async fn reseed_world_config(
    room: &Room,
    repo: &SqliteRepository,
    modules_dir: &std::path::Path,
) -> Result<(), crate::data::DataError> {
    let world_id = room.world_id;
    let Some(ctx) = crate::data::world_seed::seed_author(repo, world_id).await else {
        return Ok(());
    };
    let sd = crate::data::world_seed::enabled_system_defaults(repo, world_id, modules_dir).await;
    let types: Vec<&str> = crate::data::world_seed::CONFIG_SINGLETON_DOC_TYPES.to_vec();
    let existing = repo.query_documents_by_types(world_id, &types).await?;
    let ops =
        crate::data::world_seed::missing_config_ops(&existing, world_id, sd.as_ref(), now_millis());
    if ops.is_empty() {
        return Ok(());
    }
    match room
        .publish(repo, &ctx, ops, now_millis(), WriteOrigin::ConfigSeed)
        .await
    {
        Ok(_) => Ok(()),
        Err(crate::data::DataError::Conflict(_)) => Ok(()),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests;

mod client_frame;
mod merge_intents;
