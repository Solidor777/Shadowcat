//! GM-only asset mutation routes beyond upload/replace/delete: downloading
//! the retained original and re-running the conversion from it.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::response::Response;
use axum::Json;
use serde::{Deserialize, Deserializer};
use ts_rs::TS;
use uuid::Uuid;

use crate::agent::auth::Caller;
use crate::auth::session::AuthUser;
use crate::commands::call::{change_id, dry_run, note_follow_on};
use crate::data::asset::process::original_path;
use crate::data::asset::{process_staged_blocking, Asset};
use crate::data::command::{Command, Operation, WriteOrigin};
use crate::data::engine::ASSET_FOLDER_DOC_TYPE;
use crate::data::permission::filter_for_caller;
use crate::data::repository::Repository;
use crate::http::error::AppError;
use crate::http::routes::{require_gm, write_ops};
use crate::http::AppState;
use crate::ws::protocol::{AssetOp, ServerMsg};
use crate::ws::room::AssetDelete;

use super::file_response::{not_modified, serve_file, FileResponse, MissingFile, Validator};
use super::range::{Disposition, Route};
use super::uploads::{validate_folder, validate_tags};
use super::{commit_replacement, delete_as_one_change, detect_audio_type};

/// Tri-state deserializer: a missing key is `None` (leave unchanged), an
/// explicit `null` is `Some(None)` (set to root), a value is `Some(Some(v))`.
pub(crate) fn double_option<'de, D>(de: D) -> Result<Option<Option<Uuid>>, D::Error>
where
    D: Deserializer<'de>,
{
    Option::<Uuid>::deserialize(de).map(Some)
}

/// Load `id` and require the caller to be GM of its world (404 for an
/// unknown id, 403 for a non-GM).
async fn gm_asset(state: &AppState, user: &AuthUser, id: Uuid) -> Result<Asset, AppError> {
    let asset = state.repo.get_asset(id).await?.ok_or(AppError::NotFound)?;
    require_gm(state, user, asset.world_id).await?;
    Ok(asset)
}

/// `GET /api/assets/{uuid}/original` — GM-gated download of the retained
/// original bytes (`<uuid>.orig`), served under the arrived content type as
/// an attachment named after the upload. 404 when the original was not
/// retained (pass-through upload, or `retain_originals = false`). The response streams from the
/// file with `Range`, `If-Range` and `If-None-Match` support and a validator of
/// `"{id}-{version}-orig"`; an explicit download is never compressed and never capped, so a
/// resume `bytes=N-` runs to the end of the file.
///
/// # Examples
///
/// ```no_run
/// # #[tokio::main] async fn main() {
/// use shadowcat::agent::auth::Caller;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::config::Config;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::AppState;
/// use std::sync::{atomic::AtomicBool, Arc};
/// use uuid::Uuid;
///
/// let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let state = AppState {
///     repo,
///     config: Arc::new(Config::default()),
///     setup_token: None,
///     initialized: Arc::new(AtomicBool::new(true)),
///     ws: shadowcat::ws::WsState::new(),
///     upload_rate: Arc::new(shadowcat::http::assets::UploadRateLimiter::new()),
///     uploads: Arc::new(shadowcat::http::assets::uploads::UploadSessions::new()),
///     auth_throttle: Arc::new(shadowcat::http::throttle::AuthThrottle::new()),
///     write_barrier: Arc::new(tokio::sync::RwLock::new(())),
///     preview_fetch_locks: Arc::new(dashmap::DashMap::new()),
///     file_permits: Arc::new(shadowcat::http::assets::permits::StreamedFilePermits::production()),
///     tls: shadowcat::tls::TlsRuntime::disabled(),
///     portmap: shadowcat::portmap::PortMapRuntime::disabled(),
///     trash: std::sync::Arc::new(shadowcat::trash::Trash::new(std::env::temp_dir(), shadowcat::trash::TrashRetention::Disabled)),
/// };
/// let user = AuthUser { id: Uuid::new_v4(), username: "gm-example".into(), role: ServerRole::User };
/// let caller = Caller { user, agent: None };
/// let _ = shadowcat::http::assets::mutate::original(
///     axum::extract::State(state),
///     caller,
///     axum::extract::Path(Uuid::new_v4()),
///     axum::http::Method::GET,
///     axum::http::HeaderMap::new(),
/// )
/// .await;
/// # }
/// ```
pub async fn original(
    State(state): State<AppState>,
    Caller { user, .. }: Caller,
    Path(id): Path<Uuid>,
    method: Method,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let asset = gm_asset(&state, &user, id).await?;
    if !asset.meta.original_retained {
        return Err(AppError::NotFound);
    }
    // The validator is derived from the record, so a matching `If-None-Match` is answered before
    // the file is touched. The `-orig` suffix keeps it distinct from the canonical's validator:
    // the two representations of one version differ.
    let etag = format!("\"{id}-{}-orig\"", asset.version);
    if let Some(not_modified) = not_modified(&headers, &etag) {
        return Ok(not_modified);
    }
    let canonical = state.config.assets_path().join(&asset.storage_key);
    let path = original_path(&canonical);
    serve_file(
        FileResponse {
            id,
            path: &path,
            content_type: asset.meta.original_content_type,
            content_disposition: attachment_disposition(&asset.original_name),
            disposition: Disposition::Attachment,
            route: Route::Original,
            etag: Validator::Version(etag),
            missing: MissingFile::Internal,
        },
        &headers,
        &method,
        &state.file_permits,
        user.id,
    )
    .await
}

/// `Content-Disposition: attachment; filename="<name>"`. The display name is
/// quoted; a quote, backslash or line break inside it would break the header
/// grammar (or inject a second header), so those are stripped, not escaped.
/// Shared with `assets::serve`'s non-inline branch — the ONE function either reads for this
/// header, never a bare `"attachment"` restated at the second call site.
pub(super) fn attachment_disposition(original_name: &str) -> String {
    let filename: String = original_name
        .chars()
        .filter(|c| !matches!(c, '"' | '\\' | '\r' | '\n'))
        .collect();
    format!("attachment; filename=\"{filename}\"")
}

/// `POST /api/assets/{uuid}/reconvert` — GM-gated: re-runs the conversion
/// pipeline on a copy of the retained original (404 when not retained) and
/// commits the result exactly like a replace (row-first, sibling swap under
/// the barrier, derived-tag refresh, `Replaced` broadcast). Whether the
/// original survives follows the CURRENT `retain_originals` setting. Audio has
/// no retained original: its stored file is the source and is always accepted.
///
/// # Examples
///
/// ```no_run
/// # #[tokio::main] async fn main() {
/// use shadowcat::agent::auth::Caller;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::config::Config;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::AppState;
/// use std::sync::{atomic::AtomicBool, Arc};
/// use uuid::Uuid;
///
/// let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let state = AppState {
///     repo,
///     config: Arc::new(Config::default()),
///     setup_token: None,
///     initialized: Arc::new(AtomicBool::new(true)),
///     ws: shadowcat::ws::WsState::new(),
///     upload_rate: Arc::new(shadowcat::http::assets::UploadRateLimiter::new()),
///     uploads: Arc::new(shadowcat::http::assets::uploads::UploadSessions::new()),
///     auth_throttle: Arc::new(shadowcat::http::throttle::AuthThrottle::new()),
///     write_barrier: Arc::new(tokio::sync::RwLock::new(())),
///     preview_fetch_locks: Arc::new(dashmap::DashMap::new()),
///     file_permits: Arc::new(shadowcat::http::assets::permits::StreamedFilePermits::production()),
///     tls: shadowcat::tls::TlsRuntime::disabled(),
///     portmap: shadowcat::portmap::PortMapRuntime::disabled(),
///     trash: std::sync::Arc::new(shadowcat::trash::Trash::new(std::env::temp_dir(), shadowcat::trash::TrashRetention::Disabled)),
/// };
/// let user = AuthUser { id: Uuid::new_v4(), username: "gm-example".into(), role: ServerRole::User };
/// let caller = Caller { user, agent: None };
/// let _ = shadowcat::http::assets::mutate::reconvert(
///     axum::extract::State(state),
///     caller,
///     axum::extract::Path(Uuid::new_v4()),
/// )
/// .await;
/// # }
/// ```
pub async fn reconvert(
    State(state): State<AppState>,
    Caller { user, .. }: Caller,
    Path(id): Path<Uuid>,
) -> Result<Json<Asset>, AppError> {
    let existing = gm_asset(&state, &user, id).await?;
    let final_path = state.config.assets_path().join(&existing.storage_key);
    let tmp_path = final_path.with_file_name(format!("{id}.{}.tmp", Uuid::new_v4()));

    // The bytes win over the stored label here exactly as they do at upload
    // (`label_content_type`): sniff the CANONICAL head FIRST, so a mislabeled audio asset
    // (an `application/octet-stream` WAV stored before the upload sniff existed, a
    // wrong-labeled .m4a) routes through the audio re-transcode arm regardless of the stored
    // label. Audio's canonical is NEVER converted, so the canonical IS the source bytes and
    // the audio arm needs no `original_retained` precondition — placing the probe behind
    // that check left exactly its stated case (an unprocessed, un-retained, mislabeled
    // audio) unreachable.
    let head = read_head(&final_path).await?;
    let audio_sniff = detect_audio_type(&head);

    if existing.content_type.starts_with("audio/") || audio_sniff.is_some() {
        // Audio's `original_retained` precondition holds by construction: the canonical is
        // NEVER converted (only sibling derivatives are emitted), so the "original" a retry
        // re-processes is the canonical file itself. A file that cannot be decoded is refused and
        // the stored asset stays as it is. The sniffed type
        // reclassifies a mislabeled canonical; a correctly labeled one sniffs identically.
        let copied = tokio::fs::copy(&final_path, &tmp_path).await;
        if let Err(e) = copied {
            tracing::error!(?e, %id, "audio canonical missing for existing record");
            return Err(AppError::Internal);
        }
        let containers = crate::data::asset::process::audio::effective_reencode_selection(
            crate::data::asset::process::audio::has_sibling(
                &final_path,
                crate::data::asset::process::audio::OPUS_SUFFIX,
            ),
            crate::data::asset::process::audio::has_sibling(
                &final_path,
                crate::data::asset::process::audio::WEBM_SUFFIX,
            ),
        );
        let processed = process_staged_blocking(
            tmp_path.clone(),
            audio_sniff
                .map(str::to_string)
                .unwrap_or_else(|| existing.content_type.clone()),
            existing.meta.original_byte_size,
            state.config.retain_originals,
            containers,
            state.config.image_max_bytes,
            &state.trash,
        )
        .await?;
        let asset =
            commit_replacement(&state, &existing, &tmp_path, &final_path, processed).await?;
        return Ok(Json(asset));
    }

    if !existing.meta.original_retained {
        return Err(AppError::NotFound);
    }
    let copied = tokio::fs::copy(original_path(&final_path), &tmp_path).await;
    if let Err(e) = copied {
        tracing::error!(?e, %id, "retained original missing for existing record");
        return Err(AppError::Internal);
    }
    let processed = process_staged_blocking(
        tmp_path.clone(),
        existing.meta.original_content_type.clone(),
        existing.meta.original_byte_size,
        state.config.retain_originals,
        Default::default(),
        state.config.image_max_bytes,
        &state.trash,
    )
    .await?;
    let asset = commit_replacement(&state, &existing, &tmp_path, &final_path, processed).await?;
    Ok(Json(asset))
}

/// Read the leading bytes of `path` for the magic-byte sniffs (`detect_audio_type`/
/// `detect_image_type`): up to 16 bytes, fewer near EOF. A missing/unreadable file is
/// `AppError::Internal`, the same failure the reprocess copy that follows would report.
async fn read_head(path: &std::path::Path) -> Result<Vec<u8>, AppError> {
    use tokio::io::AsyncReadExt;
    let mut head = vec![0u8; 16];
    let mut f = tokio::fs::File::open(path)
        .await
        .map_err(|_| AppError::Internal)?;
    let mut read = 0usize;
    while read < head.len() {
        match f.read(&mut head[read..]).await {
            Ok(0) => break,
            Ok(n) => read += n,
            Err(_) => return Err(AppError::Internal),
        }
    }
    head.truncate(read);
    Ok(head)
}

/// `PATCH /api/assets/{uuid}` body. Every field optional; an absent field is
/// left unchanged. `folder_id: null` moves the asset to the world root.
///
/// # Examples
///
/// ```
/// use shadowcat::http::assets::mutate::PatchAssetRequest;
///
/// let body: PatchAssetRequest = serde_json::from_str(r#"{"name":"New Name"}"#).unwrap();
/// assert_eq!(body.name.as_deref(), Some("New Name"));
/// assert_eq!(body.folder_id, None); // absent field stays unchanged
/// ```
#[derive(Debug, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct PatchAssetRequest {
    /// New display name.
    #[serde(default)]
    #[ts(optional)]
    pub name: Option<String>,
    /// New folder (`null` = root); absent = unchanged.
    #[serde(default, deserialize_with = "double_option")]
    #[ts(optional, type = "string | null")]
    pub folder_id: Option<Option<Uuid>>,
    /// Replacement explicit tag set.
    #[serde(default)]
    #[ts(optional)]
    pub tags: Option<Vec<String>>,
}

/// `PATCH /api/assets/{uuid}` — GM-gated rename / move / retag in one
/// transaction; derived tags are recomputed and a `Moved` notice (version
/// unchanged) is broadcast so open listings refresh.
///
/// # Examples
///
/// ```no_run
/// # #[tokio::main] async fn main() {
/// use shadowcat::agent::auth::Caller;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::config::Config;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::assets::mutate::PatchAssetRequest;
/// use shadowcat::http::AppState;
/// use std::sync::{atomic::AtomicBool, Arc};
/// use uuid::Uuid;
///
/// let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let state = AppState {
///     repo,
///     config: Arc::new(Config::default()),
///     setup_token: None,
///     initialized: Arc::new(AtomicBool::new(true)),
///     ws: shadowcat::ws::WsState::new(),
///     upload_rate: Arc::new(shadowcat::http::assets::UploadRateLimiter::new()),
///     uploads: Arc::new(shadowcat::http::assets::uploads::UploadSessions::new()),
///     auth_throttle: Arc::new(shadowcat::http::throttle::AuthThrottle::new()),
///     write_barrier: Arc::new(tokio::sync::RwLock::new(())),
///     preview_fetch_locks: Arc::new(dashmap::DashMap::new()),
///     file_permits: Arc::new(shadowcat::http::assets::permits::StreamedFilePermits::production()),
///     tls: shadowcat::tls::TlsRuntime::disabled(),
///     portmap: shadowcat::portmap::PortMapRuntime::disabled(),
///     trash: std::sync::Arc::new(shadowcat::trash::Trash::new(std::env::temp_dir(), shadowcat::trash::TrashRetention::Disabled)),
/// };
/// let user = AuthUser { id: Uuid::new_v4(), username: "gm-example".into(), role: ServerRole::User };
/// let caller = Caller { user, agent: None };
/// let body = axum::Json(PatchAssetRequest {
///     name: Some("New Name".into()),
///     folder_id: None,
///     tags: None,
/// });
/// let _ = shadowcat::http::assets::mutate::patch(
///     axum::extract::State(state),
///     caller,
///     axum::extract::Path(Uuid::new_v4()),
///     body,
/// )
/// .await;
/// # }
/// ```
pub async fn patch(
    State(state): State<AppState>,
    Caller { user, .. }: Caller,
    Path(id): Path<Uuid>,
    Json(body): Json<PatchAssetRequest>,
) -> Result<Json<Asset>, AppError> {
    let existing = gm_asset(&state, &user, id).await?;
    let name = match body.name.as_deref().map(str::trim) {
        None => None,
        Some("") => return Err(AppError::Unprocessable("name must not be empty".into())),
        Some(n) if n.chars().count() > 255 => {
            return Err(AppError::Unprocessable(
                "name must be at most 255 chars".into(),
            ));
        }
        Some(n) => Some(n.to_string()),
    };
    let folder = match body.folder_id {
        None => None,
        Some(f) => Some(validate_folder(&state, existing.world_id, f).await?),
    };
    let tags = body.tags.map(validate_tags).transpose()?;
    if let Some(t) = &tags {
        validate_sheet_pairing(&state, existing.world_id, &existing.original_name, t).await?;
    }
    let updated = state
        .repo
        .update_asset_placement(id, name.as_deref(), folder, tags.as_deref())
        .await?
        .ok_or(AppError::NotFound)?;
    if let Some(room) = state.ws.rooms.get(updated.world_id) {
        room.broadcast_aux(ServerMsg::AssetChanged {
            uuid: id,
            op: AssetOp::Moved,
            version: updated.version,
        });
    }
    Ok(Json(updated))
}

/// Prefix every `vfx:sheet=<uuid>` explicit tag carries; the suffix names the paired
/// PixiJS-spritesheet-format sidecar JSON asset.
const VFX_SHEET_TAG_PREFIX: &str = "vfx:sheet=";

/// Validates at most one `vfx:sheet=<uuid>` tag is present in `tags`, and — when one is —
/// that the named asset exists in `world`, is `application/json`, and its parsed `meta.image`
/// names `image_original_name` exactly (the TexturePacker/PixiJS spritesheet-tool
/// convention: the sidecar's `meta.image` is the paired atlas image's FILENAME, never an
/// internal id, so an unmodified third-party export pairs correctly). A second
/// `vfx:sheet=` tag, an unresolvable/wrong-type/wrong-world sidecar id, or a
/// `meta.image` mismatch all refuse with the same `Unprocessable` — pairing is a GM
/// authoring action, not a secrecy boundary, so the reason is safe to state precisely.
async fn validate_sheet_pairing(
    state: &AppState,
    world: Uuid,
    image_original_name: &str,
    tags: &[String],
) -> Result<(), AppError> {
    let sheet_tags: Vec<&str> = tags
        .iter()
        .filter_map(|t| t.strip_prefix(VFX_SHEET_TAG_PREFIX))
        .collect();
    if sheet_tags.is_empty() {
        return Ok(());
    }
    if sheet_tags.len() > 1 {
        return Err(AppError::Unprocessable(
            "at most one vfx:sheet= tag is allowed".into(),
        ));
    }
    let json_id = Uuid::parse_str(sheet_tags[0])
        .map_err(|_| AppError::Unprocessable("vfx:sheet= must name a valid asset id".into()))?;
    let json_asset = state
        .repo
        .get_asset(json_id)
        .await?
        .filter(|a| a.world_id == world && a.content_type == "application/json")
        .ok_or_else(|| {
            AppError::Unprocessable("vfx:sheet= names no JSON asset in this world".into())
        })?;
    let canonical = state.config.assets_path().join(&json_asset.storage_key);
    let bytes = tokio::fs::read(&canonical).await.map_err(|_| {
        AppError::Unprocessable("vfx:sheet='s JSON sidecar could not be read".into())
    })?;
    let parsed: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| {
        AppError::Unprocessable("vfx:sheet='s JSON sidecar is not valid JSON".into())
    })?;
    let named_image = parsed
        .get("meta")
        .and_then(|m| m.get("image"))
        .and_then(|i| i.as_str());
    if named_image != Some(image_original_name) {
        return Err(AppError::Unprocessable(
            "vfx:sheet='s sidecar meta.image does not name this image".into(),
        ));
    }
    Ok(())
}

/// `POST /api/worlds/{world}/assets/bulk` body.
///
/// # Examples
///
/// ```
/// use shadowcat::http::assets::mutate::BulkAssetRequest;
///
/// let body: BulkAssetRequest = serde_json::from_str(
///     r#"{"ids":["3fa85f64-5717-4562-b3fc-2c963f66afa6"],"add_tags":["npc"]}"#,
/// )
/// .unwrap();
/// assert_eq!(body.add_tags, vec!["npc".to_string()]);
/// assert!(body.remove_tags.is_empty()); // omitted key defaults to empty
/// ```
#[derive(Debug, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct BulkAssetRequest {
    /// The assets to edit; every one must belong to the world.
    pub ids: Vec<Uuid>,
    /// Move them all here (`null` = root); absent = leave folders alone.
    #[serde(default, deserialize_with = "double_option")]
    #[ts(optional, type = "string | null")]
    pub folder_id: Option<Option<Uuid>>,
    /// Explicit tags to add to every asset.
    #[serde(default)]
    pub add_tags: Vec<String>,
    /// Explicit tags to remove from every asset.
    #[serde(default)]
    pub remove_tags: Vec<String>,
}

/// `POST /api/worlds/{world}/assets/bulk` — GM-gated multi-select move /
/// tag edit in one transaction (404 if any id is not this world's asset;
/// nothing is applied then). One `Moved` notice per asset.
///
/// # Examples
///
/// ```no_run
/// # #[tokio::main] async fn main() {
/// use shadowcat::agent::auth::Caller;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::config::Config;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::assets::mutate::BulkAssetRequest;
/// use shadowcat::http::AppState;
/// use std::sync::{atomic::AtomicBool, Arc};
/// use uuid::Uuid;
///
/// let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let state = AppState {
///     repo,
///     config: Arc::new(Config::default()),
///     setup_token: None,
///     initialized: Arc::new(AtomicBool::new(true)),
///     ws: shadowcat::ws::WsState::new(),
///     upload_rate: Arc::new(shadowcat::http::assets::UploadRateLimiter::new()),
///     uploads: Arc::new(shadowcat::http::assets::uploads::UploadSessions::new()),
///     auth_throttle: Arc::new(shadowcat::http::throttle::AuthThrottle::new()),
///     write_barrier: Arc::new(tokio::sync::RwLock::new(())),
///     preview_fetch_locks: Arc::new(dashmap::DashMap::new()),
///     file_permits: Arc::new(shadowcat::http::assets::permits::StreamedFilePermits::production()),
///     tls: shadowcat::tls::TlsRuntime::disabled(),
///     portmap: shadowcat::portmap::PortMapRuntime::disabled(),
///     trash: std::sync::Arc::new(shadowcat::trash::Trash::new(std::env::temp_dir(), shadowcat::trash::TrashRetention::Disabled)),
/// };
/// let user = AuthUser { id: Uuid::new_v4(), username: "gm-example".into(), role: ServerRole::User };
/// let caller = Caller { user, agent: None };
/// let body = axum::Json(BulkAssetRequest {
///     ids: vec![Uuid::new_v4()],
///     folder_id: None,
///     add_tags: vec!["npc".into()],
///     remove_tags: vec![],
/// });
/// let _ = shadowcat::http::assets::mutate::bulk(
///     axum::extract::State(state),
///     caller,
///     axum::extract::Path(Uuid::new_v4()),
///     body,
/// )
/// .await;
/// # }
/// ```
pub async fn bulk(
    State(state): State<AppState>,
    Caller { user, .. }: Caller,
    Path(world): Path<Uuid>,
    Json(body): Json<BulkAssetRequest>,
) -> Result<Json<Vec<Asset>>, AppError> {
    require_gm(&state, &user, world).await?;
    if body.ids.is_empty() {
        return Err(AppError::Unprocessable("ids must not be empty".into()));
    }
    let folder = match body.folder_id {
        None => None,
        Some(f) => Some(validate_folder(&state, world, f).await?),
    };
    let add = validate_tags(body.add_tags)?;
    let remove = validate_tags(body.remove_tags)?;
    let updated = state
        .repo
        .bulk_update_assets(world, &body.ids, folder, &add, &remove)
        .await?;
    if let Some(room) = state.ws.rooms.get(world) {
        for a in &updated {
            room.broadcast_aux(ServerMsg::AssetChanged {
                uuid: a.id,
                op: AssetOp::Moved,
                version: a.version,
            });
        }
    }
    Ok(Json(updated))
}

/// `POST /api/worlds/{world}/assets/delete` body.
///
/// # Examples
///
/// ```
/// use shadowcat::http::assets::mutate::DeleteAssetsRequest;
///
/// let body: DeleteAssetsRequest =
///     serde_json::from_str(r#"{"ids":["3fa85f64-5717-4562-b3fc-2c963f66afa6"]}"#).unwrap();
/// assert!(body.change.is_none());
/// ```
#[derive(Debug, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct DeleteAssetsRequest {
    /// The assets to delete; every one must belong to the world.
    pub ids: Vec<Uuid>,
    /// The id the person's tab gave the change; with it the delete can be undone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub change: Option<Uuid>,
}

/// `POST /api/worlds/{world}/assets/delete` — GM-gated delete of several assets as one change
/// (404 if any id is no asset of this world; nothing is deleted then). The files go to the server
/// trash.
///
/// # Examples
///
/// ```no_run
/// # async fn demo(state: shadowcat::http::AppState, caller: shadowcat::agent::auth::Caller) {
/// use shadowcat::http::assets::mutate::{delete_many, DeleteAssetsRequest};
///
/// let body = axum::Json(DeleteAssetsRequest { ids: vec![uuid::Uuid::new_v4()], change: None });
/// let _ = delete_many(
///     axum::extract::State(state),
///     caller,
///     axum::extract::Path(uuid::Uuid::new_v4()),
///     body,
/// )
/// .await;
/// # }
/// ```
pub async fn delete_many(
    State(state): State<AppState>,
    Caller { user, .. }: Caller,
    Path(world): Path<Uuid>,
    Json(body): Json<DeleteAssetsRequest>,
) -> Result<StatusCode, AppError> {
    let ctx = require_gm(&state, &user, world).await?;
    if body.ids.is_empty() {
        return Err(AppError::Unprocessable("ids must not be empty".into()));
    }
    // The write skips an asset that is gone, which a folder delete and an undo rely on.
    for id in &body.ids {
        state.repo.get_asset(*id).await?.ok_or(AppError::NotFound)?;
    }
    let delete = AssetDelete {
        assets: body.ids,
        folder: None,
        change: change_id(body.change),
    };
    delete_as_one_change(&state, &ctx, world, delete).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `?assets=` on `DELETE /api/asset-folders/{id}`.
///
/// # Examples
///
/// ```
/// use shadowcat::http::assets::mutate::FolderDeleteQuery;
///
/// let q = FolderDeleteQuery { assets: Some("delete".into()), change: None };
/// assert_eq!(q.assets.as_deref(), Some("delete"));
/// ```
#[derive(Debug, Deserialize)]
pub struct FolderDeleteQuery {
    /// `reparent` (default): contained assets move to the folder's parent;
    /// `delete`: every asset in the subtree is deleted with the folder.
    pub assets: Option<String>,
    /// The id the person's tab gave the change; with it the delete can be undone.
    pub change: Option<Uuid>,
}

/// `DELETE /api/asset-folders/{id}[?assets=reparent|delete][&change=]` — GM-gated
/// folder delete, as one change. The sub-folders go with the folder. The assets move to its
/// parent (`delete_document_tx`), or with `assets=delete` are deleted by the same write, their
/// files going to the server trash.
///
/// # Examples
///
/// ```no_run
/// # #[tokio::main] async fn main() {
/// use shadowcat::agent::auth::Caller;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::config::Config;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::assets::mutate::FolderDeleteQuery;
/// use shadowcat::http::AppState;
/// use std::sync::{atomic::AtomicBool, Arc};
/// use uuid::Uuid;
///
/// let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let state = AppState {
///     repo,
///     config: Arc::new(Config::default()),
///     setup_token: None,
///     initialized: Arc::new(AtomicBool::new(true)),
///     ws: shadowcat::ws::WsState::new(),
///     upload_rate: Arc::new(shadowcat::http::assets::UploadRateLimiter::new()),
///     uploads: Arc::new(shadowcat::http::assets::uploads::UploadSessions::new()),
///     auth_throttle: Arc::new(shadowcat::http::throttle::AuthThrottle::new()),
///     write_barrier: Arc::new(tokio::sync::RwLock::new(())),
///     preview_fetch_locks: Arc::new(dashmap::DashMap::new()),
///     file_permits: Arc::new(shadowcat::http::assets::permits::StreamedFilePermits::production()),
///     tls: shadowcat::tls::TlsRuntime::disabled(),
///     portmap: shadowcat::portmap::PortMapRuntime::disabled(),
///     trash: std::sync::Arc::new(shadowcat::trash::Trash::new(std::env::temp_dir(), shadowcat::trash::TrashRetention::Disabled)),
/// };
/// let user = AuthUser { id: Uuid::new_v4(), username: "gm-example".into(), role: ServerRole::User };
/// let caller = Caller { user, agent: None };
/// let _ = shadowcat::http::assets::mutate::delete_folder(
///     axum::extract::State(state),
///     caller,
///     axum::extract::Path(Uuid::new_v4()),
///     axum::extract::Query(FolderDeleteQuery {
///         assets: Some("reparent".into()),
///         change: None,
///     }),
/// )
/// .await;
/// # }
/// ```
pub async fn delete_folder(
    State(state): State<AppState>,
    Caller { user, .. }: Caller,
    Path(id): Path<Uuid>,
    Query(q): Query<FolderDeleteQuery>,
) -> Result<Json<Command>, AppError> {
    let purge = match q.assets.as_deref() {
        None | Some("reparent") => false,
        Some("delete") => true,
        Some(other) => {
            return Err(AppError::BadRequest(format!(
                "unknown assets mode '{other}'"
            )));
        }
    };
    let doc = state
        .repo
        .get_document(id)
        .await?
        .filter(|d| d.doc_type == ASSET_FOLDER_DOC_TYPE)
        .ok_or(AppError::NotFound)?;
    let world = crate::data::document::world_of(&doc).ok_or(AppError::NotFound)?;
    // by-id route: a non-GM is 404, not 403 (existence hiding, as the
    // document routes do).
    let ctx = require_gm(&state, &user, world)
        .await
        .map_err(|_| AppError::NotFound)?;
    let ops = vec![Operation::Delete { doc }];
    let repo = state.repo.as_ref();
    let cmd = if purge {
        if dry_run() {
            let assets = repo.assets_in_folder_subtree_of(id).await?;
            note_follow_on(&format!("delete {} files", assets.len()));
        }
        let delete = AssetDelete {
            assets: Vec::new(),
            folder: Some(id),
            change: change_id(q.change),
        };
        delete_as_one_change(&state, &ctx, world, delete).await?
    } else if let Some(change) = change_id(q.change) {
        let room = state
            .ws
            .rooms
            .get_or_create(repo, world)
            .await?
            .ok_or(AppError::NotFound)?;
        let ts = crate::auth::setup::now_millis();
        room.publish_intent(repo, &ctx, change, ops, ts, WriteOrigin::Client)
            .await?
    } else {
        return write_ops(&state, &user, world, ops).await;
    };
    let room = state.ws.rooms.get(world).ok_or(AppError::NotFound)?;
    Ok(Json(
        filter_for_caller(repo, &room, &ctx, &cmd, None).await?,
    ))
}

#[cfg(test)]
mod tests;
