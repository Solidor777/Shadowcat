//! Taking back a change after which the server moved encounters on, their creatures or their
//! combatants deleted, and doing it again.
//!
//! The server made those writes, so they need no right of the person's. The clock is only put back
//! when it has not been moved since: then the deleted combatant returns at its old place in the
//! order and everything else of the encounter stays as it is.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::HashSet;

use uuid::Uuid;

use super::build::Change;
use crate::data::command::Operation;
use crate::data::document::Document;
use crate::data::engine::combat::{CombatantEngine, CombatantKind};
use crate::data::engine::{COMBATANT_DOC_TYPE, COMBAT_DOC_TYPE};
use crate::data::permission::paths_overlap;
use crate::data::repository::Repository;
use crate::data::DataError;

/// What a change did to encounters.
pub(super) struct LeftFights {
    /// The encounters that the server changed when a combatant of theirs was deleted.
    pub(super) combats: HashSet<Uuid>,
    /// Whether one of them had its turn, round or running state written since.
    pub(super) moved_on: bool,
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
                    combats.extend(stayed.filter(|id| by_server.contains(id)));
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
            moved_on = since.iter().flat_map(|later| &later.ops).any(|op| {
                matches!(op, Operation::Update { doc_id, changes }
                if combats.contains(doc_id) && changes.iter().any(|change| {
                    ["/engine/turn", "/engine/round", "/engine/active"]
                        .iter()
                        .any(|clock| paths_overlap(&change.path, clock))
                }))
            });
        }
        Ok(Self {
            combats,
            moved_on,
            rejoined,
        })
    }

    /// Whether the change took a combatant out of an encounter.
    pub(super) fn any(&self) -> bool {
        !self.combats.is_empty()
    }

    /// Whether `doc` is an encounter's record or notice that stays when the change is taken back.
    pub(super) fn keeps(&self, change: &Change<'_>, doc: &Document) -> bool {
        self.rejoined.contains(&doc.id)
            || (self.any()
                && doc.doc_type != COMBAT_DOC_TYPE
                && change.record.by_server.contains(&doc.id))
    }
}

/// The token a combatant names, or without one the actor.
fn creature(doc: &Document) -> Option<Uuid> {
    if doc.doc_type != COMBATANT_DOC_TYPE {
        return None;
    }
    let engine = serde_json::from_value::<CombatantEngine>(doc.engine.clone()?).ok()?;
    match engine.kind {
        CombatantKind::Actor { token_id, actor_id } => token_id.or(actor_id),
        CombatantKind::Event { .. } => None,
    }
}
