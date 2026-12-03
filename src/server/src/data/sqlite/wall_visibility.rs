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

use std::collections::HashMap;

use sqlx::Row;
use uuid::Uuid;

use super::SqliteRepository;
use crate::data::command::{apply_field_change, FieldChange, Operation};
use crate::data::document::{DocRole, Document};
use crate::data::DataError;

/// The doc_type of a wall document.
const WALL_DOC_TYPE: &str = "wall";
/// The doc_type of a scene document.
const SCENE_DOC_TYPE: &str = "scene";
/// JSON pointer of a wall's role floor.
const WALL_DEFAULT_POINTER: &str = "/permissions/default";

/// Whether a wall body (`engine`) carries a door: `engine.door` is `closed`, `open` or
/// `locked`. Any other value, or no key, is an ordinary wall.
fn engine_has_door(engine: Option<&serde_json::Value>) -> bool {
    matches!(
        engine
            .and_then(|e| e.get("door"))
            .and_then(serde_json::Value::as_str),
        Some("closed" | "open" | "locked")
    )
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
fn scene_walls_visible(doc: &Document) -> Option<bool> {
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
fn post_image(cur: &Document, ops: &[Operation]) -> Document {
    let Ok(mut value) = serde_json::to_value(cur) else {
        return cur.clone();
    };
    for op in ops {
        let Operation::Update { doc_id, changes } = op else {
            continue;
        };
        if *doc_id != cur.id {
            continue;
        }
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
    /// The flag of the scene `scene` as the batch leaves it: the batch's own scene write when it
    /// has one (`batch_flags`), else the stored scene. An absent or non-scene parent reads as
    /// off, so a wall with no scene is GM-only (unless it is a door).
    async fn scene_flag(
        tx: &mut sqlx::SqliteConnection,
        batch_flags: &HashMap<Uuid, Option<bool>>,
        scene: Option<Uuid>,
    ) -> Result<Option<bool>, DataError> {
        let Some(scene) = scene else {
            return Ok(None);
        };
        if let Some(flag) = batch_flags.get(&scene) {
            return Ok(*flag);
        }
        Ok(Self::load_document(&mut *tx, scene)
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
    /// Appended ops run the ordinary validation pass, so they need the writer's permission-write
    /// capability like any other permissions edit. A door toggle between `closed`, `open` and
    /// `locked` never changes the role, so it appends nothing.
    ///
    /// # Errors
    ///
    /// A storage or serialization failure.
    pub(super) async fn align_wall_roles(
        tx: &mut sqlx::SqliteConnection,
        ops: &mut Vec<Operation>,
    ) -> Result<(), DataError> {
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
                    let Some(cur) = Self::load_document(&mut *tx, *doc_id).await? else {
                        continue;
                    };
                    if cur.doc_type == WALL_DOC_TYPE {
                        touched.push(*doc_id);
                    } else if cur.doc_type == SCENE_DOC_TYPE {
                        let before = scene_walls_visible(&cur);
                        let after = scene_walls_visible(&post_image(&cur, ops));
                        batch_flags.insert(*doc_id, after);
                        if wall_default_role(before, false) != wall_default_role(after, false) {
                            flipped.push(*doc_id);
                        }
                    }
                }
                Operation::Move {
                    doc_id, parent_id, ..
                } => {
                    let Some(cur) = Self::load_document(&mut *tx, *doc_id).await? else {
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
                    let flag = Self::scene_flag(&mut *tx, &batch_flags, doc.parent_id).await?;
                    let door = engine_has_door(post_image(doc, ops).engine.as_ref());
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
                .fetch_all(&mut *tx)
                .await?;
            for row in rows {
                touched.push(
                    Uuid::parse_str(row.get::<String, _>("id").as_str()).map_err(|e| {
                        DataError::OpFailed(format!("stored wall id is not a uuid: {e}"))
                    })?,
                );
            }
        }

        let mut seen: std::collections::HashSet<Uuid> = std::collections::HashSet::new();
        let mut appended: Vec<Operation> = Vec::new();
        for id in touched {
            if !seen.insert(id) {
                continue;
            }
            let Some(stored) = Self::load_document(&mut *tx, id).await? else {
                continue;
            };
            let wall = post_image(&stored, ops);
            let parent = destination.get(&id).copied().unwrap_or(wall.parent_id);
            let flag = Self::scene_flag(&mut *tx, &batch_flags, parent).await?;
            let want = wall_default_role(flag, engine_has_door(wall.engine.as_ref()));
            if wall.permissions.default != want {
                appended.push(role_update(id, wall.permissions.default, want)?);
            }
        }
        ops.extend(appended);
        Ok(())
    }
}
