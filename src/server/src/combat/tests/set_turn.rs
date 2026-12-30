use super::history::rebuild;
use super::*;
use crate::data::command::Operation;
use crate::data::engine::TriggerEvent;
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
    start_from(four())
}

/// The combatants of `four`, started.
fn start_from((mut snap, ids): (CombatSnapshot, [Uuid; 4])) -> (CombatSnapshot, [Uuid; 4]) {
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

/// The turn starts and ends one Next round step crosses, in crossing order.
fn turn_steps(snap: &CombatSnapshot) -> Vec<(TriggerEvent, Uuid)> {
    let (_, plan) = advance_round_with_trigger_plan(snap, WORLD, Uuid::nil(), 0).unwrap();
    plan.iter()
        .filter_map(|boundary| Some((boundary.event, boundary.combatant?)))
        .collect()
}

#[test]
fn next_round_after_picked_turns_steps_only_those_without_a_turn() {
    let (snap, [a, b, c, d]) = started();
    let on_c = set_to(&snap, c);
    let both = |id| [(TriggerEvent::TurnStart, id), (TriggerEvent::TurnEnd, id)];
    let step = |end, unacted: [Uuid; 2]| {
        let mut steps = vec![(TriggerEvent::TurnEnd, end)];
        steps.extend(unacted.into_iter().flat_map(both));
        steps.push((TriggerEvent::TurnStart, a));
        steps
    };
    // B stands before the one who has the turn and has not acted yet.
    assert_eq!(turn_steps(&on_c), step(c, [d, b]));
    assert_eq!(turn_steps(&set_to(&on_c, a)), step(a, [b, d]));
}

#[test]
fn turns_taken_rises_with_every_turn_and_falls_on_a_step_back() {
    let (snap, [a, _, c, _]) = started();
    let on_c = set_to(&snap, c);
    let on_a = set_to(&on_c, a);
    let back = after(&on_a, &rewind(&on_a, 0).unwrap());
    assert!(on_c.engine.turns_taken > snap.engine.turns_taken);
    assert!(on_a.engine.turns_taken > on_c.engine.turns_taken);
    assert_eq!(back.engine.turns_taken, on_c.engine.turns_taken);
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

/// `started` with initiatives rolled before Start, ranking the combatants A, B, C, D.
fn rolled() -> (CombatSnapshot, [Uuid; 4]) {
    let (mut snap, ids) = four();
    for (c, initiative) in snap.combatants.iter_mut().zip([40.0, 30.0, 20.0, 10.0]) {
        c.engine.initiative = Some(initiative);
        c.doc.engine = Some(serde_json::to_value(&c.engine).unwrap());
    }
    start_from((snap, ids))
}

/// `snap` after `order` is written as the turn order.
fn ordered(snap: &CombatSnapshot, order: Vec<Uuid>) -> CombatSnapshot {
    after(snap, &set_order(snap, order).unwrap())
}

/// `snap` after one Next.
fn next(snap: &CombatSnapshot) -> CombatSnapshot {
    after(snap, &advance(snap, WORLD, Uuid::nil(), 0).unwrap())
}

#[test]
fn a_rewind_keeps_a_hand_set_order() {
    let (snap, [a, b, c, d]) = rolled();
    let on_c = next(&ordered(&snap, vec![a, c, b, d]));
    let back = after(&on_c, &rewind(&on_c, 0).unwrap());
    assert_eq!(
        (back.engine.turn, back.engine.order.clone()),
        (Some(a), vec![a, c, b, d])
    );
    assert_eq!(next(&back).engine.turn, Some(c));
}

#[test]
fn a_next_after_a_rewind_follows_a_hand_set_order() {
    let (mut snap, [a, b, c, d]) = rolled();
    snap.engine.forward_restore = true;
    snap.combat.engine = Some(serde_json::to_value(&snap.engine).unwrap());
    let on_b = next(&snap);
    let back = after(&on_b, &rewind(&on_b, 0).unwrap());

    // The recorded turn is still the one that follows: it is replayed.
    let replayed = next(&ordered(&back, vec![a, b, d, c]));
    assert_eq!(
        (replayed.engine.turn, replayed.engine.order.clone()),
        (Some(b), vec![a, b, d, c])
    );
    assert_eq!(next(&replayed).engine.turn, Some(d));

    // Another one follows now: the clock goes to it, not to the recorded turn.
    let walked = next(&ordered(&back, vec![a, c, b, d]));
    assert_eq!(
        (walked.engine.turn, walked.engine.order.clone()),
        (Some(c), vec![a, c, b, d])
    );
}

#[test]
fn a_combatant_a_rewind_brings_back_returns_behind_the_one_it_followed() {
    let (mut snap, [a, b, c, d]) = rolled();
    let mut event = event_combatant(14, snap.combat.id, Some(1), None);
    event.engine.initiative = Some(35.0);
    event.doc.engine = Some(serde_json::to_value(&event.engine).unwrap());
    let id = event.doc.id;
    snap.engine.order.insert(1, id);
    snap.combat.engine = Some(serde_json::to_value(&snap.engine).unwrap());
    snap.combatants.push(event);
    // The event resolves on the way to B and is deleted.
    let on_b = next(&snap);
    let written = ordered(&on_b, vec![a, b, d, c]);
    let back = after(&written, &rewind(&written, 0).unwrap());
    assert_eq!(back.engine.order, vec![a, id, b, d, c]);
}

/// `snap` after its combatants roll `initiatives` anew, which sorts the order by them.
fn rerolled(snap: &CombatSnapshot, initiatives: [f64; 4]) -> CombatSnapshot {
    let mut next = after(snap, &[]);
    for (number, initiative) in (10..).zip(initiatives) {
        let id = crate::test_ids::test_uuid(number);
        let c = next.combatants.iter_mut().find(|c| c.doc.id == id);
        let c = c.expect("combatant of `four`");
        c.engine.initiative = Some(initiative);
        c.doc.engine = Some(serde_json::to_value(&c.engine).unwrap());
    }
    after(&next, &sort(&next).unwrap())
}

#[test]
fn a_rewind_and_a_replay_past_a_roll_sort_by_the_numbers_they_bring_back() {
    let (mut snap, [a, b, c, d]) = rolled();
    snap.engine.forward_restore = true;
    snap.combat.engine = Some(serde_json::to_value(&snap.engine).unwrap());
    let round_two = next(&next(&next(&next(&snap))));
    let on_d = next(&rerolled(&round_two, [40.0, 10.0, 20.0, 30.0]));
    assert_eq!((on_d.engine.round, on_d.engine.turn), (2, Some(d)));

    let mut back = after(&on_d, &rewind(&on_d, 0).unwrap());
    back = after(&back, &rewind(&back, 0).unwrap());
    assert_eq!(
        (back.engine.turn, back.engine.order.clone()),
        (Some(d), vec![a, b, c, d])
    );

    let replayed = next(&next(&back));
    assert_eq!(
        (replayed.engine.turn, replayed.engine.order.clone()),
        (Some(d), vec![a, d, c, b])
    );
}

#[test]
fn a_replay_stops_on_an_entry_that_resolves_by_itself() {
    let defeated: fn(&mut CombatSnapshot) = |snap| {
        snap.combatants[1].engine.defeated = true;
        snap.combatants[1].doc.engine =
            Some(serde_json::to_value(&snap.combatants[1].engine).unwrap());
    };
    let hidden: fn(&mut CombatSnapshot) =
        |snap| snap.combatants[1].doc.permissions.default = DocRole::None;
    let event: fn(&mut CombatSnapshot) =
        |snap| snap.combatants[1] = event_combatant(11, snap.combat.id, Some(1), None);
    for change in [defeated, hidden, event] {
        let (mut snap, ids) = four();
        change(&mut snap);
        let (mut snap, [a, b, c, _]) = start_from((snap, ids));
        snap.engine.forward_restore = true;
        snap.combat.engine = Some(serde_json::to_value(&snap.engine).unwrap());
        let on_c = next(&snap);
        assert_eq!(on_c.engine.turn, Some(c));
        let on_b = after(&on_c, &rewind(&on_c, 0).unwrap());
        let on_a = after(&on_b, &rewind(&on_b, 0).unwrap());
        assert_eq!(on_a.engine.turn, Some(a));
        // A Next that walked the live clock would pass B and land on C.
        let replayed = next(&on_a);
        assert_eq!(replayed.engine.turn, Some(b));
        assert_eq!(next(&replayed).engine.turn, Some(c));
    }
}

#[test]
fn a_next_after_a_rewind_replays_a_hand_picked_turn() {
    let (mut snap, [a, b, c, d]) = started();
    snap.engine.forward_restore = true;
    snap.combat.engine = Some(serde_json::to_value(&snap.engine).unwrap());
    let on_d = set_to(&snap, d);
    let back = after(&on_d, &rewind(&on_d, 0).unwrap());

    let replayed = next(&back);
    assert_eq!(
        (replayed.engine.turn, replayed.engine.order.clone()),
        (Some(d), vec![a, b, c, d])
    );

    // An order written after the rewind decides instead.
    let walked = next(&ordered(&back, vec![a, c, b, d]));
    assert_eq!(walked.engine.turn, Some(c));
}
