//! The caller's own history, worked out from the world's log: `Room::put_back_own`. The server
//! keeps no list of it, so it is the same after a restart.

use std::collections::HashMap;

use uuid::Uuid;

use super::assets::ASSET_NOTE_TYPE;
use super::{current_key, not_now, ModuleSource, PutBack, UndoRefusal, UndoRequest};
use crate::data::asset::removal::AssetStore;
use crate::data::command::Operation;
use crate::data::membership::PermissionContext;
use crate::data::repository::Repository;
use crate::data::snapshot::StoredCommand;
use crate::data::undo_record::UndoKind;
use crate::ws::protocol::{ChangeRef, UndoWarning, UndoWarningKind};
use crate::ws::room::Room;

/// A request to go one step through the caller's own history.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::room::undo::StepRequest;
///
/// let request = StepRequest { request_id: uuid::Uuid::new_v4(), redo: false, ts: 0 };
/// assert!(!request.redo); // an undo
/// ```
#[derive(Debug, Clone, Copy)]
pub struct StepRequest {
    /// The id that names the new change.
    pub request_id: Uuid,
    /// Whether to do the last undone change again, instead of taking one back.
    pub redo: bool,
    /// The time of the request, ms.
    pub ts: i64,
}

/// One change that can be taken back, or done again.
struct Step<'a> {
    /// The change that `Room::put_back` is asked about: the newest one that left the first change
    /// as it now is.
    change: ChangeRef,
    /// The first change.
    root: &'a StoredCommand,
}

/// The changes of `newest` (the caller's recorded changes, newest first) that can be taken back, or
/// with `redo` done again, in the order to try them: an undo takes the newest change that is in
/// force, a redo the one taken back last, and a new change leaves nothing to redo that was taken
/// back before it.
fn steps(newest: &[StoredCommand], redo: bool) -> Vec<Step<'_>> {
    let named = |stored: &StoredCommand| {
        let seq = stored.command.seq;
        stored.intent_id.map(|change| ChangeRef { seq, change })
    };
    // Whether a first change is taken back, and the change that left it so.
    let mut state: HashMap<i64, (bool, Option<ChangeRef>)> = HashMap::new();
    let mut roots = Vec::new();
    for stored in newest {
        match stored.undo.as_ref().map(|record| record.kind) {
            Some(UndoKind::Reversal { root, undone }) => {
                state.entry(root).or_insert((undone, named(stored)));
            }
            Some(kind) if kind.is_first_change() => roots.push(stored),
            _ => {}
        }
    }
    let new_since = roots.first().map_or(0, |root| root.command.seq);
    let mut steps: Vec<Step<'_>> = roots
        .into_iter()
        .filter_map(|root| {
            let (undone, change) = state
                .get(&root.command.seq)
                .copied()
                .unwrap_or_else(|| (false, named(root)));
            let change =
                change.filter(|change| undone == redo && (!redo || change.seq > new_since))?;
            Some(Step { change, root })
        })
        .collect();
    if redo {
        steps.sort_by_key(|step| std::cmp::Reverse(step.change.seq));
    }
    steps
}

impl Room {
    /// Takes back the caller's own newest change, or with `redo` does again the one they took back
    /// last (`put_back`). Inside a program's call these are the changes of its key. A change that
    /// can't go back, for example because its document has been deleted since, is passed over with a
    /// warning, and the one before it is taken.
    ///
    /// # Errors
    ///
    /// An `UndoRefusal`: `Impossible` when no change is left to take. Nothing was written then.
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
    /// use shadowcat::modules::ModuleScanCache;
    /// use shadowcat::trash::{Trash, TrashRetention};
    /// use shadowcat::ws::room::undo::{ModuleSource, StepRequest, UndoRefusal};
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
    /// let trash = Trash::new(dir.join("trash"), TrashRetention::default());
    /// let store = AssetStore { root: &dir, trash: &trash };
    /// let request = StepRequest { request_id: Uuid::new_v4(), redo: false, ts: 0 };
    /// let refusal = room.put_back_own(&repo, &ctx, modules, store, request).await;
    /// assert!(matches!(refusal, Err(UndoRefusal::Impossible(_)))); // nothing was changed yet
    /// # Ok(())
    /// # }
    /// ```
    pub async fn put_back_own(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        modules: ModuleSource<'_>,
        store: AssetStore<'_>,
        req: StepRequest,
    ) -> Result<PutBack, UndoRefusal> {
        let StepRequest {
            request_id,
            redo,
            ts,
        } = req;
        let newest = repo
            .newest_own_changes(self.world_id, ctx.user_id, current_key())
            .await
            .map_err(not_now)?;
        let nothing = if redo {
            "there is nothing to redo"
        } else {
            "there is nothing to undo"
        };
        let mut refused = String::from(nothing);
        let mut passed: Vec<UndoWarning> = Vec::new();
        for step in steps(&newest, redo) {
            let request = UndoRequest {
                request_id,
                change: step.change,
                ts,
            };
            match self.put_back(repo, ctx, modules, store, request).await {
                Ok(mut done) if done.command.is_some() || done.now.is_some() => {
                    passed.append(&mut done.notes);
                    done.notes = passed;
                    return Ok(done);
                }
                Ok(done) => passed.extend(done.notes),
                Err(UndoRefusal::Impossible(why)) => refused = format!("{nothing}: {why}"),
                Err(refusal) => return Err(refusal),
            }
            passed.extend(self.passed_over(repo, step.root).await.map_err(not_now)?);
        }
        Err(UndoRefusal::Impossible(refused))
    }

    /// The warning that the change `root` was passed over, named by the first document it changed,
    /// or by the first asset when it only deleted files.
    async fn passed_over(
        &self,
        repo: &dyn Repository,
        root: &StoredCommand,
    ) -> Result<Option<UndoWarning>, crate::data::DataError> {
        let Some(record) = &root.undo else {
            return Ok(None);
        };
        let Some(trace) = record.docs.first() else {
            return Ok(record.removed.first().map(|removed| UndoWarning {
                kind: UndoWarningKind::PassedOver,
                document: removed.asset.id,
                doc_type: ASSET_NOTE_TYPE.to_string(),
                field: None,
            }));
        };
        let made = root.command.ops.iter().find_map(|op| match op {
            Operation::Create { doc } | Operation::Delete { doc } if doc.id == trace.doc => {
                Some(doc.doc_type.clone())
            }
            _ => None,
        });
        let doc_type = match made {
            Some(doc_type) => Some(doc_type),
            None => repo.get_document(trace.doc).await?.map(|doc| doc.doc_type),
        };
        Ok(Some(UndoWarning {
            kind: UndoWarningKind::PassedOver,
            document: trace.doc,
            doc_type: doc_type.unwrap_or_default(),
            field: None,
        }))
    }
}
