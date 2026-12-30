//! `Room::put_back` where a region sends a token on: the hop of the person's own move or drag, and
//! one that something else set off. Also what others changed on a token since its move.

use serde_json::{json, Value};

use super::movement_budget::budget_scene;
use super::portal_choice::{choice_triggers, offers, place_named_scene};
use super::region_triggers::{place_region, trigger_region_engine};
use super::undo_moves::{ask, back, change_of, drag, place, send, set, value, walked};
use super::*;
use crate::data::document::DocRole;
use crate::ws::protocol::{ChangeRef, UndoWarningKind};
use crate::ws::room::undo::UndoRefusal;

/// The trigger list of a fixed portal that acts on `on`.
fn portal_on(on: &str, target: Value) -> Value {
    json!([{ "on": on, "effect": { "type": "teleport", "target": target } }])
}

/// What an undo of `change` notes: the kind and the field of each note.
async fn notes_of(
    h: &MovementHandle,
    who: &PermissionContext,
    change: ChangeRef,
) -> (ChangeRef, Vec<(UndoWarningKind, Option<String>)>) {
    let done = ask(h, who, change).await.unwrap();
    let notes = done.notes.into_iter().map(|note| (note.kind, note.field));
    (done.now.expect("something was written"), notes.collect())
}

/// Checks that the player's undo of `change` is refused for good and moves nothing.
async fn never_again(h: &MovementHandle, change: ChangeRef) {
    let stood = place(h).await;
    let refused = ask(h, &h.player, change).await.unwrap_err();
    assert!(matches!(refused, UndoRefusal::Impossible(_)), "{refused:?}");
    assert_eq!(place(h).await, stood);
}

#[tokio::test]
async fn a_portal_to_the_same_spot_of_another_scene_is_taken_back() {
    let h = movement_scene("unrestricted", false).await;
    let cellar = place_named_scene(&h, 0x9B0, "Cellar").await;
    let options = json!([{ "label": "Down",
        "target": { "scene": cellar, "x": h.adj.0, "y": h.adj.1 } }]);
    place_region(&h, 0x9B1, (1, 0), "terrain", choice_triggers(options)).await;
    let (mut rx, _) = h.room.subscribe();
    let walk = walked(&h, &h.player, &[h.start, h.adj]).await;
    let offer = offers(&mut rx).remove(0).offer_id;
    let request = Uuid::new_v4();
    h.room
        .handle_choose_portal(&h.repo, &h.player, offer, Some(0), now_millis(), request)
        .await
        .unwrap();
    let mut next = change_of(&h, request).await;
    for scene in [h.scene_id, cellar, h.scene_id] {
        next = back(&h, &h.player, next).await;
        assert_eq!(place(&h).await, (Some(scene), h.adj));
    }
    back(&h, &h.player, walk).await;
    assert_eq!(place(&h).await, (Some(h.scene_id), h.start));
}

#[tokio::test]
async fn a_chosen_portal_that_leads_nowhere_is_no_change() {
    let h = movement_scene("unrestricted", false).await;
    let options = json!([{ "label": "Down",
        "target": { "scene": Uuid::from_u128(0xDEAD), "x": 450.0, "y": 650.0 } }]);
    place_region(&h, 0x9B1, (1, 0), "terrain", choice_triggers(options)).await;
    let (mut rx, _) = h.room.subscribe();
    let walk = walked(&h, &h.player, &[h.start, h.adj]).await;
    let offer = offers(&mut rx).remove(0).offer_id;
    let request = Uuid::new_v4();
    h.room
        .handle_choose_portal(&h.repo, &h.player, offer, Some(0), now_millis(), request)
        .await
        .unwrap();
    let after = h
        .repo
        .own_changes_after(h.world_id, h.player.user_id, None, walk.seq)
        .await
        .unwrap();
    assert!(after.is_empty(), "{after:?}");
}

#[tokio::test]
async fn what_others_set_on_the_token_since_is_kept_or_named() {
    let elevation = "/engine/elevation";
    let rotation = "/engine/rotation";
    let h = movement_scene("unrestricted", false).await;
    let turning = [("/engine/scene/autoRotateTokens", json!(true))];
    let settings = crate::test_ids::test_uuid(0x5CE2);
    set(&h, &h.gm, settings, &turning).await;
    let facing = value(&h, h.token_id, rotation).await;

    let walk = walked(&h, &h.player, &[h.start, h.lit_goal]).await;
    set(&h, &h.gm, h.token_id, &[(elevation, json!(10.0))]).await;
    let (undone, notes) = notes_of(&h, &h.player, walk).await;
    assert_eq!(notes, []);
    assert_eq!(place(&h).await.1, h.start);
    assert_eq!(value(&h, h.token_id, rotation).await, facing);
    let raised = value(&h, h.token_id, elevation).await;
    assert_eq!(raised, Some(json!(10.0)), "the walk did not change it");

    let walk = back(&h, &h.player, undone).await;
    set(&h, &h.gm, h.token_id, &[(rotation, json!(33.0))]).await;
    let (_, notes) = notes_of(&h, &h.player, walk).await;
    let named = (UndoWarningKind::ChangedSince, Some(rotation.to_string()));
    assert_eq!(notes, [named]);
    assert_eq!(value(&h, h.token_id, rotation).await, facing);
}

#[tokio::test]
async fn a_drag_or_walk_onto_a_portal_returns_whole() {
    let elevation = "/engine/elevation";
    for walks in [true, false] {
        for other_scene in [true, false] {
            let case = format!("walks {walks}, other scene {other_scene}");
            let h = movement_scene("unrestricted", false).await;
            let cellar = place_named_scene(&h, 0x9C0, "Cellar").await;
            let scene = if other_scene { cellar } else { h.scene_id };
            let target = json!({ "scene": other_scene.then_some(cellar),
                "x": 450.0, "y": 650.0, "elevation": 20.0 });
            place_region(&h, 0x9C1, (1, 0), "terrain", portal_on("enter", target)).await;
            let state = || async {
                let high = value(&h, h.token_id, elevation).await;
                (place(&h).await, high.filter(|high| !high.is_null()))
            };
            let before = state().await;
            let change = if walks {
                walked(&h, &h.gm, &[h.start, h.adj]).await
            } else {
                drag(&h, h.adj).await
            };
            let after = state().await;
            let there = ((Some(scene), (450.0, 650.0)), Some(json!(20.0)));
            assert_eq!(after, there, "{case}");
            let (undone, notes) = notes_of(&h, &h.gm, change).await;
            assert_eq!(state().await, before, "{case}: undo");
            assert_eq!(notes, [], "{case}");
            let (_, notes) = notes_of(&h, &h.gm, undone).await;
            assert_eq!(state().await, after, "{case}: redo");
            assert_eq!(notes, [], "{case}");
        }
    }

    // No portal took the token to the other scene, so an undo of its height leaves it there.
    let h = movement_scene("unrestricted", false).await;
    let cellar = place_named_scene(&h, 0x9C0, "Cellar").await;
    let lifted = set(&h, &h.gm, h.token_id, &[(elevation, json!(5.0))]).await;
    let to_cellar = Operation::Move {
        doc_id: h.token_id,
        parent_id: Some(cellar),
        old_parent_id: Some(h.scene_id),
    };
    send(&h, &h.gm, vec![to_cellar]).await;
    back(&h, &h.gm, lifted).await;
    assert_eq!(place(&h).await.0, Some(cellar));
    assert_ne!(
        value(&h, h.token_id, elevation).await,
        Some(json!(5.0)),
        "the height went back"
    );
}

#[tokio::test]
async fn a_whole_new_body_moves_the_token_only_to_another_spot() {
    let h = movement_scene("unrestricted", false).await;
    let walk = walked(&h, &h.player, &[h.start, h.adj]).await;
    let mut body = value(&h, h.token_id, "/engine").await.unwrap();
    body["lock_rotation"] = json!(true);
    set(&h, &h.gm, h.token_id, &[("/engine", body)]).await;
    let undone = back(&h, &h.player, walk).await;
    assert_eq!(place(&h).await.1, h.start);

    let walk = back(&h, &h.player, undone).await;
    let mut body = value(&h, h.token_id, "/engine").await.unwrap();
    body["y"] = json!(450.0);
    set(&h, &h.gm, h.token_id, &[("/engine", body)]).await;
    never_again(&h, walk).await;
}

#[tokio::test]
async fn a_hop_the_players_move_did_not_set_off_ends_its_undo() {
    // The player ends their turn on a region that sends the token away.
    let h = budget_scene("warn", "per_cell", Some(5.0)).await;
    let target = json!({ "x": 450.0, "y": 450.0 });
    place_region(&h, 0x9D0, (1, 0), "terrain", portal_on("turn_end", target)).await;
    let walk = walked(&h, &h.player, &[h.start, h.adj]).await;
    let advance = crate::ws::protocol::ClientMsg::CombatAdvance(crate::ws::protocol::CombatInput {
        request_id: Uuid::new_v4(),
        combat_id: h.combat_id,
    });
    let rate = crate::ws::PingRateLimiter::new();
    crate::combat::handle_combat_intent(&h.room, &h.repo, &h.player, advance, 0, &rate).await;
    assert_eq!(place(&h).await.1, (450.0, 450.0));
    never_again(&h, walk).await;

    // Another token of the player's carries a region that sends this one away.
    let h = movement_scene("unrestricted", false).await;
    let walk = walked(&h, &h.player, &[h.start, h.adj]).await;
    let wdoc = crate::data::document::tests::world_scoped_doc;
    let mut carrier = wdoc(h.world_id, crate::test_ids::test_uuid(0x9D1), "token");
    carrier.parent_id = Some(h.scene_id);
    carrier.owner = Some(h.player.user_id);
    carrier.engine = Some(token_engine(150.0, 250.0));
    let mut aura = wdoc(h.world_id, crate::test_ids::test_uuid(0x9D2), "region");
    aura.parent_id = Some(h.scene_id);
    aura.permissions.default = DocRole::Observer;
    let target = json!({ "x": 450.0, "y": 450.0 });
    let mut engine = trigger_region_engine((0, 0), "terrain", portal_on("enter", target));
    engine["shape"]["points"] = json!([-50.0, -150.0, 50.0, -50.0]);
    engine["anchor"] = json!({ "token": carrier.id, "include_carrier": false });
    aura.engine = Some(engine);
    let mover = carrier.id;
    let docs = [carrier, aura].map(|doc| Operation::Create { doc });
    send(&h, &h.gm, docs.into()).await;
    let inputs = crate::ws::room::SingleMove {
        scene_id: h.scene_id,
        token: mover,
        path: vec![(150.0, 250.0), (150.0, 150.0)],
        ts: now_millis(),
        request_id: Uuid::new_v4(),
    };
    h.room
        .execute_single_move(&h.repo, &h.player, inputs)
        .await
        .unwrap();
    assert_eq!(place(&h).await.1, (450.0, 450.0));
    never_again(&h, walk).await;
}

#[tokio::test]
async fn the_hop_of_a_later_move_does_not_hold_back_the_earlier_one() {
    let h = movement_scene("unrestricted", false).await;
    let target = json!({ "x": 450.0, "y": 650.0 });
    place_region(&h, 0x9E0, (2, 0), "terrain", portal_on("enter", target)).await;
    let one = walked(&h, &h.player, &[h.start, h.adj]).await;
    let two = walked(&h, &h.player, &[h.adj, h.adj2]).await;
    assert_eq!(place(&h).await.1, (450.0, 650.0));
    back(&h, &h.player, two).await;
    assert_eq!(place(&h).await.1, h.adj);
    back(&h, &h.player, one).await;
    assert_eq!(place(&h).await.1, h.start);
}

#[tokio::test]
async fn a_redo_takes_the_movement_an_undo_gave_back() {
    let turn = |whose: Uuid, round: u32| {
        [
            ("/engine/turn", json!(whose)),
            ("/engine/round", json!(round)),
        ]
    };
    let current = "/engine/resources/movement/current";

    // The turn of the move has passed, so its movement can't be taken again.
    let h = budget_scene("hard", "per_cell", Some(5.0)).await;
    let walk = walked(&h, &h.player, &[h.start, h.adj]).await;
    let undone = back(&h, &h.player, walk).await;
    set(&h, &h.gm, h.combat_id, &turn(h.combatant_id, 2)).await;
    never_again(&h, undone).await;

    // Too little is left of it.
    let h = budget_scene("hard", "per_cell", Some(5.0)).await;
    let walk = walked(&h, &h.player, &[h.start, h.adj]).await;
    let undone = back(&h, &h.player, walk).await;
    set(&h, &h.gm, h.combatant_id, &[(current, json!(4.0))]).await;
    let refused = ask(&h, &h.player, undone).await.unwrap_err();
    assert!(matches!(refused, UndoRefusal::NotNow(_)), "{refused:?}");
    assert_eq!(place(&h).await.1, h.start);
    assert_eq!(h.resource_current().await, 4.0);

    // The undo came too late to give anything back, so the redo owes nothing.
    let h = budget_scene("hard", "per_cell", Some(5.0)).await;
    let walk = walked(&h, &h.player, &[h.start, h.adj]).await;
    set(&h, &h.gm, h.combat_id, &turn(h.combatant_id, 2)).await;
    let undone = back(&h, &h.player, walk).await;
    assert_eq!(h.resource_current().await, 5.0);
    back(&h, &h.player, undone).await;
    assert_eq!(place(&h).await.1, h.adj);
    assert_eq!(h.resource_current().await, 5.0);

    // Where the combat only warns, a move may pass its movement, and so may a redo.
    let h = budget_scene("warn", "per_cell", Some(5.0)).await;
    let walk = walked(&h, &h.player, &[h.start, h.adj]).await;
    let undone = back(&h, &h.player, walk).await;
    set(&h, &h.gm, h.combatant_id, &[(current, json!(4.0))]).await;
    back(&h, &h.player, undone).await;
    assert_eq!(place(&h).await.1, h.adj);
    assert_eq!(h.resource_current().await, 0.0);
}

#[tokio::test]
async fn the_combat_that_a_token_goes_back_to_decides_whose_turn_it_is() {
    let h = budget_scene("hard", "per_cell", Some(5.0)).await;
    let cellar = place_named_scene(&h, 0x9F0, "Cellar").await;
    let target = json!({ "scene": cellar, "x": 450.0, "y": 650.0 });
    place_region(&h, 0x9F1, (1, 0), "terrain", portal_on("enter", target)).await;
    let walk = walked(&h, &h.player, &[h.start, h.adj]).await;
    assert_eq!(place(&h).await.0, Some(cellar));
    h.set_turn(h.other_combatant).await;
    let refused = ask(&h, &h.player, walk).await.unwrap_err();
    assert!(matches!(refused, UndoRefusal::Forbidden(_)), "{refused:?}");
    assert_eq!(place(&h).await.0, Some(cellar));
}

#[tokio::test]
async fn who_may_move_the_token_may_undo_their_move() {
    let h = movement_scene("unrestricted", false).await;
    let shared = [
        ("/permissions/default", json!(DocRole::Owner)),
        ("/owner", json!(h.gm.user_id)),
    ];
    set(&h, &h.gm, h.token_id, &shared).await;
    let walk = walked(&h, &h.player, &[h.start, h.adj]).await;
    back(&h, &h.player, walk).await;
    assert_eq!(place(&h).await.1, h.start);

    let walk = walked(&h, &h.player, &[h.start, h.adj]).await;
    let readable = [
        ("/permissions/default", json!(DocRole::Observer)),
        ("/permissions/users", json!({})),
    ];
    set(&h, &h.gm, h.token_id, &readable).await;
    let refused = ask(&h, &h.player, walk).await.unwrap_err();
    assert!(matches!(refused, UndoRefusal::Forbidden(_)), "{refused:?}");
    assert_eq!(place(&h).await.1, h.adj);
}

#[tokio::test]
async fn movement_comes_back_only_with_the_token() {
    let h = budget_scene("hard", "per_cell", Some(5.0)).await;
    let old = [("/system/mechanics", json!({ "version": "old" }))];
    set(&h, &h.gm, h.token_id, &old).await;
    let walk = walked(&h, &h.player, &[h.start, h.adj]).await;
    let schema = json!({
        "type": "object", "required": ["version"],
        "properties": { "version": { "type": "number" } },
    });
    let declared = crate::data::document::SchemaDeclaration {
        module_id: "example-system".into(),
        version: "1".into(),
        schema_format: 1,
        doc_type: "token".into(),
        subtree_pointer: "/system/mechanics".into(),
        schema: serde_json::from_value(schema).unwrap(),
    };
    h.repo
        .set_world_schema_declarations(h.world_id, &[declared])
        .await
        .unwrap();
    let paid = h.resource_current().await;
    ask(&h, &h.player, walk).await.unwrap_err();
    assert_eq!(place(&h).await.1, h.adj);
    assert_eq!(h.resource_current().await, paid);
}
