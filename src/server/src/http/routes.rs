//! This module holds the REST route handlers for the server, user, world and document routes.
//!
//! The asset, installed-module and world-bundle handlers live in sibling modules.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::sync::atomic::Ordering;
use std::sync::OnceLock;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;
use tower_sessions::Session;
use ts_rs::TS;
use uuid::Uuid;

use crate::agent::auth::Caller;
use crate::auth::password::{hash_password, verify_password_async};
use crate::auth::role::ServerRole;
use crate::auth::session::{AdminUser, AuthUser, SessionUser};
use crate::auth::setup::{create_admin, now_millis};
use crate::data::command::{Command, FieldChange, Operation, WriteOrigin};
use crate::data::document::{
    AdditionalProperties, CapabilityRequirement, Cardinality, ContractDeclaration, Document,
    Schema, SchemaDeclaration, SchemaType, World, WorldCapDefaults, WorldRole,
};
use crate::data::membership::PermissionContext;
use crate::data::permission::{
    cap, filter_for_caller, filter_properties, required_cap_for_path, resolve_access_world,
};
use crate::data::repository::Repository;
use crate::health::HealthStatus;
use crate::http::error::AppError;
use crate::http::AppState;
use crate::ws::protocol::EvictionReason;
use crate::ws::room::RoomStatsSnapshot;

/// Liveness + DB connectivity probe.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::health;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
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
/// let status = health(State(state)).await;
/// assert!(status.0.db_connected);
/// # }
/// ```
pub async fn health(State(state): State<AppState>) -> Json<HealthStatus> {
    let connected = sqlx::query("SELECT 1")
        .fetch_one(state.repo.pool())
        .await
        .is_ok();
    Json(HealthStatus::ok(connected))
}

/// Admin-only snapshot of live room telemetry.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::{AdminUser, AuthUser};
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::debug_rooms;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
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
/// let admin = AdminUser(AuthUser { id: uuid::Uuid::new_v4(), username: "admin".into(), role: ServerRole::Admin });
/// let rooms = debug_rooms(admin, State(state)).await;
/// assert!(rooms.0.is_empty());
/// # }
/// ```
pub async fn debug_rooms(
    _admin: AdminUser,
    State(state): State<AppState>,
) -> Json<Vec<RoomStatsSnapshot>> {
    Json(state.ws.rooms.snapshot())
}

/// `POST /api/login` body.
///
/// # Examples
///
/// ```
/// use shadowcat::http::routes::LoginRequest;
///
/// let body: LoginRequest =
///     serde_json::from_str(r#"{"username":"gm","password":"pw"}"#).unwrap();
/// assert_eq!(body.username, "gm");
/// ```
#[derive(Deserialize)]
pub struct LoginRequest {
    /// Account username.
    pub username: String,
    /// Plaintext password (verified against the Argon2 hash; never stored).
    pub password: String,
}

/// `GET /api/me` response: the session's identity.
///
/// # Examples
///
/// ```
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::http::routes::MeResponse;
///
/// let body = MeResponse { id: uuid::Uuid::new_v4(), username: "gm".into(), server_role: ServerRole::User };
/// let value = serde_json::to_value(&body).unwrap();
/// assert_eq!(value["username"], "gm");
/// ```
#[derive(Serialize)]
pub struct MeResponse {
    /// Account id.
    pub id: uuid::Uuid,
    /// Account username.
    pub username: String,
    /// Server tier (admin/user) — orthogonal to any world role.
    pub server_role: ServerRole,
}

/// Current session identity, or 401.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::http::routes::me;
///
/// let user = AuthUser { id: uuid::Uuid::new_v4(), username: "gm".into(), role: ServerRole::User };
/// let resp = me(user).await;
/// assert_eq!(resp.0.username, "gm");
/// # }
/// ```
pub async fn me(user: AuthUser) -> Json<MeResponse> {
    Json(MeResponse {
        id: user.id,
        username: user.username,
        server_role: user.role,
    })
}

/// Upper bound on a stored UI-state blob, applied to the MERGED result of a
/// patch (only the store sees that; see `SqliteRepository::merge_ui_state`).
/// Small UI session state; far above any realistic payload.
const MAX_UI_STATE_BYTES: usize = 64 * 1024;

/// The caller's opaque UI-state object, or `{}` when unset.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::get_ui_state;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let uid = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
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
/// let user = AuthUser { id: uid, username: "gm".into(), role: ServerRole::User };
/// let val = get_ui_state(user, State(state)).await.unwrap();
/// assert_eq!(val.0, serde_json::json!({}));
/// # }
/// ```
pub async fn get_ui_state(
    user: AuthUser,
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, AppError> {
    let val = match state.repo.get_ui_state(user.id).await? {
        // Stored only after passing the object-shape check below, so a parse
        // failure here is server-side corruption, not client-actionable.
        Some(s) => serde_json::from_str(&s).map_err(|_| AppError::Internal)?,
        None => serde_json::json!({}),
    };
    Ok(Json(val))
}

/// Merge a partial UI-state patch into the caller's stored state; the merge
/// rule itself is stated once, on `SqliteRepository::merge_ui_state`,
/// including its `null`-removes-key/entry semantics. This route validates
/// the wire shape (`body` and any `worlds` or `modules` value must be JSON objects), then
/// runs two DISTINCT size checks that catch two DISTINCT cases — neither is
/// a duplicate of the other: this route's own pre-check rejects a patch
/// whose OWN serialized size already exceeds the cap before the pool is
/// touched at all, while `merge_ui_state`'s in-tx check (which alone sees
/// the full merged result) still catches a small patch that pushes an
/// already-large STORED blob over the cap. The pre-check exists to avoid
/// holding the single-writer connection for a read+merge+serialize round
/// trip on a patch that is obviously oversized on its own. Sending only
/// changed slices/keys is the concurrency control: concurrent sessions of
/// one account contend only on the individual keys both write, instead of
/// last-writer-wins on the whole blob.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use axum::Json;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::put_ui_state;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let uid = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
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
/// let user = AuthUser { id: uid, username: "gm".into(), role: ServerRole::User };
/// let result = put_ui_state(user, State(state), Json(serde_json::json!({"theme": "dark"}))).await;
/// assert_eq!(result.unwrap(), axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn put_ui_state(
    user: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<serde_json::Value>,
) -> Result<StatusCode, AppError> {
    if !body.is_object() {
        return Err(AppError::Unprocessable(
            "ui_state must be a JSON object".into(),
        ));
    }
    for key in crate::data::sqlite::PER_ID_NAMESPACES {
        if body.get(key).is_some_and(|ns| !ns.is_object()) {
            return Err(AppError::Unprocessable(format!(
                "ui_state `{key}` must be a JSON object"
            )));
        }
    }
    let patch_bytes = serde_json::to_vec(&body)
        .map_err(|_| AppError::Internal)?
        .len();
    if patch_bytes > MAX_UI_STATE_BYTES {
        return Err(AppError::Unprocessable(format!(
            "ui_state patch too large: {patch_bytes} bytes"
        )));
    }
    state
        .repo
        .merge_ui_state(user.id, &body, MAX_UI_STATE_BYTES)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Public server bootstrap info for the SPA's first-load routing (setup vs
/// login) plus the built-in HTTPS status. Exposes nothing beyond the `initialized` bit the
/// setup-409 already reveals and the non-secret `tls` block (no fingerprint, no paths).
///
/// # Examples
///
/// ```
/// use shadowcat::http::routes::ServerConfig;
///
/// let cfg = ServerConfig {
///     initialized: true,
///     tls: shadowcat::tls::TlsRuntime::disabled().status(),
///     onboarding_enabled: true,
/// };
/// let json = serde_json::to_value(&cfg).unwrap();
/// assert_eq!(json["initialized"], true);
/// assert_eq!(json["onboarding_enabled"], true);
/// assert_eq!(json["tls"]["enabled"], false);
/// ```
#[derive(Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct ServerConfig {
    /// Whether a first admin exists (routes the SPA to setup vs login).
    pub initialized: bool,
    /// Built-in HTTPS status: whether TLS is answered, the source of the certificate, the
    /// published `https://` origins and the negotiated ALPN protocols.
    pub tls: crate::tls::TlsStatus,
    /// Whether clients offer the guided onboarding tours (`Config.onboarding_enabled`).
    pub onboarding_enabled: bool,
}

/// Whether a first admin exists. Unauthenticated; reachable before init.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::config;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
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
/// let resp = config(State(state)).await;
/// assert!(resp.0.initialized);
/// # }
/// ```
pub async fn config(State(state): State<AppState>) -> Json<ServerConfig> {
    Json(ServerConfig {
        initialized: state.initialized.load(Ordering::Relaxed),
        tls: state.tls.status(),
        onboarding_enabled: state.config.onboarding_enabled,
    })
}

/// The admin-only TLS diagnostics: certificate fingerprints (the out-of-band value an operator
/// compares against the browser's certificate viewer), expiry, the source a failed configuration
/// degraded from, and the last TLS-side error. Gated by the `AdminUser` extractor — a
/// server-tier gate, never a world role. The fingerprint is deliberately absent from the public
/// `/api/config`: a fingerprint fetched over the very channel it would verify proves nothing.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::{AdminUser, AuthUser};
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::admin_tls;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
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
/// let admin = AdminUser(AuthUser { id: uuid::Uuid::new_v4(), username: "admin".into(), role: ServerRole::Admin });
/// let status = admin_tls(admin, State(state), None).await;
/// assert!(!status.0.public.enabled);
/// # }
/// ```
pub async fn admin_tls(
    _admin: AdminUser,
    State(state): State<AppState>,
    conn: Option<axum::Extension<axum::extract::ConnectInfo<crate::tls::ConnMeta>>>,
) -> Json<crate::tls::TlsAdminStatus> {
    // The self-signed certificate reported is the one this admin's own connection received
    // (`PeerScope::of` is the one decision); without connect-info the peer is treated as LAN.
    let scope = conn.map_or(crate::tls::resolver::PeerScope::Lan, |c| {
        let ip = c.0 .0.peer.ip();
        crate::tls::resolver::PeerScope::of(ip, state.config.is_trusted_proxy(ip))
    });
    Json(
        state
            .tls
            .admin_status_for(scope, time::OffsetDateTime::now_utc()),
    )
}

/// A real Argon2id hash of a throwaway password, computed once. The unknown-user
/// login path verifies against it so it costs the same as a wrong-password path,
/// removing a timing oracle that would otherwise reveal which usernames exist.
fn anti_enumeration_phc() -> &'static str {
    static DUMMY: OnceLock<String> = OnceLock::new();
    DUMMY
        .get_or_init(|| hash_password("anti-enumeration-unused").expect("hash dummy"))
        .as_str()
}

/// Verify credentials and establish a session. Uniform 401 on unknown user or
/// wrong password — no enumeration. Always runs a verify to keep timing flat.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use shadowcat::auth::password::hash_password;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::{router, AppState};
///
/// // The `Session` extractor needs the router's session layer, so this route
/// // is exercised through the real router rather than called directly.
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let hash = hash_password("pw-correct").unwrap();
/// repo.create_user("gm", Some(&hash), ServerRole::User, 0).await.unwrap();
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
/// let server = axum_test::TestServer::new(router(state).await).unwrap();
/// let resp = server
///     .post("/api/login")
///     .json(&serde_json::json!({"username": "gm", "password": "pw-correct"}))
///     .await;
/// assert_eq!(resp.status_code(), axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn login(
    State(state): State<AppState>,
    session: Session,
    ip: crate::http::throttle::ClientIp,
    Json(body): Json<LoginRequest>,
) -> Result<axum::http::StatusCode, AppError> {
    use crate::http::throttle::{LOGIN_PER_MIN_PER_IDENTITY, LOGIN_PER_MIN_PER_IP};
    let now = now_millis();
    let per_identity = state
        .config
        .login_per_min_per_identity
        .unwrap_or(LOGIN_PER_MIN_PER_IDENTITY);
    let per_ip = state
        .config
        .login_per_min_per_ip
        .unwrap_or(LOGIN_PER_MIN_PER_IP);
    // Identity key counts unknown usernames identically to known ones — the
    // throttle must not become the enumeration oracle the constant-verify
    // design below exists to prevent. Uniform 429 for both key kinds.
    let ident_key = format!("login:u:{}", body.username.to_lowercase());
    let ip_ok = match ip.0 {
        Some(addr) => state
            .auth_throttle
            .check(&format!("login:ip:{addr}"), now, per_ip),
        None => true,
    };
    if !ip_ok || !state.auth_throttle.check(&ident_key, now, per_identity) {
        return Err(AppError::TooManyRequests("try again later".into()));
    }

    let record = state
        .repo
        .user_by_username(&body.username)
        .await
        .map_err(|_| AppError::Internal)?;

    // Exactly one Argon2 verify on every path — against the stored hash when
    // present, else a throwaway hash — so unknown users, credential-less users,
    // and wrong passwords all cost the same and cannot be told apart by timing.
    let verify_target = record
        .as_ref()
        .and_then(|u| u.password_hash.as_deref())
        .map(str::to_owned)
        .unwrap_or_else(|| anti_enumeration_phc().to_owned());
    let verified = verify_password_async(body.password, verify_target).await;

    // Only a user that actually has a stored credential may authenticate.
    let authed = record.filter(|u| u.password_hash.is_some());
    let (true, Some(u)) = (verified, authed) else {
        return Err(AppError::Unauthorized);
    };

    // Rotate the session id on privilege change to defeat session fixation.
    session.cycle_id().await.map_err(|_| AppError::Internal)?;
    session
        .insert(
            "user",
            SessionUser {
                id: u.id,
                username: u.username,
                role: u.server_role,
            },
        )
        .await
        .map_err(|_| AppError::Internal)?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

/// Destroy the session. Propagates store errors so a failed flush is not
/// reported as a successful logout — the cookie would otherwise still authenticate.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::{router, AppState};
///
/// // The `Session` extractor needs the router's session layer, so this route
/// // is exercised through the real router rather than called directly.
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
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
/// let server = axum_test::TestServer::new(router(state).await).unwrap();
/// let resp = server.post("/api/logout").await;
/// assert_eq!(resp.status_code(), axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn logout(session: Session) -> Result<axum::http::StatusCode, AppError> {
    session.flush().await.map_err(|_| AppError::Internal)?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

/// `POST /api/setup` body: first-admin creation.
///
/// # Examples
///
/// ```
/// use shadowcat::http::routes::SetupRequest;
///
/// let body: SetupRequest =
///     serde_json::from_str(r#"{"username":"admin","password":"pw"}"#).unwrap();
/// assert_eq!(body.username, "admin");
/// assert_eq!(body.token, None);
/// ```
#[derive(Deserialize)]
pub struct SetupRequest {
    /// First admin's username.
    pub username: String,
    /// First admin's password (hashed with Argon2 before storage).
    pub password: String,
    /// Setup token, when the policy requires one (`Config::setup_token_policy`).
    pub token: Option<String>,
}

/// First-run admin creation. Gated: 409 once initialized; 403 on token mismatch
/// when a token is required. Flips `initialized` so the gate opens.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use axum::Json;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::{setup, SetupRequest};
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let state = AppState {
///     repo,
///     config: std::sync::Arc::new(shadowcat::config::Config::default()),
///     setup_token: None,
///     initialized: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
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
/// let body = SetupRequest { username: "admin".into(), password: "pw-admin-12345".into(), token: None };
/// let result = setup(State(state), Json(body)).await;
/// assert_eq!(result.unwrap(), axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn setup(
    State(state): State<AppState>,
    Json(body): Json<SetupRequest>,
) -> Result<axum::http::StatusCode, AppError> {
    // Fast reject once initialized to avoid an Argon2 hash on a closed window;
    // the guarded insert below is the authoritative race-free gate.
    if state.initialized.load(Ordering::Relaxed) {
        return Err(AppError::Conflict("server already initialized".into()));
    }
    if let Some(expected) = &state.setup_token {
        let provided = body.token.as_deref().unwrap_or("");
        // Constant-time compare: the token guards the internet-exposed first-admin
        // window and that window stays open across failed attempts.
        if !bool::from(provided.as_bytes().ct_eq(expected.as_bytes())) {
            return Err(AppError::Forbidden);
        }
    }
    match create_admin(&state.repo, &body.username, &body.password, now_millis()).await? {
        Some(_) => {
            state.initialized.store(true, Ordering::Relaxed);
            Ok(axum::http::StatusCode::NO_CONTENT)
        }
        None => Err(AppError::Conflict("server already initialized".into())),
    }
}

// --- Account administration ---

/// Username policy for admin-created accounts: 3–32 characters drawn from
/// `[A-Za-z0-9._-]`. Constraining the identity space to ASCII is load-bearing,
/// not cosmetic: it makes SQLite's ASCII-only `NOCASE` uniqueness guard in
/// `create_user_unique` a complete case-fold, and it removes the whitespace and
/// Unicode-homoglyph variants that would otherwise let one account impersonate
/// another in a member roster or chat attribution.
const MIN_USERNAME_LEN: usize = 3;
/// Username length ceiling (roster/attribution display bound).
const MAX_USERNAME_LEN: usize = 32;
/// Floor on an admin-issued password. The server never stores plaintext, so
/// this only guards against trivially guessable seeded accounts.
const MIN_PASSWORD_LEN: usize = 8;
/// Floor on the password of a server-admin account (first-run setup, the configured
/// admin, and any create, change or reset that targets an admin). An admin can read
/// every world, so the account gets a longer floor than `MIN_PASSWORD_LEN`.
const MIN_ADMIN_PASSWORD_LEN: usize = 12;
/// Ceiling on the plaintext handed to Argon2. Hash cost grows with input past
/// the block size, so an unbounded password is a CPU amplification vector.
const MAX_PASSWORD_BYTES: usize = 256;

/// Normalize (trim) and validate a username against the account policy.
/// Applied at EVERY insertion path — `create_user` here, and `create_admin`
/// (which `/api/setup` and the headless `bootstrap_admin` both funnel through)
/// — so `create_user_unique`'s documented ASCII invariant holds for every row
/// in `users`. A non-ASCII first admin would not be case-folded by SQLite's
/// ASCII-only `NOCASE`, leaving a homoglyph account able to impersonate it.
pub(crate) fn validate_username(raw: &str) -> Result<String, AppError> {
    let name = raw.trim();
    if name.len() < MIN_USERNAME_LEN || name.len() > MAX_USERNAME_LEN {
        return Err(AppError::UnprocessableField {
            field: "username",
            message: format!("username must be {MIN_USERNAME_LEN}-{MAX_USERNAME_LEN} characters"),
        });
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(AppError::UnprocessableField {
            field: "username",
            message: "username may contain only letters, digits, '.', '_' and '-'".into(),
        });
    }
    Ok(name.to_owned())
}

/// Validate a plaintext password against the account policy (length floor/ceiling). Applied
/// at EVERY password-setting path — `create_user`, `reset_user_password`,
/// `change_own_password` and `create_admin` — so the routes can never drift on what password
/// is admissible (never fork a decision two call sites must agree on). `admin` is whether
/// the account is, or is being made, a server admin: it selects the 12-character floor
/// (`MIN_ADMIN_PASSWORD_LEN`) over the 8-character one (`MIN_PASSWORD_LEN`). A failure names
/// the `password` field.
pub(crate) fn validate_password_policy(password: &str, admin: bool) -> Result<(), AppError> {
    let floor = if admin {
        MIN_ADMIN_PASSWORD_LEN
    } else {
        MIN_PASSWORD_LEN
    };
    if password.len() < floor {
        return Err(AppError::UnprocessableField {
            field: "password",
            message: format!("password must be at least {floor} characters"),
        });
    }
    if password.len() > MAX_PASSWORD_BYTES {
        return Err(AppError::UnprocessableField {
            field: "password",
            message: format!("password must be at most {MAX_PASSWORD_BYTES} bytes"),
        });
    }
    Ok(())
}

/// `POST /api/users` body (admin-only route).
///
/// # Examples
///
/// ```
/// use shadowcat::http::routes::CreateUserRequest;
///
/// let body: CreateUserRequest =
///     serde_json::from_str(r#"{"username":"pl","password":"pw-player"}"#).unwrap();
/// assert_eq!(body.username, "pl");
/// assert_eq!(body.server_role, None);
/// ```
#[derive(Deserialize)]
pub struct CreateUserRequest {
    /// New account's username (validated length/uniqueness).
    pub username: String,
    /// New account's password (Argon2-hashed before storage).
    pub password: String,
    /// Server tier of the new account; omitted means `User`. Only an admin can
    /// reach this field at all (the `AdminUser` extractor runs before the body
    /// is deserialized), so admin-minting stays an admin-only capability.
    #[serde(default)]
    pub server_role: Option<ServerRole>,
}

/// An account as exposed to the admin surface. Carries no credential material:
/// the password hash is neither a field here nor selected by `list_users`.
///
/// # Examples
///
/// ```
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::http::routes::UserEntry;
///
/// let entry = UserEntry { id: uuid::Uuid::new_v4(), username: "gm".into(), server_role: ServerRole::User };
/// let value = serde_json::to_value(&entry).unwrap();
/// assert!(value.get("password_hash").is_none());
/// ```
#[derive(Serialize)]
pub struct UserEntry {
    /// Account id.
    pub id: Uuid,
    /// Account username.
    pub username: String,
    /// Server tier.
    pub server_role: ServerRole,
}

/// Create an account. Admin-only via the `AdminUser` extractor, which gates on
/// `ServerRole::Admin` alone — never on world role, which `permission_context`
/// would resolve to GM for an admin and which no world-tier grant can confer.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use axum::Json;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::{AdminUser, AuthUser};
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::{create_user, CreateUserRequest};
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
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
/// let admin = AdminUser(AuthUser { id: uuid::Uuid::new_v4(), username: "admin".into(), role: ServerRole::Admin });
/// let body = CreateUserRequest { username: "player1".into(), password: "pw-player".into(), server_role: None };
/// let entry = create_user(admin, State(state), Json(body)).await.unwrap();
/// assert_eq!(entry.0.username, "player1");
/// # }
/// ```
pub async fn create_user(
    _admin: AdminUser,
    State(state): State<AppState>,
    Json(body): Json<CreateUserRequest>,
) -> Result<Json<UserEntry>, AppError> {
    let username = validate_username(&body.username)?;
    let server_role = body.server_role.unwrap_or(ServerRole::User);
    validate_password_policy(&body.password, server_role == ServerRole::Admin)?;
    let hash = crate::auth::password::hash_password_async(body.password)
        .await
        .map_err(|_| AppError::Internal)?;
    // Guarded single-statement insert: a case-insensitive collision yields
    // `None` rather than a unique-constraint error surfacing as a 500.
    let id = state
        .repo
        .create_user_unique(&username, &hash, server_role, now_millis())
        .await?
        .ok_or_else(|| AppError::Conflict("username already taken".into()))?;
    Ok(Json(UserEntry {
        id,
        username,
        server_role,
    }))
}

/// Every account. Admin-only: a world GM manages world membership by username
/// and is deliberately never handed a server-wide user directory.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::{AdminUser, AuthUser};
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::list_users;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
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
/// let admin = AdminUser(AuthUser { id: uuid::Uuid::new_v4(), username: "admin".into(), role: ServerRole::Admin });
/// let users = list_users(admin, State(state)).await.unwrap();
/// assert_eq!(users.0.len(), 1);
/// # }
/// ```
pub async fn list_users(
    _admin: AdminUser,
    State(state): State<AppState>,
) -> Result<Json<Vec<UserEntry>>, AppError> {
    let users = state.repo.list_users().await?;
    Ok(Json(
        users
            .into_iter()
            .map(|(id, username, server_role)| UserEntry {
                id,
                username,
                server_role,
            })
            .collect(),
    ))
}

/// DELETE /api/users/{id} — server-admin only (`AdminUser`: server tier,
/// never a world-role check). Self-deletion is refused so the operation
/// never has to answer "who revokes the caller's own live session
/// mid-request" — another admin performs it; the in-tx last-admin guard
/// (repo) remains the structural backstop. After commit, live connections
/// are kicked across every room; the account's cookies died inside the same
/// transaction, so a reconnect fails authentication.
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
/// use shadowcat::http::routes::delete_user;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let admin_id = repo.create_user("admin", None, ServerRole::Admin, 0).await.unwrap();
/// let target = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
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
/// // `delete_user` also clears the caller's session-store row, so the
/// // `tower_sessions` table must exist first — the same migration the real
/// // router runs via its session layer.
/// let _ = shadowcat::http::router(state.clone()).await;
/// let admin_user = AdminUser(AuthUser { id: admin_id, username: "admin".into(), role: ServerRole::Admin });
/// let result = delete_user(admin_user, State(state), Path(target)).await;
/// assert_eq!(result.unwrap(), axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn delete_user(
    admin: AdminUser,
    State(state): State<AppState>,
    Path(target): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    if admin.0.id == target {
        return Err(AppError::Conflict("cannot delete your own account".into()));
    }
    state.repo.delete_user(target).await?;
    state.ws.rooms.evict_user(target);
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/users/{id}/password` body.
///
/// # Examples
///
/// ```
/// use shadowcat::http::routes::ResetPasswordRequest;
///
/// let body: ResetPasswordRequest = serde_json::from_str(r#"{"password":"a-new-password"}"#).unwrap();
/// assert_eq!(body.password, "a-new-password");
/// ```
#[derive(Deserialize)]
pub struct ResetPasswordRequest {
    /// The account's new plaintext password (Argon2-hashed before storage;
    /// checked against the same policy `create_user` applies).
    pub password: String,
}

/// POST /api/users/{id}/password — server-admin only (`AdminUser`, the same guard
/// `create_user` uses). Resets the target account's password and, in the same
/// transaction as the hash update, revokes every existing session for that account
/// (`SqliteRepository::set_user_password`) — the identical live-eviction reasoning
/// `delete_user` already documents (a surviving session would keep the OLD password's
/// authenticated state alive). Live WS connections are kicked via `state.ws.rooms.
/// evict_user`, the SAME call `delete_user`'s route makes, never a second eviction
/// mechanism. An admin resetting their OWN password is not special-cased: their own
/// sessions and live connections are evicted too, the same as any other target —
/// intended, since a password change invalidates every session for the account, self
/// included. Failure mapping is condition-specific, not uniform: an unknown target id is
/// `AppError::NotFound` (404, existence-hiding, matching `create_user`/`delete_user`'s own
/// routes); a password failing `validate_password_policy` is `AppError::Unprocessable`
/// (422); an Argon2 hashing failure is `AppError::Internal` (500).
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::{Path, State};
/// use axum::Json;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::{AdminUser, AuthUser};
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::{reset_user_password, ResetPasswordRequest};
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let admin_id = repo.create_user("admin", None, ServerRole::Admin, 0).await.unwrap();
/// let target = repo.create_user("gm", Some("old-hash"), ServerRole::User, 0).await.unwrap();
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
/// // `reset_user_password` also clears the target's session-store rows, so the
/// // `tower_sessions` table must exist first, same as `delete_user`'s own example.
/// let _ = shadowcat::http::router(state.clone()).await;
/// let admin_user = AdminUser(AuthUser { id: admin_id, username: "admin".into(), role: ServerRole::Admin });
/// let body = ResetPasswordRequest { password: "a-new-password".into() };
/// let result = reset_user_password(admin_user, State(state), Path(target), Json(body)).await;
/// assert_eq!(result.unwrap(), axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn reset_user_password(
    _admin: AdminUser,
    State(state): State<AppState>,
    Path(target): Path<Uuid>,
    Json(body): Json<ResetPasswordRequest>,
) -> Result<StatusCode, AppError> {
    // The target's tier picks the floor; an unknown id is the same `NotFound` that
    // `set_user_password` reports.
    let target_is_admin = state
        .repo
        .user_by_id(target)
        .await?
        .ok_or(AppError::NotFound)?
        .server_role
        == ServerRole::Admin;
    validate_password_policy(&body.password, target_is_admin)?;
    let hash = crate::auth::password::hash_password_async(body.password)
        .await
        .map_err(|_| AppError::Internal)?;
    state.repo.set_user_password(target, &hash).await?;
    state.ws.rooms.evict_user(target);
    Ok(StatusCode::NO_CONTENT)
}

/// Body of `POST /api/account/password`: the self-service change. Distinct from
/// `ResetPasswordRequest` (admin reset) because this route also requires the caller's
/// current password.
///
/// # Examples
///
/// ```
/// use shadowcat::http::routes::ChangePasswordRequest;
///
/// let body: ChangePasswordRequest =
///     serde_json::from_str(r#"{"current_password":"old-password","new_password":"a-new-password"}"#).unwrap();
/// assert_eq!(body.new_password, "a-new-password");
/// ```
#[derive(Deserialize)]
pub struct ChangePasswordRequest {
    /// The caller's current plaintext password, re-verified; a mismatch rejects the request.
    pub current_password: String,
    /// The new plaintext password, checked by `validate_password_policy` (the same policy
    /// `create_user` and `reset_user_password` apply).
    pub new_password: String,
}

/// POST /api/account/password — any authenticated account changes its OWN password.
/// There is no path parameter, so the target is always the caller and no cross-account
/// write surface exists. `current_password` is re-verified through the same
/// `verify_password_async` path `login` uses, exactly one Argon2 verify per call, so a
/// session stolen without the password cannot lock the real owner out. After the check the
/// route shares `validate_password_policy`, `SqliteRepository::set_user_password` (which
/// revokes every session for the account in the hash-update transaction) and
/// `evict_user` with `reset_user_password`; the caller's own session and live connections
/// end too, as for any password change. A wrong current password, or an account with no
/// stored credential, is a uniform `AppError::Unauthorized` (401); a new password failing
/// policy is `AppError::Unprocessable` (422). Each call first spends one unit of the
/// per-account `password_change:u:<uuid>` budget in `AuthThrottle`
/// (`PASSWORD_CHANGE_PER_MIN_PER_ACCOUNT` per minute, successes included, like `login`); an
/// exhausted budget is `AppError::TooManyRequests` (429) before any Argon2 verify.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use axum::Json;
/// use shadowcat::auth::password::hash_password;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::{change_own_password, ChangePasswordRequest};
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let hash = hash_password("old-password").unwrap();
/// let id = repo.create_user("gm", Some(&hash), ServerRole::User, 0).await.unwrap();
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
/// // The change also clears the account's session-store rows, so the `tower_sessions`
/// // table must exist first, same as `reset_user_password`'s own example.
/// let _ = shadowcat::http::router(state.clone()).await;
/// let user = AuthUser { id, username: "gm".into(), role: ServerRole::User };
/// let body = ChangePasswordRequest {
///     current_password: "old-password".into(),
///     new_password: "a-new-password".into(),
/// };
/// let result = change_own_password(user, State(state), Json(body)).await;
/// assert_eq!(result.unwrap(), axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn change_own_password(
    user: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<ChangePasswordRequest>,
) -> Result<StatusCode, AppError> {
    // Every attempt spends budget before any Argon2 work, as in `login`; an exhausted budget
    // is a 429 with no verify, so a stolen session cannot guess the current password.
    let throttle_key = format!("password_change:u:{}", user.id);
    if !state.auth_throttle.check(
        &throttle_key,
        now_millis(),
        crate::http::throttle::PASSWORD_CHANGE_PER_MIN_PER_ACCOUNT,
    ) {
        return Err(AppError::TooManyRequests("try again later".into()));
    }
    let record = state.repo.user_by_id(user.id).await?;
    // Exactly one Argon2 verify on every path, like `login`: a missing credential still pays
    // for a throwaway-hash verify so the cost does not depend on the account's state.
    let verify_target = record
        .as_ref()
        .and_then(|u| u.password_hash.as_deref())
        .map(str::to_owned)
        .unwrap_or_else(|| anti_enumeration_phc().to_owned());
    let verified = verify_password_async(body.current_password, verify_target).await;
    if !verified || record.is_none_or(|u| u.password_hash.is_none()) {
        return Err(AppError::Unauthorized);
    }
    validate_password_policy(&body.new_password, user.role == ServerRole::Admin)?;
    let hash = crate::auth::password::hash_password_async(body.new_password)
        .await
        .map_err(|_| AppError::Internal)?;
    state.repo.set_user_password(user.id, &hash).await?;
    state.ws.rooms.evict_user(user.id);
    Ok(StatusCode::NO_CONTENT)
}

// --- Worlds, membership, and documents ---

/// Run `ops` through the one authoritative write path for `world`, broadcasting
/// to live WS subscribers, and return the author's filtered view of the command.
pub(crate) async fn write_ops(
    state: &AppState,
    user: &AuthUser,
    world: Uuid,
    ops: Vec<Operation>,
) -> Result<Json<Command>, AppError> {
    let ctx = state
        .repo
        .permission_context(world, user.id, user.role)
        .await?;
    // Messages are server-authored via `SendMessage` only; reject
    // any client-authored message op before it reaches apply_intent.
    if crate::chat::ops_target_message(&ops) {
        return Err(AppError::Forbidden);
    }
    let room = state
        .ws
        .rooms
        .get_or_create(state.repo.as_ref(), world)
        .await?
        .ok_or(AppError::NotFound)?;
    // The session pause refuses these writes exactly as it refuses the same intent over the socket.
    if crate::ws::session_pause::writes_refused(&room, state.repo.as_ref(), &ctx, &ops).await {
        return Err(AppError::Conflict("the game is paused".into()));
    }
    let cmd = room
        .publish(
            state.repo.as_ref(),
            &ctx,
            ops,
            now_millis(),
            WriteOrigin::Client,
        )
        .await?;
    let filtered = filter_for_caller(state.repo.as_ref(), &room, &ctx, &cmd, None).await?;
    Ok(Json(filtered))
}

/// Whether `user` holds the server admin role, which acts as GM in every world whatever the
/// member rows say (`permission_context`). An unknown user is not an admin.
async fn is_server_admin(state: &AppState, user: Uuid) -> Result<bool, AppError> {
    Ok(state
        .repo
        .user_by_id(user)
        .await?
        .is_some_and(|u| u.server_role == ServerRole::Admin))
}

/// Resolve the caller's context and require world-GM authority (server admins
/// resolve to GM). Used to gate membership management and asset mutation.
pub(crate) async fn require_gm(
    state: &AppState,
    user: &AuthUser,
    world: Uuid,
) -> Result<PermissionContext, AppError> {
    let ctx = state
        .repo
        .permission_context(world, user.id, user.role)
        .await?;
    if ctx.world_role != WorldRole::Gm {
        return Err(AppError::Forbidden);
    }
    Ok(ctx)
}

/// `POST /api/worlds` body.
///
/// # Examples
///
/// ```
/// use shadowcat::http::routes::CreateWorldRequest;
///
/// let body: CreateWorldRequest = serde_json::from_str(r#"{"name":"Curse of Strahd"}"#).unwrap();
/// assert_eq!(body.name, "Curse of Strahd");
/// ```
#[derive(Deserialize)]
pub struct CreateWorldRequest {
    /// Display name for the new world.
    pub name: String,
}

/// A world the caller can access, with their effective role. The client's
/// world-select list item.
///
/// # Examples
///
/// ```
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::http::routes::WorldEntry;
///
/// let entry = WorldEntry { id: uuid::Uuid::new_v4(), name: "Curse of Strahd".into(), role: WorldRole::Gm };
/// let value = serde_json::to_value(&entry).unwrap();
/// assert_eq!(value["name"], "Curse of Strahd");
/// ```
#[derive(Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct WorldEntry {
    /// World id.
    pub id: Uuid,
    /// World display name.
    pub name: String,
    /// The caller's effective role in it (admin sees all worlds as GM).
    pub role: WorldRole,
}

/// Worlds the authenticated caller may access.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::list_worlds;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// repo.create_world_owned("test", gm, 0).await.unwrap();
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
/// let worlds = list_worlds(user, State(state)).await.unwrap();
/// assert_eq!(worlds.0.len(), 1);
/// # }
/// ```
pub async fn list_worlds(
    user: AuthUser,
    State(state): State<AppState>,
) -> Result<Json<Vec<WorldEntry>>, AppError> {
    let worlds = state.repo.worlds_for_user(user.id, user.role).await?;
    Ok(Json(
        worlds
            .into_iter()
            .map(|(w, role)| WorldEntry {
                id: w.id,
                name: w.name,
                role,
            })
            .collect(),
    ))
}

/// Any authenticated user may create a world; the creator is seated as its GM. Throttled
/// per-account via `AppState.auth_throttle` (`throttle::WORLD_CREATE_PER_MIN_PER_ACCOUNT`,
/// overridable via `Config.world_create_per_min_per_account` exactly like `login`'s
/// `Config.login_per_min_per_identity` — the same sliding-window limiter the login/invite
/// endpoints share) — `AuthThrottle::check` rejects with `AppError::TooManyRequests` before
/// any world row is created.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use axum::Json;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::{create_world, CreateWorldRequest};
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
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
/// let body = CreateWorldRequest { name: "Curse of Strahd".into() };
/// let world = create_world(user, State(state), Json(body)).await.unwrap();
/// assert_eq!(world.0.name, "Curse of Strahd");
/// # }
/// ```
pub async fn create_world(
    user: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateWorldRequest>,
) -> Result<Json<World>, AppError> {
    use crate::http::throttle::WORLD_CREATE_PER_MIN_PER_ACCOUNT;
    let per_account = state
        .config
        .world_create_per_min_per_account
        .unwrap_or(WORLD_CREATE_PER_MIN_PER_ACCOUNT);
    let key = format!("world_create:u:{}", user.id);
    if !state.auth_throttle.check(&key, now_millis(), per_account) {
        return Err(AppError::TooManyRequests(
            "too many worlds created; try again later".to_string(),
        ));
    }
    let world = state
        .repo
        .create_world_owned(&body.name, user.id, now_millis())
        .await?;
    // Server-side config seed: every config singleton exists from the world's
    // first instant, authored by the creator (just seated as GM). A brand-new
    // world has no enabled modules, so the system layer is the empty default
    // and no module scan is needed.
    let ops = crate::data::world_seed::missing_config_ops(&[], world.id, None, now_millis());
    let ctx = crate::data::membership::PermissionContext {
        user_id: user.id,
        world_role: crate::data::document::WorldRole::Gm,
    };
    state
        .repo
        .apply_intent(
            &ctx,
            world.id,
            ops,
            now_millis(),
            crate::data::command::WriteOrigin::ConfigSeed,
        )
        .await?;
    Ok(Json(world))
}

/// DELETE /api/worlds/{id} — server admin or that world's GM (`require_gm`
/// resolves admins to GM; one symbol, no authz fork). Ordering: tombstone +
/// evict the live room FIRST (no new joins, existing connections get a
/// terminal frame), then one DB transaction, then the asset directory —
/// delete convention: rows first, files second, so a crash orphans files on
/// disk rather than leaving a live world missing them. The barrier read side
/// spans the commit + dir removal so the audio sweep never writes into a half-removed world.
///
/// # Examples
///
/// ```no_run
/// # #[tokio::main] async fn main() {
/// use axum::extract::{Path, State};
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::delete_world;
/// use shadowcat::http::AppState;
///
/// // `no_run`: removes the world's real assets directory tree from disk.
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
/// let result = delete_world(user, State(state), Path(world.id)).await;
/// assert_eq!(result.unwrap(), axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn delete_world(
    user: AuthUser,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    require_gm(&state, &user, world).await?;
    let room = state.ws.rooms.begin_delete(world);
    if let Some(room) = &room {
        room.evict_all();
    }
    // Everything below must lift the tombstone on the way out.
    let result = async {
        let _read_permit = state.write_barrier.read().await;
        state.repo.delete_world(world).await?;
        let dir = state.config.assets_path().join(world.to_string());
        // `discard` treats a missing directory as already gone.
        if let Err(e) = state.trash.discard(&dir).await {
            tracing::warn!(?e, %world, "world asset dir trash move failed after row delete")
        }
        if let Some(store) = state.ws.rooms.checkpoints() {
            if let Err(e) = store.discard_world(world).await {
                tracing::warn!(?e, %world, "world backups trash move failed after row delete")
            }
        }
        Ok::<(), AppError>(())
    }
    .await;
    state.ws.rooms.finish_delete(world);
    result?;
    Ok(StatusCode::NO_CONTENT)
}

/// A roster row of `GET /api/worlds/{id}/members`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::http::routes::MemberEntry;
///
/// let entry = MemberEntry {
///     user: uuid::Uuid::new_v4(),
///     username: "pl".into(),
///     role: WorldRole::Player,
///     colour: Some("#336699".into()),
///     pronouns: None,
///     has_avatar: false,
/// };
/// let value = serde_json::to_value(&entry).unwrap();
/// assert_eq!(value["username"], "pl");
/// assert_eq!(value["colour"], "#336699");
/// ```
#[derive(Serialize, schemars::JsonSchema)]
pub struct MemberEntry {
    /// Member's user id.
    pub user: Uuid,
    /// Member's username (chat/GM UI name resolution).
    pub username: String,
    /// Member's world role.
    pub role: WorldRole,
    /// Account colour accent as `#rrggbb`, or `null` when unset.
    pub colour: Option<String>,
    /// Account pronouns, or `null` when unset.
    pub pronouns: Option<String>,
    /// Whether the account has an avatar; the client builds the avatar URL from this flag, the
    /// world and the user, so the roster payload never embeds bytes.
    pub has_avatar: bool,
}

/// List the world's roster. Any member may call it (chat resolves user ids to
/// names); non-members get 403 Forbidden — the world id is caller-supplied, so
/// a membership denial leaks nothing (contrast `by_id_not_found`'s by-id
/// routes, where 403-vs-404 would confirm existence).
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
/// use shadowcat::http::routes::list_members;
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
/// let members = list_members(caller, State(state), Path(world.id)).await.unwrap();
/// assert_eq!(members.0.len(), 1);
/// # }
/// ```
pub async fn list_members(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
) -> Result<Json<Vec<MemberEntry>>, AppError> {
    // Any world member may list the roster: the chat card resolves user ids
    // to usernames for every viewer (author names, whisper recipient
    // labels), and a table's roster is inherently visible in shared play.
    // `permission_context` rejects non-members (Forbidden) — server admins
    // resolve to GM.
    state
        .repo
        .permission_context(world, user.id, user.role)
        .await?;
    let members = state.repo.list_members(world).await?;
    Ok(Json(
        members
            .into_iter()
            .map(|m| MemberEntry {
                user: m.user,
                username: m.username,
                role: m.role,
                colour: m.colour,
                pronouns: m.pronouns,
                has_avatar: m.has_avatar,
            })
            .collect(),
    ))
}

/// Longest account pronouns text, in characters (display bound, like `MAX_USERNAME_LEN`).
const MAX_PRONOUNS_CHARS: usize = 32;
/// Largest accepted avatar upload, in bytes. An avatar is a small fixed class of upload (the
/// client resizes to a small square first), so this is independent of `upload_max_bytes`.
pub const MAX_AVATAR_BYTES: usize = 128 * 1024;
/// The only avatar content types: the sniffed type must be one of these.
const AVATAR_CONTENT_TYPES: [&str; 3] = ["image/png", "image/jpeg", "image/webp"];

/// Normalize and validate account pronouns: trimmed, at most `MAX_PRONOUNS_CHARS` characters,
/// no control characters. Free display text (unlike a username), so any printable character is
/// admissible. A blank value reads as "not set" and yields `None`.
///
/// # Examples
///
/// ```
/// use shadowcat::http::routes::validate_pronouns;
///
/// assert_eq!(validate_pronouns("  they/them ").unwrap().as_deref(), Some("they/them"));
/// assert_eq!(validate_pronouns("   ").unwrap(), None);
/// assert!(validate_pronouns(&"x".repeat(33)).is_err());
/// ```
pub fn validate_pronouns(raw: &str) -> Result<Option<String>, AppError> {
    let text = raw.trim();
    if text.is_empty() {
        return Ok(None);
    }
    if text.chars().count() > MAX_PRONOUNS_CHARS {
        return Err(AppError::Unprocessable(format!(
            "pronouns must be at most {MAX_PRONOUNS_CHARS} characters"
        )));
    }
    if text.chars().any(char::is_control) {
        return Err(AppError::Unprocessable(
            "pronouns may not contain control characters".into(),
        ));
    }
    Ok(Some(text.to_owned()))
}

/// Body of `PUT /api/account/profile`. Both fields are replaced together; `null` clears one.
///
/// # Examples
///
/// ```
/// use shadowcat::http::routes::ProfileRequest;
///
/// let body: ProfileRequest =
///     serde_json::from_str(r##"{"colour":"#336699","pronouns":null}"##).unwrap();
/// assert_eq!(body.colour.as_deref(), Some("#336699"));
/// ```
#[derive(Deserialize)]
pub struct ProfileRequest {
    /// Colour accent as `#rrggbb` (`validate_hex_color`, the shape every colour field shares),
    /// or `null` to clear.
    pub colour: Option<String>,
    /// Pronouns text (`validate_pronouns`), or `null` to clear.
    pub pronouns: Option<String>,
}

/// PUT /api/account/profile — any authenticated account sets its OWN colour and pronouns.
/// There is no path parameter, so the target is always the caller. The colour goes through the
/// shared `validate_hex_color` and an invalid value is `AppError::Unprocessable` (422).
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use axum::Json;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::{put_profile, ProfileRequest};
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let id = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let state = AppState {
///     repo: repo.clone(),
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
/// let user = AuthUser { id, username: "gm".into(), role: ServerRole::User };
/// let body = ProfileRequest { colour: Some("#336699".into()), pronouns: Some("she/her".into()) };
/// let status = put_profile(user, State(state), Json(body)).await.unwrap();
/// assert_eq!(status, axum::http::StatusCode::NO_CONTENT);
/// let record = repo.user_by_id(id).await.unwrap().unwrap();
/// assert_eq!(record.colour.as_deref(), Some("#336699"));
/// # }
/// ```
pub async fn put_profile(
    user: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<ProfileRequest>,
) -> Result<StatusCode, AppError> {
    if let Some(colour) = body.colour.as_deref() {
        crate::data::engine::geometry::validate_hex_color(colour)
            .map_err(AppError::Unprocessable)?;
    }
    let pronouns = match body.pronouns.as_deref() {
        Some(raw) => validate_pronouns(raw)?,
        None => None,
    };
    state
        .repo
        .set_profile(user.id, body.colour.as_deref(), pronouns.as_deref())
        .await?;
    state
        .ws
        .rooms
        .broadcast_member_profile(state.repo.as_ref(), user.id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// PUT /api/account/avatar — any authenticated account sets its OWN avatar from the raw request
/// body. The route layer caps the body at `MAX_AVATAR_BYTES` (413 beyond it, before this
/// handler runs). The content type is sniffed from the bytes with `detect_image_type`, never
/// taken from the request, and must be PNG, JPEG or WebP; the bytes must then decode under
/// the asset pipeline's decode bound (`check_decodable`), so a decompression bomb is refused
/// before it is stored. Either failure is `AppError::Unprocessable` (422). The avatar lives on
/// the `users` row, not in the per-world asset store, so one avatar serves every world the
/// account belongs to.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::body::Bytes;
/// use axum::extract::State;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::put_avatar;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let id = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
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
/// let user = AuthUser { id, username: "gm".into(), role: ServerRole::User };
/// // Not an image: refused with 422.
/// assert!(put_avatar(user, State(state), Bytes::from_static(b"not an image")).await.is_err());
/// # }
/// ```
pub async fn put_avatar(
    user: AuthUser,
    State(state): State<AppState>,
    body: axum::body::Bytes,
) -> Result<StatusCode, AppError> {
    let content_type = crate::http::assets::detect_image_type(&body)
        .filter(|t| AVATAR_CONTENT_TYPES.contains(t))
        .ok_or_else(|| {
            AppError::Unprocessable("avatar must be a PNG, JPEG or WebP image".into())
        })?;
    let probe = body.clone();
    tokio::task::spawn_blocking(move || crate::data::asset::process::check_decodable(&probe))
        .await
        .map_err(|_| AppError::Internal)?
        .map_err(|e| AppError::Unprocessable(format!("avatar image cannot be decoded: {e}")))?;
    state
        .repo
        .set_avatar(user.id, Some((&body, content_type)))
        .await?;
    state
        .ws
        .rooms
        .broadcast_member_profile(state.repo.as_ref(), user.id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// DELETE /api/account/avatar — clears the caller's OWN avatar. Idempotent: clearing an absent
/// avatar is also 204.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::delete_avatar;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let id = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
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
/// let user = AuthUser { id, username: "gm".into(), role: ServerRole::User };
/// let status = delete_avatar(user, State(state)).await.unwrap();
/// assert_eq!(status, axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn delete_avatar(
    user: AuthUser,
    State(state): State<AppState>,
) -> Result<StatusCode, AppError> {
    state.repo.set_avatar(user.id, None).await?;
    state
        .ws
        .rooms
        .broadcast_member_profile(state.repo.as_ref(), user.id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// GET /api/worlds/{id}/members/{user}/avatar — a member's avatar bytes. Scoped under the world
/// route family so the roster's own visibility boundary applies: the caller must be a member of
/// the world (`permission_context`, 403 otherwise) AND the target must also be a member of that
/// world, else 404 — the same answer as "no avatar", so the route cannot be used to learn which
/// accounts share a world with someone else. The stored sniffed content type is served with
/// `nosniff`; `no-cache` makes a changed avatar visible on the next load.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::{Path, State};
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::get_member_avatar;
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
/// // The GM is a member but has set no avatar: 404.
/// assert!(get_member_avatar(user, State(state), Path((world.id, gm))).await.is_err());
/// # }
/// ```
pub async fn get_member_avatar(
    user: AuthUser,
    State(state): State<AppState>,
    Path((world, target)): Path<(Uuid, Uuid)>,
) -> Result<axum::response::Response, AppError> {
    use axum::response::IntoResponse;
    state
        .repo
        .permission_context(world, user.id, user.role)
        .await?;
    if state.repo.member_role(world, target).await?.is_none() {
        return Err(AppError::NotFound);
    }
    let (bytes, content_type) = state
        .repo
        .avatar_for(target)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok((
        [
            (axum::http::header::CONTENT_TYPE, content_type),
            (
                axum::http::header::X_CONTENT_TYPE_OPTIONS,
                "nosniff".to_owned(),
            ),
            (
                axum::http::header::CACHE_CONTROL,
                "private, no-cache".to_owned(),
            ),
        ],
        bytes,
    )
        .into_response())
}

/// Identifies the target of a membership write.
///
/// The target is a user id the caller already holds — there is deliberately no
/// by-name form. Naming an arbitrary account would make this route a
/// username-existence oracle (seating on a hit is observable through
/// `list_members`), and `create_world` is open to every authenticated account,
/// so "GM-only" would bound nothing. Seating a stranger goes through
/// `create_invite`/`accept_invite`, where the invited user redeems from their
/// own session.
///
/// `role` is a [`WorldRole`] — a closed enum of `gm`/`player`/`spectator`. No
/// server-tier value is representable here, so this GM-reachable route cannot
/// express, let alone grant, a `ServerRole`.
///
/// # Examples
///
/// ```
/// use shadowcat::http::routes::AddMemberRequest;
///
/// let body: AddMemberRequest = serde_json::from_str(&format!(
///     r#"{{"user":"{}","role":"player"}}"#,
///     uuid::Uuid::nil()
/// ))
/// .unwrap();
/// assert_eq!(body.user, uuid::Uuid::nil());
/// ```
#[derive(Deserialize, schemars::JsonSchema)]
pub struct AddMemberRequest {
    /// The account to seat.
    pub user: Uuid,
    /// Their world role (a `WorldRole` — no server tier is representable).
    pub role: WorldRole,
}

/// Add a member or change an existing member's role (idempotent upsert).
/// `world_members.user_id` is a foreign key, so an unknown target must reject
/// as a 404 rather than surfacing as a constraint violation (a 500) —
/// `upsert_member` proves existence atomically with the write, so a user
/// deleted mid-request cannot resurface the FK path.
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
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::{add_member, AddMemberRequest};
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let pl = repo.create_user("pl", None, ServerRole::User, 0).await.unwrap();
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
/// let body = AddMemberRequest { user: pl, role: WorldRole::Player };
/// let result = add_member(caller, State(state), Path(world.id), Json(body)).await;
/// assert_eq!(result.unwrap(), axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn add_member(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
    Json(body): Json<AddMemberRequest>,
) -> Result<StatusCode, AppError> {
    require_gm(&state, &user, world).await?;
    let before = state.repo.member_role(world, body.user).await?;
    let acts_as_admin = is_server_admin(&state, body.user).await?;
    state
        .repo
        .upsert_member(world, body.user, body.role)
        .await?;
    // An open connection keeps the role it connected with, so a changed role closes it; saving
    // the role a member already has changes nothing and leaves them connected. A server admin
    // acts as GM in every world whatever their member row says (`permission_context`), so editing
    // the row changes nothing for them and leaves them connected too. Every read that can fail
    // happens before the save: nothing that can fail or wait stands between the saved role and
    // the cut-off.
    if !acts_as_admin && before != Some(body.role) {
        state
            .ws
            .rooms
            .evict_member(world, body.user, EvictionReason::RoleChanged);
    }
    // The seat is committed; a failed announcement must not report the seating as failed. The
    // member then appears for connected clients at their next `Welcome`.
    if let Err(e) = state
        .ws
        .rooms
        .announce_member_seated(state.repo.as_ref(), world, body.user)
        .await
    {
        tracing::warn!(?e, %world, user = %body.user, "member seated announcement failed");
    }
    Ok(StatusCode::NO_CONTENT)
}

// --- World invites ---

/// Lifetime of a minted invite. An unredeemed code stops working after this
/// even if the GM forgets it exists — a bearer credential must not be
/// perpetual.
const INVITE_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;
/// Live (unconsumed, unrevoked, unexpired) invites a single world may hold.
/// Bounds table growth from a GM minting in a loop; far above any real table.
const MAX_ACTIVE_INVITES_PER_WORLD: i64 = 64;

/// `POST /api/worlds/{id}/invites` body (GM-only route).
///
/// # Examples
///
/// ```
/// use shadowcat::http::routes::CreateInviteRequest;
///
/// let body: CreateInviteRequest = serde_json::from_str(r#"{"role":"player"}"#).unwrap();
/// assert_eq!(body.role, shadowcat::data::document::WorldRole::Player);
/// ```
#[derive(Deserialize, schemars::JsonSchema)]
pub struct CreateInviteRequest {
    /// The world role the redeemer is seated at. A [`WorldRole`], so no
    /// server tier is representable — an invite can never confer a `ServerRole`.
    pub role: WorldRole,
}

/// A freshly minted invite. `code` is the bearer credential and appears here
/// once and nowhere else: the server stores only a hash of its secret half, so
/// it cannot be re-read from the listing or recovered from the database.
///
/// # Examples
///
/// ```
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::http::routes::MintedInvite;
///
/// let invite = MintedInvite {
///     id: uuid::Uuid::new_v4(),
///     code: "abc123".into(),
///     role: WorldRole::Player,
///     expires_at: 1_700_000_000_000,
/// };
/// let value = serde_json::to_value(&invite).unwrap();
/// assert_eq!(value["code"], "abc123");
/// ```
#[derive(Serialize, schemars::JsonSchema)]
pub struct MintedInvite {
    /// Invite id (the code's selector half).
    pub id: Uuid,
    /// The bearer code — shown once here, stored only as a hash.
    pub code: String,
    /// Role the redeemer is seated at.
    pub role: WorldRole,
    /// Expiry, Unix epoch milliseconds.
    pub expires_at: i64,
}

/// An invite as the minting GM's listing sees it. Carries no credential
/// material — neither the code nor its hash is a field here.
///
/// # Examples
///
/// ```
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::http::routes::InviteEntry;
///
/// let entry = InviteEntry {
///     id: uuid::Uuid::new_v4(),
///     role: WorldRole::Player,
///     created_at: 0,
///     expires_at: 1_700_000_000_000,
///     revoked_at: None,
///     consumed_at: None,
/// };
/// let value = serde_json::to_value(&entry).unwrap();
/// assert!(value.get("code").is_none());
/// ```
#[derive(Serialize, schemars::JsonSchema)]
pub struct InviteEntry {
    /// Invite id.
    pub id: Uuid,
    /// Role it seats at.
    pub role: WorldRole,
    /// Mint time, Unix epoch milliseconds.
    pub created_at: i64,
    /// Expiry, Unix epoch milliseconds.
    pub expires_at: i64,
    /// Set when revoked (listing context only; the redemption gate lives in
    /// `consume_invite`'s guarded UPDATE).
    pub revoked_at: Option<i64>,
    /// Set when redeemed (listing context only).
    pub consumed_at: Option<i64>,
}

impl From<crate::data::sqlite::InviteRecord> for InviteEntry {
    fn from(r: crate::data::sqlite::InviteRecord) -> Self {
        InviteEntry {
            id: r.id,
            role: r.role,
            created_at: r.created_at,
            expires_at: r.expires_at,
            revoked_at: r.revoked_at,
            consumed_at: r.consumed_at,
        }
    }
}

/// Mint a single-use invite for this world. GM of THIS world only.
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
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::{create_invite, CreateInviteRequest};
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
/// let body = CreateInviteRequest { role: WorldRole::Player };
/// let minted = create_invite(caller, State(state), Path(world.id), Json(body)).await.unwrap();
/// assert!(!minted.0.code.is_empty());
/// # }
/// ```
pub async fn create_invite(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
    Json(body): Json<CreateInviteRequest>,
) -> Result<Json<MintedInvite>, AppError> {
    require_gm(&state, &user, world).await?;
    let minted = crate::auth::invite::mint().map_err(|_| AppError::Internal)?;
    let now = now_millis();
    let expires_at = now.saturating_add(INVITE_TTL_MS);
    let stored = state
        .repo
        .create_invite(
            crate::data::sqlite::NewInvite {
                id: minted.id,
                world,
                secret_hash: &minted.secret_hash,
                role: body.role,
                created_by: user.id,
                now,
                expires_at,
            },
            MAX_ACTIVE_INVITES_PER_WORLD,
        )
        .await?;
    if !stored {
        return Err(AppError::Conflict(format!(
            "too many active invites (max {MAX_ACTIVE_INVITES_PER_WORLD}); revoke one first"
        )));
    }
    Ok(Json(MintedInvite {
        id: minted.id,
        code: minted.code,
        role: body.role,
        expires_at,
    }))
}

/// This world's invites. GM of THIS world only; codes are not recoverable here.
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
/// use shadowcat::http::routes::list_invites;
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
/// let invites = list_invites(caller, State(state), Path(world.id)).await.unwrap();
/// assert!(invites.0.is_empty());
/// # }
/// ```
pub async fn list_invites(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
) -> Result<Json<Vec<InviteEntry>>, AppError> {
    require_gm(&state, &user, world).await?;
    let invites = state.repo.list_invites(world).await?;
    Ok(Json(invites.into_iter().map(InviteEntry::from).collect()))
}

/// Revoke an invite, effective immediately (redemption re-checks revocation in
/// its consume statement). GM of THIS world only, and the revoke is scoped to
/// the world in SQL — a GM of another world gets the same 404 for an id that
/// exists elsewhere as for one that exists nowhere.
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
/// use shadowcat::http::routes::revoke_invite;
/// use shadowcat::http::AppState;
/// use shadowcat::http::error::AppError;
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
/// let result = revoke_invite(caller, State(state), Path((world.id, uuid::Uuid::new_v4()))).await;
/// assert!(matches!(result, Err(AppError::NotFound)));
/// # }
/// ```
pub async fn revoke_invite(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path((world, code_id)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, AppError> {
    require_gm(&state, &user, world).await?;
    if !state
        .repo
        .revoke_invite(world, code_id, now_millis())
        .await?
    {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/invites/accept` body.
///
/// # Examples
///
/// ```
/// use shadowcat::http::routes::AcceptInviteRequest;
///
/// let body: AcceptInviteRequest = serde_json::from_str(r#"{"code":"abc123"}"#).unwrap();
/// assert_eq!(body.code, "abc123");
/// ```
#[derive(Deserialize)]
pub struct AcceptInviteRequest {
    /// The bearer code. Carried in the BODY, never the path: a request line is
    /// recorded by `TraceLayer`'s span (`uri`, at DEBUG), browser history,
    /// `Referer`, and proxy access logs, none of which this credential may
    /// reach in plaintext — it is hashed at rest for the same reason.
    pub code: String,
}

/// Redeem an invite: seat the CALLER into the invite's world at the invite's
/// role. Any authenticated user; the code is the only authorization.
///
/// Every rejection — malformed, unknown, wrong secret, expired, revoked,
/// already consumed — returns exactly `AppError::NotFound` after exactly one
/// Argon2 verify, so the failures are indistinguishable by status, body, or
/// timing. Nothing about a world the caller holds no valid code for is
/// disclosed: the world's identity is read inside the consume transaction and
/// returned only on success.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::State;
/// use axum::Json;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::{accept_invite, AcceptInviteRequest};
/// use shadowcat::http::throttle::ClientIp;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let pl = repo.create_user("pl", None, ServerRole::User, 0).await.unwrap();
/// let world = repo.create_world_owned("test", gm, 0).await.unwrap();
/// let minted = shadowcat::auth::invite::mint().unwrap();
/// repo.create_invite(
///     shadowcat::data::sqlite::NewInvite {
///         id: minted.id,
///         world: world.id,
///         secret_hash: &minted.secret_hash,
///         role: WorldRole::Player,
///         created_by: gm,
///         now: 0,
///         expires_at: i64::MAX,
///     },
///     64,
/// )
/// .await
/// .unwrap();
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
/// let user = AuthUser { id: pl, username: "pl".into(), role: ServerRole::User };
/// let body = AcceptInviteRequest { code: minted.code };
/// let entry = accept_invite(user, State(state), ClientIp(None), Json(body)).await.unwrap();
/// assert_eq!(entry.0.id, world.id);
/// # }
/// ```
pub async fn accept_invite(
    user: AuthUser,
    State(state): State<AppState>,
    ip: crate::http::throttle::ClientIp,
    Json(body): Json<AcceptInviteRequest>,
) -> Result<Json<WorldEntry>, AppError> {
    use crate::auth::invite;
    use crate::http::throttle::{INVITE_PER_MIN_PER_ACCOUNT, INVITE_PER_MIN_PER_IP};
    let now = now_millis();
    let per_account = state
        .config
        .invite_per_min_per_account
        .unwrap_or(INVITE_PER_MIN_PER_ACCOUNT);
    let per_ip = state
        .config
        .invite_per_min_per_ip
        .unwrap_or(INVITE_PER_MIN_PER_IP);
    let ip_ok = match ip.0 {
        Some(addr) => state
            .auth_throttle
            .check(&format!("invite:ip:{addr}"), now, per_ip),
        None => true,
    };
    if !ip_ok
        || !state
            .auth_throttle
            .check(&format!("invite:u:{}", user.id), now, per_account)
    {
        return Err(AppError::TooManyRequests("try again later".into()));
    }

    let code = body.code;
    let parsed = invite::parse(&code);
    let record = match parsed {
        Some((id, _)) => state.repo.invite_by_id(id).await?,
        None => None,
    };
    // Exactly one verify on every path — against the stored hash when a row
    // was found, else a throwaway hash — mirroring `anti_enumeration_phc` on
    // the login path.
    let (secret, target) = match (&parsed, &record) {
        (Some((_, secret)), Some(rec)) => (secret.clone(), rec.secret_hash.clone()),
        _ => (
            invite::DUMMY_SECRET.to_owned(),
            invite::dummy_phc().to_owned(),
        ),
    };
    let verified = verify_password_async(secret, target).await;

    let Some(rec) = record.filter(|_| verified) else {
        return Err(AppError::NotFound);
    };
    // Expiry, revocation, and single-use are decided HERE, by one guarded
    // statement — never by a preceding read of `rec` (that would be both a
    // TOCTOU double-seat and a second, distinguishable failure shape). The
    // world's name comes back from inside the same transaction: reading it
    // afterwards could 404 on an already-burned invite, reporting the uniform
    // failure for a redemption that in fact succeeded.
    let Some(seated) = state
        .repo
        .consume_invite(rec.id, user.id, now_millis())
        .await?
    else {
        return Err(AppError::NotFound);
    };
    // The invite is already burned; a failed announcement must not report the redemption as
    // failed. The member then appears for connected clients at their next `Welcome`.
    if let Err(e) = state
        .ws
        .rooms
        .announce_member_seated(state.repo.as_ref(), seated.world, user.id)
        .await
    {
        tracing::warn!(?e, world = %seated.world, user = %user.id, "member seated announcement failed");
    }
    Ok(Json(WorldEntry {
        id: seated.world,
        name: seated.world_name,
        role: seated.role,
    }))
}

/// Unseat a member. GM-only (`require_gm`); refuses to remove the last GM
/// (surfaces the repository's Conflict).
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::{Path, State};
/// use shadowcat::agent::auth::Caller;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::remove_member;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let pl = repo.create_user("pl", None, ServerRole::User, 0).await.unwrap();
/// let world = repo.create_world_owned("test", gm, 0).await.unwrap();
/// repo.upsert_member(world.id, pl, WorldRole::Player).await.unwrap();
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
/// let result = remove_member(caller, State(state), Path((world.id, pl))).await;
/// assert_eq!(result.unwrap(), axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn remove_member(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path((world, target)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, AppError> {
    require_gm(&state, &user, world).await?;
    let acts_as_admin = is_server_admin(&state, target).await?;
    state.repo.remove_member(world, target).await?;
    // A server admin acts as GM in every world whatever their member row says, so removing the
    // row changes nothing for them: no message and no cut-off.
    if !acts_as_admin {
        state
            .ws
            .rooms
            .evict_member(world, target, EvictionReason::Removed);
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Create a document over HTTP: same authoritative write path as a WS intent
/// (`write_ops` -> `apply_intent`), same authz and validation.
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
/// use shadowcat::data::document::{Document, PermissionSet, Scope};
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::create_document;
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
/// let doc = Document {
///     id: uuid::Uuid::new_v4(),
///     scope: Scope::World { world_id: world.id },
///     doc_type: "actor".into(),
///     schema_version: 1,
///     name: Some("Player Dragon".into()),
///     source: None,
///     base: None,
///     owner: Some(gm),
///     permissions: PermissionSet::default(),
///     embedded: Default::default(),
///     parent_id: None,
///     engine: Some(serde_json::json!({
///         "displayName": "Player Dragon",
///         "visual": { "kind": "image", "asset": "77777777-7777-7777-7777-777777777777" },
///         "size": { "w": 1.0, "h": 1.0 },
///         "shape": "square",
///         "faction": null,
///         "conditions": [],
///         "prototype": true
///     })),
///     system: serde_json::json!({}),
///     created_at: 0,
///     updated_at: 0,
/// };
/// let cmd = create_document(caller, State(state), Path(world.id), Json(doc)).await.unwrap();
/// assert_eq!(cmd.0.ops.len(), 1);
/// # }
/// ```
pub async fn create_document(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
    Json(doc): Json<Document>,
) -> Result<Json<Command>, AppError> {
    write_ops(&state, &user, world, vec![Operation::Create { doc }]).await
}

/// Query string of `GET /api/worlds/{id}/documents`.
///
/// # Examples
///
/// ```
/// use shadowcat::http::routes::DocQuery;
///
/// let q: DocQuery = serde_json::from_str(r#"{"type":"actor"}"#).unwrap();
/// assert_eq!(q.r#type, "actor");
/// ```
#[derive(Deserialize)]
pub struct DocQuery {
    /// The doc_type to list.
    pub r#type: String,
}

/// List documents of one type, per-recipient filtered (READ-gated per doc,
/// properties redacted via `filter_properties`; tokens join effective owners).
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::{Path, Query, State};
/// use shadowcat::agent::auth::Caller;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::{list_documents, DocQuery};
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
/// let q = DocQuery { r#type: "actor".into() };
/// let docs = list_documents(caller, State(state), Path(world.id), Query(q)).await.unwrap();
/// assert!(docs.0.is_empty());
/// # }
/// ```
pub async fn list_documents(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
    Query(q): Query<DocQuery>,
) -> Result<Json<Vec<Document>>, AppError> {
    let ctx = state
        .repo
        .permission_context(world, user.id, user.role)
        .await?;
    let world_defaults = state.repo.world_cap_defaults(world).await?;
    // Every result shares `q.type`, so resolve the type-scoped grants once.
    let world_grants = world_defaults.grants_for(&q.r#type);
    let docs = state.repo.query_documents(world, &q.r#type).await?;
    // One batched actor fetch when listing tokens; the per-doc join is then
    // in-memory (token_actor_link returns None for every other doc_type, so the
    // map is simply unused there).
    let actors: std::collections::HashMap<Uuid, Document> = if q.r#type == "token" {
        state
            .repo
            .query_documents(world, "actor")
            .await?
            .into_iter()
            .map(|a| (a.id, a))
            .collect()
    } else {
        std::collections::HashMap::new()
    };
    let visible = docs
        .into_iter()
        .filter_map(|d| {
            let owner = crate::data::permission::effective_owner_via(&d, &|id| actors.get(id));
            let access =
                resolve_access_world(ctx.user_id, ctx.world_role, &d, &world_grants, owner);
            if !access.has(cap::READ) {
                return None;
            }
            match filter_properties(&d, &access) {
                Ok(filtered) => Some(filtered),
                Err(e) => {
                    tracing::warn!(doc_id = %d.id, error = %e, "omitting document from list");
                    None
                }
            }
        })
        .collect();
    Ok(Json(visible))
}

/// `GET /api/worlds/{id}/snapshot` response: every document the caller can currently see,
/// per-recipient filtered exactly like `list_documents`, plus the room's `current_seq` read
/// just before the documents — the client uses this to initialize its own sequence watermark
/// (`next_expected = seq + 1`) without replaying history it does not need.
///
/// # Examples
///
/// ```
/// use shadowcat::http::routes::WorldSnapshot;
///
/// let snapshot = WorldSnapshot { documents: Vec::new(), seq: 0 };
/// let value = serde_json::to_value(&snapshot).unwrap();
/// assert_eq!(value["seq"], 0);
/// ```
#[derive(Serialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct WorldSnapshot {
    /// Every visible document, per-recipient filtered.
    pub documents: Vec<Document>,
    /// A floor: every event up to and including this seq is in `documents`; a later event may
    /// also be reflected, and the client applies it again with the same values.
    pub seq: i64,
}

/// Every document the caller can currently see in `world`, per-recipient filtered exactly
/// like `list_documents` (READ-gated per doc, properties redacted via `filter_properties`,
/// tokens joined to their effective owner) but across EVERY `doc_type` in one call, plus the
/// seq read just before the documents (a floor, see `WorldSnapshot::seq`). This is the client's cold-start bootstrap source — it
/// replaces full event replay from seq 1 for a fresh session.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use shadowcat::agent::auth::Caller;
/// use axum::extract::{Path, State};
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::world_snapshot;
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
/// let snapshot = world_snapshot(caller, State(state), Path(world.id)).await.unwrap();
/// assert_eq!(snapshot.0.seq, 0);
/// # }
/// ```
pub async fn world_snapshot(
    caller: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
) -> Result<Json<WorldSnapshot>, AppError> {
    let ctx = state
        .repo
        .permission_context(world, caller.user.id, caller.user.role)
        .await?;
    let world_defaults = state.repo.world_cap_defaults(world).await?;
    let room = state
        .ws
        .rooms
        .get_or_create(state.repo.as_ref(), world)
        .await?
        .ok_or(AppError::NotFound)?;
    // The seq is read BEFORE the documents: a change committed between the two reads is then in
    // the documents but newer than `seq`, so the client applies it again with the same values.
    // Reading the seq last would count that change as included while the documents lack it.
    let seq = room.current_seq();
    let docs = state.repo.query_all_documents(world).await?;
    // `docs` already contains every type, including "actor", so the owner-join map is built
    // from the already-fetched result — no separate `query_documents(world, "actor")` call,
    // unlike `list_documents`'s token-only listing which cannot assume actors are present.
    let actors: std::collections::HashMap<Uuid, Document> = docs
        .iter()
        .filter(|d| d.doc_type == "actor")
        .map(|a| (a.id, a.clone()))
        .collect();
    // Per-document-type grants are resolved lazily and cached: unlike `list_documents` (one
    // shared `q.type` for every result), a snapshot spans many types, so caching avoids
    // recomputing `grants_for`'s merge once per document of the same type.
    let mut grants_cache: std::collections::HashMap<
        String,
        crate::data::document::CapabilityGrants,
    > = std::collections::HashMap::new();
    let documents = docs
        .into_iter()
        .filter_map(|d| {
            let world_grants = grants_cache
                .entry(d.doc_type.clone())
                .or_insert_with(|| world_defaults.grants_for(&d.doc_type))
                .clone();
            let owner = crate::data::permission::effective_owner_via(&d, &|id| actors.get(id));
            let access =
                resolve_access_world(ctx.user_id, ctx.world_role, &d, &world_grants, owner);
            if !access.has(cap::READ) {
                return None;
            }
            match filter_properties(&d, &access) {
                Ok(filtered) => Some(filtered),
                Err(e) => {
                    tracing::warn!(doc_id = %d.id, error = %e, "omitting document from snapshot");
                    None
                }
            }
        })
        .collect();
    Ok(Json(WorldSnapshot { documents, seq }))
}

/// On by-id document routes a non-member's `Forbidden` is remapped to `NotFound`:
/// a 403-vs-404 split would let a non-member confirm a document id exists.
/// World-scoped routes keep `Forbidden` — the world id is supplied by the caller,
/// so a membership denial there leaks nothing.
fn by_id_not_found(e: crate::data::DataError) -> AppError {
    match e {
        crate::data::DataError::Forbidden => AppError::NotFound,
        other => other.into(),
    }
}

/// Fetch one document by id: world derived from the doc (`world_of`),
/// READ-gated, redacted via `filter_properties`; absent and forbidden are both
/// 404 (existence-hiding).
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
/// use shadowcat::http::routes::get_document;
/// use shadowcat::http::error::AppError;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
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
/// let result = get_document(caller, State(state), Path(uuid::Uuid::new_v4())).await;
/// assert!(matches!(result, Err(AppError::NotFound)));
/// # }
/// ```
pub async fn get_document(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<Document>, AppError> {
    let doc = state
        .repo
        .get_document(id)
        .await?
        .ok_or(AppError::NotFound)?;
    // 404 for a compendium document (`world_of` returns `None` for one) —
    // same NotFound this route already returns for a missing doc, existence
    // hiding via a uniform not-found rather than a distinct error shape.
    let world = crate::data::document::world_of(&doc).ok_or(AppError::NotFound)?;
    let ctx = state
        .repo
        .permission_context(world, user.id, user.role)
        .await
        .map_err(by_id_not_found)?;
    let world_defaults = state.repo.world_cap_defaults(world).await?;
    let owner = state.repo.effective_owner_of(&doc).await?;
    let access = resolve_access_world(
        ctx.user_id,
        ctx.world_role,
        &doc,
        &world_defaults.grants_for(&doc.doc_type),
        owner,
    );
    if !access.has(cap::READ) {
        return Err(AppError::NotFound);
    }
    let filtered = filter_properties(&doc, &access).map_err(|e| {
        tracing::warn!(doc_id = %doc.id, error = %e, "refusing to serve a document redaction cannot classify");
        AppError::Internal
    })?;
    Ok(Json(filtered))
}

/// `PATCH /api/documents/{id}` body.
///
/// # Examples
///
/// ```
/// use shadowcat::data::command::FieldChange;
/// use shadowcat::http::routes::PatchRequest;
///
/// let body = PatchRequest {
///     changes: vec![FieldChange {
///         path: "/system/hp".into(),
///         old: serde_json::json!(10),
///         new: serde_json::json!(8),
///         remove: false,
///     }],
/// };
/// assert_eq!(body.changes.len(), 1);
/// ```
#[derive(Deserialize)]
pub struct PatchRequest {
    /// Field-level changes, each with its OCC pre-image.
    pub changes: Vec<FieldChange>,
}

/// Field-level update by id: same authoritative write path as a WS intent;
/// world derived from the doc; refusals surface as 404/409/422 per `AppError`.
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
/// use shadowcat::data::command::{FieldChange, Operation, WriteOrigin};
/// use shadowcat::data::document::{Document, PermissionSet, Scope};
/// use shadowcat::data::membership::PermissionContext;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::{patch_document, PatchRequest};
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let world = repo.create_world_owned("test", gm, 0).await.unwrap();
/// let doc_id = uuid::Uuid::new_v4();
/// let doc = Document {
///     id: doc_id,
///     scope: Scope::World { world_id: world.id },
///     doc_type: "actor".into(),
///     schema_version: 1,
///     name: Some("Player Dragon".into()),
///     source: None,
///     base: None,
///     owner: Some(gm),
///     permissions: PermissionSet::default(),
///     embedded: Default::default(),
///     parent_id: None,
///     engine: Some(serde_json::json!({
///         "displayName": "Player Dragon",
///         "visual": { "kind": "image", "asset": "77777777-7777-7777-7777-777777777777" },
///         "size": { "w": 1.0, "h": 1.0 },
///         "shape": "square",
///         "faction": null,
///         "conditions": [],
///         "prototype": true
///     })),
///     system: serde_json::json!({ "hp": 10 }),
///     created_at: 0,
///     updated_at: 0,
/// };
/// let gm_ctx = PermissionContext { user_id: gm, world_role: shadowcat::data::document::WorldRole::Gm };
/// repo.apply_intent(&gm_ctx, world.id, vec![Operation::Create { doc }], 0, WriteOrigin::Client)
///     .await
///     .unwrap();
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
/// let body = PatchRequest {
///     changes: vec![FieldChange {
///         path: "/system/hp".into(),
///         old: serde_json::json!(10),
///         new: serde_json::json!(8),
///         remove: false,
///     }],
/// };
/// let cmd = patch_document(caller, State(state), Path(doc_id), Json(body)).await.unwrap();
/// assert_eq!(cmd.0.ops.len(), 1);
/// # }
/// ```
pub async fn patch_document(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<PatchRequest>,
) -> Result<Json<Command>, AppError> {
    let doc = state
        .repo
        .get_document(id)
        .await?
        .ok_or(AppError::NotFound)?;
    // 404 for a compendium document (`world_of` returns `None` for one) —
    // same NotFound this route already returns for a missing doc, existence
    // hiding via a uniform not-found rather than a distinct error shape.
    let world = crate::data::document::world_of(&doc).ok_or(AppError::NotFound)?;
    // by-id route: a non-member is 404, not 403 (existence hiding). Members fall
    // through to write_ops, which may still 403 on a capability denial.
    state
        .repo
        .permission_context(world, user.id, user.role)
        .await
        .map_err(by_id_not_found)?;
    write_ops(
        &state,
        &user,
        world,
        vec![Operation::Update {
            doc_id: id,
            changes: body.changes,
        }],
    )
    .await
}

/// Delete by id through the authoritative write path (carries the full
/// pre-image for invertibility; cascades handled by `delete_document_tx`).
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use axum::extract::{Path, State};
/// use shadowcat::agent::auth::Caller;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::command::{Operation, WriteOrigin};
/// use shadowcat::data::document::{Document, PermissionSet, Scope};
/// use shadowcat::data::membership::PermissionContext;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::delete_document;
/// use shadowcat::http::AppState;
///
/// let repo = std::sync::Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let world = repo.create_world_owned("test", gm, 0).await.unwrap();
/// let doc_id = uuid::Uuid::new_v4();
/// let doc = Document {
///     id: doc_id,
///     scope: Scope::World { world_id: world.id },
///     doc_type: "actor".into(),
///     schema_version: 1,
///     name: Some("Player Dragon".into()),
///     source: None,
///     base: None,
///     owner: Some(gm),
///     permissions: PermissionSet::default(),
///     embedded: Default::default(),
///     parent_id: None,
///     engine: Some(serde_json::json!({
///         "displayName": "Player Dragon",
///         "visual": { "kind": "image", "asset": "77777777-7777-7777-7777-777777777777" },
///         "size": { "w": 1.0, "h": 1.0 },
///         "shape": "square",
///         "faction": null,
///         "conditions": [],
///         "prototype": true
///     })),
///     system: serde_json::json!({}),
///     created_at: 0,
///     updated_at: 0,
/// };
/// let gm_ctx = PermissionContext { user_id: gm, world_role: shadowcat::data::document::WorldRole::Gm };
/// repo.apply_intent(&gm_ctx, world.id, vec![Operation::Create { doc }], 0, WriteOrigin::Client)
///     .await
///     .unwrap();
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
/// let cmd = delete_document(caller, State(state), Path(doc_id)).await.unwrap();
/// assert_eq!(cmd.0.ops.len(), 1);
/// # }
/// ```
pub async fn delete_document(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<Command>, AppError> {
    let doc = state
        .repo
        .get_document(id)
        .await?
        .ok_or(AppError::NotFound)?;
    // 404 for a compendium document (`world_of` returns `None` for one) —
    // same NotFound this route already returns for a missing doc, existence
    // hiding via a uniform not-found rather than a distinct error shape.
    let world = crate::data::document::world_of(&doc).ok_or(AppError::NotFound)?;
    // by-id route: a non-member is 404, not 403 (existence hiding).
    state
        .repo
        .permission_context(world, user.id, user.role)
        .await
        .map_err(by_id_not_found)?;
    write_ops(&state, &user, world, vec![Operation::Delete { doc }]).await
}

/// Structural validation of a capability token: `<namespace>:<verb>`, both parts
/// non-empty. The server never interprets the verb's meaning.
fn validate_capability(token: &str) -> Result<(), AppError> {
    match token.split_once(':') {
        Some((ns, verb)) if !ns.is_empty() && !verb.is_empty() => Ok(()),
        _ => Err(AppError::Unprocessable(format!(
            "malformed capability '{token}' (expected <namespace>:<verb>)"
        ))),
    }
}

/// Structural validation of a capability-defaults payload: every grant token
/// must be a namespaced `<ns>:<verb>` string within length bounds.
///
/// # Examples
///
/// ```text
/// validate_grants(&defaults)?; // rejects "not-namespaced" tokens with 422
/// ```
fn validate_grants(defaults: &WorldCapDefaults) -> Result<(), AppError> {
    // Per-document grants (all + every doc-type override).
    for g in std::iter::once(&defaults.all).chain(defaults.by_type.values()) {
        for set in g.by_role.values().chain(g.by_user.values()) {
            for token in set {
                validate_capability(token)?;
            }
        }
    }
    // World-level role_caps (all + every doc-type override).
    let role_sets = defaults
        .role_caps
        .all
        .values()
        .chain(defaults.role_caps.by_type.values().flat_map(|m| m.values()));
    for set in role_sets {
        for token in set {
            validate_capability(token)?;
        }
    }
    Ok(())
}

/// A world's capability configuration. GM/admin only.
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
/// use shadowcat::http::routes::get_world_capability_defaults;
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
/// let defaults = get_world_capability_defaults(caller, State(state), Path(world.id)).await.unwrap();
/// assert!(defaults.0.by_type.is_empty());
/// # }
/// ```
pub async fn get_world_capability_defaults(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
) -> Result<Json<WorldCapDefaults>, AppError> {
    require_gm(&state, &user, world).await?;
    Ok(Json(state.repo.world_cap_defaults(world).await?))
}

/// Replace a world's capability configuration. GM/admin only.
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
/// use shadowcat::data::document::WorldCapDefaults;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::set_world_capability_defaults;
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
/// let result = set_world_capability_defaults(caller, State(state), Path(world.id), Json(WorldCapDefaults::default())).await;
/// assert_eq!(result.unwrap(), axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn set_world_capability_defaults(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
    Json(defaults): Json<WorldCapDefaults>,
) -> Result<StatusCode, AppError> {
    require_gm(&state, &user, world).await?;
    validate_grants(&defaults)?;
    state.repo.set_world_cap_defaults(world, &defaults).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Upper bound on the number of declarative requirements stored per world. The
/// policy is parsed on every write and broadcast in the `Welcome` frame, so it
/// is kept small; far above any realistic hand-authored ruleset.
const MAX_CAPABILITY_REQUIREMENTS: usize = 256;

/// A world's declarative capability requirements. GM/admin only.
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
/// use shadowcat::http::routes::get_world_capability_requirements;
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
/// let reqs = get_world_capability_requirements(caller, State(state), Path(world.id)).await.unwrap();
/// assert!(reqs.0.is_empty());
/// # }
/// ```
pub async fn get_world_capability_requirements(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
) -> Result<Json<Vec<CapabilityRequirement>>, AppError> {
    require_gm(&state, &user, world).await?;
    Ok(Json(state.repo.world_cap_requirements(world).await?))
}

/// Replace a world's declarative capability requirements. GM/admin only.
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
/// use shadowcat::data::document::CapabilityRequirement;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::set_world_capability_requirements;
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
/// let reqs = vec![CapabilityRequirement {
///     path_prefix: "/system".into(),
///     caps: ["dnd5e:gm_vision".to_string()].into_iter().collect(),
/// }];
/// let result = set_world_capability_requirements(caller, State(state), Path(world.id), Json(reqs)).await;
/// assert_eq!(result.unwrap(), axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn set_world_capability_requirements(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
    Json(reqs): Json<Vec<CapabilityRequirement>>,
) -> Result<StatusCode, AppError> {
    require_gm(&state, &user, world).await?;
    // Bound the stored policy: it is parsed on every write and broadcast in full
    // to every client on connect, so an unbounded list amplifies across joiners.
    if reqs.len() > MAX_CAPABILITY_REQUIREMENTS {
        return Err(AppError::Unprocessable(format!(
            "too many requirements (max {MAX_CAPABILITY_REQUIREMENTS})"
        )));
    }
    for req in &reqs {
        // A trailing slash makes the prefix unmatchable (the matcher appends its
        // own `/`), so it would silently enforce nothing.
        if req.path_prefix.ends_with('/') {
            return Err(AppError::Unprocessable(format!(
                "path_prefix '{}' must not end with /",
                req.path_prefix
            )));
        }
        // Reject prefixes outside the writable namespaces: they can never match a
        // real field write, so the rule would be a silent no-op (false confidence
        // that a path is protected when it is not).
        if required_cap_for_path(&req.path_prefix).is_none() {
            return Err(AppError::Unprocessable(format!(
                "path_prefix '{}' is not within a writable namespace \
                 (/system, /embedded, /permissions)",
                req.path_prefix
            )));
        }
        // A requirement with no capabilities enforces nothing — reject it rather
        // than store a fail-open rule a GM believes is protecting a path.
        if req.caps.is_empty() {
            return Err(AppError::Unprocessable(format!(
                "requirement for '{}' must list at least one capability",
                req.path_prefix
            )));
        }
        for token in &req.caps {
            validate_capability(token)?;
        }
    }
    state.repo.set_world_cap_requirements(world, &reqs).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Upper bound on the number of contract declarations stored per world. Parsed
/// on every write and broadcast in `Welcome`; far above any realistic module set.
const MAX_CONTRACT_DECLARATIONS: usize = 256;

/// Structural validation of a contract id: `<namespace>:<name>`, both non-empty.
fn validate_contract_token(token: &str) -> Result<(), AppError> {
    match token.split_once(':') {
        Some((ns, name)) if !ns.is_empty() && !name.is_empty() => Ok(()),
        _ => Err(AppError::Unprocessable(format!(
            "malformed contract '{token}' (expected <namespace>:<name>)"
        ))),
    }
}

/// Validate a world's contract declaration set: bounded count, well-formed
/// non-empty fields, no duplicate `singleton` provider, and every `requires`
/// satisfied by some `provides` in the set. Fail-closed — the server is the
/// consistency authority.
fn validate_contract_declarations(decls: &[ContractDeclaration]) -> Result<(), AppError> {
    use std::collections::{HashMap, HashSet};
    if decls.len() > MAX_CONTRACT_DECLARATIONS {
        return Err(AppError::Unprocessable(format!(
            "too many declarations (max {MAX_CONTRACT_DECLARATIONS})"
        )));
    }
    let mut provided: HashSet<&str> = HashSet::new();
    let mut seen_modules: HashSet<&str> = HashSet::new();
    let mut cardinality_of: HashMap<&str, Cardinality> = HashMap::new();
    let mut provider_count: HashMap<&str, usize> = HashMap::new();
    for d in decls {
        if d.module_id.is_empty() || d.version.is_empty() {
            return Err(AppError::Unprocessable(
                "declaration module_id and version must be non-empty".into(),
            ));
        }
        // A module appears once: two declarations for one module_id is an
        // ambiguous topology (which version/provides wins).
        if !seen_modules.insert(d.module_id.as_str()) {
            return Err(AppError::Unprocessable(format!(
                "duplicate module_id '{}'",
                d.module_id
            )));
        }
        for p in &d.provides {
            validate_contract_token(&p.contract)?;
            provided.insert(p.contract.as_str());
            // A contract's cardinality must be consistent across all providers:
            // one module asserting singleton while another asserts multi is a
            // contradiction the consistency authority rejects.
            match cardinality_of.get(p.contract.as_str()) {
                Some(prev) if *prev != p.cardinality => {
                    return Err(AppError::Unprocessable(format!(
                        "contract '{}' declared with conflicting cardinalities",
                        p.contract
                    )));
                }
                _ => {
                    cardinality_of.insert(p.contract.as_str(), p.cardinality);
                }
            }
            *provider_count.entry(p.contract.as_str()).or_insert(0) += 1;
        }
    }
    // A singleton contract must have exactly one provider (catches two singletons
    // and the mixed singleton/multi case via the cardinality check above).
    for (contract, card) in &cardinality_of {
        if *card == Cardinality::Singleton && provider_count[contract] > 1 {
            return Err(AppError::Unprocessable(format!(
                "contract '{contract}' is singleton but provided more than once"
            )));
        }
    }
    for d in decls {
        for req in &d.requires {
            validate_contract_token(req)?;
            if !provided.contains(req.as_str()) {
                return Err(AppError::Unprocessable(format!(
                    "required contract '{req}' has no provider in the declared set"
                )));
            }
        }
    }
    Ok(())
}

/// A world's UI contract declarations. GM/admin only.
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
/// use shadowcat::http::routes::get_world_contract_declarations;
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
/// let decls = get_world_contract_declarations(caller, State(state), Path(world.id)).await.unwrap();
/// assert!(decls.0.is_empty());
/// # }
/// ```
pub async fn get_world_contract_declarations(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
) -> Result<Json<Vec<ContractDeclaration>>, AppError> {
    require_gm(&state, &user, world).await?;
    Ok(Json(state.repo.world_contract_declarations(world).await?))
}

/// Replace a world's UI contract declarations. GM/admin only; validated.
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
/// use shadowcat::data::document::ContractDeclaration;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::set_world_contract_declarations;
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
/// let decls = vec![ContractDeclaration {
///     module_id: "dnd5e".into(),
///     version: "1.0.0".into(),
///     provides: Vec::new(),
///     requires: Vec::new(),
/// }];
/// let result = set_world_contract_declarations(caller, State(state), Path(world.id), Json(decls)).await;
/// assert_eq!(result.unwrap(), axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn set_world_contract_declarations(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
    Json(decls): Json<Vec<ContractDeclaration>>,
) -> Result<StatusCode, AppError> {
    require_gm(&state, &user, world).await?;
    validate_contract_declarations(&decls)?;
    state
        .repo
        .set_world_contract_declarations(world, &decls)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Upper bound on schema declarations stored per world (parsed on every write,
/// broadcast in `Welcome`). Sized like `MAX_CONTRACT_DECLARATIONS`.
const MAX_SCHEMA_DECLARATIONS: usize = 256;
/// Upper bound on nodes in a single schema type-tree (backstops a pathological
/// declaration; the size cap already bounds the DATA, this bounds the SCHEMA).
const MAX_SCHEMA_NODES: usize = 512;
/// Upper bound on schema type-tree nesting depth.
const MAX_SCHEMA_DEPTH: usize = 16;
/// The single schema-format vocabulary version this server understands. A
/// future vocabulary bump increments this and the set endpoint rejects formats
/// it does not know, so a format bump can never be silently half-enforced.
const SCHEMA_FORMAT_V1: u32 = 1;

/// Structurally validate one schema type-tree node, fail-closed:
/// bounded depth/node-count and cross-field legality (a node's non-`type` keys
/// must match its `type`). serde's `deny_unknown_fields` already rejected unknown
/// keys and bad `type` values at deserialize; this rejects a well-typed-but-
/// nonsensical node (e.g. `items` on an object, `properties` on an array).
fn validate_schema(s: &Schema, depth: usize, budget: &mut usize) -> Result<(), AppError> {
    if depth > MAX_SCHEMA_DEPTH {
        return Err(AppError::Unprocessable(format!(
            "schema nesting exceeds max depth {MAX_SCHEMA_DEPTH}"
        )));
    }
    if *budget == 0 {
        return Err(AppError::Unprocessable(format!(
            "schema exceeds max node count {MAX_SCHEMA_NODES}"
        )));
    }
    *budget -= 1;

    let has_object_keys =
        s.properties.is_some() || s.required.is_some() || s.additional_properties.is_some();
    let has_array_keys = s.items.is_some();

    match s.ty {
        None => {
            // `{}` (any): must carry no other constraint keys.
            if has_object_keys || has_array_keys || s.nullable.is_some() {
                return Err(AppError::Unprocessable(
                    "a typeless schema node ({}) must have no other keys".into(),
                ));
            }
        }
        Some(SchemaType::Object) => {
            if has_array_keys {
                return Err(AppError::Unprocessable(
                    "'items' is only valid on an array schema".into(),
                ));
            }
            if let Some(props) = &s.properties {
                for sub in props.values() {
                    validate_schema(sub, depth + 1, budget)?;
                }
            }
            if let Some(AdditionalProperties::Schema(sub)) = &s.additional_properties {
                validate_schema(sub, depth + 1, budget)?;
            }
        }
        Some(SchemaType::Array) => {
            if has_object_keys {
                return Err(AppError::Unprocessable(
                    "'properties'/'required'/'additionalProperties' are only valid on an object schema"
                        .into(),
                ));
            }
            if let Some(items) = &s.items {
                validate_schema(items, depth + 1, budget)?;
            }
        }
        Some(SchemaType::String | SchemaType::Number | SchemaType::Boolean | SchemaType::Null) => {
            if has_object_keys || has_array_keys {
                return Err(AppError::Unprocessable(
                    "a scalar schema node accepts only 'type' and 'nullable'".into(),
                ));
            }
        }
    }
    Ok(())
}

/// Validate a world's schema declaration set at set-time,
/// fail-closed — the server is the consistency authority. Mirrors
/// `validate_contract_declarations` on bounded count and non-empty
/// module_id/version, but a `SchemaDeclaration` is NOT a per-module bundle
/// (unlike `ContractDeclaration`, which carries `provides`/`requires` and so
/// is naturally one-per-module) — it is a single `(doc_type, subtree_pointer,
/// schema)` triple, and one module legitimately needs several of them (e.g.
/// separate declarations for `/system/stats` and `/system/mechanics` under
/// the same `module_id`). So `module_id` is intentionally NOT required to be
/// unique across the batch; ambiguity is instead prevented by the
/// per-doc_type pointer-overlap check below, understood schema_format, strict
/// `/system/…` pointers, and each schema a well-formed type-tree.
fn validate_schema_declarations(decls: &[SchemaDeclaration]) -> Result<(), AppError> {
    if decls.len() > MAX_SCHEMA_DECLARATIONS {
        return Err(AppError::Unprocessable(format!(
            "too many schema declarations (max {MAX_SCHEMA_DECLARATIONS})"
        )));
    }
    for d in decls {
        if d.module_id.is_empty() || d.version.is_empty() {
            return Err(AppError::Unprocessable(
                "schema declaration module_id and version must be non-empty".into(),
            ));
        }
        if d.schema_format != SCHEMA_FORMAT_V1 {
            return Err(AppError::Unprocessable(format!(
                "unsupported schema_format {} (server understands {SCHEMA_FORMAT_V1})",
                d.schema_format
            )));
        }
        // Pointer must be a strict `/system/…` descendant: guards content only,
        // never the whole `system` body (bare `/system` re-introduces the
        // deny_unknown_fields-on-system problem the band split avoids), and never
        // `/engine`, `/permissions`, `/name`, or the envelope. Mirrors the
        // `set_world_cap_requirements` writable-namespace check, narrowed.
        let p = &d.subtree_pointer;
        if !p.starts_with("/system/") || p.ends_with('/') || p.contains("//") {
            return Err(AppError::Unprocessable(format!(
                "subtree_pointer '{p}' must be a strict /system/… descendant"
            )));
        }
        let mut budget = MAX_SCHEMA_NODES;
        validate_schema(&d.schema, 0, &mut budget)?;
    }
    // No two entries for one doc_type whose pointers are equal or where one is a
    // prefix of the other (ambiguous authority: which schema governs the nested
    // value?). Prefix test: `a` covers `b` iff `b == a` or `b` starts with
    // `a` + "/".
    for (i, a) in decls.iter().enumerate() {
        for b in &decls[i + 1..] {
            if a.doc_type != b.doc_type {
                continue;
            }
            let (x, y) = (&a.subtree_pointer, &b.subtree_pointer);
            let overlaps =
                x == y || y.starts_with(&format!("{x}/")) || x.starts_with(&format!("{y}/"));
            if overlaps {
                return Err(AppError::Unprocessable(format!(
                    "overlapping schema pointers '{x}' and '{y}' for doc_type '{}'",
                    a.doc_type
                )));
            }
        }
    }
    Ok(())
}

/// A world's structural schema declarations. GM/admin only.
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
/// use shadowcat::http::routes::get_world_schema_declarations;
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
/// let decls = get_world_schema_declarations(caller, State(state), Path(world.id)).await.unwrap();
/// assert!(decls.0.is_empty());
/// # }
/// ```
pub async fn get_world_schema_declarations(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
) -> Result<Json<Vec<SchemaDeclaration>>, AppError> {
    require_gm(&state, &user, world).await?;
    Ok(Json(state.repo.world_schema_declarations(world).await?))
}

/// Replace a world's structural schema declarations. GM/admin only; validated.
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
/// use shadowcat::data::document::{Schema, SchemaDeclaration, SchemaType};
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::http::routes::set_world_schema_declarations;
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
/// let decls = vec![SchemaDeclaration {
///     module_id: "dnd5e".into(),
///     version: "1.0.0".into(),
///     schema_format: 1,
///     doc_type: "actor".into(),
///     subtree_pointer: "/system/stats".into(),
///     schema: Schema { ty: Some(SchemaType::Object), ..Default::default() },
/// }];
/// let result = set_world_schema_declarations(caller, State(state), Path(world.id), Json(decls)).await;
/// assert_eq!(result.unwrap(), axum::http::StatusCode::NO_CONTENT);
/// # }
/// ```
pub async fn set_world_schema_declarations(
    Caller { user, .. }: Caller,
    State(state): State<AppState>,
    Path(world): Path<Uuid>,
    Json(decls): Json<Vec<SchemaDeclaration>>,
) -> Result<StatusCode, AppError> {
    require_gm(&state, &user, world).await?;
    validate_schema_declarations(&decls)?;
    state
        .repo
        .set_world_schema_declarations(world, &decls)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
