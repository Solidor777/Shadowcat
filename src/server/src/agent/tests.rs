//! Tests of the key form and of a call that loses its caller.

use std::sync::Arc;

use serde_json::json;
use uuid::Uuid;

use super::keys::{matches, mint, parse};
use super::tools::call_tool;
use crate::auth::role::ServerRole;
use crate::data::repository::Repository;
use crate::data::sqlite::SqliteRepository;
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

/// The room's scene is held by a reader, so the change is stored and the room cannot be told yet. The program
/// hangs up in that moment.
#[tokio::test]
async fn a_change_finishes_after_the_program_hangs_up() {
    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let gm = repo.create_user("gm", None, ServerRole::User, 0).await;
    let gm = gm.unwrap();
    let world = repo.create_world_owned("w", gm, 0).await.unwrap().id;
    let state = app_state(repo.clone());
    let entered = state
        .ws
        .rooms
        .enter_agent(repo.as_ref(), world, Uuid::new_v4(), gm, 0);
    let (room, session, _) = entered.await.unwrap().unwrap();

    let id = Uuid::new_v4();
    let doc = json!({
        "id": id,
        "scope": { "kind": "world", "world_id": world },
        "doc_type": "item",
        "schema_version": 1,
        "system": {},
        "created_at": 0,
        "updated_at": 0,
    });
    let input = json!({ "ops": [{ "op": "create", "doc": doc }] });
    let held = room.scene().read().await;
    let stored = async {
        for _ in 0..10_000 {
            if repo.get_document(id).await.unwrap().is_some() {
                return;
            }
        }
        panic!("the change was never stored");
    };
    tokio::select! {
        _ = call_tool(&state, &session, "intent", input) => panic!("the call did not wait"),
        () = stored => {}
    }
    assert_eq!(room.current_seq(), 0, "the room has not been told");

    let (mut events, _) = room.subscribe();
    drop(held);
    for _ in 0..1_000 {
        tokio::task::yield_now().await;
    }
    assert!(events.try_recv().is_ok(), "the change stopped half way");
    assert_eq!(room.current_seq(), 1);
}

#[tokio::test]
async fn a_call_whose_key_was_revoked_meanwhile_gets_no_answer() {
    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let gm = repo.create_user("gm", None, ServerRole::User, 0).await;
    let gm = gm.unwrap();
    let world = repo.create_world_owned("w", gm, 0).await.unwrap().id;
    let state = app_state(repo.clone());
    let key = Uuid::new_v4();
    let entered = state.ws.rooms.enter_agent(repo.as_ref(), world, key, gm, 0);
    let (_, session, _) = entered.await.unwrap().unwrap();

    let search = || {
        call_tool(
            &state,
            &session,
            "search",
            json!({ "query": "x", "limit": 5 }),
        )
    };
    assert!(search().await.is_ok());
    state.ws.rooms.end_agent_key(key);
    assert_eq!(search().await.unwrap_err().reason, "forbidden");
}
