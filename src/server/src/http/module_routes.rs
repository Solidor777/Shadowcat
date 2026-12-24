//! This module serves the installed-module routes: discovery (`list_installed_modules`),
//! path-guarded static file serving (`serve_module_file`) and per-world enablement
//! (`get_world_enabled_modules`, `set_world_enabled_modules`).

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use axum::extract::State;
use axum::Json;
use serde::Serialize;
use ts_rs::TS;

use crate::agent::auth::Caller;
use crate::auth::session::AuthUser;
use crate::http::AppState;

/// `GET /api/modules` response element: `id` is the canonical install folder
/// name (`crate::modules::InstalledModule::id`) — the SAME key
/// `set_world_enabled_modules`/`world_enabled_modules` validate and store
/// against. `manifest` is the raw, author-declared manifest (opaque to the
/// server beyond structural discovery — the client's own Zod schema
/// re-validates it) and may declare a DIFFERENT `id`
/// than the folder it's installed under; callers must key enabled-set
/// membership on this `id` field, never `manifest.id`, or toggle state and
/// save requests silently diverge from the server's authoritative key space.
///
/// # Examples
///
/// ```
/// use shadowcat::http::module_routes::InstalledModuleInfo;
///
/// let info = InstalledModuleInfo {
///     id: "dnd5e".into(),
///     manifest: serde_json::json!({ "id": "dnd5e", "version": "1.0.0" }),
///     entry_url: "/modules/dnd5e/index.js".into(),
///     has_validators: false,
///     validator_load_error: None,
///     engine_compat_ok: true,
/// };
/// let value = serde_json::to_value(&info).unwrap();
/// assert_eq!(value["id"], "dnd5e");
/// assert_eq!(value["entry_url"], "/modules/dnd5e/index.js");
/// ```
#[derive(Debug, Clone, Serialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct InstalledModuleInfo {
    /// The install FOLDER name — the authoritative enablement key.
    pub id: String,
    /// The module manifest (the client's Zod schema reads it).
    #[ts(type = "unknown")]
    pub manifest: serde_json::Value,
    /// Served entry URL: `/modules/<folder-id>/<entry>`.
    pub entry_url: String,
    /// Whether this module declares any validators (`InstalledModule.validators` non-empty).
    pub has_validators: bool,
    /// This module's validator compile diagnostic, if any of its declared validators failed
    /// to load (`sandbox::registry::ValidatorRegistry::load_error_for`) — shown beside the
    /// "Run sandboxed validators" toggle.
    pub validator_load_error: Option<String>,
    /// The server's own `crate::modules::engine_compat_ok` verdict for this install, computed at
    /// scan time (fail-closed: no `engines.shadowcat` declaration is `false`). The client reads
    /// this and never re-derives it from `engines.shadowcat`: a second semver matcher could
    /// disagree with the one `set_world_enabled_modules` enforces on every save.
    pub engine_compat_ok: bool,
}

impl InstalledModuleInfo {
    /// Projects `m` for the wire, consulting `registry` for its validator load status.
    fn from_installed(
        m: &crate::modules::InstalledModule,
        registry: &crate::sandbox::registry::ValidatorRegistry,
    ) -> Self {
        InstalledModuleInfo {
            id: m.id.clone(),
            manifest: m.manifest_json.clone(),
            entry_url: m.entry_url.clone(),
            has_validators: !m.validators.is_empty(),
            validator_load_error: registry.load_error_for(&m.id).map(str::to_string),
            engine_compat_ok: crate::modules::engine_compat_ok(m),
        }
    }
}

/// `GET /api/modules` — every validly installed module. Any authenticated user
/// (a client needs this to resolve entry URLs for its world's enabled set).
/// Freshly re-scanned per request, with no cache — a manual filesystem install is visible
/// without a restart, at the cost of a directory walk per call.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::module_routes::list_installed_modules;
/// use shadowcat::http::AppState;
///
/// // No modules directory exists here, so the scan reports nothing installed.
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
/// let user = AuthUser { id: uuid::Uuid::new_v4(), username: "gm".into(), role: ServerRole::User };
/// let modules = list_installed_modules(user, State(state)).await;
/// assert!(modules.0.is_empty());
/// # }
/// ```
pub async fn list_installed_modules(
    _user: AuthUser,
    State(state): State<AppState>,
) -> Json<Vec<InstalledModuleInfo>> {
    let installed = crate::modules::scan_installed_modules(&state.config.modules_path());
    let registry = state.repo.validator_registry().await;
    Json(
        installed
            .iter()
            .map(|m| InstalledModuleInfo::from_installed(m, &registry))
            .collect(),
    )
}

use axum::extract::Path;
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};

use crate::data::repository::Repository;
use crate::http::error::AppError;

/// PROPER-descendant containment: `candidate` must be strictly inside `root`,
/// never equal to it. `Path::starts_with` alone is satisfied by equality, so
/// an `id` segment that canonicalizes to exactly `modules_root` (a `.`
/// segment, or a module "folder" that is a symlink back to the root itself)
/// would otherwise collapse the per-module boundary onto its parent, letting
/// the file-path check read ANY file under `modules_root` — including another
/// module's own files, not just loose root files.
pub(crate) fn is_strictly_within(candidate: &std::path::Path, root: &std::path::Path) -> bool {
    candidate != root && candidate.starts_with(root)
}

/// `GET /modules/{id}/{*path}` — static file serving from an installed
/// module's OWN folder only. Auth: any authenticated user (browsers `import()`
/// the entry + fetch its relative assets under session cookies). The server
/// never reads or executes this JS — this is byte-serving with a MANDATORY
/// path-traversal guard of two checks:
/// - The module-folder check: `id` alone (a single URL segment, but
///   percent-encoded `..`/`/` can still smuggle a traversal into it) must
///   canonicalize to a path still inside the modules root.
/// - The file-path check: `rel_path` joined onto the module's folder must
///   canonicalize to a path inside THAT module's canonicalized folder.
///
/// Canonicalization resolves symlinks too, closing that escape route in the
/// same checks. Any failure (missing file, either escape) is a uniform 404
/// — never distinguishing "traversal rejected" from "not found".
///
/// Windows case-insensitive/case-preserving filesystem semantics (a request
/// path differing only in ASCII case still resolving to the same file) are a
/// known, accepted gap: not portably testable across the three-OS CI matrix,
/// and `canonicalize` returns the on-disk casing regardless, so containment
/// still holds — only content-addressing BY case would be affected, which
/// this handler never does.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::{Path, State};
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::module_routes::serve_module_file;
/// use shadowcat::http::AppState;
///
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
/// let user = AuthUser { id: uuid::Uuid::new_v4(), username: "gm".into(), role: ServerRole::User };
/// let result = serve_module_file(
///     user,
///     State(state),
///     Path(("dnd5e".to_string(), "index.js".to_string())),
/// )
/// .await;
/// // No module is installed under a fresh `Config::default()`, so the
/// // uniform "no distinguishing traversal from absence" 404 applies.
/// assert!(matches!(result, Err(shadowcat::http::error::AppError::NotFound)));
/// # }
/// ```
pub async fn serve_module_file(
    _user: AuthUser,
    State(state): State<AppState>,
    Path((id, rel_path)): Path<(String, String)>,
) -> Result<Response, AppError> {
    let modules_root = state.config.modules_path();
    let modules_root_canon = tokio::fs::canonicalize(&modules_root)
        .await
        .map_err(|_| AppError::NotFound)?;
    let module_dir = modules_root.join(&id);
    let module_dir_canon = tokio::fs::canonicalize(&module_dir)
        .await
        .map_err(|_| AppError::NotFound)?;
    if !is_strictly_within(&module_dir_canon, &modules_root_canon) {
        return Err(AppError::NotFound);
    }
    let candidate = module_dir.join(&rel_path);
    let candidate_canon = tokio::fs::canonicalize(&candidate)
        .await
        .map_err(|_| AppError::NotFound)?;
    if !candidate_canon.starts_with(&module_dir_canon) {
        return Err(AppError::NotFound);
    }
    // TOCTOU: `candidate_canon` is re-resolved above but the file could still
    // be replaced/removed between this canonicalize and the read below.
    // Accepted: exploiting that window requires filesystem write access to
    // `modules_dir`, which already grants strictly broader capability
    // (arbitrary file planting) than the race itself would add.
    let bytes = tokio::fs::read(&candidate_canon)
        .await
        .map_err(|_| AppError::NotFound)?;
    // `.js`/`.mjs` must be exactly `text/javascript` — load-bearing for ESM
    // `import()`; mime_guess alone is not trusted to pick the exact MIME the
    // browser's module loader requires.
    let content_type = match candidate_canon.extension().and_then(|e| e.to_str()) {
        Some("js") | Some("mjs") => "text/javascript".to_string(),
        _ => mime_guess::from_path(&candidate_canon)
            .first_or_octet_stream()
            .to_string(),
    };
    Ok(([(header::CONTENT_TYPE, content_type)], bytes).into_response())
}

use uuid::Uuid;

use crate::http::routes::require_gm;

/// Upper bound on a world's enabled-module set. Parsed on every read/write and
/// broadcast (via the `Welcome`-time merge) — far above any realistic install.
const MAX_ENABLED_MODULES: usize = 256;

/// A world's enabled installed-module entries (id + per-world `validators_enabled`
/// flag). Any member (needed at join to load
/// the enabled set) — mirrors `list_members`'s any-member-may-read stance.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::{Path, State};
/// use shadowcat::agent::auth::Caller;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::module_routes::get_world_enabled_modules;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let world = repo.create_world_owned("test", gm, 0).await.unwrap();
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
/// let user = AuthUser { id: gm, username: "gm".into(), role: ServerRole::User };
/// let caller = Caller { user, agent: None };
/// let ids = get_world_enabled_modules(caller, State(state), Path(world.id)).await.unwrap();
/// assert!(ids.0.is_empty());
/// # }
/// ```
pub async fn get_world_enabled_modules(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
) -> Result<Json<Vec<crate::modules::WorldModuleEntry>>, AppError> {
    state
        .repo
        .permission_context(world, user.id, user.role)
        .await?;
    Ok(Json(state.repo.world_enabled_modules(world).await?))
}

/// The module ids an installed module's raw manifest declares it conflicts with. A missing,
/// non-array or partly non-string `conflicts` member contributes only its string entries (none
/// when it is not an array): the scanner does not validate this optional member, so a malformed
/// one must not reject the module.
fn declared_conflicts(m: &crate::modules::InstalledModule) -> Vec<String> {
    m.manifest_json
        .get("conflicts")
        .and_then(|c| c.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

/// Replace a world's enabled installed-module set. GM/admin only. Every entry
/// must name a currently-installed, validly-manifested module whose
/// `engines.shadowcat` range is satisfied by the running server version —
/// enabling a version-incompatible or unknown module is rejected outright,
/// atomically (never partially applied). An entry opting into
/// `validators_enabled` on a module that declares no validators is rejected
/// the same way (there is nothing to opt into). Two entries where one module's manifest
/// `conflicts` names the other are rejected the same way; every failure is reported together.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::{Path, State};
/// use axum::Json;
/// use shadowcat::agent::auth::Caller;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::module_routes::set_world_enabled_modules;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let world = repo.create_world_owned("test", gm, 0).await.unwrap();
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
/// let user = AuthUser { id: gm, username: "gm".into(), role: ServerRole::User };
/// let caller = Caller { user, agent: None };
/// let result = set_world_enabled_modules(
///     caller,
///     State(state),
///     Path(world.id),
///     Json(vec![shadowcat::modules::WorldModuleEntry {
///         id: "dnd5e".into(),
///         validators_enabled: false,
///     }]),
/// )
/// .await;
/// // No module is installed on this scan, so an unknown id is rejected.
/// assert!(result.is_err());
/// # }
/// ```
pub async fn set_world_enabled_modules(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
    Json(entries): Json<Vec<crate::modules::WorldModuleEntry>>,
) -> Result<StatusCode, AppError> {
    require_gm(&state, &user, world).await?;
    if entries.len() > MAX_ENABLED_MODULES {
        return Err(AppError::Unprocessable(format!(
            "too many enabled modules (max {MAX_ENABLED_MODULES})"
        )));
    }
    // Order-preserving dedup: a duplicate id in the request body is otherwise
    // inert (stored/validated redundantly) but inflates the persisted set and
    // the client's echoed response; first occurrence wins.
    let mut seen = std::collections::HashSet::with_capacity(entries.len());
    let entries: Vec<crate::modules::WorldModuleEntry> = entries
        .into_iter()
        .filter(|e| seen.insert(e.id.clone()))
        .collect();
    let installed = crate::modules::scan_installed_modules(&state.config.modules_path());
    // Collect every per-entry failure rather than returning on the first: a GM correcting a
    // multi-entry batch one rejection at a time would otherwise need one round trip per bad
    // id. All failures are reported together in one `AppError::Unprocessable`, and the whole
    // batch is still rejected atomically (unchanged from the single-failure behavior below).
    let mut failures: Vec<String> = Vec::new();
    for entry in &entries {
        failures.extend(cannot_enable(entry, &installed));
        // An enabled module with no declared validators can never meaningfully opt in.
        let found = installed.iter().find(|m| m.id == entry.id);
        if entry.validators_enabled && found.is_some_and(|m| m.validators.is_empty()) {
            failures.push(format!("module '{}' declares no validators", entry.id));
        }
    }
    // A module's `conflicts` names install-folder ids (the enable set's key space) that must not
    // be enabled beside it. The check is directional per declaration and covers either listing
    // order; a conflict with a module outside the requested set is irrelevant. An absent or
    // malformed `conflicts` member reads as empty, the same fail-open posture the scanner takes
    // for optional manifest members it does not validate.
    for entry in &entries {
        let Some(m) = installed.iter().find(|m| m.id == entry.id) else {
            continue;
        };
        for named in declared_conflicts(m) {
            if named != entry.id && entries.iter().any(|e| e.id == named) {
                failures.push(format!(
                    "module '{}' conflicts with module '{named}'; both cannot be enabled",
                    entry.id
                ));
            }
        }
    }
    if !failures.is_empty() {
        return Err(AppError::Unprocessable(failures.join("; ")));
    }
    // At most one enabled module may provide the system contract: the
    // server's system-defaults derivation and the client's singleton-contract
    // winner must never diverge on which system is active.
    let systems: Vec<&str> = entries
        .iter()
        .filter(|e| installed.iter().any(|m| m.id == e.id && m.provides_system))
        .map(|e| e.id.as_str())
        .collect();
    if systems.len() > 1 {
        return Err(AppError::Unprocessable(format!(
            "at most one enabled module may provide {} (got: {})",
            crate::modules::SYSTEM_CONTRACT,
            systems.join(", ")
        )));
    }
    state
        .repo
        .set_world_enabled_modules(world, &entries)
        .await?;
    if let Err(e) = announce_modules(&state, world).await {
        tracing::warn!(world = %world, error = ?e, "room open for system-defaults refresh failed");
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Why the module of `entry` cannot be switched on: it is not installed, or not made for this
/// server version. `None` when it can.
pub(crate) fn cannot_enable(
    entry: &crate::modules::WorldModuleEntry,
    installed: &[crate::modules::InstalledModule],
) -> Option<String> {
    let Some(m) = installed.iter().find(|m| m.id == entry.id) else {
        return Some(format!("module '{}' is not installed", entry.id));
    };
    (!crate::modules::engine_compat_ok(m)).then(|| {
        format!(
            "module '{}' is incompatible with this server version (requires shadowcat {})",
            entry.id,
            m.engines_shadowcat
                .as_deref()
                .unwrap_or("(missing engines.shadowcat)")
        )
    })
}

/// Follows a change of the enabled set of `world`: refreshes the world's config and tells every
/// open tab to reconcile the modules it has loaded.
///
/// # Errors
///
/// The store's error when the world's room cannot be opened.
pub(crate) async fn announce_modules(state: &AppState, world: Uuid) -> Result<(), AppError> {
    let room = state.ws.rooms.get_or_create(state.repo.as_ref(), world);
    let Some(room) = room.await? else {
        return Ok(());
    };
    // The SAME reseed pass the world-join runs, so the decision is never forked; a live room
    // broadcasts the refresh. A failed refresh only warns: the stored copy re-converges on the
    // next join's reseed.
    let modules_dir = state.config.modules_path();
    let reseeded = crate::ws::conn::reseed_world_config(&room, state.repo.as_ref(), &modules_dir);
    if let Err(e) = reseeded.await {
        tracing::warn!(world = %world, error = %e, "system-defaults refresh failed after enable-set change");
    }
    // Fires whether or not the refresh succeeded: the enabled set itself changed.
    room.broadcast_aux(crate::ws::protocol::ServerMsg::ModulesChanged);
    Ok(())
}

#[cfg(test)]
mod tests;
