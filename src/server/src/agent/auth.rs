//! The check that lets a program in with a key, and the caller a route sees afterwards.
//!
//! Only a route that is wrapped in `accept_agent_key` and takes a `Caller` accepts a key. `AuthUser`
//! and `AdminUser` read the login cookie alone, so every route that takes one of them, such as the
//! account, admin and key routes, refuses a key.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use axum::extract::{FromRequestParts, Query, RawPathParams, Request, State};
use axum::http::header::AUTHORIZATION;
use axum::http::request::Parts;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::RequestExt;
use std::sync::Arc;

use uuid::Uuid;

use crate::agent::keys;
use crate::agent::session::AgentSession;
use crate::agent::world_of::{world_of_item, ItemRef};
use crate::auth::session::AuthUser;
use crate::commands::call::{in_call, CallMode, CallScope};
use crate::data::document::WorldRole;
use crate::data::membership::PermissionContext;
use crate::data::repository::Repository;
use crate::data::DataError;
use crate::http::error::AppError;
use crate::http::throttle::{ClientIp, LOGIN_PER_MIN_PER_IDENTITY, LOGIN_PER_MIN_PER_IP};
use crate::http::AppState;
use crate::ws::conn::WsQuery;
use crate::ws::time::now_millis;

/// The least time between two writes of a key's last use, in ms. A program can call many times a
/// second, and each write takes the one writer the database has.
const TOUCH_EVERY_MS: i64 = 60_000;

/// The key a program came in with.
///
/// # Examples
///
/// ```
/// use shadowcat::agent::auth::AgentIdentity;
///
/// let agent = AgentIdentity { key_id: uuid::Uuid::nil(), label: "laptop".into() };
/// assert_eq!(agent.label, "laptop");
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentIdentity {
    /// The key's id.
    pub key_id: Uuid,
    /// The name its owner gave it.
    pub label: String,
}

/// Who is calling: a person with a login cookie, or a program with the key of a GM.
///
/// # Examples
///
/// ```
/// use shadowcat::agent::auth::Caller;
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::auth::session::AuthUser;
///
/// let user = AuthUser {
///     id: uuid::Uuid::nil(),
///     username: "gm".into(),
///     role: ServerRole::User,
/// };
/// let person = Caller { user, agent: None };
/// assert!(person.agent.is_none());
/// ```
#[derive(Debug, Clone)]
pub struct Caller {
    /// The user whose rights apply.
    pub user: AuthUser,
    /// The key, when a program is calling.
    pub agent: Option<AgentIdentity>,
}

impl FromRequestParts<AppState> for Caller {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, AppError> {
        if let Some(caller) = parts.extensions.get::<Caller>() {
            return Ok(caller.clone());
        }
        let user = AuthUser::from_request_parts(parts, state).await?;
        Ok(Caller { user, agent: None })
    }
}

/// How a route names the world a call is for. Every variant but `Query` reads the first parameter of the
/// path.
///
/// # Examples
///
/// ```
/// use shadowcat::agent::auth::WorldFrom;
///
/// assert_eq!(WorldFrom::PathId, WorldFrom::PathId);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorldFrom {
    /// It is the id of the world.
    PathId,
    /// The query parameter `world` is the id of the world.
    Query,
    /// It is the id of a document of the world.
    Document,
    /// It is the id of an asset of the world.
    Asset,
    /// It is the id of an asset folder of the world.
    AssetFolder,
    /// It is the id of a file that is being sent to the world in parts.
    Upload,
}

/// The key in the request's `Authorization` header, or `None` when the header is missing or holds
/// something else.
///
/// Only `Bearer sck_…` is a key. A proxy in front of the server can put its own password or token in
/// this header on every request of a browser, and that person comes in with the login cookie.
fn bearer(req: &Request) -> Option<&[u8]> {
    let value = req.headers().get(AUTHORIZATION)?.as_bytes();
    let (scheme, rest) = value.split_at_checked(6)?;
    let key = rest.trim_ascii_start();
    let is_key = scheme.eq_ignore_ascii_case(b"bearer")
        && key.len() < rest.len()
        && key.starts_with(keys::PREFIX.as_bytes());
    is_key.then_some(key)
}

/// Lets a request in that carries the key of a GM of the world it is for, and passes on one that
/// carries no key, for the route to read the login cookie. A request with a bad key is refused even
/// when it has a good cookie.
///
/// A wrong, unknown, malformed or revoked key gets one answer, so that a caller cannot learn which
/// ids exist. Failures are counted for the address and for the key's id with the limits of the
/// login; a good call is not counted. The user's row is read on every call, so that a changed role
/// applies at once.
///
/// # Examples
///
/// ```
/// use axum::extract::{Request, State};
/// use axum::middleware::{from_fn_with_state, Next};
/// use axum::routing::get;
/// use shadowcat::agent::auth::{accept_agent_key, Caller, WorldFrom};
/// use shadowcat::http::AppState;
///
/// async fn who(caller: Caller) -> String {
///     caller.user.username
/// }
///
/// fn routes(state: AppState) -> axum::Router<AppState> {
///     let check = from_fn_with_state(state, |s: State<AppState>, req: Request, next: Next| {
///         accept_agent_key(s, WorldFrom::PathId, req, next)
///     });
///     axum::Router::new().route("/api/worlds/{id}/who", get(who).layer(check))
/// }
/// ```
pub async fn accept_agent_key(
    State(state): State<AppState>,
    from: WorldFrom,
    mut req: Request,
    next: Next,
) -> Response {
    let Some(given) = bearer(&req) else {
        return next.run(req).await;
    };
    let given = String::from_utf8_lossy(given).into_owned();
    match check(&state, &given, from, &mut req).await {
        Ok((caller, session)) => {
            req.extensions_mut().insert(caller);
            req.extensions_mut().insert(session.clone());
            in_call(
                Arc::new(CallScope::new(session, CallMode::Commit)),
                next.run(req),
            )
            .await
        }
        Err(refusal) => refusal.into_response(),
    }
}

/// The caller behind the key `given` and its session in the world, or the refusal.
async fn check(
    state: &AppState,
    given: &str,
    from: WorldFrom,
    req: &mut Request,
) -> Result<(Caller, Arc<AgentSession>), AppError> {
    let now = now_millis();
    let ClientIp(address) = match req.extract_parts_with_state(state).await {
        Ok(ip) => ip,
        Err(never) => match never {},
    };
    let parsed = keys::parse(given);
    let config = &state.config;
    let per_id = config
        .login_per_min_per_identity
        .unwrap_or(LOGIN_PER_MIN_PER_IDENTITY);
    let per_ip = config.login_per_min_per_ip.unwrap_or(LOGIN_PER_MIN_PER_IP);
    let budgets: Vec<(String, usize)> = [
        address.map(|a| (format!("agent-key:ip:{a}"), per_ip)),
        parsed.map(|(id, _)| (format!("agent-key:id:{id}"), per_id)),
    ]
    .into_iter()
    .flatten()
    .collect();
    let throttle = &state.auth_throttle;
    if budgets.iter().any(|(k, n)| throttle.exhausted(k, now, *n)) {
        return Err(AppError::TooManyRequests("try again later".into()));
    }

    let row = match parsed {
        Some((id, secret)) => state
            .repo
            .agent_key_by_id(id)
            .await?
            .filter(|row| keys::matches(secret, &row.secret_hash)),
        None => None,
    };
    let Some(row) = row else {
        for (key, per_min) in &budgets {
            throttle.check(key, now, *per_min);
        }
        return Err(AppError::Unauthorized);
    };
    let world = world_of(state, from, req).await?;
    let (user, _) = gm_of(state, row.user, world).await?;
    let world = world.ok_or(AppError::Forbidden)?;

    let rooms = &state.ws.rooms;
    let entered = rooms
        .enter_agent(state.repo.as_ref(), world, row.id, user.id, now)
        .await?;
    let (_, session, started) = entered.ok_or(AppError::Forbidden)?;
    // A revocation or a lost role ends the sessions there are, and this one may have started after
    // that. So what was checked is read again now that the session can be found.
    if started {
        let known = state.repo.agent_key_by_id(row.id).await?.is_some();
        let still = if known {
            gm_of(state, row.user, Some(world)).await.map(|_| ())
        } else {
            Err(AppError::Unauthorized)
        };
        if let Err(refusal) = still {
            rooms.end_agent_key(row.id);
            return Err(refusal);
        }
    }

    if row.last_used_at.is_none_or(|t| now - t >= TOUCH_EVERY_MS) {
        note_use(state, row.id, now).await;
    }
    let agent = Some(AgentIdentity {
        key_id: row.id,
        label: row.label,
    });
    Ok((Caller { user, agent }, session))
}

/// The user `id` and their rights, when they are a GM of `world`; else the refusal.
pub(crate) async fn gm_of(
    state: &AppState,
    id: Uuid,
    world: Option<Uuid>,
) -> Result<(AuthUser, PermissionContext), AppError> {
    // The key's row goes with its user's, so a missing user is a deletion between the two reads.
    let owner = state.repo.user_by_id(id).await?;
    let owner = owner.ok_or(AppError::Unauthorized)?;
    let world = world.ok_or(AppError::Forbidden)?;
    // `permission_context` makes a server admin a GM of any id, so the world is looked up first.
    if state.repo.get_world(world).await?.is_none() {
        return Err(AppError::Forbidden);
    }
    let ctx = state
        .repo
        .permission_context(world, owner.id, owner.server_role)
        .await?;
    if ctx.world_role != WorldRole::Gm {
        return Err(AppError::Forbidden);
    }

    let user = AuthUser {
        id: owner.id,
        username: owner.username,
        role: owner.server_role,
    };
    Ok((user, ctx))
}

/// Stores when a key was used. A failure is logged and does not refuse the call: the time is only
/// shown to the key's owner.
async fn note_use(state: &AppState, key: Uuid, now: i64) {
    let stored: Result<(), DataError> = state.repo.touch_agent_key(key, now).await;
    if let Err(error) = stored {
        tracing::warn!(%key, %error, "the last use of an agent key was not stored");
    }
}

/// The world the request is for, or `None` when it names none: no id, or the id of nothing.
async fn world_of(
    state: &AppState,
    from: WorldFrom,
    req: &mut Request,
) -> Result<Option<Uuid>, AppError> {
    if from == WorldFrom::Query {
        let query = req.extract_parts::<Query<WsQuery>>().await;
        return Ok(query.ok().map(|q| q.world));
    }
    let params = req.extract_parts::<RawPathParams>().await.ok();
    let first = params.as_ref().and_then(|p| p.iter().next());
    let Some(id) = first.and_then(|(_, value)| Uuid::try_parse(value).ok()) else {
        return Ok(None);
    };
    let item = match from {
        WorldFrom::PathId | WorldFrom::Query => return Ok(Some(id)),
        WorldFrom::Document => ItemRef::Document(id),
        WorldFrom::Asset => ItemRef::Asset(id),
        WorldFrom::AssetFolder => ItemRef::AssetFolder(id),
        WorldFrom::Upload => ItemRef::Upload(id),
    };
    match world_of_item(state, item).await {
        Ok(world) => Ok(Some(world)),
        Err(AppError::NotFound) => Ok(None),
        Err(error) => Err(error),
    }
}
