use super::*;
use crate::ws::handlers::query::{handle_pathfind, path_error, PathfindRequest};
use crate::ws::handlers::relay::handle_reset_explored_fog;
use crate::ws::handlers::scene::portal_error_frame;
use crate::ws::protocol::PathErrorReason;
use crate::ws::protocol::{MoveStreamReply, PathResultReply};
use handler_frames::{
    handle_combat_intent, handle_move_request, handle_place_effect, handle_toggle_door,
};
use serde_json::json;
use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll};
use tokio::sync::Semaphore;

// Dual-write fixture helpers (`ws_engine`/`token_engine`) live in `ws::test_support`,
// shared with `ws::room`'s test module.
use crate::ws::test_support::{token_engine, ws_engine};

mod client_frame;
mod combat_intents;
mod door_toggle;
mod eviction_bound;
mod handler_frames;
mod ingress_eviction;
mod join_refusal;
mod mover_light;
mod place_effect;
mod portal_choice;
mod refusal_drain;
mod reset_explored_fog;
mod ruler;
mod senses;
mod shared_fog;
mod shutdown_bound;
mod tab_close;
mod wall_visibility;

mod merge_intents;

/// A `Sink<Message>` whose readiness is gated by a semaphore credit; accepted frames are
/// forwarded to an unbounded channel the test drains. Each send consumes one credit (the
/// permit is `forget`-ten), so the test controls exactly how many frames the egress may
/// emit, and thus when it stalls.
struct GatedSink {
    /// Forwards each accepted frame to the test's draining channel.
    out: mpsc::UnboundedSender<Message>,
    /// One permit is required per accepted frame.
    credits: Arc<Semaphore>,
    /// The in-flight `acquire` future `poll_ready` is currently driving, if any.
    acquiring: Option<Pin<Box<dyn Future<Output = ()> + Send>>>,
}
impl Sink<Message> for GatedSink {
    type Error = ();
    fn poll_ready(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<(), ()>> {
        let this = self.as_mut().get_mut();
        if this.acquiring.is_none() {
            let sem = this.credits.clone();
            // The semaphore never closes in-test, so the acquire cannot fail.
            this.acquiring = Some(Box::pin(async move {
                sem.acquire_owned().await.unwrap().forget()
            }));
        }
        match this.acquiring.as_mut().unwrap().as_mut().poll(cx) {
            Poll::Ready(()) => {
                this.acquiring = None;
                Poll::Ready(Ok(()))
            }
            Poll::Pending => Poll::Pending,
        }
    }
    fn start_send(self: Pin<&mut Self>, item: Message) -> Result<(), ()> {
        let _ = self.get_mut().out.send(item);
        Ok(())
    }
    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), ()>> {
        Poll::Ready(Ok(()))
    }
    fn poll_close(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), ()>> {
        Poll::Ready(Ok(()))
    }
}

/// A graceful-shutdown receiver that never fires — the sender is leaked into the returned
/// receiver's channel by being dropped only after the process exits (it lives for the whole
/// test binary), so an `EgressConnState` built with this never sees its `shutdown` arm
/// resolve. Every existing `egress_loop` test that isn't specifically exercising shutdown uses
/// this, so adding the field doesn't change any of their behavior.
fn never_shuts_down() -> tokio::sync::watch::Receiver<bool> {
    let (tx, rx) = tokio::sync::watch::channel(false);
    // Leaked deliberately: keeps the channel open for the receiver's lifetime without
    // threading an extra `_tx` binding through every call site.
    std::mem::forget(tx);
    rx
}

/// A fresh `EgressConnState.last_activity` timestamp, stamped "now" -- the same seeding
/// `handle_socket` does at connect time, so a test-constructed `egress_loop` never reads as
/// already-silent before its ping timer has had a chance to run.
fn fresh_last_activity() -> Arc<std::sync::Mutex<std::time::Instant>> {
    Arc::new(std::sync::Mutex::new(std::time::Instant::now()))
}

/// Extracts the text payload of a `Message::Text`, or `""` for any other variant.
fn msg_text(m: &Message) -> &str {
    match m {
        Message::Text(t) => t.as_str(),
        _ => "",
    }
}

/// Deterministic broadcast-`Lagged` → resync guard, driven directly against the
/// generic `egress_loop` with a credit-gated in-process sink — no real socket, so
/// it does not depend on any OS's TCP buffer sizing (a socket-backpressure approach
/// is non-portable: `SO_SNDBUF`/`SO_RCVBUF` are advisory and each OS
/// clamps/autotunes them differently). The sink starts with exactly one credit
/// (consumed by `Welcome`); with zero credits the egress drains at most one
/// broadcast event before parking on the gated send, so publishing
/// `30 >> capacity(8)` events overflows the broadcast ring deterministically.
/// Granting credits unblocks the egress, which then observes `Lagged`, replays
/// from the ring/log, and converges to the authoritative tail with no gaps/dups.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn timed_egress_lag_triggers_resync_and_converges() {
    use crate::data::command::Operation;
    use crate::data::document::WorldRole;

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let author = repo
        .create_user("a", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", author, 0).await.unwrap();
    let ctx = PermissionContext {
        user_id: author,
        world_role: WorldRole::Gm,
    };

    // Ring capacity 8: fewer than the 30 events published while the egress is gated.
    let reg = crate::ws::room::RoomRegistry::with_capacity(8);
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let (rx, current_seq) = room.subscribe();

    let credits = Arc::new(Semaphore::new(1)); // one credit: the `Welcome` send
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Message>();
    // Held open so the egress never sees its ingress channel close mid-test.
    let (etx, erx) = mpsc::channel::<Egress>(8);
    let sink = GatedSink {
        out: out_tx,
        credits: credits.clone(),
        acquiring: None,
    };
    let egress = tokio::spawn(egress_loop(
        sink,
        rx,
        erx,
        EgressConnState {
            joined_epoch: 0,
            room: room.clone(),
            repo: repo.clone(),
            ctx,
            current_seq,
            modules_dir: std::path::PathBuf::from(
                "nonexistent-test-modules-dir-for-egress-lag-test",
            ),
            module_scan_cache: Arc::new(crate::modules::ModuleScanCache::new()),
            keeps_deleted_files: true,
            shutdown: never_shuts_down(),
            last_activity: fresh_last_activity(),
        },
    ));

    // Drain the `Welcome` (consumes the sole credit); the egress now has zero
    // credits, so it can pull at most one broadcast event before parking.
    let welcome = tokio::time::timeout(std::time::Duration::from_secs(5), out_rx.recv())
        .await
        .expect("egress did not emit Welcome")
        .expect("egress sink closed before Welcome");
    let wv: serde_json::Value = serde_json::from_str(msg_text(&welcome)).unwrap();
    assert_eq!(wv["type"], "welcome");

    // Publish 30 world docs. With the egress gated, far more than capacity(8)
    // accumulate unread in the broadcast ring and overflow it.
    for n in 0..30u128 {
        let mut doc = crate::data::document::tests::world_scoped_doc(
            world.id,
            crate::test_ids::test_uuid(1000 + n),
            "actor",
        );
        doc.owner = Some(author);
        room.publish(
            repo.as_ref(),
            &ctx,
            vec![Operation::Create { doc }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    }

    // Release the gate; the egress completes its pending send, then observes
    // `Lagged` on the next `recv` and resyncs from the ring/log.
    credits.add_permits(10_000);

    // Convergence: collected Event seqs reach the authoritative tail (30).
    let mut seqs = vec![];
    while seqs.last().copied() != Some(30) {
        let m = tokio::time::timeout(std::time::Duration::from_secs(5), out_rx.recv())
            .await
            .expect("egress stalled before converging")
            .expect("egress sink closed before converging");
        let v: serde_json::Value = serde_json::from_str(msg_text(&m)).unwrap();
        if v["type"] == "event" {
            seqs.push(v["command"]["seq"].as_i64().unwrap());
        }
    }

    // The lag path fired deterministically (the regression guard a larger ring
    // could not provide).
    assert!(
        room.stats.lagged_drops.load(Ordering::Relaxed) > 0,
        "the lag-driven resync path must fire deterministically"
    );
    assert_eq!(*seqs.last().unwrap(), 30);
    let mut sorted = seqs.clone();
    sorted.sort();
    sorted.dedup();
    assert_eq!(seqs, sorted, "no duplicates or reordering after resync");

    drop(etx);
    let _ = egress.await;
}

/// A `Presence` frame lost to a broadcast lag is made up for: presence carries no sequence number,
/// so the event replay cannot restore it, and without the catch-up the member who left would read
/// online until this client reconnects.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn timed_egress_lag_resends_the_presence_changes_it_dropped() {
    use crate::data::command::Operation;
    use crate::data::document::WorldRole;

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let author = repo
        .create_user("a", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", author, 0).await.unwrap();
    let ctx = PermissionContext {
        user_id: author,
        world_role: WorldRole::Gm,
    };
    let reg = crate::ws::room::RoomRegistry::with_capacity(8);
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let leaver = crate::test_ids::test_uuid(1);
    let joiner = crate::test_ids::test_uuid(2);
    room.presence_connect(author);
    room.presence_connect(leaver);
    let (rx, current_seq) = room.subscribe();

    let credits = Arc::new(Semaphore::new(1)); // one credit: the `Welcome` send
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Message>();
    let (etx, erx) = mpsc::channel::<Egress>(8);
    let egress = tokio::spawn(egress_loop(
        GatedSink {
            out: out_tx,
            credits: credits.clone(),
            acquiring: None,
        },
        rx,
        erx,
        EgressConnState {
            joined_epoch: 0,
            room: room.clone(),
            repo: repo.clone(),
            ctx,
            current_seq,
            modules_dir: std::path::PathBuf::from("nonexistent-test-modules-dir-for-presence-lag"),
            module_scan_cache: Arc::new(crate::modules::ModuleScanCache::new()),
            keeps_deleted_files: true,
            shutdown: never_shuts_down(),
            last_activity: fresh_last_activity(),
        },
    ));
    let welcome = tokio::time::timeout(std::time::Duration::from_secs(5), out_rx.recv())
        .await
        .expect("egress did not emit Welcome")
        .expect("egress sink closed before Welcome");
    let wv: serde_json::Value = serde_json::from_str(msg_text(&welcome)).unwrap();
    assert_eq!(wv["online_users"].as_array().unwrap().len(), 2);

    // The presence changes go out behind one event, which is the frame the gated egress parks on,
    // and ahead of enough events to push both out of the ring.
    for n in 0..30u128 {
        if n == 1 {
            assert!(room.presence_disconnect(leaver));
            assert!(room.presence_connect(joiner));
            room.touch_agent(joiner, joiner, 0);
            for (user, online) in [(leaver, false), (joiner, true)] {
                room.broadcast_aux(ServerMsg::Presence { user, online });
            }
        }
        let mut doc = crate::data::document::tests::world_scoped_doc(
            world.id,
            crate::test_ids::test_uuid(1000 + n),
            "actor",
        );
        doc.owner = Some(author);
        room.publish(
            repo.as_ref(),
            &ctx,
            vec![Operation::Create { doc }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    }
    credits.add_permits(10_000);

    let mut presence = std::collections::HashMap::new();
    let mut agent = false;
    while presence.len() < 2 || !agent {
        let m = tokio::time::timeout(std::time::Duration::from_secs(5), out_rx.recv())
            .await
            .expect("the dropped presence changes were never resent")
            .expect("egress sink closed before the presence catch-up");
        let v: serde_json::Value = serde_json::from_str(msg_text(&m)).unwrap();
        agent |= v["type"] == "agent_presence" && v["connected"] == true;
        if v["type"] == "presence" {
            presence.insert(
                v["user"].as_str().unwrap().to_string(),
                v["online"].as_bool().unwrap(),
            );
        }
    }
    assert!(room.stats.lagged_drops.load(Ordering::Relaxed) > 0);
    assert!(!presence[&leaver.to_string()]);
    assert!(presence[&joiner.to_string()]);
    assert!(
        !presence.contains_key(&author.to_string()),
        "a member whose presence did not change is not announced again"
    );

    drop(etx);
    let _ = egress.await;
}

/// `WsState::trigger_shutdown`'s signal reaches a live `egress_loop`: it sends a Close frame
/// and its spawned task completes, mirroring `main`'s `axum::serve(..).with_graceful_shutdown`
/// wiring — the shutdown future there only resolves once every such task has exited.
#[tokio::test]
async fn timed_egress_loop_exits_on_shutdown_signal() {
    use crate::data::document::WorldRole;

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let author = repo
        .create_user("a", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", author, 0).await.unwrap();
    let ctx = PermissionContext {
        user_id: author,
        world_role: WorldRole::Gm,
    };
    let reg = crate::ws::room::RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let (rx, current_seq) = room.subscribe();

    let credits = Arc::new(Semaphore::new(64));
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Message>();
    let (_etx, erx) = mpsc::channel::<Egress>(8);
    let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
    let egress = tokio::spawn(egress_loop(
        GatedSink {
            out: out_tx,
            credits,
            acquiring: None,
        },
        rx,
        erx,
        EgressConnState {
            joined_epoch: 0,
            room: room.clone(),
            repo: repo.clone(),
            ctx,
            current_seq,
            modules_dir: std::path::PathBuf::from("nonexistent-modules-dir-for-shutdown-test"),
            module_scan_cache: Arc::new(crate::modules::ModuleScanCache::new()),
            keeps_deleted_files: true,
            shutdown: shutdown_rx,
            last_activity: fresh_last_activity(),
        },
    ));

    let welcome = tokio::time::timeout(std::time::Duration::from_secs(5), out_rx.recv())
        .await
        .expect("egress did not emit Welcome")
        .expect("egress sink closed before Welcome");
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(msg_text(&welcome)).unwrap()["type"],
        "welcome"
    );

    // Not yet shut down: the task must still be running.
    assert!(!egress.is_finished());

    shutdown_tx.send(true).unwrap();

    // The task completes...
    tokio::time::timeout(std::time::Duration::from_secs(5), egress)
        .await
        .expect("egress task did not exit after shutdown signal")
        .unwrap();

    // ...having sent a Close frame as its last outgoing message.
    let mut saw_close = false;
    while let Ok(m) = out_rx.try_recv() {
        if matches!(m, Message::Close(_)) {
            saw_close = true;
        }
    }
    assert!(saw_close, "egress must send a Close frame before exiting");
}

/// Everything `heartbeat_test_harness` builds, held together so the caller can keep it all
/// alive for its test's whole duration. `_etx` is the ingress-side sender `egress_loop`'s
/// `cmd = erx.recv()` arm reads: dropping it (as a local variable inside the harness function
/// would, once the function returns) makes that arm observe `None` and `break` on the very
/// next poll — an ordinary ingress-gone shutdown, not a heartbeat-related close, but
/// indistinguishable from one to a caller that isn't holding `_etx` open. `_room_registry` and
/// `room` are handed back for the same reason: the registry and room outlive the harness
/// function so the room a test broadcasts into is the one `egress_loop` subscribed to. The
/// repository needs no such field — `egress_loop` owns its own `Arc` clone of it.
struct HeartbeatHarness {
    /// The spawned `egress_loop` task.
    egress: tokio::task::JoinHandle<()>,
    /// The frames `egress_loop` has sent, in order.
    out_rx: mpsc::UnboundedReceiver<Message>,
    /// The shared liveness timestamp a test manipulates to simulate elapsed real silence.
    last_activity: Arc<std::sync::Mutex<std::time::Instant>>,
    /// Kept alive only (never read): see the struct doc's `_etx` paragraph.
    _etx: mpsc::Sender<Egress>,
    /// Kept alive only (never read): a strong reference the test must not let drop.
    _room_registry: crate::ws::room::RoomRegistry,
    /// The world's room — exposed (not `_`-prefixed) so a test can broadcast into it.
    room: Arc<crate::ws::room::Room>,
}

/// Builds a fresh room + egress task, past its Welcome frame and inside its `select!` loop (see
/// `heartbeat_test_harness_with_credits`), for the heartbeat tests below.
/// `std::time::Instant` — what `HeartbeatHarness.last_activity` stores — is NOT affected by
/// `tokio::time::pause()`/`advance()` (those only drive tokio's own virtual clock), so a test
/// manipulates it directly (by writing an already-elapsed `Instant`) to simulate silence rather
/// than relying on virtual-time advancement alone.
async fn heartbeat_test_harness() -> HeartbeatHarness {
    // Ample rather than tight: unlike `timed_egress_lag_triggers_resync_and_converges` (which
    // deliberately starts near-zero to force a `Lagged` overflow), these two tests need the
    // sink to never itself become the bottleneck -- a tight credit budget would stall the
    // egress task mid-send waiting on a permit nothing ever grants, masking the heartbeat
    // behavior under test with an unrelated backpressure stall. The continuously-broadcasting
    // test below needs the OPPOSITE (a deliberately starved sink), so it builds its own harness
    // via `heartbeat_test_harness_with_credits` instead of sharing this one.
    heartbeat_test_harness_with_credits(100_000).await.0
}

/// As `heartbeat_test_harness`, but with a caller-chosen sink credit count, returning the
/// `Semaphore` handle so the caller can `add_permits` later. `credits` is the count left AFTER
/// the handshake: the harness grants its own two handshake credits (Welcome, then the
/// loop-ready probe below) on top. A count of 0 stalls the egress task's very next send on
/// `poll_ready`, so it cannot drain anything further from the room's broadcast channel however
/// the scheduler interleaves the caller against the spawned task.
///
/// INVARIANT: on return, `egress_loop` has entered its `select!` loop, so its `ping_timer`
/// exists and its deadline counts from BEFORE any caller-side `tokio::time::pause`/`advance`.
/// Welcome alone does not prove this — `egress_loop` creates `ping_timer` after sending
/// Welcome, and a caller that never yields before advancing the paused clock would otherwise
/// have the timer created at the ALREADY-ADVANCED instant, a full `PING_INTERVAL` late. The
/// probe is an `Egress::TimePong` round trip: only the loop's `erx` arm answers it.
async fn heartbeat_test_harness_with_credits(credits: usize) -> (HeartbeatHarness, Arc<Semaphore>) {
    use crate::data::document::WorldRole;

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let author = repo
        .create_user("a", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", author, 0).await.unwrap();
    let ctx = PermissionContext {
        user_id: author,
        world_role: WorldRole::Gm,
    };
    let reg = crate::ws::room::RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let (rx, current_seq) = room.subscribe();

    let credits = Arc::new(Semaphore::new(credits + 2));
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Message>();
    let (etx, erx) = mpsc::channel::<Egress>(8);
    let last_activity = fresh_last_activity();
    let egress_last_activity = last_activity.clone();
    let egress = tokio::spawn(egress_loop(
        GatedSink {
            out: out_tx,
            credits: credits.clone(),
            acquiring: None,
        },
        rx,
        erx,
        EgressConnState {
            joined_epoch: 0,
            room: room.clone(),
            repo: repo.clone(),
            ctx,
            current_seq,
            modules_dir: std::path::PathBuf::from("nonexistent-modules-dir-for-heartbeat-test"),
            module_scan_cache: Arc::new(crate::modules::ModuleScanCache::new()),
            keeps_deleted_files: true,
            shutdown: never_shuts_down(),
            last_activity: egress_last_activity,
        },
    ));

    let welcome = tokio::time::timeout(std::time::Duration::from_secs(5), out_rx.recv())
        .await
        .expect("egress did not emit Welcome")
        .expect("egress sink closed before Welcome");
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(msg_text(&welcome)).unwrap()["type"],
        "welcome"
    );

    etx.send(Egress::TimePong {
        client_t0: 0,
        server_t: 0,
    })
    .await
    .expect("egress command channel closed before the loop-ready probe");
    let probe = tokio::time::timeout(std::time::Duration::from_secs(5), out_rx.recv())
        .await
        .expect("egress loop did not answer the loop-ready probe")
        .expect("egress sink closed before the loop-ready probe");
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(msg_text(&probe)).unwrap()["type"],
        "time_pong"
    );

    let harness = HeartbeatHarness {
        egress,
        out_rx,
        last_activity,
        _etx: etx,
        _room_registry: reg,
        room,
    };
    (harness, credits)
}

/// The heartbeat's periodic `ServerMsg::Ping` is actually emitted on schedule, and a
/// connection that never answers (its `last_activity` never advances past what production
/// code would observe as `PING_TIMEOUT` of silence) is closed once that threshold is crossed.
///
/// Time is paused only AFTER `heartbeat_test_harness` completes, not via `start_paused =
/// true` on the attribute -- the harness opens a real sqlx connection pool
/// (`SqliteRepository::connect`), whose own internal acquire-timeout is driven by the same
/// tokio clock; pausing before that connection is established makes the paused clock
/// auto-advance straight through the pool's timeout with no real work having happened,
/// failing the acquire with `PoolTimedOut`. Pausing after setup avoids the collision while
/// still making the heartbeat ticks themselves instant.
#[tokio::test]
async fn heartbeat_pings_are_emitted_and_a_never_answering_connection_is_closed_after_timeout() {
    // Bound as one struct, never destructured with `..` -- a `..` pattern drops every
    // unbound field (including the `_etx`/`_room`/`_repo` handles the struct's own doc
    // explains must outlive this test) the instant the `let` completes.
    let mut h = heartbeat_test_harness().await;
    tokio::time::pause();

    // First heartbeat tick: the connection is fresh (`last_activity` was just stamped by the
    // harness), so this must be a Ping, not a Close. No manual `tokio::time::advance` call --
    // under a paused clock, `timeout`'s own deadline auto-advances the clock straight to
    // whatever timer fires next once nothing else is runnable, which is exactly the pending
    // `ping_timer` tick here; a bound comfortably past `PING_INTERVAL` is "instant" in real
    // wall-clock terms regardless of its virtual size.
    let heartbeat_wait = PING_INTERVAL + std::time::Duration::from_secs(5);
    let first = tokio::time::timeout(heartbeat_wait, h.out_rx.recv())
        .await
        .expect("no frame received for the first heartbeat tick")
        .expect("egress sink closed unexpectedly");
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(msg_text(&first)).unwrap()["type"],
        "ping",
        "the first heartbeat tick on a fresh connection must send a Ping frame"
    );
    assert!(
        !h.egress.is_finished(),
        "a connection with recent activity must not be closed"
    );

    // Simulate a connection that never replies: back-date `last_activity` past
    // `PING_TIMEOUT` — exactly the condition `egress_loop`'s own timeout check reads.
    *h.last_activity.lock().unwrap() =
        std::time::Instant::now() - (PING_TIMEOUT + std::time::Duration::from_secs(1));

    tokio::time::timeout(heartbeat_wait, h.egress)
        .await
        .expect("egress task did not exit after the liveness timeout")
        .unwrap();

    let mut saw_close = false;
    while let Ok(m) = h.out_rx.try_recv() {
        if matches!(m, Message::Close(_)) {
            saw_close = true;
        }
    }
    assert!(
        saw_close,
        "a connection silent past PING_TIMEOUT must be closed"
    );
}

/// A connection that keeps answering (its `last_activity` is refreshed before each heartbeat
/// check, mirroring `handle_socket`'s ingress arm stamping it on every inbound frame,
/// including `ClientMsg::Pong`) is never closed by the liveness timeout.
///
/// Time is paused only after harness setup completes -- see the sibling test's doc comment
/// for why `start_paused = true` on the attribute collides with the harness's real sqlx pool.
#[tokio::test]
async fn heartbeat_keeps_an_answering_connection_open() {
    // See the sibling test's comment: bound as one struct, never destructured with `..`.
    let mut h = heartbeat_test_harness().await;
    tokio::time::pause();
    // See the sibling test's comment: no manual `advance` -- the paused clock auto-advances
    // to the next pending timer (the `ping_timer` tick) once this `timeout` is the only
    // thing left to drive forward.
    let heartbeat_wait = PING_INTERVAL + std::time::Duration::from_secs(5);

    for _ in 0..5 {
        let frame = tokio::time::timeout(heartbeat_wait, h.out_rx.recv())
            .await
            .expect("no frame received for a heartbeat tick")
            .expect("egress sink closed unexpectedly");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(msg_text(&frame)).unwrap()["type"],
            "ping",
            "an answering connection must keep receiving Ping heartbeats, never a Close"
        );
        // Mirrors `handle_socket`'s ingress arm: a reply (e.g. `ClientMsg::Pong`) stamps
        // `last_activity` to "now", resetting the silence clock before the next tick.
        *h.last_activity.lock().unwrap() = std::time::Instant::now();
    }

    assert!(
        !h.egress.is_finished(),
        "a connection that keeps answering must never be closed by the liveness timeout"
    );
}

/// Broadcasts one out-of-band `ServerMsg::AssetChanged` frame into `h`'s room, so a call to this
/// function is exactly one `RoomEvent::Other` becoming ready on the egress task's `rx` arm.
/// INVARIANT: an out-of-band frame reaches the sink through `send_plain` with no repository
/// query. A backlog of sequenced `RoomEvent::Event`s would instead run a per-recipient filter
/// query on the SQLite driver's own worker thread, and under a paused tokio clock a runtime
/// waiting on a thread tokio does not track counts as idle and auto-advances the clock to the
/// next timer — firing a test `timeout` (or the ping timer) whenever that worker is slow.
fn broadcast_backlog_frame(h: &HeartbeatHarness, seed: u128) {
    h.room.broadcast_aux(ServerMsg::AssetChanged {
        uuid: crate::test_ids::test_uuid(seed),
        op: crate::ws::protocol::AssetOp::Moved,
        version: 1,
    });
}

/// A room that never lets the `rx` (room-broadcast) arm go idle must not starve the ping
/// timer arm. The harness leaves the sink with zero credits, so nothing it sends afterward can
/// complete until more credits are granted — a credit COUNT of zero admits
/// no send regardless of scheduler interleaving. `BACKLOG` out-of-band frames (see
/// `broadcast_backlog_frame`) are broadcast while credits stay at zero, so every one sits ready
/// on the room's broadcast ring (well under `BROADCAST_CAPACITY` (256), so this never trips the
/// `Lagged`/resync path) before the ping deadline is made to elapse.
///
/// The ping deadline fires before any credit is granted: tokio marks an expired timer as fired
/// only when its time driver is turned, and `tokio::time::advance` ends with a `yield_now`,
/// whose deferred wake makes the current-thread scheduler turn the driver (its `park_yield`)
/// once the run queue — here, the egress task blocking on a zero-credit send — drains.
///
/// `SCAN_BUDGET` credits are then granted in one grant, strictly FEWER than `BACKLOG` — the
/// discriminating construction: with `ping_timer` listed ahead of `rx`, a `biased` select picks
/// the already-fired ping the moment the in-flight send completes, so a Ping appears within the
/// first couple of frames. With `rx` listed ahead of `ping_timer`, `rx` wins on every iteration
/// while it has ready work and a `biased` select never polls a later arm once an earlier one is
/// ready, so every one of the `SCAN_BUDGET` frames is a backlog frame and the assertion fails
/// instead of hanging.
#[tokio::test]
async fn heartbeat_still_fires_despite_a_continuously_broadcasting_room() {
    /// Broadcast while the sink holds zero credits, so every one of these sits ready on the
    /// broadcast ring before the scan below grants any credit at all.
    const BACKLOG: u128 = 40;
    /// Strictly fewer than `BACKLOG`: the reverse arm order can drain at most `SCAN_BUDGET` of
    /// the `BACKLOG` queued frames (one send per granted credit), and `BACKLOG` still has more
    /// queued behind them, so that order never reaches a Ping within this scan.
    const SCAN_BUDGET: usize = 20;

    let (mut h, credits) = heartbeat_test_harness_with_credits(0).await;

    for n in 0..BACKLOG {
        broadcast_backlog_frame(&h, 9_000 + n);
    }

    tokio::time::pause();
    tokio::time::advance(PING_INTERVAL + std::time::Duration::from_millis(1)).await;

    credits.add_permits(SCAN_BUDGET);

    let mut saw_ping = false;
    for _ in 0..SCAN_BUDGET {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(5), h.out_rx.recv())
            .await
            .expect("no frame received while scanning for a heartbeat Ping")
            .expect("egress sink closed unexpectedly");
        if serde_json::from_str::<serde_json::Value>(msg_text(&frame)).unwrap()["type"] == "ping" {
            saw_ping = true;
            break;
        }
    }
    assert!(
        saw_ping,
        "a continuously-broadcasting room must not starve Ping emission"
    );
    assert!(!h.egress.is_finished(), "must not have been closed yet");

    // Total silence from here on. `last_activity` is `std::time::Instant`-backed (monotonic real
    // time, which `tokio::time::advance` does not move), so it is back-dated directly — the same
    // technique the sibling heartbeat tests use. Enough credits are granted to send every
    // remaining backlog frame plus the Close, so the exit below depends only on the ping arm
    // reading `last_activity`, never on how many credits the scan above left unspent.
    *h.last_activity.lock().unwrap() =
        std::time::Instant::now() - (PING_TIMEOUT + std::time::Duration::from_secs(1));
    credits.add_permits(BACKLOG as usize + 1);
    tokio::time::advance(PING_INTERVAL + std::time::Duration::from_millis(1)).await;
    tokio::time::timeout(std::time::Duration::from_secs(5), &mut h.egress)
        .await
        .expect("egress task did not exit after the liveness timeout")
        .unwrap();

    let mut last = None;
    while let Ok(frame) = h.out_rx.try_recv() {
        last = Some(frame);
    }
    assert!(
        matches!(last, Some(Message::Close(_))),
        "the liveness timeout must end the connection with a Close frame, got {last:?}"
    );
}

#[tokio::test]
async fn welcome_unions_enabled_modules_requirements_with_gm_authored_ones() {
    use crate::data::document::CapabilityRequirement;

    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("actors-plus")).unwrap();
    std::fs::write(
        dir.path().join("actors-plus").join("module.json"),
        format!(
            r#"{{"id":"actors-plus","version":"1.0.0","engines":{{"shadowcat":"^{}"}},"requirements":[{{"path_prefix":"/system/plus","caps":["plus:write"]}}]}}"#,
            env!("CARGO_PKG_VERSION")
        ),
    )
    .unwrap();

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let gm = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", gm, 0).await.unwrap();
    // A GM-authored requirement, unrelated to any module.
    repo.set_world_cap_requirements(
        world.id,
        &[CapabilityRequirement {
            path_prefix: "/system/vision".into(),
            caps: ["dnd5e:gm_vision".to_string()].into_iter().collect(),
        }],
    )
    .await
    .unwrap();

    // With nothing enabled, only the GM-authored requirement is published.
    let reqs = welcome_capability_requirements(
        repo.as_ref(),
        world.id,
        dir.path(),
        &Arc::new(crate::modules::ModuleScanCache::new()),
    )
    .await;
    assert_eq!(reqs.len(), 1);
    assert_eq!(reqs[0].path_prefix, "/system/vision");

    // Enabling the module adds its requirement WITHOUT removing the GM's own.
    repo.set_world_enabled_modules(
        world.id,
        &[crate::modules::WorldModuleEntry {
            id: "actors-plus".into(),
            validators_enabled: false,
        }],
    )
    .await
    .unwrap();
    let reqs = welcome_capability_requirements(
        repo.as_ref(),
        world.id,
        dir.path(),
        &Arc::new(crate::modules::ModuleScanCache::new()),
    )
    .await;
    assert_eq!(reqs.len(), 2);
    assert!(reqs.iter().any(|r| r.path_prefix == "/system/vision"));
    assert!(reqs.iter().any(|r| r.path_prefix == "/system/plus"));

    // world_cap_requirements itself is never mutated by this — the raw GM
    // record still holds exactly its one original entry.
    assert_eq!(
        repo.world_cap_requirements(world.id).await.unwrap().len(),
        1
    );
}

#[tokio::test]
async fn reseed_world_config_seeds_missing_singletons_idempotently() {
    use crate::data::repository::Repository;
    use crate::ws::room::RoomRegistry;
    let dir = tempfile::tempdir().unwrap();
    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let gm = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", gm, 0).await.unwrap();
    let reg = RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    reseed_world_config(&room, repo.as_ref(), dir.path())
        .await
        .unwrap();
    let types: Vec<&str> = crate::data::world_seed::CONFIG_SINGLETON_DOC_TYPES.to_vec();
    let docs = repo
        .query_documents_by_types(world.id, &types)
        .await
        .unwrap();
    assert_eq!(docs.len(), types.len());
    // Second pass: still Ok, creates nothing (same ids survive).
    reseed_world_config(&room, repo.as_ref(), dir.path())
        .await
        .unwrap();
    let docs2 = repo
        .query_documents_by_types(world.id, &types)
        .await
        .unwrap();
    let ids: std::collections::BTreeSet<uuid::Uuid> = docs.iter().map(|d| d.id).collect();
    let ids2: std::collections::BTreeSet<uuid::Uuid> = docs2.iter().map(|d| d.id).collect();
    assert_eq!(ids, ids2, "second pass creates nothing");
}

#[tokio::test]
async fn reseed_world_config_without_a_gm_is_a_noop_ok() {
    use crate::data::repository::Repository;
    use crate::ws::room::RoomRegistry;
    let dir = tempfile::tempdir().unwrap();
    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    // A world with no GM member (legacy fixture shape): nothing to attribute
    // a seed to, so the pass is a no-op Ok rather than an error.
    let world = repo.create_world("W", 0).await.unwrap();
    let reg = RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    reseed_world_config(&room, repo.as_ref(), dir.path())
        .await
        .unwrap();
    let types: Vec<&str> = crate::data::world_seed::CONFIG_SINGLETON_DOC_TYPES.to_vec();
    assert!(repo
        .query_documents_by_types(world.id, &types)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn welcome_capability_requirements_unions_caps_for_the_same_path_prefix() {
    use crate::data::document::CapabilityRequirement;
    use std::collections::BTreeSet;

    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("scene-mod")).unwrap();
    std::fs::write(
        dir.path().join("scene-mod").join("module.json"),
        format!(
            r#"{{"id":"scene-mod","version":"1.0.0","engines":{{"shadowcat":"^{}"}},"requirements":[{{"path_prefix":"/scene","caps":["write"]}}]}}"#,
            env!("CARGO_PKG_VERSION")
        ),
    )
    .unwrap();

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let gm = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", gm, 0).await.unwrap();
    // A GM-authored requirement on "/scene" requiring cap "read", plus a
    // module declaring a requirement on the SAME "/scene" prefix requiring
    // "write".
    repo.set_world_cap_requirements(
        world.id,
        &[CapabilityRequirement {
            path_prefix: "/scene".into(),
            caps: ["read".to_string()].into_iter().collect(),
        }],
    )
    .await
    .unwrap();
    repo.set_world_enabled_modules(
        world.id,
        &[crate::modules::WorldModuleEntry {
            id: "scene-mod".into(),
            validators_enabled: false,
        }],
    )
    .await
    .unwrap();

    let reqs = welcome_capability_requirements(
        repo.as_ref(),
        world.id,
        dir.path(),
        &Arc::new(crate::modules::ModuleScanCache::new()),
    )
    .await;

    let scene_reqs: Vec<_> = reqs.iter().filter(|r| r.path_prefix == "/scene").collect();
    assert_eq!(
        scene_reqs.len(),
        1,
        "must not emit two entries for the same path_prefix"
    );
    assert_eq!(
        scene_reqs[0].caps,
        BTreeSet::from(["read".to_string(), "write".to_string()]),
        "caps from both sources must be unioned, not one dropped"
    );
}

/// A module that is enabled but whose on-disk manifest
/// declares an engine range the RUNNING server no longer satisfies (a version
/// downgrade, or a manifest edited after enable) must NOT publish its
/// requirements into the advisory Welcome union — mirroring the enable-time
/// `engine_compat_ok` gate in `module_routes::set_world_enabled_modules`: engine
/// compatibility is enforced both at enable time and again on every Welcome load,
/// not just once. Simulated by storing the id directly via `set_world_enabled_modules`
/// (bypassing the HTTP enable-time gate) against a manifest declaring `^99.0.0`.
#[tokio::test]
async fn welcome_excludes_requirements_from_an_enabled_but_now_incompatible_module() {
    use crate::data::document::CapabilityRequirement;

    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("stale-mod")).unwrap();
    std::fs::write(
        dir.path().join("stale-mod").join("module.json"),
        r#"{"id":"stale-mod","version":"1.0.0","engines":{"shadowcat":"^99.0.0"},"requirements":[{"path_prefix":"/system/stale","caps":["stale:write"]}]}"#,
    )
    .unwrap();

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let gm = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", gm, 0).await.unwrap();
    repo.set_world_cap_requirements(
        world.id,
        &[CapabilityRequirement {
            path_prefix: "/system/vision".into(),
            caps: ["dnd5e:gm_vision".to_string()].into_iter().collect(),
        }],
    )
    .await
    .unwrap();

    // Enabled directly at the repo layer (bypassing the HTTP enable-time
    // engine-compat gate), simulating a module that was compatible at enable
    // time but no longer is (server downgrade / manifest edit).
    repo.set_world_enabled_modules(
        world.id,
        &[crate::modules::WorldModuleEntry {
            id: "stale-mod".into(),
            validators_enabled: false,
        }],
    )
    .await
    .unwrap();

    let reqs = welcome_capability_requirements(
        repo.as_ref(),
        world.id,
        dir.path(),
        &Arc::new(crate::modules::ModuleScanCache::new()),
    )
    .await;
    assert_eq!(
        reqs.len(),
        1,
        "an incompatible enabled module must not contribute requirements"
    );
    assert_eq!(reqs[0].path_prefix, "/system/vision");
    assert!(!reqs.iter().any(|r| r.path_prefix == "/system/stale"));
}

/// Behavior-preservation test for the `spawn_blocking` wrap around
/// `scan_installed_modules` in `welcome_capability_requirements`: proves the
/// Welcome path still resolves an enabled module's declared requirements
/// correctly when the scan runs off the async worker thread. Not a
/// red/green blocking-detection test (blocking-vs-non-blocking isn't
/// directly unit-testable) — mirrors
/// `welcome_unions_enabled_modules_requirements_with_gm_authored_ones`'s
/// setup, verifying the `spawn_blocking`-wrapped path yields results
/// identical to the direct (non-blocking) path.
#[tokio::test]
async fn welcome_capability_requirements_still_resolves_module_requirements_via_spawn_blocking() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("blocking-mod")).unwrap();
    std::fs::write(
        dir.path().join("blocking-mod").join("module.json"),
        format!(
            r#"{{"id":"blocking-mod","version":"1.0.0","engines":{{"shadowcat":"^{}"}},"requirements":[{{"path_prefix":"/system/blocking","caps":["blocking:write"]}}]}}"#,
            env!("CARGO_PKG_VERSION")
        ),
    )
    .unwrap();

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let gm = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", gm, 0).await.unwrap();
    repo.set_world_enabled_modules(
        world.id,
        &[crate::modules::WorldModuleEntry {
            id: "blocking-mod".into(),
            validators_enabled: false,
        }],
    )
    .await
    .unwrap();

    let reqs = welcome_capability_requirements(
        repo.as_ref(),
        world.id,
        dir.path(),
        &Arc::new(crate::modules::ModuleScanCache::new()),
    )
    .await;
    assert!(
        reqs.iter().any(|r| r.path_prefix == "/system/blocking"),
        "module-declared requirements must still resolve correctly when scan runs via spawn_blocking"
    );
}

/// Wiring regression: `welcome_capability_requirements` reuses ONE shared
/// `ModuleScanCache` across two calls, with an in-place `module.json` edit
/// in between (same shape as
/// `modules::tests::module_scan_cache_detects_an_in_place_manifest_edit`).
/// Proves the Welcome path routes through `ModuleScanCache::get_or_scan`
/// in a way that does NOT reintroduce staleness for the guarantee this
/// function's own doc comment already makes ("a module that has gone
/// incompatible since being enabled... stops contributing") — it does
/// not, by itself, prove caching happened at all (see
/// `modules::tests::module_scan_cache_detects_an_in_place_manifest_edit`
/// for that).
#[tokio::test]
async fn welcome_capability_requirements_reflects_an_in_place_manifest_edit_through_a_shared_cache()
{
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("editable-mod")).unwrap();
    std::fs::write(
        dir.path().join("editable-mod").join("module.json"),
        format!(
            r#"{{"id":"editable-mod","version":"1.0.0","engines":{{"shadowcat":"^{}"}},"requirements":[{{"path_prefix":"/system/editable","caps":["v1:write"]}}]}}"#,
            env!("CARGO_PKG_VERSION")
        ),
    )
    .unwrap();

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let gm = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", gm, 0).await.unwrap();
    repo.set_world_enabled_modules(
        world.id,
        &[crate::modules::WorldModuleEntry {
            id: "editable-mod".into(),
            validators_enabled: false,
        }],
    )
    .await
    .unwrap();

    let cache = Arc::new(crate::modules::ModuleScanCache::new());
    let reqs1 = welcome_capability_requirements(repo.as_ref(), world.id, dir.path(), &cache).await;
    assert!(reqs1.iter().any(|r| r.path_prefix == "/system/editable"));
    assert!(!reqs1
        .iter()
        .any(|r| r.caps.contains("v2:write") && r.path_prefix == "/system/editable"));

    // In-place edit: same folder, no add/remove under `dir`, so the parent
    // directory's own mtime does not change — the manifest's own mtime is
    // the only signal this edit produces.
    std::thread::sleep(std::time::Duration::from_millis(1100));
    std::fs::write(
        dir.path().join("editable-mod").join("module.json"),
        format!(
            r#"{{"id":"editable-mod","version":"1.0.0","engines":{{"shadowcat":"^{}"}},"requirements":[{{"path_prefix":"/system/editable","caps":["v2:write"]}}]}}"#,
            env!("CARGO_PKG_VERSION")
        ),
    )
    .unwrap();

    let reqs2 = welcome_capability_requirements(repo.as_ref(), world.id, dir.path(), &cache).await;
    let editable: Vec<_> = reqs2
        .iter()
        .filter(|r| r.path_prefix == "/system/editable")
        .collect();
    assert_eq!(editable.len(), 1);
    assert!(
        editable[0].caps.contains("v2:write"),
        "the second call must reflect the edited manifest, not a stale cached scan"
    );
    assert!(!editable[0].caps.contains("v1:write"));
}

/// Build the square `GridShape` companion map the production `enrich_vision_explored` captures
/// via `SceneEcs::scene_grid_shapes` — one `SquareGrid` per scene at its cell size, so a
/// square-grid test indexes explored fog byte-identically to the production path.
fn square_grid_shapes(
    grid: &std::collections::HashMap<Uuid, f64>,
) -> std::collections::HashMap<Uuid, Box<dyn crate::scene::grid_shape::GridShape + Send + Sync>> {
    grid.iter()
        .map(|(&scene, &cell)| {
            (
                scene,
                Box::new(crate::scene::grid_shape::SquareGrid {
                    cell,
                    rule: crate::scene::pathfinding::DiagonalRule::Chebyshev,
                }) as Box<dyn crate::scene::grid_shape::GridShape + Send + Sync>,
            )
        })
        .collect()
}

/// The dispatch-layer accumulation: a masked vision payload grows + persists the player's
/// explored fog and gains a scene-tagged `explored` set; a revisit re-emits without growing; a
/// GM `mode:"all"` payload is untouched (no fog → no explored).
#[tokio::test]
async fn enrich_accumulates_persists_and_emits_explored() {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let world = crate::test_ids::test_uuid(1);
    let scene = crate::test_ids::test_uuid(10);
    let user = crate::test_ids::test_uuid(20);
    let grid = std::collections::HashMap::from([(scene, 100.0)]);
    let grid_shapes = square_grid_shapes(&grid);
    let fog_pooling: std::collections::HashMap<Uuid, crate::data::engine::FogPooling> =
        std::collections::HashMap::new();

    // A masked payload whose lit set is a 3×3 cell block in `scene` (5-int cells).
    let mut payload = json!({
        "mode": "masked",
        "lit": [{ "scene": scene, "cell": 100.0, "cells": [0, 0, 0, 0, -1, 0, 1, 0, 0, -1, 0, 2, 0, 0, -1, 1, 0, 0, 0, -1, 1, 1, 0, 0, -1, 1, 2, 0, 0, -1, 2, 0, 0, 0, -1, 2, 1, 0, 0, -1, 2, 2, 0, 0, -1] }]
    });
    enrich_vision_explored(
        &mut payload,
        ExploredCtx {
            grid: &grid,
            grid_shapes: &grid_shapes,
            fog_pooling: &fog_pooling,
            repo: &repo,
            world,
            user,
        },
        "",
        true,
    )
    .await;

    // The payload gained a scene-tagged explored cell set (9 cells × 2 coords).
    let explored = payload["explored"].as_array().unwrap();
    assert_eq!(explored.len(), 1);
    assert_eq!(explored[0]["scene"], json!(scene));
    assert_eq!(explored[0]["cell"], json!(100.0));
    assert_eq!(explored[0]["cells"].as_array().unwrap().len(), 9 * 2);

    // It persisted: a fresh read returns the same 9 cells.
    let stored = crate::scene::explored::ExploredSet::from_bytes(
        &repo.get_explored(scene, "", user).await.unwrap().unwrap(),
        crate::scene::GridKind::Square,
    );
    assert_eq!(stored.len(), 9);

    // A revisit of the same area re-emits the same explored without growing the stored set.
    let mut again = json!({
        "mode": "masked",
        "lit": [{ "scene": scene, "cell": 100.0, "cells": [0, 0, 0, 0, -1, 0, 1, 0, 0, -1, 0, 2, 0, 0, -1, 1, 0, 0, 0, -1, 1, 1, 0, 0, -1, 1, 2, 0, 0, -1, 2, 0, 0, 0, -1, 2, 1, 0, 0, -1, 2, 2, 0, 0, -1] }]
    });
    enrich_vision_explored(
        &mut again,
        ExploredCtx {
            grid: &grid,
            grid_shapes: &grid_shapes,
            fog_pooling: &fog_pooling,
            repo: &repo,
            world,
            user,
        },
        "",
        true,
    )
    .await;
    assert_eq!(
        again["explored"][0]["cells"].as_array().unwrap().len(),
        9 * 2
    );
    assert_eq!(
        crate::scene::explored::ExploredSet::from_bytes(
            &repo.get_explored(scene, "", user).await.unwrap().unwrap(),
            crate::scene::GridKind::Square,
        )
        .len(),
        9,
        "revisiting adds no cells"
    );

    // A GM payload (no fog) is left untouched — no explored memory.
    let mut gm = json!({ "mode": "all" });
    enrich_vision_explored(
        &mut gm,
        ExploredCtx {
            grid: &grid,
            grid_shapes: &grid_shapes,
            fog_pooling: &fog_pooling,
            repo: &repo,
            world,
            user,
        },
        "",
        true,
    )
    .await;
    assert_eq!(gm, json!({ "mode": "all" }));
}

/// A scene absent from BOTH grid maps has no live scene document — `enrich_vision_explored`
/// must skip it (fail closed), never synthesize a fallback square grid to index against.
#[tokio::test]
async fn enrich_skips_scene_absent_from_grid_maps() {
    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let world = crate::test_ids::test_uuid(1);
    let user = crate::test_ids::test_uuid(2);
    let ghost = crate::test_ids::test_uuid(0xDEAD);
    let grid: std::collections::HashMap<Uuid, f64> = std::collections::HashMap::new();
    let shapes = square_grid_shapes(&grid);
    let fog_pooling: std::collections::HashMap<Uuid, crate::data::engine::FogPooling> =
        std::collections::HashMap::new();

    let mut payload = json!({
        "mode": "masked",
        "lit": [{ "scene": ghost, "cell": 100.0, "cells": [0, 0, 0, 0, -1] }]
    });
    enrich_vision_explored(
        &mut payload,
        ExploredCtx {
            grid: &grid,
            grid_shapes: &shapes,
            fog_pooling: &fog_pooling,
            repo: repo.as_ref(),
            world,
            user,
        },
        "",
        true,
    )
    .await;

    let explored = payload.get("explored").and_then(|e| e.as_array());
    assert!(
        explored.map(|a| a.is_empty()).unwrap_or(true),
        "no explored entry for a scene with no grid entry"
    );
}

/// A GM see-as-player view (`accumulate = false`) emits the target's stored explored but is a
/// read-only observer: it never grows the target's persisted memory from the GM's session.
#[tokio::test]
async fn enrich_see_as_player_is_read_only() {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let world = crate::test_ids::test_uuid(1);
    let scene = crate::test_ids::test_uuid(10);
    let target = crate::test_ids::test_uuid(20);
    let grid = std::collections::HashMap::from([(scene, 100.0)]);
    let grid_shapes = square_grid_shapes(&grid);
    let fog_pooling: std::collections::HashMap<Uuid, crate::data::engine::FogPooling> =
        std::collections::HashMap::new();

    // Seed the target with one explored cell (as if they'd been there).
    let mut seed = crate::scene::explored::ExploredSet::new();
    seed.mark_cells([(0, 0)]);
    repo.set_explored(
        world,
        scene,
        "",
        target,
        &seed.to_bytes(crate::scene::GridKind::Square),
    )
    .await
    .unwrap();

    // The GM views as the target over a lit 3×3 block (would mark 9 cells if it accumulated).
    // Read-only: emits the stored 1 cell, persists nothing new.
    let mut payload = json!({
        "mode": "masked",
        "lit": [{ "scene": scene, "cell": 100.0, "cells": [0, 0, 0, 0, -1, 0, 1, 0, 0, -1, 0, 2, 0, 0, -1, 1, 0, 0, 0, -1, 1, 1, 0, 0, -1, 1, 2, 0, 0, -1, 2, 0, 0, 0, -1, 2, 1, 0, 0, -1, 2, 2, 0, 0, -1] }]
    });
    enrich_vision_explored(
        &mut payload,
        ExploredCtx {
            grid: &grid,
            grid_shapes: &grid_shapes,
            fog_pooling: &fog_pooling,
            repo: &repo,
            world,
            user: target,
        },
        "",
        false,
    )
    .await;
    assert_eq!(
        payload["explored"][0]["cells"].as_array().unwrap().len(),
        2, // one stored cell × 2 coords
        "emits only the target's stored explored"
    );
    assert_eq!(
        crate::scene::explored::ExploredSet::from_bytes(
            &repo.get_explored(scene, "", target).await.unwrap().unwrap(),
            crate::scene::GridKind::Square,
        )
        .len(),
        1,
        "see-as did not grow the target's persisted memory"
    );
}

/// `handle_pathfind` replies to the requesting connection only (one-shot).
/// GM gets PathResult (no mask). Non-GM in a dark scene (movementRestriction="visible",
/// env_intensity=0, no placed lights) gets PathError "unreachable" — empty mask blocks all cells.
#[tokio::test]
async fn pathfind_handler_gm_ok_nongm_dark_unreachable() {
    use crate::auth::role::ServerRole;
    use crate::data::document::{DocRole, WorldRole};
    use crate::data::membership::PermissionContext;
    use crate::ws::room::RoomRegistry;
    use serde_json::json;

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let author = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", author, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: author,
        world_role: WorldRole::Gm,
    };

    let p = repo
        .create_user("player", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world.id, p, WorldRole::Player)
        .await
        .unwrap();
    let player = PermissionContext {
        user_id: p,
        world_role: WorldRole::Player,
    };

    let reg = RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let wdoc = crate::data::document::tests::world_scoped_doc;

    let (scene_id, token_id, ws_id) = (
        crate::test_ids::test_uuid(0xA001),
        crate::test_ids::test_uuid(0xA002),
        crate::test_ids::test_uuid(0xA003),
    );

    // World-settings: visible restriction, totally dark (env_intensity=0, no placed lights).
    // A non-GM's visible_cells mask is therefore empty; all non-GM moves are blocked.
    let mut ws = wdoc(world.id, ws_id, "world-settings");
    ws.owner = Some(author);
    ws.system = json!({
        "scene": {
            "losRestriction": false, "fog": true,
            "lightingEnabled": true, "lightMode": "environmentLight",
            "environment": { "color": "#000000", "intensity": 0.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "partialCellLeniency": false
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    });
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: ws }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Scene with a 100-unit grid.
    let mut scene = wdoc(world.id, scene_id, "scene");
    scene.owner = Some(author);
    scene.system = json!({ "grid": { "kind": "square", "size": 100 } });
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: scene }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Player-owned token at (50,50) = cell (0,0). The player sees nothing (dark scene).
    let mut token = wdoc(world.id, token_id, "token");
    token.parent_id = Some(scene_id);
    token.owner = Some(p);
    token.permissions.users.insert(p, DocRole::Owner);
    token.engine = Some(token_engine(50.0, 50.0));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: token }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let rid = crate::test_ids::test_uuid(0xF001);

    // GM: unconstrained (no mask) → PathResult for any reachable goal.
    let gm_result = handle_pathfind(
        PathfindRequest {
            request_id: rid,
            scene: scene_id,
            start: (50.0, 50.0),
            waypoints: vec![(250.0, 50.0)],
            footprint_radius: 0.1,
            token: None,
        },
        &gm_ctx,
        &room,
        repo.as_ref(),
    )
    .await;
    assert!(
        matches!(gm_result, ServerMsg::PathResult(_)),
        "GM should get PathResult; got {gm_result:?}"
    );

    // Non-GM in a dark scene: mask is empty → every cell is out-of-mask → PathError "unreachable".
    // This is the documented fail-closed behaviour: dark scene + visible restriction freezes movement.
    let player_result = handle_pathfind(
        PathfindRequest {
            request_id: rid,
            scene: scene_id,
            start: (50.0, 50.0),
            waypoints: vec![(250.0, 50.0)],
            footprint_radius: 0.1,
            token: None,
        },
        &player,
        &room,
        repo.as_ref(),
    )
    .await;
    assert!(
        matches!(player_result, ServerMsg::PathError { ref message, reason: PathErrorReason::Unreachable, .. } if message == "unreachable"),
        "non-GM in dark scene should be unreachable; got {player_result:?}"
    );
}

/// The route-preview clamp mirrors the movement gate through the SAME shared resolution
/// (`budget_gate_for_token` + `resolve_budget`): an enforced Hard turn-owner's preview
/// truncates at their budget with the wire flag set, a non-turn-owner's preview is refused
/// with the one generic wording, and a GM's preview is never clamped.
#[tokio::test]
async fn pathfind_preview_clamps_at_the_movement_budget_under_hard_enforcement() {
    use crate::auth::role::ServerRole;
    use crate::data::document::{DocRole, WorldRole};
    use crate::data::membership::PermissionContext;
    use crate::ws::room::RoomRegistry;
    use serde_json::json;

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let author = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", author, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: author,
        world_role: WorldRole::Gm,
    };
    let p = repo
        .create_user("player", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world.id, p, WorldRole::Player)
        .await
        .unwrap();
    let player = PermissionContext {
        user_id: p,
        world_role: WorldRole::Player,
    };
    let reg = RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let wdoc = crate::data::document::tests::world_scoped_doc;
    let publish = |doc: crate::data::document::Document| {
        let room = room.clone();
        let repo = repo.clone();
        let gm_ctx = crate::data::membership::PermissionContext { ..gm_ctx };
        async move {
            room.publish(
                repo.as_ref(),
                &gm_ctx,
                vec![crate::data::command::Operation::Create { doc }],
                0,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
        }
    };

    let (scene_id, token_id, combat_id, combatant_id, event_id, registry_id, ws_id) = (
        crate::test_ids::test_uuid(0xB001),
        crate::test_ids::test_uuid(0xB002),
        crate::test_ids::test_uuid(0xB003),
        crate::test_ids::test_uuid(0xB004),
        crate::test_ids::test_uuid(0xB005),
        crate::test_ids::test_uuid(0xB006),
        crate::test_ids::test_uuid(0xB007),
    );

    // Unrestricted movement: the clamp under test is the budget, not the mask.
    let mut ws = wdoc(world.id, ws_id, "world-settings");
    ws.owner = Some(author);
    ws.system = json!({
        "scene": {
            "losRestriction": false, "fog": false,
            "lightingEnabled": false, "lightMode": "environmentLight",
            "environment": { "color": "#ffffff", "intensity": 1.0 },
            "observerVision": false,
            "movementRestriction": "unrestricted",
            "partialCellLeniency": false
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    });
    // The resolvers read the ENGINE band; the system copy is display-side.
    ws.engine = Some(crate::ws::test_support::ws_engine(ws.system.clone()));
    publish(ws).await;

    let mut scene = wdoc(world.id, scene_id, "scene");
    scene.owner = Some(author);
    scene.system = json!({ "grid": { "kind": "square", "size": 100 } });
    publish(scene).await;

    let mut token = wdoc(world.id, token_id, "token");
    token.parent_id = Some(scene_id);
    token.owner = Some(p);
    token.permissions.users.insert(p, DocRole::Owner);
    token.engine = Some(token_engine(50.0, 50.0));
    publish(token).await;

    let mut registry = wdoc(world.id, registry_id, "resource-registry");
    registry.owner = Some(author);
    registry.engine = Some(json!({
        "resources": { "movement": { "name": "Movement", "order": 0,
            "binding": { "kind": "tracked", "max": 30.0,
                "recover": { "turn_start": 0, "turn_end": 0, "round_start": 0, "round_end": 0 } } } }
    }));
    publish(registry).await;

    let mut combat = wdoc(world.id, combat_id, "combat");
    combat.owner = Some(author);
    combat.engine = Some(json!({
        "scene_id": scene_id,
        "active": true,
        "round": 1,
        "turn": combatant_id,
        "turn_control": "owner_may_end",
        "order": [combatant_id, event_id],
        "movement": { "resource": "movement", "interpretation": "spaces", "enforcement": "hard" },
        "effect_cleanup": true, "rewind_restore": true, "forward_restore": false,
        "effect_lifecycle": {}
    }));
    publish(combat).await;

    let mut combatant = wdoc(world.id, combatant_id, "combatant");
    combatant.parent_id = Some(combat_id);
    combatant.owner = Some(p);
    combatant.permissions.users.insert(p, DocRole::Owner);
    combatant.engine = Some(json!({
        "kind": { "type": "actor", "token_id": token_id, "actor_id": null },
        "initiative": null, "tiebreak": 0.0,
        "resources": { "movement": { "current": 2.0 } }
    }));
    publish(combatant).await;

    let mut ev = wdoc(world.id, event_id, "combatant");
    ev.parent_id = Some(combat_id);
    ev.owner = Some(author);
    ev.engine = Some(json!({
        "kind": { "type": "event", "lifespan": null, "message": null },
        "initiative": null, "tiebreak": 0.0, "resources": {}
    }));
    publish(ev).await;

    let request = |rid: u128| PathfindRequest {
        request_id: crate::test_ids::test_uuid(rid),
        scene: scene_id,
        start: (50.0, 50.0),
        waypoints: vec![(450.0, 50.0)],
        footprint_radius: 0.1,
        token: Some(token_id),
    };

    // Probe the layers separately so a failure names its layer: the mask-free route itself
    // (no token named ⇒ no clamp), then the gate resolution the clamp consumes.
    let unclamped = handle_pathfind(
        PathfindRequest {
            token: None,
            ..request(0xF100)
        },
        &player,
        &room,
        repo.as_ref(),
    )
    .await;
    assert!(
        matches!(unclamped, ServerMsg::PathResult(_)),
        "the unclamped route itself must succeed; got {unclamped:?}"
    );
    {
        let wd = repo.world_cap_defaults(world.id).await.unwrap();
        let s = room.scene().read().await;
        let bg = crate::ws::room::budget_gate_for_token(&s, scene_id, token_id, &player, &wd)
            .expect("the gate resolves for the combatant-bound token");
        match crate::ws::room::resolve_budget(&bg, false) {
            crate::ws::room::BudgetResolution::Resolved { budget_cells, .. } => {
                assert_eq!(budget_cells, Some(2.0), "enforced Hard turn-owner ceiling");
            }
            crate::ws::room::BudgetResolution::NotYourTurn => {
                panic!("gate says NotYourTurn for the turn owner")
            }
            crate::ws::room::BudgetResolution::Unresolvable => {
                panic!("gate says Unresolvable with a Tracked Number binding")
            }
        }
    }

    // Turn owner under Hard: the preview truncates at the 2-space budget with the flag set.
    let clamped = handle_pathfind(request(0xF101), &player, &room, repo.as_ref()).await;
    match clamped {
        ServerMsg::PathResult(PathResultReply {
            ref path,
            cost,
            truncated,
            arrested,
            budget_cells,
            ..
        }) => {
            assert!(truncated, "the budget cut must be flagged");
            assert!(!arrested);
            assert!(
                (cost - 2.0).abs() < 1e-9,
                "a 4-cell course cuts at the 2-cell budget, got cost {cost}"
            );
            assert_eq!(
                budget_cells,
                Some(2.0),
                "an enforced Hard owner's preview discloses the ceiling even while truncating"
            );
            // Chebyshev ties admit several equal-cost shapes; the INVARIANT is
            // the cut distance, not the tie-broken geometry.
            let last = path.last().unwrap();
            let cheb = ((last.0 - 50.0).abs() / 100.0).max((last.1 - 50.0).abs() / 100.0);
            assert!(
                (cheb - 2.0).abs() < 1e-9,
                "the cut lands exactly two cells out, got {last:?}"
            );
        }
        other => panic!("expected a clamped PathResult, got {other:?}"),
    }

    // A GM's preview of the same route is never clamped, but the number still reaches them: a GM
    // reads every document, so `BudgetGate::enforced` is `true` for a GM too.
    let gm_result = handle_pathfind(request(0xF102), &gm_ctx, &room, repo.as_ref()).await;
    match gm_result {
        ServerMsg::PathResult(PathResultReply {
            ref path,
            truncated,
            budget_cells,
            ..
        }) => {
            assert!(!truncated, "a GM preview passes no budget");
            assert_eq!(
                budget_cells,
                Some(2.0),
                "a GM preview still discloses the number, exempt only from truncation"
            );
            assert_eq!(path.last(), Some(&(450.0, 50.0)));
        }
        other => panic!("expected an unclamped GM PathResult, got {other:?}"),
    }

    // Switch enforcement to `warn`: the owner's preview no longer truncates, but the same
    // `budget_cells` number is still disclosed — the `Warn` overage label's data source.
    let mut warn_engine: crate::data::engine::combat::CombatEngine = serde_json::from_value(
        repo.get_document(combat_id)
            .await
            .unwrap()
            .unwrap()
            .engine
            .unwrap(),
    )
    .unwrap();
    warn_engine.movement.enforcement = crate::data::engine::combat::Enforcement::Warn;
    let warn_doc = repo.get_document(combat_id).await.unwrap().unwrap();
    let change = crate::combat::ops::whole_engine_replace(
        &warn_doc,
        serde_json::to_value(&warn_engine).unwrap(),
    );
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Update {
            doc_id: combat_id,
            changes: vec![change],
        }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let warn_result = handle_pathfind(request(0xF103), &player, &room, repo.as_ref()).await;
    match warn_result {
        ServerMsg::PathResult(PathResultReply {
            truncated,
            budget_cells,
            ..
        }) => {
            assert!(!truncated, "Warn enforcement never truncates the preview");
            assert_eq!(
                budget_cells,
                Some(2.0),
                "Warn still discloses the budget number for the client's overage label"
            );
        }
        other => panic!("expected an unclamped Warn PathResult, got {other:?}"),
    }

    // Restore Hard enforcement — the remaining scenarios below exercise Hard-only behavior.
    warn_engine.movement.enforcement = crate::data::engine::combat::Enforcement::Hard;
    let hard_doc = repo.get_document(combat_id).await.unwrap().unwrap();
    let restore = crate::combat::ops::whole_engine_replace(
        &hard_doc,
        serde_json::to_value(&warn_engine).unwrap(),
    );
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Update {
            doc_id: combat_id,
            changes: vec![restore],
        }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Advance the turn to the event: the owner's preview is refused generically.
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Update {
            doc_id: combat_id,
            changes: vec![crate::data::command::FieldChange {
                remove: false,
                path: "/engine/turn".into(),
                old: json!(combatant_id),
                new: json!(event_id),
            }],
        }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let refused = handle_pathfind(request(0xF103), &player, &room, repo.as_ref()).await;
    assert!(
        matches!(refused, ServerMsg::PathError { ref message, reason: PathErrorReason::Unreachable, .. } if message == "unreachable"),
        "a non-turn-owner's Hard preview is refused with the one generic wording; got {refused:?}"
    );
}

/// `audio_listen_as_permitted` admits only the GM: `ClientMsg::AudioListenAs` is a GM-only
/// preview seam, and a non-GM sender's frame must have no effect on the audibility channel.
#[test]
fn audio_listen_as_permitted_admits_only_the_gm() {
    use crate::data::document::WorldRole;
    use crate::data::membership::PermissionContext;

    let gm = PermissionContext {
        user_id: Uuid::new_v4(),
        world_role: WorldRole::Gm,
    };
    let player = PermissionContext {
        user_id: Uuid::new_v4(),
        world_role: WorldRole::Player,
    };
    assert!(audio_listen_as_permitted(&gm));
    assert!(!audio_listen_as_permitted(&player));
}

/// `scrolling_text_admitted` is the pure predicate `egress_loop`'s `ServerMsg::ScrollingText`
/// arm calls to decide per-connection delivery: a non-`gm_only` frame reaches everyone; a
/// `gm_only` frame reaches only a GM connection. Mutation witness: inverting the predicate's
/// body to `gm_only && world_role == WorldRole::Gm` fails the first assertion below
/// (`scrolling_text_admitted(false, WorldRole::Player)` flips from admitted to refused).
#[test]
fn scrolling_text_admitted_drops_for_non_gm_gm_only_and_keeps_for_gm() {
    use crate::data::document::WorldRole;

    // Not gm_only: every role is admitted.
    assert!(scrolling_text_admitted(false, WorldRole::Player));
    assert!(scrolling_text_admitted(false, WorldRole::Gm));
    // gm_only: only a GM connection is admitted.
    assert!(!scrolling_text_admitted(true, WorldRole::Player));
    assert!(scrolling_text_admitted(true, WorldRole::Gm));
}

/// A `Pathfind` naming a scene the requester controls no token in is refused, even when that
/// scene is `unrestricted` (no visibility mask to fail closed on). Otherwise a player could
/// route-preview inside a scene they have never entered and read its `blocksMove` wall layout
/// off the returned polyline. The GM is unaffected, and the requester's own scene still routes.
#[tokio::test]
async fn pathfind_refuses_a_scene_the_requester_controls_no_token_in() {
    use crate::auth::role::ServerRole;
    use crate::data::document::{DocRole, WorldRole};
    use crate::data::membership::PermissionContext;
    use crate::ws::room::RoomRegistry;

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let author = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", author, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: author,
        world_role: WorldRole::Gm,
    };
    let p = repo
        .create_user("player", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world.id, p, WorldRole::Player)
        .await
        .unwrap();
    let player = PermissionContext {
        user_id: p,
        world_role: WorldRole::Player,
    };

    let reg = RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let wdoc = crate::data::document::tests::world_scoped_doc;
    let (scene_a, scene_b, token_id, wall_id, ws_id) = (
        crate::test_ids::test_uuid(0xB001),
        crate::test_ids::test_uuid(0xB002),
        crate::test_ids::test_uuid(0xB003),
        crate::test_ids::test_uuid(0xB004),
        crate::test_ids::test_uuid(0xB005),
    );

    // Unrestricted world-wide: no visibility mask anywhere, so nothing else fails closed.
    let mut ws = wdoc(world.id, ws_id, "world-settings");
    ws.owner = Some(author);
    ws.system = json!({
        "scene": {
            "losRestriction": false, "fog": false,
            "lightingEnabled": false, "lightMode": "environmentLight",
            "environment": { "color": "#ffffff", "intensity": 1.0 },
            "observerVision": false,
            "movementRestriction": "unrestricted",
            "partialCellLeniency": true
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    });
    ws.engine = Some(ws_engine(ws.system.clone()));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: ws }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    for id in [scene_a, scene_b] {
        let mut scene = wdoc(world.id, id, "scene");
        scene.owner = Some(author);
        scene.system = json!({ "grid": { "kind": "square", "size": 100 } });
        room.publish(
            repo.as_ref(),
            &gm_ctx,
            vec![crate::data::command::Operation::Create { doc: scene }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    }

    // The player's only token lives in A.
    let mut token = wdoc(world.id, token_id, "token");
    token.parent_id = Some(scene_a);
    token.owner = Some(p);
    token.permissions.users.insert(p, DocRole::Owner);
    token.engine = Some(token_engine(50.0, 50.0));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: token }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // B holds wall geometry the player must not be able to probe.
    let mut wall = wdoc(world.id, wall_id, "wall");
    wall.parent_id = Some(scene_b);
    wall.owner = Some(author);
    wall.engine =
        Some(json!({ "seg": { "x1": 200, "y1": -100, "x2": 200, "y2": 100 }, "blocksMove": true }));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: wall }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let rid = crate::test_ids::test_uuid(0xF002);

    let leaked = handle_pathfind(
        PathfindRequest {
            request_id: rid,
            scene: scene_b,
            start: (50.0, 50.0),
            waypoints: vec![(450.0, 50.0)],
            footprint_radius: 0.1,
            token: None,
        },
        &player,
        &room,
        repo.as_ref(),
    )
    .await;
    assert!(
        matches!(leaked, ServerMsg::PathError { reason: PathErrorReason::Unreachable, message: ref refusal_text, .. } if refusal_text == "unreachable"),
        "a player with no token in B must not route inside B; got {leaked:?}"
    );

    // The same cross-scene probe, now naming a token the requester DOES own in scene A. The
    // presence gate must still refuse for scene B: naming a token is not presence in a scene.
    let leaked_with_named_token = handle_pathfind(
        PathfindRequest {
            request_id: rid,
            scene: scene_b,
            start: (50.0, 50.0),
            waypoints: vec![(250.0, 50.0)],
            footprint_radius: 0.4,
            token: Some(token_id),
        },
        &player,
        &room,
        repo.as_ref(),
    )
    .await;
    assert!(
        matches!(leaked_with_named_token, ServerMsg::PathError { reason: PathErrorReason::Unreachable, message: ref refusal_text, .. } if refusal_text == "unreachable"),
        "naming an owned token grants no presence in another scene; got {leaked_with_named_token:?}"
    );

    // Control: the player's own scene still routes (the guard cannot break play).
    let own = handle_pathfind(
        PathfindRequest {
            request_id: rid,
            scene: scene_a,
            start: (50.0, 50.0),
            waypoints: vec![(450.0, 50.0)],
            footprint_radius: 0.1,
            token: None,
        },
        &player,
        &room,
        repo.as_ref(),
    )
    .await;
    assert!(
        matches!(own, ServerMsg::PathResult(_)),
        "the requester's own scene must still route; got {own:?}"
    );

    // The GM routes in any scene — presence is a non-GM gate only.
    let gm = handle_pathfind(
        PathfindRequest {
            request_id: rid,
            scene: scene_b,
            start: (50.0, 50.0),
            waypoints: vec![(450.0, 50.0)],
            footprint_radius: 0.1,
            token: None,
        },
        &gm_ctx,
        &room,
        repo.as_ref(),
    )
    .await;
    assert!(
        matches!(gm, ServerMsg::PathResult(_)),
        "GM routing is unaffected; got {gm:?}"
    );
}

/// `Pathfind` naming a token the requester does not effectively own is refused generically —
/// the named token is a footprint SOURCE, not a delegated presence grant, so an attacker
/// cannot read a stranger's token size (or probe gaps sized to it) by naming an id they do
/// not control. Both requesters have their OWN token in the scene, so the presence gate
/// passes for both — isolating this test to the named-token ownership check.
#[tokio::test]
async fn pathfind_naming_an_unowned_token_is_refused() {
    use crate::auth::role::ServerRole;
    use crate::data::document::{DocRole, WorldRole};
    use crate::data::membership::PermissionContext;
    use crate::ws::room::RoomRegistry;

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let author = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", author, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: author,
        world_role: WorldRole::Gm,
    };
    let pa = repo
        .create_user("player-a", None, ServerRole::User, 0)
        .await
        .unwrap();
    let pb = repo
        .create_user("player-b", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world.id, pa, WorldRole::Player)
        .await
        .unwrap();
    repo.add_member(world.id, pb, WorldRole::Player)
        .await
        .unwrap();
    let player_a = PermissionContext {
        user_id: pa,
        world_role: WorldRole::Player,
    };

    let reg = RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let wdoc = crate::data::document::tests::world_scoped_doc;
    let (scene_id, ws_id, token_a, token_b) = (
        crate::test_ids::test_uuid(0xC001),
        crate::test_ids::test_uuid(0xC002),
        crate::test_ids::test_uuid(0xC003),
        crate::test_ids::test_uuid(0xC004),
    );

    let mut ws = wdoc(world.id, ws_id, "world-settings");
    ws.owner = Some(author);
    ws.system = json!({
        "scene": {
            "losRestriction": false, "fog": false,
            "lightingEnabled": false, "lightMode": "environmentLight",
            "environment": { "color": "#ffffff", "intensity": 1.0 },
            "observerVision": false,
            "movementRestriction": "unrestricted",
            "partialCellLeniency": true
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    });
    ws.engine = Some(ws_engine(ws.system.clone()));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: ws }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let mut scene = wdoc(world.id, scene_id, "scene");
    scene.owner = Some(author);
    scene.system = json!({ "grid": { "kind": "square", "size": 100 } });
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: scene }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let mut ta = wdoc(world.id, token_a, "token");
    ta.parent_id = Some(scene_id);
    ta.owner = Some(pa);
    ta.permissions.users.insert(pa, DocRole::Owner);
    ta.engine = Some(token_engine(50.0, 50.0));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: ta }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Player B's own token — the one player A will name without owning it.
    let mut tb = wdoc(world.id, token_b, "token");
    tb.parent_id = Some(scene_id);
    tb.owner = Some(pb);
    tb.permissions.users.insert(pb, DocRole::Owner);
    tb.engine = Some(token_engine(60.0, 60.0));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: tb }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let rid = crate::test_ids::test_uuid(0xF010);
    let res = handle_pathfind(
        PathfindRequest {
            request_id: rid,
            scene: scene_id,
            start: (50.0, 50.0),
            waypoints: vec![(250.0, 50.0)],
            footprint_radius: 0.4,
            token: Some(token_b),
        },
        &player_a,
        &room,
        repo.as_ref(),
    )
    .await;
    assert!(
        matches!(res, ServerMsg::PathError { reason: PathErrorReason::Unreachable, message: ref refusal_text, .. } if refusal_text == "unreachable"),
        "an unowned token is refused generically; got {res:?}"
    );
}

/// Guards the cross-scene axis: the requester has their OWN token in the named scene (so
/// the presence gate passes), but names a token they own in a DIFFERENT scene — the footprint
/// derivation must still refuse, isolating this from the presence gate.
#[tokio::test]
async fn pathfind_naming_a_token_in_another_scene_is_refused() {
    use crate::auth::role::ServerRole;
    use crate::data::document::{DocRole, WorldRole};
    use crate::data::membership::PermissionContext;
    use crate::ws::room::RoomRegistry;

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let author = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", author, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: author,
        world_role: WorldRole::Gm,
    };
    let p = repo
        .create_user("player", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world.id, p, WorldRole::Player)
        .await
        .unwrap();
    let player = PermissionContext {
        user_id: p,
        world_role: WorldRole::Player,
    };

    let reg = RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let wdoc = crate::data::document::tests::world_scoped_doc;
    let (scene_a, scene_b, ws_id, token_in_a, token_in_b) = (
        crate::test_ids::test_uuid(0xC101),
        crate::test_ids::test_uuid(0xC102),
        crate::test_ids::test_uuid(0xC103),
        crate::test_ids::test_uuid(0xC104),
        crate::test_ids::test_uuid(0xC105),
    );

    let mut ws = wdoc(world.id, ws_id, "world-settings");
    ws.owner = Some(author);
    ws.system = json!({
        "scene": {
            "losRestriction": false, "fog": false,
            "lightingEnabled": false, "lightMode": "environmentLight",
            "environment": { "color": "#ffffff", "intensity": 1.0 },
            "observerVision": false,
            "movementRestriction": "unrestricted",
            "partialCellLeniency": true
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    });
    ws.engine = Some(ws_engine(ws.system.clone()));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: ws }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    for id in [scene_a, scene_b] {
        let mut scene = wdoc(world.id, id, "scene");
        scene.owner = Some(author);
        scene.system = json!({ "grid": { "kind": "square", "size": 100 } });
        room.publish(
            repo.as_ref(),
            &gm_ctx,
            vec![crate::data::command::Operation::Create { doc: scene }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    }

    // The token the attacker will name while requesting B — owned by the player, but
    // parented to A.
    let mut ta = wdoc(world.id, token_in_a, "token");
    ta.parent_id = Some(scene_a);
    ta.owner = Some(p);
    ta.permissions.users.insert(p, DocRole::Owner);
    ta.engine = Some(token_engine(50.0, 50.0));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: ta }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // The player's OWN token in B, so the presence gate for B passes independently of
    // the named token — isolating this test to the footprint derivation's cross-scene check.
    let mut tb = wdoc(world.id, token_in_b, "token");
    tb.parent_id = Some(scene_b);
    tb.owner = Some(p);
    tb.permissions.users.insert(p, DocRole::Owner);
    tb.engine = Some(token_engine(50.0, 50.0));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: tb }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let rid = crate::test_ids::test_uuid(0xF011);
    let res = handle_pathfind(
        PathfindRequest {
            request_id: rid,
            scene: scene_b,
            start: (50.0, 50.0),
            waypoints: vec![(250.0, 50.0)],
            footprint_radius: 0.4,
            token: Some(token_in_a),
        },
        &player,
        &room,
        repo.as_ref(),
    )
    .await;
    assert!(
        matches!(res, ServerMsg::PathError { reason: PathErrorReason::Unreachable, message: ref refusal_text, .. } if refusal_text == "unreachable"),
        "a token outside the named scene is refused; got {res:?}"
    );
}

/// Builds a scene with a 1-cell-wide corridor (walls at x=100 and x=200, cell=100) and one
/// owned, actor-linked token whose real footprint (radius 1.0 cell, `circle` shape, size
/// 2.0x2.0) is far too wide for the 100-unit corridor (which admits at most radius 0.5 cell).
/// Shared by the "ignores a lying wire footprint" (the footprint derivation refuses) and "no token
/// honors the wire value" (the footprint derivation is skipped entirely) tests below.
async fn harness_with_narrow_corridor_and_large_owned_token() -> (
    Arc<SqliteRepository>,
    Arc<crate::ws::room::Room>,
    crate::data::membership::PermissionContext,
    Uuid,
    Uuid,
) {
    use crate::auth::role::ServerRole;
    use crate::data::document::{DocRole, WorldRole};
    use crate::data::membership::PermissionContext;
    use crate::ws::room::RoomRegistry;

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let author = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", author, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: author,
        world_role: WorldRole::Gm,
    };
    let p = repo
        .create_user("player", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world.id, p, WorldRole::Player)
        .await
        .unwrap();
    let player = PermissionContext {
        user_id: p,
        world_role: WorldRole::Player,
    };

    let reg = RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let wdoc = crate::data::document::tests::world_scoped_doc;
    let (scene_id, ws_id, wall_1, wall_2, actor_id, token_id) = (
        crate::test_ids::test_uuid(0xC201),
        crate::test_ids::test_uuid(0xC202),
        crate::test_ids::test_uuid(0xC203),
        crate::test_ids::test_uuid(0xC204),
        crate::test_ids::test_uuid(0xC205),
        crate::test_ids::test_uuid(0xC206),
    );

    let mut ws = wdoc(world.id, ws_id, "world-settings");
    ws.owner = Some(author);
    ws.system = json!({
        "scene": {
            "losRestriction": false, "fog": false,
            "lightingEnabled": false, "lightMode": "environmentLight",
            "environment": { "color": "#ffffff", "intensity": 1.0 },
            "observerVision": false,
            "movementRestriction": "unrestricted",
            "partialCellLeniency": true
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    });
    ws.engine = Some(ws_engine(ws.system.clone()));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: ws }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let mut scene = wdoc(world.id, scene_id, "scene");
    scene.owner = Some(author);
    scene.system = json!({ "grid": { "kind": "square", "size": 100 } });
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: scene }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Two parallel walls one cell apart (x=100, x=200), forming a north-south corridor a
    // vertical route can traverse (at x=150) without crossing either wall directly.
    for (id, x) in [(wall_1, 100.0), (wall_2, 200.0)] {
        let mut wall = wdoc(world.id, id, "wall");
        wall.parent_id = Some(scene_id);
        wall.owner = Some(author);
        wall.engine = Some(
            json!({ "seg": { "x1": x, "y1": -400.0, "x2": x, "y2": 400.0 }, "blocksMove": true }),
        );
        room.publish(
            repo.as_ref(),
            &gm_ctx,
            vec![crate::data::command::Operation::Create { doc: wall }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    }

    // The linked actor supplies the token's REAL size: a 2.0x2.0 circle ⇒ radius 1.0 cell —
    // far wider than the 100-unit (1-cell) corridor's 0.5-cell admissible radius.
    let mut actor = wdoc(world.id, actor_id, "actor");
    actor.owner = Some(author);
    actor.engine = Some(json!({
        "displayName": "Fixture Actor",
        "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 2.0, "h": 2.0 },
        "shape": "circle",
        "conditions": [],
        "prototype": true,
    }));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: actor }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let mut token = wdoc(world.id, token_id, "token");
    token.parent_id = Some(scene_id);
    token.owner = Some(p);
    token.permissions.users.insert(p, DocRole::Owner);
    token.engine = Some(json!({
        "x": 150.0, "y": 350.0, "w": 100.0, "h": 100.0, "rotation": 0.0,
        "actor_id": actor_id.to_string(),
    }));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: token }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    (repo, room, player, scene_id, token_id)
}

/// The wire value lies (0.01, tiny) but the named token's real, derived footprint (radius 1.0
/// cell) does not fit the 1-cell corridor: the derived value must win, refusing the route.
#[tokio::test]
async fn pathfind_naming_an_owned_token_ignores_a_lying_wire_footprint() {
    let (repo, room, player, scene_id, token_id) =
        harness_with_narrow_corridor_and_large_owned_token().await;
    let rid = crate::test_ids::test_uuid(0xF012);
    let res = handle_pathfind(
        PathfindRequest {
            request_id: rid,
            scene: scene_id,
            start: (150.0, 350.0),
            waypoints: vec![(150.0, -350.0)],
            footprint_radius: 0.01,
            token: Some(token_id),
        },
        &player,
        &room,
        repo.as_ref(),
    )
    .await;
    assert!(
        matches!(res, ServerMsg::PathError { reason: PathErrorReason::Unreachable, message: ref refusal_text, .. } if refusal_text == "unreachable"),
        "the derived footprint does not fit the corridor, so no route is returned; got {res:?}"
    );
}

/// The SAME corridor and token, but no token is named: the wire's tiny 0.01 radius is honored
/// verbatim and fits, so the token-less preview routes through.
#[tokio::test]
async fn pathfind_without_a_token_uses_the_wire_footprint() {
    let (repo, room, player, scene_id, _token_id) =
        harness_with_narrow_corridor_and_large_owned_token().await;
    let rid = crate::test_ids::test_uuid(0xF013);
    let res = handle_pathfind(
        PathfindRequest {
            request_id: rid,
            scene: scene_id,
            start: (150.0, 350.0),
            waypoints: vec![(150.0, -350.0)],
            footprint_radius: 0.01,
            token: None,
        },
        &player,
        &room,
        repo.as_ref(),
    )
    .await;
    assert!(
        matches!(res, ServerMsg::PathResult(_)),
        "a token-less preview honors the wire radius; got {res:?}"
    );
}

/// `resolve_token_footprint` returns `None` for a derived radius over `MAX_FOOTPRINT_CELLS` —
/// the handler must refuse, never fall back to the wire value (which would reopen the
/// understated-footprint hole a derived footprint exists to close).
#[tokio::test]
async fn pathfind_refuses_an_oversized_derived_footprint() {
    use crate::auth::role::ServerRole;
    use crate::data::document::{DocRole, WorldRole};
    use crate::data::membership::PermissionContext;
    use crate::ws::room::RoomRegistry;

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let author = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", author, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: author,
        world_role: WorldRole::Gm,
    };
    let p = repo
        .create_user("player", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world.id, p, WorldRole::Player)
        .await
        .unwrap();
    let player = PermissionContext {
        user_id: p,
        world_role: WorldRole::Player,
    };

    let reg = RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let wdoc = crate::data::document::tests::world_scoped_doc;
    let (scene_id, ws_id, actor_id, token_id) = (
        crate::test_ids::test_uuid(0xC301),
        crate::test_ids::test_uuid(0xC302),
        crate::test_ids::test_uuid(0xC303),
        crate::test_ids::test_uuid(0xC304),
    );

    let mut ws = wdoc(world.id, ws_id, "world-settings");
    ws.owner = Some(author);
    ws.system = json!({
        "scene": {
            "losRestriction": false, "fog": false,
            "lightingEnabled": false, "lightMode": "environmentLight",
            "environment": { "color": "#ffffff", "intensity": 1.0 },
            "observerVision": false,
            "movementRestriction": "unrestricted",
            "partialCellLeniency": true
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    });
    ws.engine = Some(ws_engine(ws.system.clone()));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: ws }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let mut scene = wdoc(world.id, scene_id, "scene");
    scene.owner = Some(author);
    scene.system = json!({ "grid": { "kind": "square", "size": 100 } });
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: scene }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // w=h=1000 ⇒ ~707 cells, far over MAX_FOOTPRINT_CELLS (64.0).
    let mut actor = wdoc(world.id, actor_id, "actor");
    actor.owner = Some(author);
    actor.engine = Some(json!({
        "displayName": "Fixture Actor",
        "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1000.0, "h": 1000.0 },
        "shape": "square",
        "conditions": [],
        "prototype": true,
    }));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: actor }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let mut token = wdoc(world.id, token_id, "token");
    token.parent_id = Some(scene_id);
    token.owner = Some(p);
    token.permissions.users.insert(p, DocRole::Owner);
    token.engine = Some(json!({
        "x": 50.0, "y": 50.0, "w": 100.0, "h": 100.0, "rotation": 0.0,
        "actor_id": actor_id.to_string(),
    }));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: token }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let rid = crate::test_ids::test_uuid(0xF014);
    let res = handle_pathfind(
        PathfindRequest {
            request_id: rid,
            scene: scene_id,
            start: (50.0, 50.0),
            waypoints: vec![(250.0, 50.0)],
            footprint_radius: 0.4,
            token: Some(token_id),
        },
        &player,
        &room,
        repo.as_ref(),
    )
    .await;
    assert!(
        matches!(res, ServerMsg::PathError { reason: PathErrorReason::Unreachable, message: ref refusal_text, .. } if refusal_text == "unreachable"),
        "got {res:?}"
    );
}

/// `handle_move_request` executes a move, broadcasts `MoveStream` to the room,
/// and returns no success frame to the requester. The broadcast carries non-empty
/// samples terminating at the goal. A rejected move still yields `MoveError` to
/// the requester only.
#[tokio::test]
async fn timed_handle_move_request_broadcasts_move_stream_no_etx_on_success() {
    use crate::auth::role::ServerRole;
    use crate::data::document::{DocRole, WorldRole};
    use crate::data::membership::PermissionContext;
    use crate::ws::protocol::ServerMsg;
    use crate::ws::room::RoomRegistry;

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let author = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", author, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: author,
        world_role: WorldRole::Gm,
    };

    let p = repo
        .create_user("player", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world.id, p, WorldRole::Player)
        .await
        .unwrap();
    let player = PermissionContext {
        user_id: p,
        world_role: WorldRole::Player,
    };

    let reg = RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let wdoc = crate::data::document::tests::world_scoped_doc;

    let (scene_id, token_id, ws_id) = (
        crate::test_ids::test_uuid(0xB001),
        crate::test_ids::test_uuid(0xB002),
        crate::test_ids::test_uuid(0xB003),
    );

    // World-settings: unrestricted movement so the player token can move freely.
    let mut ws = wdoc(world.id, ws_id, "world-settings");
    ws.owner = Some(author);
    ws.system = json!({
        "scene": {
            "losRestriction": false, "fog": false,
            "lightingEnabled": false, "lightMode": "environmentLight",
            "environment": { "color": "#ffffff", "intensity": 1.0 },
            "observerVision": false,
            "movementRestriction": "unrestricted",
            "partialCellLeniency": false
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    });
    ws.engine = Some(ws_engine(ws.system.clone()));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: ws }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Scene with a 100-unit grid.
    let mut scene = wdoc(world.id, scene_id, "scene");
    scene.owner = Some(author);
    scene.system = json!({ "grid": { "kind": "square", "size": 100 } });
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: scene }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Player-owned token at (50,50). Start = cell-center (0,0); goal = (150,50) = one step right.
    let mut token = wdoc(world.id, token_id, "token");
    token.parent_id = Some(scene_id);
    token.owner = Some(p);
    token.permissions.users.insert(p, DocRole::Owner);
    token.engine = Some(token_engine(50.0, 50.0));
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![crate::data::command::Operation::Create { doc: token }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Subscribe BEFORE issuing the request so the broadcast is not missed.
    let (mut rx, _) = room.subscribe();

    let request_id = crate::test_ids::test_uuid(7);
    let expected_goal = [150.0_f64, 50.0_f64];

    // Success: handle_move_request returns None (no etx frame to the requester).
    let result = handle_move_request(
        &room,
        repo.as_ref(),
        &player,
        scene_id,
        token_id,
        vec![[50.0, 50.0], [150.0, 50.0]],
        request_id,
    )
    .await;
    assert!(
        result.is_none(),
        "success path must return None (no etx frame); got {result:?}"
    );

    // The broadcast ring must contain a MoveStream observable on a second subscriber.
    // broadcast_aux sends to existing receivers; rx was subscribed before the call.
    let bcast = tokio::time::timeout(std::time::Duration::from_secs(2), async {
        loop {
            match rx.recv().await {
                Ok(crate::ws::room::RoomEvent::Other(msg)) => {
                    if matches!(msg.as_ref(), ServerMsg::MoveStream(_)) {
                        return Some((*msg).clone());
                    }
                    // Skip other out-of-band frames.
                }
                Ok(crate::ws::room::RoomEvent::Event(_)) => {
                    // Skip: a committed Event frame (e.g. the move's position Update), not
                    // MoveStream.
                }
                Err(_) => return None,
            }
        }
    })
    .await
    .expect("timed out waiting for MoveStream broadcast")
    .expect("receiver closed before MoveStream");

    match bcast {
        ServerMsg::MoveStream(MoveStreamReply {
            request_id: rid,
            token_id: tid,
            mover,
            stop,
            samples,
            mover_vision,
            ..
        }) => {
            assert_eq!(rid, request_id, "request_id must be correlated");
            assert_eq!(tid, token_id, "token_id must match");
            assert_eq!(mover, p, "mover must be the player");
            assert_eq!(stop, expected_goal, "stop must equal the goal");
            assert!(!samples.is_empty(), "samples must be non-empty");
            assert!(
                (samples[0].t_ms - 0.0).abs() < 1e-9,
                "first sample t_ms must be 0"
            );
            assert_eq!(
                samples.last().unwrap().pos,
                expected_goal,
                "last sample pos must equal stop"
            );
            assert!(
                mover_vision.is_some(),
                "a non-GM mover must get a progressive vision sweep, even in an \
                 Unrestricted-mode scene (gated on role, not restriction mode)"
            );
        }
        other => panic!("expected MoveStream, got {other:?}"),
    }

    // Rejection: a move for a non-existent token yields MoveError to etx only.
    let bad_token = crate::test_ids::test_uuid(0xDEAD);
    let err_result = handle_move_request(
        &room,
        repo.as_ref(),
        &player,
        scene_id,
        bad_token,
        vec![[50.0, 50.0], [150.0, 50.0]],
        crate::test_ids::test_uuid(8),
    )
    .await;
    assert!(
        matches!(err_result, Some(ServerMsg::MoveError { .. })),
        "rejection must return MoveError; got {err_result:?}"
    );
}

/// A token-less player (masked + empty polygons) accumulates nothing and emits empty explored
/// → full fog. No per-scene secret memory is fabricated.
#[tokio::test]
async fn enrich_token_less_player_emits_no_explored() {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let grid = std::collections::HashMap::new();
    let grid_shapes = square_grid_shapes(&grid);
    let fog_pooling: std::collections::HashMap<Uuid, crate::data::engine::FogPooling> =
        std::collections::HashMap::new();
    let mut payload = json!({ "mode": "masked", "polygons": [], "lit": [] });
    enrich_vision_explored(
        &mut payload,
        ExploredCtx {
            grid: &grid,
            grid_shapes: &grid_shapes,
            fog_pooling: &fog_pooling,
            repo: &repo,
            world: crate::test_ids::test_uuid(1),
            user: crate::test_ids::test_uuid(2),
        },
        "",
        true,
    )
    .await;
    assert_eq!(payload["explored"].as_array().unwrap().len(), 0);
}

// ─── clip_move_stream: per-recipient secrecy boundary tests ───────────────

/// Shared setup for `clip_move_stream` integration tests: creates an in-memory world, a GM
/// user, an observer player user, one scene, and optionally an observer token + a wall doc.
/// Returns `(room, gm_ctx, observer_ctx, scene_id, repo)`.
///
/// world-settings are omitted — `player_vision_polygons` only needs tokens + walls.
async fn setup_clip_room(
    obs_token_pos: Option<(f64, f64)>,
    wall_system: Option<serde_json::Value>,
    wall_gm_only: bool,
) -> (
    Arc<crate::ws::room::Room>,
    PermissionContext,
    PermissionContext,
    Uuid,
    Arc<SqliteRepository>,
) {
    setup_clip_room_lit(obs_token_pos, wall_system, wall_gm_only, false, None).await
}

/// `setup_clip_room` with the scene's lighting left at the engine default — ON with a zero
/// environment intensity, i.e. pitch dark. A normal-vision observer there sees a sample only
/// where a light (a carried torch) reaches it; the clip tests that exercise lighting build on
/// this, the line-of-sight-only tests on the lit fixture.
pub(super) async fn setup_dark_clip_room(
    obs_token_pos: Option<(f64, f64)>,
    wall_system: Option<serde_json::Value>,
) -> (
    Arc<crate::ws::room::Room>,
    PermissionContext,
    PermissionContext,
    Uuid,
    Arc<SqliteRepository>,
) {
    setup_clip_room_lit(obs_token_pos, wall_system, false, true, None).await
}

/// `setup_dark_clip_room` whose observer token LINKS an actor carrying `vision` (an
/// `ActorEngine.vision` assignment list) — the darkvision observer of the secrecy tests.
pub(super) async fn setup_dark_clip_room_with_vision(
    obs_token_pos: (f64, f64),
    wall_system: Option<serde_json::Value>,
    vision: serde_json::Value,
) -> (
    Arc<crate::ws::room::Room>,
    PermissionContext,
    PermissionContext,
    Uuid,
    Arc<SqliteRepository>,
) {
    setup_clip_room_lit(Some(obs_token_pos), wall_system, false, true, Some(vision)).await
}

/// The clip fixture: a GM-owned world, an observer player (optionally with a token at
/// `obs_token_pos`), one 100-unit square scene, and an optional sight wall. `dark` keeps the
/// scene at the engine's lighting default (on, pitch dark); otherwise lighting is switched OFF
/// on the scene so every line-of-sight cell is visible and the clip reduces to geometry.
/// `vision`, when present, is published as an actor the observer's token links, so the
/// observer sees through that actor's vision modes rather than the raw-token normal vision.
async fn setup_clip_room_lit(
    obs_token_pos: Option<(f64, f64)>,
    wall_system: Option<serde_json::Value>,
    wall_gm_only: bool,
    dark: bool,
    vision: Option<serde_json::Value>,
) -> (
    Arc<crate::ws::room::Room>,
    PermissionContext,
    PermissionContext,
    Uuid,
    Arc<SqliteRepository>,
) {
    use crate::auth::role::ServerRole;
    use crate::data::command::Operation;
    use crate::data::document::{DocRole, WorldRole};
    use crate::ws::room::RoomRegistry;

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let gm = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", gm, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };

    let obs = repo
        .create_user("obs", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world.id, obs, WorldRole::Player)
        .await
        .unwrap();
    let obs_ctx = PermissionContext {
        user_id: obs,
        world_role: WorldRole::Player,
    };

    let reg = RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let wdoc = crate::data::document::tests::world_scoped_doc;

    let scene_id = crate::test_ids::test_uuid(0xE001);
    let mut scene = wdoc(world.id, scene_id, "scene");
    scene.owner = Some(gm);
    scene.system = json!({ "grid": { "kind": "square", "size": 100 } });
    if !dark {
        scene.engine = Some(json!({
            "grid": { "kind": "square", "size": 100 }, "background": null,
            "lighting": { "enabled": false }
        }));
    }
    room.publish(
        repo.as_ref(),
        &gm_ctx,
        vec![Operation::Create { doc: scene }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    if let Some(pos) = obs_token_pos {
        let mut engine = token_engine(pos.0, pos.1);
        if let Some(vision) = vision {
            let actor_id = crate::test_ids::test_uuid(0xE004);
            let mut actor = wdoc(world.id, actor_id, "actor");
            actor.owner = Some(obs);
            actor.permissions.users.insert(obs, DocRole::Owner);
            actor.engine = Some(json!({
                "displayName": "Watcher", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
                "size": { "w": 1.0, "h": 1.0 }, "shape": "square", "conditions": [],
                "prototype": true, "vision": vision,
            }));
            room.publish(
                repo.as_ref(),
                &gm_ctx,
                vec![Operation::Create { doc: actor }],
                0,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
            engine["actor_id"] = json!(actor_id.to_string());
        }
        let token_id = crate::test_ids::test_uuid(0xE002);
        let mut tok = wdoc(world.id, token_id, "token");
        tok.parent_id = Some(scene_id);
        tok.owner = Some(obs);
        tok.permissions.users.insert(obs, DocRole::Owner);
        tok.engine = Some(engine);
        room.publish(
            repo.as_ref(),
            &gm_ctx,
            vec![Operation::Create { doc: tok }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    }

    if let Some(ws) = wall_system {
        let wall_id = crate::test_ids::test_uuid(0xE003);
        let mut wall = wdoc(world.id, wall_id, "wall");
        wall.parent_id = Some(scene_id);
        wall.owner = Some(gm);
        wall.engine = Some(ws);
        if wall_gm_only {
            // gm_only wall: DocRole::None means players cannot read the doc;
            // sight_walls uses the FULL wall set regardless (permission-blind).
            wall.permissions.default = DocRole::None;
        }
        room.publish(
            repo.as_ref(),
            &gm_ctx,
            vec![Operation::Create { doc: wall }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    }

    (room, gm_ctx, obs_ctx, scene_id, repo)
}

/// When the observer's OWN move starts, every other in-flight stream in the scene is re-clipped
/// against the new timeline and re-emitted to that connection only — with the other stream's
/// original request_id preserved (proving it's a genuine re-emit of A's original frame, not a
/// synthesized one) while the client overwrites its keyed playback in place, keyed on token_id.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn timed_egress_reemits_concurrent_streams_when_the_recipients_own_move_starts() {
    use crate::ws::protocol::{PosSample, VisionSample};
    use tokio::sync::Semaphore;

    let wall_sys =
        json!({ "seg": { "x1": 100, "y1": -500, "x2": 100, "y2": 500 }, "blocksSight": true });
    let (room, _, obs_ctx, scene_id, repo) =
        setup_clip_room(Some((50.0, 50.0)), Some(wall_sys), false).await;
    let now = crate::ws::time::now_millis();

    // A: a stranger's move entirely behind the wall, in flight since `now`.
    let a_req = crate::test_ids::test_uuid(0xA11);
    let a_frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: a_req,
        token_id: crate::test_ids::test_uuid(0xA),
        mover: crate::test_ids::test_uuid(0xAABB),
        scene: scene_id,
        start_server_ms: now as f64,
        duration_ms: 3_000.0,
        stop: [250.0, 50.0],
        samples: vec![
            PosSample {
                t_ms: 0.0,
                pos: [150.0, 50.0],
            },
            PosSample {
                t_ms: 1_000.0,
                pos: [250.0, 50.0],
            },
        ],
        mover_light: None,
        mover_vision: None,
        cost: Some(2.0),
        truncated: Some(false),
    });
    room.register_stream_for_test(
        crate::test_ids::test_uuid(0xA),
        crate::ws::room::ActiveStream {
            mover: crate::test_ids::test_uuid(0xAABB),
            scene: scene_id,
            end_ms: now + 3_000,
            frame: Arc::new(a_frame),
        },
    )
    .await;

    // Spawn the observer's egress with plenty of credits.
    let (rx, current_seq) = room.subscribe();
    let credits = Arc::new(Semaphore::new(64));
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Message>();
    let (_etx, erx) = mpsc::channel::<Egress>(8);
    let egress = tokio::spawn(egress_loop(
        GatedSink {
            out: out_tx,
            credits,
            acquiring: None,
        },
        rx,
        erx,
        EgressConnState {
            joined_epoch: 0,
            room: room.clone(),
            repo: repo.clone(),
            ctx: obs_ctx,
            current_seq,
            modules_dir: std::path::PathBuf::from("nonexistent-modules-dir"),
            module_scan_cache: Arc::new(crate::modules::ModuleScanCache::new()),
            keeps_deleted_files: true,
            shutdown: never_shuts_down(),
            last_activity: fresh_last_activity(),
        },
    ));
    let welcome = tokio::time::timeout(std::time::Duration::from_secs(5), out_rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(msg_text(&welcome)).unwrap()["type"],
        "welcome"
    );

    // R (the observer) starts a move at now+100 whose sweep sees behind the wall from t=0.
    let r_start = now + 100;
    let r_frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(0xB11),
        token_id: crate::test_ids::test_uuid(0xE002),
        mover: obs_ctx.user_id,
        scene: scene_id,
        start_server_ms: r_start as f64,
        duration_ms: 2_000.0,
        stop: [60.0, 50.0],
        samples: vec![
            PosSample {
                t_ms: 0.0,
                pos: [50.0, 50.0],
            },
            PosSample {
                t_ms: 500.0,
                pos: [200.0, 50.0],
            },
            PosSample {
                t_ms: 2_000.0,
                pos: [250.0, 50.0],
            },
        ],
        mover_light: None,
        // Present because the own-move re-emit keys on it; the clip reads viewpoints from the
        // position samples above, never these polygons.
        mover_vision: Some(vec![VisionSample {
            t_ms: 0.0,
            polygons: Vec::new(),
        }]),
        cost: Some(0.1),
        truncated: Some(false),
    });
    let r_arc = Arc::new(r_frame);
    room.register_stream_for_test(
        crate::test_ids::test_uuid(0xE002),
        crate::ws::room::ActiveStream {
            mover: obs_ctx.user_id,
            scene: scene_id,
            end_ms: r_start + 2_000,
            frame: r_arc.clone(),
        },
    )
    .await;

    // A second connection — A's own (the mover of the stream that gets re-emitted) — subscribed
    // to the room BEFORE the broadcast below, so it observes the exact same room-wide event R's
    // connection does. A has no token in the scene, so A's own clip of r_frame is fully
    // suppressed (None). Asserting A's channel yields NOTHING at all after the broadcast
    // structurally rules out a future refactor that accidentally delivers the re-emit via
    // `room.broadcast_aux`/`broadcast_aux_shared` instead of this connection's own `sink.send`
    // — such a regression would land on every subscriber, including this one.
    let a_ctx = PermissionContext {
        user_id: crate::test_ids::test_uuid(0xAABB),
        world_role: crate::data::document::WorldRole::Player,
    };
    let (a_rx, a_current_seq) = room.subscribe();
    let a_credits = Arc::new(Semaphore::new(64));
    let (a_out_tx, mut a_out_rx) = mpsc::unbounded_channel::<Message>();
    let (_a_etx, a_erx) = mpsc::channel::<Egress>(8);
    let a_egress = tokio::spawn(egress_loop(
        GatedSink {
            out: a_out_tx,
            credits: a_credits,
            acquiring: None,
        },
        a_rx,
        a_erx,
        EgressConnState {
            joined_epoch: 0,
            room: room.clone(),
            repo: repo.clone(),
            ctx: a_ctx,
            current_seq: a_current_seq,
            modules_dir: std::path::PathBuf::from("nonexistent-modules-dir"),
            module_scan_cache: Arc::new(crate::modules::ModuleScanCache::new()),
            keeps_deleted_files: true,
            shutdown: never_shuts_down(),
            last_activity: fresh_last_activity(),
        },
    ));
    let a_welcome = tokio::time::timeout(std::time::Duration::from_secs(5), a_out_rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(msg_text(&a_welcome)).unwrap()["type"],
        "welcome"
    );

    room.broadcast_aux_shared(r_arc);

    let first = tokio::time::timeout(std::time::Duration::from_secs(5), out_rx.recv())
        .await
        .unwrap()
        .unwrap();
    let first: serde_json::Value = serde_json::from_str(msg_text(&first)).unwrap();
    assert_eq!(first["type"], "move_stream");
    assert_eq!(
        first["request_id"],
        json!(crate::test_ids::test_uuid(0xB11)),
        "own move forwarded first, unchanged"
    );
    assert!(first["mover_vision"].is_array());

    let second = tokio::time::timeout(std::time::Duration::from_secs(5), out_rx.recv())
        .await
        .unwrap()
        .unwrap();
    let second: serde_json::Value = serde_json::from_str(msg_text(&second)).unwrap();
    assert_eq!(second["type"], "move_stream");
    assert_eq!(
        second["request_id"],
        json!(a_req),
        "A re-emitted under its original request_id"
    );
    // A's sample at t=1000 (abs now+1000) is seen from R's viewpoint (200,50) at that instant
    // → admitted; t=0 (abs now) precedes R's walk → committed viewpoint (walled) → dropped.
    assert_eq!(second["samples"].as_array().unwrap().len(), 1);
    assert_eq!(second["samples"][0]["t_ms"], json!(1000.0));
    assert!(
        second["mover_vision"].is_null()
            && second["cost"].is_null()
            && second["truncated"].is_null()
    );

    // Cross-connection delivery scope: A's own connection receives nothing at all beyond its
    // welcome — the re-emit of a_req reached only R's connection.
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(300), a_out_rx.recv())
            .await
            .is_err(),
        "A's own connection must receive nothing beyond the welcome frame"
    );

    egress.abort();
    a_egress.abort();
}

/// The mover (ctx.user_id == frame.mover) receives their own full frame
/// unchanged — all samples and `mover_vision` are forwarded verbatim.
#[tokio::test]
async fn clip_mover_receives_full_frame() {
    use crate::data::document::WorldRole;
    use crate::ws::protocol::{PosSample, VisionSample};

    let (room, _, _, scene_id, _) = setup_clip_room(None, None, false).await;

    let mover_id = crate::test_ids::test_uuid(0xAABB);
    // ctx.user_id == mover → mover branch fires before GM / observer branches.
    let ctx = PermissionContext {
        user_id: mover_id,
        world_role: WorldRole::Player,
    };

    let samples = vec![
        PosSample {
            t_ms: 0.0,
            pos: [50.0, 50.0],
        },
        PosSample {
            t_ms: 200.0,
            pos: [150.0, 50.0],
        },
    ];
    let mv = Some(vec![VisionSample {
        t_ms: 0.0,
        polygons: vec![vec![[0.0, 0.0], [100.0, 0.0], [100.0, 100.0]]],
    }]);
    let frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(1),
        token_id: crate::test_ids::test_uuid(2),
        mover: mover_id,
        scene: scene_id,
        start_server_ms: 1000.0,
        duration_ms: 400.0,
        stop: [150.0, 50.0],
        samples: samples.clone(),
        mover_light: None,
        mover_vision: mv.clone(),
        cost: Some(2.0),
        truncated: Some(false),
    });

    let result = clip_move_stream(&frame, &ctx, None, &room, &WorldCapDefaults::default()).await;

    assert!(result.is_some(), "mover must receive a frame");
    match result.unwrap() {
        ServerMsg::MoveStream(MoveStreamReply {
            samples: s,
            mover_vision: mv_out,
            cost,
            ..
        }) => {
            assert_eq!(s, samples, "mover receives all samples unchanged");
            assert_eq!(mv_out, mv, "mover receives mover_vision unchanged");
            assert_eq!(cost, Some(2.0), "mover receives the true cost unchanged");
        }
        other => panic!("expected MoveStream, got {other:?}"),
    }
}

/// An observer with no token in the scene has empty vision polygons → every sample is
/// outside their vision → the frame is suppressed entirely (None, not empty-samples Some).
#[tokio::test]
async fn clip_observer_no_token_suppressed() {
    use crate::ws::protocol::PosSample;

    // No observer token in the scene — player_vision_polygons returns empty.
    let (room, _, obs_ctx, scene_id, _) = setup_clip_room(None, None, false).await;

    let mover_id = crate::test_ids::test_uuid(0xAABB);
    let frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(1),
        token_id: crate::test_ids::test_uuid(2),
        mover: mover_id,
        scene: scene_id,
        start_server_ms: 1000.0,
        duration_ms: 600.0,
        stop: [250.0, 50.0],
        samples: vec![
            PosSample {
                t_ms: 0.0,
                pos: [50.0, 50.0],
            },
            PosSample {
                t_ms: 200.0,
                pos: [150.0, 50.0],
            },
            PosSample {
                t_ms: 400.0,
                pos: [250.0, 50.0],
            },
        ],
        mover_light: None,
        mover_vision: None,
        cost: Some(2.0),
        truncated: Some(false),
    });

    let result =
        clip_move_stream(&frame, &obs_ctx, None, &room, &WorldCapDefaults::default()).await;

    assert!(
        result.is_none(),
        "observer with no token must receive no frame (suppressed); got {result:?}"
    );
}

/// An observer whose token is on the near side of a `blocksSight` wall sees only samples
/// on their side. The clipped frame carries those samples with `mover_vision = None`.
///
/// Setup: observer token at (50,50); vertical wall at x=100. Samples at (50,50), (150,50),
/// (250,50). Only (50,50) is on the near side — the other two are occluded.
#[tokio::test]
async fn clip_observer_sees_near_side_prefix() {
    use crate::ws::protocol::PosSample;

    let wall_sys = json!({
        "seg": { "x1": 100, "y1": -500, "x2": 100, "y2": 500 },
        "blocksSight": true
    });
    let (room, _, obs_ctx, scene_id, _) =
        setup_clip_room(Some((50.0, 50.0)), Some(wall_sys), false).await;

    let mover_id = crate::test_ids::test_uuid(0xAABB);
    let frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(1),
        token_id: crate::test_ids::test_uuid(2),
        mover: mover_id,
        scene: scene_id,
        start_server_ms: 1000.0,
        duration_ms: 600.0,
        stop: [250.0, 50.0],
        samples: vec![
            PosSample {
                t_ms: 0.0,
                pos: [50.0, 50.0], // near side — observer can see this
            },
            PosSample {
                t_ms: 200.0,
                pos: [150.0, 50.0], // behind wall — occluded
            },
            PosSample {
                t_ms: 400.0,
                pos: [250.0, 50.0], // further behind wall — occluded
            },
        ],
        mover_light: None,
        mover_vision: None,
        cost: Some(2.0),
        truncated: Some(false),
    });

    let result =
        clip_move_stream(&frame, &obs_ctx, None, &room, &WorldCapDefaults::default()).await;

    assert!(
        result.is_some(),
        "partial-visibility observer must receive a clipped frame"
    );
    match result.unwrap() {
        ServerMsg::MoveStream(MoveStreamReply {
            samples: s,
            mover_vision: mv,
            stop: out_stop,
            duration_ms: out_duration_ms,
            cost,
            ..
        }) => {
            assert_eq!(
                s.len(),
                1,
                "only one sample (near side) should be visible; got {} samples: {s:?}",
                s.len()
            );
            assert_eq!(
                s[0].pos,
                [50.0_f64, 50.0_f64],
                "visible sample must be (50,50)"
            );
            assert_eq!(mv, None, "mover_vision must be None for observers");
            // stop and duration_ms must be clipped to the last visible sample,
            // NOT the true goal/full travel distance.
            assert_eq!(
                out_stop,
                [50.0_f64, 50.0_f64],
                "stop must be clipped to last visible sample pos, not the true goal"
            );
            assert!(
                (out_duration_ms - 0.0_f64).abs() < 1e-9,
                "duration_ms must be clipped to last visible sample t_ms (0 ms), got {out_duration_ms}"
            );
            // Secrecy: a clipped observer must never learn the
            // true authoritative cost — it may reflect secret (gm_only) region terrain
            // the observer's clipped samples never reveal.
            assert_eq!(
                cost, None,
                "cost must be nulled for a clipped observer (secrecy: must not disclose \
                 authoritative cost, which may include secret-region terrain)"
            );
        }
        other => panic!("expected MoveStream, got {other:?}"),
    }
}

/// Same near-side/occluded clip boundary as `clip_observer_sees_near_side_prefix`, but over
/// a genuinely any-angle (non-axis-aligned) path — proves the per-recipient egress clip
/// is engine-agnostic geometry, unaffected by whether the sampled polyline is grid-stepped or
/// continuous. Wall at x=100 (unchanged); observer at (50,50) sees anything with
/// x<100 regardless of y, so the diagonal y-offsets below don't change the visibility split.
#[tokio::test]
async fn clip_observer_sees_near_side_prefix_any_angle_diagonal_path() {
    use crate::ws::protocol::PosSample;

    let wall_sys = json!({
        "seg": { "x1": 100, "y1": -500, "x2": 100, "y2": 500 },
        "blocksSight": true
    });
    let (room, _, obs_ctx, scene_id, _) =
        setup_clip_room(Some((50.0, 50.0)), Some(wall_sys), false).await;

    let mover_id = crate::test_ids::test_uuid(0xAABB);
    let frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(1),
        token_id: crate::test_ids::test_uuid(2),
        mover: mover_id,
        scene: scene_id,
        start_server_ms: 1000.0,
        duration_ms: 1500.0,
        stop: [310.0, 10.0],
        samples: vec![
            PosSample {
                t_ms: 0.0,
                pos: [50.0, 60.0], // near side, diagonal offset — visible
            },
            PosSample {
                t_ms: 750.0,
                pos: [140.0, 95.0], // behind wall, diagonal — occluded
            },
            PosSample {
                t_ms: 1500.0,
                pos: [310.0, 10.0], // further behind wall, diagonal — occluded
            },
        ],
        mover_light: None,
        mover_vision: None,
        cost: Some(3.0),
        truncated: Some(false),
    });

    let result =
        clip_move_stream(&frame, &obs_ctx, None, &room, &WorldCapDefaults::default()).await;

    assert!(
        result.is_some(),
        "partial-visibility observer must receive a clipped frame"
    );
    match result.unwrap() {
        ServerMsg::MoveStream(MoveStreamReply {
            samples: s,
            mover_vision: mv,
            stop: out_stop,
            duration_ms: out_duration_ms,
            cost,
            truncated,
            ..
        }) => {
            assert_eq!(
                s.len(),
                1,
                "only the near-side diagonal sample is visible; got {} samples: {s:?}",
                s.len()
            );
            assert_eq!(s[0].pos, [50.0_f64, 60.0_f64]);
            assert_eq!(mv, None, "mover_vision must be None for observers");
            assert_eq!(
                out_stop,
                [50.0_f64, 60.0_f64],
                "stop clips to the last visible sample, not the true diagonal goal"
            );
            // duration_ms must be clipped to the last visible
            // sample's t_ms, NOT the true goal/full travel duration (mirrors the
            // axis-aligned sibling `clip_observer_sees_near_side_prefix`).
            assert!(
                (out_duration_ms - 0.0_f64).abs() < 1e-9,
                "duration_ms must be clipped to last visible sample t_ms (0 ms), got {out_duration_ms}"
            );
            assert_eq!(cost, None, "cost must be nulled for a clipped observer");
            assert_eq!(
                truncated, None,
                "truncated must be nulled for a clipped observer"
            );
        }
        other => panic!("expected MoveStream, got {other:?}"),
    }
}

/// A `gm_only` (`DocRole::None`) `blocksSight` wall bounds the observer's authoritative
/// vision identically to a normal wall — `sight_walls` is permission-blind, returning
/// every wall regardless of visibility tier. When the mover's entire path lies behind
/// the secret wall, the frame is
/// fully suppressed: the observer receives zero `MoveStream` frames, not an empty-sample one.
#[tokio::test]
async fn clip_gm_only_wall_suppresses_observer() {
    use crate::ws::protocol::PosSample;

    // gm_only wall at x=100; observer token at (50,50) cannot see x>100.
    // All mover samples are beyond the wall → every sample is occluded → suppress.
    let wall_sys = json!({
        "seg": { "x1": 100, "y1": -500, "x2": 100, "y2": 500 },
        "blocksSight": true
    });
    let (room, _, obs_ctx, scene_id, _) =
        setup_clip_room(Some((50.0, 50.0)), Some(wall_sys), true /* gm_only */).await;

    let mover_id = crate::test_ids::test_uuid(0xAABB);
    let frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(1),
        token_id: crate::test_ids::test_uuid(2),
        mover: mover_id,
        scene: scene_id,
        start_server_ms: 1000.0,
        duration_ms: 400.0,
        stop: [250.0, 50.0],
        samples: vec![
            PosSample {
                t_ms: 0.0,
                pos: [150.0, 50.0], // behind gm_only wall — occluded
            },
            PosSample {
                t_ms: 200.0,
                pos: [250.0, 50.0], // further behind — also occluded
            },
        ],
        mover_light: None,
        mover_vision: None,
        cost: Some(2.0),
        truncated: Some(false),
    });

    let result =
        clip_move_stream(&frame, &obs_ctx, None, &room, &WorldCapDefaults::default()).await;

    // Must be None (fully suppressed), NOT Some(MoveStream { samples: [], .. }).
    // The secrecy invariant: zero frames sent, never an empty-samples frame.
    assert!(
        result.is_none(),
        "observer behind gm_only wall must receive zero MoveStream frames (None, not \
         Some(empty)); got {result:?}"
    );
}

/// A GM who is NOT the mover receives ALL position samples regardless of LOS, with
/// `mover_vision` nulled and the full `stop`/`duration_ms` intact.
///
/// Invariants verified:
/// - GM branch fires before observer branch (ctx.user_id != mover, but Gm role).
/// - All samples pass through unfiltered.
/// - `mover_vision` is never forwarded to anyone but the mover.
/// - `stop` and `duration_ms` are the full values (no clip for GM).
#[tokio::test]
async fn clip_gm_receives_all_samples_mover_vision_nulled() {
    use crate::data::document::WorldRole;
    use crate::ws::protocol::{PosSample, VisionSample};

    // Wall at x=100; the mover's samples cross to the far side, but a GM sees everything.
    let wall_sys = json!({
        "seg": { "x1": 100, "y1": -500, "x2": 100, "y2": 500 },
        "blocksSight": true
    });
    let (room, gm_ctx, _, scene_id, _) = setup_clip_room(None, Some(wall_sys), false).await;

    // GM is NOT the mover.
    let mover_id = crate::test_ids::test_uuid(0xAABB);
    assert_ne!(
        gm_ctx.user_id, mover_id,
        "GM must not be the mover in this test"
    );
    assert_eq!(gm_ctx.world_role, WorldRole::Gm);

    let samples = vec![
        PosSample {
            t_ms: 0.0,
            pos: [50.0, 50.0],
        },
        PosSample {
            t_ms: 200.0,
            pos: [150.0, 50.0],
        }, // behind wall — still visible to GM
        PosSample {
            t_ms: 400.0,
            pos: [250.0, 50.0],
        },
    ];
    let true_stop = [250.0_f64, 50.0_f64];
    let true_duration_ms = 600.0_f64;
    let mv = Some(vec![VisionSample {
        t_ms: 0.0,
        polygons: vec![vec![[0.0, 0.0], [100.0, 0.0], [100.0, 100.0]]],
    }]);
    let frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(1),
        token_id: crate::test_ids::test_uuid(2),
        mover: mover_id,
        scene: scene_id,
        start_server_ms: 1000.0,
        duration_ms: true_duration_ms,
        stop: true_stop,
        samples: samples.clone(),
        mover_light: None,
        mover_vision: mv,
        cost: Some(2.0),
        truncated: Some(false),
    });

    let result = clip_move_stream(&frame, &gm_ctx, None, &room, &WorldCapDefaults::default()).await;

    assert!(result.is_some(), "GM must receive a frame");
    match result.unwrap() {
        ServerMsg::MoveStream(MoveStreamReply {
            samples: s,
            mover_vision: mv_out,
            stop: out_stop,
            duration_ms: out_duration_ms,
            cost,
            ..
        }) => {
            assert_eq!(s, samples, "GM receives all samples unchanged");
            assert_eq!(mv_out, None, "mover_vision must be nulled for GM observers");
            assert_eq!(out_stop, true_stop, "GM receives the full stop (no clip)");
            assert!(
                (out_duration_ms - true_duration_ms).abs() < 1e-9,
                "GM receives the full duration_ms (no clip)"
            );
            assert_eq!(
                cost,
                Some(2.0),
                "GM receives the true cost unchanged (trusted, full information)"
            );
        }
        other => panic!("expected MoveStream, got {other:?}"),
    }
}

/// A GM previewing AS a specific player (`see_as = Some(target)`) whose token is in the
/// move's scene has their OWN view narrowed to what that player would actually see mid-move,
/// via the same clip path a real observer gets. Setup mirrors
/// `clip_observer_sees_near_side_prefix`: target token at (50,50), vertical `blocksSight`
/// wall at x=100, samples at (50,50)/(150,50)/(250,50). Only the near-side sample is visible.
///
/// This is the core behavior change — before threading `see_as`, the GM branch ALWAYS
/// returned the full unclipped stream regardless of the active see-as target.
#[tokio::test]
async fn clip_gm_see_as_clips_to_target_vision() {
    use crate::ws::protocol::PosSample;

    let wall_sys = json!({
        "seg": { "x1": 100, "y1": -500, "x2": 100, "y2": 500 },
        "blocksSight": true
    });
    // `obs` is the see-as target: a player with a token at (50,50).
    let (room, gm_ctx, target_ctx, scene_id, _) =
        setup_clip_room(Some((50.0, 50.0)), Some(wall_sys), false).await;

    let mover_id = crate::test_ids::test_uuid(0xAABB);
    let frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(1),
        token_id: crate::test_ids::test_uuid(2),
        mover: mover_id,
        scene: scene_id,
        start_server_ms: 1000.0,
        duration_ms: 600.0,
        stop: [250.0, 50.0],
        samples: vec![
            PosSample {
                t_ms: 0.0,
                pos: [50.0, 50.0], // near side — target can see this
            },
            PosSample {
                t_ms: 200.0,
                pos: [150.0, 50.0], // behind wall — occluded from the target
            },
            PosSample {
                t_ms: 400.0,
                pos: [250.0, 50.0], // further behind — occluded from the target
            },
        ],
        mover_light: None,
        mover_vision: None,
        cost: Some(2.0),
        truncated: Some(false),
    });

    // GM previewing as `target`.
    let result = clip_move_stream(
        &frame,
        &gm_ctx,
        Some(target_ctx),
        &room,
        &WorldCapDefaults::default(),
    )
    .await;

    assert!(
        result.is_some(),
        "GM see-as preview with a visible sample must receive a clipped frame"
    );
    match result.unwrap() {
        ServerMsg::MoveStream(MoveStreamReply {
            samples: s,
            mover_vision: mv,
            stop: out_stop,
            duration_ms: out_duration_ms,
            cost,
            truncated,
            ..
        }) => {
            assert_eq!(
                s.len(),
                1,
                "GM see-as must be clipped to the target's vision (near-side only); got {} \
                 samples: {s:?}",
                s.len()
            );
            assert_eq!(s[0].pos, [50.0_f64, 50.0_f64]);
            assert_eq!(mv, None, "mover_vision stays None for a see-as preview");
            assert_eq!(
                out_stop,
                [50.0_f64, 50.0_f64],
                "stop clips to the target's last visible sample, not the true goal"
            );
            assert!(
                (out_duration_ms - 0.0_f64).abs() < 1e-9,
                "duration_ms clips to the target's last visible sample t_ms, got {out_duration_ms}"
            );
            assert_eq!(
                cost, None,
                "cost nulled for a clipped see-as preview (same secrecy as a real observer)"
            );
            assert_eq!(
                truncated, None,
                "truncated nulled for a clipped see-as preview (same secrecy as a real observer)"
            );
        }
        other => panic!("expected MoveStream, got {other:?}"),
    }
}

/// A see-as whose target has NO vision source in the move's scene (their token is in a
/// DIFFERENT scene) must NOT clip — the see-as is not applicable to this scene, so the GM
/// keeps the full unclipped stream. Scene-exactness guard: the
/// target's token lives in `scene_id`, but the move targets an unrelated scene, so
/// `player_vision_polygons(target)` (tagged with `scene_id`) filters to empty for the move's
/// scene.
#[tokio::test]
async fn clip_gm_see_as_different_scene_not_clipped() {
    use crate::ws::protocol::PosSample;

    // Target token at (50,50) in `scene_id`; a wall that WOULD occlude if it applied.
    let wall_sys = json!({
        "seg": { "x1": 100, "y1": -500, "x2": 100, "y2": 500 },
        "blocksSight": true
    });
    let (room, gm_ctx, target_ctx, _scene_id, _) =
        setup_clip_room(Some((50.0, 50.0)), Some(wall_sys), false).await;

    // The move happens in a DIFFERENT scene where the target has no token.
    let other_scene = crate::test_ids::test_uuid(0xE099);
    let mover_id = crate::test_ids::test_uuid(0xAABB);
    let samples = vec![
        PosSample {
            t_ms: 0.0,
            pos: [50.0, 50.0],
        },
        PosSample {
            t_ms: 200.0,
            pos: [150.0, 50.0],
        },
        PosSample {
            t_ms: 400.0,
            pos: [250.0, 50.0],
        },
    ];
    let frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(1),
        token_id: crate::test_ids::test_uuid(2),
        mover: mover_id,
        scene: other_scene,
        start_server_ms: 1000.0,
        duration_ms: 600.0,
        stop: [250.0, 50.0],
        samples: samples.clone(),
        mover_light: None,
        mover_vision: None,
        cost: Some(2.0),
        truncated: Some(false),
    });

    let result = clip_move_stream(
        &frame,
        &gm_ctx,
        Some(target_ctx),
        &room,
        &WorldCapDefaults::default(),
    )
    .await;

    assert!(
        result.is_some(),
        "different-scene see-as must not suppress the GM's frame"
    );
    match result.unwrap() {
        ServerMsg::MoveStream(MoveStreamReply {
            samples: s, cost, ..
        }) => {
            assert_eq!(
                s, samples,
                "a see-as for a different scene must not clip — GM keeps all samples"
            );
            assert_eq!(
                cost,
                Some(2.0),
                "a see-as for a different scene must not null the GM's cost"
            );
        }
        other => panic!("expected MoveStream, got {other:?}"),
    }
}

/// A see-as target who IS in the move's scene but cannot see ANY sample (the whole move is
/// behind a `gm_only` wall, from the target's viewpoint) is suppressed entirely — the GM's
/// faithful preview shows zero frames, exactly like the previewed player would receive.
#[tokio::test]
async fn clip_gm_see_as_fully_occluded_suppressed() {
    use crate::ws::protocol::PosSample;

    // gm_only wall at x=100; target token at (50,50) cannot see x>100.
    let wall_sys = json!({
        "seg": { "x1": 100, "y1": -500, "x2": 100, "y2": 500 },
        "blocksSight": true
    });
    let (room, gm_ctx, target_ctx, scene_id, _) =
        setup_clip_room(Some((50.0, 50.0)), Some(wall_sys), true /* gm_only */).await;

    let mover_id = crate::test_ids::test_uuid(0xAABB);
    let frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(1),
        token_id: crate::test_ids::test_uuid(2),
        mover: mover_id,
        scene: scene_id,
        start_server_ms: 1000.0,
        duration_ms: 400.0,
        stop: [250.0, 50.0],
        samples: vec![
            PosSample {
                t_ms: 0.0,
                pos: [150.0, 50.0], // behind the wall from the target's viewpoint
            },
            PosSample {
                t_ms: 200.0,
                pos: [250.0, 50.0], // further behind
            },
        ],
        mover_light: None,
        mover_vision: None,
        cost: Some(2.0),
        truncated: Some(false),
    });

    let result = clip_move_stream(
        &frame,
        &gm_ctx,
        Some(target_ctx),
        &room,
        &WorldCapDefaults::default(),
    )
    .await;

    assert!(
        result.is_none(),
        "a see-as preview of a wholly-occluded move must be suppressed (None); got {result:?}"
    );
}

/// Register an in-flight stream for `mover` in `scene` whose position timeline is
/// `positions` — the viewpoints the egress clip re-raycasts the mover's own token from per
/// instant (`ClipInputs::at`). `mover_vision` is present (one entry per position, as
/// `Room::execute_move` shapes it) because its presence is what the own-move re-emit keys on;
/// its polygons are never read by the clip. `start_ms` is the stream's `start_server_ms`; it
/// stays unexpired for an hour.
async fn register_timeline(
    room: &crate::ws::room::Room,
    token: Uuid,
    mover: Uuid,
    scene: Uuid,
    start_ms: i64,
    positions: Vec<crate::ws::protocol::PosSample>,
) {
    use crate::ws::room::ActiveStream;
    let vision = positions
        .iter()
        .map(|p| crate::ws::protocol::VisionSample {
            t_ms: p.t_ms,
            polygons: Vec::new(),
        })
        .collect();
    let frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(0x7777),
        token_id: token,
        mover,
        scene,
        start_server_ms: start_ms as f64,
        duration_ms: 3_600_000.0,
        stop: [0.0, 0.0],
        samples: positions,
        mover_light: None,
        mover_vision: Some(vision),
        cost: Some(0.0),
        truncated: Some(false),
    });
    room.register_stream_for_test(
        token,
        ActiveStream {
            mover,
            scene,
            end_ms: start_ms + 3_600_000,
            frame: Arc::new(frame),
        },
    )
    .await;
}

/// Observer at (50,50) behind a wall at x=100 — committed vision never sees x>100. The
/// observer's OWN in-flight walk (started before A) carries its token past the wall to
/// (200,50) at its second sample (t=200 after its start). A's samples at (150,50)/(250,50) at
/// A-times 0/200 fall at absolute instants where the observer's viewpoint is still (50,50)
/// (occluded) then (200,50) (visible).
#[tokio::test]
async fn clip_observer_mid_move_admits_samples_its_own_sweep_will_reveal() {
    use crate::ws::protocol::PosSample;
    let wall_sys =
        json!({ "seg": { "x1": 100, "y1": -500, "x2": 100, "y2": 500 }, "blocksSight": true });
    let (room, _, obs_ctx, scene_id, _) =
        setup_clip_room(Some((50.0, 50.0)), Some(wall_sys), false).await;
    let now = crate::ws::time::now_millis();
    register_timeline(
        &room,
        crate::test_ids::test_uuid(0xE002),
        obs_ctx.user_id,
        scene_id,
        now,
        vec![
            PosSample {
                t_ms: 0.0,
                pos: [50.0, 50.0],
            },
            PosSample {
                t_ms: 200.0,
                pos: [200.0, 50.0],
            },
        ],
    )
    .await;
    let frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(1),
        token_id: crate::test_ids::test_uuid(2),
        mover: crate::test_ids::test_uuid(0xAABB),
        scene: scene_id,
        start_server_ms: (now + 100) as f64,
        duration_ms: 400.0,
        stop: [250.0, 50.0],
        samples: vec![
            PosSample {
                t_ms: 0.0,
                pos: [150.0, 50.0],
            }, // abs now+100 → sweep sample 0 → hidden
            PosSample {
                t_ms: 200.0,
                pos: [250.0, 50.0],
            }, // abs now+300 → sweep sample 1 → visible
        ],
        mover_light: None,
        mover_vision: None,
        cost: Some(2.0),
        truncated: Some(false),
    });
    let out = clip_move_stream(&frame, &obs_ctx, None, &room, &WorldCapDefaults::default())
        .await
        .expect("one sample visible");
    let ServerMsg::MoveStream(MoveStreamReply {
        samples,
        stop,
        duration_ms,
        mover_vision,
        cost,
        truncated,
        ..
    }) = out
    else {
        panic!()
    };
    assert_eq!(
        samples,
        vec![PosSample {
            t_ms: 200.0,
            pos: [250.0, 50.0]
        }]
    );
    assert_eq!(stop, [250.0, 50.0]);
    assert!((duration_ms - 200.0).abs() < 1e-9);
    assert_eq!(
        (mover_vision, cost, truncated),
        (None, None, None),
        "observer secrecy nulls unchanged"
    );
}

/// Same geometry, but the observer's own move starts AFTER every sample of the frame. The
/// observer's token is COMMITTED at the move's END (250,50) — `Room::execute_move` commits
/// before it broadcasts — while the observer is still standing at its START (50,50), behind
/// the wall: every sample of the frame is judged from that START and the frame is suppressed.
/// Judging them from the committed END would admit both. Revealing them once the observer's
/// move starts is the re-emit's job, not this clip's.
#[tokio::test]
async fn clip_judges_a_frame_before_the_targets_own_move_from_its_start_never_its_committed_end() {
    use crate::ws::protocol::PosSample;
    let wall_sys =
        json!({ "seg": { "x1": 100, "y1": -500, "x2": 100, "y2": 500 }, "blocksSight": true });
    let (room, _, obs_ctx, scene_id, _) =
        setup_clip_room(Some((250.0, 50.0)), Some(wall_sys), false).await;
    let now = crate::ws::time::now_millis();
    register_timeline(
        &room,
        crate::test_ids::test_uuid(0xE002),
        obs_ctx.user_id,
        scene_id,
        now + 10_000,
        vec![
            PosSample {
                t_ms: 0.0,
                pos: [50.0, 50.0],
            },
            PosSample {
                t_ms: 100.0,
                pos: [250.0, 50.0],
            },
        ],
    )
    .await;
    let frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(1),
        token_id: crate::test_ids::test_uuid(2),
        mover: crate::test_ids::test_uuid(0xAABB),
        scene: scene_id,
        start_server_ms: now as f64,
        duration_ms: 400.0,
        stop: [250.0, 50.0],
        samples: vec![
            PosSample {
                t_ms: 0.0,
                pos: [150.0, 50.0],
            },
            PosSample {
                t_ms: 200.0,
                pos: [250.0, 50.0],
            },
        ],
        mover_light: None,
        mover_vision: None,
        cost: Some(2.0),
        truncated: Some(false),
    });
    assert!(
        clip_move_stream(&frame, &obs_ctx, None, &room, &WorldCapDefaults::default())
            .await
            .is_none()
    );
}

/// GM see-as: the target's timeline, not the GM's own, drives the clip.
#[tokio::test]
async fn clip_gm_see_as_uses_the_targets_timeline() {
    use crate::ws::protocol::PosSample;
    let wall_sys =
        json!({ "seg": { "x1": 100, "y1": -500, "x2": 100, "y2": 500 }, "blocksSight": true });
    let (room, gm_ctx, obs_ctx, scene_id, _) =
        setup_clip_room(Some((50.0, 50.0)), Some(wall_sys), false).await;
    let now = crate::ws::time::now_millis();
    register_timeline(
        &room,
        crate::test_ids::test_uuid(0xE002),
        obs_ctx.user_id,
        scene_id,
        now,
        vec![PosSample {
            t_ms: 0.0,
            pos: [200.0, 50.0],
        }],
    )
    .await;
    let frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(1),
        token_id: crate::test_ids::test_uuid(2),
        mover: crate::test_ids::test_uuid(0xAABB),
        scene: scene_id,
        start_server_ms: (now + 50) as f64,
        duration_ms: 400.0,
        stop: [250.0, 50.0],
        samples: vec![
            PosSample {
                t_ms: 0.0,
                pos: [150.0, 50.0],
            },
            PosSample {
                t_ms: 200.0,
                pos: [250.0, 50.0],
            },
        ],
        mover_light: None,
        mover_vision: None,
        cost: Some(2.0),
        truncated: Some(false),
    });
    let out = clip_move_stream(
        &frame,
        &gm_ctx,
        Some(obs_ctx),
        &room,
        &WorldCapDefaults::default(),
    )
    .await
    .expect("target sees both");
    let ServerMsg::MoveStream(MoveStreamReply { samples, cost, .. }) = out else {
        panic!()
    };
    assert_eq!(samples.len(), 2);
    assert_eq!(
        cost, None,
        "a see-as clip narrows the GM to observer secrecy"
    );
}

/// A see-as target who is themselves a GM, has no committed vision source in the scene, and is
/// currently mid their own non-zero-progress move (registered with `mover_vision: None`, exactly
/// what `Room::execute_move` stores for a GM mover) must NOT be treated as "has an applicable
/// timeline". `timeline_frames` (the raw registered-stream count) is non-empty here, but the
/// `mover_vision`-filtered `timelines` set is empty — the applicability check must test the
/// filtered set, or this GM's own preview is wrongly suppressed instead of falling back to
/// `full_gm_stream()`.
#[tokio::test]
async fn clip_gm_see_as_target_registered_gm_move_with_no_vision_falls_back_to_full_stream() {
    use crate::data::document::WorldRole;
    use crate::ws::protocol::PosSample;
    use crate::ws::room::ActiveStream;

    let (room, gm_ctx, _, scene_id, _) = setup_clip_room(None, None, false).await;

    // The see-as target: a GM with no token/vision source in this scene at all.
    let target_ctx = PermissionContext {
        user_id: crate::test_ids::test_uuid(0xFEED),
        world_role: WorldRole::Gm,
    };

    // The target's own currently-registered move: non-zero progress, `mover_vision: None`
    // (the GM-mover shape `Room::execute_move` always stores).
    let target_frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(0x8888),
        token_id: crate::test_ids::test_uuid(0x9999),
        mover: target_ctx.user_id,
        scene: scene_id,
        start_server_ms: 0.0,
        duration_ms: 3_600_000.0,
        stop: [10.0, 10.0],
        samples: vec![PosSample {
            t_ms: 0.0,
            pos: [10.0, 10.0],
        }],
        mover_light: None,
        mover_vision: None,
        cost: Some(0.0),
        truncated: Some(false),
    });
    let now = crate::ws::time::now_millis();
    room.register_stream_for_test(
        crate::test_ids::test_uuid(0x9999),
        ActiveStream {
            mover: target_ctx.user_id,
            scene: scene_id,
            end_ms: now + 3_600_000,
            frame: Arc::new(target_frame),
        },
    )
    .await;

    let frame = ServerMsg::MoveStream(MoveStreamReply {
        request_id: crate::test_ids::test_uuid(1),
        token_id: crate::test_ids::test_uuid(2),
        mover: crate::test_ids::test_uuid(0xAABB),
        scene: scene_id,
        start_server_ms: now as f64,
        duration_ms: 400.0,
        stop: [250.0, 50.0],
        samples: vec![
            PosSample {
                t_ms: 0.0,
                pos: [150.0, 50.0],
            },
            PosSample {
                t_ms: 200.0,
                pos: [250.0, 50.0],
            },
        ],
        mover_light: None,
        mover_vision: None,
        cost: Some(2.0),
        truncated: Some(false),
    });
    let out = clip_move_stream(
        &frame,
        &gm_ctx,
        Some(target_ctx),
        &room,
        &WorldCapDefaults::default(),
    )
    .await
    .expect("no applicable timeline → full GM stream, not suppression");
    let ServerMsg::MoveStream(MoveStreamReply { samples, cost, .. }) = out else {
        panic!()
    };
    assert_eq!(samples.len(), 2, "full stream: both samples pass through");
    assert_eq!(cost, Some(2.0), "full GM stream discloses the true cost");
}

/// A `Sink<Message>` that collects every sent frame into a `Vec`, for tests that inspect
/// serialized output directly rather than driving a real socket.
struct CollectingSink(Vec<Message>);
impl futures_util::Sink<Message> for CollectingSink {
    type Error = std::convert::Infallible;
    fn poll_ready(
        self: std::pin::Pin<&mut Self>,
        _cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), Self::Error>> {
        std::task::Poll::Ready(Ok(()))
    }
    fn start_send(self: std::pin::Pin<&mut Self>, item: Message) -> Result<(), Self::Error> {
        self.get_mut().0.push(item);
        Ok(())
    }
    fn poll_flush(
        self: std::pin::Pin<&mut Self>,
        _cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), Self::Error>> {
        std::task::Poll::Ready(Ok(()))
    }
    fn poll_close(
        self: std::pin::Pin<&mut Self>,
        _cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), Self::Error>> {
        std::task::Poll::Ready(Ok(()))
    }
}

#[tokio::test]
async fn e2e_replay_redacts_a_field_that_was_gm_only_at_commit_after_the_override_is_later_widened()
{
    // A field hidden (GmOnly) across several historical writes, then WIDENED to fully
    // public in a LATER command, must still redact its intermediate historical values on
    // replay — reading the current value as public does not make its whole secret evolution
    // public. This is the discriminating shape: by the time redaction runs, hidden_current
    // is EMPTY (the override was widened), so ONLY hidden_commit (the commit-time override
    // set) keeps the historical value hidden; an implementation that redacted against current
    // policy alone would leak it here.
    use crate::data::command::{FieldChange, Operation};
    use crate::data::document::{DocRole, PermissionSet, WorldRole};
    use crate::data::membership::PermissionContext;
    use crate::data::sqlite::SqliteRepository;

    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let gm = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let player = repo
        .create_user("pl", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = repo.create_world_owned("W", gm, 0).await.unwrap();
    repo.add_member(w.id, player, WorldRole::Player)
        .await
        .unwrap();
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };

    let mut perms = PermissionSet {
        default: DocRole::Observer,
        ..Default::default()
    };
    perms.property_overrides.insert(
        "/system/secret".into(),
        crate::data::document::Visibility::GmOnly,
    );
    let mut d = crate::data::document::tests::world_scoped_doc(w.id, Uuid::new_v4(), "actor");
    d.permissions = perms;
    d.system = serde_json::json!({ "secret": "S0" });
    let doc_id = d.id;
    repo.apply_intent(
        &gm_ctx,
        w.id,
        vec![Operation::Create { doc: d }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Historical, intermediate value — GmOnly at commit — this is the value that must
    // never reach the player, at any resync, no matter how the override later changes.
    repo.apply_intent(
        &gm_ctx,
        w.id,
        vec![Operation::Update {
            doc_id,
            changes: vec![FieldChange {
                remove: false,
                path: "/system/secret".into(),
                old: serde_json::json!("S0"),
                new: serde_json::json!("S1_NEVER_RELEASED"),
            }],
        }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // The GM later widens the override to All — the CURRENT value becomes public, but the
    // historical S1_NEVER_RELEASED value must remain hidden on replay.
    repo.apply_intent(
        &gm_ctx,
        w.id,
        vec![Operation::Update {
            doc_id,
            changes: vec![FieldChange {
                remove: false,
                path: "/permissions/property_overrides/~1system~1secret".into(),
                old: serde_json::json!("gm_only"),
                new: serde_json::json!("all"),
            }],
        }],
        2,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let reg = crate::ws::room::RoomRegistry::new();
    let room = reg.get_or_create(&repo, w.id).await.unwrap().unwrap();
    let frames = room.resync_range(&repo, 1).await.unwrap();
    let player_ctx = PermissionContext {
        user_id: player,
        world_role: WorldRole::Player,
    };
    let world_defaults = crate::data::document::WorldCapDefaults::default();
    let mut sink = CollectingSink(Vec::new());
    for f in &frames {
        send_room_event(&mut sink, &repo, &room, &player_ctx, &world_defaults, f)
            .await
            .unwrap();
    }
    let mut saw_the_permission_widening_op = false;
    for msg in &sink.0 {
        let text = match msg {
            Message::Text(t) => t.as_str(),
            _ => continue,
        };
        let v: serde_json::Value = serde_json::from_str(text).unwrap();
        if v["type"] != "event" {
            continue;
        }
        for op in v["command"]["ops"].as_array().unwrap() {
            if op["op"] != "update" {
                continue;
            }
            for ch in op["changes"].as_array().unwrap() {
                if ch["path"] == "/permissions/property_overrides/~1system~1secret" {
                    saw_the_permission_widening_op = true;
                }
                assert_ne!(
                    ch["new"], "S1_NEVER_RELEASED",
                    "a value that was GmOnly at commit must stay hidden even after the \
                     override is later widened to All"
                );
            }
        }
    }
    assert!(
        saw_the_permission_widening_op,
        "sanity check: the widening command itself must be visible to the player \
         (only the earlier GmOnly value must stay hidden)"
    );
}

/// A floor a player cannot currently see still remembers what THAT floor's tokens saw — but
/// the wire payload never restates a floor the client is not rendering: accumulation keys on
/// each `lit` group's own level, emission on the connection's viewed level only.
#[tokio::test]
async fn enrich_accumulates_every_source_level_but_emits_only_the_viewed_level() {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let world = crate::test_ids::test_uuid(1);
    let scene = crate::test_ids::test_uuid(10);
    let user = crate::test_ids::test_uuid(20);
    let grid = std::collections::HashMap::from([(scene, 100.0)]);
    let grid_shapes = square_grid_shapes(&grid);
    let fog_pooling: std::collections::HashMap<Uuid, crate::data::engine::FogPooling> =
        std::collections::HashMap::new();

    // Two lit groups: a floor-1 source sees cell (0,0); a floor-2 source sees cell (5,5).
    let mut payload = json!({
        "mode": "masked",
        "lit": [
            { "scene": scene, "level": "l1", "cell": 100.0, "cells": [0, 0, 0, 0, -1] },
            { "scene": scene, "level": "l2", "cell": 100.0, "cells": [5, 5, 0, 0, -1] }
        ]
    });
    // The connection VIEWS l1: floor-2 memory grows but is not restated on the wire.
    enrich_vision_explored(
        &mut payload,
        ExploredCtx {
            grid: &grid,
            grid_shapes: &grid_shapes,
            fog_pooling: &fog_pooling,
            repo: &repo,
            world,
            user,
        },
        "l1",
        true,
    )
    .await;
    let emitted = payload["explored"].as_array().unwrap();
    assert_eq!(
        emitted.len(),
        1,
        "only the viewed level's memory is emitted"
    );
    assert_eq!(emitted[0]["level"], json!("l1"));
    assert_eq!(
        emitted[0]["cells"].as_array().unwrap().len(),
        2,
        "the l1 cell (x,y pair)"
    );
    let l2_stored = crate::scene::explored::ExploredSet::from_bytes(
        &repo.get_explored(scene, "l2", user).await.unwrap().unwrap(),
        crate::scene::GridKind::Square,
    );
    assert_eq!(
        l2_stored.len(),
        1,
        "the floor-2 accumulation happened even though it was not sent"
    );
    // Viewing l2 restates that memory (and only it).
    enrich_vision_explored(
        &mut payload,
        ExploredCtx {
            grid: &grid,
            grid_shapes: &grid_shapes,
            fog_pooling: &fog_pooling,
            repo: &repo,
            world,
            user,
        },
        "l2",
        true,
    )
    .await;
    let emitted = payload["explored"].as_array().unwrap();
    assert_eq!(emitted.len(), 1);
    assert_eq!(emitted[0]["level"], json!("l2"));
    assert_eq!(emitted[0]["cells"].as_array().unwrap().len(), 2);
}

/// A scene resolved to `FogPooling::Shared` reads/writes the reserved `Uuid::nil()` bucket, not
/// the recipient's own `user` id — `enrich_vision_explored` never persists under `user` once
/// pooling is on.
#[tokio::test]
async fn enrich_vision_explored_reads_the_shared_bucket_when_scene_is_pooled() {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let world = crate::test_ids::test_uuid(1);
    let scene = crate::test_ids::test_uuid(10);
    let user = crate::test_ids::test_uuid(20);
    let grid = std::collections::HashMap::from([(scene, 100.0)]);
    let grid_shapes = square_grid_shapes(&grid);
    let fog_pooling =
        std::collections::HashMap::from([(scene, crate::data::engine::FogPooling::Shared)]);

    let mut payload = json!({
        "mode": "masked",
        "lit": [{ "scene": scene, "cell": 100.0, "cells": [0, 0, 0, 0, -1] }]
    });
    enrich_vision_explored(
        &mut payload,
        ExploredCtx {
            grid: &grid,
            grid_shapes: &grid_shapes,
            fog_pooling: &fog_pooling,
            repo: &repo,
            world,
            user,
        },
        "",
        true,
    )
    .await;

    assert!(
        repo.get_explored(scene, "", user).await.unwrap().is_none(),
        "pooled mode must not write under the real user id"
    );
    let pooled = crate::scene::explored::ExploredSet::from_bytes(
        &repo
            .get_explored(scene, "", uuid::Uuid::nil())
            .await
            .unwrap()
            .unwrap(),
        crate::scene::GridKind::Square,
    );
    assert_eq!(
        pooled.len(),
        1,
        "the visible cell landed in the nil-sentinel bucket"
    );
}

/// Absent from `fog_pooling` (or explicitly `Individual`) keys the bucket by the recipient's own
/// `user` id.
#[tokio::test]
async fn enrich_vision_explored_reads_the_individual_bucket_by_default() {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let world = crate::test_ids::test_uuid(1);
    let scene = crate::test_ids::test_uuid(10);
    let user = crate::test_ids::test_uuid(20);
    let grid = std::collections::HashMap::from([(scene, 100.0)]);
    let grid_shapes = square_grid_shapes(&grid);
    // No entry for `scene`: `enrich_vision_explored` must fall back to `Individual`.
    let fog_pooling: std::collections::HashMap<Uuid, crate::data::engine::FogPooling> =
        std::collections::HashMap::new();

    let mut payload = json!({
        "mode": "masked",
        "lit": [{ "scene": scene, "cell": 100.0, "cells": [0, 0, 0, 0, -1] }]
    });
    enrich_vision_explored(
        &mut payload,
        ExploredCtx {
            grid: &grid,
            grid_shapes: &grid_shapes,
            fog_pooling: &fog_pooling,
            repo: &repo,
            world,
            user,
        },
        "",
        true,
    )
    .await;

    assert!(
        repo.get_explored(scene, "", uuid::Uuid::nil())
            .await
            .unwrap()
            .is_none(),
        "individual mode must not write under the nil sentinel"
    );
    let stored = crate::scene::explored::ExploredSet::from_bytes(
        &repo.get_explored(scene, "", user).await.unwrap().unwrap(),
        crate::scene::GridKind::Square,
    );
    assert_eq!(stored.len(), 1);
}

/// The end-to-end pin: two distinct real users produce IDENTICAL `explored` WIRE PAYLOADS for
/// the same pooled scene, because both keyed reads resolve to the same nil-sentinel bucket. A and
/// B explore DIFFERENT cells so a broken (per-user) keying would leave each seeing only their own
/// cell -- a same-cell setup would coincidentally match even when broken, since it discloses
/// nothing about whose bucket the read actually came from. B's call happens second (folding in A's
/// cell via the shared bucket), then A re-queries so both comparisons happen after the same writes
/// have landed; the assertion compares the WIRE payloads themselves, not just repository state.
#[tokio::test]
async fn two_different_users_see_the_same_explored_set_under_shared_pooling() {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let world = crate::test_ids::test_uuid(1);
    let scene = crate::test_ids::test_uuid(10);
    let user_a = crate::test_ids::test_uuid(20);
    let user_b = crate::test_ids::test_uuid(21);
    let grid = std::collections::HashMap::from([(scene, 100.0)]);
    let grid_shapes = square_grid_shapes(&grid);
    let fog_pooling =
        std::collections::HashMap::from([(scene, crate::data::engine::FogPooling::Shared)]);
    let ctx = |user: Uuid| ExploredCtx {
        grid: &grid,
        grid_shapes: &grid_shapes,
        fog_pooling: &fog_pooling,
        repo: &repo,
        world,
        user,
    };

    // User A explores cell (0,0).
    let mut payload_a = json!({
        "mode": "masked",
        "lit": [{ "scene": scene, "cell": 100.0, "cells": [0, 0, 0, 0, -1] }]
    });
    enrich_vision_explored(&mut payload_a, ctx(user_a), "", true).await;

    // User B explores a DIFFERENT cell, (1,1).
    let mut payload_b = json!({
        "mode": "masked",
        "lit": [{ "scene": scene, "cell": 100.0, "cells": [1, 1, 0, 0, -1] }]
    });
    enrich_vision_explored(&mut payload_b, ctx(user_b), "", true).await;

    // A re-checks with no NEW cell (re-lighting its own already-explored (0,0)) so its second
    // payload reflects the bucket as it stands after B's write too.
    let mut payload_a2 = json!({
        "mode": "masked",
        "lit": [{ "scene": scene, "cell": 100.0, "cells": [0, 0, 0, 0, -1] }]
    });
    enrich_vision_explored(&mut payload_a2, ctx(user_a), "", true).await;

    // The actual property under test: A's post-write view and B's own emitted view are
    // byte-identical wire frames, each containing BOTH cells -- proof both reads/writes landed
    // in the one shared bucket rather than two independent per-user buckets that coincidentally
    // agree.
    assert_eq!(
        payload_a2["explored"], payload_b["explored"],
        "two distinct users on a Shared-pooling scene must receive identical `explored` wire \
         payloads, not merely agree on repository state"
    );
    assert_eq!(
        payload_b["explored"][0]["cells"].as_array().unwrap().len(),
        4,
        "the shared bucket must contain both users' cells: (0,0) and (1,1)"
    );

    let pool_view = crate::scene::explored::ExploredSet::from_bytes(
        &repo
            .get_explored(scene, "", uuid::Uuid::nil())
            .await
            .unwrap()
            .unwrap(),
        crate::scene::GridKind::Square,
    );
    assert_eq!(pool_view.len(), 2);
    assert!(
        repo.get_explored(scene, "", user_a)
            .await
            .unwrap()
            .is_none(),
        "user A's own id must hold no separate row once pooled"
    );
    assert!(
        repo.get_explored(scene, "", user_b)
            .await
            .unwrap()
            .is_none(),
        "user B's own id must hold no separate row once pooled"
    );
}

/// Flipping the mode does not delete or merge existing rows: the old per-user row survives
/// under the old key, invisible while `Shared`, and reappears unchanged if flipped back.
#[tokio::test]
async fn flipping_pooling_mode_does_not_delete_or_merge_existing_rows() {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let world = crate::test_ids::test_uuid(1);
    let scene = crate::test_ids::test_uuid(10);
    let user = crate::test_ids::test_uuid(20);

    // Seed an individual-mode row directly (as if explored before any mode flip).
    let mut individual = crate::scene::explored::ExploredSet::new();
    individual.mark_cells([(0, 0)]);
    repo.set_explored(
        world,
        scene,
        "",
        user,
        &individual.to_bytes(crate::scene::GridKind::Square),
    )
    .await
    .unwrap();

    let grid = std::collections::HashMap::from([(scene, 100.0)]);
    let grid_shapes = square_grid_shapes(&grid);
    let shared =
        std::collections::HashMap::from([(scene, crate::data::engine::FogPooling::Shared)]);

    // Flip to Shared and explore a different cell -- writes land in the nil bucket, the
    // individual row is left untouched.
    let mut payload = json!({
        "mode": "masked",
        "lit": [{ "scene": scene, "cell": 100.0, "cells": [5, 5, 0, 0, -1] }]
    });
    enrich_vision_explored(
        &mut payload,
        ExploredCtx {
            grid: &grid,
            grid_shapes: &grid_shapes,
            fog_pooling: &shared,
            repo: &repo,
            world,
            user,
        },
        "",
        true,
    )
    .await;

    let old_individual_row = crate::scene::explored::ExploredSet::from_bytes(
        &repo.get_explored(scene, "", user).await.unwrap().unwrap(),
        crate::scene::GridKind::Square,
    );
    assert_eq!(
        old_individual_row.len(),
        1,
        "the pre-flip individual row is neither deleted nor merged into"
    );
    assert!(old_individual_row.contains((0, 0)));
    assert!(
        !old_individual_row.contains((5, 5)),
        "the Shared-mode write did not land in the individual row"
    );

    let shared_row = crate::scene::explored::ExploredSet::from_bytes(
        &repo
            .get_explored(scene, "", uuid::Uuid::nil())
            .await
            .unwrap()
            .unwrap(),
        crate::scene::GridKind::Square,
    );
    assert!(shared_row.contains((5, 5)));
    assert!(
        !shared_row.contains((0, 0)),
        "the shared bucket starts empty; nothing was migrated into it"
    );
}

#[test]
fn ws_max_message_bytes_exceeds_the_largest_admissible_intent_and_stays_under_the_upload_limit() {
    // The cap must admit the sizing assumption it was derived from -- MAX_INTENT_DOCS
    // documents each at their full three-block size -- with room to spare for JSON
    // structural overhead (which the derivation's own +64 KiB accounts for).
    let largest_admissible_intent = MAX_INTENT_DOCS * 3 * MAX_DOCUMENT_BLOCK_BYTES;
    assert!(
        WS_MAX_MESSAGE_BYTES > largest_admissible_intent,
        "cap {WS_MAX_MESSAGE_BYTES} must exceed the largest admissible intent payload {largest_admissible_intent}"
    );
    // A WS frame must never be a viable substitute for the HTTP asset-upload path --
    // well below `config::Config::default().upload_max_bytes` (25 MiB).
    let upload_max_bytes = crate::config::Config::default().upload_max_bytes as usize;
    assert!(
        WS_MAX_MESSAGE_BYTES < upload_max_bytes,
        "cap {WS_MAX_MESSAGE_BYTES} must stay well below the HTTP upload limit {upload_max_bytes}"
    );
}

/// Every pathfinder failure reaches the wire through one conversion, and each variant keeps its own
/// typed reason and presentable text.
#[test]
fn path_fail_converts_to_its_wire_reason() {
    use crate::scene::pathfinding::PathFail;
    let cases = [
        (
            PathFail::Invalid,
            PathErrorReason::Invalid,
            "invalid request",
        ),
        (
            PathFail::Unreachable,
            PathErrorReason::Unreachable,
            "unreachable",
        ),
        (
            PathFail::Exceeded,
            PathErrorReason::Exceeded,
            "search exceeded",
        ),
    ];
    for (fail, reason, text) in cases {
        let converted = PathErrorReason::from(fail);
        assert_eq!(converted, reason);
        let ServerMsg::PathError {
            message,
            reason: carried,
            ..
        } = path_error(Uuid::nil(), converted)
        else {
            panic!("path_error must build a PathError");
        };
        assert_eq!(carried, reason);
        assert_eq!(message, text);
    }
}
