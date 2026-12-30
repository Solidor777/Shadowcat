//! This module keeps effects running for a creature that has left its fight.
//!
//! An effect anchored to a combatant counts that combatant's turns. When the combatant leaves,
//! `release` follows `CombatEngine::effect_link` for every such effect stored elsewhere: it is
//! deleted, or it counts the initiative the combatant had (`Duration::count`). `pass` then counts
//! those down each time the order passes the number, and `round` at the round boundaries.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::HashSet;

use serde_json::json;
use uuid::Uuid;

use crate::combat::effects::{
    collect_counted, collect_effects, effect_path, expire_by_policy, set_effect_field, tick,
    EffectRef, EffectSweep,
};
use crate::combat::ops::set_engine;
use crate::combat::{CombatError, CombatSnapshot, Combatant};
use crate::data::command::Operation;
use crate::data::engine::combat::{
    CombatantKind, DurationUnit, EffectLink, ExpiryPoint, InitiativeCount,
};
use crate::data::DataError;

use super::Working;

/// Where the order stands, as an initiative, for the effects that count one.
pub(super) struct Clock {
    /// The initiative of the last turn entered; `None` before the first. A turn holder with no
    /// initiative stands below every number.
    at: Option<f64>,
    /// Whether a round has started since that turn.
    wrapped: bool,
    /// Whether the turns being entered are owed ones, given out of order: they neither pass a
    /// number nor move the clock.
    pub(super) held: bool,
}

/// The number the order stands at during `id`'s turn.
fn standing(combatants: &[Combatant], id: Uuid) -> f64 {
    combatants
        .iter()
        .find(|c| c.doc.id == id)
        .and_then(|c| c.engine.initiative)
        .unwrap_or(f64::NEG_INFINITY)
}

impl Clock {
    /// The clock of an encounter whose turn `turn` holds.
    pub(super) fn of(turn: Option<Uuid>, combatants: &[Combatant]) -> Self {
        Clock {
            at: turn.map(|id| standing(combatants, id)),
            wrapped: false,
            held: false,
        }
    }

    /// Notes that a new round has started.
    pub(super) fn wrap(&mut self) {
        self.wrapped = true;
    }
}

/// Whether the order, going down from `from` to `to` (through the end of the round when
/// `wrapped`), reaches `number`.
fn reaches(from: f64, to: f64, wrapped: bool, number: f64) -> bool {
    if wrapped {
        number < from || number >= to
    } else {
        from > number && number >= to
    }
}

/// The effects counting an initiative that `due` picks, ticked at `boundary` in `unit`.
fn count_down(
    w: &mut Working,
    boundary: ExpiryPoint,
    unit: DurationUnit,
    due: impl Fn(f64) -> bool,
) -> Result<(), CombatError> {
    let defaults = w.engine.effect_lifecycle.clone();
    for (anchor, effect) in due_effects(w, &due) {
        let sweep = tick(
            &w.hosts,
            std::slice::from_ref(&effect),
            boundary,
            unit,
            &defaults,
        )?;
        apply(w, anchor, sweep)?;
    }
    Ok(())
}

/// The effects counting an initiative that `due` picks, each with the combatant it was anchored
/// to, read from the working hosts as they stand.
fn due_effects(w: &Working, due: &impl Fn(f64) -> bool) -> Vec<(Uuid, EffectRef)> {
    collect_counted(&w.hosts, w.combat.id)
        .into_iter()
        .filter(|(_, r)| {
            let count = r.engine.duration.as_ref().and_then(|d| d.count);
            count.is_some_and(|c| due(c.initiative))
        })
        .collect()
}

/// Writes what a sweep of `anchor`'s effect produced.
fn apply(w: &mut Working, anchor: Uuid, mut sweep: EffectSweep) -> Result<(), CombatError> {
    w.eval_failures.append(&mut sweep.failures);
    w.record_expired(anchor, sweep.expired);
    w.commit_host_ops(sweep.ops)
}

/// Moves the clock to `id`'s turn and gives every effect whose number the order passed on the
/// way the turn it counts: both turn boundaries, and the turn-end expiry policy.
pub(super) fn pass(w: &mut Working, id: Uuid) -> Result<(), CombatError> {
    if w.clock.held {
        return Ok(());
    }
    let to = standing(&w.combatants, id);
    let wrapped = std::mem::take(&mut w.clock.wrapped);
    let Some(from) = w.clock.at.replace(to) else {
        return Ok(());
    };
    let due = |number| reaches(from, to, wrapped, number);
    count_down(w, ExpiryPoint::TurnStart, DurationUnit::Turns, due)?;
    count_down(w, ExpiryPoint::TurnEnd, DurationUnit::Turns, due)?;
    if w.engine.effect_cleanup {
        let defaults = w.engine.effect_lifecycle.clone();
        for (anchor, effect) in due_effects(w, &due) {
            if effect.engine.active {
                let effects = std::slice::from_ref(&effect);
                let sweep = expire_by_policy(&w.hosts, effects, |f| f.on_turn_end, &defaults)?;
                apply(w, anchor, sweep)?;
            }
        }
    }
    Ok(())
}

/// Counts the round boundaries of a new round on every effect that counts an initiative: its
/// creature takes no part in the order, so no combatant's sweep reaches it.
pub(super) fn round(w: &mut Working) -> Result<(), CombatError> {
    count_down(w, ExpiryPoint::RoundEnd, DurationUnit::Rounds, |_| true)?;
    count_down(w, ExpiryPoint::RoundStart, DurationUnit::Rounds, |_| true)
}

/// Follows `CombatEngine::effect_link` for the effects anchored to the combatants `gone`, which
/// are still in `w.combatants`. A host that is only a leaving creature's own token or actor is
/// left as it is. Returns the effects to delete, as host and effect id, for `delete`.
pub(super) fn release(
    w: &mut Working,
    gone: &HashSet<Uuid>,
) -> Result<Vec<(Uuid, Uuid)>, CombatError> {
    let creature = |c: &Combatant| match &c.engine.kind {
        CombatantKind::Actor { token_id, actor_id } => [*token_id, *actor_id],
        CombatantKind::Event { .. } => [None, None],
    };
    let (leaving, staying): (Vec<&Combatant>, Vec<&Combatant>) =
        w.combatants.iter().partition(|c| gone.contains(&c.doc.id));
    let kept: HashSet<Uuid> = staying.into_iter().flat_map(creature).flatten().collect();
    let own: HashSet<Uuid> = leaving
        .iter()
        .flat_map(|c| creature(c))
        .flatten()
        .filter(|host| !kept.contains(host))
        .collect();
    let view = w.view();
    let anchored: Vec<(Option<f64>, EffectRef)> = view
        .combatants
        .iter()
        .filter(|c| gone.contains(&c.doc.id))
        .flat_map(|c| {
            collect_effects(&view, c)
                .into_iter()
                .filter(|r| {
                    let anchor = r.engine.duration.as_ref().and_then(|d| d.anchor);
                    anchor == Some(c.doc.id) && !own.contains(&r.host)
                })
                .map(|r| (c.engine.initiative, r))
        })
        .collect();
    let mut doomed = Vec::new();
    for (initiative, effect) in anchored {
        match initiative.filter(|_| w.engine.effect_link == EffectLink::Initiative) {
            Some(initiative) => {
                let host = w.hosts.get(&effect.host).ok_or(CombatError::NotFound)?;
                let count = InitiativeCount {
                    combat: w.combat.id,
                    initiative,
                };
                let change =
                    set_effect_field(host, &effect.path, "/engine/duration/count", json!(count))?;
                w.commit_host_ops(vec![Operation::Update {
                    doc_id: effect.host,
                    changes: vec![change],
                }])?;
            }
            None => doomed.push((effect.host, effect.id)),
        }
    }
    Ok(doomed)
}

/// Deletes these effects. Each collection that loses one is written whole, against the stored
/// host in `snap`, in place of everything this transition wrote inside it: a delete moves the
/// later entries, and `apply_intent` checks every change of one update against one stored image.
pub(super) fn delete(
    w: &mut Working,
    snap: &CombatSnapshot,
    doomed: &[(Uuid, Uuid)],
) -> Result<(), CombatError> {
    let mut emptied: Vec<(Uuid, String)> = Vec::new();
    for &(host_id, effect) in doomed {
        let host = w.hosts.get(&host_id).ok_or(CombatError::NotFound)?;
        let Some(path) = effect_path(host, effect) else {
            continue;
        };
        let Some((collection, index)) = path.rsplit_once('/') else {
            continue;
        };
        let index: usize = index.parse().map_err(|_| CombatError::NotFound)?;
        let mut value = serde_json::to_value(host).map_err(DataError::from)?;
        if let Some(list) = value
            .pointer_mut(collection)
            .and_then(serde_json::Value::as_array_mut)
        {
            list.remove(index);
        }
        w.hosts.insert(
            host_id,
            serde_json::from_value(value).map_err(DataError::from)?,
        );
        let written = (host_id, collection.to_string());
        if !emptied.contains(&written) {
            emptied.push(written);
        }
    }
    for (host_id, collection) in emptied {
        let inside = format!("{collection}/");
        for op in &mut w.ops {
            if let Operation::Update { doc_id, changes } = op {
                if *doc_id == host_id {
                    changes.retain(|c| !c.path.starts_with(&inside));
                }
            }
        }
        w.ops
            .retain(|op| !matches!(op, Operation::Update { changes, .. } if changes.is_empty()));
        let stored = snap.hosts.get(&host_id).ok_or(CombatError::NotFound)?;
        let left = w.hosts.get(&host_id).ok_or(CombatError::NotFound)?;
        let left = serde_json::to_value(left).map_err(DataError::from)?;
        let list = left.pointer(&collection).cloned().unwrap_or(json!([]));
        let change = set_engine(stored, &collection, list)?;
        w.ops.push(Operation::Update {
            doc_id: host_id,
            changes: vec![change],
        });
    }
    Ok(())
}
