//! The wall-visibility rule: a wall is readable by non-GMs only while its scene's
//! `walls_visible` is `true`.
//!
//! The rule is stored, not derived at egress: every egress path (snapshot, list, resync replay,
//! live broadcast) decides readability from a document's own `permissions`, so a wall in a scene
//! that does not show walls carries `permissions.default = none` and the existing whole-document
//! READ transition in `permission::filter_command` delivers the add and remove when the flag
//! flips. `wall_default_role` is the single statement of that mapping; both the wall Create and
//! the scene-flag change read it, so the two cannot disagree.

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

/// The role floor a wall takes in a scene whose `walls_visible` is `walls_visible`: observable
/// only when the flag is `true`, otherwise `DocRole::None` (GM-only). The one statement of the
/// mapping; a wall Create, a wall Move and a scene flag change all read it.
///
/// # Examples
///
/// ```
/// use shadowcat::data::document::DocRole;
/// use shadowcat::data::sqlite::wall_default_role;
///
/// assert_eq!(wall_default_role(Some(true)), DocRole::Observer);
/// assert_eq!(wall_default_role(Some(false)), DocRole::None);
/// assert_eq!(wall_default_role(None), DocRole::None);
/// ```
pub fn wall_default_role(walls_visible: Option<bool>) -> DocRole {
    if walls_visible == Some(true) {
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

/// The flag a scene holds after `changes` apply to `cur`. A change that cannot apply leaves the
/// pre-image flag; the validation pass rejects that same op, so the value is never committed.
fn flag_after(cur: &Document, changes: &[FieldChange]) -> Option<bool> {
    let Ok(mut value) = serde_json::to_value(cur) else {
        return scene_walls_visible(cur);
    };
    if changes
        .iter()
        .try_for_each(|ch| apply_field_change(&mut value, ch))
        .is_err()
    {
        return scene_walls_visible(cur);
    }
    serde_json::from_value::<Document>(value)
        .ok()
        .and_then(|post| scene_walls_visible(&post))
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
    /// off, so a wall with no scene is GM-only.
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

    /// Makes every wall the batch writes or already stores consistent with its scene's flag,
    /// inside the caller's transaction so the scene write and the wall writes commit together:
    ///
    /// - a wall Create takes `wall_default_role` of its scene's post-batch flag in place;
    /// - a wall Move takes it for the destination scene (an Update op is appended when it differs);
    /// - a scene Update that changes the role `wall_default_role` maps its flag to appends one
    ///   Update per stored wall of that scene whose floor differs.
    ///
    /// Appended ops run the ordinary validation pass, so they need the writer's permission-write
    /// capability like any other permissions edit.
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
        for op in ops.iter() {
            match op {
                Operation::Create { doc } if doc.doc_type == SCENE_DOC_TYPE => {
                    batch_flags.insert(doc.id, scene_walls_visible(doc));
                }
                Operation::Update { doc_id, changes } => {
                    let Some(cur) = Self::load_document(&mut *tx, *doc_id).await? else {
                        continue;
                    };
                    if cur.doc_type != SCENE_DOC_TYPE {
                        continue;
                    }
                    let before = scene_walls_visible(&cur);
                    let after = flag_after(&cur, changes);
                    batch_flags.insert(*doc_id, after);
                    if wall_default_role(before) != wall_default_role(after) {
                        flipped.push(*doc_id);
                    }
                }
                _ => {}
            }
        }

        let mut appended: Vec<Operation> = Vec::new();
        for op in ops.iter_mut() {
            match op {
                Operation::Create { doc } if doc.doc_type == WALL_DOC_TYPE => {
                    let flag = Self::scene_flag(&mut *tx, &batch_flags, doc.parent_id).await?;
                    doc.permissions.default = wall_default_role(flag);
                }
                Operation::Move {
                    doc_id, parent_id, ..
                } => {
                    let Some(wall) = Self::load_document(&mut *tx, *doc_id).await? else {
                        continue;
                    };
                    if wall.doc_type != WALL_DOC_TYPE {
                        continue;
                    }
                    let flag = Self::scene_flag(&mut *tx, &batch_flags, *parent_id).await?;
                    let want = wall_default_role(flag);
                    if wall.permissions.default != want {
                        appended.push(role_update(*doc_id, wall.permissions.default, want)?);
                    }
                }
                _ => {}
            }
        }

        for scene in flipped {
            let want = wall_default_role(batch_flags.get(&scene).copied().flatten());
            let rows =
                sqlx::query("SELECT json FROM documents WHERE parent_id = ? AND doc_type = ?")
                    .bind(scene.to_string())
                    .bind(WALL_DOC_TYPE)
                    .fetch_all(&mut *tx)
                    .await?;
            for row in rows {
                let wall: Document = serde_json::from_str(row.get::<String, _>("json").as_str())?;
                if wall.permissions.default != want {
                    appended.push(role_update(wall.id, wall.permissions.default, want)?);
                }
            }
        }
        ops.extend(appended);
        Ok(())
    }
}
