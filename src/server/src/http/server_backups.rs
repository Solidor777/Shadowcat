//! The server backups: the documents of every world, saved and put back by a server admin. A
//! server backup is one ordinary checkpoint in each world, and they share one id. Only an admin
//! signed in with a password reaches these routes; none is a tool.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::cmp::Reverse;
use std::collections::BTreeMap;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

use crate::auth::role::ServerRole;
use crate::auth::session::{AdminUser, AuthUser};
use crate::checkpoint::{
    BackupScope, CheckpointStore, CheckpointView, MakeBackup, SavedId, SavedRow,
};
use crate::data::document::World;
use crate::http::error::AppError;
use crate::http::world_backups::{of_fault, put_back, store};
use crate::http::AppState;
use crate::ws::room::{RestoreOf, RestoreReport};
use crate::ws::time::now_millis;

/// The name of a server backup that was given none.
const DEFAULT_NAME: &str = "Server backup";

/// The documents of every world as they were at one time.
///
/// # Examples
///
/// ```
/// use shadowcat::http::server_backups::ServerBackup;
///
/// let backup = ServerBackup {
///     id: uuid::Uuid::nil(),
///     name: "Server backup".into(),
///     made_at: 0,
///     made_by: None,
///     worlds: vec![],
///     bytes: 0,
/// };
/// assert!(backup.worlds.is_empty());
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct ServerBackup {
    /// Its id, which the checkpoint of each world carries.
    pub id: Uuid,
    /// Its name.
    pub name: String,
    /// When it was made, Unix epoch milliseconds.
    #[ts(type = "number")]
    pub made_at: i64,
    /// Who made it.
    pub made_by: Option<Uuid>,
    /// The worlds it holds, by name.
    pub worlds: Vec<ServerBackupWorld>,
    /// The size of its files.
    #[ts(type = "number")]
    pub bytes: u64,
}

/// One world of a server backup.
///
/// # Examples
///
/// ```
/// use shadowcat::http::server_backups::ServerBackupWorld;
///
/// let world = ServerBackupWorld { world: uuid::Uuid::nil(), name: "W".into(), documents: 3 };
/// assert_eq!(world.documents, 3);
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct ServerBackupWorld {
    /// The world.
    pub world: Uuid,
    /// Its name now.
    pub name: String,
    /// How many of its documents the backup holds.
    pub documents: u32,
}

/// What a restore of a server backup did in one world. One of `report` and `refused` is set.
///
/// # Examples
///
/// ```
/// use shadowcat::http::server_backups::ServerRestoreRow;
///
/// let row = ServerRestoreRow {
///     world: uuid::Uuid::nil(),
///     name: "W".into(),
///     report: None,
///     refused: Some("not found".into()),
/// };
/// assert!(row.report.is_none());
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct ServerRestoreRow {
    /// The world.
    pub world: Uuid,
    /// Its name.
    pub name: String,
    /// What the restore of the world did.
    pub report: Option<RestoreReport>,
    /// Why the world was left as it was, or why the restore of it stopped.
    pub refused: Option<String>,
}

/// What to call a new server backup.
#[derive(Debug, Deserialize)]
pub(crate) struct NewServerBackup {
    /// Its name; without one, the server names it.
    #[serde(default)]
    name: Option<String>,
}

/// The checkpoints of server backups in the worlds that are there, in the order of the worlds'
/// names.
async fn parts(
    state: &AppState,
    store: &CheckpointStore,
    admin: &AuthUser,
) -> Result<Vec<(World, CheckpointView)>, AppError> {
    let worlds = state.repo.worlds_for_user(admin.id, ServerRole::Admin);
    let worlds = worlds.await?;
    let held = store.server_checkpoints().await.map_err(of_fault)?;
    let mut parts = Vec::with_capacity(held.len());
    for (world, _) in worlds {
        let of_world = held.iter().filter(|(id, _)| *id == world.id);
        parts.extend(of_world.map(|(_, view)| (world.clone(), view.clone())));
    }
    Ok(parts)
}

/// The server backups that `parts` make up, newest first.
fn backups(parts: Vec<(World, CheckpointView)>) -> Vec<ServerBackup> {
    let mut found: BTreeMap<Uuid, ServerBackup> = BTreeMap::new();
    for (world, view) in parts {
        let Some(id) = view.server else {
            continue;
        };
        let backup = found.entry(id).or_insert_with(|| ServerBackup {
            id,
            name: view.name,
            made_at: view.made_at,
            made_by: view.made_by,
            worlds: Vec::new(),
            bytes: 0,
        });
        backup.bytes += view.bytes;
        backup.worlds.push(ServerBackupWorld {
            world: world.id,
            name: world.name,
            documents: view.types.values().sum(),
        });
    }
    let mut found: Vec<_> = found.into_values().collect();
    found.sort_by_key(|backup| Reverse(backup.made_at));
    found
}

/// The parts of the server backup `id`; `NotFound` when no world holds one.
async fn parts_of(
    state: &AppState,
    store: &CheckpointStore,
    admin: &AuthUser,
    id: Uuid,
) -> Result<Vec<(World, CheckpointView)>, AppError> {
    let mut parts = parts(state, store, admin).await?;
    parts.retain(|(_, view)| view.server == Some(id));
    if parts.is_empty() {
        return Err(AppError::NotFound);
    }
    Ok(parts)
}

/// `GET /api/admin/backups`: the server backups, newest first.
pub(crate) async fn list(
    AdminUser(admin): AdminUser,
    State(state): State<AppState>,
) -> Result<Json<Vec<ServerBackup>>, AppError> {
    let store = store(&state)?;
    Ok(Json(backups(parts(&state, &store, &admin).await?)))
}

/// `POST /api/admin/backups`: a checkpoint of every world under one new id. When one world
/// fails, those made for this backup are deleted and the error names the world.
pub(crate) async fn create(
    AdminUser(admin): AdminUser,
    State(state): State<AppState>,
    Json(new): Json<NewServerBackup>,
) -> Result<Json<ServerBackup>, AppError> {
    let store = store(&state)?;
    let worlds = state.repo.worlds_for_user(admin.id, ServerRole::Admin);
    let worlds = worlds.await?;
    if worlds.is_empty() {
        return Err(AppError::Unprocessable(
            "there is nothing to back up".into(),
        ));
    }
    let id = Uuid::new_v4();
    let name = new.name.unwrap_or_else(|| DEFAULT_NAME.to_string());
    let now = now_millis();
    let mut made: Vec<(Uuid, SavedId)> = Vec::new();
    for (world, _) in &worlds {
        let request = MakeBackup {
            world: world.id,
            scope: BackupScope::World,
            name: Some(name.clone()),
            tags: Vec::new(),
            made_by: admin.id,
            automatic: None,
            server: Some(id),
            port_forwarding: None,
            now,
        };
        match store.make(state.repo.as_ref(), request).await {
            Ok(part) => {
                if let SavedRow::Checkpoint(view) = part.row {
                    made.push((world.id, SavedId::Checkpoint(view.id)));
                }
            }
            Err(fault) => {
                for (done, item) in made {
                    if let Err(error) = store.delete(done, item).await {
                        tracing::warn!(%error, world = %done, "a part of a failed server backup stays");
                    }
                }
                let (_, why) = of_fault(fault).told();
                return Err(AppError::Conflict(format!(
                    "the world \"{}\" could not be backed up: {why}",
                    world.name
                )));
            }
        }
    }
    let parts = parts_of(&state, &store, &admin, id).await?;
    let backup = backups(parts).pop().ok_or(AppError::NotFound)?;
    Ok(Json(backup))
}

/// Puts the world of one part back as its checkpoint saved it.
async fn restore_part(
    state: &AppState,
    store: &CheckpointStore,
    admin: &AuthUser,
    world: Uuid,
    checkpoint: Uuid,
) -> Result<RestoreReport, AppError> {
    let ctx = state.repo.permission_context(world, admin.id, admin.role);
    let ctx = ctx.await?;
    let read = store.read_checkpoint(world, checkpoint, None, true).await;
    let (_, saved) = read.map_err(of_fault)?;
    put_back(state, &ctx, world, RestoreOf::World(saved)).await
}

/// `POST /api/admin/backups/{id}/restore`: every world of the backup as it was saved, each like a
/// restore of that world by its GM. A world that is refused or fails says so in its row, and the
/// others go on.
pub(crate) async fn restore(
    AdminUser(admin): AdminUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<Vec<ServerRestoreRow>>, AppError> {
    let store = store(&state)?;
    let parts = parts_of(&state, &store, &admin, id).await?;
    let mut rows = Vec::with_capacity(parts.len());
    for (world, view) in parts {
        let done = restore_part(&state, &store, &admin, world.id, view.id).await;
        let (report, refused) = match done {
            Ok(report) => (Some(report), None),
            Err(error) => (None, Some(error.told().1)),
        };
        rows.push(ServerRestoreRow {
            world: world.id,
            name: world.name,
            report,
            refused,
        });
    }
    Ok(Json(rows))
}

/// `DELETE /api/admin/backups/{id}`: the checkpoint of every world goes to the trash.
pub(crate) async fn delete(
    AdminUser(admin): AdminUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    let store = store(&state)?;
    for (world, view) in parts_of(&state, &store, &admin, id).await? {
        let item = SavedId::Checkpoint(view.id);
        store.delete(world.id, item).await.map_err(of_fault)?;
    }
    Ok(StatusCode::NO_CONTENT)
}
