//! These tests check that a connection stops acting on a role it no longer has, however the
//! eviction frame travels: a frame the egress task never read, and a frame sent before the
//! connection subscribed to the room.

use std::time::Duration;

use super::*;

/// A started egress loop over a credit-gated sink.
struct Started {
    /// The egress task.
    egress: tokio::task::JoinHandle<()>,
    /// Permits the sink spends, one per accepted frame.
    credits: Arc<Semaphore>,
    /// The room the connection joined.
    room: Arc<crate::ws::room::Room>,
    /// The connected user.
    user: Uuid,
    /// Held so the loop does not end because its ingress channel closed.
    _etx: mpsc::Sender<Egress>,
    /// Held so the sink's receiving side stays open.
    _out: mpsc::UnboundedReceiver<Message>,
}

/// Joins a player to a room of broadcast capacity `capacity`. `revoke_before_subscribe` evicts the
/// player after the epoch is read and before the room is subscribed, the order a join that
/// races an eviction takes. The Welcome is drained, so the sink has no credit left.
async fn start(capacity: usize, revoke_before_subscribe: bool) -> Started {
    use crate::data::document::WorldRole;

    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let gm = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let user = repo
        .create_user("player", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", gm, 0).await.unwrap();
    repo.upsert_member(world.id, user, WorldRole::Player)
        .await
        .unwrap();
    let reg = crate::ws::room::RoomRegistry::with_capacity(capacity);
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let joined_epoch = room.eviction_epoch(user);
    let ctx = PermissionContext {
        user_id: user,
        world_role: WorldRole::Player,
    };
    if revoke_before_subscribe {
        room.revoke(user, None);
    }
    let (rx, current_seq) = room.subscribe();
    let credits = Arc::new(Semaphore::new(1));
    let (out_tx, mut out) = mpsc::unbounded_channel::<Message>();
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
            room: room.clone(),
            repo: repo.clone(),
            ctx,
            joined_epoch,
            current_seq,
            modules_dir: std::path::PathBuf::from("nonexistent-modules-dir-for-eviction-test"),
            module_scan_cache: Arc::new(crate::modules::ModuleScanCache::new()),
            keeps_deleted_files: true,
            shutdown: never_shuts_down(),
            last_activity: fresh_last_activity(),
        },
    ));
    let welcome = tokio::time::timeout(Duration::from_secs(5), out.recv())
        .await
        .expect("egress did not emit Welcome")
        .expect("egress sink closed before Welcome");
    assert!(msg_text(&welcome).contains("welcome"));
    Started {
        egress,
        credits,
        room,
        user,
        _etx: etx,
        _out: out,
    }
}

/// An eviction the egress task never read, because the broadcast ring overflowed while it was
/// parked on a send, still ends the connection once it can read again.
#[tokio::test]
async fn timed_a_dropped_eviction_frame_still_ends_the_connection() {
    let mut s = start(8, false).await;
    // The first frame parks the egress on its send (no credit left).
    s.room.broadcast_aux(ServerMsg::Ping);
    tokio::time::sleep(Duration::from_millis(200)).await;
    s.room.revoke(s.user, None);
    // Far more frames than the ring holds: the eviction frame is overwritten before it is read.
    for _ in 0..30 {
        s.room.broadcast_aux(ServerMsg::Ping);
    }
    s.credits.add_permits(1000);
    tokio::time::timeout(Duration::from_secs(5), &mut s.egress)
        .await
        .expect("a connection that lost its eviction frame kept its role")
        .unwrap();
}

/// An eviction sent after the connection read its role and before it subscribed to the room
/// ends the connection although no frame for it ever arrives.
#[tokio::test]
async fn timed_an_eviction_sent_before_the_subscribe_still_ends_the_connection() {
    let mut s = start(8, true).await;
    tokio::time::timeout(Duration::from_secs(5), &mut s.egress)
        .await
        .expect("a connection that joined during an eviction kept its role")
        .unwrap();
}

/// Another user's eviction leaves this connection open.
#[tokio::test]
async fn timed_an_eviction_of_another_user_leaves_the_connection_open() {
    let s = start(8, false).await;
    s.room.revoke(Uuid::new_v4(), None);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!s.egress.is_finished(), "another user's eviction ended it");
    s.egress.abort();
}
