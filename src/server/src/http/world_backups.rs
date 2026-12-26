//! The backups and checkpoints of a world: what a GM of it, or a program with a GM's key, makes,
//! reads, renames, puts back and deletes. Each handler is also a tool.
//!
//! Every handler reads under the folder of the world in its path, so an item of another world is
//! one that does not exist.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;
use uuid::Uuid;

use crate::agent::auth::Caller;
use crate::agent::route_tools::{LIST_DEFAULT, LIST_MAX};
use crate::auth::role::ServerRole;
use crate::checkpoint::{
    BackupFault, BackupFilter, BackupScope, BackupTypeCount, CheckpointPage, CheckpointStore, Made,
    MakeBackup, SavedId, SavedPage, SavedRow, SavedSettings,
};
use crate::commands::call::{current_call, dry_run, note_difference};
use crate::data::document::{Document, WorldCapDefaults};
use crate::data::membership::PermissionContext;
use crate::data::repository::{Repository, SavedDocument};
use crate::data::sqlite::{world_caps_key, world_caps_req_key, world_modules_key};
use crate::data::DataError;
use crate::http::error::AppError;
use crate::http::module_routes::{announce_modules, cannot_enable};
use crate::http::port_forward::set_port_forwarding;
use crate::http::routes::require_gm;
use crate::http::AppState;
use crate::modules::WorldModuleEntry;
use crate::portmap::runtime::{effective_enabled, read_stored_toggle};
use crate::ws::room::{ForwardingChange, LeftOut, RestoreOf, RestoreReport};
use crate::ws::time::now_millis;

/// How long a caller is told to wait on a server with no backup folder.
const NO_STORE_RETRY_SECS: u64 = 60;

/// What a checkpoint of the settings holds besides its documents.
///
/// # Examples
///
/// ```
/// use shadowcat::http::world_backups::{SavedPermissions, SavedSettingsView};
///
/// let view = SavedSettingsView {
///     modules: vec![],
///     permissions: SavedPermissions {
///         defaults: serde_json::json!({}),
///         requirements: serde_json::json!({}),
///     },
///     port_forwarding: None,
/// };
/// assert!(view.modules.is_empty());
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct SavedSettingsView {
    /// The modules that were on.
    pub modules: Vec<WorldModuleEntry>,
    /// What the roles of the world could do.
    pub permissions: SavedPermissions,
    /// Whether port forwarding was on; only for an admin signed in with a password, and `None`
    /// too when who made the checkpoint was none.
    pub port_forwarding: Option<bool>,
}

/// The permission settings a checkpoint of the settings holds.
///
/// # Examples
///
/// ```
/// use shadowcat::http::world_backups::SavedPermissions;
///
/// let saved = SavedPermissions {
///     defaults: serde_json::json!({}),
///     requirements: serde_json::json!({}),
/// };
/// assert!(saved.defaults.is_object());
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct SavedPermissions {
    /// The default capability grants, as `capability_defaults_get` gives them.
    #[ts(type = "unknown")]
    pub defaults: Value,
    /// The capability requirements, as `capability_requirements_get` gives them.
    #[ts(type = "unknown")]
    pub requirements: Value,
}

/// What to back up, and how to find it again.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct NewBackup {
    /// What to back up.
    scope: BackupScope,
    /// Its name; without one, the server names it.
    #[serde(default)]
    name: Option<String>,
    /// Its tags.
    #[serde(default)]
    tags: Vec<String>,
}

/// Which saved items to list.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct BackupList {
    /// Part of a name, in any case.
    #[serde(default)]
    q: Option<String>,
    /// Comma-separated tags; every one must be present.
    #[serde(default)]
    tags: Option<String>,
    /// A backup of this type, or a checkpoint that holds one.
    #[serde(default)]
    doc_type: Option<String>,
    /// `world`, `type`, `documents`, `settings` (checkpoints) or `single` (backups). Without it,
    /// no settings checkpoint is listed.
    #[serde(default)]
    scope: Option<String>,
    /// Only what the server made, or only what a person asked for.
    #[serde(default)]
    automatic: Option<bool>,
    /// The saved versions of this document, instead of the whole list.
    #[serde(default)]
    document: Option<Uuid>,
    /// Rows to skip.
    #[serde(default)]
    offset: Option<u32>,
    /// Rows to return: 50 without it, at most 200.
    #[serde(default)]
    limit: Option<u32>,
}

/// Which documents of a saved item to list.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct DocumentFilter {
    /// Part of a document's name, in any case.
    #[serde(default)]
    pub(crate) q: Option<String>,
    /// Only documents of this type.
    #[serde(default)]
    pub(crate) doc_type: Option<String>,
    /// Documents to skip.
    #[serde(default)]
    pub(crate) offset: Option<u32>,
    /// Documents to return: 50 without it, at most 200.
    #[serde(default)]
    pub(crate) limit: Option<u32>,
}

/// What to change of a saved item. A field that is left out stays.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct BackupChange {
    /// Its new name.
    #[serde(default)]
    pub(crate) name: Option<String>,
    /// All its tags from now on.
    #[serde(default)]
    pub(crate) tags: Option<Vec<String>>,
}

/// Which documents of a saved item to put back.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct RestoreRequest {
    /// The documents to put back; without it, all the item holds, and a checkpoint of the world
    /// puts the world back.
    #[serde(default)]
    pub(crate) documents: Option<Vec<Uuid>>,
    /// Whether what sat under a named document in the checkpoint goes back with it; true without
    /// it.
    #[serde(default)]
    pub(crate) children: Option<bool>,
}

/// The server's backup store.
pub(super) fn store(state: &AppState) -> Result<Arc<CheckpointStore>, AppError> {
    let store = state.ws.rooms.checkpoints().cloned();
    store.ok_or(AppError::Unavailable {
        retry_after_secs: NO_STORE_RETRY_SECS,
    })
}

/// The error a caller gets for `fault`.
pub(super) fn of_fault(fault: BackupFault) -> AppError {
    match fault {
        BackupFault::NotFound => AppError::NotFound,
        BackupFault::Damaged { .. } | BackupFault::Invalid(_) => {
            AppError::Unprocessable(fault.to_string())
        }
        BackupFault::Io(error) => {
            tracing::error!(%error, "a backup file could not be read or written");
            AppError::Internal
        }
        BackupFault::Data(error) => error.into(),
    }
}

/// The saved item `text` names. A text that is no id names nothing.
fn saved_id(text: &str) -> Result<SavedId, AppError> {
    text.parse().map_err(|_| AppError::NotFound)
}

/// The rows to return for a `limit` a caller asked for.
fn page_size(limit: Option<u32>) -> u32 {
    limit.unwrap_or(LIST_DEFAULT).clamp(1, LIST_MAX)
}

/// Whether `caller` does admin work: a server admin signed in with a password. No key does. The
/// tools' door hands a route the key's owner as the caller, so the task is asked too whether it
/// works for a program.
fn is_admin_in_person(caller: &Caller) -> bool {
    caller.agent.is_none() && current_call().is_none() && caller.user.role == ServerRole::Admin
}

/// Whether port forwarding is on.
async fn forwarding_now(state: &AppState) -> bool {
    effective_enabled(&state.config, read_stored_toggle(&state.repo).await)
}

/// The row of `key` read as JSON, or `absent` when there is none.
fn row_value(
    rows: &BTreeMap<String, String>,
    key: &str,
    absent: impl Serialize,
) -> Result<Value, AppError> {
    let value = match rows.get(key) {
        Some(row) => serde_json::from_str(row),
        None => serde_json::to_value(absent),
    };
    Ok(value.map_err(DataError::from)?)
}

/// The modules that the settings rows `rows` of `world` switch on.
fn modules_of(
    rows: &BTreeMap<String, String>,
    world: Uuid,
) -> Result<Vec<WorldModuleEntry>, AppError> {
    let Some(row) = rows.get(&world_modules_key(world)) else {
        return Ok(Vec::new());
    };
    Ok(WorldModuleEntry::parse_legacy_tolerant(row).map_err(DataError::from)?)
}

/// What `saved` of `world` shows to `caller`.
fn settings_view(
    saved: SavedSettings,
    world: Uuid,
    caller: &Caller,
) -> Result<SavedSettingsView, AppError> {
    let permissions = SavedPermissions {
        defaults: row_value(
            &saved.rows,
            &world_caps_key(world),
            WorldCapDefaults::default(),
        )?,
        requirements: row_value(&saved.rows, &world_caps_req_key(world), [(); 0])?,
    };
    Ok(SavedSettingsView {
        modules: modules_of(&saved.rows, world)?,
        permissions,
        port_forwarding: saved.port_forwarding.filter(|_| is_admin_in_person(caller)),
    })
}

/// Takes from `rows` each module that cannot be switched on here, and returns them. In a dry run,
/// says which modules the restore would switch on, switch off and leave out.
async fn drop_unusable_modules(
    state: &AppState,
    world: Uuid,
    rows: &mut BTreeMap<String, String>,
) -> Result<Vec<LeftOut>, AppError> {
    let installed = crate::modules::scan_installed_modules(&state.config.modules_path());
    let mut kept = modules_of(rows, world)?;
    let mut left_out = Vec::new();
    kept.retain(|entry| {
        let Some(reason) = cannot_enable(entry, &installed) else {
            return true;
        };
        note_difference(&format!("left out: {reason}"));
        left_out.push(LeftOut::Module {
            id: entry.id.clone(),
        });
        false
    });
    if !left_out.is_empty() {
        let row = serde_json::to_string(&kept).map_err(DataError::from)?;
        rows.insert(world_modules_key(world), row);
    }
    if dry_run() {
        let now = state.repo.world_enabled_modules(world).await?;
        for (from, to, what) in [(&now, &kept, "on"), (&kept, &now, "off")] {
            for entry in to.iter().filter(|e| from.iter().all(|o| o.id != e.id)) {
                note_difference(&format!("module '{}' would be switched {what}", entry.id));
            }
        }
    }
    Ok(left_out)
}

/// Puts `what` back in the room of `world`, which is opened for it.
pub(super) async fn put_back(
    state: &AppState,
    ctx: &PermissionContext,
    world: Uuid,
    what: RestoreOf,
) -> Result<RestoreReport, AppError> {
    let room = state.ws.rooms.get_or_create(state.repo.as_ref(), world);
    let room = room.await?.ok_or(AppError::NotFound)?;
    let repo = state.repo.as_ref();
    Ok(room.restore(repo, ctx, what, now_millis()).await?)
}

/// Puts a checkpoint of the settings back: the documents and rows in the room, then the modules of
/// open tabs, then port forwarding.
async fn restore_settings(
    state: &AppState,
    caller: &Caller,
    ctx: &PermissionContext,
    world: Uuid,
    documents: Vec<SavedDocument>,
    mut saved: SavedSettings,
) -> Result<RestoreReport, AppError> {
    let mut left_out = drop_unusable_modules(state, world, &mut saved.rows).await?;
    let mut port_forwarding = None;
    if let Some(then) = saved.port_forwarding.filter(|_| is_admin_in_person(caller)) {
        let now = forwarding_now(state).await;
        if !state.portmap.locked_by_config() {
            port_forwarding = Some(ForwardingChange { now, saved: then });
        } else if now != then {
            left_out.push(LeftOut::PortForwarding);
        }
    }
    let what = RestoreOf::Settings {
        documents,
        rows: saved.rows,
        port_forwarding,
    };
    let mut report = put_back(state, ctx, world, what).await?;
    report.left_out = left_out;
    if !dry_run() {
        announce_modules(state, world).await?;
        if let Some(change) = port_forwarding.filter(|change| change.now != change.saved) {
            set_port_forwarding(state, change.saved).await?;
        }
    }
    Ok(report)
}

/// `POST /api/worlds/{id}/backups`: a backup or a checkpoint of `scope`.
pub(crate) async fn create(
    caller: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
    Json(new): Json<NewBackup>,
) -> Result<Json<Made>, AppError> {
    require_gm(&state, &caller.user, world).await?;
    let port_forwarding = if new.scope == BackupScope::Settings && is_admin_in_person(&caller) {
        Some(forwarding_now(&state).await)
    } else {
        None
    };
    let request = MakeBackup {
        world,
        scope: new.scope,
        name: new.name,
        tags: new.tags,
        made_by: caller.user.id,
        automatic: None,
        server: None,
        port_forwarding,
        now: now_millis(),
    };
    let made = store(&state)?.make(state.repo.as_ref(), request).await;
    made.map(Json).map_err(of_fault)
}

/// `GET /api/worlds/{id}/backups`: one page of what is saved.
pub(crate) async fn list(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
    Query(wanted): Query<BackupList>,
) -> Result<Json<SavedPage>, AppError> {
    require_gm(&state, &user, world).await?;
    let tags = wanted.tags.as_deref().unwrap_or_default();
    let filter = BackupFilter {
        q: wanted.q,
        tags: tags
            .split(',')
            .filter(|tag| !tag.is_empty())
            .map(str::to_owned)
            .collect(),
        doc_type: wanted.doc_type,
        scope: wanted.scope,
        automatic: wanted.automatic,
        document: wanted.document,
        offset: wanted.offset.unwrap_or(0),
        limit: page_size(wanted.limit),
    };
    let page = store(&state)?.list(world, &filter).await;
    page.map(Json).map_err(of_fault)
}

/// `GET /api/worlds/{id}/backup-types`: how many documents of each type there are to back up.
pub(crate) async fn types(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
) -> Result<Json<Vec<BackupTypeCount>>, AppError> {
    require_gm(&state, &user, world).await?;
    Ok(Json(state.repo.document_types(world).await?))
}

/// `GET /api/worlds/{id}/backups/{item}/documents`: the documents a saved item holds.
pub(crate) async fn documents(
    caller: Caller,
    State(state): State<AppState>,
    Path((world, item)): Path<(Uuid, String)>,
    Query(wanted): Query<DocumentFilter>,
) -> Result<Json<CheckpointPage>, AppError> {
    require_gm(&state, &caller.user, world).await?;
    let store = store(&state)?;
    let mut settings = None;
    let entries = match saved_id(&item)? {
        SavedId::Checkpoint(id) => {
            if let Some(saved) = store.settings(world, id).await.map_err(of_fault)? {
                settings = Some(settings_view(saved, world, &caller)?);
            }
            store.entries(world, id).await.map_err(of_fault)?
        }
        SavedId::Backup(id) => vec![store.entry(world, id).await.map_err(of_fault)?],
    };
    let q = wanted.q.map(|q| q.to_lowercase());
    let mut matching = entries.into_iter().filter(|entry| {
        let name = entry.name.as_deref().unwrap_or_default().to_lowercase();
        wanted
            .doc_type
            .as_ref()
            .is_none_or(|t| *t == entry.doc_type)
            && q.as_ref().is_none_or(|q| name.contains(q))
    });
    let (offset, limit) = (wanted.offset.unwrap_or(0), page_size(wanted.limit));
    let entries = matching
        .by_ref()
        .skip(offset as usize)
        .take(limit as usize)
        .collect();
    let next_offset = matching.next().map(|_| offset.saturating_add(limit));
    Ok(Json(CheckpointPage {
        entries,
        next_offset,
        settings,
    }))
}

/// The documents `ids` of a saved item, or all it holds, with the scope of the checkpoint;
/// `None` for a single backup.
async fn read_item(
    store: &CheckpointStore,
    world: Uuid,
    item: SavedId,
    ids: Option<Vec<Uuid>>,
    children: bool,
) -> Result<(Option<BackupScope>, Vec<SavedDocument>), AppError> {
    match item {
        SavedId::Checkpoint(id) => {
            let read = store.read_checkpoint(world, id, ids, children).await;
            let (scope, saved) = read.map_err(of_fault)?;
            Ok((Some(scope), saved))
        }
        SavedId::Backup(id) => {
            if ids.is_some_and(|ids| ids.iter().any(|named| *named != id.document)) {
                return Err(AppError::NotFound);
            }
            let saved = store.read(world, id).await.map_err(of_fault)?;
            Ok((None, vec![saved]))
        }
    }
}

/// `GET /api/worlds/{id}/backups/{item}/documents/{document}`: a document as it was saved, with
/// nothing left out.
pub(crate) async fn document(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path((world, item, document)): Path<(Uuid, String, Uuid)>,
) -> Result<Json<Document>, AppError> {
    require_gm(&state, &user, world).await?;
    let store = store(&state)?;
    let ids = Some(vec![document]);
    let (_, mut saved) = read_item(&store, world, saved_id(&item)?, ids, false).await?;
    let saved = saved.pop().ok_or(AppError::NotFound)?;
    Ok(Json(saved.document))
}

/// `PATCH /api/worlds/{id}/backups/{item}`: a new name, new tags, or both.
pub(crate) async fn update(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path((world, item)): Path<(Uuid, String)>,
    Json(change): Json<BackupChange>,
) -> Result<Json<SavedRow>, AppError> {
    require_gm(&state, &user, world).await?;
    let (store, item) = (store(&state)?, saved_id(&item)?);
    let row = store.update(world, item, change.name, change.tags).await;
    row.map(Json).map_err(of_fault)
}

/// `POST /api/worlds/{id}/backups/{item}/restore`: the documents of a saved item as they were
/// saved. Every backup it needs is read before anything is written, so a damaged one refuses the
/// whole restore. A checkpoint of the settings is put back as a whole.
pub(crate) async fn restore(
    caller: Caller,
    State(state): State<AppState>,
    Path((world, item)): Path<(Uuid, String)>,
    Json(wanted): Json<RestoreRequest>,
) -> Result<Json<RestoreReport>, AppError> {
    let ctx = require_gm(&state, &caller.user, world).await?;
    let store = store(&state)?;
    let whole = wanted.documents.is_none();
    let children = wanted.children.unwrap_or(true);
    let item = saved_id(&item)?;
    let (scope, saved) = read_item(&store, world, item, wanted.documents, children).await?;
    if let (SavedId::Checkpoint(id), Some(BackupScope::Settings)) = (item, &scope) {
        if !whole {
            return Err(AppError::Unprocessable(
                "the settings are put back as a whole; leave `documents` out".into(),
            ));
        }
        let settings = store.settings(world, id).await.map_err(of_fault)?;
        let settings = settings.ok_or(AppError::NotFound)?;
        let report = restore_settings(&state, &caller, &ctx, world, saved, settings).await?;
        return Ok(Json(report));
    }
    let what = if whole && scope == Some(BackupScope::World) {
        RestoreOf::World(saved)
    } else {
        RestoreOf::Documents(saved)
    };
    Ok(Json(put_back(&state, &ctx, world, what).await?))
}

/// `DELETE /api/worlds/{id}/backups/{item}`: the item goes to the trash. A part of a server
/// backup stays, since only an admin deletes that backup.
pub(crate) async fn delete(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path((world, item)): Path<(Uuid, String)>,
) -> Result<StatusCode, AppError> {
    require_gm(&state, &user, world).await?;
    let (store, item) = (store(&state)?, saved_id(&item)?);
    if let SavedId::Checkpoint(id) = item {
        if store
            .server_of(world, id)
            .await
            .map_err(of_fault)?
            .is_some()
        {
            return Err(AppError::Conflict(
                "part of a server backup; an admin can delete it".into(),
            ));
        }
    }
    store.delete(world, item).await.map_err(of_fault)?;
    Ok(StatusCode::NO_CONTENT)
}
