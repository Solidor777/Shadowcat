//! Tests of the key form and of a call that loses its caller.

use std::future::Future;
use std::sync::Arc;

use serde_json::{json, Value};
use uuid::Uuid;

use super::keys::{matches, mint, parse};
use super::session::AgentSession;
use super::tools::{answer, call_tool};
use crate::auth::role::ServerRole;
use crate::data::repository::Repository;
use crate::data::sqlite::SqliteRepository;
use crate::http::AppState;
use crate::ws::room::Room;
use crate::ws::test_support::app_state;

#[test]
fn a_minted_key_parses_back_to_its_id_and_matches_its_hash() {
    let new = mint();
    let (id, secret) = parse(&new.key).expect("a minted key parses");
    assert_eq!(id, new.id);
    assert!(matches(secret, &new.secret_hash));
    assert!(!matches(&"0".repeat(64), &new.secret_hash));
}

#[test]
fn only_the_minted_form_parses() {
    let key = mint().key;
    let longer = format!("{key}0");
    let bare = key.trim_start_matches("sck_");
    let upper = key.to_uppercase();
    let wrong = [
        "",
        "sck_",
        "sck__",
        bare,
        &longer,
        &key[..key.len() - 1],
        &upper,
    ];
    for text in wrong {
        assert!(parse(text).is_none(), "{text} is not a key");
    }
}

/// A program at work in a world.
struct Fixture {
    /// The number of the world's newest change when the test begins.
    start: i64,
    repo: Arc<SqliteRepository>,
    state: AppState,
    world: Uuid,
    key: Uuid,
    room: Arc<Room>,
    session: Arc<AgentSession>,
}

impl Fixture {
    async fn new() -> Self {
        let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
        let user = ServerRole::User;
        let gm = repo.create_user("gm", None, user, 0).await.unwrap();
        let world = repo.create_world_owned("w", gm, 0).await.unwrap().id;
        let state = app_state(repo.clone());
        let key = Uuid::new_v4();
        let rooms = &state.ws.rooms;
        let entered = rooms.enter_agent(repo.as_ref(), world, key, gm, 0).await;
        let (room, session, _) = entered.unwrap().unwrap();
        Self {
            start: 0,
            repo,
            state,
            world,
            key,
            room,
            session,
        }
    }

    /// A program whose first call is done, and with it the settings of the world.
    async fn at_work() -> Self {
        let mut f = Self::new().await;
        let find = json!({ "query": "x", "limit": 5 });
        let found = call_tool(&f.state, &f.session, "search", find).await;
        assert!(found.is_ok());
        f.start = f.room.current_seq();
        f
    }

    /// The input of an `intent` that makes the document `id`.
    fn new_item(&self, id: Uuid) -> Value {
        let doc = json!({
            "id": id,
            "scope": { "kind": "world", "world_id": self.world },
            "doc_type": "item",
            "schema_version": 1,
            "system": {},
            "created_at": 0,
            "updated_at": 0,
        });
        json!({ "ops": [{ "op": "create", "doc": doc }] })
    }

    /// Runs `call` until the document `id` is stored. The call must not end before. The room's scene
    /// has to be held by a reader, so that the change is stored and the room cannot be told yet.
    async fn until_stored(&self, id: Uuid, call: &mut (impl Future + Unpin)) {
        let stored = async {
            for _ in 0..10_000 {
                if self.repo.get_document(id).await.unwrap().is_some() {
                    return;
                }
            }
            panic!("the change was never stored");
        };
        tokio::select! {
            _ = call => panic!("the call did not wait"),
            () = stored => {}
        }
        assert_eq!(
            self.room.current_seq(),
            self.start,
            "the room has not been told"
        );
    }
}

#[tokio::test]
async fn a_change_finishes_after_the_program_hangs_up() {
    let f = Fixture::at_work().await;
    let id = Uuid::new_v4();
    let held = f.room.scene().read().await;
    let mut call = Box::pin(call_tool(&f.state, &f.session, "intent", f.new_item(id)));
    f.until_stored(id, &mut call).await;
    drop(call);

    let (mut events, _) = f.room.subscribe();
    drop(held);
    for _ in 0..1_000 {
        tokio::task::yield_now().await;
    }
    assert!(events.try_recv().is_ok(), "the change stopped half way");
    assert_eq!(f.room.current_seq(), f.start + 1);
}

/// The key is checked when a request begins, and its body can arrive much later.
#[tokio::test]
async fn a_call_after_the_key_was_revoked_does_nothing() {
    let f = Fixture::new().await;
    let kept = Uuid::new_v4();
    f.session.keep_answer(kept, "a long answer".into());
    let rest = || json!({ "call_id": kept, "offset": 2 });
    let read = answer(&f.state, &f.session, "read_rest", rest()).await;
    assert_eq!(read.unwrap().0, "long answer");

    f.state.ws.rooms.end_agent_key(f.key);
    let id = Uuid::new_v4();
    let refused = call_tool(&f.state, &f.session, "intent", f.new_item(id)).await;
    assert_eq!(refused.unwrap_err().reason, "forbidden");
    assert!(f.repo.get_document(id).await.unwrap().is_none());
    let read = answer(&f.state, &f.session, "read_rest", rest()).await;
    assert_eq!(read.unwrap_err().reason, "forbidden");
}

#[tokio::test]
async fn a_call_whose_key_was_revoked_meanwhile_gets_no_answer() {
    let f = Fixture::at_work().await;
    let id = Uuid::new_v4();
    let held = f.room.scene().read().await;
    let mut call = Box::pin(call_tool(&f.state, &f.session, "intent", f.new_item(id)));
    f.until_stored(id, &mut call).await;
    f.state.ws.rooms.end_agent_key(f.key);
    drop(held);
    assert_eq!(call.await.unwrap_err().reason, "forbidden");
}

/// A browser's connection handles one message after another, and so does a key.
#[tokio::test]
async fn the_calls_of_a_key_run_one_after_another() {
    let f = Fixture::at_work().await;
    let id = Uuid::new_v4();
    let held = f.room.scene().read().await;
    let mut first = Box::pin(call_tool(&f.state, &f.session, "intent", f.new_item(id)));
    f.until_stored(id, &mut first).await;

    let find = json!({ "query": "x", "limit": 5 });
    let mut second = Box::pin(call_tool(&f.state, &f.session, "search", find));
    // Waiting for news takes no turn: it begins after the search and is done before it. It asks for
    // what follows the stored one: showing that one would wait for the scene.
    let news = call_tool(
        &f.state,
        &f.session,
        "events_wait",
        json!({ "after_seq": f.start + 1 }),
    );
    tokio::select! {
        biased;
        _ = &mut second => panic!("two calls ran at once"),
        news = news => assert!(news.is_ok()),
    }
    drop(held);
    assert!(first.await.is_ok());
    assert!(second.await.is_ok());
}

/// A change is stored a moment before the room counts it.
#[tokio::test]
async fn a_change_the_room_has_not_counted_yet_is_no_gap() {
    let f = Fixture::at_work().await;
    let id = Uuid::new_v4();
    let held = f.room.scene().read().await;
    let mut call = Box::pin(call_tool(&f.state, &f.session, "intent", f.new_item(id)));
    f.until_stored(id, &mut call).await;

    let after = |seq: i64| {
        let input = json!({ "after_seq": seq });
        let page = call_tool(&f.state, &f.session, "events_wait", input);
        async { page.await.unwrap().data.unwrap() }
    };
    let known = after(f.start + 1).await;
    assert_eq!(
        (&known["gap"], &known["current_seq"]),
        (&json!(false), &json!(f.start + 1))
    );
    assert_eq!(after(f.start + 2).await["gap"], true);
    drop(held);
    assert!(call.await.is_ok());
}

/// A world last opened by an older server lacks settings documents until somebody comes in.
#[tokio::test]
async fn the_first_call_completes_the_settings_and_does_not_name_them() {
    let f = Fixture::new().await;
    let made = call_tool(&f.state, &f.session, "intent", f.new_item(Uuid::new_v4())).await;
    let made = made.unwrap().commands;
    assert_eq!(made.len(), 1, "only what the program asked for");
    assert_eq!(made[0].seq, 2, "the settings came first");
    let kinds = f.repo.query_documents_by_types(f.world, &["audio-state"]);
    assert_eq!(kinds.await.unwrap().len(), 1);
}

/// A page takes many reads of the store, which the people at the table wait for.
#[tokio::test]
async fn the_pages_of_a_key_are_read_one_after_another() {
    let f = Fixture::at_work().await;
    let held = f.room.scene().write().await;
    let after = |seq: i64| json!({ "after_seq": seq });
    // Showing a change needs the scene; there is nothing to show after the newest one.
    let mut first = Box::pin(call_tool(&f.state, &f.session, "events_wait", after(0)));
    let mut second = Box::pin(call_tool(
        &f.state,
        &f.session,
        "events_wait",
        after(f.start),
    ));
    let others = async {
        for _ in 0..1_000 {
            f.repo.newest_event(f.world).await.unwrap();
        }
    };
    tokio::select! {
        biased;
        _ = &mut first => panic!("the first page did not wait for the scene"),
        _ = &mut second => panic!("two pages were read at once"),
        () = others => {}
    }
    drop(held);
    assert!(first.await.is_ok());
    assert!(second.await.is_ok());
}
