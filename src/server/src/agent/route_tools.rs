//! The tools that are plain web requests for a browser: reading the world's documents, and reading and
//! changing its assets, members and settings. Each calls the function its route calls, so the same checks hold for both.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use axum::body::{to_bytes, Bytes};
use axum::extract::{Path, Query, State};
use axum::http::header::{CONTENT_LENGTH, CONTENT_TYPE};
use axum::http::{HeaderMap, Method};
use axum::response::Response;
use axum::Json;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::agent::auth::Caller;
use crate::agent::result::{parse, refusal};
use crate::agent::world_of::{world_of_item, ItemRef};
use crate::commands::Refusal;
use crate::data::asset::process::audio::AudioContainers;
use crate::data::document::{
    CapabilityRequirement, ContractDeclaration, Document, SchemaDeclaration,
};
use crate::http::assets::mutate::{self, FolderDeleteQuery, PatchAssetRequest};
use crate::http::assets::query::{self, AssetQuery};
use crate::http::assets::uploads::{self, CreateUploadRequest};
use crate::http::assets::{self, IncomingFile, NewFile, ServeQuery};
use crate::http::error::AppError;
use crate::http::world_backups::{
    self, BackupChange, BackupList, DocumentFilter, NewBackup, RestoreRequest,
};
use crate::http::{module_routes, routes, AppState};
use crate::modules::WorldModuleEntry;

/// The largest file a tool returns, in bytes.
const FILE_BYTES: usize = 2 * 1024 * 1024;

/// How many documents or assets a list returns when the call does not say.
pub(crate) const LIST_DEFAULT: u32 = 50;

/// The most documents `document_list` returns in one call.
pub(crate) const LIST_MAX: u32 = 200;

/// The input of a tool that asks for nothing.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct NoInput {}

/// The input of a tool about one document.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct DocumentIdInput {
    /// The id of the document.
    id: Uuid,
}

/// The input of a tool about one asset.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct AssetIdInput {
    /// The id of the asset.
    id: Uuid,
}

/// The input of `document_list`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct DocumentListInput {
    /// The kind of document, such as `scene`, `actor` or `note`.
    r#type: String,
    /// How many documents to pass over.
    #[serde(default)]
    offset: usize,
    /// The most documents to return, 1 to 200. It is 50 when left out.
    limit: Option<u32>,
}

/// Documents of one kind.
#[derive(Debug, Serialize, JsonSchema)]
pub(crate) struct DocumentList {
    /// The documents, in the order of their ids.
    documents: Vec<Document>,
    /// How many documents of the kind there are.
    total: usize,
}

/// The input of `asset_read`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct AssetReadInput {
    /// The id of the asset.
    id: Uuid,
    /// A smaller or converted copy in place of the file itself: `thumb` and `preview` of an image,
    /// `sheet` of an animation, `opus` and `opus-webm` of a sound.
    variant: Option<String>,
}

/// The input of `asset_upload`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct AssetUploadInput {
    /// The name of the file, such as `cave.png`.
    name: String,
    /// What kind of file it is, such as `image/png`.
    content_type: String,
    /// The file, written as base64.
    base64: String,
    /// The folder to put it in; none when left out.
    #[serde(default)]
    folder_id: Option<Uuid>,
    /// Its tags.
    #[serde(default)]
    tags: Vec<String>,
    /// Which converted copies of a sound to make; both when left out.
    #[serde(default)]
    audio_containers: Option<AudioContainers>,
}

/// The input of `asset_replace`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct AssetReplaceInput {
    /// The id of the asset whose file is replaced.
    id: Uuid,
    /// What kind of file the new one is, such as `image/png`.
    content_type: String,
    /// The new file, written as base64.
    base64: String,
    /// Which converted copies of a sound to make; the same ones as before when left out.
    #[serde(default)]
    audio_containers: Option<AudioContainers>,
}

/// The input of a tool about a file that is being sent in parts.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct UploadIdInput {
    /// The `upload_id` that asset_upload_start gave.
    id: Uuid,
}

/// How to send a file in parts.
#[derive(Debug, Serialize, JsonSchema)]
pub(crate) struct UploadStarted {
    /// The id for asset_upload_finish and asset_upload_cancel.
    upload_id: Uuid,
    /// The most bytes a part may have. Every part but the last should have this many.
    chunk_size: u64,
    /// The address for the PUT requests, on the same server. `{offset}` stands for the position of the
    /// part's first byte.
    chunk_address: String,
}

/// The input of `asset_update`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct AssetUpdateInput {
    /// The id of the asset.
    id: Uuid,
    /// Its new name.
    #[serde(default)]
    name: Option<String>,
    /// The folder to move it to; null for none.
    #[serde(default, deserialize_with = "mutate::double_option")]
    folder_id: Option<Option<Uuid>>,
    /// All its tags from now on.
    #[serde(default)]
    tags: Option<Vec<String>>,
}

/// What happens to the files of a folder that is deleted.
#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum FolderAssets {
    /// They stay and are in no folder.
    #[default]
    Reparent,
    /// They are deleted too.
    Delete,
}

/// The input of `asset_folder_delete`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct FolderDeleteInput {
    /// The id of the folder.
    id: Uuid,
    /// What happens to the files in it and in its folders.
    #[serde(default)]
    assets: FolderAssets,
}

/// The input of `member_remove`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct MemberIdInput {
    /// The id of the member, as member_list gives it.
    user: Uuid,
}

/// The input of `invite_revoke`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct InviteIdInput {
    /// The id of the invite, as invite_list gives it.
    id: Uuid,
}

/// The input of `capability_requirements_set`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct CapabilityRequirementsInput {
    /// All requirements from now on.
    requirements: Vec<CapabilityRequirement>,
}

/// The input of `contracts_set`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct ContractsInput {
    /// All declarations from now on.
    contracts: Vec<ContractDeclaration>,
}

/// The input of `schemas_set`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct SchemasInput {
    /// All declarations from now on.
    schemas: Vec<SchemaDeclaration>,
}

/// The input of `world_modules_set`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct WorldModulesInput {
    /// All modules that are switched on from now on.
    modules: Vec<WorldModuleEntry>,
}

/// The input of `backup_delete`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct BackupItemInput {
    /// The id of the checkpoint or of the backup, as backup_list gives it.
    item: String,
}

/// The input of `backup_documents`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct BackupDocumentsInput {
    /// The id of the checkpoint or of the backup, as backup_list gives it.
    item: String,
    /// Which of its documents.
    #[serde(flatten)]
    filter: DocumentFilter,
}

/// The input of `backup_document`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct BackupDocumentInput {
    /// The id of the checkpoint or of the backup, as backup_list gives it.
    item: String,
    /// The id of the document.
    document: Uuid,
}

/// The input of `backup_update`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct BackupUpdateInput {
    /// The id of the checkpoint or of the backup, as backup_list gives it.
    item: String,
    /// What to change.
    #[serde(flatten)]
    change: BackupChange,
}

/// The input of `backup_restore`.
#[derive(Debug, Deserialize, JsonSchema)]
pub(crate) struct BackupRestoreInput {
    /// The id of the checkpoint or of the backup, as backup_list gives it.
    item: String,
    /// What to put back of it.
    #[serde(flatten)]
    wanted: RestoreRequest,
}

/// A file.
#[derive(Debug, Serialize, JsonSchema)]
pub(crate) struct FileContent {
    /// What kind of file it is, such as `image/webp`.
    content_type: String,
    /// The file, written as base64.
    base64: String,
}

/// Calls the tool `name` for `caller`, who is a GM of `world`, and returns its answer, or `None` when it
/// has none beyond the changes it caused.
///
/// An item of another world is refused as one that does not exist, also when the caller is a GM there:
/// a program works in the world of its address.
pub(crate) async fn call_route_tool(
    state: &AppState,
    caller: Caller,
    world: Uuid,
    name: &str,
    input: Value,
) -> Result<Option<Value>, Refusal> {
    let app = State(state.clone());
    let of_world = Path(world);
    match name {
        "backup_create" => {
            let new: NewBackup = parse(input)?;
            answer(world_backups::create(caller, app, of_world, Json(new)).await)
        }
        "backup_list" => {
            let wanted: BackupList = parse(input)?;
            answer(world_backups::list(caller, app, of_world, Query(wanted)).await)
        }
        "backup_types" => {
            let NoInput {} = parse(input)?;
            answer(world_backups::types(caller, app, of_world).await)
        }
        "backup_documents" => {
            let BackupDocumentsInput { item, filter } = parse(input)?;
            let path = Path((world, item));
            answer(world_backups::documents(caller, app, path, Query(filter)).await)
        }
        "backup_document" => {
            let BackupDocumentInput { item, document } = parse(input)?;
            let path = Path((world, item, document));
            answer(world_backups::document(caller, app, path).await)
        }
        "backup_update" => {
            let BackupUpdateInput { item, change } = parse(input)?;
            let path = Path((world, item));
            answer(world_backups::update(caller, app, path, Json(change)).await)
        }
        "backup_restore" => {
            let BackupRestoreInput { item, wanted } = parse(input)?;
            let path = Path((world, item));
            answer(world_backups::restore(caller, app, path, Json(wanted)).await)
        }
        "backup_delete" => {
            let BackupItemInput { item } = parse(input)?;
            done(world_backups::delete(caller, app, Path((world, item))).await)
        }
        "document_get" => {
            let DocumentIdInput { id } = parse(input)?;
            must_be_here(state, world, ItemRef::Document(id)).await?;
            answer(routes::get_document(caller, app, Path(id)).await)
        }
        "document_list" => {
            let DocumentListInput {
                r#type,
                offset,
                limit,
            } = parse(input)?;
            let limit = limit.unwrap_or(LIST_DEFAULT).clamp(1, LIST_MAX);
            let query = Query(routes::DocQuery { r#type });
            let Json(all) = routes::list_documents(caller, app, of_world, query)
                .await
                .map_err(of_the_route)?;
            let total = all.len();
            let documents = all.into_iter().skip(offset).take(limit as usize).collect();
            written(&DocumentList { documents, total })
        }
        "world_snapshot" => {
            let NoInput {} = parse(input)?;
            answer(routes::world_snapshot(caller, app, of_world).await)
        }
        "asset_list" => {
            let mut wanted: AssetQuery = parse(input)?;
            wanted.limit.get_or_insert(LIST_DEFAULT);
            let page = query::page(state, world, wanted).await;
            written(&page.map_err(of_the_route)?)
        }
        "asset_get" => {
            let AssetIdInput { id } = parse(input)?;
            must_be_here(state, world, ItemRef::Asset(id)).await?;
            answer(assets::meta(app, caller, Path(id)).await)
        }
        "asset_read" => {
            let AssetReadInput { id, variant } = parse(input)?;
            must_be_here(state, world, ItemRef::Asset(id)).await?;
            let mut address = format!("/api/assets/{id}");
            if let Some(variant) = &variant {
                address += &format!("?variant={variant}");
            }
            let wanted = Query(ServeQuery { variant });
            let none = HeaderMap::new();
            let file = assets::serve(app, caller, Path(id), wanted, Method::GET, none).await;
            file_content(state, file, &address).await
        }
        "asset_read_original" => {
            let AssetIdInput { id } = parse(input)?;
            must_be_here(state, world, ItemRef::Asset(id)).await?;
            let address = format!("/api/assets/{id}/original");
            let none = HeaderMap::new();
            let file = mutate::original(app, caller, Path(id), Method::GET, none).await;
            file_content(state, file, &address).await
        }
        "member_list" => {
            let NoInput {} = parse(input)?;
            answer(routes::list_members(caller, app, of_world).await)
        }
        "invite_list" => {
            let NoInput {} = parse(input)?;
            answer(routes::list_invites(caller, app, of_world).await)
        }
        "capability_defaults_get" => {
            let NoInput {} = parse(input)?;
            answer(routes::get_world_capability_defaults(caller, app, of_world).await)
        }
        "capability_requirements_get" => {
            let NoInput {} = parse(input)?;
            answer(routes::get_world_capability_requirements(caller, app, of_world).await)
        }
        "contracts_get" => {
            let NoInput {} = parse(input)?;
            answer(routes::get_world_contract_declarations(caller, app, of_world).await)
        }
        "schemas_get" => {
            let NoInput {} = parse(input)?;
            answer(routes::get_world_schema_declarations(caller, app, of_world).await)
        }
        "module_list" => {
            let NoInput {} = parse(input)?;
            written(
                &module_routes::list_installed_modules(caller.user, app)
                    .await
                    .0,
            )
        }
        "world_modules_get" => {
            let NoInput {} = parse(input)?;
            answer(module_routes::get_world_enabled_modules(caller, app, of_world).await)
        }
        "asset_upload" => {
            let wanted: AssetUploadInput = parse(input)?;
            let bytes = decoded(
                &wanted.base64,
                "Send it in parts, beginning with asset_upload_start.",
            )?;
            upload(app, caller, world, wanted, bytes).await
        }
        "asset_upload_start" => {
            let wanted = Json(parse(input)?);
            let (_, Json(begun)) = uploads::create_session(app, caller, of_world, wanted)
                .await
                .map_err(of_the_route)?;
            let base = state.config.base_path();
            written(&UploadStarted {
                upload_id: begun.upload_id,
                chunk_size: begun.chunk_size,
                chunk_address: format!("{base}/api/assets/uploads/{}/{{offset}}", begun.upload_id),
            })
        }
        "asset_upload_finish" => {
            let UploadIdInput { id } = parse(input)?;
            must_be_here(state, world, ItemRef::Upload(id)).await?;
            answer(uploads::complete_session(app, caller, Path(id)).await)
        }
        "asset_upload_cancel" => {
            let UploadIdInput { id } = parse(input)?;
            must_be_here(state, world, ItemRef::Upload(id)).await?;
            done(uploads::abort_session(app, caller, Path(id)).await)
        }
        "asset_replace" => {
            let wanted: AssetReplaceInput = parse(input)?;
            let id = wanted.id;
            must_be_here(state, world, ItemRef::Asset(id)).await?;
            let base = state.config.base_path();
            let instead = format!(
                "Send it as the `file` of a form with a plain POST request to \
                 {base}/api/assets/{id}/replace, with the key in the Authorization header."
            );
            let file = NewFile::Whole(IncomingFile {
                bytes: decoded(&wanted.base64, &instead)?,
                content_type: wanted.content_type,
                containers: wanted.audio_containers,
            });
            let replaced = assets::replace_file(state, &caller.user, id, file).await;
            written(&replaced.map_err(of_the_route)?)
        }
        "asset_update" => {
            let AssetUpdateInput {
                id,
                name,
                folder_id,
                tags,
            } = parse(input)?;
            must_be_here(state, world, ItemRef::Asset(id)).await?;
            let change = Json(PatchAssetRequest {
                name,
                folder_id,
                tags,
            });
            answer(mutate::patch(app, caller, Path(id), change).await)
        }
        "asset_bulk" => answer(mutate::bulk(app, caller, of_world, Json(parse(input)?)).await),
        "asset_reconvert" => {
            let AssetIdInput { id } = parse(input)?;
            must_be_here(state, world, ItemRef::Asset(id)).await?;
            answer(mutate::reconvert(app, caller, Path(id)).await)
        }
        "asset_delete" => {
            let AssetIdInput { id } = parse(input)?;
            must_be_here(state, world, ItemRef::Asset(id)).await?;
            done(assets::delete(app, caller, Path(id), Query(Default::default())).await)
        }
        "asset_delete_many" => {
            done(mutate::delete_many(app, caller, of_world, Json(parse(input)?)).await)
        }
        "asset_folder_delete" => {
            let FolderDeleteInput { id, assets } = parse(input)?;
            must_be_here(state, world, ItemRef::AssetFolder(id)).await?;
            let assets = Some(match assets {
                FolderAssets::Reparent => "reparent".to_string(),
                FolderAssets::Delete => "delete".to_string(),
            });
            let mode = Query(FolderDeleteQuery {
                assets,
                change: None,
            });
            // The answer of the call lists the change, so it is not repeated here.
            done(mutate::delete_folder(app, caller, Path(id), mode).await)
        }
        "member_add" => done(routes::add_member(caller, app, of_world, Json(parse(input)?)).await),
        "member_remove" => {
            let MemberIdInput { user } = parse(input)?;
            done(routes::remove_member(caller, app, Path((world, user))).await)
        }
        "invite_create" => {
            answer(routes::create_invite(caller, app, of_world, Json(parse(input)?)).await)
        }
        "invite_revoke" => {
            let InviteIdInput { id } = parse(input)?;
            done(routes::revoke_invite(caller, app, Path((world, id))).await)
        }
        "capability_defaults_set" => {
            let defaults = Json(parse(input)?);
            done(routes::set_world_capability_defaults(caller, app, of_world, defaults).await)
        }
        "capability_requirements_set" => {
            let CapabilityRequirementsInput { requirements } = parse(input)?;
            let all = Json(requirements);
            done(routes::set_world_capability_requirements(caller, app, of_world, all).await)
        }
        "contracts_set" => {
            let ContractsInput { contracts } = parse(input)?;
            let all = Json(contracts);
            done(routes::set_world_contract_declarations(caller, app, of_world, all).await)
        }
        "schemas_set" => {
            let SchemasInput { schemas } = parse(input)?;
            let all = Json(schemas);
            done(routes::set_world_schema_declarations(caller, app, of_world, all).await)
        }
        "world_modules_set" => {
            let WorldModulesInput { modules } = parse(input)?;
            let all = Json(modules);
            done(module_routes::set_world_enabled_modules(caller, app, of_world, all).await)
        }
        _ => {
            tracing::error!(tool = name, "a listed tool has no function");
            Err(refusal("internal", None))
        }
    }
}

/// Refuses an item that is not in `world`.
async fn must_be_here(state: &AppState, world: Uuid, item: ItemRef) -> Result<(), Refusal> {
    match world_of_item(state, item).await {
        Ok(its) if its == world => Ok(()),
        Ok(_) => Err(of_the_route(AppError::NotFound)),
        Err(error) => Err(of_the_route(error)),
    }
}

/// The bytes of a file that came as base64. `instead` says how to send one that is too large for a tool.
fn decoded(base64: &str, instead: &str) -> Result<Bytes, Refusal> {
    // Four characters stand for three bytes.
    let too_large = base64.len() > FILE_BYTES.div_ceil(3) * 4;
    let bytes = match too_large {
        true => Vec::new(),
        false => STANDARD.decode(base64).map_err(|error| {
            let why = format!("`base64` is not base64: {error}.");
            refusal("invalid", Some(why))
        })?,
    };
    if too_large || bytes.len() > FILE_BYTES {
        let why = format!("A tool takes a file of at most {FILE_BYTES} bytes. {instead}");
        return Err(refusal("invalid", Some(why)));
    }
    Ok(bytes.into())
}

/// Stores a file that came whole, as an upload of one part.
async fn upload(
    app: State<AppState>,
    caller: Caller,
    world: Uuid,
    wanted: AssetUploadInput,
    bytes: Bytes,
) -> Result<Option<Value>, Refusal> {
    let begin = Json(CreateUploadRequest {
        name: wanted.name,
        content_type: wanted.content_type,
        byte_size: bytes.len() as u64,
        folder_id: wanted.folder_id,
        tags: wanted.tags,
        audio_containers: wanted.audio_containers,
    });
    let begun = uploads::create_session(app.clone(), caller.clone(), Path(world), begin).await;
    let (_, Json(begun)) = begun.map_err(of_the_route)?;
    let id = begun.upload_id;
    uploads::put_chunk(app.clone(), caller.clone(), Path((id, 0)), bytes)
        .await
        .map_err(of_the_route)?;
    answer(uploads::complete_session(app, caller, Path(id)).await)
}

/// The end of a tool whose route answers nothing that the call's answer does not hold.
fn done<T>(done: Result<T, AppError>) -> Result<Option<Value>, Refusal> {
    done.map(|_| None).map_err(of_the_route)
}

/// What a route answered, as the answer of a tool.
fn answer<T: Serialize>(done: Result<Json<T>, AppError>) -> Result<Option<Value>, Refusal> {
    let Json(value) = done.map_err(of_the_route)?;
    written(&value)
}

/// `value` as JSON.
fn written<T: Serialize>(value: &T) -> Result<Option<Value>, Refusal> {
    serde_json::to_value(value).map(Some).map_err(|error| {
        tracing::error!(%error, "the answer of a tool could not be written");
        refusal("internal", None)
    })
}

/// The file a route sends, or a refusal that names `address` when it is too large for a tool.
async fn file_content(
    state: &AppState,
    file: Result<Response, AppError>,
    address: &str,
) -> Result<Option<Value>, Refusal> {
    let (head, body) = file.map_err(of_the_route)?.into_parts();
    let header = |name| head.headers.get(name).and_then(|v| v.to_str().ok());
    let length = header(CONTENT_LENGTH).and_then(|v| v.parse::<usize>().ok());
    if let Some(length) = length.filter(|length| *length > FILE_BYTES) {
        let base = state.config.base_path();
        let why = format!(
            "The file has {length} bytes, and a tool returns at most {FILE_BYTES}. Get it with a plain \
             GET request to {base}{address}, with the key in the Authorization header."
        );
        return Err(refusal("invalid", Some(why)));
    }
    let content_type = header(CONTENT_TYPE).unwrap_or_default().to_string();
    let bytes = to_bytes(body, FILE_BYTES).await.map_err(|error| {
        tracing::warn!(%error, "a file could not be read for a tool");
        refusal("internal", None)
    })?;
    written(&FileContent {
        content_type,
        base64: STANDARD.encode(bytes),
    })
}

/// The refusal for an error of a route.
fn of_the_route(error: AppError) -> Refusal {
    let (reason, detail) = match error {
        AppError::Unauthorized | AppError::Forbidden => ("forbidden", None),
        AppError::NotFound => ("not_found", Some("The world has no such thing.".into())),
        AppError::Conflict(why) => ("conflict", Some(why)),
        AppError::BadRequest(why)
        | AppError::Unprocessable(why)
        | AppError::PayloadTooLarge(why)
        | AppError::UnprocessableField { message: why, .. } => ("invalid", Some(why)),
        AppError::TooManyRequests(why) => ("rate_limited", Some(why)),
        AppError::Unavailable { retry_after_secs } => {
            let why = format!("The server is busy. Try again in {retry_after_secs} s.");
            ("unavailable", Some(why))
        }
        AppError::Internal => ("internal", None),
    };
    refusal(reason, detail)
}
