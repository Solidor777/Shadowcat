use super::history::rebuild;
use super::*;
use crate::combat::transition::leave;
use crate::data::engine::combat::{EffectLink, InitiativeCount};

/// The number each of the four stands at, highest first.
const NUMBERS: [f64; 4] = [20.0, 15.0, 10.0, 5.0];

/// The id of the combatant at `i` in the order.
fn combatant(i: u128) -> Uuid {
    crate::test_ids::test_uuid(10 + i)
}

/// A turn-counting effect of `remaining` turns that expires when a turn starts.
fn counting(id: u128, anchor: Option<Uuid>, remaining: u32) -> Document {
    let host = actor_with_effect(
        id,
        anchor,
        remaining,
        ExpiryPoint::TurnStart,
        DurationUnit::Turns,
    );
    host.embedded["effect"][0].clone()
}

/// Four combatants in order, started, so the first has the turn. The first one's actor carries an
/// effect counting each of the `anchored` combatants' turns, then one of its own.
fn fight(link: EffectLink, initiative: bool, anchored: &[u128]) -> CombatSnapshot {
    let combat = crate::test_ids::test_uuid(1);
    let combatants: Vec<Combatant> = (0..4)
        .map(|i| {
            let mut c = actor_combatant(10 + i, combat, 0x1A + i, None, false, 0.0);
            c.engine.initiative = initiative.then_some(NUMBERS[i as usize]);
            c.doc.engine = Some(serde_json::to_value(&c.engine).unwrap());
            c
        })
        .collect();
    let mut host = actor_with_effect(0x1A, None, 9, ExpiryPoint::TurnStart, DurationUnit::Turns);
    let own = host.embedded["effect"][0].clone();
    let mut effects: Vec<Document> = anchored
        .iter()
        .map(|&i| counting(0x40 + i, Some(combatant(i)), 3))
        .collect();
    effects.push(own);
    host.embedded.insert("effect".into(), effects);
    let ids = combatants.iter().map(|c| c.doc.id).collect();
    let mut snap = snapshot(combat_engine(ids, None, 0, false), combatants, vec![host]);
    // Start takes the rule from the settings chain.
    snap.chain.1 = Some(CombatDefaults {
        effect_link: Some(link),
        ..Default::default()
    });
    let ops = start(&snap, 0, WORLD, Uuid::nil()).unwrap();
    rebuild(&snap, apply(&snap, &ops))
}

/// `snap` after these combatants leave.
fn without(snap: &CombatSnapshot, gone: &[u128]) -> CombatSnapshot {
    let gone = gone.iter().map(|&i| combatant(i)).collect();
    let (ops, _) = leave(snap, &gone, 0, WORLD, Uuid::nil()).unwrap();
    rebuild(snap, apply(snap, &ops))
}

/// `snap` after Next.
fn next(snap: &CombatSnapshot) -> CombatSnapshot {
    let ops = advance(snap, WORLD, Uuid::nil(), 0).unwrap();
    rebuild(snap, apply(snap, &ops))
}

/// The engines of the effects on the first one's actor, in their order.
fn effects(snap: &CombatSnapshot) -> Vec<EffectEngine> {
    snap.hosts[&crate::test_ids::test_uuid(0x1A)].embedded["effect"]
        .iter()
        .map(|e| serde_json::from_value(e.engine.clone().unwrap()).unwrap())
        .collect()
}

/// What is left of each effect on the first one's actor.
fn remaining(snap: &CombatSnapshot) -> Vec<u32> {
    effects(snap)
        .iter()
        .map(|e| e.duration.as_ref().unwrap().remaining.unwrap())
        .collect()
}

#[test]
fn a_turn_linked_effect_goes_with_the_creature_and_a_step_back_keeps_the_rest_apart() {
    let started = fight(EffectLink::Turn, true, &[1]);
    let left = without(&started, &[1]);
    // The first one's own effect was ticked by its turn and moves up to the freed place.
    assert_eq!(remaining(&left), [8]);
    let on = next(&left);
    let ops = rewind(&on, 0).unwrap();
    let back = rebuild(&on, apply(&on, &ops));
    assert_eq!(remaining(&back), [8]);
}

#[test]
fn an_initiative_linked_effect_counts_down_each_time_the_order_passes_its_number() {
    let started = fight(EffectLink::Initiative, true, &[1, 3]);
    let left = without(&started, &[1, 3]);
    let count = effects(&left)[0].duration.as_ref().unwrap().count;
    assert_eq!(
        count,
        Some(InitiativeCount {
            combat: left.combat.id,
            initiative: 15.0
        })
    );
    assert_eq!(remaining(&left), [3, 3, 8]);
    // From 20 down to 10 passes 15.
    let third = next(&left);
    assert_eq!(remaining(&third), [2, 3, 8]);
    // Across the round's end passes 5, which is below everyone left.
    let wrapped = next(&third);
    assert_eq!(remaining(&wrapped), [2, 2, 7]);
    let ran_out = next(&next(&next(&next(&wrapped))));
    assert_eq!(remaining(&ran_out)[..2], [0, 0]);
    assert!(effects(&ran_out)[..2].iter().all(|e| !e.active));
}

#[test]
fn an_initiative_linked_effect_of_a_creature_without_one_is_deleted() {
    let started = fight(EffectLink::Initiative, false, &[1]);
    assert_eq!(remaining(&without(&started, &[1])).len(), 1);
}
