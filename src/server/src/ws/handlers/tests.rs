use std::sync::Arc;

use serde_json::json;
use uuid::Uuid;

use super::relay::scene_ping;
use crate::auth::role::ServerRole;
use crate::commands::{CallCtx, Outcome};
use crate::data::command::{Operation, WriteOrigin};
use crate::data::document::{Document, WorldRole};
use crate::data::membership::PermissionContext;
use crate::data::sqlite::SqliteRepository;
use crate::ws::protocol::ScenePingInput;
use crate::ws::test_support::app_state;

/// A scene document of `world`.
fn scene_doc(world: Uuid) -> Document {
    serde_json::from_value(json!({
        "id": Uuid::new_v4(), "scope": { "kind": "world", "world_id": world },
        "doc_type": "scene", "schema_version": 1, "system": {}, "created_at": 0, "updated_at": 0,
        "engine": { "grid": { "kind": "square", "size": 100.0 }, "background": null },
    }))
    .unwrap()
}

/// The reason of a refusal that sends a browser nothing.
fn silent_reason(outcome: Outcome) -> String {
    match outcome {
        Outcome::Refused {
            refusal,
            frame: None,
        } => refusal.reason,
        other => panic!("not a silent refusal: {other:?}"),
    }
}

/// A browser is told nothing when a ping is refused; a program gets the reason.
#[tokio::test]
async fn relay_refusals_name_a_reason() {
    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let user_id = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let ctx = PermissionContext {
        user_id,
        world_role: WorldRole::Gm,
    };
    let state = app_state(repo.clone());
    let mut rooms = Vec::new();
    let mut scenes = Vec::new();
    for name in ["here", "elsewhere"] {
        let world = repo.create_world_owned(name, user_id, 0).await.unwrap().id;
        let rooms_of = &state.ws.rooms;
        let room = rooms_of
            .get_or_create(repo.as_ref(), world)
            .await
            .unwrap()
            .unwrap();
        let doc = scene_doc(world);
        scenes.push(doc.id);
        let ops = vec![Operation::Create { doc }];
        room.publish(repo.as_ref(), &ctx, ops, 0, WriteOrigin::Client)
            .await
            .unwrap();
        rooms.push(room);
    }
    let call = CallCtx {
        state: &state,
        room: &rooms[0],
        ctx: &ctx,
        now: 0,
    };
    let ping = |scene| ScenePingInput {
        scene,
        x: 1.0,
        y: 1.0,
    };

    let foreign = scene_ping(&call, ping(scenes[1])).await;
    assert_eq!(silent_reason(foreign), "forbidden");
    // The refused ping spent one of the thirty.
    for _ in 1..30 {
        let shown = scene_ping(&call, ping(scenes[0])).await;
        assert!(matches!(shown, Outcome::Done(None)), "{shown:?}");
    }
    let over = scene_ping(&call, ping(scenes[0])).await;
    assert_eq!(silent_reason(over), "rate_limited");
}
