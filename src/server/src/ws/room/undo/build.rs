//! Works out what has to be written so that one change is taken back: one group of operations per
//! document, the rights they need, and what cannot go back as it was.

use std::collections::{HashMap, HashSet};

use serde_json::Value;
use uuid::Uuid;

use super::assets::AssetPlan;
use super::fields::{put_back, Found};
use super::left_fight::{creature, LeftFights};
use super::of_another;
use crate::data::command::{Command, Operation};
use crate::data::document::Document;
use crate::data::engine::{
    COMBATANT_DOC_TYPE, COMBATANT_GROUP_DOC_TYPE, COMBAT_HISTORY_DOC_TYPE, TABLE_DOC_TYPE,
};
use crate::data::membership::PermissionContext;
use crate::data::permission::{paths_overlap, token_actor_link, TOKEN_DOC_TYPE};
use crate::data::repository::{Repository, RightToCheck};
use crate::data::snapshot::StoredCommand;
use crate::data::undo_record::{changes_between, DocTrace, MovedFiles, UndoKind, UndoRecord};
use crate::data::DataError;
use crate::ws::protocol::{UndoWarning, UndoWarningKind};

/// Whether a document of this type can be at the top level: a part of a combat or of a scene means
/// nothing without the document it lies in.
///
/// # Examples
///
/// ```text
/// assert!(may_stand_alone("note") && !may_stand_alone("wall"));
/// ```
pub(crate) fn may_stand_alone(doc_type: &str) -> bool {
    ![
        COMBATANT_DOC_TYPE,
        COMBATANT_GROUP_DOC_TYPE,
        COMBAT_HISTORY_DOC_TYPE,
        TOKEN_DOC_TYPE,
        "wall",
        "light",
        "region",
        "drawing",
        "template",
    ]
    .contains(&doc_type)
}

/// What is to be written to one document, with what must be written along with it or not at all.
#[derive(Debug, Clone)]
pub(super) struct Group {
    /// The document.
    pub(super) doc: Uuid,
    /// Its type.
    pub(super) doc_type: String,
    /// The operations. A token's hold the movement that goes back with it.
    pub(super) ops: Vec<Operation>,
}

/// A right that the write needs.
#[derive(Clone)]
pub(super) struct Need {
    /// The right.
    pub(super) right: RightToCheck,
    /// A right that will do in its place.
    pub(super) or: Option<RightToCheck>,
}

/// What it takes to put one change back.
pub(super) struct Plan {
    /// The operations, a document at a time, a document's parent before it.
    pub(super) groups: Vec<Group>,
    /// The rights they need.
    pub(super) needs: Vec<Need>,
    /// What cannot go back as it was.
    pub(super) notes: Vec<UndoWarning>,
    /// The files to bring back into the folders that return.
    pub(super) files: Vec<MovedFiles>,
    /// The assets to bring back and to delete again (`assets::plan_assets`).
    pub(super) assets: AssetPlan,
}

/// The change that is put back.
pub(super) struct Change<'a> {
    /// The change as it is logged.
    pub(super) stored: &'a StoredCommand,
    /// Its record.
    pub(super) record: &'a UndoRecord,
    /// The number of the person's first change, which this one may have taken back or done again.
    pub(super) root: i64,
    /// The documents that only the server's own operations changed, in the first change too.
    pub(super) by_server: HashSet<Uuid>,
    /// Whether the first change placed an effect: its region is the person's who placed it
    /// (`/system/placement/by`), and it has no owner.
    pub(super) placed: bool,
    /// Whether the first change was a pull, revert or push of a template. Putting it back, either way,
    /// leaves the visibility rules of the copy and of its embedded documents as they are now.
    pub(super) merged: bool,
}

impl Change<'_> {
    /// Whether putting this change back does the first one again.
    ///
    /// # Examples
    ///
    /// ```text
    /// let undone = !change.is_redo();
    /// ```
    pub(super) fn is_redo(&self) -> bool {
        matches!(self.record.kind, UndoKind::Reversal { undone: true, .. })
    }

    /// The type of a document that the change updated. The log's snapshot holds it, so it is known
    /// also when the document is gone.
    ///
    /// # Examples
    ///
    /// ```text
    /// let doc_type = change.type_of(trace.doc);
    /// ```
    fn type_of(&self, doc: Uuid) -> String {
        let ops = self.stored.command.ops.iter();
        ops.zip(&self.stored.snapshot.per_op)
            .find_map(|(op, snapshot)| match op {
                Operation::Update { doc_id, .. } | Operation::Move { doc_id, .. }
                    if *doc_id == doc =>
                {
                    snapshot.as_ref().map(|snapshot| snapshot.doc_type.clone())
                }
                _ => None,
            })
            .unwrap_or_default()
    }
}

/// Collects a `Plan`.
struct Builder<'a> {
    /// The store.
    repo: &'a dyn Repository,
    /// The person.
    ctx: &'a PermissionContext,
    /// The change.
    change: &'a Change<'a>,
    /// What was found so far.
    plan: Plan,
    /// The position of each document's group.
    index: HashMap<Uuid, usize>,
    /// The documents that come back.
    returning: HashSet<Uuid>,
    /// The documents that go back under another parent.
    leaving: HashSet<Uuid>,
    /// What the change did to encounters.
    left: LeftFights,
}

/// Works out what has to be written so that `change` is taken back, from the documents as they are
/// now. Nothing is written.
///
/// # Errors
///
/// A storage failure.
///
/// # Examples
///
/// ```text
/// let plan = build(repo, ctx, &change).await?;
/// ```
pub(super) async fn build(
    repo: &dyn Repository,
    ctx: &PermissionContext,
    change: &Change<'_>,
) -> Result<Plan, DataError> {
    let mut builder = Builder {
        repo,
        ctx,
        change,
        plan: Plan {
            groups: Vec::new(),
            needs: Vec::new(),
            notes: Vec::new(),
            files: Vec::new(),
            assets: AssetPlan::default(),
        },
        index: HashMap::new(),
        returning: HashSet::new(),
        leaving: HashSet::new(),
        left: LeftFights::of(repo, change).await?,
    };
    builder.return_deleted().await?;
    builder.move_back().await?;
    builder.put_values_back().await?;
    builder.take_created_away().await?;
    Ok(builder.plan)
}

/// Gives each embedded document in `wanted`, at every depth, the visibility rules it has in
/// `present`, matched by id. One that `present` does not hold keeps its own.
///
/// # Examples
///
/// ```text
/// keep_embedded_rules(&present, &mut wanted);
/// ```
fn keep_embedded_rules(present: &Value, wanted: &mut Value) {
    let Some(collections) = wanted.get_mut("embedded").and_then(Value::as_object_mut) else {
        return;
    };
    for (name, documents) in collections {
        let Some(now) = present["embedded"][name].as_array() else {
            continue;
        };
        for document in documents.as_array_mut().into_iter().flatten() {
            let Some(now) = now.iter().find(|now| now["id"] == document["id"]) else {
                continue;
            };
            let rules = &now["permissions"]["property_overrides"];
            document["permissions"]["property_overrides"] = rules.clone();
            keep_embedded_rules(now, document);
        }
    }
}

/// `documents` with each one after the document it lies in, and each once.
///
/// # Examples
///
/// ```text
/// for doc in parents_first(&deleted) { … }
/// ```
fn parents_first<'a>(documents: &[&'a Document]) -> Vec<&'a Document> {
    let by_id: HashMap<Uuid, &'a Document> = documents.iter().map(|doc| (doc.id, *doc)).collect();
    let mut placed = HashSet::new();
    let mut out = Vec::with_capacity(documents.len());
    for doc in documents {
        // The way up from the document to the first one that is placed or not in the list.
        let mut way = Vec::new();
        let mut next = Some(*doc);
        while let Some(doc) = next.filter(|doc| placed.insert(doc.id)) {
            way.push(doc);
            next = doc.parent_id.and_then(|parent| by_id.get(&parent).copied());
        }
        out.extend(way.into_iter().rev());
    }
    out
}

impl Builder<'_> {
    /// Adds an operation to its document's group.
    fn add(&mut self, doc: Uuid, doc_type: &str, op: Operation) {
        let at = *self.index.entry(doc).or_insert_with(|| {
            self.plan.groups.push(Group {
                doc,
                doc_type: doc_type.to_string(),
                ops: Vec::new(),
            });
            self.plan.groups.len() - 1
        });
        self.plan.groups[at].ops.push(op);
    }

    /// Adds a needed right.
    fn need(&mut self, right: RightToCheck) {
        self.plan.needs.push(Need { right, or: None });
    }

    /// Adds a note about a document or a part of it.
    fn note(&mut self, kind: UndoWarningKind, doc: Uuid, doc_type: &str, field: Option<&str>) {
        self.plan.notes.push(UndoWarning {
            kind,
            document: doc,
            doc_type: doc_type.to_string(),
            field: field.map(str::to_string),
        });
    }

    /// Whether a document can lie in `parent` once this is written.
    async fn has_place(&self, parent: Option<Uuid>) -> Result<bool, DataError> {
        Ok(match parent {
            None => true,
            Some(parent) => {
                self.returning.contains(&parent) || self.repo.get_document(parent).await?.is_some()
            }
        })
    }

    /// Makes the documents again that the change had deleted.
    async fn return_deleted(&mut self) -> Result<(), DataError> {
        let change = self.change;
        let ops = &change.stored.command.ops;
        let deleted: Vec<&Document> = ops
            .iter()
            .filter_map(|op| match op {
                Operation::Delete { doc } => Some(doc),
                _ => None,
            })
            .collect();
        let ids: HashSet<Uuid> = deleted.iter().map(|doc| doc.id).collect();
        for logged in parents_first(&deleted) {
            let (id, doc_type) = (logged.id, logged.doc_type.as_str());
            if self.repo.get_document(id).await?.is_some() {
                self.note(UndoWarningKind::AlreadyThere, id, doc_type, None);
                continue;
            }
            let mut doc = logged.clone();
            if !self.has_place(doc.parent_id).await? {
                if !may_stand_alone(doc_type) {
                    self.note(UndoWarningKind::NoParent, id, doc_type, None);
                    continue;
                }
                doc.parent_id = None;
                self.note(UndoWarningKind::MovedToTop, id, doc_type, None);
            }
            self.returning.insert(id);
            self.add(id, doc_type, Operation::Create { doc });
            // What went along with a deleted document comes back along with it.
            let holders = [logged.parent_id, token_actor_link(logged)];
            let went_along = holders.into_iter().flatten().any(|id| ids.contains(&id));
            if !went_along && !change.by_server.contains(&id) {
                self.plan.needs.push(Need {
                    right: RightToCheck::Delete(logged.clone()),
                    or: change
                        .is_redo()
                        .then(|| RightToCheck::Create(logged.clone())),
                });
            }
        }
        let files = change.record.files.iter();
        self.plan.files = files
            .filter(|moved| self.returning.contains(&moved.folder))
            .cloned()
            .collect();
        Ok(())
    }

    /// Moves the documents back that the change had put under another parent.
    async fn move_back(&mut self) -> Result<(), DataError> {
        let change = self.change;
        let ops = &change.stored.command.ops;
        let deleted: HashSet<Uuid> = ops
            .iter()
            .filter_map(|op| match op {
                Operation::Delete { doc } => Some(doc.id),
                _ => None,
            })
            .collect();
        let mut seen = HashSet::new();
        for op in ops {
            let Operation::Move {
                doc_id,
                parent_id: put_under,
                old_parent_id: old,
            } = op
            else {
                continue;
            };
            // The logged copy of a deleted document names the parent it is to go back to.
            if deleted.contains(doc_id) || !seen.insert(*doc_id) {
                continue;
            }
            let Some(doc) = self.repo.get_document(*doc_id).await? else {
                let doc_type = change.type_of(*doc_id);
                self.note(UndoWarningKind::Gone, *doc_id, &doc_type, None);
                continue;
            };
            if doc.parent_id == *old {
                continue;
            }
            if !self.has_place(*old).await? {
                self.note(UndoWarningKind::NoParent, *doc_id, &doc.doc_type, None);
                continue;
            }
            if doc.parent_id != *put_under {
                let field = Some("/parent_id");
                self.note(UndoWarningKind::ChangedSince, *doc_id, &doc.doc_type, field);
            }
            self.leaving.insert(*doc_id);
            let back = Operation::Move {
                doc_id: *doc_id,
                parent_id: *old,
                old_parent_id: doc.parent_id,
            };
            self.add(*doc_id, &doc.doc_type, back);
            if !change.by_server.contains(doc_id) {
                self.need(RightToCheck::Reparent(*doc_id));
            }
        }
        Ok(())
    }

    /// Puts the values back that the change had replaced, the last document first: steps are
    /// taken back in the reverse of their order, so a combat that was turned off before another
    /// was turned on is turned on again after that one is off.
    async fn put_values_back(&mut self) -> Result<(), DataError> {
        let change = self.change;
        // Doing a delete again moves the encounter on afresh, so nothing of it is put back.
        if change.is_redo() && !self.left.rejoined.is_empty() {
            return Ok(());
        }
        let traces = change.record.docs.iter().rev();
        for DocTrace {
            doc: id, fields, ..
        } in traces.filter(|trace| !trace.fields.is_empty())
        {
            let encounter = self.left.combats.contains(id);
            // What the server wrote beside the encounter while moving it on: the history and
            // what a turn's start or end changed. It goes back only while the clock stands where
            // the change left it and nobody else has written it, save the effects that counted
            // the turns of a deleted combatant.
            let beside = self.left.any() && !encounter && change.record.by_server.contains(id);
            let stopped = beside && (self.left.moved_on || !change.by_server.contains(id));
            let fields: Vec<_> = fields
                .iter()
                .filter(|field| !stopped || self.left.counted(field))
                .collect();
            if fields.is_empty() {
                continue;
            }
            let Some(doc) = self.repo.get_document(*id).await? else {
                let doc_type = change.type_of(*id);
                self.note(UndoWarningKind::Gone, *id, &doc_type, None);
                continue;
            };
            let present = serde_json::to_value(&doc)?;
            let mut wanted = present.clone();
            let (added, others): (Vec<_>, Vec<_>) =
                fields.into_iter().partition(|field| field.before.is_none());
            for field in added.into_iter().chain(others) {
                if encounter && self.left.moved_on && field.path != "/engine/order" {
                    continue;
                }
                if change.merged && paths_overlap(&field.path, "/permissions/property_overrides") {
                    continue;
                }
                let kind = match put_back(&mut wanted, field) {
                    Found::AsLeft => continue,
                    Found::Changed => UndoWarningKind::ChangedSince,
                    Found::Gone => UndoWarningKind::Gone,
                    Found::AlreadyThere => UndoWarningKind::AlreadyThere,
                };
                self.note(kind, *id, &doc.doc_type, Some(&field.path));
            }
            if change.merged {
                keep_embedded_rules(&present, &mut wanted);
            }
            let changes = changes_between(&present, &wanted);
            if changes.is_empty() {
                continue;
            }
            if !encounter && !beside && !change.by_server.contains(id) {
                self.need(RightToCheck::Update {
                    doc: *id,
                    changes: changes.clone(),
                });
            }
            let op = Operation::Update {
                doc_id: *id,
                changes,
            };
            self.add(*id, &doc.doc_type, op);
        }
        Ok(())
    }

    /// What lies in `doc` and goes when it is deleted: its children, and the tokens linked to it
    /// when it is an actor.
    async fn held_by(&self, doc: &Document) -> Result<Vec<Document>, DataError> {
        let mut held = self.repo.query_children(doc.id).await?;
        if doc.doc_type == "actor" {
            let world = self.change.stored.command.world_id;
            let tokens = self
                .repo
                .query_documents_by_types(world, &[TOKEN_DOC_TYPE])
                .await?;
            held.extend(
                tokens
                    .into_iter()
                    .filter(|token| token_actor_link(token) == Some(doc.id)),
            );
        }
        Ok(held)
    }

    /// The document and everything that goes when it is deleted, each after the document it lies
    /// in. A table outlives its folder, and a document that goes back to its old parent is left out.
    async fn with_contents(
        &self,
        doc: &Document,
        created: &HashSet<Uuid>,
    ) -> Result<Vec<Document>, DataError> {
        let mut out = vec![doc.clone()];
        let mut next = 0;
        while next < out.len() {
            let children = self.held_by(&out[next]).await?;
            out.extend(children.into_iter().filter(|child| {
                let lifted = child.doc_type == TABLE_DOC_TYPE && !created.contains(&child.id);
                !lifted && !self.leaving.contains(&child.id)
            }));
            next += 1;
        }
        Ok(out)
    }

    /// Notes that `doc` takes with it what other people or a program had put into it, a token's
    /// row in a fight included, and each document going with it that they had changed. `others`
    /// are their changes since the first change.
    fn note_work_of_others(&mut self, doc: &Document, going: &[Document], others: &[&Command]) {
        let ids: HashSet<Uuid> = going.iter().map(|inner| inner.id).collect();
        let put_in = |id: &Uuid, parent: &Option<Uuid>| {
            ids.contains(id) && parent.is_some_and(|parent| ids.contains(&parent))
        };
        let ops = || others.iter().flat_map(|command| &command.ops);
        let theirs = ops().any(|op| match op {
            Operation::Create { doc } => {
                put_in(&doc.id, &doc.parent_id)
                    || put_in(&doc.id, &token_actor_link(doc))
                    // Deleting a creature takes its row out of the fight.
                    || creature(doc).is_some_and(|creature| ids.contains(&creature))
            }
            Operation::Move {
                doc_id, parent_id, ..
            } => put_in(doc_id, parent_id),
            _ => false,
        });
        if theirs {
            self.note(UndoWarningKind::RemovedInside, doc.id, &doc.doc_type, None);
        }
        for inner in going {
            let changed = ops()
                .any(|op| matches!(op, Operation::Update { doc_id, .. } if *doc_id == inner.id));
            if changed {
                self.note(
                    UndoWarningKind::ChangedSince,
                    inner.id,
                    &inner.doc_type,
                    None,
                );
            }
        }
    }

    /// Whether `ctx` may delete all of `documents`.
    async fn may_delete(&self, documents: &[Document]) -> Result<bool, DataError> {
        let wanted: Vec<RightToCheck> = documents
            .iter()
            .cloned()
            .map(RightToCheck::Delete)
            .collect();
        let world = self.change.stored.command.world_id;
        match self.repo.check_rights(self.ctx, world, &wanted).await {
            Ok(()) => Ok(true),
            Err(DataError::Forbidden) => Ok(false),
            Err(error) => Err(error),
        }
    }

    /// Whether a person may take back a document they made without the right to delete it: it is
    /// still theirs, nobody else has changed it or put anything into it, and nothing in it stays.
    async fn is_untouched(
        &self,
        doc: &Document,
        going: &HashSet<Uuid>,
        others: &[&Command],
    ) -> Result<bool, DataError> {
        let command = &self.change.stored.command;
        let owner = if self.change.placed {
            let by = doc.system.pointer("/placement/by").and_then(Value::as_str);
            by.and_then(|by| Uuid::parse_str(by).ok())
        } else {
            doc.owner
        };
        if owner != Some(command.author) || self.repo.folder_has_files(doc.id).await? {
            return Ok(false);
        }
        let children = self.held_by(doc).await?;
        let stays =
            |child: &Document| !going.contains(&child.id) && !self.leaving.contains(&child.id);
        if children.iter().any(stays) {
            return Ok(false);
        }
        Ok(!others.iter().any(|other| other.touches(&[doc.id])))
    }

    /// Takes away the documents that the change had made. One that holds a document older than
    /// the change stays, so that nothing the change did not make goes with it.
    async fn take_created_away(&mut self) -> Result<(), DataError> {
        let change = self.change;
        let made: Vec<&Document> = change
            .stored
            .command
            .ops
            .iter()
            .filter_map(|op| match op {
                Operation::Create { doc } if !self.left.keeps(change, doc) => Some(doc),
                _ => None,
            })
            .collect();
        let created: HashSet<Uuid> = made.iter().map(|doc| doc.id).collect();
        let mut there = Vec::new();
        for doc in parents_first(&made) {
            match self.repo.get_document(doc.id).await? {
                Some(now) => there.push(now),
                None => self.note(UndoWarningKind::Gone, doc.id, &doc.doc_type, None),
            }
        }

        let mut contents_of = Vec::with_capacity(there.len());
        for doc in &there {
            contents_of.push(self.with_contents(doc, &created).await?);
        }
        let mut ids: HashSet<Uuid> = contents_of.iter().flatten().map(|inner| inner.id).collect();
        let command = &change.stored.command;
        let since = if ids.is_empty() {
            Vec::new()
        } else {
            let world = command.world_id;
            // A creature's row in a fight lies in the encounter, so it is asked for by name.
            let rows = self
                .repo
                .query_documents_by_types(world, &[COMBATANT_DOC_TYPE])
                .await?;
            let rows: Vec<Uuid> = rows
                .iter()
                .filter(|row| creature(row).is_some_and(|creature| ids.contains(&creature)))
                .map(|row| row.id)
                .collect();
            ids.extend(rows);
            let ids: Vec<Uuid> = ids.into_iter().collect();
            self.repo.changes_touching(world, change.root, &ids).await?
        };
        let made_since: HashSet<Uuid> = since
            .iter()
            .flat_map(|later| &later.ops)
            .filter_map(|op| match op {
                Operation::Create { doc } => Some(doc.id),
                _ => None,
            })
            .collect();
        let mut others: Vec<&Command> = Vec::new();
        for later in &since {
            if of_another(self.repo, change.stored, later).await? {
                others.push(later);
            }
        }

        let mut going: HashSet<Uuid> = HashSet::new();
        let mut taken: Vec<Document> = Vec::new();
        for (doc, contents) in there.iter().zip(contents_of) {
            if going.contains(&doc.id) {
                continue;
            }
            let older =
                |inner: &Document| !created.contains(&inner.id) && !made_since.contains(&inner.id);
            if contents.iter().any(older) {
                continue;
            }
            // To delete something again takes the right to; to take back what one made may not.
            if !change.is_redo() && !self.may_delete(&contents).await? {
                continue;
            }
            self.note_work_of_others(doc, &contents, &others);
            going.extend(contents.iter().map(|inner| inner.id));
            taken.extend(contents);
        }
        if change.is_redo() {
            for doc in &taken {
                self.need(RightToCheck::Delete(doc.clone()));
            }
        }
        // From the inside out: a document stays when something in it does.
        for doc in there.iter().rev() {
            if going.contains(&doc.id) {
                continue;
            }
            if self.is_untouched(doc, &going, &others).await? {
                going.insert(doc.id);
                taken.push(doc.clone());
            } else {
                self.note(UndoWarningKind::Kept, doc.id, &doc.doc_type, None);
            }
        }

        for doc in taken {
            // The store deletes what lies in a deleted document along with it, but not a table.
            let along = doc.parent_id.is_some_and(|parent| going.contains(&parent));
            if !along || doc.doc_type == TABLE_DOC_TYPE {
                let (id, doc_type) = (doc.id, doc.doc_type.clone());
                self.add(id, &doc_type, Operation::Delete { doc });
            }
        }
        Ok(())
    }
}
