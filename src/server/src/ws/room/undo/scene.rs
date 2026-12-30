//! The rules for a change the server makes for a person under a rule of its own: a move, a door, a
//! placed effect, a portal hop. Such a change is not an intent, and a player has no right to write a
//! wall or a position, so undo asks the same rule again in the place of the store's rights.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};
use uuid::Uuid;

use super::build::{Change, Group, Plan};
use super::{not_now, of_another, refused_by, ModuleSource, UndoRefusal};
use crate::data::command::{FieldChange, Operation};
use crate::data::document::{Document, WorldRole};
use crate::data::engine as eng;
use crate::data::membership::PermissionContext;
use crate::data::permission::TOKEN_DOC_TYPE;
use crate::data::repository::{Repository, RightToCheck};
use crate::data::snapshot::StoredCommand;
use crate::data::undo_record::{is_place, same, FieldTrace, Place, Spent, UndoKind};
use crate::data::DataError;
use crate::ws::protocol::{UndoWarning, UndoWarningKind};
use crate::ws::room::movement::{
    budget_gate_for_token, resolve_budget, BudgetResolution, DoorToggleError,
};
use crate::ws::room::placement::{PlaceEffectError, PlacedArea};
use crate::ws::room::Room;

/// The text of the refusal of a player's undo of a move when the token is not theirs to move.
const NOT_YOURS: &str = "you may not move that token";

/// The refusal for a door that may not be turned.
///
/// # Examples
///
/// ```text
/// self.door_check(repo, ctx, scene, wall, to).await.map_err(door_refused)?;
/// ```
fn door_refused(error: DoorToggleError) -> UndoRefusal {
    let error = match error {
        DoorToggleError::Data(error) => error,
        _ => DataError::Forbidden,
    };
    refused_by(error, "you may not turn that door now")
}

/// The refusal for an effect that may not be placed again.
///
/// # Examples
///
/// ```text
/// self.placement_check(repo, ctx, &decl, &area).await.map_err(placement_refused)?;
/// ```
fn placement_refused(error: PlaceEffectError) -> UndoRefusal {
    let error = match error {
        PlaceEffectError::Data(error) => error,
        _ => DataError::Forbidden,
    };
    refused_by(error, "you may not place that effect now")
}

/// The kind of the person's first change: what rule its undo and redo ask.
///
/// # Examples
///
/// ```text
/// let rule = first_kind(&root);
/// ```
pub(super) fn first_kind(root: &StoredCommand) -> Option<UndoKind> {
    root.undo.as_ref().map(|record| record.kind)
}

/// Whether `command` changes where `token` is: its position, its scene, or makes it again. A write of
/// the whole `/engine` counts when it holds another position.
///
/// # Examples
///
/// ```text
/// if moves(&later, token) { … }
/// ```
fn moves(command: &crate::data::command::Command, token: Uuid) -> bool {
    command.ops.iter().any(|op| match op {
        Operation::Update { doc_id, changes } => {
            *doc_id == token
                && changes.iter().any(|change| match change.path.as_str() {
                    "/engine/x" | "/engine/y" => true,
                    "/engine" => ["x", "y"]
                        .iter()
                        .any(|key| !same(change.old.get(key), change.new.get(key))),
                    _ => false,
                })
        }
        Operation::Move { doc_id, .. } => *doc_id == token,
        Operation::Create { doc } => doc.id == token,
        Operation::Delete { .. } => false,
    })
}

/// `stored` with the hops that it set off: a token that it moved onto a fixed portal went on from
/// there, so the change also holds where that took it.
///
/// # Examples
///
/// ```text
/// let stored = with_hops(stored, &later);
/// ```
pub(super) fn with_hops(mut stored: StoredCommand, later: &[StoredCommand]) -> StoredCommand {
    let seq = stored.command.seq;
    let Some(record) = stored.undo.as_mut() else {
        return stored;
    };
    for hop in later {
        let Some(hopped) = hop.undo.as_ref() else {
            continue;
        };
        if hopped.kind != (UndoKind::Hop { after: Some(seq) }) {
            continue;
        }
        for trace in hopped.docs.iter().filter(|trace| trace.place.is_some()) {
            // A token that the change made goes away whole, wherever it is.
            let Some(own) = record.docs.iter_mut().find(|own| own.doc == trace.doc) else {
                continue;
            };
            for field in trace.fields.iter().filter(|field| is_place(&field.path)) {
                match own.fields.iter_mut().find(|own| own.path == field.path) {
                    Some(own) => own.after = field.after.clone(),
                    None => own.fields.push(field.clone()),
                }
            }
            for (op, snapshot) in hop.command.ops.iter().zip(&hop.snapshot.per_op) {
                let Operation::Move {
                    doc_id, parent_id, ..
                } = op
                else {
                    continue;
                };
                if *doc_id != trace.doc {
                    continue;
                }
                let own = stored.command.ops.iter_mut().find_map(|own| match own {
                    Operation::Move {
                        doc_id, parent_id, ..
                    } if *doc_id == trace.doc => Some(parent_id),
                    _ => None,
                });
                if let Some(own) = own {
                    *own = *parent_id;
                } else {
                    stored.command.ops.push(op.clone());
                    stored.snapshot.per_op.push(snapshot.clone());
                }
            }
        }
    }
    stored
}

/// The movement a change of a move gives back or spends again, with the value the spend wrote:
/// the path, the value before and the value after.
struct SpentEntry {
    /// What the tokens that go back spent of one combatant's resource, one share each, at least one.
    shares: Vec<Spent>,
    /// Whether these are all the tokens that spent it.
    whole: bool,
    /// The resource's value.
    path: String,
    /// The value before the spend, or before the last undo or redo of it.
    before: Option<Value>,
    /// The value it wrote.
    after: Option<Value>,
}

impl Room {
    /// Checks that `ctx` may turn each door that `plan` puts back, under the rule for doors
    /// (`door_check`) and for the state that is put back.
    ///
    /// # Examples
    ///
    /// ```text
    /// self.door_rule(repo, ctx, &plan).await?;
    /// ```
    pub(super) async fn door_rule(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        plan: &Plan,
    ) -> Result<(), UndoRefusal> {
        for group in &plan.groups {
            for op in &group.ops {
                let Operation::Update { doc_id, changes } = op else {
                    continue;
                };
                for change in changes
                    .iter()
                    .filter(|change| change.path == "/engine/door")
                {
                    let refused = || door_refused(DoorToggleError::UnknownWall);
                    let to: eng::DoorState =
                        serde_json::from_value(change.new.clone()).map_err(|_| refused())?;
                    let wall = repo.get_document(*doc_id).await.map_err(not_now)?;
                    let scene = wall.and_then(|wall| wall.parent_id).ok_or_else(refused)?;
                    self.door_check(repo, ctx, scene, *doc_id, to)
                        .await
                        .map_err(door_refused)?;
                }
            }
        }
        Ok(())
    }

    /// Checks that `ctx` may place again each region that `plan` brings back, under the rule of its
    /// module's declaration (`placement_check`) for the area it had. A module that is off, or that
    /// no longer declares the placement, refuses it.
    ///
    /// # Examples
    ///
    /// ```text
    /// self.placement_rule(repo, ctx, modules, &plan, caster).await?;
    /// ```
    pub(super) async fn placement_rule(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        modules: ModuleSource<'_>,
        plan: &Plan,
        caster: Option<Uuid>,
    ) -> Result<(), UndoRefusal> {
        let refused = || placement_refused(PlaceEffectError::UnknownPlacement);
        for group in &plan.groups {
            for op in &group.ops {
                let Operation::Create { doc } = op else {
                    continue;
                };
                let placement = doc.system.get("placement");
                let named = |key: &str| {
                    placement
                        .and_then(|placement| placement.get(key))
                        .and_then(Value::as_str)
                        .map(str::to_string)
                };
                let (Some(module), Some(id), Some(scene_id)) =
                    (named("module"), named("id"), doc.parent_id)
                else {
                    return Err(refused());
                };
                let region: eng::RegionEngine = doc
                    .engine
                    .clone()
                    .and_then(|engine| serde_json::from_value(engine).ok())
                    .ok_or_else(refused)?;
                let eng::RegionGeometry::Single(shape) = region.shape else {
                    return Err(refused());
                };
                let decl = self
                    .placement_decl(repo, modules.dir, modules.cache, &module, &id)
                    .await
                    .map_err(placement_refused)?;
                let area = PlacedArea {
                    scene_id,
                    shape: &shape,
                    caster,
                };
                self.placement_check(repo, ctx, &decl, &area)
                    .await
                    .map_err(placement_refused)?;
            }
        }
        Ok(())
    }

    /// The way back for a move or a portal hop: each token goes to where it began, with the
    /// rotation and the height it had if the change gave it others, and the movement it spent comes
    /// back while its combat is in the same round and turn. For anyone but a GM the tokens must be
    /// theirs to move and their later moves of them must be undone first (their earlier ones in
    /// force for a redo); a token that someone else or a region has moved since is left where it
    /// is, and the change can't be put back when that is all of them. Where the combat holds
    /// movement to the turn, a move waits for the token's turn, and its redo needs the movement
    /// that the undo gave back.
    ///
    /// Returns the groups to write, the notes, and the movement that changed.
    ///
    /// # Examples
    ///
    /// ```text
    /// let (groups, notes, spent) = self.moved_plan(repo, ctx, &change, &later, kind).await?;
    /// ```
    pub(super) async fn moved_plan(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        change: &Change<'_>,
        later: &[StoredCommand],
        kind: UndoKind,
    ) -> Result<(Vec<Group>, Vec<UndoWarning>, Vec<Spent>), UndoRefusal> {
        let mut notes = Vec::new();
        let mut groups: Vec<Group> = Vec::new();
        let moved = moved_tokens(change);
        let ids: Vec<Uuid> = moved.iter().map(|(token, _, _)| *token).collect();
        let command = &change.stored.command;
        let since = repo
            .changes_touching(command.world_id, command.seq, &ids)
            .await
            .map_err(not_now)?;
        // Why the first token that is left where it is can't go, and how many are left.
        let mut displaced: Option<&str> = None;
        let mut left = 0;
        // The tokens that go back, and whether a combat holds any of them to its movement.
        let mut going = HashSet::new();
        let mut held = false;
        for (token, place, turned) in &moved {
            let token = *token;
            let Some(now) = repo.get_document(token).await.map_err(not_now)? else {
                notes.push(note(UndoWarningKind::Gone, token, None));
                continue;
            };
            let mut moved_by_others = false;
            for later in since.iter().filter(|later| moves(later, token)) {
                let theirs = of_another(repo, change.stored, later).await;
                moved_by_others |= theirs.map_err(not_now)?;
            }
            if ctx.world_role != WorldRole::Gm {
                self.may_move(repo, ctx, &now, place, kind).await?;
                let why = if moved_by_others {
                    Some("someone else has moved this token since")
                } else {
                    sent_away(change, later, token).then_some("a region has moved this token since")
                };
                if let Some(why) = why {
                    displaced.get_or_insert(why);
                    left += 1;
                    notes.push(note(UndoWarningKind::MovedSince, token, None));
                    continue;
                }
                next_in_turn(change, later, token)?;
                if kind == UndoKind::Move {
                    held |= self.own_turn(repo, ctx, token, place.scene).await?;
                }
            } else if moved_by_others {
                notes.push(note(UndoWarningKind::ChangedSince, token, None));
            }

            let scene_there = repo
                .get_document(place.scene)
                .await
                .map_err(not_now)?
                .is_some_and(|scene| scene.doc_type == "scene");
            if !scene_there {
                notes.push(note(UndoWarningKind::NoParent, token, None));
                continue;
            }
            going.insert(token);
            let mut ops = Vec::new();
            if now.parent_id != Some(place.scene) {
                ops.push(Operation::Move {
                    doc_id: token,
                    parent_id: Some(place.scene),
                    old_parent_id: now.parent_id,
                });
            }
            let changes = place_changes(&now, place, turned, &mut notes);
            if !changes.is_empty() {
                ops.push(Operation::Update {
                    doc_id: token,
                    changes,
                });
            }
            if !ops.is_empty() {
                groups.push(Group {
                    doc: token,
                    doc_type: TOKEN_DOC_TYPE.to_string(),
                    ops,
                });
            }
        }
        if let Some(why) = displaced.filter(|_| left == moved.len()) {
            return Err(UndoRefusal::Impossible(why.to_string()));
        }
        let mut spent = Vec::new();
        for entry in spent_entries(change, later, &going) {
            let token = entry.shares[0].token;
            let Some((op, shares)) = self.spend_back(repo, change, entry, held).await? else {
                continue;
            };
            // The combatant's write goes with the first of its tokens.
            if let Some(group) = groups.iter_mut().find(|group| group.doc == token) {
                group.ops.push(op);
            } else {
                groups.push(Group {
                    doc: token,
                    doc_type: TOKEN_DOC_TYPE.to_string(),
                    ops: vec![op],
                });
            }
            spent.extend(shares);
        }
        Ok((groups, notes, spent))
    }

    /// Checks that a player may move `now` to `place`: for a move the rights to write a position,
    /// which a move asks too, and for a portal hop that the token is theirs.
    async fn may_move(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        now: &Document,
        place: &Place,
        kind: UndoKind,
    ) -> Result<(), UndoRefusal> {
        if kind == UndoKind::Move {
            let engine = now.engine.as_ref();
            let changes = [("x", place.x), ("y", place.y)].map(|(key, to)| FieldChange {
                path: format!("/engine/{key}"),
                old: engine
                    .and_then(|engine| engine.get(key))
                    .cloned()
                    .unwrap_or(Value::Null),
                new: json!(to),
                remove: false,
            });
            let right = RightToCheck::Update {
                doc: now.id,
                changes: changes.into(),
            };
            let verdict = repo.check_rights(ctx, self.world_id, &[right]).await;
            return verdict.map_err(|error| refused_by(error, NOT_YOURS));
        }
        let scene = self.scene.read().await;
        let owner = scene
            .token_scene_and_effective_owner(now.id)
            .and_then(|(_, owner)| owner);
        if owner != Some(ctx.user_id) {
            return Err(UndoRefusal::Forbidden(NOT_YOURS.to_string()));
        }
        Ok(())
    }

    /// Refuses a player's undo or redo of a move while it is not the token's turn, where a combat
    /// holds movement to the turn (`resolve_budget`): the one on the token's scene, or the one on the
    /// scene `to` that it goes to. Returns whether one of them holds the token to its movement.
    async fn own_turn(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        token: Uuid,
        to: Uuid,
    ) -> Result<bool, UndoRefusal> {
        let defaults = repo
            .world_cap_defaults(self.world_id)
            .await
            .map_err(not_now)?;
        let scene = self.scene.read().await;
        let from = scene
            .token_scene_and_effective_owner(token)
            .map(|(from, _)| from);
        let mut held = false;
        for on in from.into_iter().chain([to]) {
            let Some(gate) = budget_gate_for_token(&scene, on, token, ctx, &defaults) else {
                continue;
            };
            match resolve_budget(&gate, false) {
                BudgetResolution::NotYourTurn => {
                    return Err(UndoRefusal::Forbidden(
                        "it is not this token's turn".to_string(),
                    ));
                }
                BudgetResolution::Resolved { budget_cells, .. } => held |= budget_cells.is_some(),
                BudgetResolution::Unresolvable => {}
            }
        }
        Ok(held)
    }

    /// The write to the combatant's movement that puts `entry` back, and what it changes. Nothing
    /// changes once the combat is past the round and turn of the move, nor when the combatant is
    /// gone.
    ///
    /// A redo of a token that is `held` to its movement is refused where that movement can't be
    /// taken again: it would be a move for free.
    async fn spend_back(
        &self,
        repo: &dyn Repository,
        change: &Change<'_>,
        entry: SpentEntry,
        held: bool,
    ) -> Result<Option<(Operation, Vec<Spent>)>, UndoRefusal> {
        let SpentEntry {
            shares,
            whole,
            path,
            before,
            after,
        } = entry;
        let spent = Spent {
            amount: shares.iter().map(|share| share.amount).sum(),
            ..shares[0]
        };
        let Some(combatant) = repo.get_document(spent.combatant).await.map_err(not_now)? else {
            return Ok(None);
        };
        let combat = match combatant.parent_id {
            Some(combat) => repo.get_document(combat).await.map_err(not_now)?,
            None => None,
        };
        let clock = combat
            .and_then(|combat| combat.engine)
            .and_then(|engine| serde_json::from_value::<eng::CombatEngine>(engine).ok());
        if !clock.is_some_and(|clock| clock.round == spent.round && clock.turn == spent.turn) {
            if held && change.is_redo() {
                return Err(UndoRefusal::Impossible(
                    "the turn of that move has passed".to_string(),
                ));
            }
            return Ok(None);
        }
        let stored = serde_json::to_value(&combatant).map_err(|error| not_now(error.into()))?;
        let mut path = path;
        let mut present = stored.pointer(&path).cloned();
        let (new, amount) = if whole && same(present.as_ref(), after.as_ref()) {
            (before, spent.amount)
        } else {
            // The spend that made the entry traced all of it; the amount is its `current`.
            if present.as_ref().is_some_and(Value::is_object) {
                path.push_str("/current");
                present = stored.pointer(&path).cloned();
            }
            let Some(value) = present.as_ref().and_then(Value::as_f64) else {
                return Ok(None);
            };
            if held && change.is_redo() && value < spent.amount {
                return Err(UndoRefusal::NotNow(
                    "this token has too little movement left".to_string(),
                ));
            }
            let next = if change.is_redo() {
                (value - spent.amount).max(0.0)
            } else {
                value + spent.amount
            };
            (Some(json!(next)), (next - value).abs())
        };
        let op = Operation::Update {
            doc_id: spent.combatant,
            changes: vec![FieldChange {
                old: present.unwrap_or(Value::Null),
                remove: new.is_none(),
                new: new.unwrap_or(Value::Null),
                path,
            }],
        };
        // What was changed, shared out as the tokens spent it.
        let ratio = amount / spent.amount;
        let shares = shares.into_iter().map(|share| Spent {
            amount: share.amount * ratio,
            ..share
        });
        Ok(Some((op, shares.collect())))
    }
}

/// A note about the token.
fn note(kind: UndoWarningKind, token: Uuid, field: Option<&str>) -> UndoWarning {
    UndoWarning {
        kind,
        document: token,
        doc_type: TOKEN_DOC_TYPE.to_string(),
        field: field.map(str::to_string),
    }
}

/// A token a change moved: where it stood before, and what the change did to its rotation and its
/// height.
type MovedToken<'a> = (Uuid, Place, Vec<&'a FieldTrace>);

/// The tokens a move or hop moved.
///
/// # Examples
///
/// ```text
/// for (token, place, turned) in moved_tokens(change) { … }
/// ```
fn moved_tokens<'a>(change: &Change<'a>) -> Vec<MovedToken<'a>> {
    let record = change.record;
    let moved = record.docs.iter().filter_map(|trace| {
        let place = trace.place?;
        let turned = trace.fields.iter().filter(|field| {
            ["/engine/rotation", "/engine/elevation"].contains(&field.path.as_str())
        });
        Some((trace.doc, place, turned.collect()))
    });
    moved.collect()
}

/// The values that put `now` at `place` and take `turned` back: a token whose rotation is locked keeps
/// it, as a move never turns it. A value of `turned` that has changed since is named in `notes`.
///
/// # Examples
///
/// ```text
/// let changes = place_changes(&now, &place, &turned, &mut notes);
/// ```
fn place_changes(
    now: &Document,
    place: &Place,
    turned: &[&FieldTrace],
    notes: &mut Vec<UndoWarning>,
) -> Vec<FieldChange> {
    let engine = now.engine.clone().unwrap_or(Value::Null);
    // A token on the ground holds `null` as its height or no height at all.
    let present = |path: &str| {
        let key = path.trim_start_matches("/engine/");
        engine.get(key).filter(|value| !value.is_null()).cloned()
    };
    let locked = engine
        .get("lock_rotation")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut wanted = vec![
        ("/engine/x", Some(json!(place.x))),
        ("/engine/y", Some(json!(place.y))),
    ];
    for field in turned {
        if locked && field.path == "/engine/rotation" {
            continue;
        }
        let held = |value: &Option<Value>| value.clone().filter(|value| !value.is_null());
        let (there, before) = (present(&field.path), held(&field.before));
        let as_left = same(there.as_ref(), held(&field.after).as_ref());
        if !as_left && !same(there.as_ref(), before.as_ref()) {
            let path = Some(field.path.as_str());
            notes.push(note(UndoWarningKind::ChangedSince, now.id, path));
        }
        wanted.push((field.path.as_str(), before));
    }
    wanted
        .into_iter()
        .filter_map(|(path, new)| {
            let there = present(path);
            if same(there.as_ref(), new.as_ref()) {
                return None;
            }
            Some(FieldChange {
                path: path.to_string(),
                old: there.unwrap_or(Value::Null),
                remove: new.is_none(),
                new: new.unwrap_or(Value::Null),
            })
        })
        .collect()
}

/// The movement that putting `change` back gives back or spends again for the tokens `going`, one
/// entry for each combatant: the spend that followed the move, or what the undo or redo being put
/// back changed.
///
/// # Examples
///
/// ```text
/// let entries = spent_entries(change, later, &going);
/// ```
fn spent_entries(
    change: &Change<'_>,
    later: &[StoredCommand],
    going: &HashSet<Uuid>,
) -> Vec<SpentEntry> {
    let seq = change.stored.command.seq;
    let record = match change.record.kind {
        UndoKind::Reversal { .. } => Some(change.record),
        _ => later.iter().find_map(|stored| {
            let record = stored.undo.as_ref()?;
            (record.kind == UndoKind::SpentFor { seq }).then_some(record)
        }),
    };
    let Some(record) = record else {
        return Vec::new();
    };
    let mut combatants: Vec<Uuid> = Vec::new();
    for spent in &record.spent {
        if !combatants.contains(&spent.combatant) {
            combatants.push(spent.combatant);
        }
    }
    let entry = |combatant: Uuid| {
        let all = record.spent.iter().filter(|s| s.combatant == combatant);
        let shares: Vec<Spent> = all
            .clone()
            .filter(|s| going.contains(&s.token))
            .copied()
            .collect();
        if shares.is_empty() {
            return None;
        }
        let trace = record.docs.iter().find(|trace| trace.doc == combatant)?;
        let field = trace
            .fields
            .iter()
            .find(|field| field.path.starts_with("/engine/resources/"))?;
        Some(SpentEntry {
            whole: shares.len() == all.count(),
            shares,
            path: field.path.clone(),
            before: field.before.clone(),
            after: field.after.clone(),
        })
    };
    combatants.into_iter().filter_map(entry).collect()
}

/// Whether a region has sent `token` away since `change`, without a move that led it there.
///
/// # Examples
///
/// ```text
/// if sent_away(change, later, token) { … }
/// ```
fn sent_away(change: &Change<'_>, later: &[StoredCommand], token: Uuid) -> bool {
    let seq = change.stored.command.seq;
    later.iter().any(|stored| {
        first_kind(stored) == Some(UndoKind::Hop { after: None })
            && stored.command.seq > seq
            && moves(&stored.command, token)
    })
}

/// Whether a player's moves of `token` let this one be put back now: to undo it, each later move
/// of theirs must be undone; to do it again, none may have begun after its undo, and each earlier
/// one that was undone since must be in force again. A region that sent the token away since, without
/// a move of theirs that led it there, ends both.
///
/// # Examples
///
/// ```text
/// next_in_turn(change, later, token)?;
/// ```
fn next_in_turn(
    change: &Change<'_>,
    later: &[StoredCommand],
    token: Uuid,
) -> Result<(), UndoRefusal> {
    let is_move = |stored: &StoredCommand| {
        matches!(first_kind(stored), Some(UndoKind::Move | UndoKind::Portal))
            && moves(&stored.command, token)
    };
    let seq = change.stored.command.seq;
    if sent_away(change, later, token) {
        return Err(UndoRefusal::Impossible(
            "a region has moved this token since".to_string(),
        ));
    }
    // Each group's newest state: whether it is in force.
    let mut in_force: HashMap<i64, bool> = HashMap::new();
    let mut newest = 0;
    for stored in later {
        if is_move(stored) {
            in_force.insert(stored.command.seq, true);
            newest = stored.command.seq;
        }
        if let Some(UndoKind::Reversal { root, undone, .. }) = first_kind(stored) {
            if root != change.root && moves(&stored.command, token) {
                in_force.insert(root, !undone);
            }
        }
    }
    let wait = |text: &str| Err(UndoRefusal::NotNow(text.to_string()));
    if !change.is_redo() {
        let later_in_force = in_force
            .iter()
            .any(|(root, force)| *root > change.root && *force);
        if later_in_force {
            return wait("undo your later move of this token first");
        }
        return Ok(());
    }
    if newest > seq {
        return wait("undo your later move of this token first");
    }
    let earlier_undone = in_force
        .iter()
        .any(|(root, force)| *root < change.root && !*force);
    if earlier_undone {
        return wait("redo your earlier move of this token first");
    }
    Ok(())
}
