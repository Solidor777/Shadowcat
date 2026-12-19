//! This module serves `POST /api/worlds/{id}/export` and `POST /api/worlds/import`, the per-world
//! bundle export and import.
//!
//! The bundle format itself (`manifest.json` + `rows/<table>.jsonl` + `assets/<asset_id>`, with
//! `manifest.json` always the tar's first entry) is `crate::world_bundle`'s concern; this module is
//! the HTTP boundary around it.
//!
//! BOTH routes are server-admin-only (`AdminUser`). Export is not GM-gated, because
//! `export_world_rows` (`data::sqlite`) selects every `documents` row for the world verbatim with
//! no `gm_role`-based redaction — a world's own GM could otherwise export and read whisper content
//! (`Audience::Whisper` sets `permissions.gm_role: Some(DocRole::None)` specifically so the GM does
//! not get unconditional access) that the live API denies them, and `world_events.command_json`
//! carries the same unfiltered content. Import is server-admin-only for a second, independent
//! reason: a bulk multi-table insert that skips the capability and optimistic-concurrency gates of
//! the live write paths is a materially more privileged operation than ordinary world CREATION
//! (`POST /api/worlds`, open to any authenticated user) or GM-level world management.
//!
//! Export and import are a full-fidelity data-migration primitive, the same category as
//! `backup`/`restore` (admin-only and unredacted) — not a live-view read surface, so redacting
//! content at export time would make bundles lossy instead.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use axum::body::Body;
use axum::extract::{Multipart, Path, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::Json;
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::auth::session::AdminUser;
use crate::data::world_bundle::ImportSummary;
use crate::http::error::AppError;
use crate::http::AppState;
use crate::world_bundle::{discard_import_staging, read_bundle, write_bundle, WorldBundleError};

/// Bounds the export channel's in-flight chunk count — memory usage during
/// export is this times `write_bundle`'s internal write-call size (a few
/// tens of KB per `std::io::copy` buffer), never the total tar size. A full
/// channel makes `ChannelWriter::write` (running on the blocking thread)
/// wait for the HTTP body to drain a prior chunk before producing the next,
/// so `write_bundle` cannot outrun the response.
const EXPORT_CHANNEL_CAPACITY: usize = 8;

/// A `std::io::Write` adapter that forwards each write call as one chunk
/// over a bounded channel, letting `write_bundle` (run inside
/// `spawn_blocking`) feed an HTTP response body incrementally instead of
/// materializing the whole tar in memory first.
struct ChannelWriter {
    /// One chunk per `write` call.
    tx: tokio::sync::mpsc::Sender<Result<Vec<u8>, std::io::Error>>,
}

impl std::io::Write for ChannelWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.tx.blocking_send(Ok(buf.to_vec())).map_err(|_| {
            std::io::Error::new(std::io::ErrorKind::BrokenPipe, "export receiver dropped")
        })?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// `POST /api/worlds/{id}/export` — server-admin-only (see this module's own
/// doc for why this is not GM-gated: `export_world_rows` has no
/// `gm_role`-based redaction). Holds `state.write_barrier`'s read side across
/// the whole chunk-production phase — from the row read through
/// `write_bundle`'s `spawn_blocking` task producing every tar chunk — so a
/// concurrent `POST /api/admin/backup` snapshot can't interleave with this
/// export's row read + asset file reads; the permit is released once every
/// chunk has been queued to the channel, not once the client has finished
/// receiving them (no further filesystem/DB read happens after that point,
/// so releasing there is exact, not loose). Same accepted trade-off
/// `assets::upload`/`assets::replace` already document for their own
/// `DefaultBodyLimit`-disabled routes: a slow producer can hold the permit a
/// long time. Also takes one `http::assets::permits::StreamedFilePermits` permit (a bounded wait,
/// then 503 with `Retry-After`) before any header is written and releases it with the barrier,
/// since the producing task reads asset files. The download has no length and no `Range`: a cut
/// export restarts from zero. Streams the world's `.tar` bundle as the response body:
/// `write_bundle` runs on a blocking thread and writes into a
/// `ChannelWriter`, whose bounded channel this function turns directly into
/// the response body stream — bytes reach the client as `write_bundle`
/// produces them, and memory usage stays bounded by
/// `EXPORT_CHANNEL_CAPACITY` regardless of the world's total asset size.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::{Path, State};
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::{AdminUser, AuthUser};
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::world_bundle::export_world;
/// use shadowcat::http::AppState;
///
/// // The response is built before any asset byte is read: `write_bundle` runs on a
/// // detached blocking task that feeds the body stream, so the status is observable here.
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let admin_id = repo.create_user("admin", None, ServerRole::Admin, 0).await.unwrap();
/// let world = repo.create_world_owned("test", admin_id, 0).await.unwrap();
/// let state = AppState {
///     repo,
///     config: std::sync::Arc::new(shadowcat::config::Config::default()),
///     setup_token: None,
///     initialized: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true)),
///     ws: shadowcat::ws::WsState::new(),
///     upload_rate: std::sync::Arc::new(shadowcat::http::assets::UploadRateLimiter::new()),
///     uploads: std::sync::Arc::new(shadowcat::http::assets::uploads::UploadSessions::new()),
///     auth_throttle: std::sync::Arc::new(shadowcat::http::throttle::AuthThrottle::new()),
///     write_barrier: std::sync::Arc::new(tokio::sync::RwLock::new(())),
///     preview_fetch_locks: std::sync::Arc::new(dashmap::DashMap::new()),
///     file_permits: std::sync::Arc::new(shadowcat::http::assets::permits::StreamedFilePermits::production()),
///     tls: shadowcat::tls::TlsRuntime::disabled(),
///     portmap: shadowcat::portmap::PortMapRuntime::disabled(),
///     trash: std::sync::Arc::new(shadowcat::trash::Trash::new(std::env::temp_dir(), shadowcat::trash::TrashRetention::Disabled)),
/// };
/// let admin = AdminUser(AuthUser { id: admin_id, username: "admin".into(), role: ServerRole::Admin });
/// let response = export_world(State(state), admin, Path(world.id)).await.unwrap();
/// assert_eq!(response.status(), axum::http::StatusCode::OK);
/// # }
/// ```
pub async fn export_world(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(world): Path<Uuid>,
) -> Result<Response, AppError> {
    // Owned (not borrowed) so it can move into the detached task below,
    // which outlives this function's own async body — an ordinary
    // `.read().await` guard is tied to a borrow of `state.write_barrier`
    // and cannot cross that move.
    let read_permit = state.write_barrier.clone().read_owned().await;
    // The export reads asset files for as long as the client keeps receiving, so it takes one
    // streamed-file permit before any header exists: an exhausted pool is a 503, and the permit
    // is released with `read_permit` when the producing task ends, which a cut or dropped
    // download triggers (the dropped receiver fails the next `ChannelWriter` write).
    let file_permit = state.file_permits.acquire(admin.id).await?;
    let data = state.repo.export_world_rows(world).await?;
    let assets_dir = state.config.assets_path();

    let (tx, rx) =
        tokio::sync::mpsc::channel::<Result<Vec<u8>, std::io::Error>>(EXPORT_CHANNEL_CAPACITY);
    // A second handle to report a mid-stream failure: `write_bundle` takes
    // `tx` by value (via `ChannelWriter`) and drops it on return, so only a
    // clone taken up front survives to send the error chunk afterward.
    let err_tx = tx.clone();
    let handle = tokio::task::spawn_blocking(move || {
        let writer = ChannelWriter { tx };
        if let Err(e) = write_bundle(&data, &assets_dir, writer) {
            let _ = err_tx.blocking_send(Err(std::io::Error::other(e.to_string())));
        }
    });
    tokio::spawn(async move {
        // Held until `write_bundle`'s blocking task has produced every
        // chunk (the whole tar-writing phase), so a concurrent backup
        // snapshot can never interleave with this export's row read +
        // asset file reads.
        let _read_permit = read_permit;
        let _file_permit = file_permit;
        if let Err(e) = handle.await {
            tracing::error!(?e, %world, "world export task panicked");
        }
    });

    // Fused: a response layer may poll the body again after its end, and a bare `unfold` panics
    // when polled after it has finished.
    let body_stream =
        futures_util::StreamExt::fuse(futures_util::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|item| (item, rx))
        }));

    Ok((
        [
            (header::CONTENT_TYPE, "application/x-tar".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"world-{world}.tar\""),
            ),
        ],
        Body::from_stream(body_stream),
    )
        .into_response())
}

/// Defensive cap on an uploaded bundle's total byte size — this endpoint has
/// no per-user rate limit (server-admin-only, not a hot path), so an
/// unbounded upload would still be an uncapped-disk-write vector even for a
/// trusted admin session. Generous: a world's assets can legitimately be
/// large.
const MAX_IMPORT_BUNDLE_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// Checks a running upload byte total against `cap`, the shared check both
/// of `stream_bundle_upload`'s loops (the non-`"file"` field-skip loop and
/// the `"file"` field's own chunk loop) call against ONE running total —
/// never two independent per-loop totals, which would let a request smuggle
/// up to `2 * cap` bytes past a single-budget cap. Parameterized over `cap`
/// (rather than reading `MAX_IMPORT_BUNDLE_BYTES` directly) so a test can
/// exercise the boundary with a small cap instead of materializing gigabytes
/// of real upload data.
fn check_upload_cap(total: u64, cap: u64) -> Result<(), AppError> {
    if total > cap {
        Err(AppError::PayloadTooLarge(format!(
            "bundle exceeds {cap} bytes"
        )))
    } else {
        Ok(())
    }
}

/// Moves the wrapped path into the trash on drop unless `keep()` was called — the single
/// source of truth for staged-import-upload cleanup, so a temp file cannot
/// survive an early return (present or future) without a trash call
/// repeated at every failure site. That alone (multipart error, oversize
/// upload, I/O failure, `Err(WorldBundleError)`, `Err(DataError)`) is
/// sufficient reason for this guard to exist: every one of those is an
/// ordinary early return, unwinding nothing, and the guard's `Drop` fires on
/// every one of them exactly like any other scope exit.
///
/// It additionally covers a `spawn_blocking(read_bundle)` panic reaching
/// this guard's scope as an unwind — but only in a build where a panic
/// unwinds at all. This crate's shipped **release** profile sets
/// `panic = "abort"` (`Cargo.toml`), under which a panic on ANY thread,
/// including a `spawn_blocking` worker, aborts the whole process
/// immediately; there is no unwind for any `Drop` to run during, so in a
/// release binary this guard cannot and does not protect against that case
/// — a characteristic of the abort profile, not
/// something a `Drop` impl is ever able to change. In a dev/test build
/// (default `panic = "unwind"`), `spawn_blocking` itself converts a
/// panicked task into a `JoinError`, so the panic is caught and re-surfaced
/// as an ordinary `Err` on the awaiting side well before it would reach
/// this guard — the shape this guard actually sees there is the same
/// ordinary early return as every other failure path. The move itself is
/// a synchronous `Trash::discard_sync`, not a spawned task: a fire-and-
/// forget `tokio::spawn` from inside `drop` could be dropped before it runs
/// if the runtime is tearing down, where a blocking call on the current
/// thread is guaranteed to complete before `drop` returns.
struct TempFileGuard(
    Option<std::path::PathBuf>,
    std::sync::Arc<crate::trash::Trash>,
);

impl TempFileGuard {
    /// Arms cleanup for `path`.
    fn new(path: std::path::PathBuf, trash: std::sync::Arc<crate::trash::Trash>) -> Self {
        Self(Some(path), trash)
    }

    /// Cancels the cleanup, for a caller that has moved the file itself. `import_world` calls it
    /// once extraction is done and it moves the staged upload through the async
    /// `Trash::discard`.
    fn keep(mut self) {
        self.0 = None;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = self.1.discard_sync(&path);
        }
    }
}

/// Stream the multipart field named `"file"` to `dest`, enforcing
/// `MAX_IMPORT_BUNDLE_BYTES` as bytes arrive (never buffering the whole
/// body) — including bytes belonging to any non-`"file"` field skipped
/// before it, via ONE running total (`check_upload_cap`) shared across both
/// loops, so a request cannot smuggle bytes past the cap by stuffing them
/// into an earlier field, and cannot double the effective cap by splitting
/// bytes across the skipped field(s) and the `"file"` field. Cleanup of
/// `dest` on an early return is the CALLER's responsibility (`import_world`
/// holds the sole `TempFileGuard` for this path, spanning both this call and
/// the extraction step that follows it) — this function creates and writes
/// the file but owns no guard of its own, so exactly one `TempFileGuard`
/// instance ever exists per physical temp file.
async fn stream_bundle_upload(
    mut multipart: Multipart,
    dest: &std::path::Path,
) -> Result<(), AppError> {
    let mut total: u64 = 0;
    let mut field = loop {
        let Some(mut f) = multipart
            .next_field()
            .await
            .map_err(|e| AppError::BadRequest(format!("multipart error: {e}")))?
        else {
            return Err(AppError::BadRequest("missing file field".into()));
        };
        if f.name() == Some("file") {
            break f;
        }
        // Drain and discard a non-"file" field's bytes ourselves, under the
        // same running `total` the "file" field's own chunk loop below
        // shares — otherwise this field's bytes would arrive (and get
        // discarded by `next_field`'s own internal advance) with no size
        // accounting at all.
        while let Some(c) = f
            .chunk()
            .await
            .map_err(|e| AppError::BadRequest(format!("multipart error: {e}")))?
        {
            total += c.len() as u64;
            check_upload_cap(total, MAX_IMPORT_BUNDLE_BYTES)?;
        }
    };
    let mut file = tokio::fs::File::create(dest).await.map_err(|e| {
        tracing::error!(?e, "failed to create import upload temp file");
        AppError::Internal
    })?;
    loop {
        let chunk = match field.chunk().await {
            Ok(Some(c)) => c,
            Ok(None) => break,
            Err(e) => {
                return Err(AppError::BadRequest(format!("multipart error: {e}")));
            }
        };
        total += chunk.len() as u64;
        check_upload_cap(total, MAX_IMPORT_BUNDLE_BYTES)?;
        if let Err(e) = file.write_all(&chunk).await {
            tracing::error!(?e, "failed writing import upload temp file");
            return Err(AppError::Internal);
        }
    }
    file.flush().await.map_err(|e| {
        tracing::error!(?e, "failed flushing import upload temp file");
        AppError::Internal
    })?;
    Ok(())
}

/// `POST /api/worlds/import` — server-admin-only multipart upload of a
/// `.tar` bundle. Streams the upload to a local temp file first (never
/// buffers the whole body), extracts it (schema-version- and
/// row-count-checked before any DB row is touched), then inserts everything
/// in one transaction. See `SqliteRepository::import_world` for the
/// collision-reject/username-resolution/asset-finalize behavior. Holds the
/// SOLE `TempFileGuard` for the staged temp file, spanning both the upload
/// (`stream_bundle_upload`) and the extraction (`read_bundle`) steps, so the
/// file is removed on any failure in either — see `TempFileGuard`'s own doc
/// for exactly which failure shapes that covers. Also holds
/// `state.write_barrier`'s read side across the `SqliteRepository::import_world` call only, not the
/// upload, the extraction or the per-file checks (the network- and CPU-bound work before it), so
/// other asset operations and a waiting backup are not held for their length. That call's
/// asset-finalization step renames staged files into the live asset tree exactly like
/// `assets::upload` does, so the same protection `assets::upload`/`assets::replace` give keeps a
/// concurrent backup snapshot from interleaving with import's asset writes. The whole handler runs
/// to its end after the client leaves: `detach::run_mutations_to_completion` runs every POST on a
/// task of its own.
///
/// # Examples
///
/// ```no_run
/// # #[tokio::main] async fn main() {
/// use axum::extract::{FromRequest, State};
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::{AdminUser, AuthUser};
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::world_bundle::import_world;
/// use shadowcat::http::AppState;
///
/// // `no_run`: reads a real multipart upload body and writes a staged temp file to disk.
/// # let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// # let state = AppState {
/// #     repo,
/// #     config: std::sync::Arc::new(shadowcat::config::Config::default()),
/// #     setup_token: None,
/// #     initialized: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true)),
/// #     ws: shadowcat::ws::WsState::new(),
/// #     upload_rate: std::sync::Arc::new(shadowcat::http::assets::UploadRateLimiter::new()),
/// #     uploads: std::sync::Arc::new(shadowcat::http::assets::uploads::UploadSessions::new()),
/// #     auth_throttle: std::sync::Arc::new(shadowcat::http::throttle::AuthThrottle::new()),
/// #     write_barrier: std::sync::Arc::new(tokio::sync::RwLock::new(())),
/// #     preview_fetch_locks: std::sync::Arc::new(dashmap::DashMap::new()),
/// #     file_permits: std::sync::Arc::new(shadowcat::http::assets::permits::StreamedFilePermits::production()),
/// #     tls: shadowcat::tls::TlsRuntime::disabled(),
/// #     portmap: shadowcat::portmap::PortMapRuntime::disabled(),
/// #     trash: std::sync::Arc::new(shadowcat::trash::Trash::new(std::env::temp_dir(), shadowcat::trash::TrashRetention::Disabled)),
/// # };
/// let admin_id = uuid::Uuid::new_v4();
/// let admin = AdminUser(AuthUser { id: admin_id, username: "admin".into(), role: ServerRole::Admin });
/// // Real multipart construction needs a live request body; only shown compiling here.
/// let request = axum::http::Request::new(axum::body::Body::empty());
/// let multipart = axum::extract::Multipart::from_request(request, &state).await.unwrap();
/// let summary = import_world(admin, State(state), multipart).await;
/// assert!(summary.is_err());
/// # }
/// ```
pub async fn import_world(
    _admin: AdminUser,
    State(state): State<AppState>,
    multipart: Multipart,
) -> Result<Json<ImportSummary>, AppError> {
    let tmp_tar = std::env::temp_dir().join(format!("shadowcat-import-{}.tar", Uuid::new_v4()));
    let guard = TempFileGuard::new(tmp_tar.clone(), state.trash.clone());
    stream_bundle_upload(multipart, &tmp_tar).await?;

    let assets_dir = state.config.assets_path();
    let tar_path = tmp_tar.clone();
    let bundle_trash = state.trash.clone();
    let max_image_bytes = state.config.image_max_bytes;
    // Every asset file is checked as an upload of its type is, so a bad one is left out here, before
    // the import stores anything.
    let import_result = tokio::task::spawn_blocking(move || {
        read_bundle(&tar_path, &assets_dir, &bundle_trash).map(|mut data| {
            let left_out = vet::vet_bundle_assets(&mut data, max_image_bytes, &bundle_trash);
            (data, left_out)
        })
    })
    .await
    .map_err(|e| {
        tracing::error!(?e, "world import extraction task panicked");
        AppError::Internal
    })?;
    // Extraction is done with the staged file either way. It moves into the trash here, before the
    // DB insert, through `Trash::discard` on the blocking pool: a cross-device move copies the
    // whole upload, which must not run on an async worker. The guard is disarmed because the
    // move has been made; it still covers every early return above.
    guard.keep();
    if let Err(e) = state.trash.discard(&tmp_tar).await {
        tracing::warn!(error = %e, "the staged import upload could not be moved to the trash");
    }

    let (import_data, left_out) = match import_result {
        Ok(vetted) => vetted,
        Err(e) => {
            return Err(match e {
                WorldBundleError::Malformed(m) => AppError::BadRequest(m),
                WorldBundleError::RowCountMismatch {
                    table,
                    expected,
                    actual,
                } => AppError::BadRequest(format!(
                    "row count mismatch for '{table}': expected {expected}, got {actual}"
                )),
                WorldBundleError::UnsupportedSchemaVersion(v) => {
                    AppError::BadRequest(format!("unsupported bundle schema_version {v}"))
                }
                WorldBundleError::Serde(e) => {
                    AppError::BadRequest(format!("malformed bundle content: {e}"))
                }
                WorldBundleError::Io(e) => {
                    // Server-side fault (e.g. disk full during asset
                    // extraction), not necessarily client-caused — mirrors
                    // `DataError::Sqlx`/`Serde`'s logged-only, no-echo
                    // mapping rather than `AppError::BadRequest`'s.
                    tracing::error!(?e, "world import extraction I/O error");
                    AppError::Internal
                }
            });
        }
    };

    let world_dir = state
        .config
        .assets_path()
        .join(import_data.manifest.world_id.to_string());
    let created_asset_dir = import_data.created_asset_dir;
    let staged: Vec<std::path::PathBuf> = import_data
        .staged_assets
        .iter()
        .map(|(_, path)| path.clone())
        .chain(import_data.staged_siblings.iter().map(|s| s.staged.clone()))
        .collect();
    // The permit covers only the commit and the file moves into the asset tree, not the network
    // upload or the CPU-bound checks before them.
    let _read_permit = state.write_barrier.read().await;
    let mut summary = match state.repo.import_world(import_data, &state.trash).await {
        Ok(summary) => summary,
        Err(e) => {
            // The same rule as a refused read: staged files go, the folder only if this import
            // made it and it is empty. Run on the blocking pool: a trash move may copy a file.
            let trash = state.trash.clone();
            let _ = tokio::task::spawn_blocking(move || {
                discard_import_staging(&trash, &staged, &world_dir, created_asset_dir)
            })
            .await;
            return Err(e.into());
        }
    };
    // A bundle may hold audio that was stored without a conversion.
    crate::data::asset::audio_upgrade::spawn_audio_upgrade(
        state.repo.clone(),
        state.config.assets_path(),
        state.write_barrier.clone(),
        state.trash.clone(),
        crate::http::assets::loudness_notice(&state.ws),
    );
    summary.left_out = left_out;
    Ok(Json(summary))
}

mod vet;

#[cfg(test)]
mod tests;
