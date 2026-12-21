use futures_util::FutureExt;

use super::*;
use crate::auth::role::ServerRole;
use crate::data::sqlite::SqliteRepository;
use crate::ws::protocol::{EvictionReason, ServerMsg};
use crate::ws::room::{Room, RoomEvent};

/// A world with its GM, and the rooms.
struct Fixture {
    repo: SqliteRepository,
    rooms: RoomRegistry,
    world: Uuid,
    gm: Uuid,
}

impl Fixture {
    async fn new() -> Self {
        let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
        let user = ServerRole::User;
        let gm = repo.create_user("gm", None, user, 0).await.unwrap();
        let world = repo.create_world_owned("w", gm, 0).await.unwrap().id;
        Self {
            repo,
            rooms: RoomRegistry::new(),
            world,
            gm,
        }
    }

    /// A call of `key` at `now`: the room and the session.
    async fn call(&self, key: Uuid, now: i64) -> (Arc<Room>, Arc<AgentSession>) {
        let entered = self
            .rooms
            .enter_agent(&self.repo, self.world, key, self.gm, now)
            .await;
        let (room, session, _) = entered.unwrap().unwrap();
        (room, session)
    }
}

/// Whether `session` has ended.
fn is_over(session: &AgentSession) -> bool {
    session.ended().now_or_never().is_some()
}

#[tokio::test]
async fn a_session_ends_after_ten_idle_minutes() {
    let f = Fixture::new().await;
    let key = Uuid::new_v4();
    let (room, first) = f.call(key, 0).await;
    let (_, again) = f.call(key, 1_000).await;
    assert!(Arc::ptr_eq(&first, &again), "one session per key");
    drop(again);

    // A call that is still running holds the session.
    f.rooms.end_idle_agents(1_000 + IDLE_MS);
    assert!(!is_over(&first));
    let watch = first.ended.subscribe();
    drop(first);

    f.rooms.end_idle_agents(1_000 + 2 * IDLE_MS - 1);
    assert_eq!(room.agents_online(), [f.gm]);
    f.rooms.end_idle_agents(1_000 + 2 * IDLE_MS);
    assert!(room.agents_online().is_empty());
    assert!(*watch.borrow());
}

#[tokio::test]
async fn revoking_the_key_ends_the_session() {
    let f = Fixture::new().await;
    let (key, other) = (Uuid::new_v4(), Uuid::new_v4());
    let (_, session) = f.call(key, 0).await;
    let (_, others) = f.call(other, 0).await;
    f.rooms.end_agent_key(key);
    assert!(is_over(&session));
    assert!(!is_over(&others));
}

#[tokio::test]
async fn an_eviction_ends_the_sessions_of_the_user() {
    let f = Fixture::new().await;
    let key = Uuid::new_v4();

    let (_, session) = f.call(key, 0).await;
    let reason = EvictionReason::RoleChanged;
    f.rooms.evict_member(f.world, Uuid::new_v4(), reason);
    assert!(!is_over(&session), "somebody else was evicted");
    f.rooms.evict_member(f.world, f.gm, reason);
    assert!(is_over(&session));
    assert!(f.rooms.get(f.world).is_none(), "nobody is left in the room");

    let (_, session) = f.call(key, 0).await;
    f.rooms.evict_user(f.gm);
    assert!(is_over(&session));

    let (_, session) = f.call(key, 0).await;
    f.rooms.begin_delete(f.world).unwrap().evict_all();
    assert!(is_over(&session));
}

#[tokio::test]
async fn a_room_stays_while_a_program_works_in_it() {
    let f = Fixture::new().await;
    let key = Uuid::new_v4();
    let (room, _) = f.call(key, 0).await;
    f.rooms.reap_if_empty(f.world);
    assert!(Arc::ptr_eq(&f.rooms.get(f.world).unwrap(), &room));
    f.rooms.end_agent_key(key);
    assert!(f.rooms.get(f.world).is_none());

    let (room, _) = f.call(key, 0).await;
    let connections = &room.stats.connections;
    connections.fetch_add(1, Ordering::AcqRel);
    f.rooms.end_agent_key(key);
    assert!(f.rooms.get(f.world).is_some(), "a browser is still there");
}

#[tokio::test]
async fn an_agent_does_not_make_its_gm_online() {
    let f = Fixture::new().await;
    let room = f.rooms.get_or_create(&f.repo, f.world).await;
    let room = room.unwrap().unwrap();
    let (mut frames, _) = room.subscribe();
    let (one, two) = (Uuid::new_v4(), Uuid::new_v4());
    f.call(one, 0).await;
    f.call(two, 0).await;
    assert!(room.presence_online().is_empty());
    assert_eq!(room.agents_online(), [f.gm]);
    room.stats.connections.fetch_add(1, Ordering::AcqRel);
    f.rooms.end_agent_key(one);
    f.rooms.end_agent_key(two);

    // One mark for the user, whatever the number of their programs, and no `Presence`.
    let mut told = Vec::new();
    while let Ok(RoomEvent::Other(frame)) = frames.try_recv() {
        let ServerMsg::AgentPresence(change) = frame.as_ref() else {
            panic!("unexpected frame: {frame:?}");
        };
        assert_eq!(change.user, f.gm);
        told.push(change.connected);
    }
    assert_eq!(told, [true, false]);
}

#[test]
fn long_answers_are_kept_up_to_a_total_size() {
    let session = AgentSession::new(Uuid::nil(), Uuid::nil(), Uuid::nil(), 0);
    let ids: Vec<Uuid> = (0..6).map(|_| Uuid::new_v4()).collect();
    let kept = |id: Uuid| session.kept_answer(id).is_some();
    for id in &ids[..5] {
        session.keep_answer(*id, "short".into());
    }
    assert!(!kept(ids[0]), "only the last four are kept");
    assert!(kept(ids[1]));

    // The newest is kept whatever its size: the program has just been told to read the rest of it.
    session.keep_answer(ids[5], "x".repeat(KEPT_BYTES + 1).into());
    assert!(kept(ids[5]));
    assert!(!kept(ids[4]));
}
