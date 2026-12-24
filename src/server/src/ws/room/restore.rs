//! `Room::restore`: puts documents, or a whole world, back as a backup holds them, in the open room.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

use serde::Serialize;
use ts_rs::TS;
use uuid::Uuid;

use super::undo::may_stand_alone;
use super::Room;
use crate::checkpoint::{AutomaticReason, BackupScope, CheckpointStore, Made, MakeBackup};
use crate::commands::call::dry_run;
use crate::data::command::{values_semantically_eq, Command, FieldChange, Operation, WriteOrigin};
use crate::data::document::{Document, WorldRole};
use crate::data::engine::{CombatEngine, COMBAT_DOC_TYPE};
use crate::data::membership::PermissionContext;
use crate::data::repository::{IntentWrite, Repository, SavedDocument};
use crate::data::snapshot::WriteTag;
use crate::data::sqlite::SqliteRepository;
use crate::data::world_seed::{is_document_to_back_up, CONFIG_SINGLETON_DOC_TYPES};
use crate::data::DataError;

/// The most bytes of operations that one command of a restore holds. A larger restore is written
/// as several commands, so that no connection takes too long over one message.
pub const RESTORE_COMMAND_BYTES: usize = 4 * 1024 * 1024;

/// The members of a document that a restore never writes by an `Update`: what names it, its
/// parent, which a `Move` writes, and the two times, which no one may write.
const NOT_UPDATED: [&str; 6] = [
    "id",
    "scope",
    "doc_type",
    "parent_id",
    "created_at",
    "updated_at",
];

/// What to put back.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::room::RestoreOf;
///
/// let nothing = RestoreOf::Documents(Vec::new());
/// assert!(matches!(nothing, RestoreOf::Documents(saved) if saved.is_empty()));
/// ```
#[derive(Debug, Clone)]
pub enum RestoreOf {
    /// These documents. Everything else is left alone.
    Documents(Vec<SavedDocument>),
    /// The documents of a world checkpoint. A document it does not have is deleted.
    World(Vec<SavedDocument>),
}

/// What a restore did; in a dry run, what it would do.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::room::RestoreReport;
///
/// let report = RestoreReport {
///     changed: 1,
///     created: 0,
///     removed: 0,
///     moved_to_top: Vec::new(),
///     safety: None,
///     seq: 7,
/// };
/// assert_eq!(report.changed, 1);
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct RestoreReport {
    /// Documents that were there and were written over or moved.
    pub changed: u32,
    /// Documents that were made again.
    pub created: u32,
    /// Documents that were deleted.
    pub removed: u32,
    /// Documents that went to the top level, since what they were in is gone.
    pub moved_to_top: Vec<Uuid>,
    /// The backup of what the restore wrote over; `None` when it wrote over nothing.
    pub safety: Option<Made>,
    /// The number of the last command; the world's number when nothing was written.
    #[ts(type = "number")]
    pub seq: i64,
}

/// The operations of a restore, in the order they are written.
struct Plan {
    /// What to write.
    ops: Vec<Operation>,
    /// Documents that go to the top level.
    moved_to_top: Vec<Uuid>,
}

impl Plan {
    /// The report of this plan, before anything is written.
    fn report(&self, seq: i64) -> RestoreReport {
        let mut changed = HashSet::new();
        let mut removed = HashSet::new();
        let mut created = 0;
        for op in &self.ops {
            match op {
                Operation::Create { .. } => created += 1,
                Operation::Delete { doc } => {
                    removed.insert(doc.id);
                }
                Operation::Update { doc_id, .. } | Operation::Move { doc_id, .. } => {
                    changed.insert(*doc_id);
                }
            }
        }
        // A combat that is turned off and then deleted counts as deleted.
        let changed = changed.difference(&removed).count();
        RestoreReport {
            changed: count(changed),
            created,
            removed: count(removed.len()),
            moved_to_top: self.moved_to_top.clone(),
            safety: None,
            seq,
        }
    }
}

/// A count as a report carries it.
fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

/// How a refusal names `doc`.
fn label(doc: &Document) -> String {
    match &doc.name {
        Some(name) => format!("{} \"{name}\"", doc.doc_type),
        None => format!("{} {}", doc.doc_type, doc.id),
    }
}

/// The body of an active combat.
fn active_combat(doc: &Document) -> Option<CombatEngine> {
    if doc.doc_type != COMBAT_DOC_TYPE {
        return None;
    }
    let engine = serde_json::from_value::<CombatEngine>(doc.engine.clone()?).ok()?;
    engine.active.then_some(engine)
}

/// How far below the top `id` lies in the tree of `parents`. The walk is bounded, since documents
/// saved at different times can name each other as parents; the write then refuses them.
fn depth(id: Uuid, parents: &HashMap<Uuid, Option<Uuid>>) -> usize {
    std::iter::successors(Some(id), |id| parents.get(id).copied().flatten())
        .take(parents.len() + 1)
        .count()
}

/// The changes that make the content of `now` that of `saved`: each member that differs, whole.
fn differences(now: &Document, saved: &Document) -> Result<Vec<FieldChange>, DataError> {
    let now = serde_json::to_value(now)?;
    let serde_json::Value::Object(saved) = serde_json::to_value(saved)? else {
        return Ok(Vec::new());
    };
    Ok(saved
        .into_iter()
        .filter(|(key, _)| !NOT_UPDATED.contains(&key.as_str()))
        .filter_map(|(key, new)| {
            let old = now.get(&key).cloned().unwrap_or_default();
            (!values_semantically_eq(&old, &new)).then(|| FieldChange {
                remove: false,
                path: format!("/{key}"),
                old,
                new,
            })
        })
        .collect())
}

/// Works out what to write so that the documents `current`, those of the world that a backup
/// holds, become `saved`. With `whole`, a document that `saved` does not have is deleted.
///
/// The order: what turns a combat off, since a scene has one active combat; then what is made and
/// moved, parents first; then the updates, children first, so that the walls of a scene are written
/// before the scene's change rewrites their roles in a later command; then the deletions, children
/// first.
fn plan(whole: bool, mut saved: Vec<Document>, current: &[Document]) -> Result<Plan, DataError> {
    let now: HashMap<Uuid, &Document> = current.iter().map(|doc| (doc.id, doc)).collect();
    // A type that exists once per world is matched by its type: the world has its own id for it.
    for doc in &mut saved {
        if CONFIG_SINGLETON_DOC_TYPES.contains(&doc.doc_type.as_str()) {
            if let Some(own) = current.iter().find(|own| own.doc_type == doc.doc_type) {
                doc.id = own.id;
            }
        }
    }
    let by_id: HashMap<Uuid, &Document> = saved.iter().map(|doc| (doc.id, doc)).collect();
    let saved_tree: HashMap<Uuid, Option<Uuid>> =
        saved.iter().map(|doc| (doc.id, doc.parent_id)).collect();
    let current_tree: HashMap<Uuid, Option<Uuid>> =
        current.iter().map(|doc| (doc.id, doc.parent_id)).collect();

    let fighting: HashSet<Uuid> = saved
        .iter()
        .filter_map(|doc| Some(active_combat(doc)?.scene_id))
        .collect();
    let mut off = Vec::new();
    let mut off_by_restore = HashSet::new();
    for doc in current {
        let Some(combat) = active_combat(doc) else {
            continue;
        };
        match by_id.get(&doc.id) {
            Some(then) => {
                if active_combat(then).is_none_or(|then| then.scene_id != combat.scene_id) {
                    off_by_restore.insert(doc.id);
                }
            }
            None if whole || fighting.contains(&combat.scene_id) => off.push(Operation::Update {
                doc_id: doc.id,
                changes: vec![FieldChange {
                    remove: false,
                    path: "/engine/active".into(),
                    old: true.into(),
                    new: false.into(),
                }],
            }),
            None => {}
        }
    }

    let mut placed = Vec::new();
    let mut updates = Vec::new();
    let mut moved_to_top = Vec::new();
    for doc in &saved {
        let there = now.get(&doc.id);
        let mut parent = doc.parent_id;
        if let Some(held) = parent {
            // A whole restore deletes what it does not hold, so only what it holds can be a parent.
            if !by_id.contains_key(&held) && (whole || !now.contains_key(&held)) {
                if !may_stand_alone(&doc.doc_type) {
                    return Err(DataError::OpFailed(format!(
                        "cannot put back {}: what it was in is gone; restore its parent too",
                        label(doc)
                    )));
                }
                parent = None;
                moved_to_top.push(doc.id);
            }
        }
        let level = depth(doc.id, &saved_tree);
        let Some(there) = there else {
            let mut made = doc.clone();
            made.parent_id = parent;
            placed.push((level, Operation::Create { doc: made }));
            continue;
        };
        if there.parent_id != parent {
            placed.push((
                level,
                Operation::Move {
                    doc_id: doc.id,
                    parent_id: parent,
                    old_parent_id: there.parent_id,
                },
            ));
        }
        let changes = differences(there, doc)?;
        if changes.is_empty() {
            continue;
        }
        let update = Operation::Update {
            doc_id: doc.id,
            changes,
        };
        if off_by_restore.contains(&doc.id) {
            off.push(update);
        } else {
            updates.push((level, update));
        }
    }

    let mut gone: Vec<&Document> = current
        .iter()
        .filter(|doc| whole && !by_id.contains_key(&doc.id))
        .collect();
    gone.sort_by_cached_key(|doc| Reverse(depth(doc.id, &current_tree)));
    placed.sort_by_key(|(level, _)| *level);
    updates.sort_by_key(|(level, _)| Reverse(*level));

    let mut ops = off;
    ops.extend(placed.into_iter().map(|(_, op)| op));
    ops.extend(updates.into_iter().map(|(_, op)| op));
    ops.extend(
        gone.into_iter()
            .map(|doc| Operation::Delete { doc: doc.clone() }),
    );
    Ok(Plan { ops, moved_to_top })
}

/// `ops` cut between two operations into runs of at most `RESTORE_COMMAND_BYTES` of text; one
/// operation larger than that is a run of its own.
fn parts(ops: Vec<Operation>) -> Result<Vec<Vec<Operation>>, DataError> {
    let mut parts: Vec<Vec<Operation>> = Vec::new();
    let mut held = 0;
    for op in ops {
        let size = serde_json::to_vec(&op)?.len();
        match parts.last_mut() {
            Some(part) if held + size <= RESTORE_COMMAND_BYTES => part.push(op),
            _ => {
                parts.push(vec![op]);
                held = 0;
            }
        }
        held += size;
    }
    Ok(parts)
}

impl Room {
    /// Puts `what` back, holding `publish_guard` from start to end. Only a GM may.
    ///
    /// The whole restore is checked before anything is kept, and the documents it writes over are
    /// backed up first (`RestoreReport::safety`): for a world, a checkpoint of the world. It fires
    /// no region trigger, draws no random picture and is on nobody's undo list. It is written as
    /// one command, or as several when it is over `RESTORE_COMMAND_BYTES`; a store fault between
    /// two leaves what was written, and asking again does the rest. In a dry run nothing is kept
    /// and the call's report holds the command.
    ///
    /// # Errors
    ///
    /// `DataError::Forbidden` for who is no GM, `DataError::OpFailed` naming the document that
    /// cannot be put back, `DataError::NoBackup` when the backup cannot be made. Each leaves the
    /// world as it was.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(
    /// #     room: &shadowcat::ws::room::Room,
    /// #     repo: &shadowcat::data::sqlite::SqliteRepository,
    /// #     ctx: &shadowcat::data::membership::PermissionContext,
    /// #     saved: Vec<shadowcat::data::repository::SavedDocument>,
    /// # ) -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::ws::room::RestoreOf;
    /// let report = room.restore(repo, ctx, RestoreOf::Documents(saved), 0).await?;
    /// # Ok(()) }
    /// ```
    pub async fn restore(
        &self,
        repo: &SqliteRepository,
        ctx: &PermissionContext,
        what: RestoreOf,
        ts: i64,
    ) -> Result<RestoreReport, DataError> {
        if ctx.world_role != WorldRole::Gm {
            return Err(DataError::Forbidden);
        }
        let (whole, saved) = match what {
            RestoreOf::Documents(saved) => (false, saved),
            RestoreOf::World(saved) => (true, saved),
        };
        let _guard = self.publish_guard.lock().await;
        let mut saved: Vec<Document> = saved.into_iter().map(|held| held.document).collect();
        drop_gone_owners(repo, &mut saved).await?;
        let world = repo.read_saved(self.world_id, &BackupScope::World).await?;
        let current: Vec<Document> = world
            .documents
            .into_iter()
            .map(|held| held.document)
            .filter(|doc| is_document_to_back_up(&doc.doc_type))
            .collect();
        let names: HashMap<Uuid, String> = current
            .iter()
            .chain(&saved)
            .map(|doc| (doc.id, label(doc)))
            .collect();
        let plan = plan(whole, saved, &current)?;
        let mut report = plan.report(self.current_seq());
        if plan.ops.is_empty() {
            return Ok(report);
        }
        let ops = plan.ops;
        let mut parts = parts(ops.clone())?;
        if dry_run() {
            parts = vec![ops.clone()];
        } else if parts.len() > 1 {
            if let Err(error) = self.try_restore(repo, ctx, ops.clone(), ts).await {
                return Err(self.named(repo, ctx, &ops, ts, &names, error).await);
            }
        }
        let backup = match &self.checkpoints {
            _ if dry_run() => None,
            None => return Err(DataError::NoBackup),
            Some(store) => {
                let scope = if whole {
                    Some(BackupScope::World)
                } else {
                    let ids = repo.documents_changed_by(&ops).await?;
                    (!ids.is_empty()).then_some(BackupScope::Documents { ids })
                };
                scope.map(|scope| {
                    let request = MakeBackup {
                        world: self.world_id,
                        scope,
                        name: None,
                        tags: Vec::new(),
                        made_by: ctx.user_id,
                        automatic: Some(AutomaticReason::BeforeRestore),
                        server: None,
                        port_forwarding: None,
                        now: ts,
                    };
                    (store, request)
                })
            }
        };
        // The documents of the backup are read before the first write begins.
        let mut backup = match backup {
            Some((store, request)) => Some((store, CheckpointStore::prepare(repo, request).await)),
            None => None,
        };
        let mut safety = None;
        // A restore of several commands was tried as a whole, so its backup is written first. One
        // command does all its checks in its own write, which makes the backup as its last step.
        if parts.len() > 1 {
            if let Some((store, prepared)) = backup.take() {
                let made = match prepared {
                    Ok(prepared) => store.write(prepared).await,
                    Err(fault) => Err(fault),
                };
                safety = Some(self.backup_saved(store, made)?);
            }
        }
        for part in parts {
            let step = backup.take().map(|(store, prepared)| {
                let safety = &mut safety;
                Box::pin(async move {
                    let made = match prepared {
                        Ok(prepared) => store.write(prepared).await,
                        Err(fault) => Err(fault),
                    };
                    *safety = Some(self.backup_saved(store, made)?);
                    Ok(())
                }) as futures_util::future::BoxFuture<'_, Result<(), DataError>>
            });
            match self.write_restored(repo, ctx, part, ts, step).await {
                Ok(command) => report.seq = command.seq,
                Err(error) => return Err(self.named(repo, ctx, &ops, ts, &names, error).await),
            }
        }
        report.safety = safety;
        Ok(report)
    }

    /// Writes one command of a restore, and lets the scene and the sounds follow without setting
    /// anything off. The caller holds `publish_guard`.
    async fn write_restored<'a>(
        &self,
        repo: &SqliteRepository,
        ctx: &'a PermissionContext,
        ops: Vec<Operation>,
        ts: i64,
        before_commit: Option<futures_util::future::BoxFuture<'a, Result<(), DataError>>>,
    ) -> Result<Command, DataError> {
        let before = self.before_write(repo, &ops).await;
        let write = IntentWrite {
            ctx,
            world_id: self.world_id,
            ops,
            ts,
            origin: WriteOrigin::BackupRestore,
            tag: WriteTag {
                preview: dry_run(),
                ..WriteTag::default()
            },
            before_commit,
        };
        let command = self.commit_write_locked(repo, write).await?;
        self.settle_put_back(&command).await;
        self.after_write(repo, ctx, before, ts).await;
        Ok(command)
    }

    /// Runs every check of a write of `ops`, and keeps nothing.
    async fn try_restore(
        &self,
        repo: &SqliteRepository,
        ctx: &PermissionContext,
        ops: Vec<Operation>,
        ts: i64,
    ) -> Result<(), DataError> {
        let write = IntentWrite {
            ctx,
            world_id: self.world_id,
            ops,
            ts,
            origin: WriteOrigin::BackupRestore,
            tag: WriteTag {
                preview: true,
                ..WriteTag::default()
            },
            before_commit: None,
        };
        repo.apply_intent_write(write).await.map(drop)
    }

    /// The refusal `error` of a restore of `ops`, with the name of the document at fault: the last
    /// one of the shortest run from the start that is refused. A fault of the server says nothing
    /// about a document and stays as it is.
    async fn named(
        &self,
        repo: &SqliteRepository,
        ctx: &PermissionContext,
        ops: &[Operation],
        ts: i64,
        names: &HashMap<Uuid, String>,
        error: DataError,
    ) -> DataError {
        if matches!(
            error,
            DataError::Sqlx(_)
                | DataError::Serde(_)
                | DataError::NoBackup
                | DataError::Validator(_)
        ) {
            return error;
        }
        let (mut passes, mut refused) = (0, ops.len());
        while refused - passes > 1 {
            let middle = passes + (refused - passes) / 2;
            match self
                .try_restore(repo, ctx, ops[..middle].to_vec(), ts)
                .await
            {
                Ok(()) => passes = middle,
                Err(_) => refused = middle,
            }
        }
        let at_fault = match &ops[refused - 1] {
            Operation::Create { doc } | Operation::Delete { doc } => doc.id,
            Operation::Update { doc_id, .. } | Operation::Move { doc_id, .. } => *doc_id,
        };
        match names.get(&at_fault) {
            Some(name) => DataError::OpFailed(format!("cannot put back {name}: {error}")),
            None => error,
        }
    }
}

/// Takes the owner from each document whose owner's account is gone.
async fn drop_gone_owners(
    repo: &SqliteRepository,
    documents: &mut [Document],
) -> Result<(), DataError> {
    let mut there: HashMap<Uuid, bool> = HashMap::new();
    for doc in documents {
        let Some(owner) = doc.owner else {
            continue;
        };
        let found = match there.get(&owner) {
            Some(found) => *found,
            None => {
                let found = repo.user_by_id(owner).await?.is_some();
                there.insert(owner, found);
                found
            }
        };
        if !found {
            doc.owner = None;
        }
    }
    Ok(())
}
