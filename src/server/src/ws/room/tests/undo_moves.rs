//! `Room::put_back` of moves: the token's way back, the movement it paid and the order of turns.

use std::sync::Arc;

use serde_json::{json, Value};

use super::movement_budget::{budget_scene, BudgetHandle};
use super::portal_choice::{choice_triggers, offers, place_named_scene, plain_option};
use super::region_triggers::{
    committed_events, notice_text, place_region, region_notices, trigger_region_engine,
};
use super::*;
use crate::data::document::DocRole;
use crate::ws::protocol::{ChangeRef, UndoWarningKind};
use crate::ws::room::undo::{ModuleSource, PutBack, UndoRefusal, UndoRequest};
use crate::ws::room::MovesExecution;
use crate::ws::test_support::no_assets;

/// The `world-settings` document `movement_scene` makes.
fn settings() -> Uuid {
    crate::test_ids::test_uuid(0x5CE2)
}

/// Walks the token along `path` as `who`. Returns the change the move made.
pub(super) async fn walk(
    h: &MovementHandle,
    who: &PermissionContext,
    path: &[(f64, f64)],
) -> ChangeRef {
    let request_id = Uuid::new_v4();
    let inputs = crate::ws::room::SingleMove {
        scene_id: h.scene_id,
        token: h.token_id,
        path: path.to_vec(),
        ts: now_millis(),
        request_id,
    };
    h.room
        .execute_single_move(&h.repo, who, inputs)
        .await
        .unwrap();
    change_of(h, request_id).await
}

/// `walk`, with the token's glide over.
pub(super) async fn walked(
    h: &MovementHandle,
    who: &PermissionContext,
    path: &[(f64, f64)],
) -> ChangeRef {
    let change = walk(h, who, path).await;
    h.room.moving.lock().await.remove(&h.token_id);
    change
}

/// The change that was sent with `request_id`.
pub(super) async fn change_of(h: &MovementHandle, request_id: Uuid) -> ChangeRef {
    let events = committed_events(h).await;
    let event = events
        .iter()
        .find(|event| event.intent_id == Some(request_id))
        .expect("the change was made");
    ChangeRef {
        seq: event.command.seq,
        change: request_id,
    }
}

/// Sends `ops` as a change of `who`'s own.
pub(super) async fn send(
    h: &MovementHandle,
    who: &PermissionContext,
    ops: Vec<Operation>,
) -> ChangeRef {
    let change = Uuid::new_v4();
    let sent = h
        .room
        .publish_intent(&h.repo, who, change, ops, 1, WriteOrigin::Client)
        .await
        .unwrap();
    ChangeRef {
        seq: sent.seq,
        change,
    }
}

/// Writes these values of a document as `who`, in one change.
pub(super) async fn set(
    h: &MovementHandle,
    who: &PermissionContext,
    doc_id: Uuid,
    values: &[(&str, Value)],
) -> ChangeRef {
    let mut changes = Vec::new();
    for (path, new) in values {
        changes.push(FieldChange {
            path: path.to_string(),
            old: value(h, doc_id, path).await.unwrap_or(Value::Null),
            new: new.clone(),
            remove: false,
        });
    }
    send(h, who, vec![Operation::Update { doc_id, changes }]).await
}

/// One stored value of a document.
pub(super) async fn value(h: &MovementHandle, doc_id: Uuid, path: &str) -> Option<Value> {
    let doc = h.repo.get_document(doc_id).await.unwrap().unwrap();
    serde_json::to_value(doc).unwrap().pointer(path).cloned()
}

/// Drags the token to a point as the GM.
pub(super) async fn drag(h: &MovementHandle, (x, y): (f64, f64)) -> ChangeRef {
    let values = [("/engine/x", json!(x)), ("/engine/y", json!(y))];
    set(h, &h.gm, h.token_id, &values).await
}

/// Asks for `change` to be put back, with the modules of `modules`.
pub(super) async fn ask_with(
    h: &MovementHandle,
    who: &PermissionContext,
    modules: ModuleSource<'_>,
    change: ChangeRef,
) -> Result<PutBack, UndoRefusal> {
    let request = UndoRequest {
        request_id: Uuid::new_v4(),
        change,
        ts: now_millis(),
    };
    h.room
        .put_back(&h.repo, who, modules, no_assets(), request)
        .await
}

/// Asks for `change` to be put back, with no modules installed.
pub(super) async fn ask(
    h: &MovementHandle,
    who: &PermissionContext,
    change: ChangeRef,
) -> Result<PutBack, UndoRefusal> {
    let dir = tempfile::tempdir().unwrap();
    let cache = Arc::new(crate::modules::ModuleScanCache::new());
    let modules = ModuleSource {
        dir: dir.path(),
        cache: &cache,
    };
    ask_with(h, who, modules, change).await
}

/// Puts `change` back. Returns the change that did it.
pub(super) async fn back(
    h: &MovementHandle,
    who: &PermissionContext,
    change: ChangeRef,
) -> ChangeRef {
    let done = ask(h, who, change).await.unwrap();
    done.now.expect("something was written")
}

/// Makes another token of the player's at `(x, y)`, of the actor `actor` if one is given.
async fn second_token(h: &MovementHandle, (x, y): (f64, f64), actor: Option<Uuid>) -> Uuid {
    let wdoc = crate::data::document::tests::world_scoped_doc;
    let id = crate::test_ids::test_uuid(0x7C0);
    let mut token = wdoc(h.world_id, id, "token");
    token.parent_id = Some(h.scene_id);
    token.owner = Some(h.player.user_id);
    token
        .permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    let mut engine = token_engine(x, y);
    if let Some(actor) = actor {
        engine["actor_id"] = json!(actor);
    }
    token.engine = Some(engine);
    send(h, &h.gm, vec![Operation::Create { doc: token }]).await;
    id
}

/// Walks each token along its path as `who`, in one request, and ends the glides. Returns the
/// request's id and what became of the tokens.
async fn walk_all(
    h: &MovementHandle,
    who: &PermissionContext,
    moves: &[(Uuid, [(f64, f64); 2])],
) -> (Uuid, Result<MovesExecution, crate::data::DataError>) {
    let request_id = Uuid::new_v4();
    let inputs = crate::ws::room::MoveRequestInputs {
        scene_id: h.scene_id,
        moves: moves
            .iter()
            .map(|(token, path)| (*token, path.to_vec()))
            .collect(),
        ts: now_millis(),
        request_id,
    };
    let done = h.room.execute_move(&h.repo, who, inputs).await;
    h.room.moving.lock().await.clear();
    (request_id, done)
}

/// Where a token stands.
async fn stands(h: &MovementHandle, token: Uuid) -> (f64, f64) {
    let at = |key| value(h, token, key);
    let number = |found: Option<Value>| found.and_then(|v| v.as_f64()).unwrap();
    (number(at("/engine/x").await), number(at("/engine/y").await))
}

/// The scene the token is in and where it stands there.
pub(super) async fn place(h: &MovementHandle) -> (Option<Uuid>, (f64, f64)) {
    let token = h.repo.get_document(h.token_id).await.unwrap().unwrap();
    let engine = token.engine.unwrap();
    let at = |key: &str| engine[key].as_f64().unwrap();
    (token.parent_id, (at("x"), at("y")))
}

/// The movement resource of the token's combatant.
async fn movement(h: &BudgetHandle) -> Option<Value> {
    value(h, h.combatant_id, "/engine/resources/movement").await
}

/// The texts of the region notices so far, sorted.
async fn notices(h: &MovementHandle) -> Vec<String> {
    let mut texts: Vec<String> = region_notices(h).await.iter().map(notice_text).collect();
    texts.sort();
    texts
}

/// A trigger list with a public notice of each of these events, named `<name>-<event>`.
fn notice_of(name: &str, events: &[&str]) -> Value {
    let triggers = events.iter().map(|event| {
        json!({ "on": event, "effect": {
            "type": "chat_notice", "text": format!("{name}-{event}"), "audience": "public" } })
    });
    triggers.collect()
}

/// How the token of `undo_and_redo_spring_nothing` comes to stand on the trap.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Way {
    /// A GM drags it.
    Drag,
    /// A GM walks it.
    GmMove,
    /// Its player walks it.
    PlayerMove,
    /// Its player chooses the trap in a portal's list.
    Portal,
    /// It stood there, and a GM deletes it.
    Deleted,
}

#[tokio::test]
async fn undo_and_redo_spring_nothing() {
    for way in [
        Way::Drag,
        Way::GmMove,
        Way::PlayerMove,
        Way::Portal,
        Way::Deleted,
    ] {
        let h = movement_scene("unrestricted", false).await;
        let trap = notice_of("trap", &["enter", "exit", "arrest"]);
        place_region(&h, 0x7A1, (1, 0), "arrest", trap).await;
        // A region the token carries, over the cell to its right, and a token that stands there
        // while the carrier is on the trap.
        let wdoc = crate::data::document::tests::world_scoped_doc;
        let mut aura = wdoc(h.world_id, crate::test_ids::test_uuid(0x7A2), "region");
        aura.parent_id = Some(h.scene_id);
        aura.permissions.default = DocRole::Observer;
        let mut engine =
            trigger_region_engine((0, 0), "terrain", notice_of("aura", &["enter", "exit"]));
        engine["shape"]["points"] = json!([50.0, -50.0, 150.0, 50.0]);
        engine["anchor"] = json!({ "token": h.token_id, "include_carrier": false });
        aura.engine = Some(engine);
        let mut bystander = wdoc(h.world_id, crate::test_ids::test_uuid(0x7A3), "token");
        bystander.parent_id = Some(h.scene_id);
        bystander.engine = Some(token_engine(250.0, 50.0));
        let docs = [aura, bystander].map(|doc| Operation::Create { doc });
        send(&h, &h.gm, docs.into()).await;

        let (who, change) = match way {
            Way::Drag => (h.gm, drag(&h, h.adj).await),
            Way::GmMove => (h.gm, walked(&h, &h.gm, &[h.start, h.adj]).await),
            Way::PlayerMove => (h.player, walked(&h, &h.player, &[h.start, h.adj]).await),
            Way::Portal => {
                let options = json!([plain_option("Trap", h.adj.0, h.adj.1)]);
                place_region(&h, 0x7A4, (0, 1), "terrain", choice_triggers(options)).await;
                let (mut rx, _) = h.room.subscribe();
                walked(&h, &h.player, &[h.start, h.lit_goal]).await;
                let offer = offers(&mut rx).remove(0).offer_id;
                let request = Uuid::new_v4();
                h.room
                    .handle_choose_portal(&h.repo, &h.player, offer, Some(0), now_millis(), request)
                    .await
                    .unwrap();
                (h.player, change_of(&h, request).await)
            }
            Way::Deleted => {
                drag(&h, h.adj).await;
                let doc = h.repo.get_document(h.token_id).await.unwrap().unwrap();
                (h.gm, send(&h, &h.gm, vec![Operation::Delete { doc }]).await)
            }
        };
        let sprung = notices(&h).await;
        for text in ["trap-enter", "aura-enter"] {
            assert!(sprung.contains(&text.to_string()), "{way:?}: {sprung:?}");
        }

        // A deleted token is back after the undo; the others stand on the trap after the redo.
        let turns = if way == Way::Deleted { 3 } else { 2 };
        let mut next = change;
        for turn in 0..turns {
            let before = committed_events(&h).await.len();
            next = back(&h, &who, next).await;
            let after = committed_events(&h).await.len();
            assert_eq!(after, before + 1, "{way:?}, turn {turn}: one command");
        }
        assert_eq!(notices(&h).await, sprung, "{way:?}");
        assert_eq!(place(&h).await.1, h.adj, "{way:?}");

        walked(&h, &h.gm, &[h.adj, (150.0, 150.0)]).await;
        let mut expected = sprung;
        expected.extend(["aura-exit", "trap-exit"].map(str::to_string));
        expected.sort();
        assert_eq!(notices(&h).await, expected, "{way:?}");
    }
}

#[tokio::test]
async fn a_players_move_returns_with_its_movement() {
    for had_entry in [true, false] {
        let h = budget_scene("hard", "per_cell", Some(5.0)).await;
        let turning = [("/engine/scene/autoRotateTokens", json!(true))];
        set(&h, &h.gm, settings(), &turning).await;
        if !had_entry {
            h.remove_resource_entry().await;
        }
        let state = || async {
            let rotation = value(&h, h.token_id, "/engine/rotation").await;
            (place(&h).await, rotation, movement(&h).await)
        };
        let before = state().await;
        assert_eq!(before.2.is_some(), had_entry);
        let change = walk(&h, &h.player, &[h.start, h.lit_goal]).await;
        let after = state().await;
        assert_eq!(after.0 .1, h.lit_goal);
        assert_ne!(after.1, before.1, "the move turned the token");
        assert_ne!(after.2, before.2, "the move was paid for");

        let undone = back(&h, &h.player, change).await;
        assert_eq!(state().await, before, "undo");
        back(&h, &h.player, undone).await;
        assert_eq!(state().await, after, "redo");
    }
}

#[tokio::test]
async fn the_amount_goes_back_and_not_the_old_value() {
    let h = budget_scene("hard", "per_cell", Some(5.0)).await;
    let current = "/engine/resources/movement/current";
    let change = walk(&h, &h.player, &[h.start, h.adj, h.adj2]).await;
    assert_eq!(h.resource_current().await, 0.0);
    set(&h, &h.gm, h.combatant_id, &[(current, json!(5.0))]).await;
    let undone = back(&h, &h.player, change).await;
    assert_eq!(h.resource_current().await, 15.0);
    back(&h, &h.player, undone).await;
    assert_eq!(h.resource_current().await, 5.0);

    // The move itself made the entry: a full 30, less 10.
    let h = budget_scene("hard", "per_cell", Some(5.0)).await;
    h.remove_resource_entry().await;
    let change = walk(&h, &h.player, &[h.start, h.adj, h.adj2]).await;
    assert_eq!(h.resource_current().await, 20.0);
    set(&h, &h.gm, h.combatant_id, &[(current, json!(5.0))]).await;
    back(&h, &h.player, change).await;
    assert_eq!(h.resource_current().await, 15.0);
}

#[tokio::test]
async fn nothing_is_given_back_once_the_turn_has_passed() {
    let h = budget_scene("hard", "per_cell", Some(5.0)).await;
    let change = walk(&h, &h.gm, &[h.start, h.adj]).await;
    assert_eq!(h.resource_current().await, 5.0);
    h.set_turn(h.other_combatant).await;
    back(&h, &h.gm, change).await;
    assert_eq!(place(&h).await.1, h.start);
    assert_eq!(h.resource_current().await, 5.0);

    let h = budget_scene("hard", "per_cell", Some(5.0)).await;
    let change = walk(&h, &h.gm, &[h.start, h.adj]).await;
    let undone = back(&h, &h.gm, change).await;
    h.set_turn(h.other_combatant).await;
    back(&h, &h.gm, undone).await;
    assert_eq!(place(&h).await.1, h.adj);
    assert_eq!(h.resource_current().await, 10.0);
}

#[tokio::test]
async fn a_player_waits_for_their_turn() {
    let h = budget_scene("hard", "per_cell", Some(5.0)).await;
    let mut next = walk(&h, &h.player, &[h.start, h.adj]).await;
    for (from, to) in [(h.adj, h.start), (h.start, h.adj)] {
        let turn = |whose: Uuid| [("/engine/turn", json!(whose))];
        set(&h, &h.gm, h.combat_id, &turn(h.other_combatant)).await;
        let refused = ask(&h, &h.player, next).await.unwrap_err();
        assert!(matches!(refused, UndoRefusal::Forbidden(_)), "{refused:?}");
        assert_eq!(place(&h).await.1, from);
        set(&h, &h.gm, h.combat_id, &turn(h.combatant_id)).await;
        next = back(&h, &h.player, next).await;
        assert_eq!(place(&h).await.1, to);
    }
}

#[tokio::test]
async fn a_locked_or_untimely_turn_of_a_token_is_not_undone() {
    let h = budget_scene("hard", "per_cell", Some(5.0)).await;
    let rotation = "/engine/rotation";
    let turned = set(&h, &h.player, h.token_id, &[(rotation, json!(90.0))]).await;
    let lock = |on: bool| [("/engine/lock_rotation", json!(on))];
    let still_turned = || async {
        let refused = ask(&h, &h.player, turned).await.unwrap_err();
        assert!(matches!(refused, UndoRefusal::Forbidden(_)), "{refused:?}");
        assert_eq!(value(&h, h.token_id, rotation).await, Some(json!(90.0)));
    };
    set(&h, &h.gm, h.token_id, &lock(true)).await;
    still_turned().await;
    set(&h, &h.gm, h.token_id, &lock(false)).await;
    let rule = [("/engine/scene/facingTurnRule", json!("own_turn"))];
    set(&h, &h.gm, settings(), &rule).await;
    h.set_turn(h.other_combatant).await;
    still_turned().await;

    // A move that turned the token as well: the place goes back, the locked rotation stays.
    let h = movement_scene("unrestricted", false).await;
    let turning = [("/engine/scene/autoRotateTokens", json!(true))];
    set(&h, &h.gm, settings(), &turning).await;
    let moved = walk(&h, &h.player, &[h.start, h.lit_goal]).await;
    let facing = value(&h, h.token_id, rotation).await;
    assert_ne!(facing, Some(json!(0.0)));
    set(&h, &h.gm, h.token_id, &lock(true)).await;
    back(&h, &h.player, moved).await;
    assert_eq!(place(&h).await.1, h.start);
    assert_eq!(value(&h, h.token_id, rotation).await, facing);
}

#[tokio::test]
async fn a_move_through_a_portal_returns_to_its_first_scene() {
    let h = movement_scene("unrestricted", false).await;
    let cellar = place_named_scene(&h, 0x7B0, "Cellar").await;
    let hop = json!([{ "on": "enter", "effect": { "type": "teleport",
        "target": { "scene": cellar, "x": 450.0, "y": 650.0 } } }]);
    place_region(&h, 0x7B1, (1, 0), "terrain", hop).await;
    let change = walk(&h, &h.player, &[h.start, h.adj]).await;
    assert_eq!(place(&h).await, (Some(cellar), (450.0, 650.0)));
    let undone = back(&h, &h.player, change).await;
    assert_eq!(place(&h).await, (Some(h.scene_id), h.start));
    back(&h, &h.player, undone).await;
    assert_eq!(place(&h).await, (Some(cellar), (450.0, 650.0)));
}

#[tokio::test]
async fn an_old_move_cannot_be_used_to_jump() {
    let h = movement_scene("unrestricted", false).await;
    let third = (350.0, 50.0);
    let one = walked(&h, &h.player, &[h.start, h.adj]).await;
    let two = walked(&h, &h.player, &[h.adj, h.adj2]).await;
    let three = walked(&h, &h.player, &[h.adj2, third]).await;
    let must_wait = |change: ChangeRef| {
        let h = &h;
        async move {
            let stood = place(h).await;
            let refused = ask(h, &h.player, change).await.unwrap_err();
            assert!(matches!(refused, UndoRefusal::NotNow(_)), "{refused:?}");
            assert_eq!(place(h).await, stood);
        }
    };
    must_wait(one).await;
    back(&h, &h.player, three).await;
    let two_undone = back(&h, &h.player, two).await;
    let one_undone = back(&h, &h.player, one).await;
    assert_eq!(place(&h).await.1, h.start);

    must_wait(two_undone).await;
    back(&h, &h.player, one_undone).await;
    assert_eq!(place(&h).await.1, h.adj);
    walked(&h, &h.player, &[h.adj, (150.0, 150.0)]).await;
    must_wait(two_undone).await;
}

#[tokio::test]
async fn a_token_someone_else_moved_stays() {
    let h = budget_scene("warn", "per_cell", Some(5.0)).await;
    let older = walked(&h, &h.player, &[h.start, h.adj]).await;
    let newer = walked(&h, &h.player, &[h.adj, h.adj2]).await;
    drag(&h, (450.0, 450.0)).await;
    let paid = h.resource_current().await;
    for change in [newer, older] {
        let refused = ask(&h, &h.player, change).await.unwrap_err();
        let said = UndoRefusal::Impossible("someone else has moved this token since".into());
        assert_eq!(refused, said);
        assert_eq!(place(&h).await.1, (450.0, 450.0));
        assert_eq!(h.resource_current().await, paid);
    }

    let h = movement_scene("unrestricted", false).await;
    let change = walked(&h, &h.gm, &[h.start, h.adj]).await;
    walked(&h, &h.player, &[h.adj, h.adj2]).await;
    let done = ask(&h, &h.gm, change).await.unwrap();
    assert_eq!(place(&h).await.1, h.start);
    let notes: Vec<_> = done.notes.iter().map(|n| (n.kind, n.document)).collect();
    assert_eq!(notes, [(UndoWarningKind::ChangedSince, h.token_id)]);
}

#[tokio::test]
async fn undo_during_the_glide_ends_it() {
    // At this speed the glide outlasts the test.
    let h = movement_scene_with_speed("unrestricted", false, 0.001).await;
    let change = walk(&h, &h.player, &[h.start, h.adj]).await;
    back(&h, &h.player, change).await;
    walk(&h, &h.player, &[h.start, h.lit_goal]).await;
    assert_eq!(place(&h).await.1, h.lit_goal);
}

#[tokio::test]
async fn tokens_of_one_request_are_one_change() {
    let h = movement_scene("unrestricted", false).await;
    let other = second_token(&h, (50.0, 250.0), None).await;
    let strange = Uuid::new_v4();
    let before = committed_events(&h).await.len();
    let moves = [
        (h.token_id, [h.start, h.adj]),
        (strange, [h.start, h.adj]),
        (other, [(50.0, 250.0), (150.0, 250.0)]),
    ];
    let (request_id, done) = walk_all(&h, &h.player, &moves).await;
    let done = done.unwrap();
    let refused: Vec<Uuid> = done.refused.iter().map(|(token, _)| *token).collect();
    assert_eq!((done.moves.len(), refused), (2, vec![strange]));
    assert_eq!(committed_events(&h).await.len(), before + 1, "one command");

    let change = change_of(&h, request_id).await;
    let undone = back(&h, &h.player, change).await;
    assert_eq!(stands(&h, h.token_id).await, h.start);
    assert_eq!(stands(&h, other).await, (50.0, 250.0));
    back(&h, &h.player, undone).await;
    assert_eq!(stands(&h, h.token_id).await, h.adj);
    assert_eq!(stands(&h, other).await, (150.0, 250.0));

    // Nothing is written when every token is refused.
    let before = committed_events(&h).await.len();
    let (_, done) = walk_all(&h, &h.player, &[(strange, [h.start, h.adj])]).await;
    assert_eq!(done.unwrap().refused.len(), 1);
    assert_eq!(committed_events(&h).await.len(), before);
}

#[tokio::test]
async fn tokens_of_one_combatant_share_its_movement() {
    let h = budget_scene("hard", "per_cell", Some(5.0)).await;
    let actor = Uuid::new_v4();
    let kind = json!({ "type": "actor", "token_id": h.token_id, "actor_id": actor });
    set(&h, &h.gm, h.combatant_id, &[("/engine/kind", kind)]).await;
    let other = second_token(&h, (50.0, 250.0), Some(actor)).await;
    let moves = [
        (h.token_id, [h.start, h.adj]),
        (other, [(50.0, 250.0), (250.0, 250.0)]),
    ];
    let (request_id, done) = walk_all(&h, &h.player, &moves).await;
    assert!(done.unwrap().refused.is_empty());
    // Ten feet of movement are one cell for each: the second token stops half way.
    assert_eq!(stands(&h, other).await, (150.0, 250.0));
    assert_eq!(h.resource_current().await, 0.0);

    let change = change_of(&h, request_id).await;
    let undone = back(&h, &h.player, change).await;
    assert_eq!(stands(&h, other).await, (50.0, 250.0));
    assert_eq!(h.resource_current().await, 10.0);
    back(&h, &h.player, undone).await;
    assert_eq!(stands(&h, other).await, (150.0, 250.0));
    assert_eq!(h.resource_current().await, 0.0);
}

#[tokio::test]
async fn one_token_someone_else_moved_stays_and_the_others_return() {
    let h = budget_scene("warn", "per_cell", Some(5.0)).await;
    let other = second_token(&h, (50.0, 250.0), None).await;
    let moves = [
        (h.token_id, [h.start, h.adj]),
        (other, [(50.0, 250.0), (150.0, 250.0)]),
    ];
    let (request_id, done) = walk_all(&h, &h.player, &moves).await;
    assert!(done.unwrap().refused.is_empty());
    let change = change_of(&h, request_id).await;
    drag(&h, (450.0, 450.0)).await;
    let paid = h.resource_current().await;

    let done = ask(&h, &h.player, change).await.unwrap();
    assert_eq!(stands(&h, h.token_id).await, (450.0, 450.0));
    assert_eq!(stands(&h, other).await, (50.0, 250.0));
    assert_eq!(h.resource_current().await, paid);
    let notes: Vec<_> = done.notes.iter().map(|n| (n.kind, n.document)).collect();
    assert_eq!(notes, [(UndoWarningKind::MovedSince, h.token_id)]);
}
