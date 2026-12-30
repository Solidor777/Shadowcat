//! Taking back a change after which the server moved encounters on, their creatures or their
//! combatants deleted, and doing it again.
//!
//! The server made those writes, so they need no right of the person's. The clock is only put back
//! when no write of it since still stands: then the deleted combatant returns at its old place in the
//! order and everything else of the encounter stays as it is. An effect that was removed because it
//! counted the turns of the deleted combatant goes back in every case.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::{HashMap, HashSet};

use serde_json::Value;
use uuid::Uuid;

use super::build::Change;
use crate::data::command::{Command, Operation};
use crate::data::document::Document;
use crate::data::engine::combat::{CombatantEngine, CombatantKind};
use crate::data::engine::{COMBATANT_DOC_TYPE, COMBAT_DOC_TYPE};
use crate::data::permission::paths_overlap;
use crate::data::repository::Repository;
use crate::data::undo_record::{FieldTrace, UndoKind};
use crate::data::DataError;

/// What a change did to encounters.
pub(super) struct LeftFights {
    /// The encounters that the server changed when a combatant of theirs was deleted.
    pub(super) combats: HashSet<Uuid>,
    /// Whether a later write of the turn, round or running state of one of them still stands.
    pub(super) moved_on: bool,
    /// The deleted combatants of those encounters.
    gone: HashSet<Uuid>,
    /// The combatants the change made along with their creature. Taking the creature away takes
    /// them out by itself, so they are not deleted by name.
    pub(super) rejoined: HashSet<Uuid>,
}

impl LeftFights {
    /// Reads what `change` did.
    pub(super) async fn of(repo: &dyn Repository, change: &Change<'_>) -> Result<Self, DataError> {
        let command = &change.stored.command;
        let by_server: HashSet<Uuid> = change.record.by_server.iter().copied().collect();
        let created: HashSet<Uuid> = command
            .ops
            .iter()
            .filter_map(|op| match op {
                Operation::Create { doc } => Some(doc.id),
                _ => None,
            })
            .collect();
        let mut combats = HashSet::new();
        let mut rejoined = HashSet::new();
        let mut gone = HashSet::new();
        let deleted: HashSet<Uuid> = command
            .ops
            .iter()
            .filter_map(|op| match op {
                Operation::Delete { doc } => Some(doc.id),
                _ => None,
            })
            .collect();
        for op in &command.ops {
            match op {
                Operation::Delete { doc } if doc.doc_type == COMBATANT_DOC_TYPE => {
                    let stayed = doc.parent_id.filter(|id| !deleted.contains(id));
                    if let Some(combat) = stayed.filter(|id| by_server.contains(id)) {
                        combats.insert(combat);
                        gone.insert(doc.id);
                    }
                }
                Operation::Create { doc }
                    if creature(doc).is_some_and(|c| created.contains(&c)) =>
                {
                    rejoined.insert(doc.id);
                }
                _ => {}
            }
        }
        let mut moved_on = false;
        if !combats.is_empty() {
            let ids: Vec<Uuid> = combats.iter().copied().collect();
            let since = repo
                .changes_touching(command.world_id, command.seq, &ids)
                .await?;
            moved_on = still_stands(repo, command.world_id, &since, &combats).await?;
        }
        Ok(Self {
            combats,
            moved_on,
            gone,
            rejoined,
        })
    }

    /// Whether the change took a combatant out of an encounter.
    pub(super) fn any(&self) -> bool {
        !self.combats.is_empty()
    }

    /// Whether `field` is an effect that counted the turns of a deleted combatant and was removed
    /// along with it. It goes back also when nothing else beside the encounter does.
    pub(super) fn counted(&self, field: &FieldTrace) -> bool {
        let anchor = field
            .before
            .as_ref()
            .filter(|_| field.after.is_none())
            .and_then(|effect| effect.pointer("/engine/duration/anchor"))
            .and_then(Value::as_str)
            .and_then(|anchor| Uuid::parse_str(anchor).ok());
        anchor.is_some_and(|anchor| self.gone.contains(&anchor))
    }

    /// Whether `doc` is an encounter's record or notice that stays when the change is taken back.
    pub(super) fn keeps(&self, change: &Change<'_>, doc: &Document) -> bool {
        self.rejoined.contains(&doc.id)
            || (self.any()
                && doc.doc_type != COMBAT_DOC_TYPE
                && change.record.by_server.contains(&doc.id))
    }
}

/// Whether `since`, oldest first, holds a write of the turn, round or running state of one of
/// `combats` that still stands. A change that was made and taken back within `since`, however
/// often, leaves nothing; taking back a change made before `since` does.
async fn still_stands(
    repo: &dyn Repository,
    world: Uuid,
    since: &[Command],
    combats: &HashSet<Uuid>,
) -> Result<bool, DataError> {
    let writes_clock = |op: &Operation| {
        matches!(op, Operation::Update { doc_id, changes }
        if combats.contains(doc_id) && changes.iter().any(|change| {
            ["/engine/turn", "/engine/round", "/engine/active"]
                .iter()
                .any(|clock| paths_overlap(&change.path, clock))
        }))
    };
    // By the number of the person's first change: whether the first of its writes here made it,
    // and whether the last took it back.
    let mut changes: HashMap<i64, (bool, bool)> = HashMap::new();
    for later in since
        .iter()
        .filter(|later| later.ops.iter().any(writes_clock))
    {
        let stored = repo.stored_command(world, later.seq).await?;
        let (root, takes_back) = match stored.and_then(|s| s.undo).map(|record| record.kind) {
            Some(UndoKind::Reversal { root, undone, .. }) => (root, undone),
            _ => (later.seq, false),
        };
        changes.entry(root).or_insert((!takes_back, takes_back)).1 = takes_back;
    }
    Ok(changes
        .values()
        .any(|&(made, taken_back)| !(made && taken_back)))
}

/// The token a combatant names, or without one the actor.
pub(super) fn creature(doc: &Document) -> Option<Uuid> {
    if doc.doc_type != COMBATANT_DOC_TYPE {
        return None;
    }
    let engine = serde_json::from_value::<CombatantEngine>(doc.engine.clone()?).ok()?;
    match engine.kind {
        CombatantKind::Actor { token_id, actor_id } => token_id.or(actor_id),
        CombatantKind::Event { .. } => None,
    }
}
