//! A creature that is deleted during a fight leaves the fight, and an undo brings it back.

use super::*;
use crate::agent::session::AgentSession;
use crate::combat::handle_combat_intent;
use crate::commands::call::{in_call, CallMode, CallReport, CallScope};
use crate::ws::protocol::{ClientMsg, CombatInput};
use crate::ws::room::tests::region_triggers::trigger_region_engine;
use crate::ws::test_support::token_engine;

/// The scene.
const SCENE: u128 = 0x10;
/// The actor whose tokens the fighters are.
const ACTOR: u128 = 0x20;
/// The encounter.
const FIGHT: u128 = 0x30;
/// The first in the order, its token is `TOKEN_A`.
const A: u128 = 0x31;
/// The second.
const B: u128 = 0x32;
/// The third.
const C: u128 = 0x33;
/// The token of `A`.
const TOKEN_A: u128 = 0x41;
/// The token of `B`.
const TOKEN_B: u128 = 0x42;
/// The token of `C`.
const TOKEN_C: u128 = 0x43;

/// A combatant of `FIGHT` of this kind.
fn fighter(p: &Play, id: u128, kind: Value) -> Document {
    let mut doc = p.doc_in(id, "combatant", FIGHT);
    doc.engine = Some(json!({
        "kind": kind, "initiative": null, "tiebreak": 0.0, "defeated": false,
        "group": null, "resources": {}
    }));
    doc
}

/// The kind of a combatant that stands for a token, an actor, or both.
fn creature(token: Option<u128>, actor: Option<u128>) -> Value {
    json!({ "type": "actor", "token_id": token.map(test_uuid), "actor_id": actor.map(test_uuid) })
}

/// A token of the scene that `p.player` owns, linked to `actor` if one is given.
fn token(p: &Play, id: u128, actor: Option<u128>) -> Document {
    let mut doc = p.doc_in(id, "token", SCENE);
    let mut engine = token_engine(50.0, 50.0);
    if let Some(actor) = actor {
        engine["actor_id"] = json!(test_uuid(actor));
    }
    doc.engine = Some(engine);
    doc.owner = Some(p.player.user_id);
    doc.permissions
        .users
        .insert(p.player.user_id, DocRole::Owner);
    doc
}

/// A world with a scene, an actor and a running encounter of these combatants, whose first is
/// `turn`'s.
async fn fight(extra: fn(&Play) -> Vec<Document>, order: &[u128], turn: u128) -> Play {
    let p = play().await;
    let mut scene = p.doc(SCENE, "scene");
    scene.engine = Some(json!({
        "grid": { "kind": "square", "size": 100 }, "levels": [], "backgroundAudio": [],
        "background": null
    }));
    let mut actor = p.doc(ACTOR, "actor");
    actor.engine = Some(json!({
        "displayName": "Fixture Actor",
        "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square", "conditions": [],
        "prototype": true, "vision": null
    }));
    let mut combat = p.doc(FIGHT, "combat");
    let ids: Vec<Uuid> = order.iter().copied().map(test_uuid).collect();
    combat.engine = Some(json!({
        "scene_id": test_uuid(SCENE), "active": true, "round": 1, "turn": test_uuid(turn),
        "turn_control": "owner_may_end", "order": ids,
        "movement": { "resource": null, "interpretation": "per_cell", "enforcement": "none" },
        "effect_cleanup": true, "rewind_restore": true, "forward_restore": false,
        "effect_lifecycle": {}
    }));
    let mut docs = vec![scene, actor, combat];
    docs.extend(extra(&p));
    p.make(&p.gm, docs).await;
    p
}

/// Three tokens and their combatants.
fn three(p: &Play) -> Vec<Document> {
    [(A, TOKEN_A), (B, TOKEN_B), (C, TOKEN_C)]
        .into_iter()
        .flat_map(|(id, token_id)| {
            [
                token(p, token_id, None),
                fighter(p, id, creature(Some(token_id), None)),
            ]
        })
        .collect()
}

/// Three fighters and a resource that recovers when a turn ends; the second has spent some.
fn spending(p: &Play) -> Vec<Document> {
    let mut registry = p.doc(0x50, "resource-registry");
    registry.engine = Some(json!({ "resources": { "moves": {
        "name": "Moves", "order": 0,
        "binding": { "kind": "tracked", "max": 30.0, "recover": {
            "turn_start": 0, "turn_end": 30, "round_start": 0, "round_end": 0 } }
    } } }));
    let mut docs = three(p);
    for doc in docs.iter_mut().filter(|doc| doc.id == test_uuid(B)) {
        doc.engine.as_mut().unwrap()["resources"] = json!({ "moves": { "current": 3.0 } });
    }
    docs.push(registry);
    docs
}

/// The order, the turn, the round and whether the encounter runs.
async fn clock(p: &Play) -> Value {
    let engine = p.stored(FIGHT).await.engine.unwrap();
    json!([
        engine["order"],
        engine["turn"],
        engine["round"],
        engine["active"]
    ])
}

/// What `clock` reads for these values.
fn at(order: &[u128], turn: Option<u128>, round: u32, active: bool) -> Value {
    let ids: Vec<Uuid> = order.iter().copied().map(test_uuid).collect();
    json!([ids, turn.map(test_uuid), round, active])
}

/// Sends the combat intent `of` as the GM.
async fn intent(p: &Play, of: fn(CombatInput) -> ClientMsg) {
    let msg = of(CombatInput {
        request_id: Uuid::new_v4(),
        combat_id: test_uuid(FIGHT),
    });
    let rate = crate::ws::PingRateLimiter::new();
    let outcome = handle_combat_intent(p.room.as_ref(), p.repo, &p.gm, msg, 1, &rate).await;
    match outcome {
        crate::commands::Outcome::Done(Some(_)) => {}
        crate::commands::Outcome::Done(None) => panic!("no reply"),
        crate::commands::Outcome::Refused { refusal, .. } => panic!("refused: {}", refusal.reason),
    }
}

#[tokio::test]
async fn the_turn_passes_on_from_one_that_is_deleted() {
    let p = fight(three, &[A, B, C], B).await;
    p.delete(&p.gm, TOKEN_B).await;
    assert!(p.find(B).await.is_none());
    assert_eq!(clock(&p).await, at(&[A, C], Some(C), 1, true));
    // The last of the round: a new one starts.
    p.delete(&p.gm, TOKEN_C).await;
    assert_eq!(clock(&p).await, at(&[A], Some(A), 2, true));
    // Nobody is left: the encounter stays, with no turn.
    p.delete(&p.gm, TOKEN_A).await;
    assert_eq!(clock(&p).await, at(&[], None, 2, false));
}

#[tokio::test]
async fn removing_the_combatant_whose_turn_it_is_passes_the_turn_on() {
    let p = fight(three, &[A, B, C], B).await;
    p.delete(&p.gm, B).await;
    assert_eq!(clock(&p).await, at(&[A, C], Some(C), 1, true));
    assert!(p.find(TOKEN_B).await.is_some());
}

#[tokio::test]
async fn an_event_and_a_token_with_its_own_actor_stay_when_an_actor_goes() {
    const EVENT: u128 = 0x34;
    fn mixed(p: &Play) -> Vec<Document> {
        vec![
            token(p, TOKEN_A, Some(ACTOR)),
            fighter(p, A, creature(Some(TOKEN_A), Some(ACTOR))),
            fighter(p, B, creature(None, Some(ACTOR))),
            token(p, TOKEN_C, None),
            fighter(p, C, creature(Some(TOKEN_C), Some(ACTOR))),
            fighter(
                p,
                EVENT,
                json!({ "type": "event", "lifespan": null, "message": null }),
            ),
        ]
    }
    let p = fight(mixed, &[A, B, C, EVENT], C).await;
    p.delete(&p.gm, ACTOR).await;
    assert_eq!(clock(&p).await, at(&[C, EVENT], Some(C), 1, true));
    assert!(p.find(A).await.is_none() && p.find(B).await.is_none());
}

#[tokio::test]
async fn a_deleted_scene_takes_its_encounters() {
    let p = fight(three, &[A, B, C], B).await;
    let deleted = p.delete(&p.gm, SCENE).await;
    assert!(p.find(FIGHT).await.is_none() && p.find(A).await.is_none());
    p.back(&p.gm, deleted).await;
    assert_eq!(clock(&p).await, at(&[A, B, C], Some(B), 1, true));
}

#[tokio::test]
async fn a_player_deletes_their_token_in_a_fight_and_takes_it_back() {
    let p = fight(three, &[A, B, C], B).await;
    let deleted = p.delete(&p.player, TOKEN_B).await;
    assert_eq!(clock(&p).await, at(&[A, C], Some(C), 1, true));
    let (undone, _) = p.back(&p.player, deleted).await;
    assert!(p.find(TOKEN_B).await.is_some() && p.find(B).await.is_some());
    assert_eq!(clock(&p).await, at(&[A, B, C], Some(B), 1, true));
    p.back(&p.player, undone).await;
    assert!(p.find(B).await.is_none());
    assert_eq!(clock(&p).await, at(&[A, C], Some(C), 1, true));
}

#[tokio::test]
async fn an_undo_after_turns_have_passed_leaves_the_turn_where_it_is() {
    let p = fight(three, &[A, B, C], B).await;
    let deleted = p.delete(&p.gm, TOKEN_B).await;
    intent(&p, ClientMsg::CombatAdvance).await;
    p.back(&p.gm, deleted).await;
    assert_eq!(clock(&p).await, at(&[A, B, C], Some(A), 2, true));
}

#[tokio::test]
async fn going_back_a_turn_does_not_bring_back_a_row_without_its_creature() {
    let p = fight(three, &[A, B, C], A).await;
    for _ in 0..3 {
        intent(&p, ClientMsg::CombatAdvance).await;
    }
    p.delete(&p.gm, TOKEN_B).await;
    intent(&p, ClientMsg::CombatRewind).await;
    assert!(p.find(B).await.is_none());
    assert_eq!(clock(&p).await, at(&[A, C], Some(C), 1, true));
}

#[tokio::test]
async fn a_dry_run_lists_the_row_that_would_go() {
    let p = fight(three, &[A, B, C], B).await;
    let session = AgentSession::new(Uuid::new_v4(), p.gm.user_id, Uuid::nil(), 0);
    let scope = Arc::new(CallScope::new(Arc::new(session), CallMode::DryRun));
    in_call(scope.clone(), p.delete(&p.gm, TOKEN_B)).await;
    let mut report = CallReport::default();
    scope.note(|r| report = std::mem::take(r));
    let goes = |op: &Operation| matches!(op, Operation::Delete { doc } if doc.id == test_uuid(B));
    assert!(report.commands.iter().flat_map(|c| &c.ops).any(goes));
    assert!(p.find(B).await.is_some());
}

#[tokio::test]
async fn an_undo_gives_the_deleted_one_back_with_its_points_still_spent() {
    let p = fight(spending, &[A, B, C], B).await;
    let stored = p.value(B, "/engine/resources").await;
    let deleted = p.delete(&p.gm, TOKEN_B).await;
    p.back(&p.gm, deleted).await;
    assert_eq!(p.value(B, "/engine/resources").await, stored);
}

#[tokio::test]
async fn undoing_two_deletes_of_the_one_on_turn_gives_the_turn_back_to_the_first() {
    let p = fight(three, &[A, B, C], B).await;
    let first = p.delete(&p.gm, TOKEN_B).await;
    let second = p.delete(&p.gm, TOKEN_C).await;
    p.back(&p.gm, second).await;
    p.back(&p.gm, first).await;
    assert_eq!(clock(&p).await, at(&[A, B, C], Some(B), 1, true));
}

/// How many messages the world holds.
async fn messages(p: &Play) -> usize {
    let found = p.repo.query_documents(p.world, "message").await;
    found.unwrap().len()
}

#[tokio::test]
async fn putting_a_change_back_springs_no_trap_but_a_delete_does() {
    let p = fight(three, &[A, B, C], B).await;
    let deleted = p.delete(&p.gm, TOKEN_B).await;
    let (undone, _) = p.back(&p.gm, deleted).await;
    let notice = json!([{ "on": "turn_start",
        "effect": { "type": "chat_notice", "text": "It snaps", "audience": "public" } }]);
    let mut region = p.doc_in(0x60, "region", SCENE);
    region.engine = Some(trigger_region_engine((0, 0), "terrain", notice));
    p.make(&p.gm, vec![region]).await;
    // Whoever is placed in the region after it is made stands in it.
    p.set(&p.gm, TOKEN_C, "/engine/x", json!(60.0)).await;
    let (redone, _) = p.back(&p.gm, undone).await;
    assert_eq!(clock(&p).await, at(&[A, C], Some(C), 1, true));
    assert_eq!(messages(&p).await, 0);
    p.back(&p.gm, redone).await;
    p.delete(&p.gm, TOKEN_B).await;
    assert_eq!(messages(&p).await, 1);
}

#[tokio::test]
async fn undoing_a_token_someone_else_put_into_the_fight_says_its_row_leaves() {
    let p = fight(three, &[A, B, C], A).await;
    let made = p.make(&p.gm, vec![token(&p, 0x44, None)]).await;
    let row = fighter(&p, 0x34, creature(Some(0x44), None));
    p.make(&p.other, vec![row]).await;
    let (_, notes) = p.back(&p.gm, made).await;
    assert_eq!(
        notes,
        [(UndoWarningKind::RemovedInside, test_uuid(0x44), None)]
    );
    assert!(p.find(0x34).await.is_none());
}

/// An effect of three turns of `anchor`, or of whoever hosts it.
fn effect(p: &Play, id: u128, anchor: Option<u128>) -> Document {
    let mut doc = p.doc(id, "effect");
    doc.engine = Some(json!({
        "active": true, "transfer": false, "lifecycle": null, "origin": null,
        "duration": {
            "amount": 3, "unit": "turns", "expires": "turn_start",
            "anchor": anchor.map(test_uuid)
        }
    }));
    doc
}

/// `three`, the first one an actor that carries an effect counting the second's turns and one
/// of its own.
fn counting(p: &Play) -> Vec<Document> {
    const BEARER: u128 = 0x21;
    let mut bearer = p.doc(BEARER, "actor");
    bearer.engine = Some(json!({
        "displayName": "Fixture Bearer",
        "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square", "conditions": [],
        "prototype": false, "vision": null
    }));
    let effects = vec![effect(p, 0x51, Some(B)), effect(p, 0x52, None)];
    bearer.embedded.insert("effect".into(), effects);
    let mut docs = three(p);
    for doc in docs.iter_mut().filter(|doc| doc.id == test_uuid(A)) {
        *doc = fighter(p, A, creature(None, Some(BEARER)));
    }
    docs.push(bearer);
    docs
}

/// The ids of the effects the bearer of `counting` carries.
async fn carried(p: &Play) -> Vec<Uuid> {
    let bearer = p.stored(0x21).await;
    bearer.embedded["effect"].iter().map(|e| e.id).collect()
}

#[tokio::test]
async fn one_undo_brings_back_a_deleted_creature_and_the_effects_that_counted_its_turns() {
    let p = fight(counting, &[A, B, C], C).await;
    let deleted = p.delete(&p.gm, TOKEN_B).await;
    assert_eq!(carried(&p).await, [test_uuid(0x52)]);
    p.back(&p.gm, deleted).await;
    assert!(p.find(B).await.is_some());
    assert_eq!(carried(&p).await, [test_uuid(0x51), test_uuid(0x52)]);
}

#[tokio::test]
async fn an_effect_that_counted_a_deleted_one_comes_back_after_the_turn_moved_on() {
    let p = fight(counting, &[A, B, C], C).await;
    let deleted = p.delete(&p.gm, TOKEN_B).await;
    intent(&p, ClientMsg::CombatAdvance).await;
    p.back(&p.gm, deleted).await;
    assert_eq!(carried(&p).await, [test_uuid(0x51), test_uuid(0x52)]);
}

#[tokio::test]
async fn an_effect_comes_back_to_a_creature_that_someone_else_changed_since() {
    let p = fight(counting, &[A, B, C], C).await;
    let deleted = p.delete(&p.gm, TOKEN_B).await;
    p.set(&p.other, 0x21, "/engine/displayName", json!("Renamed"))
        .await;
    p.back(&p.gm, deleted).await;
    assert_eq!(carried(&p).await, [test_uuid(0x51), test_uuid(0x52)]);
    assert_eq!(
        p.value(0x21, "/engine/displayName").await,
        Some(json!("Renamed"))
    );
}
