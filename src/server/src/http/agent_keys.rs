//! The routes a person uses to make, list and revoke the keys of their programs. They take the login
//! cookie alone: a program with a key can neither make another nor see the list.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use tower_sessions::Session;
use uuid::Uuid;

use crate::agent::keys::{AgentKeyView, MintedAgentKey, MAX_LABEL_CHARS};
use crate::auth::session::AuthUser;
use crate::http::error::AppError;
use crate::http::AppState;
use crate::ws::time::now_millis;

/// Body of `POST /api/me/agent-keys`.
///
/// # Examples
///
/// ```
/// use shadowcat::http::agent_keys::NewAgentKey;
///
/// let body: NewAgentKey = serde_json::from_str(r#"{"label":"laptop"}"#).unwrap();
/// assert_eq!(body.label, "laptop");
/// ```
#[derive(Deserialize)]
pub struct NewAgentKey {
    /// A name for the key, 1 to 64 characters, so that its owner knows which one to revoke.
    pub label: String,
}

/// `GET /api/me/agent-keys`: the caller's keys, newest first, without their secrets.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::sqlite::SqliteRepository;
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
/// let keys = shadowcat::http::agent_keys::list(user, axum::extract::State(state)).await.unwrap();
/// assert!(keys.0.is_empty());
/// # }
/// ```
pub async fn list(
    user: AuthUser,
    State(state): State<AppState>,
) -> Result<Json<Vec<AgentKeyView>>, AppError> {
    Ok(Json(state.repo.list_agent_keys(user.id).await?))
}

/// `POST /api/me/agent-keys`: makes a key. The answer is the only time the key is shown. 401 when the
/// login ended while the request was on its way.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::sqlite::SqliteRepository;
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
/// use shadowcat::http::agent_keys::{create, NewAgentKey};
/// let store = shadowcat::auth::session::SqlxSqliteStore::new(
///     state.repo.pool().clone(),
///     state.repo.pool().clone(),
/// );
/// let no_login = tower_sessions::Session::new(None, std::sync::Arc::new(store), None);
/// let body = axum::Json(NewAgentKey { label: "laptop".into() });
/// assert!(create(user, no_login, axum::extract::State(state), body).await.is_err());
/// # }
/// ```
pub async fn create(
    user: AuthUser,
    session: Session,
    State(state): State<AppState>,
    Json(body): Json<NewAgentKey>,
) -> Result<Json<MintedAgentKey>, AppError> {
    let label = body.label.trim();
    if label.is_empty() || label.chars().count() > MAX_LABEL_CHARS {
        return Err(AppError::Unprocessable(format!(
            "the label needs 1 to {MAX_LABEL_CHARS} characters"
        )));
    }
    let session = session.id().ok_or(AppError::Unauthorized)?;
    let made = state
        .repo
        .create_agent_key(user.id, session, label, now_millis())
        .await?;
    made.map(Json).ok_or(AppError::Unauthorized)
}

/// `DELETE /api/me/agent-keys/{id}`: revokes a key. A key of someone else is as unknown as one that
/// was never made.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
/// use shadowcat::data::sqlite::SqliteRepository;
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
/// use shadowcat::http::agent_keys::revoke;
/// let unknown = axum::extract::Path(uuid::Uuid::nil());
/// assert!(revoke(user, axum::extract::State(state), unknown).await.is_err());
/// # }
/// ```
pub async fn revoke(
    user: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    if state.repo.revoke_agent_key(user.id, id).await? {
        state.ws.rooms.end_agent_key(id);
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(AppError::NotFound)
    }
}
