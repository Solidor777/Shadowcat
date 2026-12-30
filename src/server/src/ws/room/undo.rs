//! Puts a person's own change back, or does it again: `Room::put_back`.
//!
//! Only what the change touched goes back to what it was, so another person's later work on the same
//! document stays. A redo is the same thing done to the undo. Nothing that a change like it would
//! set off happens: no region fires, no picture is drawn, no message is posted.

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two deny attributes below.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::HashSet;

use uuid::Uuid;

use self::assets::{plan_assets, AssetPlan};
use super::assets::WriteParts;
use super::Room;
use crate::commands::call::{current_call, dry_run, note_follow_on};
use crate::data::asset::removal::{AssetStore, AssetWrite};
use crate::data::command::{Command, Operation, WriteOrigin};
use crate::data::membership::PermissionContext;
use crate::data::permission::{paths_overlap, TOKEN_DOC_TYPE};
use crate::data::repository::{Repository, RightToCheck};
use crate::data::snapshot::{StoredCommand, WriteTag};
use crate::data::undo_record::{MovedFiles, Spent, UndoKind, UNDO_KEPT};
use crate::data::DataError;
use crate::ws::conn::merge_intents::{may_still_merge, may_still_push};
use crate::ws::protocol::{AssetOp, ChangeRef, ServerMsg, UndoWarning, UndoWarningKind};

mod assets;
mod build;
mod fields;
mod left_fight;
mod lists;
mod own;
mod scene;
mod warnings;

pub(super) use build::may_stand_alone;
use build::{build, Change, Group, Need, Plan};
pub use own::StepRequest;

/// Where the installed modules are: their folder and the scan cache that reads it. The redo of a
/// placed effect asks its module's declaration again.
///
/// # Examples
///
/// ```
/// use std::sync::Arc;
/// use shadowcat::modules::ModuleScanCache;
/// use shadowcat::ws::room::undo::ModuleSource;
///
/// let dir = std::env::temp_dir();
/// let cache = Arc::new(ModuleScanCache::new());
/// let modules = ModuleSource { dir: &dir, cache: &cache };
/// assert_eq!(modules.dir, dir.as_path());
/// ```
#[derive(Clone, Copy)]
pub struct ModuleSource<'a> {
    /// The folder of installed modules.
    pub dir: &'a std::path::Path,
    /// The scan cache that reads it.
    pub cache: &'a std::sync::Arc<crate::modules::ModuleScanCache>,
}

/// A request to put one change back.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::ChangeRef;
/// use shadowcat::ws::room::undo::UndoRequest;
///
/// let change = ChangeRef { seq: 7, change: uuid::Uuid::new_v4() };
/// let request = UndoRequest { request_id: uuid::Uuid::new_v4(), change, ts: 0 };
/// assert_eq!(request.change.seq, 7);
/// ```
#[derive(Debug, Clone, Copy)]
pub struct UndoRequest {
    /// The request's own id. The command it writes carries it as its `intent_id`.
    pub request_id: Uuid,
    /// The change.
    pub change: ChangeRef,
    /// The server's time, in milliseconds.
    pub ts: i64,
}

/// What putting a change back did.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::room::undo::PutBack;
///
/// /// Whether anything was written.
/// fn wrote(done: &PutBack) -> bool {
///     done.command.is_some()
/// }
/// ```
#[derive(Debug)]
pub struct PutBack {
    /// What was written. `None` when there was nothing left to write, and when the change had
    /// already been taken back.
    pub command: Option<Command>,
    /// The change that puts this one back in its turn. `None` when there was nothing to write.
    pub now: Option<ChangeRef>,
    /// What did not go back as it was, about documents the person may not see as well.
    pub notes: Vec<UndoWarning>,
}

/// Why a change was not put back.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::room::undo::UndoRefusal;
///
/// /// Whether asking again later can work.
/// fn later(refusal: &UndoRefusal) -> bool {
///     !matches!(refusal, UndoRefusal::Impossible(_))
/// }
/// assert!(later(&UndoRefusal::Forbidden("no".into())));
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UndoRefusal {
    /// It can never be put back.
    Impossible(String),
    /// The person lacks a right it takes. They may get it.
    Forbidden(String),
    /// Something is in the way now.
    NotNow(String),
}

/// What the undo record of a write that puts a change back says besides the documents.
#[derive(Clone, Copy)]
struct Entry<'a> {
    /// Which change it takes back or does again.
    kind: UndoKind,
    /// The movement it gives back or spends again.
    spent: &'a [Spent],
}

/// The agent key whose program the running task works for, or `None` for a person's own action: what
/// is the caller's own to put back.
fn current_key() -> Option<Uuid> {
    current_call().map(|call| call.session.key_id)
}

/// Whether `later` is the work of someone other than who made the change `own`: of another person,
/// or of another program or the person, where both act with one account.
async fn of_another(
    repo: &dyn Repository,
    own: &StoredCommand,
    later: &Command,
) -> Result<bool, DataError> {
    if later.author != own.command.author {
        return Ok(true);
    }
    let stored = repo.stored_command(later.world_id, later.seq).await?;
    Ok(stored.is_some_and(|stored| stored.key != own.key))
}

/// The one text for a change that can never be put back, whatever the reason is, so that the
/// answer tells nothing about a change of someone else.
fn impossible() -> UndoRefusal {
    UndoRefusal::Impossible("that change can't be undone".to_string())
}

/// The refusal for an error that says nothing about the change itself. A person reads its text, so a
/// fault of the store goes to the log, and they are told to try again.
///
/// # Examples
///
/// ```text
/// let change = repo.stored_command(world, seq).await.map_err(not_now)?;
/// ```
fn not_now(error: DataError) -> UndoRefusal {
    UndoRefusal::NotNow(match error {
        DataError::Conflict(text) => text,
        DataError::Sqlx(error) => {
            tracing::error!(%error, "the store failed during an undo");
            "the server could not do that; try again".to_string()
        }
        error => error.to_string(),
    })
}

/// The refusal for an error of a check of rights: `text` when the person lacks the right, and the
/// failure itself when the check could not be made.
///
/// # Examples
///
/// ```text
/// verdict.map_err(|error| refused_by(error, "you may not change that any more"))?;
/// ```
fn refused_by(error: DataError, text: &str) -> UndoRefusal {
    match error {
        DataError::Forbidden => UndoRefusal::Forbidden(text.to_string()),
        error => not_now(error),
    }
}

/// Whether `error` says that a value in the write is at fault, and not something around it.
///
/// # Examples
///
/// ```text
/// assert!(!at_fault(&DataError::Conflict("a combat runs there".into())));
/// ```
fn at_fault(error: &DataError) -> bool {
    matches!(
        error,
        DataError::OpFailed(_)
            | DataError::BadPath(_)
            | DataError::TooLarge(_)
            | DataError::BadEngine(_)
            | DataError::SchemaViolation { .. }
    )
}

/// The operations of `groups` in the order in which they can be written: first what comes back,
/// then what goes back under it, then the values, and what goes away last.
///
/// # Examples
///
/// ```text
/// let ops = ops_of(&plan.groups);
/// ```
fn ops_of(groups: &[Group]) -> Vec<Operation> {
    let mut ops: Vec<Operation> = groups.iter().flat_map(|group| group.ops.clone()).collect();
    ops.sort_by_key(|op| match op {
        Operation::Create { .. } => 0,
        Operation::Move { .. } => 1,
        Operation::Update { .. } => 2,
        Operation::Delete { .. } => 3,
    });
    ops
}

/// `needs` without what a merge writes beside the instance's values, for which the person needs no
/// right of their own: the snapshot of the template.
///
/// # Examples
///
/// ```text
/// self.check_needs(repo, ctx, &without_snapshot(&plan.needs)).await?;
/// ```
fn without_snapshot(needs: &[Need]) -> Vec<Need> {
    let mut needs = needs.to_vec();
    for need in &mut needs {
        if let RightToCheck::Update { changes, .. } = &mut need.right {
            changes.retain(|change| change.path != "/base");
        }
    }
    needs
}

/// Takes out of `run` what lies under a document that is left out: it goes to the top level when it
/// can stand alone, and is left out too when it cannot. A document whose way back is taken out
/// stays in its parent, which is added to `stuck`.
///
/// # Examples
///
/// ```text
/// without_parents(&mut run, &mut left_out, &mut stuck, &mut notes);
/// ```
fn without_parents(
    run: &mut Vec<Group>,
    left_out: &mut HashSet<Uuid>,
    stuck: &mut Vec<Uuid>,
    notes: &mut Vec<UndoWarning>,
) {
    run.retain_mut(|group| {
        let mut note = |kind| {
            notes.push(UndoWarning {
                kind,
                document: group.doc,
                doc_type: group.doc_type.clone(),
                field: None,
            });
        };
        group.ops.retain_mut(|op| match op {
            Operation::Create { doc } => {
                if !doc
                    .parent_id
                    .is_some_and(|parent| left_out.contains(&parent))
                {
                    return true;
                }
                if may_stand_alone(&doc.doc_type) {
                    doc.parent_id = None;
                    note(UndoWarningKind::MovedToTop);
                    return true;
                }
                left_out.insert(doc.id);
                note(UndoWarningKind::NoParent);
                false
            }
            Operation::Move {
                parent_id,
                old_parent_id,
                ..
            } => {
                let there = !parent_id.is_some_and(|parent| left_out.contains(&parent));
                if !there {
                    note(UndoWarningKind::NoParent);
                    stuck.extend(*old_parent_id);
                }
                there
            }
            _ => true,
        });
        !group.ops.is_empty()
    });
}

impl Room {
    /// Puts one of the person's own latest changes back, or does it again when the change was
    /// itself an undo. It is one write, like any other change, and it is logged with a record, so
    /// it can be put back in its turn.
    ///
    /// Values go back also when someone has changed them since; the notes say where. What is gone
    /// is left out, and so is a document that does not pass the world's checks any more.
    ///
    /// A move, a door, a placed effect and a portal hop were made under a rule of their own, which
    /// undo asks again in the place of the person's rights: the rule for moving the token, for
    /// turning the door, or the module's declaration for a placement made again.
    ///
    /// Putting back a pull, revert or push of a template, either way, takes what that merge takes
    /// now, and leaves the visibility rules of the copies as they are. A push is one change: its
    /// copies go back together.
    ///
    /// # Errors
    ///
    /// An `UndoRefusal`. Nothing was written then.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::asset::removal::AssetStore;
    /// use shadowcat::data::document::WorldRole;
    /// use shadowcat::data::membership::PermissionContext;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::trash::{Trash, TrashRetention};
    /// use shadowcat::ws::protocol::ChangeRef;
    /// use shadowcat::modules::ModuleScanCache;
    /// use shadowcat::ws::room::undo::{ModuleSource, UndoRefusal, UndoRequest};
    /// use shadowcat::ws::room::RoomRegistry;
    /// use uuid::Uuid;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let gm = repo.create_user("mock_gm", None, ServerRole::User, 0).await?;
    /// let world = repo.create_world_owned("MOCK_WORLD", gm, 0).await?;
    /// let room = RoomRegistry::new().get_or_create(&repo, world.id).await?.unwrap();
    /// let ctx = PermissionContext { user_id: gm, world_role: WorldRole::Gm };
    /// let (dir, cache) = (std::env::temp_dir(), std::sync::Arc::new(ModuleScanCache::new()));
    /// let modules = ModuleSource { dir: &dir, cache: &cache };
    /// let request = UndoRequest {
    ///     request_id: Uuid::new_v4(),
    ///     change: ChangeRef { seq: 99, change: Uuid::new_v4() },
    ///     ts: 0,
    /// };
    /// let trash = Trash::new(dir.join("trash"), TrashRetention::default());
    /// let store = AssetStore { root: &dir, trash: &trash };
    /// let refusal = room.put_back(&repo, &ctx, modules, store, request).await.unwrap_err();
    /// assert!(matches!(refusal, UndoRefusal::Impossible(_))); // there is no such change
    /// # Ok(())
    /// # }
    /// ```
    pub async fn put_back(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        modules: ModuleSource<'_>,
        store: AssetStore<'_>,
        req: UndoRequest,
    ) -> Result<PutBack, UndoRefusal> {
        let _guard = self.publish_guard.lock().await;
        let (stored, root) = self.own_change(repo, ctx, req.change).await?;
        let later = repo
            .own_changes_after(self.world_id, ctx.user_id, stored.key, root.command.seq)
            .await
            .map_err(not_now)?;
        let stored = scene::with_hops(stored, &later);
        let record = stored.undo.as_ref().ok_or_else(impossible)?;
        let is_reversal = |change: &StoredCommand| {
            matches!(change.undo.as_ref().map(|r| r.kind),
                Some(UndoKind::Reversal { root: of, .. }) if of == root.command.seq)
        };
        let first_changes = later.iter().filter(|change| {
            let record = change.undo.as_ref();
            record.is_some_and(|record| record.kind.is_first_change())
        });
        if first_changes.count() >= UNDO_KEPT {
            return Err(impossible());
        }
        // The undos and redos of one change follow each other, so the next one took this one back.
        // Naming it makes a request that is sent again after a lost connection harmless.
        if let Some(next) = later
            .iter()
            .find(|change| change.command.seq > req.change.seq && is_reversal(change))
        {
            return Ok(PutBack {
                command: None,
                now: next.intent_id.map(|change| ChangeRef {
                    seq: next.command.seq,
                    change,
                }),
                notes: Vec::new(),
            });
        }

        let mut by_server: HashSet<Uuid> = record.by_server.iter().copied().collect();
        by_server.extend(root.undo.iter().flat_map(|record| &record.by_server));
        // What the server changed for the person goes back without their right only while no one
        // else has changed it since: the work of others on it is theirs to keep.
        if !by_server.is_empty() {
            let ids: Vec<Uuid> = by_server.iter().copied().collect();
            let since = repo
                .changes_touching(self.world_id, root.command.seq, &ids)
                .await
                .map_err(not_now)?;
            for later in since.iter().filter(|later| later.author != ctx.user_id) {
                by_server.retain(|id| !later.touches(&[*id]));
            }
        }
        let first = scene::first_kind(&root).ok_or_else(impossible)?;
        let change = Change {
            stored: &stored,
            record,
            root: root.command.seq,
            by_server,
            placed: matches!(first, UndoKind::Placed { .. }),
            merged: matches!(first, UndoKind::Merge | UndoKind::Push),
        };
        let mut spent = Vec::new();
        let mut plan = match first {
            UndoKind::Move | UndoKind::Portal => {
                let (groups, notes, moved) =
                    self.moved_plan(repo, ctx, &change, &later, first).await?;
                spent = moved;
                Plan {
                    groups,
                    needs: Vec::new(),
                    notes,
                    files: Vec::new(),
                    assets: AssetPlan::default(),
                }
            }
            _ => {
                let plan = build(repo, ctx, &change).await.map_err(not_now)?;
                match first {
                    UndoKind::Door => self.door_rule(repo, ctx, &plan).await?,
                    UndoKind::Placed { caster } if change.is_redo() => {
                        self.placement_rule(repo, ctx, modules, &plan, caster)
                            .await?;
                    }
                    UndoKind::Placed { .. } => {}
                    _ => {
                        let mut plan_needs = plan.needs.as_slice();
                        let merged;
                        if change.merged {
                            for trace in &change.record.docs {
                                let may = match first {
                                    UndoKind::Push => {
                                        may_still_push(repo, ctx, self.world_id, trace.doc).await
                                    }
                                    _ => may_still_merge(repo, ctx, self.world_id, trace.doc).await,
                                };
                                may.map_err(|error| {
                                    refused_by(error, "you may not change that any more")
                                })?;
                            }
                            merged = without_snapshot(plan_needs);
                            plan_needs = &merged;
                        }
                        self.check_needs(repo, ctx, plan_needs).await?;
                        // A token that comes back stands where it stood before the person's
                        // own change, so the rule for placing a new one does not apply.
                        let ops: Vec<Operation> = ops_of(&plan.groups)
                            .into_iter()
                            .filter(|op| !matches!(op, Operation::Create { .. }))
                            .collect();
                        let verdict = self.player_write_gate(repo, ctx, &ops).await;
                        verdict.map_err(|error| {
                            refused_by(error, "you may not change that any more")
                        })?;
                    }
                }
                plan
            }
        };
        let kind = UndoKind::Reversal {
            root: root.command.seq,
            undone: !change.is_redo(),
        };
        plan_assets(repo, ctx, store, record, &mut plan).await?;
        let entry = Entry {
            kind,
            spent: &spent,
        };
        let mut done = self.write_plan(repo, ctx, store, plan, entry, req).await?;
        let notes = std::mem::take(&mut done.notes);
        let told = self.warnings(repo, ctx, &stored, done.command.as_ref(), notes);
        // What was written stays written, so a failed read only costs the warnings.
        done.notes = told.await.unwrap_or_else(|error| {
            tracing::error!(%error, "the warnings of an undo were not read");
            Vec::new()
        });
        Ok(done)
    }

    /// The change that `named` names, and the first change it belongs to: itself, or the one it
    /// took back or did again. Refused when it is not the caller's own: inside a program's call a
    /// change of the program's key, and otherwise one that the person made themselves.
    async fn own_change(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        named: ChangeRef,
    ) -> Result<(StoredCommand, StoredCommand), UndoRefusal> {
        let key = current_key();
        let stored = repo
            .stored_command(self.world_id, named.seq)
            .await
            .map_err(not_now)?
            .filter(|stored| {
                stored.command.author == ctx.user_id
                    && stored.key == key
                    && stored.intent_id == Some(named.change)
            })
            .ok_or_else(impossible)?;
        let root = match stored.undo.as_ref().map(|record| record.kind) {
            Some(
                UndoKind::Own
                | UndoKind::Merge
                | UndoKind::Push
                | UndoKind::Move
                | UndoKind::Door
                | UndoKind::Placed { .. }
                | UndoKind::Portal,
            ) => stored.clone(),
            Some(UndoKind::Reversal { root, .. }) => repo
                .stored_command(self.world_id, root)
                .await
                .map_err(not_now)?
                .ok_or_else(impossible)?,
            Some(UndoKind::SpentFor { .. } | UndoKind::Hop { .. }) | None => {
                return Err(impossible());
            }
        };
        Ok((stored, root))
    }

    /// Checks the rights as they are now.
    async fn check_needs(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        needs: &[Need],
    ) -> Result<(), UndoRefusal> {
        for need in needs {
            let wanted = std::slice::from_ref(&need.right);
            let mut verdict = repo.check_rights(ctx, self.world_id, wanted).await;
            if let (Err(DataError::Forbidden), Some(or)) = (&verdict, &need.or) {
                let wanted = std::slice::from_ref(or);
                verdict = repo.check_rights(ctx, self.world_id, wanted).await;
            }
            verdict.map_err(|error| refused_by(error, "you may not change that any more"))?;
        }
        Ok(())
    }

    /// Writes `plan` as one command. When a value in it is refused, the documents at fault are left
    /// out and the rest is written.
    async fn write_plan(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        store: AssetStore<'_>,
        plan: Plan,
        entry: Entry<'_>,
        req: UndoRequest,
    ) -> Result<PutBack, UndoRefusal> {
        let Plan {
            mut groups,
            mut notes,
            files,
            assets,
            ..
        } = plan;
        if groups.is_empty() && assets.is_empty() {
            return Ok(PutBack {
                command: None,
                now: None,
                notes,
            });
        }
        let part = assets.write(store);
        let command = match self
            .write_groups(repo, ctx, &groups, part.clone(), entry, req)
            .await
        {
            Ok(command) => command,
            Err(error) if at_fault(&error) => {
                groups = self
                    .without_bad_ones(repo, ctx, groups, req.ts, &mut notes)
                    .await?;
                if groups.is_empty() {
                    return Err(impossible());
                }
                self.write_groups(repo, ctx, &groups, part, entry, req)
                    .await
                    .map_err(not_now)?
            }
            Err(error) => return Err(not_now(error)),
        };
        self.return_files(repo, &command, &files).await;
        Ok(PutBack {
            now: Some(ChangeRef {
                seq: command.seq,
                change: req.request_id,
            }),
            command: Some(command),
            notes,
        })
    }

    /// Commits `groups` and `assets`, recording the shares of `entry` whose combatants are written,
    /// and lets the scene and the sounds follow without setting anything off.
    async fn write_groups(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        groups: &[Group],
        assets: Option<AssetWrite<'_>>,
        entry: Entry<'_>,
        req: UndoRequest,
    ) -> Result<Command, DataError> {
        let ops = ops_of(groups);
        // A group left out takes its share of the movement with it.
        let written = |combatant| {
            ops.iter()
                .any(|op| matches!(op, Operation::Update { doc_id, .. } if *doc_id == combatant))
        };
        let spent: Vec<Spent> = entry
            .spent
            .iter()
            .filter(|share| written(share.combatant))
            .copied()
            .collect();
        let before = self.before_write(repo, &ops).await;
        let tag = WriteTag {
            intent_id: Some(req.request_id),
            preview: false,
            undo: Some(entry.kind),
            spent,
        };
        let command = self
            .commit_asset_ops_locked(
                repo,
                ctx,
                WriteParts { ops, assets },
                req.ts,
                WriteOrigin::Undo,
                tag,
            )
            .await?;
        self.settle_put_back(&command).await;
        self.after_write(repo, ctx, before, req.ts).await;
        Ok(command)
    }

    /// What a write that puts documents back owes the tokens it moved, setting no trigger off: a
    /// glide that still runs ends, and each records the regions it now stands in.
    pub(super) async fn settle_put_back(&self, command: &Command) {
        if dry_run() {
            return note_follow_on("record which regions the tokens stand in");
        }
        let placed = self.placed_tokens(command).await;
        for token in &placed {
            // The token is where it is to be now, so a glide that still runs ends.
            self.moving.lock().await.remove(token);
        }
        for token in self.standing_tokens(command, placed).await {
            self.settle_region_membership(token).await;
        }
    }

    /// `placed`, and the tokens that stand where `command` made, changed or moved a region: on its
    /// scene, or the token that carries it.
    async fn standing_tokens(&self, command: &Command, mut placed: Vec<Uuid>) -> Vec<Uuid> {
        let scene = self.scene.read().await;
        let mut scenes: HashSet<Uuid> = HashSet::new();
        for op in &command.ops {
            let id = match op {
                Operation::Create { doc } => doc.id,
                Operation::Update { doc_id, .. } | Operation::Move { doc_id, .. } => *doc_id,
                Operation::Delete { .. } => continue,
            };
            let region = scene
                .scene_entity_doc(id)
                .filter(|doc| doc.doc_type == "region");
            let Some(parent) = region.and_then(|doc| doc.parent_id) else {
                continue;
            };
            if scene.token_position(parent).is_some() {
                placed.push(parent);
            } else {
                scenes.insert(parent);
            }
        }
        placed.extend(scenes.into_iter().flat_map(|id| scene.scene_token_ids(id)));
        placed.sort();
        placed.dedup();
        placed
    }

    /// The tokens that `command` made or gave another place.
    async fn placed_tokens(&self, command: &Command) -> Vec<Uuid> {
        let scene = self.scene.read().await;
        let is_place = |path: &str| {
            ["/engine/x", "/engine/y", "/engine/elevation"]
                .iter()
                .any(|place| paths_overlap(path, place))
        };
        let placed = command.ops.iter().filter_map(|op| match op {
            Operation::Create { doc } if doc.doc_type == TOKEN_DOC_TYPE => Some(doc.id),
            Operation::Update { doc_id, changes }
                if changes.iter().any(|change| is_place(&change.path)) =>
            {
                Some(*doc_id)
            }
            Operation::Move { doc_id, .. } => Some(*doc_id),
            _ => None,
        });
        placed
            .filter(|id| scene.token_position(*id).is_some())
            .collect()
    }

    /// The groups that pass the checks together, in their order. The others are named in `notes`.
    ///
    /// A run of groups is tried with those accepted so far. When it is refused, each half of it is
    /// tried in turn, so one bad document among many takes few tries.
    async fn without_bad_ones(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        groups: Vec<Group>,
        ts: i64,
        notes: &mut Vec<UndoWarning>,
    ) -> Result<Vec<Group>, UndoRefusal> {
        let preview = WriteTag {
            preview: true,
            ..WriteTag::default()
        };
        let mut accepted: Vec<Group> = Vec::new();
        let mut left_out: HashSet<Uuid> = HashSet::new();
        let mut stuck: Vec<Uuid> = Vec::new();
        // The next run to try is the last one. The runs keep the order of the groups, so every
        // way back is settled before a deletion that comes after it.
        let mut runs = vec![groups];
        while let Some(mut run) = runs.pop() {
            without_parents(&mut run, &mut left_out, &mut stuck, notes);
            self.keep_holders(repo, &mut run, &stuck, notes)
                .await
                .map_err(not_now)?;
            if run.is_empty() {
                continue;
            }
            let mut tried = accepted.clone();
            tried.extend(run.iter().cloned());
            let verdict = repo
                .apply_correlated_intent(
                    ctx,
                    self.world_id,
                    ops_of(&tried),
                    ts,
                    WriteOrigin::Undo,
                    preview.clone(),
                )
                .await;
            match verdict {
                Ok(_) => accepted = tried,
                Err(error) if !at_fault(&error) => {
                    self.disable_at_fault_limit(repo, &error).await;
                    return Err(not_now(error));
                }
                Err(_) if run.len() == 1 => {
                    for group in run {
                        // A document that is there already stays there, and what goes back
                        // under it can.
                        let returning = group
                            .ops
                            .iter()
                            .any(|op| matches!(op, Operation::Create { .. }));
                        if returning {
                            left_out.insert(group.doc);
                        }
                        stuck.extend(group.ops.iter().filter_map(|op| match op {
                            Operation::Move { old_parent_id, .. } => *old_parent_id,
                            _ => None,
                        }));
                        notes.push(UndoWarning {
                            kind: UndoWarningKind::NotValid,
                            document: group.doc,
                            doc_type: group.doc_type,
                            field: None,
                        });
                    }
                }
                Err(_) => {
                    let second = run.split_off(run.len() / 2);
                    runs.push(second);
                    runs.push(run);
                }
            }
        }
        Ok(accepted)
    }

    /// Takes out of `run` the deletion of a document that holds one of `stuck`: a document that
    /// stays where it is because its way back was left out would go along with it.
    async fn keep_holders(
        &self,
        repo: &dyn Repository,
        run: &mut Vec<Group>,
        stuck: &[Uuid],
        notes: &mut Vec<UndoWarning>,
    ) -> Result<(), DataError> {
        if stuck.is_empty() {
            return Ok(());
        }
        let mut holders: HashSet<Uuid> = HashSet::new();
        for start in stuck {
            let mut next = Some(*start);
            while let Some(id) = next.filter(|id| holders.insert(*id)) {
                next = repo.get_document(id).await?.and_then(|doc| doc.parent_id);
            }
        }
        run.retain(|group| {
            let deletes = group
                .ops
                .iter()
                .any(|op| matches!(op, Operation::Delete { .. }));
            let holds = deletes && holders.contains(&group.doc);
            if holds {
                notes.push(UndoWarning {
                    kind: UndoWarningKind::Kept,
                    document: group.doc,
                    doc_type: group.doc_type.clone(),
                    field: None,
                });
            }
            !holds
        });
        Ok(())
    }

    /// Brings the files back into the folders that `command` made again, and says so to everyone. A
    /// failure is logged: the documents are back already.
    async fn return_files(&self, repo: &dyn Repository, command: &Command, files: &[MovedFiles]) {
        let is_back = |folder: Uuid| {
            command
                .ops
                .iter()
                .any(|op| matches!(op, Operation::Create { doc } if doc.id == folder))
        };
        let moved: Vec<MovedFiles> = files
            .iter()
            .filter(|moved| is_back(moved.folder))
            .cloned()
            .collect();
        if moved.is_empty() {
            return;
        }
        if dry_run() {
            return note_follow_on("bring the files back into the folders that come back");
        }
        match repo.return_files(self.world_id, &moved).await {
            Ok(assets) => {
                for asset in assets {
                    self.broadcast_aux(ServerMsg::AssetChanged {
                        uuid: asset.id,
                        op: AssetOp::Moved,
                        version: asset.version,
                    });
                }
            }
            Err(error) => {
                tracing::error!(%error, "the files of a returned folder stayed where they were");
            }
        }
    }
}
