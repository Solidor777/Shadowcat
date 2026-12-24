//! The wall-visibility rule: a wall is readable by non-GMs while its scene's `walls_visible` is
//! `true`, or when the wall is a door (`engine.door` is `closed`, `open` or `locked`).
//!
//! The rule is stored, not derived at egress: every egress path (snapshot, list, resync replay,
//! live broadcast) decides readability from a document's own `permissions`, so a wall in a scene
//! that does not show walls carries `permissions.default = none` and the existing whole-document
//! READ transition in `permission::filter_command` delivers the add and remove when the flag
//! flips or the wall's door field is set or cleared. `wall_default_role` is the single statement
//! of that mapping; the wall Create, Move, door edit and scene-flag change all read it, so they
//! cannot disagree. A door stays readable because a player opens it by clicking the wall, which
//! needs the wall document in the player's store.
//!
//! `align_wall_roles` runs in `apply_intent`, so every wall create, move, update and flag change
//! ends in the rule's state, a GM's direct edit of a wall's permissions included. `realign_stored_walls` applies the same mapping to stored
//! rows at startup and after a world import, so walls stored before the rule existed and walls
//! arriving in a bundle end in the state the rule gives.

use std::collections::HashMap;

use sqlx::Row;
use uuid::Uuid;

use super::{SqliteRepository, TxDocuments};
use crate::data::command::{apply_field_change, FieldChange, Operation};
use crate::data::document::{DocRole, Document};
use crate::data::engine::geometry::DoorState;
use crate::data::DataError;

/// The doc_type of a wall document.
const WALL_DOC_TYPE: &str = "wall";
/// The doc_type of a scene document.
const SCENE_DOC_TYPE: &str = "scene";
/// JSON pointer of a wall's role floor.
const WALL_DEFAULT_POINTER: &str = "/permissions/default";

/// Whether a wall body (`engine`) carries a door: `engine.door` parses as a `DoorState`, so a
/// state added to that enum is a door here with no further edit. A missing key, null or a value
/// that is no `DoorState` is an ordinary wall.
pub(super) fn engine_has_door(engine: Option<&serde_json::Value>) -> bool {
    engine
        .and_then(|e| e.get("door"))
        .is_some_and(|door| serde_json::from_value::<DoorState>(door.clone()).is_ok())
}

/// The role floor a wall takes in a scene whose `walls_visible` is `walls_visible`, given
/// whether the wall `is_door`: observable when the flag is `true` or the wall is a door,
/// otherwise `DocRole::None` (GM-only). The one statement of the mapping; a wall Create, a wall
/// Move, a door edit and a scene flag change all read it.
///
/// # Examples
///
/// ```
/// use shadowcat::data::document::DocRole;
/// use shadowcat::data::sqlite::wall_default_role;
///
/// assert_eq!(wall_default_role(Some(true), false), DocRole::Observer);
/// assert_eq!(wall_default_role(Some(false), false), DocRole::None);
/// assert_eq!(wall_default_role(None, false), DocRole::None);
/// assert_eq!(wall_default_role(None, true), DocRole::Observer);
/// ```
pub fn wall_default_role(walls_visible: Option<bool>, is_door: bool) -> DocRole {
    if walls_visible == Some(true) || is_door {
        DocRole::Observer
    } else {
        DocRole::None
    }
}

/// A scene document's `walls_visible` flag (`/engine/wallsVisible`); `None` when absent, null,
/// not a boolean, or when `doc` is not a scene.
pub(super) fn scene_walls_visible(doc: &Document) -> Option<bool> {
    if doc.doc_type != SCENE_DOC_TYPE {
        return None;
    }
    doc.engine
        .as_ref()
        .and_then(|engine| engine.get("wallsVisible"))
        .and_then(serde_json::Value::as_bool)
}

/// `cur` after every `Update` of `cur.id` in `ops` applies, in order. A change that cannot
/// apply leaves the pre-image; the validation pass rejects that same op, so the value is never
/// committed.
pub(super) fn post_image<'o>(
    cur: &Document,
    ops: impl IntoIterator<Item = &'o Operation>,
) -> Document {
    let mut updates = ops
        .into_iter()
        .filter_map(|op| match op {
            Operation::Update { doc_id, changes } if *doc_id == cur.id => Some(changes),
            _ => None,
        })
        .peekable();
    if updates.peek().is_none() {
        return cur.clone();
    }
    let Ok(mut value) = serde_json::to_value(cur) else {
        return cur.clone();
    };
    for changes in updates {
        if changes
            .iter()
            .try_for_each(|ch| apply_field_change(&mut value, ch))
            .is_err()
        {
            return cur.clone();
        }
    }
    serde_json::from_value::<Document>(value).unwrap_or_else(|_| cur.clone())
}

/// Rewrites every change that the Updates of one wall, the `updates` among `ops`, make to its role
/// floor (`/permissions/default`, or the `default` key of a whole `/permissions` value) so it
/// writes `role`. The validation pass checks
/// each change's pre-image against the stored value, never an earlier op of the batch, so a
/// second Update that reverts the client's floor write would conflict; changing the client's own
/// write keeps one change per pointer and a command whose `old` values are the stored ones.
fn force_floor(ops: &mut [Operation], updates: &[usize], role: DocRole) -> Result<(), DataError> {
    let value = serde_json::to_value(role)?;
    for index in updates {
        let Operation::Update { changes, .. } = &mut ops[*index] else {
            continue;
        };
        for change in changes.iter_mut() {
            if change.path == WALL_DEFAULT_POINTER {
                change.remove = false;
                change.new = value.clone();
            } else if change.path == "/permissions" && !change.remove {
                if let Some(permissions) = change.new.as_object_mut() {
                    permissions.insert("default".into(), value.clone());
                }
            }
        }
    }
    Ok(())
}

/// One Update that sets a wall's role floor from `from` to `to`, with the stored value as the
/// optimistic-concurrency pre-image.
fn role_update(wall: Uuid, from: DocRole, to: DocRole) -> Result<Operation, DataError> {
    Ok(Operation::Update {
        doc_id: wall,
        changes: vec![FieldChange {
            remove: false,
            path: WALL_DEFAULT_POINTER.into(),
            old: serde_json::to_value(from)?,
            new: serde_json::to_value(to)?,
        }],
    })
}

impl SqliteRepository {
    /// Rewrites, inside the caller's transaction, every stored wall whose role floor differs from
    /// `wall_default_role` of its scene's stored flag and its own door state, and returns how
    /// many it rewrote. `world` limits the pass to one world's documents; `None` covers every
    /// world. A wall whose parent is absent or not a scene reads as a wall of a scene with the
    /// flag off. Idempotent: a second call over the same rows rewrites none. The rewrite changes
    /// only the stored `permissions.default`; it writes no command, so it is for rows no client
    /// holds yet (startup, an import before commit).
    ///
    /// # Errors
    ///
    /// A storage or serialization failure, or a scene or wall row that is not a readable
    /// document. The caller's transaction then rolls back with no wall rewritten.
    pub(super) async fn realign_stored_walls(
        tx: &mut sqlx::SqliteConnection,
        world: Option<Uuid>,
    ) -> Result<usize, DataError> {
        let world = world.map(|w| w.to_string());
        let mut flags: HashMap<Uuid, Option<bool>> = HashMap::new();
        let scenes = sqlx::query(
            "SELECT json FROM documents WHERE doc_type = ? AND (? IS NULL OR world_id = ?)",
        )
        .bind(SCENE_DOC_TYPE)
        .bind(world.as_deref())
        .bind(world.as_deref())
        .fetch_all(&mut *tx)
        .await?;
        for row in scenes {
            let scene: Document = serde_json::from_str(row.get::<String, _>("json").as_str())?;
            flags.insert(scene.id, scene_walls_visible(&scene));
        }
        let walls = sqlx::query(
            "SELECT json FROM documents WHERE doc_type = ? AND (? IS NULL OR world_id = ?)",
        )
        .bind(WALL_DOC_TYPE)
        .bind(world.as_deref())
        .bind(world.as_deref())
        .fetch_all(&mut *tx)
        .await?;
        let mut rewritten = 0;
        for row in walls {
            let mut wall: Document = serde_json::from_str(row.get::<String, _>("json").as_str())?;
            let flag = wall
                .parent_id
                .and_then(|scene| flags.get(&scene).copied().flatten());
            let want = wall_default_role(flag, engine_has_door(wall.engine.as_ref()));
            if wall.permissions.default == want {
                continue;
            }
            wall.permissions.default = want;
            sqlx::query("UPDATE documents SET json = ? WHERE id = ?")
                .bind(serde_json::to_string(&wall)?)
                .bind(wall.id.to_string())
                .execute(&mut *tx)
                .await?;
            rewritten += 1;
        }
        Ok(rewritten)
    }

    /// The flag of the scene `scene` as the batch leaves it: the batch's own scene write when it
    /// has one (`batch_flags`), else the stored scene. An absent or non-scene parent reads as
    /// off, so a wall with no scene is GM-only (unless it is a door).
    async fn scene_flag(
        docs: &mut TxDocuments<'_>,
        batch_flags: &HashMap<Uuid, Option<bool>>,
        scene: Option<Uuid>,
    ) -> Result<Option<bool>, DataError> {
        let Some(scene) = scene else {
            return Ok(None);
        };
        if let Some(flag) = batch_flags.get(&scene) {
            return Ok(*flag);
        }
        Ok(docs
            .get(scene)
            .await?
            .and_then(|doc| scene_walls_visible(&doc)))
    }

    /// Makes every wall the batch writes or already stores consistent with `wall_default_role`,
    /// inside the caller's transaction so the scene write and the wall writes commit together:
    ///
    /// - a wall Create takes the role of its scene's post-batch flag and its own door state in
    ///   place;
    /// - a wall Move, a wall Update (a door set or cleared) and every stored wall of a scene
    ///   whose flag flipped are re-evaluated against the post-batch flag and door state, and an
    ///   Update op is appended for each whose floor differs.
    ///
    /// A change the batch itself makes to a wall's floor is rewritten to the rule's value
    /// (`force_floor`); every other difference is an appended Update. Appended ops run the
    /// ordinary validation pass, so they need the writer's permission-write capability like any
    /// other permissions edit. A door toggle between `closed`, `open` and
    /// `locked` never changes the role, so it appends nothing.
    ///
    /// # Errors
    ///
    /// A storage or serialization failure.
    pub(super) async fn align_wall_roles(
        docs: &mut TxDocuments<'_>,
        ops: &mut Vec<Operation>,
    ) -> Result<(), DataError> {
        // Where the Updates of each document are in `ops`, so that one wall does not walk them all.
        let mut updates: HashMap<Uuid, Vec<usize>> = HashMap::new();
        for (index, op) in ops.iter().enumerate() {
            if let Operation::Update { doc_id, .. } = op {
                updates.entry(*doc_id).or_default().push(index);
            }
        }
        let updates_of = |id: Uuid| updates.get(&id).map_or(&[][..], Vec::as_slice);
        let mut batch_flags: HashMap<Uuid, Option<bool>> = HashMap::new();
        let mut flipped: Vec<Uuid> = Vec::new();
        // Stored walls the batch moves or updates, with a Move's destination parent.
        let mut touched: Vec<Uuid> = Vec::new();
        let mut destination: HashMap<Uuid, Option<Uuid>> = HashMap::new();
        for op in ops.iter() {
            match op {
                Operation::Create { doc } if doc.doc_type == SCENE_DOC_TYPE => {
                    batch_flags.insert(doc.id, scene_walls_visible(doc));
                }
                Operation::Update { doc_id, .. } => {
                    let Some(cur) = docs.get(*doc_id).await? else {
                        continue;
                    };
                    if cur.doc_type == WALL_DOC_TYPE {
                        touched.push(*doc_id);
                    } else if cur.doc_type == SCENE_DOC_TYPE {
                        let before = scene_walls_visible(&cur);
                        let own = updates_of(*doc_id).iter().map(|index| &ops[*index]);
                        let after = scene_walls_visible(&post_image(&cur, own));
                        batch_flags.insert(*doc_id, after);
                        if wall_default_role(before, false) != wall_default_role(after, false) {
                            flipped.push(*doc_id);
                        }
                    }
                }
                Operation::Move {
                    doc_id, parent_id, ..
                } => {
                    let Some(cur) = docs.get(*doc_id).await? else {
                        continue;
                    };
                    if cur.doc_type == WALL_DOC_TYPE {
                        touched.push(*doc_id);
                        destination.insert(*doc_id, *parent_id);
                    }
                }
                _ => {}
            }
        }

        let mut created: Vec<(usize, DocRole)> = Vec::new();
        for (index, op) in ops.iter().enumerate() {
            if let Operation::Create { doc } = op {
                if doc.doc_type == WALL_DOC_TYPE {
                    let flag = Self::scene_flag(docs, &batch_flags, doc.parent_id).await?;
                    let own = updates_of(doc.id).iter().map(|index| &ops[*index]);
                    let door = engine_has_door(post_image(doc, own).engine.as_ref());
                    created.push((index, wall_default_role(flag, door)));
                }
            }
        }
        for (index, role) in created {
            if let Operation::Create { doc } = &mut ops[index] {
                doc.permissions.default = role;
            }
        }

        for scene in flipped {
            let rows = sqlx::query("SELECT id FROM documents WHERE parent_id = ? AND doc_type = ?")
                .bind(scene.to_string())
                .bind(WALL_DOC_TYPE)
                .fetch_all(docs.conn().await?)
                .await?;
            for row in rows {
                touched.push(
                    Uuid::parse_str(row.get::<String, _>("id").as_str()).map_err(|e| {
                        DataError::OpFailed(format!("stored wall id is not a uuid: {e}"))
                    })?,
                );
            }
        }

        docs.read(touched.iter().copied()).await?;
        let mut seen: std::collections::HashSet<Uuid> = std::collections::HashSet::new();
        let mut appended: Vec<Operation> = Vec::new();
        for id in touched {
            if !seen.insert(id) {
                continue;
            }
            let Some(stored) = docs.get(id).await? else {
                continue;
            };
            let own = updates_of(id);
            let mut wall = post_image(&stored, own.iter().map(|index| &ops[*index]));
            let parent = destination.get(&id).copied().unwrap_or(wall.parent_id);
            let flag = Self::scene_flag(docs, &batch_flags, parent).await?;
            let want = wall_default_role(flag, engine_has_door(wall.engine.as_ref()));
            if wall.permissions.default != want {
                // A client write of the floor itself (a GM's direct edit) is brought to the
                // rule's value in place; a floor the batch does not write gets an appended Update.
                force_floor(ops, own, want)?;
                wall = post_image(&stored, own.iter().map(|index| &ops[*index]));
            }
            if wall.permissions.default != want {
                appended.push(role_update(id, wall.permissions.default, want)?);
            }
        }
        ops.extend(appended);
        Ok(())
    }
}
