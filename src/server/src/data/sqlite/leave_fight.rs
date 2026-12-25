//! A combatant leaves its encounter in the write that deletes it or its creature.
//!
//! The token and actor a combatant names are not its parents, so the database deletes nothing for
//! them: after a write's own operations are applied, the combatants left without a creature are
//! taken out here, through `combat::transition::leave`, and what that writes joins the command.
//! The person who deletes needs no right on the encounter for it.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use async_trait::async_trait;
use sqlx::Row;
use uuid::Uuid;

use super::documents::DeletedRows;
use super::tx_documents::TxDocuments;
use super::{merge_update_document, SqliteRepository};
use crate::combat::snapshot::{load_from, SnapshotSource};
use crate::combat::transition::leave;
use crate::combat::{CombatError, Combatant};
use crate::data::command::Operation;
use crate::data::document::{Document, PermissionSet};
use crate::data::engine::combat::{CombatantEngine, CombatantKind};
use crate::data::engine::{COMBATANT_DOC_TYPE, COMBAT_DOC_TYPE};
use crate::data::permission::TOKEN_DOC_TYPE;
use crate::data::snapshot::TurnPassed;
use crate::data::undo_record::UndoDraft;
use crate::data::validation;
use crate::data::DataError;

impl TxDocuments<'_> {
    /// The documents of a statement that selects their `json`, bound to `first` and `second`.
    async fn selected(
        &mut self,
        sql: &'static str,
        first: String,
        second: String,
    ) -> Result<Vec<Document>, DataError> {
        let rows = sqlx::query(sql)
            .bind(first)
            .bind(second)
            .fetch_all(self.conn().await?)
            .await?;
        rows.into_iter()
            .map(|r| Ok(serde_json::from_str(r.get::<String, _>("json").as_str())?))
            .collect()
    }
}

#[async_trait]
impl SnapshotSource for TxDocuments<'_> {
    async fn document(&mut self, id: Uuid) -> Result<Option<Document>, DataError> {
        Ok(self.get(id).await?.map(|doc| Document::clone(&doc)))
    }

    async fn children(&mut self, parent: Uuid) -> Result<Vec<Document>, DataError> {
        self.selected(
            "SELECT json FROM documents WHERE parent_id IN (?, ?) ORDER BY id",
            parent.to_string(),
            parent.to_string(),
        )
        .await
    }

    async fn of_types(
        &mut self,
        world: Uuid,
        doc_types: &[&str],
    ) -> Result<Vec<Document>, DataError> {
        self.selected(
            "SELECT json FROM documents WHERE world_id = ? \
             AND doc_type IN (SELECT value FROM json_each(?)) ORDER BY id",
            world.to_string(),
            serde_json::to_string(doc_types)?,
        )
        .await
    }
}

/// What the apply pass keeps about the documents it writes, which the operations added here
/// are recorded in as the command's own are.
pub(super) struct Writes<'a> {
    /// The command's number.
    pub(super) seq: i64,
    /// The command's time.
    pub(super) ts: i64,
    /// The undo record being gathered, when the command keeps one.
    pub(super) undo: &'a mut Option<UndoDraft>,
    /// Each written document as it is left.
    pub(super) post_images: &'a mut HashMap<Uuid, Document>,
    /// What is kept of each deleted row.
    pub(super) deleted_rows: &'a mut DeletedRows,
    /// Each updated document's permissions before the command.
    pub(super) pre_permissions: &'a mut HashMap<Uuid, PermissionSet>,
    /// Each updated document's owner before the command.
    pub(super) pre_owners: &'a mut HashMap<Uuid, Option<Uuid>>,
}

/// The fault of an encounter that cannot be moved on, which refuses the whole write.
fn refused(error: CombatError) -> DataError {
    match error {
        CombatError::Data(error) => error,
        other => DataError::OpFailed(other.to_string()),
    }
}

impl SqliteRepository {
    /// Takes out of their encounters the combatants that `ops`, a command's applied operations,
    /// deleted or left without a creature, and appends what that writes to `ops`. A combatant
    /// goes with its token; one that names no token goes with its actor.
    pub(super) async fn leave_fights(
        docs: &mut TxDocuments<'_>,
        world: Uuid,
        author: Uuid,
        ops: &mut Vec<Operation>,
        writes: &mut Writes<'_>,
    ) -> Result<Vec<TurnPassed>, DataError> {
        let mut creatures = Vec::new();
        // The combatants the command deletes itself, by encounter.
        let mut removed: BTreeMap<Uuid, Vec<Document>> = BTreeMap::new();
        for op in ops.iter() {
            let Operation::Delete { doc } = op else {
                continue;
            };
            if doc.doc_type == TOKEN_DOC_TYPE || doc.doc_type == "actor" {
                creatures.push(doc.id);
            } else if doc.doc_type == COMBATANT_DOC_TYPE {
                if let Some(combat) = doc.parent_id {
                    removed.entry(combat).or_default().push(doc.clone());
                }
            }
        }
        // The combatants still stored whose creature is gone, by encounter.
        let mut orphaned: BTreeMap<Uuid, HashSet<Uuid>> = BTreeMap::new();
        if !creatures.is_empty() {
            let found = docs
                .selected(
                    "SELECT json FROM documents WHERE world_id = ? AND doc_type = 'combatant' \
                     AND COALESCE(json_extract(json, '$.engine.kind.token_id'), \
                     json_extract(json, '$.engine.kind.actor_id')) \
                     IN (SELECT value FROM json_each(?))",
                    world.to_string(),
                    serde_json::to_string(&creatures)?,
                )
                .await?;
            for doc in found {
                if let Some(combat) = doc.parent_id {
                    orphaned.entry(combat).or_default().insert(doc.id);
                }
            }
        }
        for combat in removed.keys() {
            orphaned.entry(*combat).or_default();
        }
        let mut passed = Vec::new();
        let mut added = Vec::new();
        for (combat, mut gone) in orphaned {
            if docs
                .get(combat)
                .await?
                .is_none_or(|doc| doc.doc_type != COMBAT_DOC_TYPE)
            {
                continue;
            }
            let mut snap = load_from(docs, world, combat).await.map_err(refused)?;
            let deleted = removed.remove(&combat).unwrap_or_default();
            let mut already = HashSet::new();
            for doc in deleted {
                let Some(engine) = doc
                    .engine
                    .clone()
                    .and_then(|v| serde_json::from_value::<CombatantEngine>(v).ok())
                else {
                    continue;
                };
                if let CombatantKind::Actor { token_id, actor_id } = &engine.kind {
                    for id in [*token_id, *actor_id].into_iter().flatten() {
                        if let Some(host) = docs.document(id).await? {
                            snap.hosts.insert(id, host);
                        }
                    }
                }
                gone.insert(doc.id);
                already.insert(doc.id);
                snap.combatants.push(Combatant { doc, engine });
            }
            let (mut made, plan) =
                leave(&snap, &gone, writes.ts, world, author).map_err(refused)?;
            made.retain(|op| !matches!(op, Operation::Delete { doc } if already.contains(&doc.id)));
            added.extend(made);
            if !plan.is_empty() {
                passed.push(TurnPassed {
                    snap: Arc::new(snap),
                    plan,
                });
            }
        }
        for op in added {
            Self::apply_added(docs, &op, writes).await?;
            ops.push(op);
        }
        Ok(passed)
    }

    /// Writes one operation that the encounter's move on made, as the apply pass writes the
    /// command's own. The command's author needs no right for it.
    async fn apply_added(
        docs: &mut TxDocuments<'_>,
        op: &Operation,
        writes: &mut Writes<'_>,
    ) -> Result<(), DataError> {
        match op {
            Operation::Create { doc } => {
                docs.write(doc.clone(), writes.seq).await?;
                writes.post_images.insert(doc.id, doc.clone());
            }
            Operation::Delete { doc } => {
                Self::keep_deleted_row(docs, doc, writes.deleted_rows).await?;
                writes.post_images.remove(&doc.id);
                let moved = Self::delete_document_tx(docs, doc.id).await?;
                if let Some(undo) = writes.undo {
                    undo.files_moved(moved);
                }
            }
            Operation::Update { doc_id, changes } => {
                let before = docs.get(*doc_id).await?.ok_or(DataError::NotFound)?;
                if !writes.pre_permissions.contains_key(doc_id) {
                    let owner = docs.effective_owner(&before).await?;
                    writes
                        .pre_permissions
                        .insert(*doc_id, before.permissions.clone());
                    writes.pre_owners.insert(*doc_id, owner);
                }
                if let Some(undo) = writes.undo {
                    undo.keep(&before)?;
                }
                let mut doc = merge_update_document(&before, changes)?;
                validation::validate_system_size(&doc)?;
                validation::validate_engine_tree(&mut doc)?;
                doc.updated_at = writes.ts;
                docs.write(doc.clone(), writes.seq).await?;
                writes.post_images.insert(*doc_id, doc);
            }
            Operation::Move { .. } => {
                return Err(DataError::OpFailed(
                    "a combat transition moves no document".into(),
                ));
            }
        }
        Ok(())
    }
}
