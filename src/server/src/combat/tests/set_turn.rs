use super::history::rebuild;
use super::*;
use crate::data::command::Operation;
use serde_json::Value;

/// Four combatants in the order A, B, C, D, each with an effect that ends with its own turn, in a
/// running encounter where A has the turn.
fn four() -> (CombatSnapshot, [Uuid; 4]) {
    let combat = crate::test_ids::test_uuid(1);
    let combatants: Vec<Combatant> = (0..4)
        .map(|i| actor_combatant(10 + i, combat, 0x1A + i, None, false, 0.0))
        .collect();
    let ids = [0, 1, 2, 3].map(|i: usize| combatants[i].doc.id);
    let hosts = (0..4)
        .map(|i| actor_with_effect(0x1A + i, None, 1, ExpiryPoint::TurnEnd, DurationUnit::Turns))
        .collect();
    let snap = snapshot(
        combat_engine(ids.to_vec(), Some(ids[0]), 1, true),
        combatants,
        hosts,
    );
    (snap, ids)
}

/// `snap` with the ops of one transition applied.
fn after(snap: &CombatSnapshot, ops: &[Operation]) -> CombatSnapshot {
    rebuild(snap, apply(snap, ops))
}

/// `snap` after `target` is given the turn.
fn set_to(snap: &CombatSnapshot, target: Uuid) -> CombatSnapshot {
    let (ops, _) = set_turn_with_trigger_plan(snap, target, WORLD, Uuid::nil(), 0).unwrap();
    after(snap, &ops)
}

/// The changes `ops` makes to the documents `ids`.
fn changes_to(ops: &[Operation], ids: &[Uuid]) -> Vec<Value> {
    ops.iter()
        .filter(|op| matches!(op, Operation::Update { doc_id, .. } if ids.contains(doc_id)))
        .map(|op| serde_json::to_value(op).unwrap())
        .collect()
}

#[test]
fn the_outgoing_and_the_chosen_get_their_steps_and_nobody_between() {
    let (snap, [a, b, c, d]) = four();
    let host = |i: u128| crate::test_ids::test_uuid(0x1A + i);
    let (ops, _) = set_turn_with_trigger_plan(&snap, d, WORLD, Uuid::nil(), 0).unwrap();

    let between = [b, c, host(1), host(2)];
    assert!(changes_to(&ops, &between).is_empty(), "{ops:?}");

    let next_in_order = CombatSnapshot {
        engine: combat_engine(vec![a, d, b, c], Some(a), 1, true),
        ..four().0
    };
    let advanced = advance(&next_in_order, WORLD, Uuid::nil(), 0).unwrap();
    let of_both = [a, d, host(0), host(3)];
    assert_eq!(changes_to(&ops, &of_both), changes_to(&advanced, &of_both));
    assert!(
        !changes_to(&ops, &[host(0)]).is_empty(),
        "A's effect ran out"
    );

    let done = after(&snap, &ops);
    assert_eq!(
        (done.engine.turn, done.engine.round, done.engine.order),
        (Some(d), 1, vec![a, b, c, d])
    );
}

/// A running encounter of four with the history that Start writes.
fn started() -> (CombatSnapshot, [Uuid; 4]) {
    let (mut snap, ids) = four();
    snap.engine = combat_engine(ids.to_vec(), None, 0, false);
    snap.combat.engine = Some(serde_json::to_value(&snap.engine).unwrap());
    let ops = start(&snap, 0, WORLD, Uuid::nil()).unwrap();
    (after(&snap, &ops), ids)
}

#[test]
fn a_rewind_returns_to_the_turn_before() {
    let (snap, [a, _, c, _]) = started();
    let set = set_to(&snap, c);
    let back = after(&set, &rewind(&set, 0).unwrap());
    assert_eq!(back.engine.turn, Some(a));
}

#[test]
fn setting_the_turn_drops_the_redo_records() {
    let (snap, [_, b, c, d]) = started();
    let on_b = after(&snap, &advance(&snap, WORLD, Uuid::nil(), 0).unwrap());
    assert_eq!(on_b.engine.turn, Some(b));
    let back = after(&on_b, &rewind(&on_b, 0).unwrap());
    let set = set_to(&back, c);
    let on = after(&set, &advance(&set, WORLD, Uuid::nil(), 0).unwrap());
    assert_eq!(on.engine.turn, Some(d));
}

#[test]
fn a_hidden_and_a_defeated_combatant_can_be_chosen() {
    let (mut snap, [_, b, c, _]) = four();
    snap.combatants[1].doc.permissions.default = DocRole::None;
    snap.combatants[2].engine.defeated = true;
    snap.combatants[2].doc.engine = Some(serde_json::to_value(&snap.combatants[2].engine).unwrap());
    let hidden = set_to(&snap, b);
    assert_eq!(hidden.engine.turn, Some(b));
    assert_eq!(set_to(&hidden, c).engine.turn, Some(c));
}

/// The refusal of giving `target` the turn in `snap`.
fn refusal(snap: &CombatSnapshot, target: Uuid) -> Result<(), CombatError> {
    set_turn_with_trigger_plan(snap, target, WORLD, Uuid::nil(), 0).map(|_| ())
}

#[test]
fn a_turn_cannot_be_set_in_a_combat_that_is_not_running() {
    let (mut snap, [_, b, ..]) = four();
    snap.engine.active = false;
    assert!(matches!(refusal(&snap, b), Err(CombatError::NotRunning)));
}

#[test]
fn a_turn_cannot_be_set_to_an_id_outside_the_combat() {
    let (snap, _) = four();
    let outside = crate::test_ids::test_uuid(99);
    assert!(matches!(
        refusal(&snap, outside),
        Err(CombatError::NotInCombat)
    ));
}

#[test]
fn an_event_cannot_be_given_the_turn() {
    let (mut snap, _) = four();
    let event = event_combatant(14, snap.combat.id, Some(1), None);
    let id = event.doc.id;
    snap.engine.order.push(id);
    snap.combatants.push(event);
    assert!(matches!(refusal(&snap, id), Err(CombatError::EventTurn)));
}

#[test]
fn the_one_who_has_the_turn_cannot_be_given_it() {
    let (snap, [a, ..]) = four();
    assert!(matches!(refusal(&snap, a), Err(CombatError::Empty)));
}

#[test]
fn a_new_order_keeps_the_current_turn() {
    let (mut snap, [a, b, c, d]) = four();
    snap.engine.active = false;
    snap.combat.engine = Some(serde_json::to_value(&snap.engine).unwrap());
    let done = after(&snap, &set_order(&snap, vec![d, c, b, a]).unwrap());
    assert_eq!(
        (done.engine.order.clone(), done.engine.turn),
        (vec![d, c, b, a], Some(a))
    );
    assert!(matches!(
        set_order(&done, vec![d, c, b, a]),
        Err(CombatError::Empty)
    ));
}

#[test]
fn an_order_that_misses_repeats_or_adds_an_id_is_refused() {
    let (snap, [a, b, c, d]) = four();
    let added = crate::test_ids::test_uuid(99);
    for order in [
        vec![b, a, c],
        vec![b, a, c, d, d],
        vec![b, a, c, c],
        vec![b, a, c, d, added],
    ] {
        assert!(matches!(
            set_order(&snap, order),
            Err(CombatError::BadOrder)
        ));
    }
}
